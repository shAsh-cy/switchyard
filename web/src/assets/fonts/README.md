# Fonts

Two variable fonts, self-hosted so the page loads nothing from another origin
(the CSP sets `font-src 'self'`). Both are under the SIL Open Font License 1.1;
the licence texts are beside them.

| File | Font | Source | Axes kept | Size |
|---|---|---|---|---|
| `inter-var.woff2` | Inter 4.1 | github.com/rsms/inter, release v4.1, `InterVariable.ttf` | wght 400 to 700 (opsz pinned to 14) | 18.7 KB |
| `jetbrains-mono-var.woff2` | JetBrains Mono 2.304 | github.com/JetBrains/JetBrainsMono, release v2.304, `JetBrainsMono[wght].ttf` | wght 400 to 700 | 9.5 KB |

Licences: `Inter-OFL.txt`, `JetBrainsMono-OFL.txt`. Neither font declares a
Reserved Font Name, so the subsets keep their family names.

## How they were made

With fontTools 4.69 (`pip install fonttools brotli`): restrict the weight axis
with `fontTools.varLib.instancer.instantiateVariableFont`, then subset with
`fontTools.subset` to WOFF2 without hinting, keeping these code points:

```
U+0020-007E (Basic Latin), U+00A0, U+00A9, U+00B1, U+00B7, U+00D7,
U+2013, U+2018-201D, U+2022, U+2026, U+2190-2193, U+2212, U+20B9 (rupee)
```

Layout features kept: Inter `kern liga calt ccmp locl mark mkmk tnum case`;
JetBrains Mono `kern ccmp locl mark mkmk zero`. JetBrains Mono has no rupee
glyph; the mono stack in `src/ui/tokens.css` falls back to Inter for it.

To add characters, rerun the subset from the upstream release with the extra
code points and keep the two files under 150 KB together.
