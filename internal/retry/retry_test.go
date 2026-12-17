package retry

import (
	"context"
	"errors"
	"math"
	"slices"
	"strings"
	"testing"
	"time"
)

// recorder replaces the sleep and randFloat seams for the duration of a test
// and records every requested delay.
type recorder struct {
	sleeps []time.Duration
	// sleepErr, when non-nil, is returned by sleep (simulating ctx expiry).
	sleepErr error
}

func stubSeams(t *testing.T, r float64) *recorder {
	t.Helper()
	rec := &recorder{}
	origSleep, origRand := sleep, randFloat
	sleep = func(_ context.Context, d time.Duration) error {
		rec.sleeps = append(rec.sleeps, d)
		return rec.sleepErr
	}
	randFloat = func() float64 { return r }
	t.Cleanup(func() {
		sleep, randFloat = origSleep, origRand
	})
	return rec
}

// failN returns a fn that fails the first n calls with failErr and then
// succeeds, plus a pointer to the call count.
func failN(n int, failErr error) (func(context.Context) error, *int) {
	calls := 0
	return func(context.Context) error {
		calls++
		if calls <= n {
			return failErr
		}
		return nil
	}, &calls
}

var errFlaky = errors.New("flaky")

// always is an IsRetryable func that retries every error, for tests that
// exercise the retry loop itself.
func always(error) bool { return true }

func TestDelayConstants(t *testing.T) {
	if MinDelay != 3*time.Second || DefaultBaseDelay != MinDelay || DefaultMaxDelay != time.Minute {
		t.Fatalf("MinDelay=%v DefaultBaseDelay=%v DefaultMaxDelay=%v", MinDelay, DefaultBaseDelay, DefaultMaxDelay)
	}
}

func TestBackoff(t *testing.T) {
	base := 5 * time.Second
	opts := Options{BaseDelay: base, MaxDelay: time.Hour, Multiplier: 2}
	cases := []struct {
		name    string
		attempt int
		opts    Options
		want    time.Duration
	}{
		{"attempt 0 is 1x base", 0, opts, base},
		{"attempt 1 is 2x base", 1, opts, 2 * base},
		{"attempt 2 is 4x base", 2, opts, 4 * base},
		{"attempt 3 is 8x base", 3, opts, 8 * base},
		{"attempt 4 is 16x base", 4, opts, 16 * base},
		{"negative attempt treated as 0", -5, opts, base},
		{"multiplier 3", 2, Options{BaseDelay: base, MaxDelay: time.Hour, Multiplier: 3}, 9 * base},
		{"capped at MaxDelay", 10, Options{BaseDelay: base, MaxDelay: time.Minute, Multiplier: 2}, time.Minute},
		{"exactly MaxDelay", 3, Options{BaseDelay: base, MaxDelay: 8 * base, Multiplier: 2}, 8 * base},
		{"huge attempt does not overflow", math.MaxInt, opts, time.Hour},
		{"huge attempt with max MaxDelay", 10_000, Options{BaseDelay: base, MaxDelay: math.MaxInt64, Multiplier: 2}, math.MaxInt64},
		{"63 doublings of a raised 1ns base caps at MaxInt64", 63, Options{BaseDelay: 1, MaxDelay: math.MaxInt64, Multiplier: 2}, math.MaxInt64},
		{"defaults attempt 0", 0, Options{}, DefaultBaseDelay},
		{"defaults attempt 3", 3, Options{}, 8 * DefaultBaseDelay},
		{"defaults cap", 100, Options{}, DefaultMaxDelay},
		{"invalid multiplier 1 uses default", 2, Options{BaseDelay: base, MaxDelay: time.Hour, Multiplier: 1}, 4 * base},
		{"invalid multiplier 0.5 uses default", 2, Options{BaseDelay: base, MaxDelay: time.Hour, Multiplier: 0.5}, 4 * base},
		{"NaN multiplier uses default", 2, Options{BaseDelay: base, MaxDelay: time.Hour, Multiplier: math.NaN()}, 4 * base},
		{"negative delays use defaults", 1, Options{BaseDelay: -1, MaxDelay: -1}, 2 * DefaultBaseDelay},
		{"BaseDelay below MinDelay is raised", 0, Options{BaseDelay: time.Millisecond}, MinDelay},
		{"raised BaseDelay doubles from MinDelay", 1, Options{BaseDelay: time.Millisecond}, 2 * MinDelay},
		{"MaxDelay below MinDelay is raised", 5, Options{MaxDelay: time.Second}, MinDelay},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := Backoff(tc.attempt, tc.opts); got != tc.want {
				t.Fatalf("Backoff(%d) = %v, want %v", tc.attempt, got, tc.want)
			}
		})
	}
}

