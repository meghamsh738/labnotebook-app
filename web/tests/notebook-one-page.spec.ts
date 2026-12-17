import { expect, test } from '@playwright/test'
import path from 'node:path'

test('one-page notebook keeps rich text, spreadsheet and ink across reopen', async ({ page }) => {
  await page.addInitScript(() => {
    const now = new Date().toISOString()
    const day = now.slice(0, 10)
    const entry = {
      id: 'one-page-entry', authorId: 'local-user', title: 'Microglia pilot', dateBucket: day,
      createdDatetime: now, lastEditedDatetime: now,
      content: [
        { id: 'summary', type: 'heading', level: 2, text: 'Observation summary' },
        { id: 'body', type: 'paragraph', text: 'Treatment wells remained clear; control wells showed expected activation.' },
        { id: 'sheet', type: 'workbook', title: 'Workbook', data: [['Sample', 'Condition', 'CD68'], ['MG-01', 'Control', '1.00'], ['MG-02', 'TNF', '2.42']] },
        { id: 'check', type: 'checklist', items: [{ id: 'check-1', text: 'Review controls', done: false }] },
        { id: 'sheet-2', type: 'workbook', title: 'Second table', data: [['Marker', 'Value'], ['CD45', '3.2']] },
        { id: 'ink', type: 'drawing', height: 300, strokes: [{ id: 's1', color: '#155e54', width: 3, points: [{ x: 80, y: 120 }, { x: 240, y: 80 }, { x: 400, y: 140 }] }] },
      ], tags: [], projectTags: ['Neuroimmune pilot'], experimentTags: ['Imaging'], searchTerms: [], linkedFiles: [], pinnedRegions: [],
    }
    if (!localStorage.getItem('labnote.account.local-primary-v1.labnote.entries')) {
      localStorage.setItem('labnote.account.local-primary-v1.labnote.entries', JSON.stringify({ [entry.id]: entry }))
    }
  })
  await page.goto('/')
  await expect(page.getByTestId('journal-page-title')).toContainText('Microglia pilot')
  await expect.poll(() => page.getByTestId('inline-workbook').locator('input').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).toContain('MG-02')
  await expect(page.getByTestId('drawing-surface')).toBeVisible()
  await page.getByRole('checkbox', { name: 'Review controls' }).check()
  await page.evaluate(async () => { await window.__easyLabCommitEdits?.() })
  await expect.poll(() => page.evaluate(() => {
    const entries = JSON.parse(localStorage.getItem('labnote.account.local-primary-v1.labnote.entries') || '{}')
    return entries['one-page-entry']?.content.find((b: { id: string }) => b.id === 'check')?.items[0].done
  })).toBe(true)
  await page.getByTestId('edit-note-btn').click()
  await page.getByRole('button', { name: 'Drawing' }).click()
  await expect(page.getByTestId('drawing-surface')).toHaveCount(2)
  await page.evaluate(async () => { await window.__easyLabCommitEdits?.() })
  const savedIds = await page.evaluate(() => {
    const entries = JSON.parse(localStorage.getItem('labnote.account.local-primary-v1.labnote.entries') || '{}')
    return entries['one-page-entry'].content.map((b: { id: string }) => b.id) as string[]
  })
  expect(savedIds.filter(id => ['summary', 'body', 'sheet', 'check', 'sheet-2', 'ink'].includes(id)))
    .toEqual(['summary', 'body', 'sheet', 'check', 'sheet-2', 'ink'])
  await expect.poll(() => page.evaluate(() => (localStorage.getItem('labnote.account.local-primary-v1.labnote.entries')?.match(/"type":"drawing"/g) ?? []).length)).toBe(2)
  await expect.poll(() => page.evaluate(async () => {
    const request = indexedDB.open('easylab-journal-core--account-local-primary-v1')
    const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
    const tx = db.transaction('entries', 'readonly')
    const get = tx.objectStore('entries').get('one-page-entry')
    const record = await new Promise<{ payload?: { content?: Array<{ type?: string }> } }>((resolve, reject) => { get.onsuccess = () => resolve(get.result); get.onerror = () => reject(get.error) })
    db.close()
    return record?.payload?.content?.filter((block) => block.type === 'drawing').length ?? 0
  })).toBe(2)
  await page.reload()
  await expect.poll(() => page.getByTestId('inline-workbook').locator('input').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).toContain('MG-02')
  await expect(page.getByTestId('drawing-surface')).toHaveCount(2)
  if (process.env.NOTEBOOK_SCREENSHOT) {
    await page.screenshot({ path: path.resolve(process.env.NOTEBOOK_SCREENSHOT), fullPage: true })
  }
})

test('a failed local attachment copy does not create a metadata-only attachment', async ({ page }) => {
  await page.addInitScript(() => {
    const now = new Date().toISOString()
    const entry = {
      id: 'attachment-test', authorId: 'local-user', title: 'Attachment test', dateBucket: now.slice(0, 10),
      createdDatetime: now, lastEditedDatetime: now, content: [{ id: 'p', type: 'paragraph', text: 'Example' }],
      tags: [], projectTags: [], experimentTags: [], searchTerms: [], linkedFiles: [], pinnedRegions: [],
    }
    localStorage.setItem('labnote.account.local-primary-v1.labnote.entries', JSON.stringify({ [entry.id]: entry }))
    File.prototype.arrayBuffer = async () => { throw new Error('Simulated read failure') }
  })
  await page.goto('/')
  await expect(page.getByTestId('journal-page-title')).toContainText('Attachment test')
  await page.getByTestId('editor-tab-files').click()
  await page.getByTestId('experiment-figures-input').setInputFiles({ name: 'figure.png', mimeType: 'image/png', buffer: Buffer.from('example') })
  await expect(page.getByRole('alert')).toContainText('Could not save figure.png locally')
  await page.evaluate(async () => { await window.__easyLabCommitEdits?.() })
  const attachments = await page.evaluate(() => JSON.parse(localStorage.getItem('labnote.account.local-primary-v1.labnote.attachments') || '[]'))
  expect(attachments).toEqual([])
})
