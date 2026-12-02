import { expect, test } from '@playwright/test'
import { editorText, projectUrl, typeAtEnd } from './helpers'

test('Ctrl+Z undoes only your own typing, and history survives switching files', async ({ browser }) => {
  const url = projectUrl(`e2e-undo-${Date.now()}`)
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const a = await ctxA.newPage()
  const b = await ctxB.newPage()
  await a.goto(url)
  await b.goto(url)
  await expect(a.getByRole('status')).toHaveText('connected')
  await expect(b.getByRole('status')).toHaveText('connected')

  await typeAtEnd(a, 'AAA')
  await expect.poll(() => editorText(b)).toContain('AAA')
  await typeAtEnd(b, 'BBB')
  await expect.poll(() => editorText(a)).toContain('AAABBB')

  await a.locator('.cm-content').click()
  await a.keyboard.press('Control+z')
  for (const page of [a, b]) {
    await expect.poll(() => editorText(page)).toContain('BBB')
    await expect.poll(() => editorText(page)).not.toContain('AAA')
  }

  // A types, leaves the file, comes back: Ctrl+Z still knows about it.
  await typeAtEnd(a, 'KEEP')
  await a.getByRole('button', { name: 'greet.ts' }).click()
  await a.getByRole('button', { name: 'README.md' }).click()
  await a.locator('.cm-content').click()
  await a.keyboard.press('Control+z')
  await expect.poll(() => editorText(b)).not.toContain('KEEP')
  expect(await editorText(b)).toContain('BBB')

  await ctxA.close()
  await ctxB.close()
})
