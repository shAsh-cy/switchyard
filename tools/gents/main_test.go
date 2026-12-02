package main

import (
	"bytes"
	"go/constant"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// committedFile is the generated file, relative to this package.
var committedFile = filepath.Join("..", "..", "web", "src", "gen", "constants.ts")

// TestGeneratedFileIsCurrent fails when the committed TypeScript constants
// differ from what the Go source produces. Fix it with `make gen`.
func TestGeneratedFileIsCurrent(t *testing.T) {
	got, err := generate(sources)
	if err != nil {
		t.Fatalf("generate: %v", err)
	}
	want, err := os.ReadFile(committedFile)
	if err != nil {
		t.Fatalf("read committed file: %v", err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s is stale: run `make gen` and commit the result\n%s", committedFile, firstDifference(got, want))
	}
}

// TestOptionalSourceMayBeMissing checks that an optional package that does
// not exist is skipped, while a required one is an error.
func TestOptionalSourceMayBeMissing(t *testing.T) {
	const missing = "github.com/shAsh-cy/switchyard/internal/doesnotexist"
	base, err := generate(sources[:1])
	if err != nil {
		t.Fatalf("generate: %v", err)
	}
	withOptional, err := generate(append(sources[:1:1], source{path: missing, optional: true}))
	if err != nil {
		t.Fatalf("generate with optional source: %v", err)
	}
	if !bytes.Equal(base, withOptional) {
		t.Fatal("a missing optional source changed the output")
	}
	if _, err := generate([]source{{path: missing}}); err == nil {
		t.Fatal("a missing required source did not fail")
	}
}

func TestRenderConst(t *testing.T) {
	cases := []struct {
		val  constant.Value
		want string
		ok   bool
	}{
		{constant.MakeInt64(42), "42", true},
		{constant.MakeString("SWTR"), `"SWTR"`, true},
		{constant.MakeString("a\"b\U0001F600"), "\"a\\\"b\U0001F600\"", true},
		{constant.MakeFloat64(0.5), "", false},
		{constant.MakeBool(true), "", false},
	}
	for _, c := range cases {
		got, ok := renderConst("X", c.val)
		if ok != c.ok || got.value != c.want {
			t.Errorf("renderConst(%v) = %q, %v; want %q, %v", c.val, got.value, ok, c.want, c.ok)
		}
	}
}

func TestExportName(t *testing.T) {
	if got := exportName("core", "StateInit"); got != "StateInit" {
		t.Errorf("core prefix: got %q", got)
	}
	if got := exportName("trace", "RecordSize"); got != "TraceRecordSize" {
		t.Errorf("trace prefix: got %q", got)
	}
}

// TestGroups checks that a group collects unexported constants by prefix in
// declaration order, and that a prefix matching nothing is an error.
func TestGroups(t *testing.T) {
	const tracePkg = "github.com/shAsh-cy/switchyard/internal/trace"
	got, err := generate([]source{{path: tracePkg, groupsOnly: true, groups: []group{
		{prefix: "rec", name: "RecordOffset"},
	}}})
	if err != nil {
		t.Fatalf("generate: %v", err)
	}
	for _, want := range []string{
		"export const TraceRecordOffset = {\n  time: 0,\n  cause: 8,",
		"  msgID: 24,\n",
		"  flags: 63,\n} as const;\n",
	} {
		if !bytes.Contains(got, []byte(want)) {
			t.Errorf("output lacks %q:\n%s", want, got)
		}
	}
	if bytes.Contains(got, []byte("TraceVersion")) {
		t.Error("groupsOnly emitted the exported constants")
	}
	if _, err := generate([]source{{path: tracePkg, groups: []group{{prefix: "nothing", name: "X"}}}}); err == nil {
		t.Fatal("an empty group did not fail")
	}
}

func TestLowerFirst(t *testing.T) {
	for in, want := range map[string]string{"": "", "MsgID": "msgID", "x": "x"} {
		if got := lowerFirst(in); got != want {
			t.Errorf("lowerFirst(%q) = %q, want %q", in, got, want)
		}
	}
}

// firstDifference describes the first line at which got and want differ.
func firstDifference(got, want []byte) string {
	g := bytes.Split(got, []byte("\n"))
	w := bytes.Split(want, []byte("\n"))
	for i := 0; i < len(g) || i < len(w); i++ {
		var gl, wl []byte
		if i < len(g) {
			gl = g[i]
		}
		if i < len(w) {
			wl = w[i]
		}
		if !bytes.Equal(gl, wl) {
			return "line " + strconv.Itoa(i+1) + ":\n  generated: " + string(gl) + "\n  committed: " + string(wl)
		}
	}
	return "files differ"
}
