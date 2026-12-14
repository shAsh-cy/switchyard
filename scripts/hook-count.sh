#!/usr/bin/env bash
# Counts React hook call sites in the web app's source, tests and generated
# code excluded: one line per hook name with its count, then the total. A
# call is a hook name followed by "(" or by type arguments ("<"); a
# definition (function useX) is not a call. docs/QUALITY.md reports these.
set -euo pipefail
cd "$(dirname "$0")/../web/src"
# shellcheck disable=SC2016 # $1 belongs to perl, not to the shell.
program='while (/(?<![\w.])(?<!function )(?:React\.)?(use[A-Z]\w*)\s*[(<]/g) { print "$1\n" }'
find . \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.test.ts' ! -name '*.test.tsx' ! -path './gen/*' -print0 |
  xargs -0 perl -ne "${program}" |
  sort | uniq -c | sort -k1,1nr -k2 |
  awk '{ printf "%-24s %d\n", $2, $1; total += $1 } END { printf "%-24s %d\n", "total", total }'
