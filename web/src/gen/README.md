# Generated files

Do not edit these by hand. Each is written by a committed command.

| File | Command |
|---|---|
| `constants.ts` | `make gen` (tools/gents) |
| `api.ts` | `make gen` (openapi-typescript over api/openapi.yaml) |
| `mutations.json` | `make mutation-table` |
| `soak.json` | the soak of the final code; `measured: false` until then. When measured, `result` holds the JSON printed by `switchyard-sim search --json`, and `command`, `commit`, `build`, and `generated_at` say how it was produced |
