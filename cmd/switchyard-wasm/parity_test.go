//go:build mutation && !js

package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// TestWasmParity requires that every parity case gives the same state hash
// and trace SHA-256, and the hunt the same violating seed, natively and when
// this package is compiled to GOOS=js GOARCH=wasm and run under Node.js with
// go_js_wasm_exec from the Go distribution. Run it with `make wasm-parity`.
func TestWasmParity(t *testing.T) {
	native := parityLines(t)
	if !strings.Contains(native[len(native)-1], "found=true") {
		t.Fatalf("the native hunt found no violation: %s", native[len(native)-1])
	}
	wasm := wasmLines(t)
	if len(wasm) != len(native) {
		t.Fatalf("wasm printed %d parity lines, native %d:\n%s", len(wasm), len(native), strings.Join(wasm, "\n"))
	}
	for i := range native {
		if native[i] != wasm[i] {
			t.Errorf("differs:\n  native %s\n  wasm   %s", native[i], wasm[i])
		}
	}
	t.Logf("%d cases identical natively and in WebAssembly", len(native))
}

// wasmLines runs TestParityCases under js/wasm and returns its parity lines.
func wasmLines(t *testing.T) []string {
	t.Helper()
	gobin, err := exec.LookPath("go")
	if err != nil {
		t.Fatalf("go is not on PATH: %v", err)
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Fatalf("node is not on PATH: %v", err)
	}
	execDir := wasmExecDir(t, gobin)
	cmd := exec.Command(gobin, "test", "-v", "-tags", "mutation", "-count=1", "-run", "^TestParityCases$", ".") //nolint:gosec // runs the go tool found on PATH
	cmd.Env = append(os.Environ(), "GOOS=js", "GOARCH=wasm",
		"PATH="+execDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("js/wasm run failed: %v\n%s\n%s", err, stdout.String(), stderr.String())
	}
	var lines []string
	for _, l := range strings.Split(stdout.String(), "\n") {
		if strings.HasPrefix(l, parityMarker+" ") {
			lines = append(lines, l)
		}
	}
	return lines
}

// wasmExecDir finds go_js_wasm_exec: lib/wasm since Go 1.24, misc/wasm before.
func wasmExecDir(t *testing.T, gobin string) string {
	t.Helper()
	out, err := exec.Command(gobin, "env", "GOROOT").Output() //nolint:gosec // runs the go tool found on PATH
	if err != nil {
		t.Fatalf("go env GOROOT: %v", err)
	}
	root := strings.TrimSpace(string(out))
	for _, dir := range []string{"lib/wasm", "misc/wasm"} {
		p := filepath.Join(root, dir)
		if _, err := os.Stat(filepath.Join(p, "go_js_wasm_exec")); err == nil {
			return p
		}
	}
	t.Fatalf("go_js_wasm_exec not found under %s/lib/wasm or %s/misc/wasm", root, root)
	return ""
}
