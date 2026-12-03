//go:build !(js && wasm)

package main

import (
	"fmt"
	"os"
)

// exitUsage matches the CLI's exit code for usage errors.
const exitUsage = 2

// main exists so that `go build ./...` and the tests of this package work on
// every platform. The real entry point is in main_js.go.
func main() {
	fmt.Fprintln(os.Stderr, "switchyard-wasm runs in a browser: build it with scripts/build-wasm.sh")
	os.Exit(exitUsage)
}
