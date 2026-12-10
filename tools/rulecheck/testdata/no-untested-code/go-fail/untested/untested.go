// Package untested has no tests at all.
package untested

// Greeting is never exercised.
func Greeting() string { // want: no-untested-code
	return "hello"
}
