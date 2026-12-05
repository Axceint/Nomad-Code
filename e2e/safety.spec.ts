import { expect, test } from '@playwright/test'
import { projectUrl } from './helpers'

test('a ?relay= link cannot redirect the app to another server', async ({ page }) => {
  const attempted: string[] = []
  // Any socket that is not the configured relay is a failure; a hostile address must never be dialled.
  await page.routeWebSocket(/^(?!.*:1240).*/, (ws) => {
    attempted.push(ws.url())
    ws.close()
  })
  await page.goto(`${projectUrl(`e2e-safety-${Date.now()}`)}&relay=${encodeURIComponent('ws://127.0.0.1:9')}`)
  await expect(page.getByRole('status')).toHaveText('connected') // still the build-time relay
  expect(attempted).toEqual([])
})

test('an invalid project name shows an error and never opens a connection', async ({ page }) => {
  let sockets = 0
  await page.routeWebSocket(/.*/, (ws) => {
    sockets++
    ws.close()
  })
  await page.goto(`/?project=${'x'.repeat(300)}`)
  await expect(page.getByRole('alert').filter({ hasText: 'valid project name' })).toBeVisible()
  await page.waitForTimeout(500)
  expect(sockets).toBe(0)
})
