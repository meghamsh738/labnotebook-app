import { useMemo, useState, type ReactNode } from 'react'
import './EntryNavigator.css'

type Note = { id: string; title: string; dateBucket: string; projectId?: string; projectTags?: string[]; experimentTags?: string[]; content?: unknown[] }
type Project = { id: string; title: string; archived?: boolean }
export type EntryNavigatorProps = {
  entries: Note[]
  projects: Project[]
  selectedId: string
  onSelect: (id: string) => void
  onNew: (date?: string) => void
  mode: string
  protocols: { id: string; title: string }[]
  selectedProtocolId: string
  onSettings: () => void
  onNewProtocol: () => void
  onSelectProtocol: (id: string) => void
  onNavigate: (page: 'entries' | 'protocols' | 'files' | 'storage') => void
  onProject?: (id: string) => void
  calendar?: ReactNode
}

const icons = {
  sliders: 'M3 6h6m4 0h8M3 12h10m4 0h4M3 18h3m4 0h11M9 4v4M17 10v4M6 16v4',
  plus: 'M12 5v14M5 12h14',
  search: 'm21 21-4.5-4.5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z',
  pin: 'm15 3 6 6-4 1-4 5-1 4-7-7 4-1 5-4 1-4ZM9 15l-6 6',
  file: 'M6 3h8l5 5v13H6zM14 3v6h5M9 13h7M9 16h7',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v5M16 3v5',
  folder: 'M3 6h7l2 3h9v12H3z',
  down: 'm6 9 6 6 6-6',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  book: 'M5 4h13v16H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM5 17h13',
  box: 'M4 8h16v13H4zM3 4h18v4H3zM9 12h6',
}
function Icon({ name }: { name: keyof typeof icons }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>
}

const pinKey = 'labnote.account.local-primary-v1.labnote.pinnedEntryIds'
const colors = ['#14965a', '#8265e8', '#3985ef', '#db7d37', '#a3549e']
const dateValue = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T12:00:00') : null
const monthLabel = (value: string) => {
  const date = dateValue(value)
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'Undated'
}
function searchableText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(searchableText).join(' ')
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return ['text', 'title', 'caption', 'runs', 'items', 'rows', 'data', 'cells'].map(key => searchableText(record[key])).join(' ')
  }
  return ''
}
function initialPins(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(pinKey) || '[]')
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  } catch { return [] }
}

