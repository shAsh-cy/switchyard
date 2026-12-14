//go:build js && wasm

package main

import (
	"strconv"
	"syscall/js"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
)

// Argument counts of the exported functions, without the optional
// workload object that may follow.
const (
	replayArgs = 3
	huntArgc   = 5
)

// workloadArg reads the optional workload object at args[i].
func workloadArg(args []js.Value, i int) workload {
	if len(args) <= i || args[i].Type() != js.TypeObject {
		return workload{}
	}
	field := func(name string) int {
		v := args[i].Get(name)
		if v.Type() != js.TypeNumber {
			return 0
		}
		return v.Int()
	}
	return workload{
		payments: field("payments"), accounts: field("accounts"), banks: field("banks"),
		faultPhaseMs: field("faultPhaseMs"),
	}
}

func main() {
	api := js.Global().Get("Object").New()
	api.Set("replay", js.FuncOf(jsReplay))
	api.Set("hunt", js.FuncOf(jsHunt))
	api.Set("version", js.FuncOf(jsVersion))
	js.Global().Set("switchyard", api)
	// The functions above run on calls from JavaScript; main must not return.
	select {}
}

func object(fields map[string]any) js.Value {
	o := js.Global().Get("Object").New()
	for k, v := range fields {
		o.Set(k, v)
	}
	return o
}

func failure(err error) js.Value {
	return object(map[string]any{"error": err.Error()})
}

func usage(name string, want int) js.Value {
	return object(map[string]any{"error": name + " takes " + strconv.Itoa(want) +
		" arguments and an optional workload object"})
}

func jsReplay(_ js.Value, args []js.Value) any {
	if len(args) != replayArgs && len(args) != replayArgs+1 {
		return usage("replay", replayArgs)
	}
	out, err := replay(args[0].String(), args[1].String(), args[2].String(), workloadArg(args, replayArgs))
	if err != nil {
		return failure(err)
	}
	buf := js.Global().Get("Uint8Array").New(len(out.Trace))
	js.CopyBytesToJS(buf, out.Trace)
	return object(map[string]any{
		"trace":     buf,
		"stateHash": world.Hex64(out.Result.StateHash),
		"events":    float64(out.Result.Events),
	})
}

func jsHunt(_ js.Value, args []js.Value) any {
	if len(args) != huntArgc && len(args) != huntArgc+1 {
		return usage("hunt", huntArgc)
	}
	r, err := hunt(huntArgs{
		start: args[0].String(), step: args[1].String(), maxMillis: args[2].Int(),
		profile: args[3].String(), mutations: args[4].String(), workload: workloadArg(args, huntArgc),
		now: time.Now,
	})
	if err != nil {
		return failure(err)
	}
	res := map[string]any{
		"seedsTried": float64(r.SeedsTried),
		"events":     float64(r.Events),
		"nextSeed":   strconv.FormatUint(r.NextSeed, 10),
		"found":      r.Found,
	}
	if r.Found {
		res["seed"] = strconv.FormatUint(r.Seed, 10)
		res["invariant"] = int(r.Violation.Invariant)
		res["txn"] = strconv.FormatUint(uint64(r.Violation.Txn), 10)
	}
	return object(res)
}

func jsVersion(js.Value, []js.Value) any {
	v := version()
	return object(map[string]any{"traceVersion": v.traceVersion, "mutations": v.mutations, "go": v.goVersion})
}
