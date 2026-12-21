interface ImportMetaEnv {
  /**
   * WebSocket endpoint of the bridge server. Overrides the built-in default.
   * A custom endpoint must also be listed in manifest.json's
   * networkAccess.allowedDomains.
   */
  readonly VITE_FIGMA_BRIDGE_WS?: string;
  /** Optional shared token sent as `?token=` when server sets FIGMA_BRIDGE_TOKEN. */
  readonly VITE_FIGMA_BRIDGE_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare const __PLUGIN_VERSION__: string;
