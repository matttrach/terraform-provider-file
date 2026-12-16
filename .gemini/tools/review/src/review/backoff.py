"""Exponential backoff for throttling responses (409 and 429) from Google model APIs.

The account can be placed on a degraded service with model restrictions, which answers with 429
(RESOURCE_EXHAUSTED) or 409 (ABORTED). Those calls are retried after 3, 6, 12, 24 and 48 seconds,
each with up to 25% jitter added (never below the minimum) and capped at 60 seconds. A run whose
wall clock is spent stops retrying at once.
"""

import random
import re
from collections.abc import Callable

THROTTLE_CODES = frozenset({409, 429})
MIN_DELAY_S = 3.0
MAX_DELAY_S = 60.0
MAX_RETRIES = 5
JITTER = 0.25

_THROTTLE_TEXT = re.compile(
    r"\b(?:409|429)\b|(?-i:RESOURCE_EXHAUSTED|\bABORTED\b)|rate.?limit", re.IGNORECASE
)
"""Status names match only in capitals, so a message such as "session aborted" is not throttling."""


def delay_s(retry: int, rand: Callable[[], float] = random.random) -> float:
    """The wait before throttling retry `retry` (0 for the first retry)."""
    base = MIN_DELAY_S * 2**retry
    return min(MAX_DELAY_S, base * (1 + JITTER * rand()))


def is_throttled_text(text: str) -> bool:
    """Whether an error message reports throttling (for errors that carry no status code)."""
    return _THROTTLE_TEXT.search(text) is not None


def should_retry(retry: int, should_stop: Callable[[], bool] | None) -> bool:
    """Whether throttling retry `retry` may run: retries are left and the run is not stopping."""
    return retry < MAX_RETRIES and not (should_stop is not None and should_stop())
