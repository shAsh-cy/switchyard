// Records the curated story traces into src/fixtures/ from the Go simulator.
// Run from web/: npm run gen:fixtures (needs Go). The work is done by
// scripts/record-fixtures.sh at the repository root; see its header for the
// environment variables, for example MUTATION=M05.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../scripts/record-fixtures.sh", import.meta.url));
const r = spawnSync("bash", [script], { stdio: "inherit" });
process.exit(r.status ?? 1);
