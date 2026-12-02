package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
)

// errJSONShape reports JSON that is neither an object nor an array of
// objects.
var errJSONShape = errors.New("benchfmt: JSON must be an object or an array of objects")

// jsonToMarkdown renders the output of `switchyard-sim bench --json`
// without assuming its field names. An object becomes a Field/Value table
// with nested objects flattened to dotted names; each field holding an
// array of objects becomes its own table. A top-level array of objects
// becomes one table. Columns are sorted by name so the output is stable.
func jsonToMarkdown(r io.Reader, w io.Writer) error {
	dec := json.NewDecoder(r)
	dec.UseNumber()
	var doc any
	if err := dec.Decode(&doc); err != nil {
		return fmt.Errorf("benchfmt: decode JSON: %w", err)
	}
	var b strings.Builder
	switch v := doc.(type) {
	case map[string]any:
		writeObject(&b, v)
	case []any:
		if !writeArrayTable(&b, v) {
			return errJSONShape
		}
	default:
		return errJSONShape
	}
	_, err := io.WriteString(w, b.String())
	return err
}

func writeObject(b *strings.Builder, obj map[string]any) {
	var scalars [][]string
	flatten("", obj, &scalars)
	if len(scalars) > 0 {
		writeTable(b, []string{"Field", "Value"}, scalars)
	}
	for _, k := range sortedKeys(obj) {
		arr, ok := obj[k].([]any)
		if !ok || !isObjectArray(arr) {
			continue
		}
		fmt.Fprintf(b, "\n%s:\n\n", k)
		writeArrayTable(b, arr)
	}
}

// flatten appends the scalar fields of obj as (dotted name, value) rows.
// Arrays of objects are left for writeObject; other arrays are rendered
// inline.
func flatten(prefix string, obj map[string]any, rows *[][]string) {
	for _, k := range sortedKeys(obj) {
		name := prefix + k
		switch v := obj[k].(type) {
		case map[string]any:
			flatten(name+".", v, rows)
		case []any:
			if !isObjectArray(v) || prefix != "" {
				*rows = append(*rows, []string{"`" + name + "`", scalar(v)})
			}
		default:
			*rows = append(*rows, []string{"`" + name + "`", scalar(v)})
		}
	}
}

// writeArrayTable writes an array of objects as one table. It returns
// false when an element is not an object.
func writeArrayTable(b *strings.Builder, arr []any) bool {
	if !isObjectArray(arr) {
		return false
	}
	var cols []string
	for _, el := range arr {
		for _, k := range sortedKeys(el.(map[string]any)) {
			if !slices.Contains(cols, k) {
				cols = append(cols, k)
			}
		}
	}
	slices.Sort(cols)
	rows := make([][]string, 0, len(arr))
	for _, el := range arr {
		obj := el.(map[string]any)
		cells := make([]string, len(cols))
		for i, c := range cols {
			if v, ok := obj[c]; ok {
				cells[i] = scalar(v)
			}
		}
		rows = append(rows, cells)
	}
	writeTable(b, cols, rows)
	return true
}

func isObjectArray(arr []any) bool {
	if len(arr) == 0 {
		return false
	}
	for _, el := range arr {
		if _, ok := el.(map[string]any); !ok {
			return false
		}
	}
	return true
}

// scalar renders a JSON value exactly as it appeared: numbers keep their
// original digits because the decoder uses json.Number.
func scalar(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case json.Number:
		return x.String()
	default:
		out, err := json.Marshal(x)
		if err != nil {
			return fmt.Sprint(x)
		}
		return string(out)
	}
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

// writeTable writes a Markdown table. Pipes in cells are escaped.
func writeTable(b *strings.Builder, header []string, rows [][]string) {
	b.WriteString("| " + strings.Join(escapeCells(header), " | ") + " |\n|")
	for range header {
		b.WriteString("---|")
	}
	b.WriteString("\n")
	for _, r := range rows {
		b.WriteString("| " + strings.Join(escapeCells(r), " | ") + " |\n")
	}
}

func escapeCells(cells []string) []string {
	out := make([]string, len(cells))
	for i, c := range cells {
		out[i] = strings.ReplaceAll(c, "|", `\|`)
	}
	return out
}
