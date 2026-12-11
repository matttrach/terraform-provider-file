"""Budget-aware model calls: every call is checked against the budget, charged, and recorded."""

import threading
import time

from pydantic import BaseModel

from antigravity_orchestrator.backends.base import BackendError, StructuredBackend, Usage
from antigravity_orchestrator.budget import Budget
from antigravity_orchestrator.ledger import Ledger, UsageRecord


class InfrastructureError(Exception):
    """Calls keep failing (credentials, quota, network): the run cannot do useful work."""


class ModelCaller:
    """Runs structured calls for the pipeline's roles.

    A call returns None when the budget refuses it or the backend fails; the pipeline treats both as
    "no answer" and moves on. Too many failures in a row raise InfrastructureError.
    """

    def __init__(
        self,
        backend: StructuredBackend,
        budget: Budget,
        ledger: Ledger,
        timeout_s: float,
        max_consecutive_errors: int,
    ) -> None:
        self._backend = backend
        self._budget = budget
        self._ledger = ledger
        self._timeout_s = timeout_s
        self._max_errors = max_consecutive_errors
        self._errors = 0
        self._lock = threading.Lock()
        self.skipped = 0
        self.failures: list[str] = []

    def call[T: BaseModel](self, role: str, model: str, prompt: str, schema: type[T]) -> T | None:
        """Runs one call, or returns None if it is refused or fails."""
        if self._budget.stop_reason() is not None:
            with self._lock:
                self.skipped += 1
            return None
        started = time.monotonic()
        try:
            result, usage = self._backend.generate(
                model=model, prompt=prompt, schema=schema, timeout_s=self._timeout_s
            )
        except BackendError as err:
            self._record(role, model, Usage(seconds=time.monotonic() - started), ok=False)
            with self._lock:
                self._errors += 1
                self.failures.append(f"{role} ({model}): {err}")
                if self._errors >= self._max_errors:
                    raise InfrastructureError(
                        f"{self._errors} model calls failed in a row; last: {err}"
                    ) from err
            return None
        with self._lock:
            self._errors = 0
        self._record(role, model, usage, ok=True)
        return result

    def charge_agent(self, role: str, model: str, usage: Usage, ok: bool) -> None:
        """Records an agent session's usage (agent sessions are run by the implementer)."""
        self._record(role, model, usage, ok=ok)

    def _record(self, role: str, model: str, usage: Usage, ok: bool) -> None:
        self._budget.charge(usage.total_tokens)
        with self._lock:
            self._ledger.record_usage(
                UsageRecord(
                    role=role,
                    model=model,
                    input_tokens=usage.input_tokens,
                    output_tokens=usage.output_tokens,
                    thinking_tokens=usage.thinking_tokens,
                    total_tokens=usage.total_tokens,
                    seconds=round(usage.seconds, 3),
                    ok=ok,
                )
            )
