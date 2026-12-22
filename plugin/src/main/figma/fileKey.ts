let cachedFallbackFileKey: string | null = null;

const generateFallbackFileKey = (): string => {
  const random = Math.random().toString(36).slice(2, 10);
  return `unsaved-${Date.now().toString(36)}-${random}`;
};

export const getFileKey = (): string => {
  // figma.fileKey is available for saved files; otherwise we generate a
  // session-scoped fallback so unsaved files (and files with duplicate names)
  // still get a stable, unique identifier for this plugin instance.
  try {
    if (typeof figma.fileKey === "string" && figma.fileKey) {
      return figma.fileKey;
    }
  } catch {
    // fileKey may not be available in all contexts
  }
  if (!cachedFallbackFileKey) {
    cachedFallbackFileKey = generateFallbackFileKey();
    console.warn(
      `[figma-mcp-bridge] figma.fileKey unavailable for "${figma.root.name}". ` +
        `Using session fallback key "${cachedFallbackFileKey}". ` +
        `If you encounter this in a built plugin, please report at ` +
        `https://github.com/gethopp/figma-mcp-bridge/issues with steps to reproduce.`
    );
  }
  return cachedFallbackFileKey;
};

export const resetFallbackFileKeyForTests = (): void => {
  cachedFallbackFileKey = null;
};
