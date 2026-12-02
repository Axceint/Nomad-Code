import { expect, test, type Browser } from '@playwright/test'
import { projectUrl, typeAtEnd } from './helpers'

async function userContext(browser: Browser, name: string, color: string) {
  const ctx = await browser.newContext()
  await ctx.addInitScript((user) => localStorage.setItem('nomad:user', user), JSON.stringify({ name, color }))
  return ctx
}

test('remote users show up with names, colors, cursors and their open file', async ({ browser }) => {
  const url = projectUrl(`e2e-presence-${Date.now()}`)
  const ctxA = await userContext(browser, 'Alice', '#e06c75')
  const ctxB = await userContext(browser, 'Bob', '#61afef')
  const a = await ctxA.newPage()
  const b = await ctxB.newPage()
  await a.goto(url)
  await b.goto(url)
  await expect(a.getByRole('status')).toHaveText('connected')
  await expect(b.getByRole('status')).toHaveText('connected')

  // Presence list: B sees itself and Alice, with the file Alice has open.
  const peers = b.getByTestId('peer')
  await expect(peers).toHaveCount(2)
  await expect(peers.nth(0)).toContainText('Bob (you)')
  await expect(peers.nth(1)).toContainText('Alice')
  await expect(peers.nth(1)).toContainText('README.md')
  await expect(peers.nth(1).locator('.dot')).toHaveCSS('background-color', 'rgb(224, 108, 117)')

  // Live cursor: once Alice types, B renders her caret labelled with her name.
  await typeAtEnd(a, 'hi')
  const aliceCaret = b.locator('.cm-ySelectionInfo', { hasText: 'Alice' })
  await expect(aliceCaret).toBeVisible()

  // Alice switches files: her caret leaves B's README view and the list follows her.
  await a.getByRole('button', { name: 'greet.ts' }).click()
  await expect(peers.nth(1)).toContainText('src/greet.ts')
  await expect(aliceCaret).toHaveCount(0)

  // Alice leaves: she disappears from B's list.
  await ctxA.close()
  await expect(peers).toHaveCount(1)
  await ctxB.close()
})
