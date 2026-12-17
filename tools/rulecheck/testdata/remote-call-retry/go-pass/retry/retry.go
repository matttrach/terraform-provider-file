// Package retry is a stand-in for an approved retry helper.
package retry

import "context"

// Options mirrors the real helper: IsRetryable is the explicit list of
// retryable errors, and a nil list retries nothing.
type Options struct {
	IsRetryable func(error) bool
}

// Do runs fn (a real helper retries it with exponential backoff while
// opts.IsRetryable reports the error as retryable).
func Do(ctx context.Context, fn func(context.Context) error, _ Options) error {
	return fn(ctx)
}
