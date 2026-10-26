interface ImportMetaEnv {
  /** Optional API origin for the realtime connection (split hosting, e.g. Vercel + Render). */
  readonly VITE_API_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
