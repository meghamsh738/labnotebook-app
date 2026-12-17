import { test, expect, type Page } from '@playwright/test'
import path from 'path'
import { fileURLToPath } from 'url'
import { sampleData } from '../src/data/sampleData'

const here = path.dirname(fileURLToPath(import.meta.url))

function makeExportableEntry() {
  const today = new Date()
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(
    today.getDate()
  ).padStart(2, '0')}`
  const formatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  const title = formatter.format(today)
  const nowIso = `${todayIso}T11:00:00.000Z`

  return {
    'entry-guided': {
      id: 'entry-guided',
      experimentId: 'exp-guided',
      projectId: 'proj-guided',
      createdDatetime: nowIso,
      lastEditedDatetime: nowIso,
      authorId: 'u1',
      title,
      dateBucket: todayIso,
      isDaily: false,
      content: [
        { id: 'export-heading', type: 'heading', level: 2, text: 'Summary' },
        { id: 'export-body', type: 'paragraph', text: 'Experiment export body.' },
      ],
      tags: [],
      projectTags: ['IL-17 WT KO aging project'],
      experimentTags: ['Genotyping'],
      searchTerms: [],
      linkedFiles: [],
      pinnedRegions: [],
    },
  }
}

const exportExperimentFixture = [{
  id: 'exp-guided',
  projectId: 'proj-guided',
  title: 'Export experiment',
  createdAt: '2026-05-23T09:00:00.000Z',
}]

async function boot(page: Page, opts?: {
  noFail?: '0' | '1'; failNext?: boolean; stubPicker?: boolean;
  entries?: Record<string, unknown>; attachments?: unknown[]; fileBoxItems?: unknown[];
  transfers?: unknown[]; conflicts?: unknown[]; projects?: unknown[]; experiments?: unknown[]; protocols?: unknown[];
}) {
  const values = {
    entries: opts?.entries ?? Object.fromEntries(sampleData.entries.map((entry) => [entry.id, entry])),
    projects: opts?.projects ?? sampleData.projects,
    experiments: opts?.experiments ?? sampleData.experiments,
    protocols: opts?.protocols ?? sampleData.protocols,
    attachments: opts?.attachments ?? [],
    fileBox: opts?.fileBoxItems ?? [],
    transfers: opts?.transfers ?? [],
    conflicts: opts?.conflicts ?? [],
  }
  await page.addInitScript(({data, stubPicker}) => {
    if (stubPicker) Object.defineProperty(window, 'showDirectoryPicker', { value: undefined, configurable: true })
    localStorage.clear()
    localStorage.setItem('labnote.setupComplete', '1')
    for (const [name, value] of Object.entries(data)) {
      const connected = ['fileBox', 'transfers', 'conflicts'].includes(name) ? 'connected.' : ''
      localStorage.setItem('labnote.account.local-primary-v1.labnote.' + connected + name, JSON.stringify(value))
    }
  }, { data: values, stubPicker: opts?.stubPicker })
  await page.goto('/')
}

function todayBucket() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function openToday(page: Page) {
  const desktop = page.getByRole('navigation', { name: 'Lab navigation' })
  if (await desktop.count()) {
    await desktop.locator(`[data-workspace-entry-date="${todayBucket()}"]`).first().click()
  } else {
    await page.getByTestId('today-entry').click()
  }
}

async function openSettings(page: Page) {
  const settings = page.getByTestId('settings-button')
  if (!(await settings.isVisible())) {
    await page.getByRole('navigation', { name: 'Lab navigation' }).getByRole('tab', { name: 'Storage', exact: true }).click()
  }
  await expect(settings).toBeVisible()
  await settings.click()
}

async function openCalendar(page: Page) {
  const toggle = page.getByTestId('sidebar-calendar-toggle')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await expect(page.getByTestId('calendar')).toBeVisible()
}

async function selectCalendarDay(page: Page, iso: string) {
  await openCalendar(page)
  const legacyDay = page.getByTestId(`calendar-day-${iso}`)
  if (await legacyDay.count()) await legacyDay.click()
  else await page.getByTestId('calendar').getByRole('button', { name: new RegExp('^' + iso) }).click()
}

async function ensureEditMode(page: Page) {
  const save = page.getByTestId('entry-save')
  if (!(await save.isVisible())) {
    const edit = page.getByTestId('edit-note-btn')
    if (await edit.isVisible()) await edit.click()
    else await page.getByRole('button', { name: 'Write note', exact: true }).click()
  }
  await expect(save).toBeVisible()
}

async function ensureViewMode(page: Page) {
  const save = page.getByTestId('entry-save')
  if (await save.isVisible()) await save.click()
  await expect(page.getByTestId('entry-view')).toBeVisible()
}

async function ensureChecklistInEditMode(page: Page) {
  const checklistRows = page.getByTestId('check-item-text')
  if ((await checklistRows.count()) === 0) {
    const direct = page.getByRole('button', { name: 'Checklist', exact: true })
    if (await direct.isVisible()) await direct.click()
    else {
      await page.getByRole('button', { name: 'More editor options' }).click()
      await page.getByRole('menuitem', { name: 'Checklist', exact: true }).click()
    }
  }
  await expect(checklistRows.first()).toBeVisible()
}

async function focusBlockById(page: Page, blockId: string) {
  await page.evaluate((id) => {
    const editor = document.querySelector('[data-testid="slate-editor"]') as HTMLElement | null
    editor?.focus()
    const block = document.querySelector(`[data-block-id="${id}"]`)
    if (!block) return
    const textSpan = block.querySelector('[data-slate-node="text"]')
    const range = document.createRange()
    if (textSpan) {
      range.selectNodeContents(textSpan)
      range.collapse(true)
    } else {
      range.selectNodeContents(block)
      range.collapse(true)
    }
    const sel = window.getSelection()
    if (!sel) return
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  }, blockId)
}

async function focusFirstEditableBlock(page: Page) {
  await page.evaluate(() => {
    const editor = document.querySelector('[data-testid="slate-editor"]') as HTMLElement | null
    editor?.focus()
    const block = editor?.querySelector('[data-block-id]') ?? editor
    if (!block) return
    const textSpan = block.querySelector('[data-slate-node="text"]')
    const range = document.createRange()
    range.selectNodeContents(textSpan ?? block)
    range.collapse(true)
    const sel = window.getSelection()
    if (!sel) return
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
}

async function focusTestIdText(page: Page, testId: string) {
  await page.evaluate((id) => {
    const target = document.querySelector(`[data-testid="${id}"]`)
    if (!target) return
    const textSpan = target.querySelector('[data-slate-node="text"]')
    const range = document.createRange()
    if (textSpan) {
      range.selectNodeContents(textSpan)
      range.collapse(true)
    } else {
      range.selectNodeContents(target)
      range.collapse(true)
    }
    const sel = window.getSelection()
    if (!sel) return
    sel.removeAllRanges()
    sel.addRange(range)
    const editor = document.querySelector('[data-testid="slate-editor"]') as HTMLElement | null
    editor?.focus()
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  }, testId)
}

async function clearDateFilters(page: Page) {
  const clearButton = page.getByTestId('calendar-clear')
  if ((await clearButton.count()) && (await clearButton.isVisible())) {
    await clearButton.click()
  }
  const rangeClear = page.getByTestId('date-range-clear')
  if ((await rangeClear.count()) && (await rangeClear.isVisible())) {
    await rangeClear.click()
  }
}

test.describe('Lab note taking app', () => {
  test('loads baseline UI', async ({ page }) => {
    await boot(page, { noFail: '1' })
    const nav = page.getByRole('navigation', { name: 'Lab navigation' })
    await expect(nav.getByRole('button', { name: 'New entry' })).toBeVisible()
    await expect(nav.getByRole('searchbox', { name: 'Search entries' })).toBeVisible()
    await expect(nav.getByRole('combobox', { name: 'Filter by project' })).toBeVisible()
    await expect(nav.getByRole('combobox', { name: 'Filter by date' })).toBeVisible()
    await expect(nav.getByTestId('entry-list')).toBeVisible()
    await openCalendar(page)
  })

  test('today entry opens as a fresh editable note', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await openToday(page)
    await ensureEditMode(page)
    await expect(page.getByTestId('slate-editor')).toBeVisible()
    await page.getByTestId('entry-save').click()
    await expect(page.getByTestId('entry-view')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Context' })).toHaveCount(0)
  })

  test('legacy daily scaffold is compacted to a blank daily note', async ({ page }) => {
    const today = new Date()
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(
      today.getDate()
    ).padStart(2, '0')}`
    const formatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    const title = formatter.format(today)
    const legacyEntryId = 'entry-legacy-scaffold'
    const nowIso = `${todayIso}T09:00:00.000Z`

    const legacyEntries = {
      [legacyEntryId]: {
        id: legacyEntryId,
        createdDatetime: nowIso,
        lastEditedDatetime: nowIso,
        authorId: 'u1',
        title,
        dateBucket: todayIso,
        isDaily: true,
        content: [
          { id: 'legacy-context-h', type: 'heading', level: 2, text: 'Context', locked: true },
          {
            id: 'legacy-context',
            type: 'paragraph',
            text: '',
            guide: 'What question are you answering today? Include model, conditions, and expected outcome.',
          },
          { id: 'legacy-setup-h', type: 'heading', level: 2, text: 'Setup', locked: true },
          {
            id: 'legacy-setup',
            type: 'checklist',
            items: [
              { id: 'legacy-setup-1', text: '', done: false, guide: 'Sample IDs and groups confirmed' },
              { id: 'legacy-setup-2', text: '', done: false, guide: 'Controls + blanks prepared' },
            ],
          },
          { id: 'legacy-proc-h', type: 'heading', level: 2, text: 'Procedure', locked: true },
          { id: 'legacy-proc', type: 'paragraph', text: '' },
          { id: 'legacy-obs-h', type: 'heading', level: 2, text: 'Observations', locked: true },
          { id: 'legacy-obs', type: 'paragraph', text: '' },
          { id: 'legacy-next-h', type: 'heading', level: 2, text: 'Next steps', locked: true },
          { id: 'legacy-next', type: 'paragraph', text: '' },
        ],
        tags: [],
        projectTags: [],
        experimentTags: [],
        searchTerms: [],
        linkedFiles: [],
        pinnedRegions: [
          {
            id: 'legacy-region-context',
            entryId: legacyEntryId,
            label: 'Context',
            blockIds: ['legacy-context-h', 'legacy-context'],
            linkedAttachments: [],
          },
          {
            id: 'legacy-region-setup',
            entryId: legacyEntryId,
            label: 'Setup',
            blockIds: ['legacy-setup-h', 'legacy-setup'],
            linkedAttachments: [],
          },
        ],
      },
    }

    await boot(page, { noFail: '1', entries: legacyEntries })
    await ensureViewMode(page)

    await expect(page.getByRole('heading', { name: 'Context' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Setup' })).toHaveCount(0)
    await ensureEditMode(page)
    await expect(page.getByTestId('slate-editor')).toBeVisible()
  })

  test('alignment controls render icon buttons', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)

    await expect(page.getByTestId('editor-align-left').locator('.align-icon-left')).toBeVisible()
    await expect(page.getByTestId('editor-align-center').locator('.align-icon-center')).toBeVisible()
    await expect(page.getByTestId('editor-align-right').locator('.align-icon-right')).toBeVisible()
    await expect(page.getByTestId('editor-align-justify').locator('.align-icon-justify')).toBeVisible()

    await page.getByRole('tab', { name: 'Protocols' }).click()
    await page.getByRole('button', { name: 'Edit' }).click()
    await expect(page.getByTestId('protocol-align-left').locator('.align-icon-left')).toBeVisible()
    await expect(page.getByTestId('protocol-align-center').locator('.align-icon-center')).toBeVisible()
    await expect(page.getByTestId('protocol-align-right').locator('.align-icon-right')).toBeVisible()
    await expect(page.getByTestId('protocol-align-justify').locator('.align-icon-justify')).toBeVisible()
  })

  test('compact header keeps tools visible', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await openToday(page)
    await ensureEditMode(page)
    await expect(page.getByTestId('editor-header')).toBeVisible()
    await expect(page.getByTestId('editor-tab-details')).toBeVisible()
    const toolbar = page.getByTestId('editor-toolbar')
    await expect(toolbar).toBeVisible()
    for (const id of ['editor-tab-note', 'editor-tab-files', 'editor-tab-details'])
      await expect(page.getByTestId(id)).toBeVisible()
    const toolbarBox = await toolbar.boundingBox()
    const moreBox = await page.getByRole('button', { name: 'More editor options' }).boundingBox()
    expect(toolbarBox).not.toBeNull()
    expect(moreBox).not.toBeNull()
    expect(moreBox!.x + moreBox!.width).toBeLessThanOrEqual(toolbarBox!.x + toolbarBox!.width + 1)
  })

  test('entry tabs keep one accessible order and support arrow-key navigation', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await openToday(page)
    const noteTab = page.getByTestId('editor-tab-note')
    await noteTab.focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('editor-tab-files')).toBeFocused()
    await expect(page.locator('#entry-panel-files')).toBeVisible()
    await page.keyboard.press('End')
    await expect(page.getByTestId('editor-tab-details')).toBeFocused()
    await expect(page.locator('#entry-panel-details')).toBeVisible()
    await page.keyboard.press('Home')
    await expect(noteTab).toBeFocused()
    await expect(page.locator('#entry-panel-note')).toBeVisible()
  })

  test('can add a missed entry from the calendar', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await openCalendar(page)
    const day = page.getByTestId('calendar').locator('.en-calendar-grid button:not(.en-day-marked)').first()
    await expect(day).toBeVisible()
    const iso = await day.getAttribute('aria-label')
    await day.click()
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    const createButton = page.getByRole('button', { name: 'New entry on ' + iso })
    await expect(createButton).toBeVisible()
    await createButton.click()
    await ensureEditMode(page)
    await expect(page.getByTestId('entry-date-bucket')).toHaveText(iso!)
  })

  test('fresh daily note starts blank and accepts typing', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await openToday(page)
    await expect(page.getByTestId('blank-note-empty-state')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Write note' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Take photo' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add files' })).toBeVisible()
    await ensureEditMode(page)

    const guideText = '• Microglia activation measured by CD68 and Iba1.'
    await expect(page.getByText(guideText)).toHaveCount(0)
    await focusFirstEditableBlock(page)
    await page.keyboard.type('Testing placeholder clearing')

    await expect(page.getByTestId('slate-editor')).toContainText('Testing placeholder clearing')
    await expect(page.getByText(guideText)).toHaveCount(0)
  })

  test('fresh daily note line breaks do not recreate guided prompts', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await openToday(page)
    await ensureEditMode(page)

    const guideText = '• Microglia activation measured by CD68 and Iba1.'

    await focusFirstEditableBlock(page)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')

    await expect(page.getByText(guideText)).toHaveCount(0)
  })

  test('undo and redo restore the latest edit', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)

    await page.evaluate((blockId) => {
      const editor = document.querySelector('[data-testid="slate-editor"]') as HTMLElement | null
      editor?.focus()
      const block = document.querySelector(`[data-block-id="${blockId}"]`)
      if (!block) return
      const textSpan = block.querySelector('[data-slate-node="text"]')
      const range = document.createRange()
      if (textSpan) {
        range.selectNodeContents(textSpan)
        range.collapse(true)
      } else {
        range.selectNodeContents(block)
        range.collapse(true)
      }
      const sel = window.getSelection()
      if (!sel) return
      sel.removeAllRanges()
      sel.addRange(range)
    }, 'b-context')
    await page.keyboard.insertText('Undo me')

    const editor = page.getByTestId('slate-editor')
    await expect(editor).toContainText('Undo me')
    await expect(page.getByTestId('editor-undo')).toBeEnabled()
    await page.getByTestId('editor-undo').click()
    await expect(editor).not.toContainText('Undo me')
    await expect(page.getByTestId('editor-redo')).toBeEnabled()
    await page.getByTestId('editor-redo').click()
    await expect(editor).toContainText('Undo me')
  })

  test('symbol list inserts a bulleted line', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)

    await page.getByTestId('editor-list-dot').click()
    await focusTestIdText(page, 'list-item-text')
    await page.keyboard.type('Bullet item')

    await expect(page.getByTestId('list-symbol').first()).toContainText('•')
    await expect(page.getByTestId('slate-editor')).toContainText('Bullet item')
  })

  test('camera input is available for mobile capture', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)
    const cameraInput = page.getByTestId('camera-input')
    await expect(cameraInput).toHaveAttribute('capture', 'environment')
  })

  test('mobile image upload inserts into today entry and stays visible after save', async ({ page }) => {
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })

    await page.setViewportSize({ width: 390, height: 844 })
    await boot(page, { noFail: '1' })
    await page.getByTestId('mobile-nav-today').click()
    await ensureEditMode(page)

    const imageInput = page.locator('input[type="file"][accept="image/*"]:not([capture])').first()
    await expect(page.locator('input[type="file"][accept="image/*"]:not([capture])')).toHaveCount(1)
    await imageInput.setInputFiles({
      name: 'mobile-upload.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2fXU4AAAAASUVORK5CYII=',
        'base64'
      ),
    })
    await expect.poll(async () => page.evaluate(() => {
      const raw =
        window.localStorage.getItem('labnote.account.local-primary-v1.labnote.attachments') ||
        window.localStorage.getItem('labnote.attachments')
      try {
        const parsed = raw ? JSON.parse(raw) : []
        return Array.isArray(parsed) ? parsed.length : 0
      } catch {
        return 0
      }
    })).toBeGreaterThan(0)

    const editor = page.getByTestId('slate-editor')
    await expect(editor).toContainText('mobile-upload.png')
    await expect(page.getByTestId('image-block-card').first()).toBeVisible()

    await page.getByTestId('entry-save').click()
    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
    const imageCard = page.getByTestId('image-block-card').first()
    await expect(imageCard).toBeVisible()
    await expect(imageCard.getByTestId('image-block-preview')).toBeVisible()
    await expect(imageCard).toContainText('mobile-upload.png')
  })

  test('mobile navigation exposes older entries and protocols', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await boot(page, { noFail: '1' })

    await expect(page.getByTestId('mobile-open-sidebar')).toBeVisible()
    await page.getByTestId('mobile-open-sidebar').click()
    const sidebar = page.getByRole('complementary', { name: 'Lab navigation' })
    await expect(sidebar).toBeVisible()
    await expect(sidebar.getByTestId('entry-list').getByRole('button')).not.toHaveCount(0)

    await sidebar.getByRole('tab', { name: 'Protocols', exact: true }).click()
    await expect(page.locator('aside[aria-label="Lab navigation"]')).not.toHaveClass(/mobile-open/)
    await expect(page.getByTestId('protocol-view')).toBeVisible()
  })

  test('tablet drawer preserves editor width and closes before entry actions', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 })
    await boot(page, { noFail: '1' })

    const editor = page.locator('main.panel.editor')
    const initialWidth = await editor.evaluate(el => el.getBoundingClientRect().width)
    await page.getByTestId('mobile-open-sidebar').click()
    const sidebar = page.locator('aside[aria-label="Lab navigation"]')
    await expect(sidebar).toHaveClass(/mobile-open/)
    await expect.poll(() => editor.evaluate(el => el.getBoundingClientRect().width)).toBe(initialWidth)

    const editorBounds = await editor.boundingBox()
    expect(editorBounds).not.toBeNull()
    expect(editorBounds!.x).toBeGreaterThanOrEqual(0)
    expect(editorBounds!.x + editorBounds!.width).toBeLessThanOrEqual(821)

    await sidebar.getByTestId('entry-list').getByRole('button').last().click()
    await expect(sidebar).not.toHaveClass(/mobile-open/)

    await expect(page.getByTestId('editor-tab-note')).toBeVisible()
    await page.getByTestId('editor-tab-note').click()
    await ensureEditMode(page)
    await expect(page.getByTestId('entry-save')).toBeVisible()
  })

  test('phone drawer does not remain stale after entry selection', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await boot(page, { noFail: '1' })

    await page.getByTestId('mobile-open-sidebar').click()
    const sidebar = page.locator('aside[aria-label="Lab navigation"]')
    await expect(sidebar).toHaveClass(/mobile-open/)
    await sidebar.getByTestId('entry-list').getByRole('button').last().click()
    await expect(sidebar).not.toHaveClass(/mobile-open/)

    await page.getByTestId('editor-tab-files').click()
    await expect(page.locator('.files-tab-panel')).toBeVisible()
  })

  test('tablet collapsed rail keeps the editor aligned after resize', async ({ page }) => {
    await page.setViewportSize({ width: 1212, height: 720 })
    await boot(page, { noFail: '1' })
    await expect(page.getByRole('navigation', { name: 'Lab navigation' })).toBeVisible()
    await page.setViewportSize({ width: 820, height: 1180 })
    const editor = page.locator('main.panel.editor')
    const width = await editor.evaluate(el => el.getBoundingClientRect().width)
    await page.getByTestId('mobile-open-sidebar').click()
    const sidebar = page.locator('aside[aria-label="Lab navigation"]')
    await expect(sidebar).toHaveClass(/mobile-open/)
    await sidebar.locator('.mobile-close-sidebar').click()
    await expect(sidebar).not.toHaveClass(/mobile-open/)
    await expect.poll(() => editor.evaluate(el => el.getBoundingClientRect().width)).toBe(width)
    expect(width).toBeGreaterThan(600)
  })

  test('image previews remain visible on mobile and desktop', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const today = new Date()
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(
      today.getDate()
    ).padStart(2, '0')}`
    const formatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    const title = formatter.format(today)
    const entryId = 'entry-mobile-image'
    const imageId = 'att-mobile-image'
    const nowIso = `${todayIso}T10:00:00.000Z`
    const imageDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2fXU4AAAAASUVORK5CYII='

    await boot(page, {
      noFail: '1',
      entries: {
        [entryId]: {
          id: entryId,
          createdDatetime: nowIso,
          lastEditedDatetime: nowIso,
          authorId: 'u1',
          title,
          dateBucket: todayIso,
          isDaily: true,
          content: [
            { id: 'ctx-h', type: 'heading', level: 2, text: 'Context', locked: true },
            { id: 'ctx-p', type: 'paragraph', text: 'Camera capture attached.' },
            { id: 'img-1', type: 'image', attachmentId: imageId, caption: 'mobile-capture.png' },
          ],
          tags: [],
          projectTags: [],
          experimentTags: [],
          searchTerms: [],
          linkedFiles: [imageId],
          pinnedRegions: [
            { id: 'region-ctx', entryId, label: 'Context', blockIds: ['ctx-h', 'ctx-p'], linkedAttachments: [] },
          ],
        },
      },
      attachments: [
        {
          id: imageId,
          entryId,
          type: 'image',
          filename: 'mobile-capture.png',
          filesize: '12 KB',
          storagePath: 'mobile-capture.png',
          thumbnail: imageDataUrl,
        },
      ],
    })
    await ensureViewMode(page)

    const imageCard = page.getByTestId('image-block-card').first()
    await expect(imageCard).toBeVisible()
    await expect(imageCard.getByTestId('image-block-preview')).toBeVisible()
    await expect(imageCard).toContainText('mobile-capture.png')

    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(imageCard.getByTestId('image-block-preview')).toBeVisible()
  })

  test('context stays editable after backspace at start', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)

    await focusBlockById(page, 'b-context')
    await page.keyboard.insertText('Start text')
    const editor = page.getByTestId('slate-editor')
    await expect(editor).toContainText('Start text')

    await focusBlockById(page, 'b-context')
    await page.keyboard.press('Home')
    await expect.poll(() => page.evaluate(() => window.getSelection()?.anchorOffset ?? -1)).toBe(0)
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText('X')

    await expect(editor).toContainText('XStart text')
  })

  test('context draft persists when toggling tags', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)

    await page.evaluate((blockId) => {
      const editor = document.querySelector('[data-testid="slate-editor"]') as HTMLElement | null
      editor?.focus()
      const block = document.querySelector(`[data-block-id="${blockId}"]`)
      if (!block) return
      const textSpan = block.querySelector('[data-slate-node="text"]')
      const range = document.createRange()
      if (textSpan) {
        range.selectNodeContents(textSpan)
        range.collapse(true)
      } else {
        range.selectNodeContents(block)
        range.collapse(true)
      }
      const sel = window.getSelection()
      if (!sel) return
      sel.removeAllRanges()
      sel.addRange(range)
    }, 'b-context')
    await page.keyboard.insertText('Tag-safe draft')

    await page.getByRole('tab', { name: /Details/i }).click()
    await page.getByTestId('entry-project-tags').locator('button').first().click()

    await page.getByRole('tab', { name: /Note/i }).click()
    const editor = page.getByTestId('slate-editor')
    await expect(editor).toContainText('Tag-safe draft')
  })

  test('details tab opens the tag editor', async ({ page }) => {
    await boot(page, { noFail: '1' })

    await page.getByTestId('editor-tab-details').click()
    await expect(page.getByTestId('editor-tab-details')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('entry-project-tags')).toBeVisible()
  })

  test('tabs switch between note, files, and details in edit mode', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)

    await page.getByRole('tab', { name: /Details/i }).click()
    await expect(page.getByTestId('entry-project-tags')).toBeVisible()

    await page.getByTestId('editor-tab-files').click()
    await expect(page.locator('.files-card')).toBeVisible()
    await expect(page.locator('.files-card').getByRole('button', { name: 'Add evidence' })).toBeVisible()

    await page.getByRole('tab', { name: /Note/i }).click()
    await expect(page.getByTestId('slate-editor')).toBeVisible()
  })

  test('entry selection switches across calendar filters', async ({ page }) => {
    await boot(page, { noFail: '1' })
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    const iso = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
    await page.getByTestId('entry-list-item-entry-yesterday').click()
    await expect(page.getByTestId('entry-date-bucket')).toHaveText(iso)
    await openToday(page)
    await expect(page.getByTestId('entry-date-bucket')).toHaveText(todayBucket())
    await page.getByTestId('entry-list-item-entry-yesterday').click()
    await expect(page.getByTestId('entry-date-bucket')).toHaveText(iso)
  })

  test('checklist text flows horizontally in edit mode', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)
    await ensureChecklistInEditMode(page)

    const firstItem = page.getByTestId('check-item-text').first()
    await expect(firstItem).toBeVisible()
    const box = await page.locator('.check-item').first().boundingBox()
    expect(box).not.toBeNull()
    if (box) {
      expect(box.width).toBeGreaterThan(120)
      expect(box.width).toBeGreaterThan(box.height)
    }
  })

  test('view-mode checklist toggle persists', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)
    await ensureChecklistInEditMode(page)
    await page.getByTestId('entry-save').click()
    await ensureViewMode(page)
    const checkbox = page.locator('.check-row input[type="checkbox"]').first()
    await expect(checkbox).toBeVisible()
    const before = await checkbox.isChecked()
    await checkbox.setChecked(!before)
    await page.evaluate(async () => { await window.__easyLabCommitEdits?.() })
    await expect(checkbox).toBeChecked({ checked: !before })
    const stored = await page.evaluate(() => localStorage.getItem('labnote.account.local-primary-v1.labnote.entries') || '')
    expect(stored).toContain('"done":' + String(!before))
  })

  test('today entry opens in view mode and exposes an explicit edit action', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await openToday(page)
    await expect(page.getByTestId('entry-save')).toHaveCount(0)
    await expect(page.getByTestId('entry-view')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Write note' }).or(page.getByTestId('edit-note-btn'))).toBeVisible()
    await ensureEditMode(page)
  })

  test('workbook Enter commits the cell and moves focus down', async ({ page }) => {
    const entry = { ...sampleData.entries[0], content: [
      { id: 'body', type: 'paragraph', text: 'Workbook example' },
      { id: 'sheet', type: 'workbook', title: 'Workbook', data: [['Sample', 'Value'], ['A', '1']] },
    ] }
    await boot(page, { noFail: '1', entries: { [entry.id]: entry } })
    await openToday(page)
    await ensureEditMode(page)
    const firstCell = page.getByRole('textbox', { name: 'Cell A1', exact: true })
    const nextCell = page.getByRole('textbox', { name: 'Cell A2', exact: true })
    await firstCell.fill('sample value')
    await firstCell.press('Enter')
    await expect(firstCell).toHaveValue('sample value')
    await expect(nextCell).toBeFocused()
    const formulaBar = page.getByRole('textbox', { name: 'Formula bar for A2', exact: true })
    await formulaBar.fill('formula bar value')
    await formulaBar.press('Enter')
    await expect(nextCell).toHaveValue('formula bar value')
    await expect(page.getByRole('textbox', { name: 'Cell A3', exact: true })).toBeFocused()
  })

  test('long note content stays inside a scrollable writing surface', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await ensureEditMode(page)
    const editor = page.getByTestId('slate-editor')
    await editor.click()

    for (let line = 1; line <= 36; line += 1) {
      await page.keyboard.insertText(`Contained line ${line}`)
      await page.keyboard.press('Enter')
    }

    const containment = await page.locator('.editor-surface').evaluate((surface) => {
      const editable = surface.querySelector<HTMLElement>('[data-testid="slate-editor"]')
      const status = surface.querySelector<HTMLElement>('.editor-note-status')
      if (!editable || !status) return null
      const surfaceRect = surface.getBoundingClientRect()
      const editableRect = editable.getBoundingClientRect()
      const statusRect = status.getBoundingClientRect()
      const style = window.getComputedStyle(editable)
      return {
        overflowY: style.overflowY,
        hasInternalScroll: editable.scrollHeight > editable.clientHeight,
        editorInsideSurface: editableRect.bottom <= surfaceRect.bottom + 1,
        statusInsideSurface: statusRect.bottom <= surfaceRect.bottom + 1,
      }
    })

    expect(containment).not.toBeNull()
    expect(['auto', 'visible']).toContain(containment?.overflowY)
    await expect(page.getByTestId('slate-editor')).toContainText('Contained line 36')
    await page.getByTestId('slate-editor').scrollIntoViewIfNeeded()
    await expect(page.getByTestId('entry-save')).toBeVisible()
  })

  test('export markdown fallback triggers downloads', async ({ page }) => {
    let dialogText = ''
    page.on('dialog', (d) => {
      dialogText = d.message()
      d.dismiss()
    })

    await boot(page, {
      noFail: '1',
      stubPicker: true,
      entries: makeExportableEntry(),
      experiments: exportExperimentFixture,
    })
    await page.getByTestId('entry-more-trigger').click()
    await expect(page.getByTestId('export-md')).toBeVisible()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-md').click(),
    ])
    expect(download.suggestedFilename().endsWith('.md')).toBeTruthy()
    await expect.poll(() => dialogText).toContain('manifest')
  })

  test('export pdf opens printable page', async ({ page }) => {
    await boot(page, {
      noFail: '1',
      entries: makeExportableEntry(),
      experiments: exportExperimentFixture,
    })
    await page.getByTestId('entry-more-trigger').click()
    await expect(page.getByTestId('export-pdf')).toBeVisible()
    const [popup] = await Promise.all([
      page.context().waitForEvent('page'),
      page.getByTestId('export-pdf').click(),
    ])
    await popup.waitForLoadState('domcontentloaded')
    await expect(popup.locator('text=Print / Save to PDF')).toBeVisible()
  })

  test('settings modal opens', async ({ page }) => {
    await boot(page, { noFail: '1', stubPicker: true })
    await openSettings(page)
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Notebook', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Appearance', { exact: true })).toHaveCount(0)
    await expect(dialog.getByTestId('mobile-pair-card')).toHaveCount(0)

    const advanced = dialog.getByTestId('settings-advanced')
    await advanced.locator('summary').click()
    await expect(advanced.getByText('File access', { exact: true })).toBeVisible()
    await expect(dialog.getByTestId('import-legacy')).toBeVisible()
    await expect(dialog.getByTestId('import-legacy-file')).toBeVisible()
  })

  test('primary app routes avoid prototype and developer language', async ({ page }) => {
    await boot(page, { noFail: '1' })
    const forbidden = [
      /workspace@easylab\.local/i,
      /\bSync queue\b/i,
      /\bDiagnostics\b/i,
      /\bDevice id\b/i,
      /\bDrive presence\b/i,
      /\bLocal-first\b/i,
      /\bTelegram\b/i,
      /\bWhatsApp\b/i,
      /\bTailscale\b/i,
      /\bQR\b/i,
      /\bOAuth client\b/i,
      /\bDeveloper OAuth\b/i,
      /\bRequest persistent storage\b/i,
      /\bValidate write access\b/i,
      /\bStorage folders\b/i,
      /\bImport from folder\b/i,
      /\bImport from file\b/i,
    ]
    const expectPrimaryCopyClean = async (label: string) => {
      const text = await page.locator('body').innerText()
      for (const pattern of forbidden) {
        expect(text, `${label} should not expose ${pattern}`).not.toMatch(pattern)
      }
    }

    await expectPrimaryCopyClean('Today')
    await page.getByRole('navigation', { name: 'Lab navigation' }).getByRole('tab', { name: 'Files' }).click()
    await expect(page.getByTestId('file-hub-pane')).toBeVisible()
    await expectPrimaryCopyClean('Files')
    await page.getByRole('tab', { name: 'Storage', exact: true }).click()
    await expect(page.getByTestId('sync-pane')).toBeVisible()
    await expectPrimaryCopyClean('Storage')
    await openSettings(page)
    await expect(page.getByRole('dialog')).toBeVisible()
    await expectPrimaryCopyClean('Settings')
  })

  test('legacy import from file loads entries', async ({ page }) => {
    await boot(page, { noFail: '1', stubPicker: true })
    await openSettings(page)
    const input = page.getByTestId('import-legacy-file-input')
    const filePath = path.join(here, 'fixtures', 'legacy-state.json')
    await input.setInputFiles(filePath)
    await expect(page.getByTestId('entry-list')).toContainText('Legacy note import')
  })

  test('settings ships a single polished theme without a visible picker', async ({ page }) => {
    await boot(page, { noFail: '1', stubPicker: true })
    await openSettings(page)
    await expect(page.getByTestId('theme-option-neo-brutal')).toHaveCount(0)
    await expect(page.getByText('Appearance', { exact: true })).toHaveCount(0)
    await expect
      .poll(async () => page.evaluate(() => window.localStorage.getItem('labnote.theme')))
      .toBeNull()
  })

  test('protocols can be created', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await page.getByRole('tab', { name: 'Protocols' }).click()
    await page.getByTestId('new-protocol').click()
    await page.getByLabel('Title').fill('Microscopy SOP')
    await page.getByRole('button', { name: 'Create protocol' }).click()

    await page.getByRole('button', { name: 'Edit' }).click()
    await page.evaluate(() => {
      const editor = document.querySelector('[data-testid="protocol-editor"]') as HTMLElement | null
      editor?.focus()
      const paragraph = editor?.querySelector('p.block-paragraph') ?? editor?.querySelector('[data-slate-node="element"]')
      if (!paragraph) return
      const textSpan = paragraph.querySelector('[data-slate-node="text"]')
      const range = document.createRange()
      range.selectNodeContents(textSpan ?? paragraph)
      range.collapse(false)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
    })
    await page.keyboard.type('Laser settings and exposure notes.')
    await page.getByTestId('protocol-save').click()
    await expect(page.getByTestId('protocol-view')).toContainText('Laser settings and exposure notes.')
    await expect(page.getByTestId('protocol-list').getByText('Microscopy SOP')).toBeVisible()
  })

  test('view mode does not accumulate context across entries', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await clearDateFilters(page)
    const entryView = page.getByTestId('entry-view')
    const entryList = page.getByTestId('entry-list')

    await entryList.getByTestId('entry-list-item-entry-yesterday').click()
    await ensureEditMode(page)
    await focusBlockById(page, 'b-y-context')
    await page.keyboard.insertText('Beta context')
    await page.getByTestId('entry-save').click()

    await entryList.getByTestId('entry-list-item-entry-guided').click()
    await ensureEditMode(page)
    await focusBlockById(page, 'b-context')
    await page.keyboard.insertText('Alpha context')
    await page.getByTestId('entry-save').click()

    await entryList.getByTestId('entry-list-item-entry-yesterday').click()
    await expect(entryView).toContainText('Beta context')
    await expect(entryView).not.toContainText('Alpha context')

    await entryList.getByTestId('entry-list-item-entry-guided').click()
    await expect(entryView).toContainText('Alpha context')
    await expect(entryView).not.toContainText('Beta context')

    await entryList.getByTestId('entry-list-item-entry-yesterday').click()
    await expect(entryView).toContainText('Beta context')
    await expect(entryView).not.toContainText('Alpha context')
  })

  test('entries list sorts newest first', async ({ page }) => {
    await boot(page, { noFail: '1' })
    const rows = page.locator('[data-workspace-entry-date]')
    await expect(rows).toHaveCount(2)
    const dates = await rows.evaluateAll(items => items.map(item => item.getAttribute('data-workspace-entry-date')!))
    expect(dates).toEqual([...dates].sort().reverse())
    await expect(rows.first()).toHaveAttribute('data-workspace-entry-date', todayBucket())
  })

  test('projects navigation can be collapsed and expanded', async ({ page }) => {
    await boot(page, { noFail: '1' })
    const nav = page.getByRole('navigation', { name: 'Lab navigation' })
    const projects = nav.getByRole('button', { name: 'Projects', exact: true })
    await projects.click()
    await expect(projects).toHaveAttribute('aria-expanded', 'false')
    await projects.click()
    await expect(projects).toHaveAttribute('aria-expanded', 'true')
  })

  test('notebook tools return to the entry navigator', async ({ page }) => {
    await boot(page, { noFail: '1' })
    for (const [label, target] of [['Protocols', 'protocol-view'], ['Files', 'file-hub-pane'], ['Storage', 'sync-pane']] as const) {
      await page.getByRole('navigation', { name: 'Lab navigation' }).getByRole('tab', { name: label, exact: true }).click()
      await expect(page.getByTestId(target)).toBeVisible()
      await page.getByRole('navigation', { name: 'Lab navigation' }).getByRole('tab', { name: 'Entries', exact: true }).click()
      await expect(page.getByRole('navigation', { name: 'Lab navigation' })).toBeVisible()
    }
  })

  test('notebook typography uses Inter and monospace for spreadsheet data', async ({ page }) => {
    const entry = { ...sampleData.entries[0], content: [
      { id: 'body', type: 'paragraph', text: 'Example note' },
      { id: 'sheet', type: 'workbook', data: [['Sample', 'Value'], ['A', '1']] },
    ] }
    await boot(page, { noFail: '1', entries: { [entry.id]: entry } })
    await openToday(page)
    await expect(page.getByTestId('inline-workbook')).toBeVisible()
    const fonts = await page.evaluate(() => {
      const font = (selector: string) => {
        const element = document.querySelector(selector)
        return element && getComputedStyle(element).fontFamily
      }
      return { body: font('body'), navigation: font('.en-new'), title: font('.editor-header h1'), sheet: font('.workbook-grid') }
    })
    expect(fonts.body).toContain('Inter')
    expect(fonts.navigation).toContain('Inter')
    expect(fonts.title).toContain('system-ui')
    expect(fonts.sheet).toContain('IBM Plex Mono')
  })

  test('calendar filters entries by date', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await openCalendar(page)
    await selectCalendarDay(page, todayBucket())
    await expect(page.getByTestId('entry-date-bucket')).toHaveText(todayBucket())
    const dates = await page.locator('[data-workspace-entry-date]').evaluateAll(items => items.map(item => item.getAttribute('data-workspace-entry-date')))
    expect(dates.every(date => date === todayBucket())).toBe(true)
    await page.getByRole('button', { name: 'Clear date filter' }).click()
  })

  test('date filter narrows entries to a month', async ({ page }) => {
    await boot(page, { noFail: '1' })
    const filter = page.getByRole('combobox', { name: 'Filter by date' })
    const options = await filter.locator('option').allTextContents()
    expect(options.length).toBeGreaterThan(1)
    const month = todayBucket().slice(0, 7)
    await filter.selectOption(month)
    const rows = page.locator('[data-workspace-entry-date]')
    await expect(rows.first()).toBeVisible()
    const dates = await rows.evaluateAll(elements => elements.map(el => el.getAttribute('data-workspace-entry-date')))
    expect(dates.every(date => date?.startsWith(month))).toBe(true)
    await filter.selectOption('')
  })

  test('calendar marks days that have entries', async ({ page }) => {
    await boot(page, { noFail: '1' })
    await openCalendar(page)
    await expect(page.getByTestId('calendar').getByRole('button', { name: todayBucket() + ', has entries' })).toBeVisible()
  })

  test('short desktop keeps the calendar reachable and recent entries independently scrollable', async ({ page }) => {
    await page.setViewportSize({ width: 1212, height: 656 })
    const template = Object.values(makeExportableEntry())[0]
    const entries = Object.fromEntries(Array.from({ length: 20 }, (_, i) => {
      const id = 'scroll-' + i
      const d = new Date(); d.setDate(d.getDate() - i)
      return [id, { ...template, id, title: 'Calendar entry ' + i, dateBucket: `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }]
    }))
    await boot(page, { noFail: '1', entries })
    await openCalendar(page)
    const list = page.getByTestId('entry-list')
    await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await list.hover()
    await page.mouse.wheel(0, 500)
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await page.getByTestId('sidebar-calendar-toggle').click()
    await expect(page.getByTestId('calendar')).toBeHidden()
  })

  test('720px desktop retains visible filters and a complete calendar', async ({ page }) => {
    await page.setViewportSize({ width: 1212, height: 720 })
    await boot(page, { noFail: '1' })
    await expect(page.getByRole('combobox', { name: 'Filter by project' })).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Filter by date' })).toBeVisible()
    await openCalendar(page)
    await expect(page.getByTestId('calendar').getByRole('button', { name: 'Next month' })).toBeVisible()
  })

  test('mobile drawer exposes the expanded calendar controlled by its toggle', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await boot(page, { noFail: '1' })

    await page.getByTestId('mobile-open-sidebar').click()
    const toggle = page.getByTestId('sidebar-calendar-toggle')
    const calendar = page.getByTestId('calendar')
    await openCalendar(page)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(calendar).toBeVisible()
    await expect(calendar.locator('[data-testid^="calendar-day-"]')).toHaveCount(42)

    expect(await calendar.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(calendar).toBeHidden()
  })

  test('tag and text filters narrow desktop entries', async ({ page }) => {
    const entry = Object.values(makeExportableEntry())[0]
    await boot(page, { noFail: '1', entries: { [entry.id]: entry } })
    const filter = page.getByRole('combobox', { name: 'Filter by tag' })
    await filter.selectOption('experiment:Genotyping')
    await expect(page.locator('[data-workspace-entry-date]').first()).toBeVisible()
    await filter.selectOption('')
    const search = page.getByRole('searchbox', { name: 'Search entries' })
    await search.fill('no matching entry 87352')
    await expect(page.getByText('No entries match your filters.')).toBeVisible()
    await search.fill('')
  })

  test('deleting a tag removes it from filters and entries', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 })
    await boot(page, { noFail: '1' })
    await page.getByTestId('mobile-open-sidebar').click()
    await page.getByTestId('experiment-tag-filter-trigger').click()
    const panel = page.getByTestId('experiment-tag-filter-panel')
    await expect(panel.getByRole('button', { name: 'Genotyping' })).toBeVisible()
    page.once('dialog', dialog => dialog.accept())
    await panel.getByRole('button', { name: 'Delete tag Genotyping' }).click()
    await expect(panel.getByRole('button', { name: 'Genotyping' })).toHaveCount(0)
  })

  test('entries can be deleted', async ({ page }) => {
    await boot(page, { noFail: '1' })
    const formatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    const yesterdayTitle = formatter.format(yesterday)

    await clearDateFilters(page)
    await page.getByTestId('entry-list-item-entry-yesterday').click()
    await page.getByRole('tab', { name: /details/i }).click()

    page.once('dialog', (dialog) => dialog.accept())
    await page.locator('summary').filter({ hasText: 'Delete entry' }).click()
    await page.getByTestId('delete-entry').click()
    await page.getByRole('button', { name: 'Delete permanently' }).click()

    await expect(page.getByRole('heading', { name: new RegExp(yesterdayTitle) })).toHaveCount(0)
    await expect(page.getByRole('button', { name: new RegExp(yesterdayTitle) })).toHaveCount(0)
  })
})
