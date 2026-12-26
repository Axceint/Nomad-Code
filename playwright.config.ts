import os from 'node:os'
import path from 'node:path'
import { defineConfig } from '@playwright/test'

export const E2E_RELAY_PORT = 1240
// The e2e relay requires access tokens, so every browser test goes through the real auth path.
export const E2E_SECRET = 'e2e-only-secret-not-used-anywhere-else-0123456789'
/** A stand-in for GitHub (e2e/fakeGithub.ts): sign-in page, repositories, trees and commits. */
export const E2E_GITHUB = 'http://localhost:1241'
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
    { command: 'node e2e/fakeGithub.ts', url: E2E_GITHUB, reuseExistingServer: false },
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
      env: {
        NEXT_PUBLIC_RELAY_URL: `ws://localhost:${E2E_RELAY_PORT}`,
        RELAY_SECRET: E2E_SECRET,
        APP_URL: `http://localhost:${E2E_WEB_PORT}`,
        GITHUB_CLIENT_ID: 'e2e-client',
        GITHUB_CLIENT_SECRET: 'e2e-client-secret',
        GITHUB_APP_SLUG: 'nomad-e2e',
        GITHUB_WEB_URL: E2E_GITHUB,
        GITHUB_API_URL: E2E_GITHUB,
      },
      url: `http://localhost:${E2E_WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
})
