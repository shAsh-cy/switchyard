package core

import "strconv"

// Paise is an amount of Indian rupees in minor units (1 INR = 100 paise).
// All money in Switchyard is Paise. Floats are never used for money.
type Paise int64

// MaxPaymentAmount bounds a single payment. It keeps every sum of a bounded
// number of payments far from int64 overflow and matches the sandbox API limit.
const MaxPaymentAmount Paise = 100_000_000_00 // 100,000,000.00 INR

// Add returns p+q, or ErrOverflow if the result does not fit in int64.
func (p Paise) Add(q Paise) (Paise, error) {
	s := p + q
	if (q > 0 && s < p) || (q < 0 && s > p) {
		return 0, ErrOverflow
	}
	return s, nil
}

// Sub returns p-q, or ErrOverflow if the result does not fit in int64.
func (p Paise) Sub(q Paise) (Paise, error) {
	d := p - q
	if (q > 0 && d > p) || (q < 0 && d < p) {
		return 0, ErrOverflow
	}
	return d, nil
}

// String formats the amount as rupees with two decimals, for example "500.00".
// It is used for human-readable output only, never on the simulation hot path.
func (p Paise) String() string {
	neg := p < 0
	u := uint64(p)
	if neg {
		u = uint64(-(p + 1)) + 1 // safe for MinInt64
	}
	const paisePerRupee = 100
	whole := strconv.FormatUint(u/paisePerRupee, 10)
	frac := u % paisePerRupee
	s := whole + "." + string(rune('0'+frac/10)) + string(rune('0'+frac%10))
	if neg {
		return "-" + s
	}
	return s
}
