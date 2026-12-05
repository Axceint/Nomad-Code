import os from 'node:os'
import path from 'node:path'
import { defineConfig } from '@playwright/test'

export const E2E_RELAY_PORT = 1240
// The e2e relay requires access tokens, so every browser test goes through the real auth path.
export const E2E_SECRET = 'e2e-only-secret-not-used-anywhere-else-0123456789'
// Own port, never reused: a different app already listening on 3000 would otherwise be tested by mistake.
const E2E_WEB_PORT = 3100

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  use: {
    baseURL: `http://localhost:${E2E_WEB_PORT}`,
    // Use the locally installed Chrome instead of downloading a bundled browser.
    channel: 'chrome',
  },
  webServer: [
    {
      command: 'node server/src/index.ts',
      port: E2E_RELAY_PORT,
      env: { PORT: String(E2E_RELAY_PORT), DATA_DIR: path.join(os.tmpdir(), 'nomad-e2e-relay'), RELAY_SECRET: E2E_SECRET },
      reuseExistingServer: false,
    },
    {
      // Production build: the service worker only registers outside dev mode.
      command: `npx next build && npx next start -p ${E2E_WEB_PORT}`,
      // The relay address is baked in at build time; the app has no URL parameter for it.
      env: { NEXT_PUBLIC_RELAY_URL: `ws://localhost:${E2E_RELAY_PORT}` },
      url: `http://localhost:${E2E_WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
})
