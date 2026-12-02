// Command benchfmt turns benchmark output into Markdown tables for
// docs/BENCHMARKS.md. It reformats numbers; it never computes or invents one.
//
// Usage:
//
//	go test -bench . -benchmem ./internal/sim/... | benchfmt -format gotest
//	switchyard-sim bench --json | benchfmt -format json
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
)

// errUsage reports an unknown -format value.
var errUsage = errors.New("benchfmt: -format must be gotest or json")

func main() {
	format := flag.String("format", "", "input format: gotest or json")
	flag.Parse()
	if err := convert(*format, os.Stdin, os.Stdout); err != nil {
		log.Fatal(err)
	}
}

// convert reads benchmark output in the given format from r and writes
// Markdown to w.
func convert(format string, r io.Reader, w io.Writer) error {
	switch format {
	case "gotest":
		res, err := parseGoTest(r)
		if err != nil {
			return err
		}
		return res.writeMarkdown(w)
	case "json":
		return jsonToMarkdown(r, w)
	default:
		return fmt.Errorf("%w (got %q)", errUsage, format)
	}
}
