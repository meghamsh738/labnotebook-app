import { test, expect } from '@playwright/test'
import { buildUiReviewFixture, installUiReviewFixture } from '../scripts/ui-review-fixture.mjs'

test('fictional review fixture loads into the local notebook', async ({ browser }) => {
  const fixture = buildUiReviewFixture()
  const context = await browser.newContext()
  try {
    await installUiReviewFixture(context, fixture)
    const page = await context.newPage()
    await page.goto('/')
    await expect(page.getByTestId(`entry-list-item-${fixture.ids.populatedEntry}`)).toBeVisible()
    const storage = await page.evaluate(() => Object.keys(localStorage))
    expect(storage.some(key => key.includes('googleDrive'))).toBe(false)
    expect(storage.some(key => key.startsWith('labnote.account.local-primary-v1.labnote.entries'))).toBe(true)
  } finally {
    await context.close()
  }
})
