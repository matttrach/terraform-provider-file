// Package calc is a rulecheck fixture.
package calc

import (
	"net/url"
	"strings"
)

// Host returns the lower-cased host of a URL.
func Host(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	return strings.ToLower(u.Host), nil
}
