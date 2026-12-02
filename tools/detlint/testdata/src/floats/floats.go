// Package floats exercises the float rule.
package floats

import "math"

// Ratio is a named floating-point type.
type Ratio float64 // want `detlint\(float\): floating-point type`

const half = 0.5 // want `detlint\(float\): floating-point`

const big = 1e3 // want `detlint\(float\): floating-point`

var cplx = 2i // want `detlint\(float\): floating-point`

// Scale uses float types.
func Scale(x float32) float32 { // want `detlint\(float\): floating-point type float32`
	return x * 2 // want `detlint\(float\): floating-point type float32`
}

// Root calls into math with a float result.
func Root(n int) int {
	return int(math.Sqrt(float64(n))) // want `detlint\(float\): floating-point type float64`
}

// Pair uses complex numbers.
func Pair() complex128 { // want `detlint\(float\): floating-point type complex128`
	return complex(1, 2) // want `detlint\(float\): floating-point type complex128`
}

// Literal reports a literal used where an integer is expected.
func Literal() int {
	return 1e3 // want `detlint\(float\): floating-point literal 1e3`
}

// Allowed carries directives.
func Allowed() int {
	f := 1.5      //detlint:allow float exercised by the test
	return int(f) //detlint:allow float exercised by the test
}

// Integers uses only integers and integer math constants.
func Integers() int64 {
	return math.MaxInt64 - 1
}

var _, _, _ = half, big, cplx // want `detlint\(float\): floating-point type`
