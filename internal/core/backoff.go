package core

// Backoff computes re-send intervals (docs/PROTOCOL.md §8): for attempt n,
// counted from 0, a uniformly random duration in [0, min(Cap, Base*2^n)]
// (full jitter), raised to at least Base/2 so that retries never spin. The
// PSP uses it with PollBase and PollCap.
type Backoff struct {
	Base Duration
	Cap  Duration
}

// Delay returns the interval for attempt n, drawing one value from r.
func (b Backoff) Delay(n uint32, r Rand) Duration {
	ceiling := b.Cap
	// Base<<n is the ceiling only while it does not exceed Cap, which also
	// rules out overflow of the shift.
	if b.Base >= 0 && b.Base <= b.Cap>>n {
		ceiling = b.Base << n
	}
	var d Duration
	if ceiling > 0 {
		d = Duration(r.Uint64() % (uint64(ceiling) + 1))
	}
	if floor := b.Base / 2; d < floor {
		d = floor
	}
	return d
}
