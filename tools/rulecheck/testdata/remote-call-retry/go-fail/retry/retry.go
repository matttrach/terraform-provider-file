// Package retry is a stand-in for an approved retry helper.
package retry

import "context"

// Do runs fn (a real helper retries it with exponential backoff).
func Do(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}
