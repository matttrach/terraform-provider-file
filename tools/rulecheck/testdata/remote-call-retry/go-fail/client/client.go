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

// Escaped keeps remote functions as values, so the calls through them are outside the check.
func Escaped(ctx context.Context, c *http.Client, req *http.Request) error {
	get := http.Get           // want: remote-call-retry
	do := c.Do                // want: remote-call-retry
	send := (*http.Client).Do // want: remote-call-retry
	return retry.Do(ctx, func(context.Context) error {
		if _, err := do(req); err != nil {
			return err
		}
		if _, err := send(c, req); err != nil {
			return err
		}
		_, err := get(req.URL.String())
		return err
	})
}

// Parenthesized calls a remote function through parentheses: one call, not a reference.
func Parenthesized(c *http.Client, req *http.Request) error {
	resp, err := (c.Do)(req) // want: remote-call-retry
	if err != nil {
		return err
	}
	return resp.Body.Close()
}
