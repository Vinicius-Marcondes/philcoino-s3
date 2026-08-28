/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where `./pc dev` should reach the machine. Defaults to the mDNS name; set
   *  it to a raw IP when the browser's resolver will not do mDNS — see
   *  docs/04-app.md. Only read in development. */
  readonly VITE_MACHINE_HOST?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
