import { expect, test, type Page } from '@playwright/test'
import { E2E_GITHUB } from '../playwright.config'
import { editorText, typeAtEnd } from './helpers'

// The relay keeps its data between runs, and the fake GitHub starts over: use a repository no run has used.
let next = Date.now()
const newRepo = () => String(next++ * 10 + test.info().parallelIndex)

const onGithub = async (page: Page, repo: string, branch = 'main') => (await page.request.get(`${E2E_GITHUB}/state/${repo}/${branch}`)).json()

async function openAs(page: Page, user: string, repo: string) {
  await page.goto(`/?project=gh-${repo}`)
  await page.getByRole('link', { name: 'Sign in with GitHub' }).click()
  await page.getByRole('link', { name: user }).click()
}

async function commit(page: Page, message: string) {
  await page.getByRole('button', { name: 'Commit', exact: true }).click()
  await page.getByRole('dialog').getByRole('textbox', { name: 'Message' }).fill(message)
  await page.getByRole('dialog').getByRole('button', { name: 'Commit', exact: true }).click()
}

test('two people open the same repository, edit it together and commit', async ({ browser }) => {
  const repo = newRepo()
  const [a, b] = [await (await browser.newContext()).newPage(), await (await browser.newContext()).newPage()]
  // At the same moment, so both may import it.
  await Promise.all([openAs(a, 'alice', repo), openAs(b, 'bob', repo)])
  for (const page of [a, b]) {
    await expect(page.getByRole('status')).toHaveText('connected')
    await expect(page.locator('.project')).toHaveText(`orchard/basket-${repo}`)
    // Imported once, without the demo files or the binary one.
    await expect(page.locator('.tree .row:not(.folder)')).toHaveText(['pick.ts', 'README.md'])
    await expect(page.getByTestId('changes')).toHaveText('No uncommitted changes')
  }
  await expect(a.getByTestId('peer')).toHaveText([/alice \(you\)/, /bob/])

  await a.getByRole('button', { name: 'README.md' }).click()
  await b.getByRole('button', { name: 'README.md' }).click()
  await typeAtEnd(a, 'from alice')
  await expect.poll(() => editorText(b)).toContain('from alice')
  await typeAtEnd(b, ' and bob')
  await expect(a.getByTestId('changes')).toHaveText('1 uncommitted change')

  await commit(b, 'Work together')
  await expect(b.getByRole('dialog')).toContainText('Your changes are on main')
  expect(await onGithub(a, repo)).toMatchObject({ message: 'Work together', by: 'bob', files: { 'README.md': '# Orchard\nfrom alice and bob', 'data.dat': '\u0000\u0001\u0002\u0003' } })
  await expect(a.getByTestId('changes')).toHaveText('No uncommitted changes')

  // The invite link holds no access of its own.
  await a.getByRole('button', { name: 'Invite people' }).click()
  await expect(a.getByRole('textbox', { name: 'Project link' })).toHaveValue(new RegExp(`/\\?project=gh-${repo}$`))
})

test('commits never overwrite a push made elsewhere, and a conflicting pull asks first', async ({ page }) => {
  const repo = newRepo()
  await openAs(page, 'alice', repo)
  await page.getByRole('button', { name: 'README.md' }).click()
  await typeAtEnd(page, 'mine')
  await expect(page.getByTestId('changes')).toHaveText('1 uncommitted change')
  await page.request.post(`${E2E_GITHUB}/push/${repo}`, { data: { 'README.md': '# Theirs\n', 'src/new.ts': 'x\n' } })

  await commit(page, 'Mine')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toContainText('main has newer commits')
  expect((await onGithub(page, repo)).files['README.md']).toBe('# Theirs\n')

  await dialog.getByRole('radio', { name: 'To a new branch' }).check()
  await dialog.getByRole('textbox', { name: 'Branch name' }).fill('alice/readme')
  await dialog.getByRole('button', { name: 'Commit', exact: true }).click()
  await expect(dialog.getByRole('link', { name: 'Open a pull request' })).toHaveAttribute('href', /compare\/alice\/readme\?expand=1$/)
  expect((await onGithub(page, repo, 'alice/readme')).files['README.md']).toBe('# Orchard\nmine')
  await dialog.getByRole('button', { name: 'Done' }).click()

  await page.getByRole('button', { name: 'Pull', exact: true }).click()
  await dialog.getByRole('button', { name: 'Pull', exact: true }).click()
  await expect(dialog).toContainText('Changed in both places')
  await expect(dialog.getByRole('listitem')).toHaveText(['README.md'])
  expect(await editorText(page)).toContain('mine') // nothing applied yet
  await dialog.getByRole('button', { name: 'Replace with GitHub’s version' }).click()
  await expect(dialog).toContainText('Up to date')
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect.poll(() => editorText(page)).toBe('# Theirs\n')
  await expect(page.getByRole('button', { name: 'new.ts' })).toBeVisible()
  await expect(page.getByTestId('changes')).toHaveText('No uncommitted changes')
})

test('without write access there is no way in, and signing in is refused for a forged state', async ({ page }) => {
  await openAs(page, 'carol', newRepo())
  await expect(page.getByRole('heading')).toHaveText('You can’t open this repository')
  await page.goto('/api/github/callback?code=alice.x&state=forged')
  await expect(page).toHaveURL(/\/\?signin=failed$/)
})

test('the start page lists repositories, and signing out ends access', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Sign in with GitHub' }).click()
  await page.getByRole('link', { name: 'bob' }).click()
  await expect(page.getByRole('listitem')).toHaveText(['orchard/basket-7', 'orchard/basket-8'])
  await page.getByRole('searchbox').fill('-8')
  await expect(page.getByRole('listitem')).toHaveText(['orchard/basket-8'])
  await expect(page.getByRole('link', { name: 'Choose which repositories' })).toHaveAttribute('href', /\/apps\/nomad-e2e\/installations\/new$/)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('link', { name: 'Sign in with GitHub' })).toBeVisible()
  expect((await page.request.get('/api/github/repos')).status()).toBe(401)
})

test('a repository opened before still opens and takes edits with no network', async ({ page, context }) => {
  const repo = newRepo()
  await openAs(page, 'alice', repo)
  await expect(page.getByRole('button', { name: 'README.md' })).toBeVisible()
  await page.waitForFunction(async () => (await (await caches.open('nomad-shell-v1')).keys()).length > 3)
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.project')).toHaveText(`orchard/basket-${repo}`)
  await page.getByRole('button', { name: 'README.md' }).click()
  await typeAtEnd(page, 'offline')
  await expect(page.getByTestId('changes')).toHaveText('1 uncommitted change')
  await context.setOffline(false)
  await expect(page.getByRole('status')).toHaveText('connected', { timeout: 20_000 })
  await commit(page, 'Back online')
  await expect(page.getByRole('dialog')).toContainText('Your changes are on main')
})