func TestBackoffIsMonotonicAndBounded(t *testing.T) {
	opts := Options{BaseDelay: time.Millisecond, MaxDelay: time.Minute, Multiplier: 2}
	prev := time.Duration(0)
	for i := 0; i < 200; i++ {
		d := Backoff(i, opts)
		if d < prev || d > opts.MaxDelay || d < MinDelay {
			t.Fatalf("Backoff(%d) = %v, prev %v: not monotonic/bounded", i, d, prev)
		}
		prev = d
	}
}

func TestDoSuccessFirstTry(t *testing.T) {
	rec := stubSeams(t, 0)
	fn, calls := failN(0, errFlaky)
	if err := Do(context.Background(), fn, Options{}); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if *calls != 1 {
		t.Fatalf("calls = %d, want 1", *calls)
	}
	if len(rec.sleeps) != 0 {
		t.Fatalf("slept %v, want no sleep", rec.sleeps)
	}
}

func TestDoSuccessAfterFailures(t *testing.T) {
	rec := stubSeams(t, 0)
	fn, calls := failN(3, errFlaky)
	opts := Options{MaxAttempts: 5, BaseDelay: 4 * time.Second, MaxDelay: time.Minute, IsRetryable: always}
	if err := Do(context.Background(), fn, opts); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if *calls != 4 {
		t.Fatalf("calls = %d, want 4", *calls)
	}
	want := []time.Duration{4 * time.Second, 8 * time.Second, 16 * time.Second}
	if !slices.Equal(rec.sleeps, want) {
		t.Fatalf("sleeps = %v, want %v", rec.sleeps, want)
	}
}

func TestDoExhaustsMaxAttempts(t *testing.T) {
	rec := stubSeams(t, 0)
	fn, calls := failN(100, errFlaky)
	opts := Options{MaxAttempts: 5, BaseDelay: 3 * time.Second, MaxDelay: 20 * time.Second, IsRetryable: always}
	err := Do(context.Background(), fn, opts)
	if !errors.Is(err, errFlaky) {
		t.Fatalf("err = %v, want wrapping %v", err, errFlaky)
	}
	if !strings.Contains(err.Error(), "5 attempt(s)") {
		t.Fatalf("err message %q does not include attempt count", err)
	}
	if *calls != 5 {
		t.Fatalf("calls = %d, want 5", *calls)
	}
	// No sleep after the final attempt; the 4th delay (24s) is capped to MaxDelay (20s).
	want := []time.Duration{3 * time.Second, 6 * time.Second, 12 * time.Second, 20 * time.Second}
	if !slices.Equal(rec.sleeps, want) {
		t.Fatalf("sleeps = %v, want %v", rec.sleeps, want)
	}
}

type customErr struct{ code int }

func (c *customErr) Error() string { return "custom" }

func TestDoErrorsAsThroughWrapping(t *testing.T) {
	stubSeams(t, 0)
	err := Do(context.Background(), func(context.Context) error { return &customErr{code: 7} }, Options{MaxAttempts: 2, IsRetryable: always})
	var ce *customErr
	if !errors.As(err, &ce) || ce.code != 7 {
		t.Fatalf("errors.As failed on %v", err)
	}
}

func TestDoDefaultsApplied(t *testing.T) {
	rec := stubSeams(t, 0)
	fn, calls := failN(100, errFlaky)
	err := Do(context.Background(), fn, Options{IsRetryable: always})
	if !errors.Is(err, errFlaky) {
		t.Fatalf("err = %v", err)
	}
	if *calls != DefaultMaxAttempts {
		t.Fatalf("calls = %d, want %d", *calls, DefaultMaxAttempts)
	}
	want := []time.Duration{3 * time.Second, 6 * time.Second, 12 * time.Second}
	if !slices.Equal(rec.sleeps, want) {
		t.Fatalf("sleeps = %v, want %v", rec.sleeps, want)
	}
}

