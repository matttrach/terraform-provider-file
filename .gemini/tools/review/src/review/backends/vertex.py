"""Vertex AI backend (google-genai): single-shot calls with schema-enforced JSON output."""

import random
import time
from collections.abc import Callable
from typing import Any, Protocol, cast

from pydantic import BaseModel, ValidationError

from review import backoff
from review.backends.base import BackendError, Usage

RETRYABLE_CODES = frozenset({408, 500, 502, 503, 504})
"""Transient failures that get one retry. Throttling (409, 429) backs off (review.backoff)."""
RETRY_DELAY_S = 2.0


class _Models(Protocol):
    def generate_content(self, *, model: str, contents: str, config: Any) -> Any: ...


class _Client(Protocol):
    @property
    def models(self) -> _Models: ...


def make_client(project: str, location: str) -> _Client:  # pragma: no cover - needs credentials
    """A Vertex AI client using Application Default Credentials.

    The quota project is set explicitly, so calls are billed to `project` even when the ADC file
    has no quota project of its own.
    """
    import google.auth  # noqa: PLC0415
    from google import genai  # noqa: PLC0415

    default_credentials = cast(
        Callable[..., tuple[Any, Any]],
        google.auth.default,  # pyright: ignore[reportUnknownMemberType]
    )
    credentials, _ = default_credentials(
        scopes=["https://www.googleapis.com/auth/cloud-platform"], quota_project_id=project
    )
    return cast(
        _Client,
        genai.Client(vertexai=True, project=project, location=location, credentials=credentials),
    )


def _usage(response: Any, seconds: float) -> Usage:
    meta = getattr(response, "usage_metadata", None)

    def count(name: str) -> int:
        value = getattr(meta, name, None) if meta is not None else None
        return value if isinstance(value, int) else 0

    return Usage(
        input_tokens=count("prompt_token_count"),
        output_tokens=count("candidates_token_count"),
        thinking_tokens=count("thoughts_token_count"),
        cached_tokens=count("cached_content_token_count"),
        total_tokens=count("total_token_count"),
        seconds=seconds,
    )


def _status_code(err: Exception) -> int | None:
    code = getattr(err, "code", None)
    return code if isinstance(code, int) else None


class _ThinkingUnsupportedError(Exception):
    """The model rejected the requested thinking level."""


class VertexBackend:
    """Structured calls through google-genai.

    Throttling (409, 429) is retried with exponential backoff (review.backoff). Other transient
    failures, empty answers and invalid answers get one retry. A model that rejects the requested
    thinking level (400) is asked again once with its default.
    """

    def __init__(
        self,
        client: _Client,
        config_factory: Any = None,
        sleep: Any = time.sleep,
        rand: Callable[[], float] = random.random,
    ) -> None:
        self._client = client
        self._config_factory = config_factory or _default_config
        self._sleep = sleep
        self._rand = rand

    def generate[T: BaseModel](
        self,
        *,
        model: str,
        prompt: str,
        schema: type[T],
        timeout_s: float,
        thinking: str | None = None,
        should_stop: Callable[[], bool] | None = None,
    ) -> tuple[T, Usage]:
        """Runs one prompt and validates the answer against `schema`."""
        try:
            return self._generate(model, prompt, schema, timeout_s, thinking, should_stop)
        except _ThinkingUnsupportedError:
            return self._generate(model, prompt, schema, timeout_s, None, should_stop)

    def _generate[T: BaseModel](
        self,
        model: str,
        prompt: str,
        schema: type[T],
        timeout_s: float,
        thinking: str | None,
        should_stop: Callable[[], bool] | None,
    ) -> tuple[T, Usage]:
        config = self._config_factory(schema, timeout_s, thinking)
        retried = False
        throttled = 0
        while True:
            started = time.monotonic()
            try:
                response = self._client.models.generate_content(
                    model=model, contents=prompt, config=config
                )
            except Exception as err:
                code = _status_code(err)
                if code == 400 and thinking is not None and "thinking" in str(err).lower():
                    raise _ThinkingUnsupportedError from err
                if code in backoff.THROTTLE_CODES or (
                    code is None and backoff.is_throttled_text(str(err))
                ):
                    if not backoff.should_retry(throttled, should_stop):
                        raise BackendError(f"{model}: {err}") from err
                    self._sleep(backoff.delay_s(throttled, self._rand))
                    throttled += 1
                    continue
                if not retried and (code is None or code in RETRYABLE_CODES):
                    retried = True
                    self._sleep(RETRY_DELAY_S)
                    continue
                raise BackendError(f"{model}: {err}") from err
            usage = _usage(response, time.monotonic() - started)
            text = getattr(response, "text", None)
            if not isinstance(text, str) or not text.strip():
                if not retried:
                    retried = True
                    continue
                raise BackendError(f"{model}: empty response")
            try:
                return schema.model_validate_json(text), usage
            except ValidationError as err:
                if not retried:
                    retried = True
                    continue
                raise BackendError(f"{model}: invalid structured output: {err}") from err


def _default_config(
    schema: type[BaseModel], timeout_s: float, thinking: str | None
) -> Any:  # pragma: no cover
    from google.genai import types  # noqa: PLC0415

    thinking_config = (
        types.ThinkingConfig(thinking_level=types.ThinkingLevel(thinking.upper()))
        if thinking
        else None
    )
    return types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=schema,
        http_options=types.HttpOptions(timeout=int(timeout_s * 1000)),
        thinking_config=thinking_config,
    )
