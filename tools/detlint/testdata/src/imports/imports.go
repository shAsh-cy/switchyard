// Package imports exercises the import rule.
package imports

import (
	"fmt"
	_ "math/rand" // want `detlint\(import\): import "math/rand" is forbidden`
	"os"          // want `detlint\(import\): import "os" is forbidden`
	_ "reflect"   // want `detlint\(import\): import "reflect" is forbidden`
	"strings"
	"sync"     // want `detlint\(import\): import "sync" is forbidden`
	_ "time"   //detlint:allow import only to test the directive
	_ "unsafe" // want `detlint\(import\): import "unsafe" is forbidden`
)

var _ = fmt.Sprint
var _ = strings.ToUpper
var _ = os.Getpid
var _ sync.Mutex
