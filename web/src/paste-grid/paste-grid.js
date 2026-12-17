const DEFAULT_COLUMNS = 1

const columnName = (index) => {
  let label = ''
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + ((value - 1) % 26)) + label
  }
  return label
}

const cellAddress = (row, column) => `${columnName(column)}${row + 1}`

const delimiterFor = (text) => {
  let quoted = false
  let tabs = 0
  let commas = 0
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '"') {
      if (quoted && text[index + 1] === '"') index += 1
      else quoted = !quoted
    } else if (!quoted && character === '\t') tabs += 1
    else if (!quoted && character === ',') commas += 1
    else if (!quoted && (character === '\n' || character === '\r')) break
  }
  return tabs > 0 ? '\t' : commas > 0 ? ',' : '\t'
}

/** Parse a pasted TSV or CSV table while retaining blank and trailing cells. */
export function parseGrid(value, rejectIncomplete = false) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n')
  if (text === '') return [['']]
  const delimiter = delimiterFor(text)
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        cell += '"'
        index += 1
      } else if (quoted || cell.length === 0) {
        quoted = !quoted
      } else {
        cell += character
      }
    } else if (!quoted && character === delimiter) {
      row.push(cell)
      cell = ''
    } else if (!quoted && character === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += character
    }
  }
  if (quoted && rejectIncomplete) {
    throw new SyntaxError('Paste cancelled. Close the quotation mark at ' + cellAddress(rows.length, row.length) + ' in the source table and paste again. Your existing cells are unchanged.')
  }
  row.push(cell)
  rows.push(row)
  return rows
}

const encodeCell = (value, _index, row) => {
  const text = String(value ?? '')
  return /[\t\n\r"]/.test(text) || (row.length === 1 && text.includes(',')) ? `"${text.replaceAll('"', '""')}"` : text
}

/** Serialize without trimming or dropping blank rows and columns. */
export function serializeGrid(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return ''
  return rows.map((row) => (Array.isArray(row) ? row : ['']).map(encodeCell).join('\t')).join('\n')
}

const cloneRows = (rows) => rows.map((row) => row.slice())

const normalizeRows = (rows, minimumColumns = DEFAULT_COLUMNS) => {
  const width = Math.max(minimumColumns, ...rows.map((row) => row.length), 1)
  return rows.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? ''))
}

const boundsFor = (anchor, focus) => ({
  top: Math.min(anchor.row, focus.row),
  bottom: Math.max(anchor.row, focus.row),
  left: Math.min(anchor.column, focus.column),
  right: Math.max(anchor.column, focus.column),
})

const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value))

