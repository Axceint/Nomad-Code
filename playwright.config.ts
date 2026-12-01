import os from 'node:os'
import path from 'node:path'
import { defineConfig } from '@playwright/test'

export const E2E_RELAY_PORT = 1240

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  use: {
    baseURL: 'http://localhost:3000',
    // Use the locally installed Chrome instead of downloading a bundled browser.
    channel: 'chrome',
  },
  webServer: [
    {
      command: 'node server/src/index.ts',
      port: E2E_RELAY_PORT,
      env: { PORT: String(E2E_RELAY_PORT), DATA_DIR: path.join(os.tmpdir(), 'nomad-e2e-relay') },
      reuseExistingServer: false,
    },
    {
      command: 'npm run dev',
      url: 'http://localhost:3000',
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
})