func TestDoPermanentStopsImmediately(t *testing.T) {
	rec := stubSeams(t, 0)
	calls := 0
	err := Do(context.Background(), func(context.Context) error {
		calls++
		return Permanent(errFlaky)
	}, Options{MaxAttempts: 5, IsRetryable: func(error) bool { return true }})
	if calls != 1 {
		t.Fatalf("calls = %d, want 1", calls)
	}
	if len(rec.sleeps) != 0 {
		t.Fatalf("slept %v, want none", rec.sleeps)
	}
	if !errors.Is(err, errFlaky) {
		t.Fatalf("err = %v, want wrapping %v", err, errFlaky)
	}
	var p *PermanentError
	if !errors.As(err, &p) {
		t.Fatalf("err = %v, want *PermanentError", err)
	}
	if !strings.Contains(err.Error(), "attempt 1 of 5") || !strings.Contains(err.Error(), "flaky") {
		t.Fatalf("unexpected message %q", err)
	}
}

func TestPermanentNil(t *testing.T) {
	if err := Permanent(nil); err != nil {
		t.Fatalf("Permanent(nil) = %v, want nil", err)
	}
}

// TestDoNilIsRetryableRetriesNothing checks that Do fails closed: a caller
// that forgets the retryable list makes one attempt, so permanent failures
// (and context errors) are never retried by default.
func TestDoNilIsRetryableRetriesNothing(t *testing.T) {
	for _, failErr := range []error{errFlaky, context.Canceled, context.DeadlineExceeded} {
		t.Run(failErr.Error(), func(t *testing.T) {
			rec := stubSeams(t, 0)
			fn, calls := failN(100, failErr)
			err := Do(context.Background(), fn, Options{})
			if !errors.Is(err, failErr) || *calls != 1 || len(rec.sleeps) != 0 {
				t.Fatalf("err=%v calls=%d sleeps=%v", err, *calls, rec.sleeps)
			}
			if !strings.Contains(err.Error(), "non-retryable error on attempt 1 of 4") {
				t.Fatalf("unexpected message %q", err)
			}
		})
	}
}

func TestDoCustomIsRetryable(t *testing.T) {
	errRetry := errors.New("retry me")
	errStop := errors.New("stop")
	rec := stubSeams(t, 0)
	seq := []error{errRetry, errRetry, errStop, nil}
	calls := 0
	var seen []error
	err := Do(context.Background(), func(context.Context) error {
		e := seq[calls]
		calls++
		return e
	}, Options{
		MaxAttempts: 10,
		BaseDelay:   time.Millisecond,
		IsRetryable: func(e error) bool {
			seen = append(seen, e)
			return errors.Is(e, errRetry)
		},
	})
	if !errors.Is(err, errStop) {
		t.Fatalf("err = %v, want %v", err, errStop)
	}
	if calls != 3 || len(seen) != 3 {
		t.Fatalf("calls = %d, IsRetryable calls = %d, want 3/3", calls, len(seen))
	}
	// A 1ms BaseDelay is raised to MinDelay.
	want := []time.Duration{MinDelay, 2 * MinDelay}
	if !slices.Equal(rec.sleeps, want) {
		t.Fatalf("sleeps = %v, want %v", rec.sleeps, want)
	}
}

func TestDoCustomIsRetryableCanRetryContextErrors(t *testing.T) {
	stubSeams(t, 0)
	fn, calls := failN(2, context.DeadlineExceeded)
	err := Do(context.Background(), fn, Options{IsRetryable: func(error) bool { return true }})
	if err != nil || *calls != 3 {
		t.Fatalf("err=%v calls=%d", err, *calls)
	}
}

func TestDoContextCanceledDuringSleep(t *testing.T) {
	rec := stubSeams(t, 0)
	rec.sleepErr = context.Canceled
	fn, calls := failN(100, errFlaky)
	err := Do(context.Background(), fn, Options{MaxAttempts: 5, BaseDelay: time.Second, IsRetryable: always})
	if *calls != 1 {
		t.Fatalf("calls = %d, want 1", *calls)
	}
	if !errors.Is(err, context.Canceled) || !errors.Is(err, errFlaky) {
		t.Fatalf("err = %v, want wrapping both context.Canceled and %v", err, errFlaky)
	}
	if !strings.Contains(err.Error(), "1 attempt(s)") {
		t.Fatalf("message %q missing attempt count", err)
	}
	if !slices.Equal(rec.sleeps, []time.Duration{MinDelay}) {
		t.Fatalf("sleeps = %v", rec.sleeps)
	}
}

