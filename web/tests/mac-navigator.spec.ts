import { expect, test } from '@playwright/test'

test('Mac navigator filters, pins and opens entries without entering edit mode', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    localStorage.clear()
    const makeEntry = (id: string, title: string, dateBucket: string, projectId: string, text: string) => ({
      id, title, dateBucket, projectId, authorId: 'local-user',
      createdDatetime: `${dateBucket}T10:00:00.000Z`, lastEditedDatetime: `${dateBucket}T10:00:00.000Z`,
      content: [{ id: `${id}-text`, type: 'paragraph', text }], tags: [],
      projectTags: [projectId === 'project-glia' ? 'Glia study' : 'Behaviour study'],
      experimentTags: [], searchTerms: [], linkedFiles: [], pinnedRegions: [],
    })
    const entries = {
      'entry-microglia': makeEntry('entry-microglia', 'Microglia morphology', '2026-12-11', 'project-glia', 'Branch length review'),
      'entry-astrocyte': makeEntry('entry-astrocyte', 'Astrocyte uptake', '2026-11-08', 'project-glia', 'Fictional uptake observations'),
      'entry-maze': makeEntry('entry-maze', 'Maze setup', '2026-10-04', 'project-behaviour', 'Arena setup notes'),
    }
    localStorage.setItem('labnote.setupComplete', '1')
    localStorage.setItem('labnote.account.local-primary-v1.labnote.entries', JSON.stringify(entries))
    localStorage.setItem('labnote.account.local-primary-v1.labnote.projects', JSON.stringify([
      { id: 'project-glia', title: 'Glia study' }, { id: 'project-behaviour', title: 'Behaviour study' },
    ]))
    localStorage.setItem('labnote.account.local-primary-v1.labnote.pinnedEntryIds', '[]')
  })

  await page.goto('/')
  const navigator = page.getByRole('navigation', { name: 'Lab navigation' })
  await expect(navigator).toBeVisible()
  await expect(page.getByTestId('entry-list').locator('[data-testid^="entry-list-item-"]')).toHaveCount(3)
  await page.evaluate(async () => {
    await window.__easyLabCommitEdits?.()
    await new Promise((resolve) => setTimeout(resolve, 100))
  })

  await page.getByLabel('Search entries').fill('uptake observations')
  await expect(page.getByTestId('entry-list-item-entry-astrocyte')).toBeVisible()
  await expect(page.getByTestId('entry-list-item-entry-microglia')).toHaveCount(0)
  await page.getByTestId('entry-list-item-entry-astrocyte').click()
  await expect(page.getByTestId('journal-page-title')).toContainText('Astrocyte uptake')
  await expect(page.getByTestId('entry-save')).toHaveCount(0)
  await expect(page.getByTestId('edit-note-btn')).toBeVisible()

  await page.getByLabel('Search entries').fill('')
  await page.getByRole('button', { name: 'Options for Astrocyte uptake' }).last().click()
  await page.getByRole('button', { name: 'Pin entry', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible()
  await expect(page.getByTestId('pinned-entry-entry-astrocyte')).toBeVisible()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('labnote.account.local-primary-v1.labnote.pinnedEntryIds'))).toContain('entry-astrocyte')

  await page.getByLabel('Filter by date').selectOption('2026-10')
  await expect(page.getByTestId('entry-list-item-entry-maze')).toBeVisible()
  await expect(page.getByTestId('entry-list-item-entry-astrocyte')).toHaveCount(0)
  await page.getByTestId('entry-list-item-entry-maze').click()
  await expect(page.getByTestId('journal-page-title')).toContainText('Maze setup')
  await expect(page.getByTestId('entry-save')).toHaveCount(0)
  await expect(page.getByTestId('edit-note-btn')).toBeVisible()
})
