/**
 * Stable marker stored in the `link` field of VS Code embeddable elements.
 *
 * It is never actually loaded: it exists so the element passes Excalidraw's
 * embeddable URL validation and so the custom `renderEmbeddable` hook can
 * recognize VS Code elements. The real (expiring) preview URL is requested
 * from our backend at runtime and only kept in memory.
 */
export const VSCODE_MARKER_URL = "https://openlabs.live/builder/vscode";

/** Default size (scene units) of a VS Code element placed on the board. */
export const VSCODE_ELEMENT_SIZE = { width: 1000, height: 640 } as const;

/**
 * Dev-only override: if set (e.g. in `.env.local`), the embed uses this URL
 * directly instead of calling the backend. Never set in production builds.
 */
export const VSCODE_TEST_PREVIEW_URL = import.meta.env.VITE_VSCODE_TEST_URL as
  | string
  | undefined;
