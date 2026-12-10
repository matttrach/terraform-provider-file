// Package client is a rulecheck fixture.
package client

import (
	"context"
	"net/http"

	"example.com/fixture/retry"
)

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
		return resp.Body.Close()
	})
}
