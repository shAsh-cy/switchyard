/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the sandbox API, for example https://api.example.org. */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
