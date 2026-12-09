/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the sandbox API, for example https://api.example.org. */
  readonly VITE_API_URL?: string;
  /**
   * "1" only in the end-to-end tests' build (playwright.config.ts): the timeline exposes what it drew to the tests
   * (Timeline). Production builds never set it, so the code that reads it is removed from them.
   */
  readonly VITE_LAYOUT_PROBE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
