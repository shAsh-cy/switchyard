package core

// Time is a point on a node's local clock in nanoseconds. In the simulator it
// is virtual time as seen through that node's skew and drift. Two nodes' Times
// are not comparable, and protocol safety never depends on them (rule R4).
type Time int64

// Duration is a span of local time in nanoseconds.
type Duration int64

// Duration units.
const (
	Nanosecond  Duration = 1
	Microsecond          = 1000 * Nanosecond
	Millisecond          = 1000 * Microsecond
	Second               = 1000 * Millisecond
)

// Add returns t+d.
func (t Time) Add(d Duration) Time { return t + Time(d) }

// Sub returns t-u.
func (t Time) Sub(u Time) Duration { return Duration(t - u) }
