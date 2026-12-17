// Package calc is a rulecheck fixture.
package calc

// Abs returns the absolute value of n.
func Abs(n int) int { // want: no-untested-code
	if n < 0 {
		return -n
	}
	return n
}

// Double is never called by any test.
func Double(n int) int { // want: no-untested-code
	return n * 2
}

// Counter counts.
type Counter struct{ n int }

// Inc is covered.
func (c *Counter) Inc() { c.n++ }

// Reset is never called by any test.
func (c *Counter) Reset() { c.n = 0 } // want: no-untested-code
