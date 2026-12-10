// The one port/URL every spec that uses the shared, global-setup-created
// family agrees on. playwright.config.ts uses SHARED_PORT for its baseURL
// and webServer; specs that open a second browser context (which does not
// inherit config's baseURL automatically) pass SHARED_BASE_URL explicitly.
export const SHARED_PORT = 3401;
export const SHARED_BASE_URL = `http://localhost:${SHARED_PORT}`;
