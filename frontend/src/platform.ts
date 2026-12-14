// WKWebView and Safari expose MacIntel on both chip families. The native
// backend, never the browser user agent, selects an architecture for updates.
export const isMac = typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform);
export const primaryKey = isMac ? '⌘' : 'Ctrl';
