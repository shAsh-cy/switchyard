// Picks the median of several Lighthouse JSON reports by performance score,
// writes it to <out.json>, prints the scores of every run and of the median,
// and fails when a median score is below its budget (LH_MIN_PERFORMANCE,
// LH_MIN_ACCESSIBILITY).
//
// Usage: node scripts/lighthouse-budget.mjs <out.json> <run.json>...
import { readFileSync, writeFileSync } from "node:fs";

const [out, ...paths] = process.argv.slice(2);
if (out === undefined || paths.length === 0) {
  console.error("usage: node scripts/lighthouse-budget.mjs <out.json> <run.json>...");
  process.exit(2);
}
const budget = {
  performance: Number(process.env.LH_MIN_PERFORMANCE),
  accessibility: Number(process.env.LH_MIN_ACCESSIBILITY),
};
const score = (report, id) => Math.round(report.categories[id].score * 100);

const runs = paths.map((path) => ({ text: readFileSync(path, "utf8") })).map((r) => ({ ...r, report: JSON.parse(r.text) }));
const ids = Object.keys(runs[0].report.categories);
runs.forEach((r, i) => console.log(`run ${i + 1}: ${ids.map((id) => `${id} ${score(r.report, id)}`).join(", ")}`));

const sorted = [...runs].sort((a, b) => score(a.report, "performance") - score(b.report, "performance"));
const median = sorted[Math.floor(sorted.length / 2)];
writeFileSync(out, median.text);

const report = median.report;
console.log(`median of ${runs.length} runs: Lighthouse ${report.lighthouseVersion}, ${report.requestedUrl}, ${report.configSettings.formFactor}`);
let failed = false;
for (const id of ids) {
  const min = budget[id];
  const value = score(report, id);
  const below = min !== undefined && !(value >= min);
  failed ||= below;
  const limit = min === undefined ? "" : `  (budget ${min})`;
  console.log(`  ${report.categories[id].title.padEnd(16)} ${String(value).padStart(3)}${limit}${below ? "  below budget" : ""}`);
}
console.log(`wrote ${out}`);
process.exit(failed ? 1 : 0);
