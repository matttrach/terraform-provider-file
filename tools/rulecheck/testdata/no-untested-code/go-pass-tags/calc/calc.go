// Package calc is a rulecheck fixture whose only test is behind a build tag.
package calc

// Abs returns the absolute value of n.
func Abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}