func TestDoRealSleepHonorsCanceledContext(t *testing.T) {
	// Uses the real sleep seam: an already-canceled context must abort a long
	// wait immediately rather than sleeping BaseDelay (1h).
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	fn, calls := failN(100, errFlaky)
	start := time.Now()
	err := Do(ctx, fn, Options{MaxAttempts: 3, BaseDelay: time.Hour, MaxDelay: time.Hour, IsRetryable: always})
	if time.Since(start) > 10*time.Second {
		t.Fatalf("Do did not honor context cancellation")
	}
	if !errors.Is(err, context.Canceled) || *calls != 1 {
		t.Fatalf("err=%v calls=%d", err, *calls)
	}
}

func TestRealSleep(t *testing.T) {
	if err := sleep(context.Background(), time.Nanosecond); err != nil {
		t.Fatalf("sleep returned %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := sleep(ctx, time.Hour); !errors.Is(err, context.Canceled) {
		t.Fatalf("sleep with canceled ctx returned %v", err)
	}
}

func TestRealRandFloatInRange(t *testing.T) {
	for i := 0; i < 100; i++ {
		if f := randFloat(); f < 0 || f >= 1 {
			t.Fatalf("randFloat() = %v, want [0, 1)", f)
		}
	}
}

func TestDoJitterBounds(t *testing.T) {
	ms := time.Millisecond
	cases := []struct {
		name string
		r    float64
		want []time.Duration
	}{
		// d + r*(d/4): r=0 keeps the exponential delay, which starts at MinDelay.
		{"rand 0 gives d", 0, []time.Duration{3 * time.Second, 6 * time.Second, 12 * time.Second}},
		{"rand 0.5 gives 9d/8", 0.5, []time.Duration{3375 * ms, 6750 * ms, 13500 * ms}},
		{"rand 1 gives 5d/4", 1, []time.Duration{3750 * ms, 7500 * ms, 15 * time.Second}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := stubSeams(t, tc.r)
			fn, _ := failN(100, errFlaky)
			_ = Do(context.Background(), fn, Options{Jitter: true, IsRetryable: always})
			if !slices.Equal(rec.sleeps, tc.want) {
				t.Fatalf("sleeps = %v, want %v", rec.sleeps, tc.want)
			}
		})
	}
}

func TestJitterIsCappedAtMaxDelay(t *testing.T) {
	stubSeams(t, 1)
	o := Options{MaxDelay: 3500 * time.Millisecond, Jitter: true}.withDefaults()
	if got := delay(0, o); got != 3500*time.Millisecond {
		t.Fatalf("delay = %v, want 3.5s", got)
	}
	huge := Options{MaxDelay: math.MaxInt64, Jitter: true}.withDefaults()
	if got := delay(10_000, huge); got != math.MaxInt64 {
		t.Fatalf("delay = %v, want MaxInt64", got)
	}
}

func TestDoJitterWithRealRandStaysInBounds(t *testing.T) {
	var sleeps []time.Duration
	origSleep := sleep
	sleep = func(_ context.Context, d time.Duration) error {
		sleeps = append(sleeps, d)
		return nil
	}
	t.Cleanup(func() { sleep = origSleep })
	fn, _ := failN(100, errFlaky)
	opts := Options{MaxAttempts: 8, MaxDelay: 30 * time.Second, Jitter: true, IsRetryable: always}
	_ = Do(context.Background(), fn, opts)
	if len(sleeps) != 7 {
		t.Fatalf("got %d sleeps, want 7", len(sleeps))
	}
	for i, d := range sleeps {
		lower := Backoff(i, opts)
		upper := min(lower+lower/4, opts.MaxDelay)
		if d < lower || d > upper || d < MinDelay {
			t.Fatalf("sleep[%d] = %v outside [%v, %v]", i, d, lower, upper)
		}
	}
}

func TestPermanentErrorMethods(t *testing.T) {
	err := Permanent(errFlaky)
	if err.Error() != "flaky" {
		t.Fatalf("Error() = %q", err.Error())
	}
	if !errors.Is(err, errFlaky) {
		t.Fatalf("Unwrap broken")
	}
}
