import { expect, test } from '@playwright/test'
import { editorText, projectUrl, typeAtEnd } from './helpers'

test('the app opens from cold with no network at all, and keeps the local edits', async ({ browser }) => {
  const url = projectUrl(`e2e-shell-${Date.now()}`)
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await page.goto(url)
  await expect(page.getByRole('status')).toHaveText('connected')
  await typeAtEnd(page, 'KEPT-OFFLINE')

  // Wait until the worker controls the page and has cached the shell and its JS chunks.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const reg = await navigator.serviceWorker.getRegistration()
          const keys = (await (await caches.open('nomad-shell-v1')).keys()).map((r) => r.url)
          return !!reg?.active && keys.some((k) => k.endsWith('.js')) && keys.some((k) => !k.includes('/_next/'))
        }),
      { timeout: 15_000 },
    )
    .toBe(true)
  await page.waitForTimeout(500) // let IndexedDB flush the keystrokes

  // Total network loss: the Next.js server and the relay are both unreachable.
  await ctx.setOffline(true)
  await page.reload()
  await page.locator('.cm-content').waitFor()
  await expect.poll(() => editorText(page)).toContain('KEPT-OFFLINE')
  await expect(page.getByRole('status')).not.toHaveText('connected')

  // Still editable, and it merges once the network is back.
  await typeAtEnd(page, '+MORE')
  await ctx.setOffline(false)
  await expect(page.getByRole('status')).toHaveText('connected', { timeout: 20_000 })
  const other = await (await browser.newContext()).newPage()
  await other.goto(url)
  await other.locator('.cm-content').waitFor()
  await expect.poll(() => editorText(other), { timeout: 10_000 }).toContain('KEPT-OFFLINE+MORE')

  await ctx.close()
})
