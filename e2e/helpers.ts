import type { Page } from '@playwright/test'
import { signToken } from '../server/src/auth.ts'
import { E2E_RELAY_PORT, E2E_SECRET } from '../playwright.config'

export const RELAY = `ws://localhost:${E2E_RELAY_PORT}`

/** A link with a valid access token, like the ones `npm run token` prints. `query` is extra query-string text. */
export const projectUrl = (room: string, query = '') => `/?project=${room}${query}#token=${signToken(E2E_SECRET, room, 86_400)}`

/** Document text as CodeMirror shows it, minus remote-cursor widgets. */
export function editorText(page: Page) {
  return page.evaluate(() => {
    const content = document.querySelector('.cm-content')!.cloneNode(true) as HTMLElement
    content.querySelectorAll('.cm-ySelectionCaret').forEach((e) => e.remove())
    return [...content.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n')
  })
}

export async function typeAtEnd(page: Page, s: string) {
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(s)
}
