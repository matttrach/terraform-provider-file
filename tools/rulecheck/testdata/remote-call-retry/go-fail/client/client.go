// Package client is a rulecheck fixture.
package client

import (
	"context"
	"net/http"

	"example.com/fixture/retry"
)

// Fetch performs a GET without any retry.
func Fetch(ctx context.Context, c *http.Client, url string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := c.Do(req) // want: remote-call-retry
	if err != nil {
		return err
	}
	return resp.Body.Close()
}

// Indirect passes a named function, which is not lexically inside the helper call.
func Indirect(ctx context.Context, url string) error {
	attempt := func(context.Context) error {
		resp, err := http.Get(url) // want: remote-call-retry
		if err != nil {
			return err
		}
		return resp.Body.Close()
	}
	return retry.Do(ctx, attempt)
}

// Default is a package-level remote call outside any function body.
var Default = func() error {
	_, err := http.Head("https://example.com") // want: remote-call-retry
	return err
}
