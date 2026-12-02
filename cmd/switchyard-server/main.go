// Command switchyard-server runs the Switchyard sandbox API: the protocol
// actors of internal/core under the production runtime, behind the HTTP API
// described by api/openapi.yaml. All money is fake.
package main

import (
	"fmt"
	"os"

	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

func main() {
	if mutation.Enabled {
		fmt.Fprintln(os.Stderr, "switchyard-server: refusing to run a binary built with the mutation tag")
		os.Exit(1)
	}
	fmt.Fprintln(os.Stderr, "switchyard-server: no commands yet")
	os.Exit(1)
}
