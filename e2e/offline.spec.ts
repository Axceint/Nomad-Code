import { expect, test, type Page } from '@playwright/test'
import { E2E_RELAY_PORT } from '../playwright.config'

const RELAY = `ws://localhost:${E2E_RELAY_PORT}`

/** Document text as CodeMirror shows it, minus remote-cursor widgets. */
function editorText(page: Page) {
  return page.evaluate(() => {
    const content = document.querySelector('.cm-content')!.cloneNode(true) as HTMLElement
    content.querySelectorAll('.cm-ySelectionCaret').forEach((e) => e.remove())
    return [...content.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n')
  })
}

async function typeAtEnd(page: Page, s: string) {
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(s)
}

test('offline edits survive a reload and merge on reconnect', async ({ browser }) => {
  const room = `e2e-offline-${Date.now()}`
  const url = `/?project=${room}&relay=${encodeURIComponent(RELAY)}`

  // Separate contexts = separate IndexedDB and no shared BroadcastChannel: two independent users.
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  let relayBlocked = false
  await ctxA.routeWebSocket(new RegExp(`:${E2E_RELAY_PORT}/`), (ws) => {
    if (relayBlocked) ws.close()
    else ws.connectToServer()
  })
  const a = await ctxA.newPage()
  const b = await ctxB.newPage()
  await a.goto(url)
  await b.goto(url)
  await expect(a.getByRole('status')).toHaveText('connected')
  await expect(b.getByRole('status')).toHaveText('connected')

  // 1. A loses the network and keeps editing; B keeps editing online.
  await ctxA.setOffline(true)
  await expect(a.getByRole('status')).toHaveText('disconnected')
  await typeAtEnd(a, 'OFFLINE-A-1')
  await typeAtEnd(b, 'ONLINE-B')
  await a.waitForTimeout(500)
  expect(await editorText(b)).not.toContain('OFFLINE-A-1')

  // 2. A reloads while the relay is still unreachable: only IndexedDB can bring the edit back.
  relayBlocked = true
  await ctxA.setOffline(false)
  await a.reload()
  await a.locator('.cm-content').waitFor()
  await expect.poll(() => editorText(a)).toContain('OFFLINE-A-1')
  await typeAtEnd(a, ' OFFLINE-A-2')
  await a.waitForTimeout(500)
  expect(await editorText(b)).not.toContain('OFFLINE-A')
  await expect(a.getByRole('status')).not.toHaveText('connected')

  // 3. Relay reachable again: both sides merge with nothing lost.
  relayBlocked = false
  await expect(a.getByRole('status')).toHaveText('connected', { timeout: 15_000 })
  await expect.poll(async () => (await editorText(a)) === (await editorText(b)), { timeout: 10_000 }).toBe(true)
  const merged = await editorText(a)
  for (const s of ['OFFLINE-A-1', 'OFFLINE-A-2', 'ONLINE-B', '# Demo project']) expect(merged).toContain(s)

  await ctxA.close()
  await ctxB.close()
})