export default function EntryNavigator({ entries, projects, selectedId, onSelect, onNew, onNavigate, onProject, calendar,
  mode, protocols, selectedProtocolId, onSettings, onNewProtocol, onSelectProtocol }: EntryNavigatorProps) {
  const [query, setQuery] = useState('')
  const [project, setProject] = useState('')
  const [date, setDate] = useState('')
  const [pins, setPins] = useState<string[]>(initialPins)
  const [tag, setTag] = useState('')
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), 1)
  })
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [menu, setMenu] = useState('')
  const availableProjects = useMemo(() => projects.filter(p => !p.archived), [projects])
  const months = useMemo(() => Array.from(new Set(entries.map(e => e.dateBucket?.slice(0, 7)).filter(Boolean))).sort().reverse(), [entries])
  const matches = useMemo(() => entries.filter(e => {
    const projectTitle = availableProjects.find(p => p.id === project)?.title
    const projectMatch = !project || e.projectId === project || e.projectTags?.includes(project) || (projectTitle && e.projectTags?.includes(projectTitle))
    const tagMatch = !tag || (tag.startsWith('project:') ? e.projectTags?.includes(tag.slice(8)) : e.experimentTags?.includes(tag.slice(11)))
    const searchMatch = !query.trim() || [e.title, e.dateBucket, ...e.projectTags ?? [], ...e.experimentTags ?? [], searchableText(e.content)].join(' ').toLowerCase().includes(query.trim().toLowerCase())
    return projectMatch && tagMatch && searchMatch && (!date || e.dateBucket?.startsWith(date))
  }).sort((a, b) => (b.dateBucket || '').localeCompare(a.dateBucket || '') || a.title.localeCompare(b.title)), [entries, project, query, date, tag, availableProjects])
  const pinned = matches.filter(e => pins.includes(e.id))
  const groups = new Map<string, Note[]>()
  for (const entry of matches) {
    const label = monthLabel(entry.dateBucket || '')
    groups.set(label, [...groups.get(label) ?? [], entry])
  }
  const projectTags = Array.from(new Set(entries.flatMap(e => e.projectTags ?? []))).sort()
  const experimentTags = Array.from(new Set(entries.flatMap(e => e.experimentTags ?? []))).sort()
  const calendarDays = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0).getDate()
  const calendarOffset = (calendarMonth.getDay() + 6) % 7
  function selectDay(day: number) {
    const value = calendarMonth.getFullYear() + '-' + String(calendarMonth.getMonth() + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0')
    setDate(date === value ? '' : value)
    const note = entries.find(entry => entry.dateBucket === value)
    if (note) onSelect(note.id)
  }
  function startEntry(day?: string) {
    setDate(day || '')
    setQuery('')
    setProject('')
    setTag('')
    setMenu('')
    onNew(day)
  }
  function togglePin(id: string) {
    const next = pins.includes(id) ? pins.filter(p => p !== id) : [...pins, id]
    try { localStorage.setItem(pinKey, JSON.stringify(next)) } catch { return }
    setPins(next)
    setMenu('')
  }
  function selectProject(id: string) {
    setProject(id)
    onProject?.(id)
  }
  function row(entry: Note, pinnedRow = false) {
    return <div key={entry.id} className={'en-row' + (mode === 'entries' && selectedId === entry.id ? ' en-selected' : '')}>
      <button type="button" className="en-row-main" data-testid={pinnedRow ? 'pinned-entry-' + entry.id : 'entry-list-item-' + entry.id} data-workspace-entry-date={pinnedRow ? undefined : entry.dateBucket} aria-current={mode === 'entries' && selectedId === entry.id ? 'page' : undefined} onClick={() => { setMenu(''); onSelect(entry.id) }}>
        {pinnedRow ? <span className="en-row-icon"><Icon name="file"/></span> : <span className="en-day">{entry.dateBucket?.slice(8, 10) || '–'}</span>}
        <span className="en-title">{entry.title || 'Untitled entry'}</span>
      </button>
      <button className="en-more" type="button" aria-label={'Options for ' + (entry.title || 'Untitled entry')} aria-expanded={menu === (pinnedRow ? 'pin:' : '') + entry.id} onClick={() => setMenu(menu === (pinnedRow ? 'pin:' : '') + entry.id ? '' : (pinnedRow ? 'pin:' : '') + entry.id)}><Icon name="more"/></button>
      {menu === (pinnedRow ? 'pin:' : '') + entry.id && <div className="en-menu"><button type="button" onClick={() => togglePin(entry.id)}><Icon name="pin"/> {pins.includes(entry.id) ? 'Unpin entry' : 'Pin entry'}</button></div>}
    </div>
  }
  return <nav className="entry-navigator" aria-label="Lab navigation">
    {mode !== 'entries' && <button className="en-link en-return" type="button" role="tab" onClick={() => onNavigate('entries')}><Icon name="book"/> Entries</button>}
    {mode === 'protocols' ? <button className="en-new" type="button" onClick={onNewProtocol} data-testid="new-protocol"><Icon name="plus"/> New protocol</button> : <button className="en-new" type="button" onClick={() => startEntry()}><Icon name="plus"/> New entry</button>}
    <label className="en-search"><Icon name="search"/><input type="search" placeholder="Search entries" value={query} onChange={event => setQuery(event.target.value)} aria-label="Search entries"/></label>
    <div className="en-filters">
      <select aria-label="Filter by project" value={project} onChange={event => selectProject(event.target.value)}>
        <option value="">Project</option>{availableProjects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
        {Array.from(new Set(entries.flatMap(e => e.projectTags ?? []))).filter(tag => !availableProjects.some(p => p.title === tag)).map(tag => <option key={tag} value={tag}>{tag}</option>)}
      </select>
      <select aria-label="Filter by date" value={date} onChange={event => setDate(event.target.value)}>
        <option value="">Date</option>{date.length === 10 && <option value={date}>{date}</option>}{months.map(m => <option key={m} value={m}>{monthLabel(m + '-01')}</option>)}
      </select>
    </div>
    <div className="en-scroll" data-testid="entry-list">
      {mode === 'protocols' && <section className="en-section" data-testid="protocol-list">
        <h2>Protocols</h2>
        {!protocols.length && <p className="en-empty">No protocols yet.</p>}
        {protocols.map(item => <button key={item.id} className="en-link" type="button" aria-current={item.id === selectedProtocolId ? 'page' : undefined}
          data-testid={'protocol-list-item-' + item.id} onClick={() => onSelectProtocol(item.id)}><Icon name="file"/>{item.title}</button>)}
      </section>}
      {pinned.length > 0 && <section className="en-section"><h2><Icon name="pin"/> Pinned</h2>{pinned.map(e => row(e, true))}</section>}
      {Array.from(groups).map(([label, notes]) => <section key={label} className="en-section en-month"><h2>{label}</h2>{notes.map(e => row(e))}</section>)}
      {!matches.length && <p className="en-empty">No entries match your filters.</p>}
      <section className="en-section en-shortcuts">
        <button type="button" className="en-link" data-testid="sidebar-calendar-toggle" aria-expanded={calendarOpen} onClick={() => setCalendarOpen(v => !v)}><Icon name="calendar"/> Calendar</button>
        {calendarOpen && <div className="en-calendar" data-testid="calendar">{calendar ?? <div className="en-calendar-fallback">
          <div className="en-calendar-head">
            <button type="button" aria-label="Previous month" onClick={() => setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1))}>‹</button>
            <strong>{calendarMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</strong>
            <button type="button" aria-label="Next month" onClick={() => setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1))}>›</button>
          </div>
          <div className="en-calendar-grid">
            {['M','T','W','T','F','S','S'].map((day, i) => <span key={i}>{day}</span>)}
            {Array.from({ length: calendarOffset }, (_, i) => <span key={'gap' + i}/>)}
            {Array.from({ length: calendarDays }, (_, i) => {
              const day = i + 1
              const value = calendarMonth.getFullYear() + '-' + String(calendarMonth.getMonth() + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0')
              const hasEntry = entries.some(entry => entry.dateBucket === value)
              return <button type="button" key={day} aria-label={value + (hasEntry ? ', has entries' : '')} aria-pressed={date === value} className={hasEntry ? 'en-day-marked' : ''} onClick={() => selectDay(day)}>{day}</button>
            })}
          </div>
          {date.length === 10 && <button type="button" className="en-link" onClick={() => startEntry(date)}><Icon name="plus"/>New entry on {date}</button>}
          {date && <button type="button" className="en-link" onClick={() => setDate('')}>Clear date filter</button>}
        </div>}</div>}
      </section>
      <section className="en-section">
        <button type="button" className="en-link en-project-heading" aria-expanded={projectsOpen} onClick={() => setProjectsOpen(v => !v)}><Icon name="folder"/> Projects <span><Icon name="down"/></span></button>
        {projectsOpen && availableProjects.map((p, index) => <button key={p.id} type="button" className={'en-project' + (project === p.id ? ' en-project-active' : '')} onClick={() => selectProject(project === p.id ? '' : p.id)}><i style={{ background: colors[index % colors.length] }}/>{p.title}</button>)}
      </section>
      {(projectTags.length > 0 || experimentTags.length > 0) && <section className="en-section en-tags">
        <label>Filter by tag
          <select value={tag} onChange={event => setTag(event.target.value)} aria-label="Filter by tag">
            <option value="">All tags</option>
            {projectTags.length > 0 && <optgroup label="Project tags">{projectTags.map(t => <option key={t} value={'project:' + t}>{t}</option>)}</optgroup>}
            {experimentTags.length > 0 && <optgroup label="Experiment tags">{experimentTags.map(t => <option key={t} value={'experiment:' + t}>{t}</option>)}</optgroup>}
          </select>
        </label>
      </section>}
      <section className="en-section en-tools" aria-label="Notebook tools">
        <button className="en-link" type="button" role="tab" aria-selected={mode === 'protocols'} onClick={() => onNavigate('protocols')}><Icon name="book"/> Protocols</button>
        <button className="en-link" type="button" role="tab" aria-selected={mode === 'file-hub'} onClick={() => onNavigate('files')}><Icon name="box"/> Files</button>
        <button className="en-link" type="button" role="tab" aria-selected={mode === 'sync'} onClick={() => onNavigate('storage')}><Icon name="folder"/> Storage</button>
        <button className="en-link" type="button" data-testid="settings-button" onClick={onSettings}><Icon name="sliders"/> Settings</button>
      </section>
    </div>
  </nav>
}
