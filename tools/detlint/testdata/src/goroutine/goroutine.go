// Package goroutine exercises the goroutine rule.
package goroutine

func work() {}

// Start starts goroutines.
func Start() {
	go work()   // want `detlint\(goroutine\): go statement`
	go func() { // want `detlint\(goroutine\): go statement`
		work()
	}()
	go work() //detlint:allow goroutine exercised by the test
	//detlint:allow goroutine a directive alone on its line covers the next line
	go work()
}
