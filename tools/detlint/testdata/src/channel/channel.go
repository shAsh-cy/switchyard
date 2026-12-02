// Package channel exercises the channel rule.
package channel

// Queue holds a channel.
type Queue struct {
	c chan int // want `detlint\(channel\): channel type chan int`
}

// Pipe is a named channel type.
type Pipe chan string // want `detlint\(channel\): channel type`

// Use sends, receives, and ranges over channels.
func Use(q *Queue) int {
	ch := make(chan int, 1) // want `detlint\(channel\): channel type chan int`
	ch <- 1                 // want `detlint\(channel\): channel send`
	v := <-ch               // want `detlint\(channel\): channel receive`
	for x := range q.c {    // want `detlint\(channel\): channel type chan int`
		v += x
	}
	close(ch) //detlint:allow channel exercised by the test
	return v
}

// Plain has no channels.
func Plain(xs []int) int {
	n := 0
	for _, x := range xs {
		n += x
	}
	return n
}
