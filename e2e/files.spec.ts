import { expect, test, type Page } from '@playwright/test'
import { editorText, projectUrl, typeAtEnd } from './helpers'

async function submitPath(page: Page, path: string) {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Path' }).fill(path)
  await dialog.getByRole('textbox', { name: 'Path' }).press('Enter')
  await expect(dialog).toHaveCount(0)
}

test('files can be created, renamed and deleted, and everyone sees it', async ({ browser }) => {
  const url = projectUrl(`e2e-files-${Date.now()}`)
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const a = await ctxA.newPage()
  const b = await ctxB.newPage()
  await a.goto(url)
  await b.goto(url)
  await expect(a.getByRole('status')).toHaveText('connected')
  await expect(b.getByRole('status')).toHaveText('connected')

  await a.getByRole('button', { name: 'New file' }).click()
  // An unusable path is refused in place, with the dialog still open.
  await a.getByRole('dialog').getByRole('textbox', { name: 'Path' }).fill(' / ')
  await a.getByRole('dialog').getByRole('button', { name: 'Create' }).click()
  await expect(a.getByRole('dialog').getByRole('textbox', { name: 'Path' })).toHaveAttribute('aria-invalid', 'true')
  await submitPath(a, ' notes//todo.md ')
  await expect(a.locator('.path-name')).toHaveText('notes/todo.md')
  await expect(b.getByRole('button', { name: 'todo.md' })).toBeVisible()
  await typeAtEnd(a, 'buy milk')

  await a.getByRole('button', { name: 'Rename', exact: true }).click()
  await submitPath(a, 'notes/done.md')
  await expect(b.getByRole('button', { name: 'done.md' })).toBeVisible()
  await expect(b.getByRole('button', { name: 'todo.md' })).toHaveCount(0)
  await b.getByRole('button', { name: 'done.md' }).click()
  await expect.poll(() => editorText(b)).toContain('buy milk')

  // Asking for a path that exists opens that file instead of making a second one.
  await a.getByRole('button', { name: 'New file' }).click()
  await submitPath(a, 'README.md')
  await expect(a.locator('.path-name')).toHaveText('README.md')
  await expect(a.getByRole('button', { name: 'README.md' })).toHaveCount(1)

  // Cancelling a delete changes nothing; confirming removes the file for B too, who had it open.
  await a.getByRole('button', { name: 'done.md' }).click()
  await a.getByRole('button', { name: 'Delete', exact: true }).click()
  await a.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(a.locator('.path-name')).toHaveText('notes/done.md')
  await a.getByRole('button', { name: 'Delete', exact: true }).click()
  await a.getByRole('dialog').getByRole('button', { name: 'Delete file' }).click()
  for (const page of [a, b]) {
    await expect(page.getByRole('button', { name: 'done.md' })).toHaveCount(0)
    await expect(page.locator('.path-name')).not.toHaveText('notes/done.md')
  }

  await ctxA.close()
  await ctxB.close()
})

test('people can set their name and color, and the invite link carries access', async ({ page, browser }) => {
  const room = `e2e-name-${Date.now()}`
  await page.goto(projectUrl(room))
  await expect(page.getByRole('status')).toHaveText('connected')

  await page.getByTestId('peer').getByRole('button').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Grace Hopper')
  await dialog.getByRole('radio', { name: '#2f5fc4' }).check()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByTestId('peer')).toContainText('Grace Hopper (you)')
  await expect(page.getByTestId('peer').locator('.dot')).toHaveCSS('background-color', 'rgb(47, 95, 196)')
  expect(await page.evaluate(() => localStorage.getItem('nomad:user'))).toContain('Grace Hopper')

  await page.getByRole('button', { name: 'Invite people' }).click()
  const link = await page.getByRole('textbox', { name: 'Project link' }).inputValue()
  expect(link).toContain(`?project=${room}#token=`)
  // The link works on its own in a fresh browser profile.
  const other = await (await browser.newContext()).newPage()
  await other.goto(link.replace(/^https?:\/\/[^/]+/, ''))
  await expect(other.getByRole('status')).toHaveText('connected')
  await other.context().close()
})
