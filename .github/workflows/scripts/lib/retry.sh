#!/usr/bin/env bash
#
# Helper: lib/retry.sh
# Description: Retry helper for remote calls made from shell scripts (gh, curl, git fetch,
# nix develop, ...). The shell counterpart of lib/with-retry.js.
#
# Source it and wrap every remote command in retry_remote:
#
#   source "$(dirname "${BASH_SOURCE[0]}")/lib/retry.sh"
#   tag=$(retry_remote gh api "/repos/${repo}/releases/latest" --jq .tag_name)
#
# Only failures whose stderr matches a known transient error (RETRY_TRANSIENT_PATTERN: HTTP
# 408/429/500/502/503/504, rate limits, DNS, connection and TLS failures, timeouts) are retried;
# anything else (404, 501, bad credentials, a failing test, ...) fails fast with the command's
# exit code. Retries use exponential backoff with up to 25% jitter and never wait less than
# RETRY_MIN_DELAY (3 seconds).
#
# Settings (environment, invalid values fall back to the defaults):
#   RETRY_MAX_ATTEMPTS  total attempts including the first (default 4)
#   RETRY_BASE_DELAY    seconds before the first retry (default 3, raised to RETRY_MIN_DELAY)
#   RETRY_MAX_DELAY     cap for every delay in seconds (default 60, raised to RETRY_MIN_DELAY)

RETRY_MIN_DELAY=3

# Case-insensitive extended regular expression of transient errors. Keep it in line with
# TRANSIENT_OUTPUT and RETRYABLE_STATUSES in lib/with-retry.js: the retryable HTTP statuses are
# exactly 408, 429, 500, 502, 503 and 504. The status forms cover gh ("HTTP 503: ..."), curl and
# git ("The requested URL returned error: 503") and status lines ("HTTP/2 503", "HTTP/1.1 429").
RETRY_TRANSIENT_PATTERN='timed out|timeout|connection reset|connection refused|could not resolve host|temporary failure in name resolution|tls handshake|(http( error)?[: ]+|http/[0-9.]+ +|returned error:? *)(408|429|50[0234])([^0-9]|$)|too many requests|rate limit'

# Prints $1 when it is a positive integer, else $2.
retry_positive_or() {
  if [[ "$1" =~ ^[0-9]+$ && "$1" -gt 0 ]]; then
    echo "$1"
  else
    echo "$2"
  fi
}

# Succeeds when the text in $1 looks like a transient error.
retry_is_transient() {
  local text="$1" result=1
  local restore
  # shopt -p exits 1 when the option is off; keep that from tripping errexit when a caller runs
  # this outside a condition.
  restore="$(shopt -p nocasematch)" || true
  shopt -s nocasematch
  if [[ "${text}" =~ ${RETRY_TRANSIENT_PATTERN} ]]; then
    result=0
  fi
  eval "${restore}"
  return "${result}"
}

# Prints the delay in seconds before retry number $1 (1-based): min(base * 2^($1 - 1), max)
# plus up to 25% jitter, still capped at max and never below RETRY_MIN_DELAY.
retry_delay() {
  local retry="$1" base max delay
  base="$(retry_positive_or "${RETRY_BASE_DELAY:-}" 3)"
  max="$(retry_positive_or "${RETRY_MAX_DELAY:-}" 60)"
  ((base < RETRY_MIN_DELAY)) && base="${RETRY_MIN_DELAY}"
  ((max < RETRY_MIN_DELAY)) && max="${RETRY_MIN_DELAY}"
  delay="${base}"
  while ((retry > 1 && delay < max)); do
    delay=$((delay * 2))
    retry=$((retry - 1))
  done
  delay=$((delay + delay * (RANDOM % 26) / 100))
  ((delay > max)) && delay="${max}"
  echo "${delay}"
}

# Runs "$@", retrying transient failures. Stdout passes through untouched; stderr is replayed
# after each attempt. Returns the exit code of the last attempt.
retry_remote() {
  local max_attempts attempt=1 rc errfile delay
  max_attempts="$(retry_positive_or "${RETRY_MAX_ATTEMPTS:-}" 4)"
  errfile="$(mktemp)"
  while true; do
    rc=0
    "$@" 2>"${errfile}" || rc=$?
    cat "${errfile}" >&2
    if ((rc == 0)); then
      rm -f "${errfile}"
      return 0
    fi
    if ((attempt >= max_attempts)) || ! retry_is_transient "$(<"${errfile}")"; then
      rm -f "${errfile}"
      return "${rc}"
    fi
    delay="$(retry_delay "${attempt}")"
    echo "Warning: '$1' failed with a transient error (exit ${rc}). Retrying in ${delay}s (retry ${attempt}/$((max_attempts - 1)))..." >&2
    sleep "${delay}"
    attempt=$((attempt + 1))
  done
}
