// Package retry provides the approved exponential-backoff helper that every
// remote API call in this provider must be wrapped in (enforced by the
// "remote-call-retry" rule).
//
// The delay before retry number n (0-based) is
//
//	min(BaseDelay * Multiplier^n, MaxDelay)
//
// optionally randomized with "equal jitter" (d/2 + rand[0, d/2]), which keeps
// the exponential lower bound d/2 intact.
package retry

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"time"
)

// Default option values, applied when the corresponding Options field is left
// at its zero value (or set to an invalid value, see Options).
const (
	DefaultMaxAttempts = 4
	DefaultBaseDelay   = 500 * time.Millisecond
	DefaultMaxDelay    = 30 * time.Second
	DefaultMultiplier  = 2.0
)

// Options configures Do and Backoff.
//
// Invalid values are never an error: they are normalized to the defaults so
// that backoff is always exponential and bounded. Specifically MaxAttempts < 1,
// BaseDelay <= 0, MaxDelay <= 0 and Multiplier <= 1 (including NaN) are all
// replaced by the corresponding Default* constant.
type Options struct {
	// MaxAttempts is the total number of calls to fn, including the first one.
	MaxAttempts int
	// BaseDelay is the delay before the first retry.
	BaseDelay time.Duration
	// MaxDelay caps every individual delay.
	MaxDelay time.Duration
	// Multiplier is the growth factor between consecutive delays; must be > 1.
	Multiplier float64
	// Jitter enables equal jitter: d/2 + rand[0, d/2].
	Jitter bool
	// IsRetryable decides whether an error should be retried. When nil, every
	// error is retried except context.Canceled and context.DeadlineExceeded.
	// Errors marked with Permanent are never retried, regardless of this func.
	IsRetryable func(error) bool
}

// sleep waits for d or until ctx is done. It is a test seam.
var sleep = func(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// randFloat returns a number in [0, 1). It is a test seam.
var randFloat = rand.Float64 //nolint:gosec // jitter does not need cryptographic randomness

// PermanentError wraps an error that must not be retried.
type PermanentError struct {
	Err error
}

// Error implements the error interface.
func (p *PermanentError) Error() string {
	return p.Err.Error()
}

// Unwrap returns the wrapped error so errors.Is/As see through the marker.
func (p *PermanentError) Unwrap() error {
	return p.Err
}

// Permanent marks err as non-retryable; Do returns immediately when fn returns
// it. The marker is detectable with errors.As(err, new(*PermanentError)).
// Permanent(nil) returns nil.
func Permanent(err error) error {
	if err == nil {
		return nil
	}
	return &PermanentError{Err: err}
}

// withDefaults returns a copy of o with invalid or zero fields replaced by the
// package defaults.
func (o Options) withDefaults() Options {
	if o.MaxAttempts < 1 {
		o.MaxAttempts = DefaultMaxAttempts
	}
	if o.BaseDelay <= 0 {
		o.BaseDelay = DefaultBaseDelay
	}
	if o.MaxDelay <= 0 {
		o.MaxDelay = DefaultMaxDelay
	}
	if !(o.Multiplier > 1) {
		o.Multiplier = DefaultMultiplier
	}
	return o
}

// retryable reports whether err should be retried under o.
func (o Options) retryable(err error) bool {
	var p *PermanentError
	if errors.As(err, &p) {
		return false
	}
	if o.IsRetryable != nil {
		return o.IsRetryable(err)
	}
	return !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded)
}

// Backoff returns the deterministic, pre-jitter delay before retry number
// attempt (0-based): min(BaseDelay * Multiplier^attempt, MaxDelay). Negative
// attempts are treated as 0. The computation is overflow-safe for any attempt.
func Backoff(attempt int, opts Options) time.Duration {
	o := opts.withDefaults()
	if attempt < 0 {
		attempt = 0
	}
	d := float64(o.BaseDelay) * math.Pow(o.Multiplier, float64(attempt))
	// math.Pow overflows to +Inf, which also satisfies this comparison.
	if d >= float64(o.MaxDelay) {
		return o.MaxDelay
	}
	return time.Duration(d)
}

// delay returns the actual wait before retry number attempt, applying jitter
// when enabled.
func delay(attempt int, o Options) time.Duration {
	d := Backoff(attempt, o)
	if !o.Jitter {
		return d
	}
	half := d / 2
	return half + time.Duration(randFloat()*float64(d-half))
}

// Do calls fn until it succeeds, returns a non-retryable error, MaxAttempts is
// reached, or ctx is done while waiting between attempts.
//
// It returns nil on success. Otherwise the returned error wraps the last error
// from fn (so errors.Is/As work) and its message includes the attempt count.
// If ctx ends while waiting, the returned error wraps both ctx.Err() and the
// last error from fn.
func Do(ctx context.Context, fn func(ctx context.Context) error, opts Options) error {
	o := opts.withDefaults()
	var err error
	for attempt := 0; attempt < o.MaxAttempts; attempt++ {
		err = fn(ctx)
		if err == nil {
			return nil
		}
		if !o.retryable(err) {
			return fmt.Errorf("retry: non-retryable error on attempt %d of %d: %w", attempt+1, o.MaxAttempts, err)
		}
		if attempt == o.MaxAttempts-1 {
			break
		}
		d := delay(attempt, o)
		if sleepErr := sleep(ctx, d); sleepErr != nil {
			return fmt.Errorf("retry: stopped after %d attempt(s) while waiting %s: %w",
				attempt+1, d, errors.Join(sleepErr, err))
		}
	}
	return fmt.Errorf("retry: giving up after %d attempt(s): %w", o.MaxAttempts, err)
}
