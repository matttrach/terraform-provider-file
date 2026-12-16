"""Backend interfaces and the usage they report."""

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from pydantic import BaseModel


class BackendError(Exception):
    """A model call failed after its retries (timeout, quota, invalid output, ...)."""


@dataclass(frozen=True)
class Usage:
    """Tokens and wall time of one call."""

    input_tokens: int = 0
    output_tokens: int = 0
    thinking_tokens: int = 0
    cached_tokens: int = 0
    total_tokens: int = 0
    seconds: float = 0.0


class StructuredBackend(Protocol):
    """Single-shot calls that return an instance of a pydantic schema."""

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
        """Runs one prompt. Raises BackendError when no valid answer is available.

        `thinking` is a thinking level ("low", "medium", ...); None keeps the model's default.
        `should_stop` reports that the run's budget is spent, which ends throttling retries.
        """
        ...


@dataclass(frozen=True)
class AgentResult:
    """The outcome of one agent session."""

    ok: bool
    text: str
    usage: Usage
    error: str = ""


class AgentBackend(Protocol):
    """Agent sessions that may edit files in `cwd`."""

    def run(
        self,
        *,
        model: str,
        prompt: str,
        timeout_s: float,
        cwd: Path,
        should_stop: Callable[[], bool] | None = None,
    ) -> AgentResult:
        """Runs one session to completion or until its time box ends.

        `should_stop` reports that the run's budget is spent, which ends throttling retries.
        """
        ...
