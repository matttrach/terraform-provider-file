// Package client is a rulecheck fixture.
package client

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"example.com/fixture/retry"
)

// statusError carries the HTTP status of a failed response.
type statusError struct{ code int }

func (e *statusError) Error() string { return fmt.Sprintf("status %d", e.code) }

// retryable is the explicit list of retryable failures: 408, 429 and 5xx.
func retryable(err error) bool {
	var se *statusError
	if !errors.As(err, &se) {
		return false
	}
	return se.code == http.StatusRequestTimeout || se.code == http.StatusTooManyRequests || se.code >= 500
}

// Fetch performs a GET inside the approved retry helper.
func Fetch(ctx context.Context, c *http.Client, url string) error {
	return retry.Do(ctx, func(ctx context.Context) error {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return err
		}
		resp, err := c.Do(req)
		if err != nil {
			return err
		}
		if resp.StatusCode >= 400 {
			_ = resp.Body.Close()
			return &statusError{code: resp.StatusCode}
		}
		return resp.Body.Close()
	}, retry.Options{IsRetryable: retryable})
}

// Inside keeps a remote function as a value inside the approved callback, where it is retried.
func Inside(ctx context.Context, url string) error {
	return retry.Do(ctx, func(context.Context) error {
		get := (http.Get)
		resp, err := (get)(url)
		if err != nil {
			return err
		}
		return resp.Body.Close()
	}, retry.Options{IsRetryable: retryable})
}
