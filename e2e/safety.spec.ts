import { expect, test } from '@playwright/test'
import { E2E_RELAY_PORT } from '../playwright.config'
import { editorText, projectUrl, typeAtEnd } from './helpers'

test('a ?relay= link cannot redirect the app to another server', async ({ page }) => {
  const attempted: string[] = []
  // Any socket that is not the configured relay is a failure; a hostile address must never be dialled.
  await page.routeWebSocket(/^(?!.*:1240).*/, (ws) => {
    attempted.push(ws.url())
    ws.close()
  })
  await page.goto(projectUrl(`e2e-safety-${Date.now()}`, `&relay=${encodeURIComponent('ws://127.0.0.1:9')}`))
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

test('without a valid token the app says so, stops retrying, and keeps local edits', async ({ page }) => {
  let attempts = 0
  await page.routeWebSocket(new RegExp(`:${E2E_RELAY_PORT}/`), (ws) => {
    attempts++
    ws.connectToServer()
  })
  await page.goto('/?project=' + `e2e-denied-${Date.now()}`) // no #token
  await expect(page.getByRole('status')).toContainText('access denied')

  await typeAtEnd(page, 'LOCAL-ONLY')
  await page.waitForTimeout(3500) // y-websocket would have retried several times by now
  expect(attempts).toBe(1)
  await expect.poll(() => editorText(page)).toContain('LOCAL-ONLY')
})

test('the token is taken from the link, remembered, and removed from the address bar', async ({ page }) => {
  const room = `e2e-token-${Date.now()}`
  await page.goto(projectUrl(room))
  await expect(page.getByRole('status')).toHaveText('connected')
  expect(page.url()).not.toContain('#')

  await page.goto(`/?project=${room}`) // later visit without the link: the remembered token is used
  await expect(page.getByRole('status')).toHaveText('connected')
})