const makeElement = (tag, className, text) => {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/**
 * Mount a dependency-free spreadsheet editor.
 * @returns {{ update(next: object): void, destroy(): void, focus(): void }}
 */
export function mountGrid(host, initialProps) {
  if (!(host instanceof HTMLElement)) throw new TypeError('PasteGrid needs an HTML element host.')
  let props = { label: 'Editable table', value: '', minColumns: DEFAULT_COLUMNS, ...initialProps }
  let rows = normalizeRows(parseGrid(props.value), props.minColumns)
  let lastExternalValue = String(props.value ?? '')
  let anchor = { row: 0, column: 0 }
  let focus = { row: 0, column: 0 }
  let dragging = false
  let programmaticFocus = false
  let suppressPointerFocus = false
  let destroyed = false
  let table
  let formulaInput
  let address
  let issueLine

  host.replaceChildren()
  const root = makeElement('section', 'easylab-paste-grid')
  root.dataset.pasteGrid = ''
  root.tabIndex = -1
  const hiddenLabel = makeElement('h3', 'easylab-paste-grid__sr-only', props.label)
  hiddenLabel.id = `${props.id || 'paste-grid'}-label`
  root.setAttribute('aria-labelledby', hiddenLabel.id)
  root.append(hiddenLabel)

  const toolbar = makeElement('div', 'easylab-paste-grid__toolbar')
  const headerControl = makeElement('label', 'easylab-paste-grid__header-control')
  const headerCheckbox = document.createElement('input')
  headerCheckbox.type = 'checkbox'
  headerCheckbox.checked = Boolean(props.hasHeader)
  headerCheckbox.disabled = props.onHeaderChange === undefined || Boolean(props.disabled)
  const headerText = makeElement('span', '', 'First row is a header')
  headerControl.append(headerCheckbox, headerText)
  headerControl.hidden = props.onHeaderChange === undefined
  toolbar.append(headerControl)
  const toolbarActions = makeElement('div', 'easylab-paste-grid__toolbar-actions')
  const addButton = makeElement('button', 'easylab-paste-grid__button', '＋ Add row')
  addButton.type = 'button'
  const deleteButton = makeElement('button', 'easylab-paste-grid__button', '⌫ Delete row')
  deleteButton.type = 'button'
  toolbarActions.append(addButton, deleteButton)
  toolbar.append(toolbarActions)
  if (props.onHeaderChange === undefined) toolbar.classList.add('has-actions-only')
  root.append(toolbar)

  const formula = makeElement('div', 'easylab-paste-grid__formula')
  address = makeElement('span', 'easylab-paste-grid__address', 'A1')
  formulaInput = document.createElement('textarea')
  formulaInput.rows = 1
  formulaInput.className = 'easylab-paste-grid__formula-input'
  formulaInput.setAttribute('aria-label', 'Selected cell value')
  formulaInput.placeholder = props.placeholder ?? ''
  formula.append(address, formulaInput)
  root.append(formula)

  const viewport = makeElement('div', 'easylab-paste-grid__viewport')
  table = makeElement('table', 'easylab-paste-grid__table')
  table.setAttribute('role', 'grid')
  table.setAttribute('aria-label', props.label)
  table.tabIndex = 0
  viewport.append(table)
  root.append(viewport)
  issueLine = makeElement('div', 'easylab-paste-grid__issue')
  issueLine.setAttribute('aria-live', 'polite')
  root.append(issueLine)
  host.append(root)

  const issueAt = (row, column) => props.issues?.find((issue) => issue.row === row && issue.col === column)
  const selectionBounds = () => boundsFor(anchor, focus)
  const selectedCell = () => rows[focus.row]?.[focus.column] ?? ''
  const isSelected = (row, column) => {
    const range = selectionBounds()
    return row >= range.top && row <= range.bottom && column >= range.left && column <= range.right
  }
  const syncStatus = () => {
    address.textContent = cellAddress(focus.row, focus.column)
    formulaInput.value = selectedCell()
    const issue = issueAt(focus.row, focus.column)
    issueLine.textContent = issue ? `${cellAddress(focus.row, focus.column)}  ${issue.message}` : ''
    issueLine.hidden = !issue
  }
  const emit = () => {
    const value = serializeGrid(rows)
    lastExternalValue = value
    props.onChange?.(value)
  }
  const ensurePosition = (row, column) => {
    const width = Math.max(props.minColumns ?? DEFAULT_COLUMNS, ...rows.map((item) => item.length), column + 1)
    while (rows.length <= row) rows.push(Array(width).fill(''))
    rows = normalizeRows(rows, width)
  }
  const setCell = (row, column, value) => {
    rows[row][column] = value
    emit()
  }
  const moveFocus = (row, column, extend = false) => {
    const next = {
      row: clamp(row, 0, Math.max(rows.length - 1, 0)),
      column: clamp(column, 0, Math.max((rows[0]?.length ?? 1) - 1, 0)),
    }
    focus = next
    if (!extend) anchor = next
    renderSelection()
    const active = table.querySelector(`[data-row="${focus.row}"][data-column="${focus.column}"] :is(input,textarea)`)
    programmaticFocus = true
    active?.focus({ preventScroll: true })
    programmaticFocus = false
    active?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const renderSelection = () => {
    table.querySelectorAll('[data-row][data-column]').forEach((cell) => {
      const row = Number(cell.dataset.row)
      const column = Number(cell.dataset.column)
      cell.classList.toggle('is-selected', isSelected(row, column))
      cell.classList.toggle('is-focus', row === focus.row && column === focus.column)
    })
    syncStatus()
  }
  const pasteAt = (startRow, startColumn, text) => {
    let pasted
    try {
      pasted = parseGrid(text, true)
    } catch (issue) {
      issueLine.textContent = issue.message
      issueLine.hidden = false
      return
    }
    const width = Math.max(...pasted.map((row) => row.length), 1)
    ensurePosition(startRow + pasted.length - 1, startColumn + width - 1)
    pasted.forEach((sourceRow, rowOffset) => {
      for (let columnOffset = 0; columnOffset < width; columnOffset += 1) {
        rows[startRow + rowOffset][startColumn + columnOffset] = sourceRow[columnOffset] ?? ''
      }
    })
    focus = { row: startRow + pasted.length - 1, column: startColumn + width - 1 }
    anchor = { row: startRow, column: startColumn }
    emit()
    render()
  }
  const selectedText = () => {
    const range = selectionBounds()
    return serializeGrid(rows.slice(range.top, range.bottom + 1).map((row) => row.slice(range.left, range.right + 1)))
  }
  const deleteSelection = () => {
    const range = selectionBounds()
    for (let row = range.top; row <= range.bottom; row += 1) {
      for (let column = range.left; column <= range.right; column += 1) rows[row][column] = ''
    }
    emit()
    render()
  }
  const handleKeyDown = (event) => {
    if (props.disabled) return
    const target = event.target
    const isInput = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
    const rangeSelected = anchor.row !== focus.row || anchor.column !== focus.column
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      anchor = { row: 0, column: 0 }
      focus = { row: rows.length - 1, column: (rows[0]?.length ?? 1) - 1 }
      renderSelection()
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && (!isInput || rangeSelected)) {
      event.preventDefault()
      deleteSelection()
      return
    }
    const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }
    const shouldMoveFromInput = isInput && (
      event.shiftKey
      || event.key === 'ArrowUp'
      || event.key === 'ArrowDown'
      || (event.key === 'ArrowLeft' && target.selectionStart === 0 && target.selectionEnd === 0)
      || (event.key === 'ArrowRight' && target.selectionStart === target.value.length && target.selectionEnd === target.value.length)
    )
    if (moves[event.key] && (!isInput || shouldMoveFromInput || event.altKey || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      const [row, column] = moves[event.key]
      moveFocus(focus.row + row, focus.column + column, event.shiftKey)
    } else if (event.key === 'Tab') {
      event.preventDefault()
      let row = focus.row
      let column = focus.column + (event.shiftKey ? -1 : 1)
      if (column >= rows[0].length) { column = 0; row += 1 }
      if (column < 0) { column = rows[0].length - 1; row -= 1 }
      if (row >= rows.length) {
        rows.push(Array(rows[0].length).fill(''))
        emit()
        render()
      }
      moveFocus(row, column)
    } else if (event.key === 'Enter' && !event.shiftKey && isInput) {
      event.preventDefault()
      moveFocus(focus.row + 1, focus.column)
    }
  }
  const handleCopy = (event) => {
    const input = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement ? event.target : null
    const cellRange = anchor.row !== focus.row || anchor.column !== focus.column
    const hasTextSelection = input && input.selectionStart !== input.selectionEnd
    if (!input || cellRange || !hasTextSelection) {
      event.preventDefault()
      event.clipboardData?.setData('text/plain', selectedText())
    }
  }
  const handlePaste = (event) => {
    if (props.disabled) return
    const text = event.clipboardData?.getData('text/plain')
    if (text === undefined) return
    const isTable = /[\t\r\n,]/.test(text)
    const hasRange = anchor.row !== focus.row || anchor.column !== focus.column
    if (isTable || hasRange) {
      event.preventDefault()
      pasteAt(selectionBounds().top, selectionBounds().left, text)
    }
  }
  const render = () => {
    const active = document.activeElement
    const caret = table.contains(active) && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
      ? [active.selectionStart, active.selectionEnd] : null
    rows = normalizeRows(rows, props.minColumns)
    focus = {
      row: clamp(focus.row, 0, rows.length - 1),
      column: clamp(focus.column, 0, rows[0].length - 1),
    }
    anchor = {
      row: clamp(anchor.row, 0, rows.length - 1),
      column: clamp(anchor.column, 0, rows[0].length - 1),
    }
    const head = document.createElement('thead')
    const headingRow = document.createElement('tr')
    const corner = makeElement('th', 'easylab-paste-grid__corner')
    corner.scope = 'col'
    headingRow.append(corner)
    rows[0].forEach((_, column) => {
      const heading = makeElement('th', 'easylab-paste-grid__column', columnName(column))
      heading.scope = 'col'
      headingRow.append(heading)
    })
    head.append(headingRow)
    const body = document.createElement('tbody')
    rows.forEach((row, rowIndex) => {
      const tableRow = document.createElement('tr')
      if (props.hasHeader && rowIndex === 0) tableRow.classList.add('is-header-row')
      const rowHeading = makeElement('th', 'easylab-paste-grid__row', String(rowIndex + 1))
      rowHeading.scope = 'row'
      tableRow.append(rowHeading)
      row.forEach((value, columnIndex) => {
        const cell = makeElement('td', 'easylab-paste-grid__cell')
        cell.dataset.row = String(rowIndex)
        cell.dataset.column = String(columnIndex)
        // Single-line HTML inputs discard embedded line breaks on assignment.
        const input = document.createElement(value.includes('\n') ? 'textarea' : 'input')
        if (input instanceof HTMLTextAreaElement) input.rows = 2
        input.value = value
        input.disabled = Boolean(props.disabled)
        input.setAttribute('aria-label', `${columnName(columnIndex)}${rowIndex + 1}`)
        if (rowIndex === 0 && columnIndex === 0) input.placeholder = props.placeholder ?? ''
        const issue = issueAt(rowIndex, columnIndex)
        if (issue) {
          cell.classList.add('has-error')
          input.setAttribute('aria-invalid', 'true')
          input.title = issue.message
          const warning = makeElement('span', 'easylab-paste-grid__warning', '!')
          warning.setAttribute('aria-hidden', 'true')
          cell.append(warning)
        }
        input.addEventListener('focus', () => {
          focus = { row: rowIndex, column: columnIndex }
          if (!dragging && !programmaticFocus && !suppressPointerFocus) anchor = focus
          renderSelection()
        })
        input.addEventListener('input', () => {
          setCell(rowIndex, columnIndex, input.value)
          formulaInput.value = input.value
        })
        cell.addEventListener('pointerdown', (event) => {
          if (event.button !== 0) return
          dragging = true
          root.dataset.dragging = 'true'
          focus = { row: rowIndex, column: columnIndex }
          if (!event.shiftKey) anchor = focus
          renderSelection()
        })
        cell.addEventListener('pointerenter', () => {
          if (!dragging) return
          focus = { row: rowIndex, column: columnIndex }
          renderSelection()
        })
        cell.append(input)
        tableRow.append(cell)
      })
      body.append(tableRow)
    })
    table.replaceChildren(head, body)
    table.setAttribute('aria-rowcount', String(rows.length))
    table.setAttribute('aria-colcount', String(rows[0].length))
    addButton.disabled = Boolean(props.disabled)
    deleteButton.disabled = Boolean(props.disabled) || rows.length === 1
    headerCheckbox.checked = Boolean(props.hasHeader)
    headerCheckbox.disabled = props.onHeaderChange === undefined || Boolean(props.disabled)
    headerControl.hidden = props.onHeaderChange === undefined
    toolbar.classList.toggle('has-actions-only', props.onHeaderChange === undefined)
    formulaInput.disabled = Boolean(props.disabled)
    renderSelection()
    if (caret) {
      const field = table.querySelector('[data-row="' + focus.row + '"][data-column="' + focus.column + '"] :is(input,textarea)')
      programmaticFocus = true
      field?.focus({preventScroll:true})
      field?.setSelectionRange(...caret)
      programmaticFocus = false
    }
  }

  headerCheckbox.addEventListener('change', () => props.onHeaderChange?.(headerCheckbox.checked))
  addButton.addEventListener('click', () => {
    rows.push(Array(rows[0]?.length || props.minColumns || DEFAULT_COLUMNS).fill(''))
    focus = { row: rows.length - 1, column: 0 }
    anchor = focus
    emit()
    render()
    moveFocus(focus.row, 0)
  })
  deleteButton.addEventListener('click', () => {
    const range = selectionBounds()
    rows.splice(range.top, range.bottom - range.top + 1)
    if (rows.length === 0) rows = [Array(props.minColumns || DEFAULT_COLUMNS).fill('')]
    focus = { row: Math.min(range.top, rows.length - 1), column: 0 }
    anchor = focus
    emit()
    render()
  })
  formulaInput.addEventListener('input', () => {
    setCell(focus.row, focus.column, formulaInput.value)
    const input = table.querySelector(`[data-row="${focus.row}"][data-column="${focus.column}"] :is(input,textarea)`)
    if (input) input.value = formulaInput.value
  })
  formulaInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      moveFocus(focus.row + 1, focus.column)
    }
  })
  root.addEventListener('keydown', handleKeyDown)
  root.addEventListener('copy', handleCopy)
  root.addEventListener('paste', handlePaste)
  const extendDrag = (event) => {
    if (!dragging) return
    const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-row][data-column]')
    if (!(cell instanceof HTMLElement) || !root.contains(cell)) return
    focus = { row: Number(cell.dataset.row), column: Number(cell.dataset.column) }
    renderSelection()
  }
  const endDrag = () => {
    const selectedRange = anchor.row !== focus.row || anchor.column !== focus.column
    dragging = false
    delete root.dataset.dragging
    if (selectedRange) {
      suppressPointerFocus = true
      window.setTimeout(() => { suppressPointerFocus = false }, 0)
    }
  }
  window.addEventListener('pointerup', endDrag)
  window.addEventListener('pointermove', extendDrag)
  render()

  return {
    update(nextProps) {
      if (destroyed) return
      const nextValue = String(nextProps.value ?? props.value ?? '')
      const old = props
      props = { ...props, ...nextProps }
      // An input echo must not replace the field under the user's cursor.
      if (nextValue === lastExternalValue && old.hasHeader === props.hasHeader &&
          old.disabled === props.disabled && old.placeholder === props.placeholder &&
          old.minColumns === props.minColumns && !!old.onHeaderChange === !!props.onHeaderChange &&
          JSON.stringify(old.issues) === JSON.stringify(props.issues)) return
      formulaInput.placeholder = props.placeholder ?? ''
      if (nextValue !== lastExternalValue || props.minColumns !== old.minColumns) {
        rows = normalizeRows(parseGrid(nextValue), props.minColumns)
        lastExternalValue = nextValue
        anchor = { row: 0, column: 0 }
        focus = anchor
      }
      render()
    },
    destroy() {
      destroyed = true
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointermove', extendDrag)
      host.replaceChildren()
    },
    focus() {
      moveFocus(focus.row, focus.column)
    },
  }
}
