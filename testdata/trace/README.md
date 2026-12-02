# Trace golden files

Binary traces in the format of [docs/TRACE_FORMAT.md](../../docs/TRACE_FORMAT.md).
The Go decoder (`internal/trace`) and the TypeScript decoder (`web/src/engine`)
are both tested against these files.

| File | Contents | Produced by |
|---|---|---|
| `posting.bin` | The worked example of TRACE_FORMAT.md: a header with seed 1, no mutations, profile digest 0, 5 nodes, 2 banks, then one `Posting` record (bank1 reserves 500.00 INR for txn 7 at 1.5 ms, cause 41). | Written by hand in Phase 0. Do not change it. |
| `all_kinds.bin` | A header with seed 42, mutations M01 and M04 (bits `18`), profile digest `0x0123456789abcdef`, 5 nodes, 2 banks, then 19 records that together use every `EventKind`, every event flag, a negative amount (a clock jump), and 64-bit values above 2^53. It is synthetic, not a protocol-correct run. | `go test ./internal/trace -run TestAllKindsGolden -update` |
| `all_kinds.json` | The decoded form of `all_kinds.bin`: its SHA-256, the header, and every record with every field. Fields of 8 bytes are decimal strings, because JavaScript numbers cannot hold every 64-bit value exactly. One-byte fields are numbers. | Same command as `all_kinds.bin`. |

`TestPostingGolden` asserts every field of `posting.bin` and that re-encoding
it reproduces the file byte for byte. `TestAllKindsGolden` fails if the
encoder output differs from `all_kinds.bin` or `all_kinds.json`; after an
intended format change, rerun it with `-update` and commit both files.
