import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test.skip(process.env.GENERATE_SCREENSHOTS !== '1', 'Set GENERATE_SCREENSHOTS=1 to generate screenshots.')

const outputRoot = process.env.NOTEBOOK_SCREENSHOT_DIR
  ?? path.join(process.env.W ?? os.tmpdir(), 'notebook-storage', 'screenshots')

const fictionalMicroscopeImage = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`
  <svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#0c695c"/><stop offset="1" stop-color="#7dd3ad"/></linearGradient></defs>
    <rect width="960" height="540" fill="#eef8f3"/><rect x="55" y="55" width="850" height="430" rx="34" fill="url(#g)"/>
    <g fill="#d9fff0" opacity=".7"><circle cx="235" cy="210" r="92"/><circle cx="420" cy="300" r="76"/><circle cx="655" cy="200" r="108"/><circle cx="760" cy="345" r="62"/></g>
    <g fill="none" stroke="#174f49" stroke-width="12" opacity=".6"><path d="M145 400 C270 300 290 130 430 185 S630 420 815 265"/><path d="M190 125 C320 220 450 90 560 205 S720 420 835 385"/></g>
    <text x="80" y="105" font-family="system-ui,sans-serif" font-size="30" font-weight="700" fill="#fff">Fictional fluorescence field</text>
    <text x="80" y="450" font-family="system-ui,sans-serif" font-size="22" fill="#fff">Demo image • no real samples</text>
  </svg>
`)}`

test('capture the local Mac notebook workflow with fictional data', async ({ page }) => {
  test.setTimeout(60_000)
  fs.mkdirSync(outputRoot, { recursive: true })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript(({ image }) => {
    localStorage.clear()
    const now = new Date().toISOString()
    const today = now.slice(0, 10)
    const entry = {
      id: 'mac-preview-entry', authorId: 'local-user', title: 'Neuroimmune imaging pilot', dateBucket: today,
      createdDatetime: now, lastEditedDatetime: now, projectId: 'project-neuroimmune',
      content: [
        { id: 'aim', type: 'heading', level: 2, text: 'Imaging review' },
        { id: 'summary', type: 'paragraph', text: 'Fictional pilot: treated wells show a brighter, more branched pattern than controls.' },
        { id: 'table', type: 'workbook', title: 'Field summary', data: [['Sample', 'Condition', 'Mean signal'], ['Demo-01', 'Control', '1.00'], ['Demo-02', 'Treatment', '2.34']] },
        { id: 'image', type: 'image', attachmentId: 'preview-image', caption: 'Fictional fluorescence field', width: 520, opacity: 0.92, align: 'center' },
        { id: 'ink', type: 'drawing', height: 220, strokes: [{ id: 'stroke-1', color: '#155e54', width: 4, points: [{ x: 70, y: 145 }, { x: 180, y: 90 }, { x: 320, y: 125 }, { x: 455, y: 65 }] }] },
        { id: 'check', type: 'checklist', items: [{ id: 'review-control', text: 'Review control fields', done: true }, { id: 'export-summary', text: 'Export field summary', done: false }] },
      ],
      tags: [], projectTags: ['Neuroimmune pilot'], experimentTags: ['Imaging'], searchTerms: [],
      linkedFiles: ['preview-image'], pinnedRegions: [],
    }
    const older = {
      ...entry, id: 'mac-preview-older', title: 'Flow cytometry setup', dateBucket: '2026-11-12',
      createdDatetime: '2026-11-12T10:00:00.000Z', lastEditedDatetime: '2026-11-12T10:00:00.000Z',
      content: [{ id: 'older-note', type: 'paragraph', text: 'Fictional compensation setup notes.' }], linkedFiles: [],
    }
    localStorage.setItem('labnote.setupComplete', '1')
    localStorage.setItem('labnote.account.local-primary-v1.labnote.entries', JSON.stringify({ [entry.id]: entry, [older.id]: older }))
    localStorage.setItem('labnote.account.local-primary-v1.labnote.projects', JSON.stringify([{ id: 'project-neuroimmune', title: 'Neuroimmune pilot' }]))
    localStorage.setItem('labnote.account.local-primary-v1.labnote.attachments', JSON.stringify([{
      id: 'preview-image', entryId: entry.id, type: 'image', filename: 'fictional-fluorescence.svg', filesize: '8 KB',
      storagePath: 'fictional-fluorescence.svg', thumbnail: image,
    }]))
    localStorage.setItem('labnote.account.local-primary-v1.labnote.pinnedEntryIds', JSON.stringify([entry.id]))
  }, { image: fictionalMicroscopeImage })

  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Lab navigation' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New entry' })).toBeVisible()
  await expect(page.getByTestId('journal-page-title')).toContainText('Neuroimmune imaging pilot')
  await expect(page.getByTestId('inline-workbook')).toBeVisible()
  await expect(page.getByTestId('image-block-preview')).toBeVisible()
  await expect(page.getByTestId('drawing-surface')).toBeVisible()
  await expect(page.getByTestId('edit-note-btn')).toBeVisible()
  await page.screenshot({ path: path.join(outputRoot, 'mac-notebook-populated.png'), fullPage: true })

  await page.getByLabel('Search entries').fill('flow cytometry')
  await expect(page.getByTestId('entry-list-item-mac-preview-older')).toBeVisible()
  await expect(page.getByTestId('entry-list-item-mac-preview-entry')).toHaveCount(0)
  await page.getByTestId('entry-list-item-mac-preview-older').click()
  await expect(page.getByTestId('journal-page-title')).toContainText('Flow cytometry setup')
  await expect(page.getByTestId('entry-save')).toHaveCount(0)
  await page.screenshot({ path: path.join(outputRoot, 'mac-notebook-search.png'), fullPage: true })

  await page.getByLabel('Search entries').fill('')
  await page.getByRole('tab', { name: 'Storage', exact: true }).click()
  await expect(page.getByTestId('sync-pane')).toContainText('Local notebook')
  await expect(page.getByTestId('sync-pane')).not.toContainText(/Google|Drive|OAuth|sign in/i)
  await page.screenshot({ path: path.join(outputRoot, 'mac-notebook-local-storage.png'), fullPage: true })
})
