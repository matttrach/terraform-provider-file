package calc

import "testing"

func TestAbsPositive(t *testing.T) {
	if Abs(3) != 3 {
		t.Fatal("unexpected result")
	}
}

func TestInc(t *testing.T) {
	var c Counter
	c.Inc()
	if c.n != 1 {
		t.Fatal("unexpected count")
	}
}
