# 0003 Web dependencies

Status: accepted

Runtime dependencies are `react` and `react-dom` only. Everything else is a
development dependency, pinned exactly in `web/package.json` with
`save-exact=true`, and locked in `web/package-lock.json`.

| Package | Why |
|---|---|
| react, react-dom 19.3.1 | View layer. Engines are plain classes, so React is replaceable. |
| vite 8.4.1, @vitejs/plugin-react 6.3.1 | Build and dev server with content-hashed output. |
| tailwindcss 4.3.5, @tailwindcss/vite | Utility CSS on top of design tokens defined as CSS variables. |
| typescript 5.9.3 | Type checking. |
| eslint 9.39.5, @eslint/js, typescript-eslint 8.74.0, eslint-plugin-jsx-a11y, eslint-plugin-react-hooks, globals | Lint, including accessibility rules. |
| vitest 5.1.2, jsdom | Unit tests for the decoder, playback controller, and URL state. |
| @playwright/test 1.65.2 | End-to-end flow and screenshots. |
| openapi-typescript 7.13.0 | Generates API types from `api/openapi.yaml`. |
| @vitest/coverage-v8 5.1.2 | Line coverage of `src/engine` for `make coverage`; its version must equal vitest's. |
| jscpd 5.4.3 | Duplicated-code measurement for Go and TypeScript in `make coverage`. A self-contained binary per platform, no runtime dependencies. |
| lighthouse 13.7.0 | Performance and accessibility scores of the production build (`make lighthouse`), run in Playwright's Chromium. |

Version pins below the latest release, with reasons:

- TypeScript 5.9.3 instead of 7.0: `openapi-typescript` 7.13 declares a peer
  dependency on TypeScript 5 and `typescript-eslint` 8.74 supports below 6.1.
- ESLint 9 instead of 10: `eslint-plugin-jsx-a11y` 6.10.2 declares support up
  to ESLint 9. npm marks ESLint 9.39.5 deprecated; it is a development tool
  and is not shipped. Revisit when jsx-a11y supports ESLint 10.

No chart, graph, or animation library: the timeline is hand-written Canvas 2D.
