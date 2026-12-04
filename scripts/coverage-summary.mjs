// Writes coverage/summary.json from the outputs of scripts/coverage.sh and
// prints the duplication figures with the largest clones.
//
// Usage: node scripts/coverage-summary.mjs <coverage dir>
// The pass or fail status of each part comes from the environment
// (GO_STATUS, WEB_STATUS, DUP_GO_STATUS, DUP_TS_STATUS).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WORST_CLONES = 5;
const dir = process.argv[2];
if (dir === undefined) {
  console.error("usage: node scripts/coverage-summary.mjs <coverage dir>");
  process.exit(2);
}

const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);

const goReport = read(join(dir, "go.json"));
const go = goReport && {
  minimum: goReport.minimum,
  percent: round(goReport.total.percent),
  statements: goReport.total.statements,
  covered: goReport.total.covered,
  below: goReport.packages.filter((p) => p.percent < goReport.minimum).map((p) => ({ package: p.package, percent: round(p.percent) })),
};

const webReport = read(join(dir, "web", "coverage-summary.json"));
const web = webReport && {
  scope: "web/src/engine",
  lines: webReport.total.lines,
  files: Object.entries(webReport)
    .filter(([name]) => name !== "total")
    .map(([name, s]) => ({ file: name.slice(name.indexOf("src/engine/")), lines: s.lines.pct }))
    .sort((a, b) => a.lines - b.lines),
};

function duplication(lang) {
  const report = read(join(dir, "duplication", lang, "jscpd-report.json"));
  if (report === null) return null;
  const total = report.statistics.total;
  const clones = report.duplicates
    .map((d) => ({
      lines: d.lines,
      tokens: d.tokens,
      first: `${d.firstFile.name}:${d.firstFile.start}-${d.firstFile.end}`,
      second: `${d.secondFile.name}:${d.secondFile.start}-${d.secondFile.end}`,
    }))
    .sort((a, b) => b.lines - a.lines || a.first.localeCompare(b.first));
  return {
    percent: round2(total.percentage),
    lines: total.lines,
    duplicatedLines: total.duplicatedLines,
    files: total.sources,
    clones: total.clones,
    worst: clones.slice(0, WORST_CLONES),
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round(n) {
  return Math.round(n * 10) / 10;
}

const summary = {
  go: { status: process.env.GO_STATUS ?? "unknown", ...go },
  web: { status: process.env.WEB_STATUS ?? "unknown", ...web },
  duplication: {
    go: { status: process.env.DUP_GO_STATUS ?? "unknown", ...duplication("go") },
    ts: { status: process.env.DUP_TS_STATUS ?? "unknown", ...duplication("ts") },
  },
};
writeFileSync(join(dir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);

const line = (name, status, value) => console.log(`${name.padEnd(28)} ${String(value).padStart(8)}  ${status}`);
line("Go statements, internal/", summary.go.status, go ? `${go.percent}%` : "n/a");
line("Web lines, src/engine", summary.web.status, web ? `${web.lines.pct}%` : "n/a");
for (const lang of ["go", "ts"]) {
  const d = summary.duplication[lang];
  line(`Duplicated lines, ${lang}`, d.status, d.percent === undefined ? "n/a" : `${d.percent}%`);
  for (const c of d.worst ?? []) console.log(`    ${c.lines} lines: ${c.first} and ${c.second}`);
}
console.log(`wrote ${join(dir, "summary.json")}`);
