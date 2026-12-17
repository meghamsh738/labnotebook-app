import type React from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createEditor, Editor, Element as SlateElement, Node, Path, Point, Range, Text, Transforms } from 'slate'
import { HistoryEditor, withHistory } from 'slate-history'
import type { Descendant } from 'slate'
import { Slate, Editable, withReact, ReactEditor, useSlateStatic } from 'slate-react'
import { createPortal } from 'react-dom'
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib'
import type { RenderElementProps, RenderLeafProps } from 'slate-react'
import { cacheFile, deleteCachedFile, deleteCachedFileFromScope, getCachedFile, getCachedFileReadonly } from './idb'
import { writeFileToCache, restoreCacheHandle, ensureCacheDir, pickCacheDir, clearCacheHandle } from './fileCache'
import { GuidedTutorial, type TutorialStep } from './GuidedTutorial'
import './App.css'
import './experience.css'
import './App.final.css'
import './NotebookFocus.css'
import './FocusSuite.css'
import logoMark from './assets/logo.svg'
import { sampleData, seedVersion } from './data/sampleData'
import type {
  Attachment,
  Block,
  DeviceProfile,
  Entry,
  Experiment,
  FileBoxItem,
  Project,
  Protocol,
  ChecklistItem,
  ListItem,
  PinnedRegion,
  SyncConflict,
  SyncManifest,
  TextRun,
  TombstoneRecord,
  TransferRecord,
  ListStyle,
  WorkbookCellStyle,
  DrawingStroke,
} from './domain/types'
import {
  CONNECTED_STORAGE_KEYS,
  DRIVE_ROOT_FOLDER,
  createDeviceProfile,
  createManifest,
  loadJson,
  makeFileBoxItem,
  makeTransferRecord,
  normalizeDriveConnection,
  resolveGoogleAccountStorageScope,
  resolveDriveClientId,
  fileSizeLabel,
  saveJson,
  transferStatusLabel,
  type DriveConnectionState,
  type GoogleAccountProfile,
} from './sync/connectedSync'
import {
  hashBlobSha256,
  hydrateOrMigrateJournalSnapshot,
  persistJournalSnapshot,
  type JournalHydrationResult,
  type JournalSnapshot,
} from './sync/dataCore'
import { IndexedDbBlobStore } from './sync/blobStore'
import { createJournalRepositories } from './sync/repositories'
import {
  createIndexedDbJournalStore,
  downloadAttachmentBlob,
  resolveSyncConflict as resolveStoredSyncConflict,
  syncOnce,
  type SyncEngineResult,
} from './sync/syncEngine'
import { GoogleDriveSyncProvider } from './sync/syncProvider'
import {
  createJournalBackup,
  parseJournalBackup,
  restoreJournalBackup,
  type JournalBackupRestoreResult,
} from './sync/backup'
import { LOCAL_WORKSPACE_SCOPE, readCachedAttachmentBlob, readCachedNotebookSources, type CachedNotebookSource } from './localWorkspace'

function extractPortablePackageMetadata(value: unknown): Attachment['portablePackage'] {
  if (!isRecord(value)) return undefined
  if (value.format === 'easylab.qpcr' && value.schemaVersion === 1 && isRecord(value.run) && typeof value.run.runId === 'string' && Number.isSafeInteger(value.run.revision)) {
    return {
      system: 'qPCR analysis',
      id: value.run.runId,
      name: typeof value.run.name === 'string' ? value.run.name : undefined,
      revision: value.run.revision as number,
    }
  }

  if (value.format === 'easylab.cdna' && value.version === 1 && isRecord(value.payload) && value.payload.engine === 'next-cdna-1') {
    const experiment = value.payload.experiment
    if (isRecord(experiment) && typeof experiment.id === 'string' && typeof experiment.name === 'string' && Number.isSafeInteger(experiment.revision)) {
      return { system: 'cDNA Calculator', id: experiment.id, name: experiment.name, revision: experiment.revision as number }
    }
  }

  if (value.format === 'easylab.elisa' && value.version === 1 && isRecord(value.payload) && value.payload.engineVersion === 'next-elisa-1') {
    const experiment = value.payload.experiment
    if (isRecord(experiment) && typeof experiment.id === 'string' && typeof experiment.name === 'string' && Number.isSafeInteger(experiment.revision)) {
      return { system: 'ELISA analysis', id: experiment.id, name: experiment.name, revision: experiment.revision as number }
    }
  }

  if (value.kind === 'easylab-next:qpcr-planner:experiment' && value.version === 1 && isRecord(value.settings)) {
    return {
      system: 'qPCR Planner',
      id: typeof value.settings.experimentId === 'string' ? value.settings.experimentId : undefined,
      name: typeof value.name === 'string' ? value.name : undefined,
    }
  }

  return undefined
}

const dateOnly = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})
const dateDay = new Intl.DateTimeFormat('en-US', { day: '2-digit' })
const dateMonth = new Intl.DateTimeFormat('en-US', { month: 'short' })

const APP_NAME = 'Easylab'
const APP_OWNER = 'Meghamsh Teja'
const APP_GITHUB_URL = 'https://github.com/meghamsh738'
const APP_SETUP_KEY = 'labnote.setupComplete'
const APP_PATHS_KEY = 'labnote.appPaths'
const SHARED_API_PREFIX = '/labnote-api'
const SHARED_API_INFO_URL = `${SHARED_API_PREFIX}/info`
const SHARED_API_STATE_URL = `${SHARED_API_PREFIX}/state`
const SHARED_API_UPLOAD_URL = `${SHARED_API_PREFIX}/upload`
const SHARED_STATE_VERSION = 1

type AppPaths = {
  dataRoot: string
  attachmentsRoot: string
  exportRoot: string
  syncRoot: string
}

type AppPane = 'entries' | 'protocols' | 'file-hub' | 'devices' | 'transfers' | 'sync' | 'settings'

type DriveSyncSummary = SyncEngineResult & {
  syncedAt: string
}

type BackupStatus = {
  ok: boolean
  message: string
  result?: JournalBackupRestoreResult
} | null

type StorageHealth = {
  checked: boolean
  supported: boolean
  persisted?: boolean
  usage?: number
  quota?: number
  error?: string
}

type DateRange = {
  start: string
  end: string
}

type UiIconName =
  | 'alert'
  | 'book'
  | 'camera'
  | 'check'
  | 'chevronDown'
  | 'chevronLeft'
  | 'chevronRight'
  | 'chevronUp'
  | 'desktop'
  | 'device'
  | 'download'
  | 'drive'
  | 'edit'
  | 'file'
  | 'folder'
  | 'image'
  | 'layout'
  | 'list'
  | 'minus'
  | 'more'
  | 'note'
  | 'paperclip'
  | 'plus'
  | 'refresh'
  | 'save'
  | 'search'
  | 'settings'
  | 'sliders'
  | 'spark'
  | 'tag'
  | 'table'
  | 'trash'
  | 'undo'
  | 'redo'
  | 'x'

function UiIcon({ name, className, title }: { name: UiIconName; className?: string; title?: string }) {
  const common = {
    className: ['ui-icon', className].filter(Boolean).join(' '),
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.9,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': title ? undefined : true,
    role: title ? 'img' : undefined,
  }

  const titleNode = title ? <title>{title}</title> : null
  switch (name) {
    case 'alert':
      return <svg {...common}>{titleNode}<path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10.3 4.3 2.8 18a1.6 1.6 0 0 0 1.4 2.3h15.6a1.6 1.6 0 0 0 1.4-2.3L13.7 4.3a1.9 1.9 0 0 0-3.4 0Z" /></svg>
    case 'book':
      return <svg {...common}>{titleNode}<path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12v16H7a2.5 2.5 0 0 0-2.5 2.5v-16Z" /><path d="M7 3v16" /><path d="M10 7h6" /><path d="M10 11h5" /></svg>
    case 'camera':
      return <svg {...common}>{titleNode}<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.8l1.2-2h5l1.2 2h1.8A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5v-8Z" /><circle cx="12" cy="12.5" r="3" /></svg>
    case 'check':
      return <svg {...common}>{titleNode}<path d="m5 12.5 4.2 4.2L19 7" /></svg>
    case 'chevronDown':
      return <svg {...common}>{titleNode}<path d="m6 9 6 6 6-6" /></svg>
    case 'chevronLeft':
      return <svg {...common}>{titleNode}<path d="m15 18-6-6 6-6" /></svg>
    case 'chevronRight':
      return <svg {...common}>{titleNode}<path d="m9 18 6-6-6-6" /></svg>
    case 'chevronUp':
      return <svg {...common}>{titleNode}<path d="m18 15-6-6-6 6" /></svg>
    case 'desktop':
      return <svg {...common}>{titleNode}<rect x="4" y="5" width="16" height="11.5" rx="2.2" /><path d="M8.5 20h7" /><path d="M12 16.5V20" /></svg>
    case 'device':
      return <svg {...common}>{titleNode}<rect x="3.5" y="5" width="13.2" height="9.8" rx="2.1" /><path d="M7.8 18.8h5" /><path d="M10.3 14.8v4" /><rect x="16.2" y="8.2" width="4.3" height="9.8" rx="1.4" /><path d="M17.7 15.8h1.3" /></svg>
    case 'download':
      return <svg {...common}>{titleNode}<path d="M12 4v10" /><path d="m7.5 10 4.5 4.5L16.5 10" /><path d="M5 20h14" /></svg>
    case 'drive':
      return <svg {...common}>{titleNode}<path d="M12 3.8 21 18.8H3L12 3.8Z" /><path d="m8.6 11.5 3.4-5.7 3.4 5.7" /><path d="M8.2 18.8 12 12.3l3.8 6.5" /></svg>
    case 'edit':
      return <svg {...common}>{titleNode}<path d="M4 20h4.6L19.3 9.3a2.1 2.1 0 0 0 0-3l-1.6-1.6a2.1 2.1 0 0 0-3 0L4 15.4V20Z" /><path d="m13.7 5.7 4.6 4.6" /></svg>
    case 'file':
      return <svg {...common}>{titleNode}<path d="M6.5 3.5h7L18.5 8v12.5h-12V3.5Z" /><path d="M13.5 3.5V8h5" /><path d="M9 13h6" /><path d="M9 17h4" /></svg>
    case 'folder':
      return <svg {...common}>{titleNode}<path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h4l2 2h6A2.5 2.5 0 0 1 20.5 9.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9Z" /></svg>
    case 'image':
      return <svg {...common}>{titleNode}<rect x="4" y="5" width="16" height="14" rx="2.5" /><circle cx="9" cy="10" r="1.5" /><path d="m7 17 4.2-4.2a1.5 1.5 0 0 1 2.1 0L18 17" /></svg>
    case 'layout':
      return <svg {...common}>{titleNode}<rect x="4" y="5" width="16" height="14" rx="2.5" /><path d="M9 5v14" /><path d="M4 10h16" /></svg>
    case 'list':
      return <svg {...common}>{titleNode}<path d="M8 6h12" /><path d="M8 12h12" /><path d="M8 18h12" /><path d="M4 6h.01" /><path d="M4 12h.01" /><path d="M4 18h.01" /></svg>
    case 'minus':
      return <svg {...common}>{titleNode}<path d="M5 12h14" /></svg>
    case 'more':
      return <svg {...common}>{titleNode}<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" /></svg>
    case 'note':
      return <svg {...common}>{titleNode}<path d="M6 4h9l3 3v13H6V4Z" /><path d="M15 4v4h4" /><path d="M9 12h6" /><path d="M9 16h4" /></svg>
    case 'paperclip':
      return <svg {...common}>{titleNode}<path d="m9.5 12.8 5.4-5.4a3 3 0 0 1 4.2 4.2l-7 7a5 5 0 0 1-7.1-7.1l7.3-7.3" /><path d="m8.6 15.7 7.1-7.1" /></svg>
    case 'plus':
      return <svg {...common}>{titleNode}<path d="M12 5v14" /><path d="M5 12h14" /></svg>
    case 'refresh':
      return <svg {...common}>{titleNode}<path d="M20 12a8 8 0 0 1-13.7 5.7" /><path d="M4 12A8 8 0 0 1 17.7 6.3" /><path d="M18 3v4h-4" /><path d="M6 21v-4h4" /></svg>
    case 'save':
      return <svg {...common}>{titleNode}<path d="M5 4h11l3 3v13H5V4Z" /><path d="M8 4v6h8" /><path d="M8 20v-6h8v6" /></svg>
    case 'search':
      return <svg {...common}>{titleNode}<circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></svg>
    case 'settings':
      return <svg {...common}>{titleNode}<path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" /><path d="M19.4 15a1.8 1.8 0 0 0 .4 2l.1.1-2.1 3.6-.2-.1a1.8 1.8 0 0 0-2 .3 1.8 1.8 0 0 0-.6 1.9h-4a1.8 1.8 0 0 0-.6-1.9 1.8 1.8 0 0 0-2-.3l-.2.1-2.1-3.6.1-.1a1.8 1.8 0 0 0 .4-2A1.8 1.8 0 0 0 5 13.7H4V10h1a1.8 1.8 0 0 0 1.6-1.2 1.8 1.8 0 0 0-.4-2l-.1-.1 2.1-3.6.2.1a1.8 1.8 0 0 0 2-.3A1.8 1.8 0 0 0 11 1h4a1.8 1.8 0 0 0 .6 1.9 1.8 1.8 0 0 0 2 .3l.2-.1 2.1 3.6-.1.1a1.8 1.8 0 0 0-.4 2A1.8 1.8 0 0 0 21 10h1v3.7h-1a1.8 1.8 0 0 0-1.6 1.3Z" /></svg>
    case 'sliders':
      return <svg {...common}>{titleNode}<path d="M4 7h9" /><path d="M17 7h3" /><path d="M4 17h3" /><path d="M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></svg>
    case 'spark':
      return <svg {...common}>{titleNode}<path d="m12 3 1.6 5.4L19 10l-5.4 1.6L12 17l-1.6-5.4L5 10l5.4-1.6L12 3Z" /><path d="m18.5 15 .7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7.7-2.3Z" /></svg>
    case 'tag':
      return <svg {...common}>{titleNode}<path d="M4 12.2V5h7.2l8.4 8.4a2.2 2.2 0 0 1 0 3.1l-3.1 3.1a2.2 2.2 0 0 1-3.1 0L4 12.2Z" /><circle cx="8" cy="8" r="1.2" /></svg>
    case 'table':
      return <svg {...common}>{titleNode}<rect x="4" y="5" width="16" height="14" rx="2" /><path d="M4 10h16" /><path d="M4 15h16" /><path d="M10 5v14" /><path d="M16 5v14" /></svg>
    case 'trash':
      return <svg {...common}>{titleNode}<path d="M5 7h14" /><path d="M10 11v6" /><path d="M14 11v6" /><path d="M8 7l1-3h6l1 3" /><path d="M7 7l1 13h8l1-13" /></svg>
    case 'undo':
      return <svg {...common}>{titleNode}<path d="M9 7H4v5" /><path d="M4 12a7 7 0 0 1 12-5l3 3" /></svg>
    case 'redo':
      return <svg {...common}>{titleNode}<path d="M15 7h5v5" /><path d="M20 12a7 7 0 0 0-12-5l-3 3" /></svg>
    case 'x':
      return <svg {...common}>{titleNode}<path d="m6 6 12 12" /><path d="M18 6 6 18" /></svg>
    default:
      return null
  }
}

function newId(prefix: string) {
  return `${prefix}${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`
}

function logDriveSyncDebug(event: string, details?: unknown) {
  if (typeof window === 'undefined') return
  if (window.localStorage.getItem('labnote.debugSync') !== '1') return
  console.info('[LabNote Drive Sync]', event, details ?? '')
}

const SEED_VERSION_KEY = 'labnote.seedVersion'
const ACCOUNT_STORAGE_PREFIX = 'labnote.account'
const LEGACY_STORAGE_OWNER_KEY = 'labnote.legacyCacheOwner'

function googleAccountStorageId(account?: GoogleAccountProfile) {
  return resolveGoogleAccountStorageScope(account)
}

function accountScopedStorageKey(baseKey: string, account?: GoogleAccountProfile) {
  const scope = googleAccountStorageId(account) || LOCAL_WORKSPACE_SCOPE
  return `${ACCOUNT_STORAGE_PREFIX}.${scope}.${baseKey}`
}

function readAccountScopedJson<T>(baseKey: string, fallback: T, account?: GoogleAccountProfile): T {
  if (typeof window === 'undefined') return fallback
  const accountId = googleAccountStorageId(account)
  let allowLegacyFallback = !accountId
  if (accountId) {
    try {
      const legacyOwner = window.localStorage.getItem(LEGACY_STORAGE_OWNER_KEY)
      if (legacyOwner) {
        allowLegacyFallback = legacyOwner === accountId
      } else if (hasLegacyNotebookCache()) {
        window.localStorage.setItem(LEGACY_STORAGE_OWNER_KEY, accountId)
        allowLegacyFallback = true
      }
    } catch (err) {
      console.warn('Unable to verify legacy cache ownership', err)
    }
  }
  const keys = accountId
    ? [accountScopedStorageKey(baseKey, account), ...(allowLegacyFallback ? [baseKey] : [])]
    : [accountScopedStorageKey(baseKey)]
  for (const key of keys) {
    try {
      const raw = window.localStorage.getItem(key)
      if (raw) return JSON.parse(raw) as T
    } catch (err) {
      console.warn(`Unable to read cached ${baseKey}`, err)
    }
  }
  return fallback
}

function writeAccountScopedJson<T>(baseKey: string, value: T, account?: GoogleAccountProfile) {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(accountScopedStorageKey(baseKey, account), JSON.stringify(value))
}

function accountMigrationStorageKey(account?: GoogleAccountProfile) {
  const accountId = googleAccountStorageId(account)
  return accountId ? `${ACCOUNT_STORAGE_PREFIX}.${accountId}.migration.localNotebookUploaded` : ''
}

function hasLegacyNotebookCache() {
  if (typeof window === 'undefined') return false
  return ['labnote.entries', 'labnote.attachments', 'labnote.projects', 'labnote.experiments', 'labnote.protocols']
    .some((key) => Boolean(window.localStorage.getItem(key)))
}

function isDriveWorkspaceReady(connection: DriveConnectionState) {
  const hasAccount = Boolean(connection.connectedAccount?.email || connection.connectedAccount?.subject)
  const hasSignedInCache = Boolean(hasAccount && (connection.connectedAt || connection.lastSyncAt))
  return connection.storageMode === 'google-drive' &&
    Boolean(connection.folderId) &&
    hasAccount &&
    connection.status !== 'needs-auth' &&
    connection.status !== 'disconnected' &&
    (connection.status !== 'error' || hasSignedInCache)
}

function isLocalDevBuild() {
  return Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV)
}

function isDevDrivePreviewMode() {
  if (typeof window === 'undefined' || !isLocalDevBuild()) return false
  return new URLSearchParams(window.location.search).has('devDrivePreview')
}

function createDevDrivePreviewConnection(existing: DriveConnectionState): DriveConnectionState {
  return {
    ...existing,
    storageMode: 'google-drive',
    folderId: existing.folderId || 'local-drive-workspace',
    connectedAccount: existing.connectedAccount ?? {
      provider: 'google',
      email: '',
      name: 'Google Drive',
      subject: 'local-workspace',
    },
    connectedAt: existing.connectedAt ?? new Date().toISOString(),
    status: 'ready',
    lastError: undefined,
  }
}

function authGateErrorMessage(error?: string) {
  if (!error) return ''
  if (/popup window closed/i.test(error)) {
    return 'Sign-in was closed before it finished. Try again when you are ready.'
  }
  if (/embedded browser|brave|chrome|codex/i.test(error)) {
    return 'Google sign-in cannot finish inside this embedded browser. Open the app in Brave or Chrome for this local build.'
  }
  if (/oauth|client id|not configured/i.test(error)) {
    return 'Google sign-in is not configured for this build yet.'
  }
  if (/timed out|finish loading/i.test(error)) {
    return 'Google sign-in took too long. Check the browser popup, then try again.'
  }
  if (/authorization was cancelled|unregistered_on_api_console|not registered/i.test(error)) {
    return 'Google Drive could not connect. For Android builds, check that the app package and SHA-1 fingerprint are registered in Google Cloud.'
  }
  return 'Google Drive could not connect. Please try again.'
}

const joinSuggestedPath = (root: string, leaf: string) => {
  const separator = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${separator}${leaf}`
}

const getSuggestedPaths = (): AppPaths => {
  if (typeof window === 'undefined') {
    const root = 'Easylab Lab Notebook'
    return {
      dataRoot: joinSuggestedPath(root, 'data'),
      attachmentsRoot: joinSuggestedPath(root, 'attachments'),
      exportRoot: joinSuggestedPath(root, 'exports'),
      syncRoot: joinSuggestedPath(root, 'sync'),
    }
  }

  const platform = window.navigator.platform || ''
  const userAgent = window.navigator.userAgent || ''
  const isWindows = /Win/i.test(platform)
  const isMobileBrowser = !window.electronAPI?.selectDirectory && /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)

  if (isWindows) {
    const root = '%USERPROFILE%\\Documents\\Coding Projects\\Easylab Lab Notebook'
    return {
      dataRoot: joinSuggestedPath(root, 'data'),
      attachmentsRoot: joinSuggestedPath(root, 'attachments'),
      exportRoot: joinSuggestedPath(root, 'exports'),
      syncRoot: joinSuggestedPath(root, 'sync'),
    }
  }

  if (isMobileBrowser) {
    return {
      dataRoot: 'Browser local storage/data',
      attachmentsRoot: 'Browser local storage/attachments',
      exportRoot: 'Browser downloads/exports',
      syncRoot: 'Browser local storage/sync',
    }
  }

  const root = /Mac/i.test(platform)
    ? '~/Documents/Coding Projects/Easylab Lab Notebook'
    : '~/Documents/Coding Projects/Easylab Lab Notebook'
  return {
    dataRoot: joinSuggestedPath(root, 'data'),
    attachmentsRoot: joinSuggestedPath(root, 'attachments'),
    exportRoot: joinSuggestedPath(root, 'exports'),
    syncRoot: joinSuggestedPath(root, 'sync'),
  }
}

const suggestedPaths: AppPaths = getSuggestedPaths()

const readStoredPaths = (localWorkspace = false): AppPaths | null => {
  if (typeof window === 'undefined') return null
  try {
    const saved = window.localStorage.getItem(localWorkspace ? accountScopedStorageKey(APP_PATHS_KEY) : APP_PATHS_KEY)
    if (!saved) return null
    const parsed = JSON.parse(saved) as Partial<AppPaths>
    if (!parsed || typeof parsed !== 'object') return null
    return {
      dataRoot: String(parsed.dataRoot ?? ''),
      attachmentsRoot: String(parsed.attachmentsRoot ?? ''),
      exportRoot: String(parsed.exportRoot ?? ''),
      syncRoot: String(parsed.syncRoot ?? ''),
    }
  } catch (err) {
    console.warn('Unable to read stored paths', err)
    return null
  }
}

const formatDisplayPath = (value?: string | null) => {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw

  const isUnc = raw.startsWith('\\\\') || raw.startsWith('//')
  const isWindowsPath = isUnc || /^[a-zA-Z]:[\\/]/.test(raw) || raw.includes('\\')
  if (isWindowsPath) {
    const normalized = raw.replace(/[\\/]+/g, '\\')
    return isUnc ? `\\\\${normalized.replace(/^\\+/, '')}` : normalized
  }

  return raw.replace(/\/+/g, '/')
}

const writeStoredPaths = (paths: AppPaths, localWorkspace = false) => {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(localWorkspace ? accountScopedStorageKey(APP_PATHS_KEY) : APP_PATHS_KEY, JSON.stringify(paths))
    window.localStorage.setItem(localWorkspace ? accountScopedStorageKey(APP_SETUP_KEY) : APP_SETUP_KEY, '1')
  } catch (err) {
    console.warn('Unable to persist app paths', err)
  }
}

const isSetupComplete = (localWorkspace = false) => {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(localWorkspace ? accountScopedStorageKey(APP_SETUP_KEY) : APP_SETUP_KEY) === '1'
  } catch {
    return false
  }
}

const shouldAutoBootstrapMobileSetup = () => {
  if (typeof window === 'undefined') return false
  const hasDesktopBridge = !!window.electronAPI?.selectDirectory
  if (hasDesktopBridge) return false
  return window.matchMedia?.('(max-width: 900px)').matches ?? false
}

type EntryTemplateId = 'guided' | 'blank' | 'day'
const ENTRY_TAB_ORDER = ['note', 'files', 'details'] as const
type EntryTabId = 'note' | 'workbook' | 'files' | 'details'
type SyncStatus = 'pending' | 'synced' | 'failed'
type HistoryReactEditor = ReactEditor & HistoryEditor

const monthStartFromIso = (isoDate: string) => {
  const parts = isoDate.split('-')
  const year = Number(parts[0] ?? new Date().getFullYear())
  const month = Number(parts[1] ?? 1) - 1
  return new Date(year, Math.max(0, month), 1)
}

const dateFromBucket = (bucket: string) => {
  const [yearStr, monthStr, dayStr] = bucket.split('-')
  const year = Number(yearStr)
  const month = Number(monthStr)
  const day = Number(dayStr)
  if (!year || !month || !day) return new Date()
  return new Date(year, month - 1, day, 12, 0, 0, 0)
}

const timestampFromDateString = (value: string) => {
  if (!value) return null
  const parsed = Date.parse(`${value}T00:00:00`)
  return Number.isNaN(parsed) ? null : parsed
}

type ParsedMarkdownEntry = {
  entry: Entry
  attachments: Attachment[]
  projectTitle?: string
  experimentTitle?: string
}

const entrySortTimestamp = (entry: Entry) => {
  const candidates = [entry.dateBucket, entry.createdDatetime, entry.lastEditedDatetime]
  for (const value of candidates) {
    if (!value) continue
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  return 0
}

const parseMarkdownLink = (line: string) => {
  const imageMatch = line.match(/^!\[(.*?)\]\((.*?)\)$/)
  if (imageMatch) {
    return { type: 'image' as const, label: imageMatch[1] ?? '', path: imageMatch[2] ?? '' }
  }
  const fileMatch = line.match(/^\[(.*?)\]\((.*?)\)$/)
  if (fileMatch) {
    return { type: 'file' as const, label: fileMatch[1] ?? '', path: fileMatch[2] ?? '' }
  }
  return null
}

const WORKBOOK_MIN_ROWS = 24
const WORKBOOK_MIN_COLS = 8
const WORKBOOK_MAX_ROWS = 80
const WORKBOOK_MAX_COLS = 16
const WORKBOOK_COLUMN_LABELS = Array.from({ length: WORKBOOK_MAX_COLS }, (_, idx) => {
  let label = ''
  let n = idx
  do {
    label = String.fromCharCode(65 + (n % 26)) + label
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return label
})
type WorkbookCellStyles = Record<string, WorkbookCellStyle>
type WorkbookCellPosition = { rowIdx: number; colIdx: number }
type WorkbookCellRange = { start: WorkbookCellPosition; end: WorkbookCellPosition }

const workbookCellKey = (rowIdx: number, colIdx: number) => `${rowIdx}:${colIdx}`

const workbookCellLabel = ({ rowIdx, colIdx }: WorkbookCellPosition) =>
  `${WORKBOOK_COLUMN_LABELS[colIdx]}${rowIdx + 1}`

const workbookStyleHasContent = (style?: WorkbookCellStyle) =>
  Boolean(style?.bold || style?.italic || style?.underline || style?.align)

const makeEmptyWorkbookData = (rows = WORKBOOK_MIN_ROWS, cols = WORKBOOK_MIN_COLS) =>
  Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''))

const workbookHasContent = (data: string[][]) =>
  data.some((row) => row.some((cell) => String(cell ?? '').trim().length > 0))

const normalizeWorkbookData = (data: string[][] = [], minRows = WORKBOOK_MIN_ROWS, minCols = WORKBOOK_MIN_COLS) => {
  const rowCount = Math.min(Math.max(data.length, minRows), WORKBOOK_MAX_ROWS)
  const colCount = Math.min(
    Math.max(data.reduce((max, row) => Math.max(max, row.length), 0), minCols),
    WORKBOOK_MAX_COLS
  )

  return Array.from({ length: rowCount }, (_, rowIdx) =>
    Array.from({ length: colCount }, (_, colIdx) => String(data[rowIdx]?.[colIdx] ?? ''))
  )
}

const compactWorkbookData = (data: string[][]) => {
  let lastRow = -1
  let lastCol = -1
  data.forEach((row, rowIdx) => {
    row.forEach((cell, colIdx) => {
      if (String(cell ?? '').trim()) {
        lastRow = Math.max(lastRow, rowIdx)
        lastCol = Math.max(lastCol, colIdx)
      }
    })
  })
  if (lastRow < 0 || lastCol < 0) return []
  return data.slice(0, lastRow + 1).map((row) =>
    row.slice(0, lastCol + 1).map((cell) => String(cell ?? ''))
  )
}

const normalizeWorkbookStyles = (styles?: WorkbookCellStyles): WorkbookCellStyles => {
  if (!styles) return {}
  return Object.fromEntries(
    Object.entries(styles).filter(([key, style]) => {
      const [row, col] = key.split(':').map(Number)
      return (
        Number.isInteger(row) &&
        Number.isInteger(col) &&
        row >= 0 &&
        col >= 0 &&
        row < WORKBOOK_MAX_ROWS &&
        col < WORKBOOK_MAX_COLS &&
        workbookStyleHasContent(style)
      )
    })
  )
}

const compactWorkbookStyles = (styles: WorkbookCellStyles, compactData: string[][]): WorkbookCellStyles => {
  const rowCount = compactData.length
  const colCount = compactData[0]?.length ?? 0
  if (!rowCount || !colCount) return {}
  return Object.fromEntries(
    Object.entries(normalizeWorkbookStyles(styles)).filter(([key]) => {
      const [row, col] = key.split(':').map(Number)
      return row < rowCount && col < colCount
    })
  )
}

const getWorkbookBlock = (entry?: Entry | null) =>
  entry?.content.find((block): block is Extract<Block, { type: 'workbook' }> => block.type === 'workbook') ?? null

const getWorkbookDataForEntry = (entry?: Entry | null) =>
  normalizeWorkbookData(getWorkbookBlock(entry)?.data ?? [])

const getWorkbookStylesForEntry = (entry?: Entry | null) =>
  normalizeWorkbookStyles(getWorkbookBlock(entry)?.styles)

const getNoteBlocksForEntry = (entry?: Entry | null) =>
  entry?.content.filter((block) => block.type !== 'workbook') ?? [{ id: 'b-empty', type: 'paragraph', text: '' } satisfies Block]

const parseEntryMarkdown = (markdown: string, folderName: string): ParsedMarkdownEntry | null => {
  const lines = markdown.split(/\r?\n/)
  let idx = 0
  let title = ''
  let createdDatetime = ''
  let lastEditedDatetime = ''
  let projectTitle: string | undefined
  let experimentTitle: string | undefined
  let pendingListStyle: ListStyle | undefined

  if (lines[idx]?.startsWith('# ')) {
    title = lines[idx].slice(2).trim()
    idx += 1
  }

  while (idx < lines.length && lines[idx].startsWith('- ')) {
    const meta = lines[idx].slice(2).trim()
    if (meta.startsWith('Project:')) {
      projectTitle = meta.replace('Project:', '').trim()
    } else if (meta.startsWith('Experiment:')) {
      experimentTitle = meta.replace('Experiment:', '').trim()
    } else if (meta.startsWith('Created:')) {
      const parsed = new Date(meta.replace('Created:', '').trim())
      if (!Number.isNaN(parsed.getTime())) createdDatetime = parsed.toISOString()
    } else if (meta.startsWith('Last edited:')) {
      const parsed = new Date(meta.replace('Last edited:', '').trim())
      if (!Number.isNaN(parsed.getTime())) lastEditedDatetime = parsed.toISOString()
    }
    idx += 1
  }

  while (idx < lines.length && lines[idx].trim() === '') idx += 1

  const dateBucket = folderName.slice(0, 10)
  const fallbackDate = dateBucket ? `${dateBucket}T12:00:00.000Z` : new Date().toISOString()
  const created = createdDatetime || fallbackDate
  const edited = lastEditedDatetime || created
  const entryTitle = title || dateOnly.format(new Date(created))
  const entryId = `entry-bundle-${folderName}`

  const blocks: Block[] = []
  const attachments: Attachment[] = []
  let paragraph: string[] = []

  const flushParagraph = () => {
    const text = paragraph.join('\n').trim()
    if (text) {
      blocks.push({ id: newId('b-'), type: 'paragraph', text })
    }
    paragraph = []
  }

  const parseTableRow = (line: string) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim())

  while (idx < lines.length) {
    const line = lines[idx]
    const trimmed = line.trim()

    if (!trimmed) {
      flushParagraph()
      idx += 1
      continue
    }

    const listStyleMatch = trimmed.match(/^<!--\s*list:([a-z-]+)\s*-->$/i)
    if (listStyleMatch) {
      const style = normalizeListStyle(listStyleMatch[1]?.toLowerCase())
      if (style) pendingListStyle = style
      idx += 1
      continue
    }

    if (trimmed === '---') {
      flushParagraph()
      pendingListStyle = undefined
      blocks.push({ id: newId('b-'), type: 'divider' })
      idx += 1
      continue
    }

    if (trimmed.startsWith('## ')) {
      flushParagraph()
      pendingListStyle = undefined
      blocks.push({ id: newId('b-'), type: 'heading', level: 2, text: trimmed.slice(3).trim() })
      idx += 1
      continue
    }

    if (trimmed.startsWith('### ')) {
      flushParagraph()
      pendingListStyle = undefined
      blocks.push({ id: newId('b-'), type: 'heading', level: 3, text: trimmed.slice(4).trim() })
      idx += 1
      continue
    }

    if (trimmed.startsWith('> ')) {
      flushParagraph()
      pendingListStyle = undefined
      const quoteLines: string[] = []
      while (idx < lines.length && lines[idx].trim().startsWith('> ')) {
        quoteLines.push(lines[idx].trim().replace(/^>\s?/, ''))
        idx += 1
      }
      blocks.push({ id: newId('b-'), type: 'quote', text: quoteLines.join('\n') })
      continue
    }

    if (trimmed.startsWith('- [')) {
      flushParagraph()
      pendingListStyle = undefined
      const items: ChecklistItem[] = []
      while (idx < lines.length && lines[idx].trim().startsWith('- [')) {
        const itemLine = lines[idx].trim()
        const done = itemLine.startsWith('- [x]')
        const text = itemLine.replace(/^- \[[ x]\]\s?/, '').trim()
        items.push({ id: newId('ci-'), text, done })
        idx += 1
      }
      blocks.push({ id: newId('b-'), type: 'checklist', items })
      continue
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      flushParagraph()
      const items: ListItem[] = []
      while (idx < lines.length && /^[-*+]\s+/.test(lines[idx].trim()) && !lines[idx].trim().startsWith('- [')) {
        const itemLine = lines[idx].trim().replace(/^[-*+]\s+/, '').trim()
        items.push({ id: newId('li-'), text: itemLine })
        idx += 1
      }
      blocks.push({
        id: newId('b-'),
        type: 'list',
        style: pendingListStyle ?? 'dot',
        items,
      })
      pendingListStyle = undefined
      continue
    }

    if (trimmed.startsWith('|')) {
      flushParagraph()
      pendingListStyle = undefined
      const tableLines: string[] = []
      while (idx < lines.length && lines[idx].trim().startsWith('|')) {
        tableLines.push(lines[idx])
        idx += 1
      }
      let headerRow = false
      let data: string[][] = []
      if (tableLines.length >= 2 && tableLines[1].replace(/\s|\|/g, '').includes('---')) {
        headerRow = true
        const header = parseTableRow(tableLines[0])
        const body = tableLines.slice(2).map(parseTableRow)
        data = [header, ...body]
      } else {
        data = tableLines.map(parseTableRow)
      }
      const tableBlock: Block = { id: newId('b-'), type: 'table', data, headerRow }
      blocks.push(tableBlock)
      if (idx < lines.length && lines[idx].trim().match(/^\*.+\*$/)) {
        const caption = lines[idx].trim().replace(/^\*/, '').replace(/\*$/, '')
        if (caption) {
          tableBlock.caption = caption
        }
        idx += 1
      }
      continue
    }

    const link = parseMarkdownLink(trimmed)
    if (link) {
      flushParagraph()
      pendingListStyle = undefined
      const path = link.path
      const filename = path.split('/').filter(Boolean).pop() ?? (link.label || 'file')
      const attId = `att-import-${folderName}-${attachments.length + 1}`
      attachments.push({
        id: attId,
        entryId,
        type: link.type,
        filename: filename,
        filesize: '-',
        storagePath: path || filename,
      })
      if (link.type === 'image') {
        blocks.push({ id: newId('b-'), type: 'image', attachmentId: attId, caption: link.label || filename })
      } else {
        blocks.push({ id: newId('b-'), type: 'file', attachmentId: attId, label: link.label || filename })
      }
      idx += 1
      continue
    }

    paragraph.push(line)
    idx += 1
  }

  flushParagraph()

  const entry: Entry = {
    id: entryId,
    createdDatetime: created,
    lastEditedDatetime: edited,
    authorId: sampleData.users[1]?.id ?? sampleData.users[0]?.id ?? 'me',
    title: entryTitle,
    dateBucket: dateBucket || created.slice(0, 10),
    content: blocks.length ? blocks : [{ id: newId('b-'), type: 'paragraph', text: '' }],
    tags: [],
    projectTags: [],
    experimentTags: [],
    searchTerms: [],
    linkedFiles: [],
    pinnedRegions: [],
  }

  return { entry, attachments, projectTitle, experimentTitle }
}

type ChangeQueueItem = {
  id: string
  entryId: string
  blocks: string[]
  status: SyncStatus
  updatedAt: string
  attempts: number
  lastTriedAt?: string
  lastError?: string
}

const LOCKED_TEMPLATE_SECTION_LABELS = new Set([
  'Context',
  'Setup',
  'Procedure',
  'Observations',
  'Next steps',
  'Samples',
  'Protocol run',
  'Deviations',
  'Raw data',
  'Summary',
  'Protocol',
  'Objective',
  'Aim',
  'Experiment',
  'Results',
])
const LEGACY_DAILY_SECTION_LABELS = new Set(['Setup', 'Procedure', 'Observations', 'Next steps'])
const LEGACY_DAILY_GUIDE_TEXTS = new Set([
  [
    '• Microglia activation measured by CD68 and Iba1.',
    '• Comparing IL-17 WT vs KO mice at 12 months.',
    '• Evaluating response to TNF stimulation at 10 ng/mL.',
  ].join('\n'),
  'What are you testing today? Include the biological question, model, condition, and expected readout.',
])

const DEFAULT_PROJECT_TAGS = [
  'IL-17 WT KO aging project',
  'TNF dose + microglia activation',
  'Neuroimmune baseline',
]

const DEFAULT_EXPERIMENT_TAGS = [
  'FACS',
  'Immunofluorescence',
  'Genotyping',
  'Behaviour',
  'qPCR',
  'ELISA',
  'Sequencing',
]

const normalizeTag = (value: string) => value.trim().replace(/\s+/g, ' ')

function applyLockedTemplateHeadings(entry: Entry): Entry {
  const lockedIds = new Set<string>()
  for (const region of entry.pinnedRegions ?? []) {
    if (!LOCKED_TEMPLATE_SECTION_LABELS.has(region.label)) continue
    for (const blockId of region.blockIds) lockedIds.add(blockId)
  }

  if (lockedIds.size === 0) return entry

  let changed = false
  const nextContent = entry.content.map((block) => {
    if (block.type !== 'heading') return block
    if (!lockedIds.has(block.id)) return block
    if (block.locked === true) return block
    changed = true
    return { ...block, locked: true }
  })

  return changed ? { ...entry, content: nextContent } : entry
}

function findContextBlocks(entry: Entry): {
  heading: Extract<Block, { type: 'heading' }> | null
  paragraph: Extract<Block, { type: 'paragraph' }> | null
} {
  let contextHeading: Extract<Block, { type: 'heading' }> | null = null
  let contextParagraph: Extract<Block, { type: 'paragraph' }> | null = null

  for (let idx = 0; idx < entry.content.length; idx += 1) {
    const block = entry.content[idx]
    if (block.type !== 'heading') continue
    if (block.text.trim().toLowerCase() !== 'context') continue
    contextHeading = block

    for (let next = idx + 1; next < entry.content.length; next += 1) {
      const candidate = entry.content[next]
      if (candidate.type === 'heading') break
      if (candidate.type === 'paragraph') {
        contextParagraph = candidate
        break
      }
    }
    break
  }

  if (!contextParagraph) {
    const firstParagraph = entry.content.find((block): block is Extract<Block, { type: 'paragraph' }> => block.type === 'paragraph')
    contextParagraph = firstParagraph ?? null
  }

  return { heading: contextHeading, paragraph: contextParagraph }
}

function blockHasMeaningfulContent(block: Block): boolean {
  switch (block.type) {
    case 'paragraph':
    case 'quote':
      return block.text.trim().length > 0
    case 'checklist':
      return block.items.some((item) => item.done || item.text.trim().length > 0)
    case 'list':
      return block.items.some((item) => item.text.trim().length > 0)
    case 'table':
    case 'workbook':
      return block.data.some((row) => row.some((cell) => cell.trim().length > 0))
    case 'image':
    case 'file':
      return true
    case 'heading': {
      const label = block.text.trim()
      if (!label) return false
      return !LOCKED_TEMPLATE_SECTION_LABELS.has(label)
    }
    case 'divider':
      return false
    default:
      return false
  }
}

function shouldCondenseLegacyDailyEntry(entry: Entry): boolean {
  if (!entry.isDaily) return false
  const { heading: contextHeading, paragraph: contextParagraph } = findContextBlocks(entry)
  const contextText = contextParagraph?.text.trim() ?? ''
  const contextGuide = contextParagraph?.guide?.trim() ?? ''
  const contextTextIsGuide = Boolean(
    contextParagraph &&
      (LEGACY_DAILY_GUIDE_TEXTS.has(contextText) || LEGACY_DAILY_GUIDE_TEXTS.has(contextGuide))
  )
  const contextIds = new Set<string>()
  if (contextHeading) contextIds.add(contextHeading.id)
  if (contextParagraph) contextIds.add(contextParagraph.id)

  const hasLegacySections =
    entry.content.some(
      (block) => block.type === 'heading' && LEGACY_DAILY_SECTION_LABELS.has(block.text.trim())
    ) ||
    (entry.pinnedRegions ?? []).some((region) => LEGACY_DAILY_SECTION_LABELS.has(region.label))
  if (!hasLegacySections) {
    if (!contextTextIsGuide && !contextHeading) return false
    return !entry.content.some((block) => {
      if (contextIds.has(block.id)) return false
      if (block.type === 'heading' && block.text.trim().toLowerCase() === 'context') return false
      return blockHasMeaningfulContent(block)
    })
  }

  const hasLinkedLegacyRegionAttachments = (entry.pinnedRegions ?? []).some(
    (region) =>
      LEGACY_DAILY_SECTION_LABELS.has(region.label) &&
      Array.isArray(region.linkedAttachments) &&
      region.linkedAttachments.length > 0
  )
  if (hasLinkedLegacyRegionAttachments) return false

  for (const block of entry.content) {
    if (contextIds.has(block.id)) continue
    if (block.type === 'heading' && LEGACY_DAILY_SECTION_LABELS.has(block.text.trim())) continue
    if (blockHasMeaningfulContent(block)) return false
  }

  return true
}

function condenseLegacyDailyEntry(entry: Entry): Entry {
  if (!shouldCondenseLegacyDailyEntry(entry)) return entry

  const nowIso = new Date().toISOString()
  const { paragraph: contextParagraph } = findContextBlocks(entry)
  const paragraphId = contextParagraph?.id ?? newId('b-')
  const contextText = contextParagraph?.text ?? ''
  const contextGuide = contextParagraph?.guide ?? ''
  const shouldClearGuide =
    LEGACY_DAILY_GUIDE_TEXTS.has(contextText.trim()) || LEGACY_DAILY_GUIDE_TEXTS.has(contextGuide.trim())
  const compactParagraph: Extract<Block, { type: 'paragraph' }> = {
    id: paragraphId,
    type: 'paragraph',
    text: shouldClearGuide ? '' : contextText,
    align: contextParagraph?.align,
    updatedAt: contextParagraph?.updatedAt ?? nowIso,
    updatedBy: contextParagraph?.updatedBy ?? 'me',
  }

  return {
    ...entry,
    projectId: undefined,
    experimentId: undefined,
    content: [compactParagraph],
    tags: [],
    projectTags: [],
    experimentTags: [],
    searchTerms: [],
    pinnedRegions: [],
  }
}

function normalizeEntryForLoad(entry: Entry): Entry {
  return condenseLegacyDailyEntry(ensureEntryDateBucket(applyLockedTemplateHeadings(entry)))
}

function readAccountJournalFallback(account: GoogleAccountProfile, device: DeviceProfile): JournalSnapshot {
  const entries = readAccountScopedJson<Record<string, Entry>>('labnote.entries', {}, account)
  return {
    entries: Object.fromEntries(
      Object.entries(entries).map(([id, entry]) => [id, normalizeEntryForLoad(entry)])
    ),
    attachments: readAccountScopedJson<Attachment[]>('labnote.attachments', [], account),
    fileBoxItems: readAccountScopedJson<FileBoxItem[]>(CONNECTED_STORAGE_KEYS.fileBox, [], account),
    transfers: readAccountScopedJson<TransferRecord[]>(CONNECTED_STORAGE_KEYS.transfers, [], account),
    conflicts: readAccountScopedJson<SyncConflict[]>(CONNECTED_STORAGE_KEYS.conflicts, [], account),
    tombstones: readAccountScopedJson<TombstoneRecord[]>('labnote.tombstones', [], account),
    device: createDeviceProfile(
      readAccountScopedJson<Partial<DeviceProfile> | null>(CONNECTED_STORAGE_KEYS.device, device, account) ?? device
    ),
  }
}

function buildTemplate(templateId: EntryTemplateId, entryId: string, nowIso: string): { content: Block[]; pinnedRegions: PinnedRegion[] } {
  if (templateId === 'blank') {
    return {
      content: [{ id: newId('b-'), type: 'paragraph', text: '' }],
      pinnedRegions: [],
    }
  }

  if (templateId === 'day') {
    const aimHeadingId = newId('b-')
    const aimBodyId = newId('b-')
    const samplesHeadingId = newId('b-')
    const samplesBodyId = newId('b-')
    const protocolHeadingId = newId('b-')
    const protocolChecklistId = newId('b-')
    const deviationsHeadingId = newId('b-')
    const deviationsBodyId = newId('b-')
    const observationsHeadingId = newId('b-')
    const observationsBodyId = newId('b-')
    const rawDataHeadingId = newId('b-')
    const rawDataBodyId = newId('b-')
    const nextStepsHeadingId = newId('b-')
    const nextStepsBodyId = newId('b-')
    return {
      content: [
        { id: aimHeadingId, type: 'heading', level: 2, text: 'Aim', locked: true, updatedAt: nowIso, updatedBy: 'me' },
        {
          id: aimBodyId,
          type: 'paragraph',
          text: '',
          guide: 'What are you testing today? Include the biological question, model, condition, and expected readout.',
          updatedAt: nowIso,
          updatedBy: 'me',
        },
        { id: samplesHeadingId, type: 'heading', level: 2, text: 'Samples', locked: true, updatedAt: nowIso, updatedBy: 'me' },
        {
          id: samplesBodyId,
          type: 'table',
          data: [
            ['Sample / animal / culture', 'Group', 'Treatment', 'Notes'],
            ['', '', '', ''],
          ],
          caption: 'Samples and experimental groups',
          updatedAt: nowIso,
          updatedBy: 'me',
        },
        { id: protocolHeadingId, type: 'heading', level: 2, text: 'Protocol run', locked: true, updatedAt: nowIso, updatedBy: 'me' },
        {
          id: protocolChecklistId,
          type: 'checklist',
          items: [
            { id: newId('ci-'), text: '', guide: 'Protocol version / SOP recorded', done: false },
            { id: newId('ci-'), text: '', guide: 'Critical timing windows noted', done: false },
            { id: newId('ci-'), text: '', guide: 'Raw data destination confirmed', done: false },
          ],
          updatedAt: nowIso,
          updatedBy: 'me',
        },
        { id: deviationsHeadingId, type: 'heading', level: 2, text: 'Deviations', locked: true, updatedAt: nowIso, updatedBy: 'me' },
        {
          id: deviationsBodyId,
          type: 'paragraph',
          text: '',
          guide: 'Record anything that differed from the protocol, including timing, reagent lots, instrument settings, or sample exclusions.',
          updatedAt: nowIso,
          updatedBy: 'me',
        },
        { id: observationsHeadingId, type: 'heading', level: 2, text: 'Observations', locked: true, updatedAt: nowIso, updatedBy: 'me' },
        {
          id: observationsBodyId,
          type: 'paragraph',
          text: '',
          guide: 'Add timestamped observations, images, instrument readouts, and phone captures as they happen.',
          updatedAt: nowIso,
          updatedBy: 'me',
        },
        { id: rawDataHeadingId, type: 'heading', level: 2, text: 'Raw data', locked: true, updatedAt: nowIso, updatedBy: 'me' },
        {
          id: rawDataBodyId,
          type: 'paragraph',
          text: '',
          guide: 'Drag raw files/images here or link the folder. Note where the original data lives.',
          updatedAt: nowIso,
          updatedBy: 'me',
        },
        { id: nextStepsHeadingId, type: 'heading', level: 2, text: 'Next steps', locked: true, updatedAt: nowIso, updatedBy: 'me' },
        {
          id: nextStepsBodyId,
          type: 'paragraph',
          text: '',
          guide: 'What needs to be analyzed, repeated, exported, or handed off next?',
          updatedAt: nowIso,
          updatedBy: 'me',
        },
      ],
      pinnedRegions: [
        {
          id: newId('region-'),
          entryId,
          label: 'Aim',
          blockIds: [aimHeadingId, aimBodyId],
          linkedAttachments: [],
        },
        {
          id: newId('region-'),
          entryId,
          label: 'Samples',
          blockIds: [samplesHeadingId, samplesBodyId],
          linkedAttachments: [],
        },
        {
          id: newId('region-'),
          entryId,
          label: 'Protocol run',
          blockIds: [protocolHeadingId, protocolChecklistId],
          linkedAttachments: [],
        },
        {
          id: newId('region-'),
          entryId,
          label: 'Deviations',
          blockIds: [deviationsHeadingId, deviationsBodyId],
          linkedAttachments: [],
        },
        {
          id: newId('region-'),
          entryId,
          label: 'Observations',
          blockIds: [observationsHeadingId, observationsBodyId],
          linkedAttachments: [],
        },
        {
          id: newId('region-'),
          entryId,
          label: 'Raw data',
          blockIds: [rawDataHeadingId, rawDataBodyId],
          linkedAttachments: [],
        },
        {
          id: newId('region-'),
          entryId,
          label: 'Next steps',
          blockIds: [nextStepsHeadingId, nextStepsBodyId],
          linkedAttachments: [],
        },
      ],
    }
  }

  const contextHeadingId = newId('b-')
  const contextBodyId = newId('b-')
  const setupHeadingId = newId('b-')
  const setupChecklistId = newId('b-')
  const procedureHeadingId = newId('b-')
  const procedureBodyId = newId('b-')
  const observationsHeadingId = newId('b-')
  const observationsBodyId = newId('b-')
  const nextStepsHeadingId = newId('b-')
  const nextStepsBodyId = newId('b-')

  const content: Block[] = [
    { id: contextHeadingId, type: 'heading', level: 2, text: 'Context', locked: true, updatedAt: nowIso, updatedBy: 'me' },
    {
      id: contextBodyId,
      type: 'paragraph',
      text: '',
      guide: 'What question are you answering today? Include model, conditions, and expected outcome.',
      updatedAt: nowIso,
      updatedBy: 'me',
    },
    { id: setupHeadingId, type: 'heading', level: 2, text: 'Setup', locked: true, updatedAt: nowIso, updatedBy: 'me' },
    {
      id: setupChecklistId,
      type: 'checklist',
      items: [
        { id: newId('ci-'), text: '', guide: 'Sample IDs and groups confirmed', done: false },
        { id: newId('ci-'), text: '', guide: 'Controls + blanks prepared', done: false },
        { id: newId('ci-'), text: '', guide: 'Reagents + lot IDs logged', done: false },
      ],
      updatedAt: nowIso,
      updatedBy: 'me',
    },
    { id: procedureHeadingId, type: 'heading', level: 2, text: 'Procedure', locked: true, updatedAt: nowIso, updatedBy: 'me' },
    {
      id: procedureBodyId,
      type: 'paragraph',
      text: '',
      guide: 'Step-by-step protocol. Note timing windows and any deviations from SOP.',
      updatedAt: nowIso,
      updatedBy: 'me',
    },
    { id: observationsHeadingId, type: 'heading', level: 2, text: 'Observations', locked: true, updatedAt: nowIso, updatedBy: 'me' },
    {
      id: observationsBodyId,
      type: 'paragraph',
      text: '',
      guide: 'Record time-stamped observations, anomalies, and instrument readouts.',
      updatedAt: nowIso,
      updatedBy: 'me',
    },
    { id: nextStepsHeadingId, type: 'heading', level: 2, text: 'Next steps', locked: true, updatedAt: nowIso, updatedBy: 'me' },
    {
      id: nextStepsBodyId,
      type: 'paragraph',
      text: '',
      guide: 'What happens next? Add follow-ups, analysis tasks, or handoff notes.',
      updatedAt: nowIso,
      updatedBy: 'me',
    },
  ]

  const pinnedRegions: PinnedRegion[] = [
    {
      id: newId('region-'),
      entryId,
      label: 'Context',
      blockIds: [contextHeadingId, contextBodyId],
      linkedAttachments: [],
    },
    {
      id: newId('region-'),
      entryId,
      label: 'Setup',
      blockIds: [setupHeadingId, setupChecklistId],
      linkedAttachments: [],
    },
    {
      id: newId('region-'),
      entryId,
      label: 'Procedure',
      blockIds: [procedureHeadingId, procedureBodyId],
      linkedAttachments: [],
    },
    {
      id: newId('region-'),
      entryId,
      label: 'Observations',
      blockIds: [observationsHeadingId, observationsBodyId],
      linkedAttachments: [],
    },
    {
      id: newId('region-'),
      entryId,
      label: 'Next steps',
      blockIds: [nextStepsHeadingId, nextStepsBodyId],
      linkedAttachments: [],
    },
  ]

  return { content, pinnedRegions }
}

function safeFileName(name: string): string {
  const trimmed = name.trim()
  const cleaned = trimmed.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim()
  const normalized = cleaned.replace(/[^a-zA-Z0-9 ._()-]+/g, '_').replace(/[ ]+/g, '_')
  return normalized.replace(/^_+|_+$/g, '') || 'export'
}

const isLikelyUrl = (value: string) => /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)
const isWindowsDriveRoot = (value: string) => /^[a-zA-Z]:[\\/]*$/.test(value)
const shortEntryId = (entryId: string) => entryId.replace(/^entry-/, '').slice(0, 8) || entryId
const entryBundleFolderName = (entry: Entry) => safeFileName(`${entry.dateBucket}-${shortEntryId(entry.id)}`)
const entryBundleFileBase = (entry: Entry) => safeFileName(`${entry.dateBucket}-${entry.title}`) || 'entry'
const attachmentExportName = (attachment: Attachment) => `${attachment.id}-${safeFileName(attachment.filename)}`
const LIST_STYLE_SYMBOLS: Record<ListStyle, string> = {
  dot: '•',
  circle: 'o',
  square: '-',
  dash: '-',
  arrow: '->',
}
const LIST_STYLE_OPTIONS: Array<{ id: ListStyle; label: string; symbol: string }> = [
  { id: 'dot', label: 'Dot list', symbol: LIST_STYLE_SYMBOLS.dot },
  { id: 'circle', label: 'Circle list', symbol: LIST_STYLE_SYMBOLS.circle },
  { id: 'square', label: 'Square list', symbol: LIST_STYLE_SYMBOLS.square },
  { id: 'dash', label: 'Dash list', symbol: LIST_STYLE_SYMBOLS.dash },
  { id: 'arrow', label: 'Arrow list', symbol: LIST_STYLE_SYMBOLS.arrow },
]
const normalizeListStyle = (value: unknown): ListStyle | undefined => {
  if (value === 'dot' || value === 'circle' || value === 'square' || value === 'dash' || value === 'arrow') return value
  return undefined
}
const getListSymbol = (style?: ListStyle) => LIST_STYLE_SYMBOLS[style ?? 'dot'] ?? '•'
const DATE_BUCKET_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const toLocalDateBucket = (value: string) => {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`
}

const ensureEntryDateBucket = (entry: Entry) => {
  const createdBucket = toLocalDateBucket(entry.createdDatetime)
  if (!createdBucket) return entry
  if (entry.dateBucket === createdBucket) return entry
  if (!entry.dateBucket || !DATE_BUCKET_PATTERN.test(entry.dateBucket) || entry.dateBucket !== createdBucket) {
    return { ...entry, dateBucket: createdBucket }
  }
  return entry
}

const normalizeSyncRoot = (value: string) => {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (isWindowsDriveRoot(trimmed)) {
    return `${trimmed[0]}:\\`
  }
  return trimmed.replace(/[\\/]+$/, '')
}

const isAbsolutePath = (value: string) =>
  isLikelyUrl(value) ||
  /^[a-zA-Z]:[\\/]/.test(value) ||
  value.startsWith('\\\\') ||
  value.startsWith('/') ||
  value.startsWith('~/')

const resolveRelativePath = (root: string, value: string) => {
  const cleaned = value.trim()
  if (!cleaned) return cleaned
  if (!root) return cleaned
  if (isAbsolutePath(cleaned)) return cleaned

  const separator = isLikelyUrl(root) ? '/' : root.startsWith('\\\\') || root.includes('\\') || /^[a-zA-Z]:/.test(root) ? '\\' : '/'
  const rootBase = isWindowsDriveRoot(root) ? root.replace(/[\\/]*$/, '') : root.replace(/[\\/]+$/, '')
  const leaf = cleaned.replace(/^[\\/]+/, '')
  return `${rootBase}${separator}${leaf}`
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 500)
}

function attachmentIsRemoteAvailable(attachment: Attachment, localUrl?: string) {
  return (
    attachment.syncStatus === 'remote-available' ||
    (Boolean(attachment.driveFileId) && !attachment.cacheKey && !attachment.cachedPath && !localUrl)
  )
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
        return
      }
      reject(new Error('Unable to read file as data URL'))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read file'))
    reader.readAsDataURL(file)
  })
}

function escapeMd(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\*/g, '\\*').replace(/_/g, '\\_')
}

type FsPermissionMode = 'read' | 'readwrite'
type DirectoryPickerOptions = { mode: FsPermissionMode; id?: string }
type DirectoryPicker = (options: DirectoryPickerOptions) => Promise<FileSystemDirectoryHandle>
type DirectoryPickerWindow = Window & { showDirectoryPicker?: DirectoryPicker }
type FsDirectoryWithPerm = FileSystemDirectoryHandle & {
  queryPermission?: (descriptor: { mode: FsPermissionMode }) => Promise<PermissionState>
  requestPermission?: (descriptor: { mode: FsPermissionMode }) => Promise<PermissionState>
}
type MockSyncOverrides = { noFail?: boolean; failNext?: boolean }
type MockSyncWindow = Window & { __labnoteMockSync?: MockSyncOverrides }
type ConflictResolutionAction = 'local-won' | 'remote-won' | 'kept-copy'

function blockToSearchText(block: Block): string {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
    case 'quote':
      return block.text
    case 'table':
    case 'workbook':
      return block.data.flat().join(' ')
    case 'checklist':
      return block.items.map((i) => i.text).join(' ')
    case 'list':
      return block.items.map((i) => i.text).join(' ')
    case 'image':
      return block.caption ?? ''
    case 'file':
      return block.label ?? ''
    case 'divider':
      return ''
    default:
      return ''
  }
}

const entryPreviewLines = (entry: Entry, maxLines = 3) => {
  const lines: string[] = []
  for (const block of entry.content) {
    const text = blockToSearchText(block).replace(/\s+/g, ' ').trim()
    if (!text) continue
    const clipped = text.length > 90 ? `${text.slice(0, 90)}...` : text
    lines.push(clipped)
    if (lines.length >= maxLines) break
  }
  if (lines.length === 0) lines.push('No notes yet.')
  return lines
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  return 'name' in err && (err as { name?: unknown }).name === 'AbortError'
}

function isInteractiveGoogleAuthError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return /\b(interaction_required|login_required|consent_required|popup|access_denied)\b/i.test(message)
}

function isUnsupportedEmbeddedGoogleOAuthHost(): boolean {
  if (typeof window === 'undefined') return false
  if (window.electronAPI?.requestGoogleDriveAccessToken) return false
  const params = new URLSearchParams(window.location.search)
  if (params.has('allowEmbeddedGoogleOAuth')) return false
  if (params.has('embeddedOAuthWarning') || params.has('codexIab')) return true
  const userAgent = window.navigator?.userAgent ?? ''
  const appVersion = window.navigator?.appVersion ?? ''
  return /\b(Codex|Electron)\b/i.test(`${userAgent} ${appVersion}`)
}

function accountDisplayName(account?: GoogleAccountProfile) {
  if (!account) return 'Not connected'
  return account.name || account.email || 'Google account'
}

function accountEmailDisplay(account?: GoogleAccountProfile) {
  return account?.email || 'Google account connected'
}

function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

async function mockSyncApi(change: ChangeQueueItem): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 450))
  if (typeof navigator !== 'undefined' && 'onLine' in navigator && navigator.onLine === false) {
    throw new Error('Offline')
  }

  const overrides = (window as unknown as MockSyncWindow).__labnoteMockSync
  if (overrides?.noFail) return
  if (overrides?.failNext) {
    overrides.failNext = false
    throw new Error('Mock API error (forced)')
  }

  try {
    const noFail = window.localStorage.getItem('labnote.mockSync.noFail') === '1'
    if (noFail) return

    const failNext = window.localStorage.getItem('labnote.mockSync.failNext') === '1'
    if (failNext) {
      window.localStorage.removeItem('labnote.mockSync.failNext')
      throw new Error('Mock API error (forced)')
    }
  } catch {
    // ignore localStorage access errors
  }

  // Deterministic fail-on-first-try so retries demonstrate UX.
  const shouldFail = change.attempts === 0 && hashString(change.id) % 5 === 0
  if (shouldFail) {
    throw new Error('Mock API error (500)')
  }
}

function blocksToMarkdown(blocks: Block[], attachmentsById: Record<string, Attachment>, attachmentExportPathById: Record<string, string>) {
  const parts: string[] = []

  const mdTable = (data: string[][], headerRow = true) => {
    if (!data.length) return ''
    const header = headerRow ? data[0] : data[0].map((_, idx) => `Col ${idx + 1}`)
    const body = headerRow ? data.slice(1) : data
    const headerLine = `| ${header.map((c) => escapeMd(c)).join(' | ')} |`
    const sepLine = `| ${header.map(() => '---').join(' | ')} |`
    const bodyLines = body.map((row) => `| ${row.map((c) => escapeMd(c)).join(' | ')} |`)
    return [headerLine, sepLine, ...bodyLines].join('\n')
  }

  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const level = block.level ?? 2
        const prefix = '#'.repeat(Math.max(1, Math.min(6, level)))
        parts.push(`${prefix} ${escapeMd(block.text)}`)
        break
      }
      case 'paragraph':
        parts.push(block.text)
        break
      case 'quote':
        parts.push(block.text.split('\n').map((l) => `> ${l}`).join('\n'))
        break
      case 'divider':
        parts.push('---')
        break
      case 'checklist':
        parts.push(
          block.items
            .filter((i) => i.text.trim() || !i.guide)
            .map((i) => `- [${i.done ? 'x' : ' '}] ${escapeMd(i.text)}`)
            .join('\n')
        )
        break
      case 'list': {
        const filtered = block.items.filter((i) => i.text.trim() || !i.guide)
        if (block.style && block.style !== 'dot') {
          parts.push(`<!-- list:${block.style} -->`)
        }
        parts.push(filtered.map((i) => `- ${escapeMd(i.text)}`).join('\n'))
        break
      }
      case 'table':
        parts.push(mdTable(block.data, block.headerRow !== false))
        if (block.caption) parts.push(`*${escapeMd(block.caption)}*`)
        break
      case 'workbook':
        parts.push('## Workbook')
        parts.push(mdTable(block.data, true))
        break
      case 'image': {
        const att = attachmentsById[block.attachmentId]
        const label = block.caption ?? att?.filename ?? 'image'
        const path = attachmentExportPathById[block.attachmentId] ?? att?.storagePath
        if (path) {
          parts.push(`![${escapeMd(label)}](${path})`)
        } else {
          parts.push(`![${escapeMd(label)}](missing)`)
        }
        break
      }
      case 'file': {
        const att = attachmentsById[block.attachmentId]
        const label = block.label ?? att?.filename ?? 'file'
        const path = attachmentExportPathById[block.attachmentId] ?? att?.storagePath
        if (path) {
          parts.push(`[${escapeMd(label)}](${path})`)
        } else {
          parts.push(`${escapeMd(label)} (missing)`)
        }
        break
      }
      default:
        break
    }
    parts.push('')
  }

  return parts.join('\n').trim() + '\n'
}

function blocksToHtml(blocks: Block[], attachmentsById: Record<string, Attachment>, attachmentUrls: Record<string, string>) {
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')

  const renderTable = (data: string[][], headerRow = true) => {
    if (!data.length) return ''
    const header = headerRow ? data[0] : []
    const body = headerRow ? data.slice(1) : data
    const headHtml = headerRow
      ? `<thead><tr>${header.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>`
      : ''
    return `
      <table>
        ${headHtml}
        <tbody>
          ${body.map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}
        </tbody>
      </table>
    `
  }

  return blocks
    .map((block) => {
      switch (block.type) {
        case 'heading': {
          const level = block.level ?? 2
          const tag = level <= 1 ? 'h1' : level === 3 ? 'h3' : 'h2'
          return `<${tag}>${esc(block.text)}</${tag}>`
        }
        case 'paragraph':
          return `<p>${esc(block.text)}</p>`
        case 'quote':
          return `<blockquote>${esc(block.text)}</blockquote>`
        case 'divider':
          return `<hr />`
        case 'checklist':
          return `<ul class="checklist">${block.items
            .filter((i) => i.text.trim() || !i.guide)
            .map((i) => `<li><span class="cb">${i.done ? '[x]' : '[ ]'}</span> ${esc(i.text)}</li>`)
            .join('')}</ul>`
        case 'list': {
          const symbol = getListSymbol(block.style)
          return `<ul class="symbol-list">${block.items
            .filter((i) => i.text.trim() || !i.guide)
            .map((i) => `<li><span class="symbol">${esc(symbol)}</span> ${esc(i.text)}</li>`)
            .join('')}</ul>`
        }
        case 'table':
          return `<div class="table-wrap">${renderTable(block.data, block.headerRow !== false)}${block.caption ? `<div class="caption">${esc(block.caption)}</div>` : ''}</div>`
        case 'workbook':
          return `<h2>Workbook</h2><div class="table-wrap workbook-export">${renderTable(block.data, true)}</div>`
        case 'image': {
          const att = attachmentsById[block.attachmentId]
          const src = attachmentUrls[block.attachmentId] ?? att?.thumbnail
          const caption = block.caption ?? att?.filename ?? 'Image'
          return `
            <figure>
              ${src ? `<img src="${esc(src)}" alt="${esc(caption)}" />` : `<div class="placeholder">Image</div>`}
              <figcaption>${esc(caption)}</figcaption>
            </figure>
          `
        }
        case 'file': {
          const att = attachmentsById[block.attachmentId]
          const label = block.label ?? att?.filename ?? 'File'
          const path = att?.storagePath ?? ''
          return `<div class="file"><strong>${esc(label)}</strong>${path ? `<div class="muted">${esc(path)}</div>` : ''}</div>`
        }
        default:
          return ''
      }
    })
    .join('\n')
}

function buildEntryMarkdown(
  entry: Entry,
  project: Project | undefined,
  experiment: Experiment | undefined,
  attachmentsById: Record<string, Attachment>,
  attachmentExportPathById: Record<string, string>
) {
  const header = [
    `# ${entry.title || 'Untitled note'}`,
    '',
    project ? `- Project: ${project.title}` : '',
    experiment ? `- Experiment: ${experiment.title}` : '',
    experiment?.protocolRef ? `- Protocol: ${experiment.protocolRef}` : '',
    `- Created: ${dateOnly.format(new Date(entry.createdDatetime))}`,
    `- Last edited: ${dateOnly.format(new Date(entry.lastEditedDatetime))}`,
    '',
  ]
    .filter(Boolean)
    .join('\n')

  const body = blocksToMarkdown(entry.content, attachmentsById, attachmentExportPathById)
  return `${header}\n${body}`.trim() + '\n'
}

function wrapPdfText(text: string, font: PDFFont, size: number, maxWidth: number) {
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length === 0) return ['']
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    const width = font.widthOfTextAtSize(next, size)
    if (width > maxWidth && line) {
      lines.push(line)
      line = word
    } else {
      line = next
    }
  }
  if (line) lines.push(line)
  return lines
}

async function buildEntryPdf(
  entry: Entry,
  project: Project | undefined,
  experiment: Experiment | undefined,
  attachmentsById: Record<string, Attachment>
) {
  const pdf = await PDFDocument.create()
  const pageSize: [number, number] = [595.28, 841.89]
  let page = pdf.addPage(pageSize)
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const margin = 48
  const maxWidth = page.getWidth() - margin * 2
  let y = page.getHeight() - margin

  const ensureSpace = (size: number) => {
    if (y < margin + size) {
      page = pdf.addPage(pageSize)
      y = page.getHeight() - margin
    }
  }

  const drawLines = (lines: string[], f: PDFFont, size: number, color = rgb(0.1, 0.1, 0.12)) => {
    for (const line of lines) {
      ensureSpace(size)
      page.drawText(line, { x: margin, y, size, font: f, color })
      y -= size + 4
    }
  }

  const addParagraph = (text: string, f: PDFFont, size: number, gap = 8, color?: ReturnType<typeof rgb>) => {
    if (!text.trim()) return
    const lines = wrapPdfText(text, f, size, maxWidth)
    drawLines(lines, f, size, color)
    y -= gap
  }

  addParagraph(entry.title || 'Untitled note', fontBold, 18, 10)
  const metaLine = [
    project ? `Project: ${project.title}` : '',
    experiment ? `Experiment: ${experiment.title}` : '',
    experiment?.protocolRef ? `Protocol: ${experiment.protocolRef}` : '',
    `Created ${dateOnly.format(new Date(entry.createdDatetime))}`,
    `Last edited ${dateOnly.format(new Date(entry.lastEditedDatetime))}`,
  ]
    .filter(Boolean)
    .join(' - ')
  addParagraph(metaLine, font, 10, 12, rgb(0.45, 0.45, 0.5))

  for (const block of entry.content) {
    switch (block.type) {
      case 'heading': {
        const size = block.level === 3 ? 12 : 14
        addParagraph(block.text, fontBold, size, 8)
        break
      }
      case 'paragraph':
        addParagraph(block.text, font, 11)
        break
      case 'quote':
        addParagraph(`"${block.text}"`, font, 11, 10, rgb(0.3, 0.3, 0.35))
        break
      case 'checklist':
        block.items
          .filter((item) => item.text.trim() || !item.guide)
          .forEach((item) => addParagraph(`[${item.done ? 'x' : ' '}] ${item.text}`, font, 11, 4))
        y -= 6
        break
      case 'list': {
        const symbol = getListSymbol(block.style)
        block.items
          .filter((item) => item.text.trim() || !item.guide)
          .forEach((item) => addParagraph(`${symbol} ${item.text}`, font, 11, 4))
        y -= 6
        break
      }
      case 'table':
        block.data.forEach((row) => addParagraph(row.join(' | '), font, 10, 2))
        y -= 6
        break
      case 'workbook':
        addParagraph('Workbook', fontBold, 14, 6)
        block.data.forEach((row) => addParagraph(row.join(' | '), font, 10, 2))
        y -= 6
        break
      case 'image': {
        const attachment = attachmentsById[block.attachmentId]
        addParagraph(`Image: ${block.caption ?? attachment?.filename ?? 'Image'}`, font, 11, 6)
        break
      }
      case 'file': {
        const attachment = attachmentsById[block.attachmentId]
        addParagraph(`File: ${block.label ?? attachment?.filename ?? 'File'}`, font, 11, 6)
        break
      }
      case 'divider':
        y -= 10
        break
      default:
        break
    }
  }

  return await pdf.save()
}

function pdfBytesToBlob(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes)
  return new Blob([copy], { type: 'application/pdf' })
}

async function getWritableCacheDir(): Promise<FileSystemDirectoryHandle | null> {
  const handle = await restoreCacheHandle()
  if (!handle) return null
  const handleWithPerm = handle as FsDirectoryWithPerm
  if (handleWithPerm.queryPermission) {
    const perm = await handleWithPerm.queryPermission({ mode: 'readwrite' })
    if (perm === 'granted') return handle
    if (handleWithPerm.requestPermission) {
      const req = await handleWithPerm.requestPermission({ mode: 'readwrite' })
      if (req === 'granted') return handle
    }
    return null
  }
  return handle
}

async function readAttachmentBlob(
  attachment: Attachment,
  attachmentUrls: Record<string, string>,
  accountScope?: string
): Promise<Blob | null> {
  if (attachment.cachedPath?.startsWith('idb://')) {
    const key = attachment.cachedPath.replace('idb://', '')
    try {
      const cached = accountScope === LOCAL_WORKSPACE_SCOPE
        ? await getCachedFileReadonly(key, accountScope)
        : await getCachedFile(key, accountScope)
      if (cached) return cached
    } catch {
      // Fall through to the journal blob store or thumbnail URL.
    }
  }

  if (attachment.cachedPath?.startsWith('fs://') && accountScope !== LOCAL_WORKSPACE_SCOPE) {
    const name = attachment.cachedPath.replace('fs://', '')
    const dir = await restoreCacheHandle()
    const dirWithPerm = dir ? (dir as FsDirectoryWithPerm) : null
    if (dirWithPerm?.queryPermission) {
      const perm = await dirWithPerm.queryPermission({ mode: 'read' })
      if (perm !== 'granted') {
        // Fall through to the journal blob store or thumbnail URL.
      }
    }
    if (dir) {
      try {
        const handle = await dir.getFileHandle(name)
        return await handle.getFile()
      } catch {
        // Fall through to the journal blob store or thumbnail URL.
      }
    }
  }

  if (attachment.cacheKey) {
    try {
      const repositories = await createJournalRepositories(accountScope ? { accountScope } : undefined)
      const blobStore = new IndexedDbBlobStore(repositories)
      return (await blobStore.get(attachment.cacheKey)) ?? null
    } catch {
      // Older browsers or restricted private contexts can block IndexedDB.
    }
  }

  if (accountScope === LOCAL_WORKSPACE_SCOPE) return null

  const url = attachmentUrls[attachment.id] ?? attachment.thumbnail
  if (url) {
    try {
      const res = await fetch(url)
      return await res.blob()
    } catch {
      return null
    }
  }

  return null
}

async function writeAttachmentBlobToJournalCore(key: string, blob: Blob, accountScope?: string) {
  const repositories = await createJournalRepositories(accountScope ? { accountScope } : undefined)
  const blobStore = new IndexedDbBlobStore(repositories)
  return blobStore.put(key, blob)
}

async function writeBlobToDir(dir: FileSystemDirectoryHandle, filename: string, blob: Blob) {
  const handle = await dir.getFileHandle(filename, { create: true })
  const writable = await handle.createWritable()
  await writable.write(blob)
  await writable.close()
}

function isSameSlatePoint(a: Point, b: Point) {
  return Path.equals(a.path, b.path) && a.offset === b.offset
}

function isFullEditorSelection(editor: ReactEditor, selection: Range) {
  const [start, end] = Range.edges(selection)
  return isSameSlatePoint(start, Editor.start(editor, [])) && isSameSlatePoint(end, Editor.end(editor, []))
}

function replaceEditorWithBlankParagraph(editor: ReactEditor) {
  Editor.withoutNormalizing(editor, () => {
    for (let index = editor.children.length - 1; index >= 0; index -= 1) {
      Transforms.removeNodes(editor, { at: [index] })
    }
    Transforms.insertNodes(
      editor,
      { type: 'paragraph', blockId: newId('b-'), children: [{ text: '' }] },
      { at: [0] }
    )
    Transforms.select(editor, Editor.start(editor, [0]))
  })
  ReactEditor.focus(editor)
}

function clearEmptyGuides(editor: ReactEditor) {
  const guidePaths = Array.from(
    Editor.nodes(editor, {
      at: [],
      match: (n) =>
        SlateElement.isElement(n) &&
        typeof (n as { guide?: unknown }).guide === 'string' &&
        Node.string(n) === '',
    }),
    ([, path]) => path
  )

  for (const path of guidePaths) {
    Transforms.setNodes(editor, { guide: undefined }, { at: path })
  }
}

function handleDestructiveSelectionKey(editor: ReactEditor, selection: Range, event: React.KeyboardEvent) {
  if ((event.key !== 'Backspace' && event.key !== 'Delete') || Range.isCollapsed(selection)) return false

  if (isFullEditorSelection(editor, selection)) {
    event.preventDefault()
    replaceEditorWithBlankParagraph(editor)
    return true
  }

  window.requestAnimationFrame(() => clearEmptyGuides(editor))
  return false
}

function withChecklists(editor: ReactEditor) {
  const { normalizeNode, insertBreak } = editor

  editor.insertBreak = () => {
    const selection = editor.selection
    const guideEntry = selection
      ? Editor.above(editor, {
          match: (n) => SlateElement.isElement(n) && typeof (n as { guide?: unknown }).guide === 'string',
        })
      : null

    insertBreak()

    if (!guideEntry) return
    const nextEntry = Editor.above(editor, {
      match: (n) => SlateElement.isElement(n) && typeof (n as { guide?: unknown }).guide === 'string',
    })
    if (!nextEntry) return
    const [, nextPath] = nextEntry
    Transforms.setNodes(editor, { guide: undefined }, { at: nextPath })
  }

  editor.normalizeNode = (entry) => {
    const [node, path] = entry

    if (SlateElement.isElement(node)) {
      if (node.type === 'check-item') {
        const patch: Record<string, unknown> = {}
        if (typeof node.itemId !== 'string') patch.itemId = newId('ci-')
        if (typeof node.done !== 'boolean') patch.done = false
        if (Object.keys(patch).length) {
          Transforms.setNodes(editor, patch, { at: path })
          return
        }
      }

      if (node.type === 'checklist') {
        if (node.children.length === 0) {
          Transforms.insertNodes(
            editor,
            { type: 'check-item', itemId: newId('ci-'), done: false, children: [{ text: '' }] },
            { at: path.concat(0) }
          )
          return
        }
      }
    }

    normalizeNode(entry)
  }

  return editor
}

type EditorAttachmentContextValue = {
  attachmentsById: Record<string, Attachment>
  attachmentUrls: Record<string, string>
}

const EditorAttachmentContext = createContext<EditorAttachmentContextValue | null>(null)
const TableEditContext = createContext<{ isEditing: boolean } | null>(null)
const ListSymbolContext = createContext<string>('•')

function App() {
  const isSuiteShell = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).has('easylabModule')
    : false
  // The Mac notebook is local-first. The Suite supplies a folder-isolated
  // storage partition, while the standalone build keeps using browser storage.
  const devDrivePreview = isDevDrivePreviewMode() && false
  const driveWorkspaceRequested = false
  const localWorkspaceMode = true
  const bootDriveConnectionRef = useRef<DriveConnectionState | null>(null)
  if (!bootDriveConnectionRef.current) {
    const storedDriveConnection = localWorkspaceMode
      ? normalizeDriveConnection(null)
      : normalizeDriveConnection(loadJson<Partial<DriveConnectionState> | null>(CONNECTED_STORAGE_KEYS.drive, null))
    bootDriveConnectionRef.current = devDrivePreview
      ? createDevDrivePreviewConnection(storedDriveConnection)
      : driveWorkspaceRequested
        ? storedDriveConnection
        : normalizeDriveConnection(null)
  }
  const bootDriveConnection = bootDriveConnectionRef.current
  const bootAccount = bootDriveConnection.connectedAccount
  const resetSeed = devDrivePreview
  const labStoragePath = sampleData.labs[0]?.storageConfig.path ?? ''
  const storedPaths = localWorkspaceMode ? null : readStoredPaths()
  const [appPaths, setAppPaths] = useState<AppPaths>(() => storedPaths ?? suggestedPaths)
  const [setupOpen, setSetupOpen] = useState(() => {
    if (localWorkspaceMode || devDrivePreview) return false
    if (isSetupComplete(localWorkspaceMode) || storedPaths) return false
    return !shouldAutoBootstrapMobileSetup()
  })
  const [appInfo, setAppInfo] = useState<{ name: string; version: string; platform: string } | null>(null)
  const [projects, setProjects] = useState<Project[]>(() => {
    if (typeof window === 'undefined' || resetSeed) return sampleData.projects
    try {
      const parsed = readAccountScopedJson<Project[] | null>('labnote.projects', null, bootAccount)
      if (parsed) {
        if (bootAccount || localWorkspaceMode) return parsed
        const byId = new Map(parsed.map((p) => [p.id, p]))
        for (const seeded of sampleData.projects) {
          if (!byId.has(seeded.id)) byId.set(seeded.id, seeded)
        }
        return Array.from(byId.values())
      }
    } catch (err) {
      console.warn('Unable to read cached projects', err)
    }
    return bootAccount || localWorkspaceMode ? [] : sampleData.projects
  })
  const [experiments, setExperiments] = useState<Experiment[]>(() => {
    if (typeof window === 'undefined' || resetSeed) return sampleData.experiments
    try {
      const parsed = readAccountScopedJson<Experiment[] | null>('labnote.experiments', null, bootAccount)
      if (parsed) {
        if (bootAccount || localWorkspaceMode) return parsed
        const byId = new Map(parsed.map((ex) => [ex.id, ex]))
        for (const seeded of sampleData.experiments) {
          if (!byId.has(seeded.id)) byId.set(seeded.id, seeded)
        }
        return Array.from(byId.values())
      }
    } catch (err) {
      console.warn('Unable to read cached experiments', err)
    }
    return bootAccount || localWorkspaceMode ? [] : sampleData.experiments
  })
  const [entryDrafts, setEntryDrafts] = useState<Record<string, Entry>>(() => {
    if (typeof window === 'undefined' || resetSeed) {
      return Object.fromEntries(sampleData.entries.map((e) => [e.id, normalizeEntryForLoad(e)]))
    }
    try {
      const parsed = readAccountScopedJson<Record<string, Entry> | null>('labnote.entries', null, bootAccount)
      if (parsed) {
        return Object.fromEntries(
          Object.entries(parsed).map(([id, entry]) => [id, normalizeEntryForLoad(entry)])
        )
      }
    } catch (err) {
      console.warn('Unable to read cached entries', err)
    }
    return bootAccount || localWorkspaceMode
      ? {}
      : Object.fromEntries(sampleData.entries.map((e) => [e.id, normalizeEntryForLoad(e)]))
  })
  const [protocols, setProtocols] = useState<Protocol[]>(() => {
    if (typeof window === 'undefined' || resetSeed) return sampleData.protocols
    try {
      const saved = readAccountScopedJson<Protocol[] | null>('labnote.protocols', null, bootAccount)
      if (saved) return saved
    } catch (err) {
      console.warn('Unable to read cached protocols', err)
    }
    return bootAccount || localWorkspaceMode ? [] : sampleData.protocols
  })
  const entryList = useMemo(() => {
    const entries = Object.values(entryDrafts)
    return entries.sort((a, b) => {
      const aTime = entrySortTimestamp(a)
      const bTime = entrySortTimestamp(b)
      if (aTime !== bTime) return bTime - aTime
      const aEdited = Date.parse(a.lastEditedDatetime ?? '') || 0
      const bEdited = Date.parse(b.lastEditedDatetime ?? '') || 0
      if (aEdited !== bEdited) return bEdited - aEdited
      return (a.title ?? '').localeCompare(b.title ?? '')
    })
  }, [entryDrafts])
  const todaySeed = useMemo(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  }, [])
  const initialCalendarSeed = todaySeed
  const [selectedEntryId, setSelectedEntryId] = useState(() => {
    const entries = Object.values(entryDrafts)
    return (
      entries.find((entry) => entry.dateBucket === todaySeed)?.id ??
      entries.sort((a, b) => entrySortTimestamp(b) - entrySortTimestamp(a))[0]?.id ??
      (!bootAccount && !localWorkspaceMode ? sampleData.entries[0]?.id : undefined) ??
      ''
    )
  })
  const [selectedProtocolId, setSelectedProtocolId] = useState(
    protocols[0]?.id ?? ''
  )
  const [activePane, setActivePane] = useState<AppPane>('entries')
  const activePaneRef = useRef(activePane)
  activePaneRef.current = activePane
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfile>(() => {
    const stored = readAccountScopedJson<Partial<DeviceProfile> | null>(CONNECTED_STORAGE_KEYS.device, null, bootAccount)
    return createDeviceProfile(stored ?? undefined)
  })
  const [fileBoxItems, setFileBoxItems] = useState<FileBoxItem[]>(() =>
    readAccountScopedJson<FileBoxItem[]>(CONNECTED_STORAGE_KEYS.fileBox, [], bootAccount)
  )
  const [transferRecords, setTransferRecords] = useState<TransferRecord[]>(() =>
    readAccountScopedJson<TransferRecord[]>(CONNECTED_STORAGE_KEYS.transfers, [], bootAccount)
  )
  const [syncConflicts, setSyncConflicts] = useState<SyncConflict[]>(() =>
    readAccountScopedJson<SyncConflict[]>(CONNECTED_STORAGE_KEYS.conflicts, [], bootAccount)
  )
  const [tombstones, setTombstones] = useState<TombstoneRecord[]>(() =>
    readAccountScopedJson<TombstoneRecord[]>('labnote.tombstones', [], bootAccount)
  )
  const [driveConnection, setDriveConnection] = useState<DriveConnectionState>(() => bootDriveConnection)
  const journalAccountScope = googleAccountStorageId(driveConnection.connectedAccount) || (localWorkspaceMode ? LOCAL_WORKSPACE_SCOPE : '')
  const journalRepositoryOptions = useMemo(
    () => journalAccountScope ? { accountScope: journalAccountScope } : undefined,
    [journalAccountScope]
  )
  const [driveSyncSummary, setDriveSyncSummary] = useState<DriveSyncSummary | null>(null)
  const [attachmentsStore, setAttachmentsStore] = useState<Attachment[]>(() => {
    if (typeof window === 'undefined' || resetSeed) return sampleData.attachments
    try {
      return readAccountScopedJson<Attachment[]>('labnote.attachments', bootAccount || localWorkspaceMode ? [] : sampleData.attachments, bootAccount)
    } catch (err) {
      console.warn('Unable to read cached attachments', err)
    }
    return bootAccount || localWorkspaceMode ? [] : sampleData.attachments
  })
  const [backupStatus, setBackupStatus] = useState<BackupStatus>(null)
  const [migrationNoticeOpen, setMigrationNoticeOpen] = useState(false)
  const [cachedNotebookSources, setCachedNotebookSources] = useState<CachedNotebookSource[]>([])
  const [cachedSourcesLoaded, setCachedSourcesLoaded] = useState(false)
  const [selectedCachedSourceId, setSelectedCachedSourceId] = useState('')
  const [cachedSourceStatus, setCachedSourceStatus] = useState('')
  const [openEntryIds, setOpenEntryIds] = useState<string[]>(() => (selectedEntryId ? [selectedEntryId] : []))
  const dailySeededRef = useRef(false)
  const openEntries = useMemo(
    () => openEntryIds.map((id) => entryDrafts[id]).filter(Boolean) as Entry[],
    [entryDrafts, openEntryIds]
  )
  const [newProtocolOpen, setNewProtocolOpen] = useState(false)
  const [autoEditEntryId, setAutoEditEntryId] = useState<string | null>(null)
  const [selectedProjectTags, setSelectedProjectTags] = useState<string[]>([])
  const [selectedExperimentTags, setSelectedExperimentTags] = useState<string[]>([])
  const [entrySearchQuery, setEntrySearchQuery] = useState('')
  const [selectedProject, setSelectedProject] = useState<string>('all')
  const [selectedExperiment, setSelectedExperiment] = useState<string>('all')
  const [projectTagOptions, setProjectTagOptions] = useState<string[]>(() => {
    if (typeof window === 'undefined' || resetSeed) return DEFAULT_PROJECT_TAGS
    try {
      const saved = readAccountScopedJson<string[] | null>('labnote.projectTags', null, bootAccount)
      if (saved) return saved
    } catch (err) {
      console.warn('Unable to read project tags', err)
    }
    return DEFAULT_PROJECT_TAGS
  })
  const [experimentTagOptions, setExperimentTagOptions] = useState<string[]>(() => {
    if (typeof window === 'undefined' || resetSeed) return DEFAULT_EXPERIMENT_TAGS
    try {
      const saved = readAccountScopedJson<string[] | null>('labnote.experimentTags', null, bootAccount)
      if (saved) return saved
    } catch (err) {
      console.warn('Unable to read experiment tags', err)
    }
    return DEFAULT_EXPERIMENT_TAGS
  })
  const [filterHasImage, setFilterHasImage] = useState(false)
  const [filterHasFile, setFilterHasFile] = useState(false)
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [dateRange, setDateRange] = useState<DateRange>({ start: '', end: '' })
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => monthStartFromIso(initialCalendarSeed))
  const selectedEntryDateBucket = selectedEntryId ? entryDrafts[selectedEntryId]?.dateBucket : ''
  const [masterSyncPath, setMasterSyncPath] = useState<string>(() => {
    if (typeof window === 'undefined') return labStoragePath
    if (!resetSeed) {
      try {
        const saved = readAccountScopedJson<string>('labnote.masterSyncPath', '', bootAccount)
        if (saved) return saved
      } catch (err) {
        console.warn('Unable to read master sync path', err)
      }
    }
    if (storedPaths?.syncRoot) return storedPaths.syncRoot
    if (shouldAutoBootstrapMobileSetup()) return suggestedPaths.syncRoot
    return labStoragePath
  })
  const [browserOnline, setBrowserOnline] = useState(
    typeof navigator === 'undefined' || !('onLine' in navigator) ? true : navigator.onLine
  )
  const [attachmentUrls, setAttachmentUrls] = useState<Record<string, string>>({})
  const [changeQueue, setChangeQueue] = useState<ChangeQueueItem[]>([])
  const [syncing, setSyncing] = useState(false)
  const [fsEnabled, setFsEnabled] = useState(false)
  const [fsNeedsPermission, setFsNeedsPermission] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [mobileCaptureOpen, setMobileCaptureOpen] = useState(false)
  const [autoImportAttempted, setAutoImportAttempted] = useState(false)
  const canPickPaths = typeof window !== 'undefined' && !!window.electronAPI?.selectDirectory
  const [sharedApiAvailable, setSharedApiAvailable] = useState(false)
  const [sharedStateReady, setSharedStateReady] = useState(false)
  const sharedStateFingerprintRef = useRef('')
  const autoDriveSyncStartupAttemptedRef = useRef(false)
  const autoDriveSyncInFlightRef = useRef(false)
  const journalCoreHydratedRef = useRef(false)
  const [journalCoreStatus, setJournalCoreStatus] = useState<'loading' | 'ready' | 'fallback' | 'error'>('loading')
  const [journalCoreSource, setJournalCoreSource] = useState<JournalHydrationResult['source']>('local-fallback')
  const [journalCoreQueueCount, setJournalCoreQueueCount] = useState(0)
  const [journalCoreError, setJournalCoreError] = useState('')

  useEffect(() => {
    if (!selectedEntryId) return
    setOpenEntryIds((prev) => (prev.includes(selectedEntryId) ? prev : [selectedEntryId, ...prev].slice(0, 5)))
  }, [selectedEntryId])

  useEffect(() => {
    if (!selectedEntryDateBucket) return
    const entryMonth = monthStartFromIso(selectedEntryDateBucket)
    setCalendarMonth((current) => {
      if (current.getFullYear() === entryMonth.getFullYear() && current.getMonth() === entryMonth.getMonth()) return current
      return entryMonth
    })
  }, [selectedEntryDateBucket])

  useEffect(() => {
    setDeviceProfile((prev) => createDeviceProfile(prev))
  }, [])

  useEffect(() => {
    writeAccountScopedJson(CONNECTED_STORAGE_KEYS.device, deviceProfile, driveConnection.connectedAccount)
  }, [deviceProfile, driveConnection.connectedAccount])

  useEffect(() => {
    writeAccountScopedJson(CONNECTED_STORAGE_KEYS.fileBox, fileBoxItems, driveConnection.connectedAccount)
  }, [driveConnection.connectedAccount, fileBoxItems])

  useEffect(() => {
    writeAccountScopedJson(CONNECTED_STORAGE_KEYS.transfers, transferRecords, driveConnection.connectedAccount)
  }, [driveConnection.connectedAccount, transferRecords])

  useEffect(() => {
    writeAccountScopedJson(CONNECTED_STORAGE_KEYS.conflicts, syncConflicts, driveConnection.connectedAccount)
  }, [driveConnection.connectedAccount, syncConflicts])

  useEffect(() => {
    writeAccountScopedJson('labnote.tombstones', tombstones, driveConnection.connectedAccount)
  }, [driveConnection.connectedAccount, tombstones])

  useEffect(() => {
    const { status, lastError, ...safeConnection } = driveConnection
    const persistedConnection = {
      ...safeConnection,
      status: status === 'syncing' ? 'needs-auth' : status,
      lastError,
    }
    if (!localWorkspaceMode) saveJson(CONNECTED_STORAGE_KEYS.drive, persistedConnection)
    writeAccountScopedJson(CONNECTED_STORAGE_KEYS.drive, persistedConnection, driveConnection.connectedAccount)
  }, [driveConnection, localWorkspaceMode])

  useEffect(() => {
    if (journalCoreHydratedRef.current || resetSeed) {
      if (resetSeed) setJournalCoreStatus('ready')
      return
    }
    journalCoreHydratedRef.current = true
    const run = async () => {
      try {
        const result = await hydrateOrMigrateJournalSnapshot(
          {
            entries: entryDrafts,
            attachments: attachmentsStore,
            fileBoxItems,
            transfers: transferRecords,
            conflicts: syncConflicts,
            tombstones,
            device: deviceProfile,
          },
          {
            device: deviceProfile,
            lastSyncedAt: driveConnection.lastSyncAt,
            accountScope: journalAccountScope || undefined,
          }
        )
        let hydratedEntries = result.snapshot.entries
        let hydratedAttachments = result.snapshot.attachments
        if (localWorkspaceMode && result.source === 'indexeddb') {
          const deletedEntryIds = new Set(result.snapshot.tombstones
            .filter((tombstone) => tombstone.entityKind === 'entry')
            .map((tombstone) => tombstone.entityId))
          const mergedEntries = { ...result.snapshot.entries }
          Object.entries(entryDrafts).forEach(([id, localEntry]) => {
            if (deletedEntryIds.has(id)) return
            const indexedEntry = mergedEntries[id]
            const indexedEditTime = Date.parse(indexedEntry?.lastEditedDatetime ?? '') || 0
            const localEditTime = Date.parse(localEntry.lastEditedDatetime ?? '') || 0
            if (!indexedEntry || localEditTime >= indexedEditTime) mergedEntries[id] = localEntry
          })
          hydratedEntries = mergedEntries

          const deletedAttachmentIds = new Set(result.snapshot.tombstones
            .filter((tombstone) => tombstone.entityKind === 'attachment')
            .map((tombstone) => tombstone.entityId))
          const mergedAttachments = new Map(result.snapshot.attachments.map((attachment) => [attachment.id, attachment]))
          attachmentsStore.forEach((localAttachment) => {
            if (deletedAttachmentIds.has(localAttachment.id)) return
            const indexedAttachment = mergedAttachments.get(localAttachment.id)
            const indexedTime = Date.parse(indexedAttachment?.updatedAt ?? indexedAttachment?.createdAt ?? '') || 0
            const localTime = Date.parse(localAttachment.updatedAt ?? localAttachment.createdAt ?? '') || 0
            if (!indexedAttachment || localTime > indexedTime) mergedAttachments.set(localAttachment.id, localAttachment)
          })
          hydratedAttachments = Array.from(mergedAttachments.values())
        }
        const normalizedEntries = Object.fromEntries(
          Object.entries(hydratedEntries).map(([id, entry]) => [id, normalizeEntryForLoad(entry)])
        )
        setEntryDrafts(normalizedEntries)
        setAttachmentsStore(hydratedAttachments)
        setFileBoxItems(result.snapshot.fileBoxItems)
        setTransferRecords(result.snapshot.transfers)
        setSyncConflicts(result.snapshot.conflicts)
        setTombstones(result.snapshot.tombstones)
        if (result.snapshot.device) setDeviceProfile((prev) => ({ ...prev, ...result.snapshot.device, lastSeenAt: new Date().toISOString() }))
        setJournalCoreSource(result.source)
        setJournalCoreQueueCount(result.queueCount)
        setJournalCoreStatus(result.source === 'local-fallback' ? 'fallback' : 'ready')
        setJournalCoreError('')
      } catch (err) {
        setJournalCoreStatus('error')
        setJournalCoreError(err instanceof Error ? err.message : String(err))
      }
    }
    void run()
    // Initial migration deliberately uses the first rendered local snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const loadInfo = async () => {
      try {
        if (window.electronAPI?.getAppInfo) {
          const info = await window.electronAPI.getAppInfo()
          if (info) {
            setAppInfo({ name: info.name, version: info.version, platform: info.platform })
          }
        }
      } catch (err) {
        console.warn('Unable to load app info', err)
      }
    }
    loadInfo()
  }, [])

  useEffect(() => {
    const shouldProbeSharedApi = (() => {
      if (typeof window === 'undefined') return false
      if (localWorkspaceMode) return false
      if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return false
      const params = new URLSearchParams(window.location.search)
      if (params.get('sharedApi') === '1') return true
      return window.location.port === '8030'
    })()

    if (!shouldProbeSharedApi) {
      setSharedStateReady(true)
      return
    }

    let cancelled = false
    const probeSharedApi = async () => {
      try {
        const response = await fetch(SHARED_API_INFO_URL, { cache: 'no-store' })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        if (!cancelled) setSharedApiAvailable(true)
      } catch {
        if (!cancelled) setSharedStateReady(true)
      }
    }
    void probeSharedApi()
    return () => {
      cancelled = true
    }
  }, [localWorkspaceMode])

  const addProjectTagOption = useCallback((value: string) => {
    const cleaned = normalizeTag(value)
    if (!cleaned) return
    setProjectTagOptions((prev) => (prev.includes(cleaned) ? prev : [...prev, cleaned]))
  }, [])

  const addExperimentTagOption = useCallback((value: string) => {
    const cleaned = normalizeTag(value)
    if (!cleaned) return
    setExperimentTagOptions((prev) => (prev.includes(cleaned) ? prev : [...prev, cleaned]))
  }, [])

  const removeProjectTagOption = useCallback((tag: string) => {
    const cleaned = normalizeTag(tag)
    if (!cleaned) return
    const ok = window.confirm(`Remove project tag "${cleaned}" from all entries?`)
    if (!ok) return
    setProjectTagOptions((prev) => prev.filter((t) => t !== cleaned))
    setSelectedProjectTags((prev) => prev.filter((t) => t !== cleaned))
    setEntryDrafts((prev) => {
      let changed = false
      const next: Record<string, Entry> = { ...prev }
      Object.entries(prev).forEach(([id, entry]) => {
        const tags = entry.projectTags ?? []
        if (!tags.includes(cleaned)) return
        changed = true
        next[id] = {
          ...entry,
          projectTags: tags.filter((t) => t !== cleaned),
          lastEditedDatetime: new Date().toISOString(),
        }
      })
      return changed ? next : prev
    })
  }, [])

  const removeExperimentTagOption = useCallback((tag: string) => {
    const cleaned = normalizeTag(tag)
    if (!cleaned) return
    const ok = window.confirm(`Remove experiment tag "${cleaned}" from all entries?`)
    if (!ok) return
    setExperimentTagOptions((prev) => prev.filter((t) => t !== cleaned))
    setSelectedExperimentTags((prev) => prev.filter((t) => t !== cleaned))
    setEntryDrafts((prev) => {
      let changed = false
      const next: Record<string, Entry> = { ...prev }
      Object.entries(prev).forEach(([id, entry]) => {
        const tags = entry.experimentTags ?? []
        if (!tags.includes(cleaned)) return
        changed = true
        next[id] = {
          ...entry,
          experimentTags: tags.filter((t) => t !== cleaned),
          lastEditedDatetime: new Date().toISOString(),
        }
      })
      return changed ? next : prev
    })
  }, [])

  const handleSetupComplete = useCallback(
    (paths: AppPaths) => {
      setAppPaths(paths)
      writeStoredPaths(paths, localWorkspaceMode)
      if (paths.syncRoot) {
        setMasterSyncPath(paths.syncRoot)
      }
      setSetupOpen(false)
    },
    [localWorkspaceMode, setMasterSyncPath]
  )

  const handleEditSetup = useCallback(() => {
    setSettingsOpen(false)
    setSetupOpen(true)
  }, [])

  const handleCloseEntryTab = useCallback(
    (entryId: string) => {
      setOpenEntryIds((prev) => {
        if (prev.length <= 1) return prev
        const next = prev.filter((id) => id !== entryId)
        if (selectedEntryId === entryId) {
          setSelectedEntryId(next[0] ?? '')
        }
        return next
      })
    },
    [selectedEntryId]
  )

  const [diskSyncEnabled, setDiskSyncEnabled] = useState(() => {
    if (typeof window === 'undefined' || localWorkspaceMode) return false
    try {
      return window.localStorage.getItem('labnote.diskSync') === '1'
    } catch (err) {
      console.warn('Unable to read disk sync flag', err)
      return false
    }
  })

  useEffect(() => {
    if (localWorkspaceMode) return
    if (!shouldAutoBootstrapMobileSetup()) return
    if (isSetupComplete()) return
    writeStoredPaths(appPaths, localWorkspaceMode)
    setSetupOpen(false)
  }, [appPaths, localWorkspaceMode])

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (resetSeed) writeAccountScopedJson(SEED_VERSION_KEY, seedVersion, bootAccount)
  }, [resetSeed, bootAccount])

  useEffect(() => {
    if (!isDriveWorkspaceReady(driveConnection)) return
    const migrationKey = accountMigrationStorageKey(driveConnection.connectedAccount)
    if (!migrationKey) return
    try {
      if (window.localStorage.getItem(migrationKey) === '1') return
      if (!hasLegacyNotebookCache()) return
      window.localStorage.setItem(migrationKey, '1')
      setMigrationNoticeOpen(true)
    } catch (err) {
      console.warn('Unable to mark account cache migration', err)
    }
  }, [driveConnection])

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (localWorkspaceMode) return
    try {
      window.localStorage.setItem('labnote.diskSync', diskSyncEnabled ? '1' : '0')
    } catch (err) {
      console.warn('Unable to cache disk sync flag', err)
    }
  }, [diskSyncEnabled, localWorkspaceMode])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      try {
        writeAccountScopedJson('labnote.projects', projects, driveConnection.connectedAccount)
      } catch (err) {
        console.warn('Unable to cache projects', err)
      }
    }, 250)
    return () => window.clearTimeout(id)
  }, [driveConnection.connectedAccount, projects])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      try {
        writeAccountScopedJson('labnote.projectTags', projectTagOptions, driveConnection.connectedAccount)
      } catch (err) {
        console.warn('Unable to cache project tags', err)
      }
    }, 250)
    return () => window.clearTimeout(id)
  }, [driveConnection.connectedAccount, projectTagOptions])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      try {
        writeAccountScopedJson('labnote.experimentTags', experimentTagOptions, driveConnection.connectedAccount)
      } catch (err) {
        console.warn('Unable to cache experiment tags', err)
      }
    }, 250)
    return () => window.clearTimeout(id)
  }, [driveConnection.connectedAccount, experimentTagOptions])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      try {
        writeAccountScopedJson('labnote.masterSyncPath', masterSyncPath, driveConnection.connectedAccount)
      } catch (err) {
        console.warn('Unable to cache master sync path', err)
      }
    }, 250)
    return () => window.clearTimeout(id)
  }, [driveConnection.connectedAccount, masterSyncPath])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const handleOnline = () => setBrowserOnline(true)
    const handleOffline = () => setBrowserOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      try {
        writeAccountScopedJson('labnote.experiments', experiments, driveConnection.connectedAccount)
      } catch (err) {
        console.warn('Unable to cache experiments', err)
      }
    }, 250)
    return () => window.clearTimeout(id)
  }, [driveConnection.connectedAccount, experiments])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      try {
        writeAccountScopedJson('labnote.protocols', protocols, driveConnection.connectedAccount)
      } catch (err) {
        console.warn('Unable to cache protocols', err)
      }
    }, 250)
    return () => window.clearTimeout(id)
  }, [driveConnection.connectedAccount, protocols])

  const refreshFsState = useCallback(async () => {
    try {
      const handle = await restoreCacheHandle()
      if (!handle) {
        setFsEnabled(false)
        setFsNeedsPermission(false)
        return
      }

      const handleWithPerm = handle as FsDirectoryWithPerm
      if (handleWithPerm.queryPermission) {
        const perm = await handleWithPerm.queryPermission({ mode: 'readwrite' })
        setFsEnabled(perm === 'granted')
        setFsNeedsPermission(perm !== 'granted')
        return
      }

      setFsEnabled(true)
      setFsNeedsPermission(false)
    } catch {
      setFsEnabled(false)
      setFsNeedsPermission(false)
    }
  }, [])

  useEffect(() => {
    // Warm attempt to restore filesystem handle silently (no permission prompts)
    if (localWorkspaceMode) return
    void refreshFsState()
  }, [localWorkspaceMode, refreshFsState])

  const handlePromptFs = useCallback(async () => {
    try {
      await ensureCacheDir()
    } finally {
      await refreshFsState()
    }
  }, [refreshFsState])

  const handlePickCacheDir = useCallback(async () => {
    try {
      await pickCacheDir()
    } finally {
      await refreshFsState()
    }
  }, [refreshFsState])

  const handleDisconnectCacheDir = useCallback(async () => {
    try {
      await clearCacheHandle()
    } finally {
      await refreshFsState()
    }
  }, [refreshFsState])

  const validateDiskCache = useCallback(async (): Promise<{ ok: boolean; message?: string }> => {
    const handle = await restoreCacheHandle()
    if (!handle) return { ok: false, message: 'No cache folder selected.' }

    const handleWithPerm = handle as FsDirectoryWithPerm
    if (handleWithPerm.queryPermission) {
      const perm = await handleWithPerm.queryPermission({ mode: 'readwrite' })
      if (perm !== 'granted') return { ok: false, message: 'Permission not granted (read/write). Click "Enable" or re-pick the folder.' }
    }

    try {
      const testName = `.labnote_write_test_${Date.now()}.txt`
      const fileHandle = await handle.getFileHandle(testName, { create: true })
      const writable = await fileHandle.createWritable()
      await writable.write('ok')
      await writable.close()
      await handle.removeEntry(testName)
      return { ok: true }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Write test failed.' }
    }
  }, [])


  const handleSelectDate = useCallback((date: string | null) => {
    setSelectedDate(date)
    if (!date) return
    setCalendarMonth(monthStartFromIso(date))
  }, [])

  const handleDateRangeChange = useCallback((range: DateRange) => {
    setDateRange(range)
    setSelectedDate(null)
  }, [])

  const handleClearFilters = useCallback(() => {
    setSelectedProjectTags([])
    setSelectedExperimentTags([])
    setFilterHasImage(false)
    setFilterHasFile(false)
    setDateRange({ start: '', end: '' })
    setSelectedDate(null)
    setSelectedProject('all')
    setSelectedExperiment('all')
  }, [])

  const handleSelectEntry = useCallback(
    (entryId: string) => {
      const entry = entryDrafts[entryId]
      if (entry && selectedDate && entry.dateBucket && entry.dateBucket !== selectedDate) {
        handleSelectDate(entry.dateBucket)
      }
      setSelectedEntryId(entryId)
      setActivePane('entries')
      setMobileSidebarOpen(false)
    },
    [entryDrafts, handleSelectDate, selectedDate]
  )

  const handleSelectProtocol = useCallback((protocolId: string) => {
    setSelectedProtocolId(protocolId)
    setActivePane('protocols')
  }, [])

  const handleDeleteEntry = useCallback(
    (entryId: string) => {
      const entry = entryDrafts[entryId]
      if (!entry) return
      const ok = window.confirm(`Delete "${entry.title || 'Untitled note'}"? This cannot be undone.`)
      if (!ok) return

      const remainingIds = Object.keys(entryDrafts).filter((id) => id !== entryId)
      const deletedAt = new Date().toISOString()

      setTombstones((prev) => [
        ...prev.filter((record) => !(record.entityKind === 'entry' && record.entityId === entryId)),
        {
          id: `entry--${entryId}`,
          entityKind: 'entry',
          entityId: entryId,
          deletedAt,
          deletedByDeviceId: deviceProfile.id,
          reason: 'Deleted from Easylab',
        },
      ])

      setEntryDrafts((prev) => {
        const next = { ...prev }
        delete next[entryId]
        return next
      })
      setAttachmentsStore((prev) => prev.filter((att) => att.entryId !== entryId))
      setChangeQueue((prev) => prev.filter((c) => c.entryId !== entryId))
      setOpenEntryIds((prev) => prev.filter((id) => id !== entryId))
      setSelectedEntryId((prev) => (prev === entryId ? (remainingIds[0] ?? '') : prev))
    },
    [deviceProfile.id, entryDrafts]
  )

  const selectedExperimentObj =
    selectedExperiment !== 'all' && selectedExperiment !== 'none'
      ? experiments.find((ex) => ex.id === selectedExperiment)
      : undefined
  const fallbackProjectId = localWorkspaceMode
    ? projects[0]?.id ?? ''
    : sampleData.users[1]?.settings.defaultProjectId ?? projects[0]?.id ?? ''
  const defaultProjectIdForEntry =
    selectedProject !== 'all'
      ? selectedProject
      : selectedExperimentObj?.projectId ?? fallbackProjectId

  const openDailyEntry = useCallback(
    (date: Date, opts?: { autoEdit?: boolean; focusDate?: boolean }) => {
      const nowIso = date.toISOString()
      const dateBucket = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
        date.getDate()
      ).padStart(2, '0')}`
      let entry = entryList.find((item) => item.dateBucket === dateBucket)

      if (!entry) {
        const entryId = newId('entry-')
        const experimentId =
          selectedExperiment !== 'all' && selectedExperiment !== 'none' ? selectedExperiment : undefined
        const { content, pinnedRegions } = buildTemplate('blank', entryId, nowIso)

        const newEntry: Entry = {
          id: entryId,
          experimentId,
          projectId: defaultProjectIdForEntry || undefined,
          createdDatetime: nowIso,
          lastEditedDatetime: nowIso,
          authorId: localWorkspaceMode ? 'local-user' : sampleData.users[1]?.id ?? sampleData.users[0]?.id ?? 'me',
          title: dateOnly.format(date),
          dateBucket,
          isDaily: true,
          content,
          tags: [],
          projectTags: [],
          experimentTags: [],
          searchTerms: [],
          linkedFiles: [],
          pinnedRegions,
        }

        entry = newEntry
        setEntryDrafts((prev) => ({ ...prev, [entryId]: newEntry }))
      }

      setSelectedEntryId(entry.id)
      setActivePane('entries')
      if (opts?.focusDate !== false) {
        handleSelectDate(dateBucket)
      }
      setSelectedProjectTags([])
      setSelectedExperimentTags([])
      if (opts?.autoEdit) setAutoEditEntryId(entry.id)
      return entry.id
    },
    [defaultProjectIdForEntry, entryList, handleSelectDate, localWorkspaceMode, selectedExperiment]
  )

  const handleCreateEntryForDate = useCallback(
    (dateBucket: string) => {
      if (!dateBucket) return
      openDailyEntry(dateFromBucket(dateBucket), { autoEdit: true })
    },
    [openDailyEntry]
  )

  const handleOpenToday = useCallback(() => {
    openDailyEntry(new Date())
  }, [openDailyEntry])

  useEffect(() => {
    if (journalCoreStatus === 'loading') return
    const today = new Date()
    const todayBucket = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(
      today.getDate()
    ).padStart(2, '0')}`
    const hasToday = entryList.some((entry) => entry.dateBucket === todayBucket)
    if (dailySeededRef.current && hasToday) return
    if (activePane !== 'entries') return
    const timer = window.setTimeout(() => {
      if (activePaneRef.current !== 'entries') return
      openDailyEntry(today, { focusDate: false })
      dailySeededRef.current = true
    }, 0)
    return () => window.clearTimeout(timer)
  }, [activePane, entryList, journalCoreStatus, openDailyEntry])

  const handleCreateProtocol = useCallback(
    (opts: { title?: string; templateId: EntryTemplateId }) => {
      const now = new Date()
      const nowIso = now.toISOString()
      const protocolId = newId('protocol-')
      const title = opts.title?.trim() || `Untitled protocol - ${dateOnly.format(now)}`
      const { content } = buildTemplate(opts.templateId, protocolId, nowIso)

      const protocol: Protocol = {
        id: protocolId,
        title,
        createdDatetime: nowIso,
        lastEditedDatetime: nowIso,
        content,
        tags: [],
        searchTerms: [],
      }

      setProtocols((prev) => [protocol, ...prev])
      setSelectedProtocolId(protocolId)
      setActivePane('protocols')
      setNewProtocolOpen(false)
    },
    []
  )

  const syncRunningRef = useRef(false)

  const processSync = useCallback(async (changes: ChangeQueueItem[]) => {
    if (syncRunningRef.current) return
    if (changes.length === 0) return

    syncRunningRef.current = true
    setSyncing(true)
    try {
      for (const change of changes) {
        const startedAt = new Date().toISOString()
        setChangeQueue((prev) =>
          prev.map((c) =>
            c.id === change.id
              ? {
                  ...c,
                  status: 'pending',
                  attempts: c.attempts + 1,
                  lastTriedAt: startedAt,
                  lastError: undefined,
                }
              : c
          )
        )

        try {
          await mockSyncApi(change)
          setChangeQueue((prev) =>
            prev.map((c) => (c.id === change.id ? { ...c, status: 'synced', lastError: undefined } : c))
          )
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Sync failed.'
          setChangeQueue((prev) =>
            prev.map((c) => (c.id === change.id ? { ...c, status: 'failed', lastError: message } : c))
          )
        }
      }
    } finally {
      setSyncing(false)
      syncRunningRef.current = false
    }
  }, [])

  const syncNow = useCallback(
    async (opts?: { entryId?: string; includeFailed?: boolean }) => {
      const includeFailed = opts?.includeFailed ?? true
      const changes = changeQueue.filter((c) => {
        if (opts?.entryId && c.entryId !== opts.entryId) return false
        if (c.status === 'pending') return true
        if (includeFailed && c.status === 'failed') return true
        return false
      })
      await processSync(changes)
    },
    [changeQueue, processSync]
  )

  useEffect(() => {
    if (syncing) return
    if (!changeQueue.some((c) => c.status === 'pending')) return
    const id = window.setTimeout(() => {
      void syncNow({ includeFailed: false })
    }, 900)
    return () => window.clearTimeout(id)
  }, [changeQueue, syncNow, syncing])
  const parseSharedStatePayload = useCallback((raw: unknown) => {
    const state = isRecord(raw) && isRecord(raw.state) ? raw.state : raw
    if (!isRecord(state)) return null
    if (!Array.isArray(state.projects) || !Array.isArray(state.experiments) || !isRecord(state.entries) || !Array.isArray(state.attachments)) {
      return null
    }
    return {
      projects: state.projects as Project[],
      experiments: state.experiments as Experiment[],
      entries: state.entries as Record<string, Entry>,
      attachments: state.attachments as Attachment[],
    }
  }, [])

  const applySharedStatePayload = useCallback(
    (payload: { projects: Project[]; experiments: Experiment[]; entries: Record<string, Entry>; attachments: Attachment[] }) => {
      const normalizedEntries = Object.fromEntries(
        Object.entries(payload.entries).map(([id, entry]) => [id, normalizeEntryForLoad(entry)])
      )

      const nextState = {
        version: SHARED_STATE_VERSION,
        projects: payload.projects,
        experiments: payload.experiments,
        entries: normalizedEntries,
        attachments: payload.attachments,
      }
      sharedStateFingerprintRef.current = JSON.stringify(nextState)

      setProjects(payload.projects)
      setExperiments(payload.experiments)
      setEntryDrafts(normalizedEntries)
      setAttachmentsStore(payload.attachments)

      const sortedEntries = Object.values(normalizedEntries).sort((a, b) => {
        const aTime = entrySortTimestamp(a)
        const bTime = entrySortTimestamp(b)
        if (aTime !== bTime) return bTime - aTime
        return (a.title ?? '').localeCompare(b.title ?? '')
      })
      const firstEntryId = sortedEntries[0]?.id ?? ''
      setSelectedEntryId((prev) => (prev && normalizedEntries[prev] ? prev : firstEntryId))
      setOpenEntryIds((prev) => {
        const next = prev.filter((id) => Boolean(normalizedEntries[id]))
        if (firstEntryId && !next.includes(firstEntryId)) next.unshift(firstEntryId)
        return next.slice(0, 5)
      })
    },
    []
  )

  useEffect(() => {
    if (!sharedApiAvailable || sharedStateReady) return
    let cancelled = false
    const loadSharedState = async () => {
      try {
        const response = await fetch(SHARED_API_STATE_URL, { cache: 'no-store' })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const parsed = parseSharedStatePayload(await response.json())
        if (!parsed || cancelled) return
        applySharedStatePayload(parsed)
      } catch (err) {
        console.warn('Unable to load shared notebook state', err)
      } finally {
        if (!cancelled) setSharedStateReady(true)
      }
    }
    void loadSharedState()
    return () => {
      cancelled = true
    }
  }, [applySharedStatePayload, parseSharedStatePayload, sharedApiAvailable, sharedStateReady])

  useEffect(() => {
    if (!sharedApiAvailable || !sharedStateReady) return
    let cancelled = false
    const refreshSharedState = async () => {
      try {
        const response = await fetch(SHARED_API_STATE_URL, { cache: 'no-store' })
        if (!response.ok) return
        const parsed = parseSharedStatePayload(await response.json())
        if (!parsed || cancelled) return
        const incomingFingerprint = JSON.stringify({
          version: SHARED_STATE_VERSION,
          projects: parsed.projects,
          experiments: parsed.experiments,
          entries: parsed.entries,
          attachments: parsed.attachments,
        })
        if (incomingFingerprint === sharedStateFingerprintRef.current) return
        applySharedStatePayload(parsed)
      } catch {
        // Best-effort refresh when window focus changes.
      }
    }
    const onFocus = () => {
      void refreshSharedState()
    }
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return
      void refreshSharedState()
    }

    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [applySharedStatePayload, parseSharedStatePayload, sharedApiAvailable, sharedStateReady])

  const applyLegacyData = useCallback(
    async (
      parsed: {
        version?: number
        projects?: Project[]
        experiments?: Experiment[]
        entries?: Record<string, Entry>
        attachments?: Attachment[]
      },
      opts?: { enableDiskSync?: boolean }
    ): Promise<{ ok: boolean; message: string }> => {
      const incomingProjects = Array.isArray(parsed.projects) ? parsed.projects : []
      const incomingExperiments = Array.isArray(parsed.experiments) ? parsed.experiments : []
      const incomingEntries = parsed.entries ?? {}
      const incomingAttachments = Array.isArray(parsed.attachments) ? parsed.attachments : []
      const nowIso = new Date().toISOString()

      const normalizeEntry = (entry: Entry, fallbackId: string): Entry => {
        const id = entry.id || fallbackId
        const createdDatetime = entry.createdDatetime || nowIso
        const lastEditedDatetime = entry.lastEditedDatetime || createdDatetime
        const dateBucket = entry.dateBucket || createdDatetime.slice(0, 10)
        const title = entry.title || dateOnly.format(new Date(createdDatetime))

        const normalized = normalizeEntryForLoad({
          ...entry,
          id,
          createdDatetime,
          lastEditedDatetime,
          dateBucket,
          title,
          authorId: entry.authorId || sampleData.users[1]?.id || sampleData.users[0]?.id || 'me',
          content: Array.isArray(entry.content) && entry.content.length > 0
            ? entry.content
            : [{ id: newId('b-'), type: 'paragraph', text: '' }],
          tags: Array.isArray(entry.tags) ? entry.tags : [],
          projectTags: Array.isArray(entry.projectTags) ? entry.projectTags : [],
          experimentTags: Array.isArray(entry.experimentTags) ? entry.experimentTags : [],
          searchTerms: Array.isArray(entry.searchTerms) ? entry.searchTerms : [],
          linkedFiles: Array.isArray(entry.linkedFiles) ? entry.linkedFiles : [],
          pinnedRegions: Array.isArray(entry.pinnedRegions) ? entry.pinnedRegions : [],
        })
        return normalized
      }

      const normalizedEntries: Record<string, Entry> = {}
      for (const [id, entry] of Object.entries(incomingEntries)) {
        if (!entry) continue
        normalizedEntries[entry.id ?? id] = normalizeEntry(entry as Entry, id)
      }

      const normalizedAttachments: Attachment[] = incomingAttachments
        .filter((att) => att && typeof att === 'object')
        .map((att) => ({
          id: att.id,
          entryId: att.entryId,
          type: att.type ?? 'file',
          filename: att.filename ?? 'file',
          filesize: att.filesize ?? '-',
          storagePath: att.storagePath ?? '',
          thumbnail: att.thumbnail,
          linkedRegionId: att.linkedRegionId,
          tag: att.tag,
          sampleId: att.sampleId,
          pinnedOffline: att.pinnedOffline,
          cachedPath: att.cachedPath,
          source: att.source,
          sourceMessageId: att.sourceMessageId,
          sourceMediaId: att.sourceMediaId,
          contentType: att.contentType,
          sha256: att.sha256,
        }))
        .filter((att) => att.id && att.entryId)

      const mergedProjects = incomingProjects.length
        ? Array.from(new Map([...projects, ...incomingProjects].map((p) => [p.id, p])).values())
        : projects
      const mergedExperiments = incomingExperiments.length
        ? Array.from(new Map([...experiments, ...incomingExperiments].map((e) => [e.id, e])).values())
        : experiments

      const mergedEntries: Record<string, Entry> = { ...entryDrafts }
      Object.values(normalizedEntries).forEach((incoming) => {
        const existing = mergedEntries[incoming.id]
        if (!existing) {
          mergedEntries[incoming.id] = incoming
          return
        }
        const existingTime = Date.parse(existing.lastEditedDatetime) || 0
        const incomingTime = Date.parse(incoming.lastEditedDatetime) || 0
        mergedEntries[incoming.id] = incomingTime >= existingTime ? incoming : existing
      })

      const mergedAttachments = (() => {
        const byId = new Map(attachmentsStore.map((att) => [att.id, att]))
        normalizedAttachments.forEach((att) => {
          if (!byId.has(att.id)) byId.set(att.id, att)
        })
        return Array.from(byId.values())
      })()

      setProjects(mergedProjects)
      setExperiments(mergedExperiments)
      setEntryDrafts(mergedEntries)
      setAttachmentsStore(mergedAttachments)
      setSelectedDate(null)
      setSelectedProject('all')
      setSelectedExperiment('all')
      setActivePane('entries')
      setSelectedProjectTags([])
      setSelectedExperimentTags([])
      setFilterHasImage(false)
      setFilterHasFile(false)

      try {
        writeAccountScopedJson('labnote.entries', mergedEntries, driveConnection.connectedAccount)
        writeAccountScopedJson('labnote.attachments', mergedAttachments, driveConnection.connectedAccount)
        writeAccountScopedJson('labnote.projects', mergedProjects, driveConnection.connectedAccount)
        writeAccountScopedJson('labnote.experiments', mergedExperiments, driveConnection.connectedAccount)
        if (!localWorkspaceMode && (opts?.enableDiskSync ?? false)) {
          window.localStorage.setItem('labnote.diskSync', '1')
        }
      } catch (err) {
        console.warn('Unable to persist imported state immediately', err)
      }

      const sorted = Object.values(mergedEntries).sort((a, b) => entrySortTimestamp(b) - entrySortTimestamp(a))
      if (sorted[0]) {
        setSelectedEntryId(sorted[0].id)
        setOpenEntryIds([sorted[0].id])
      }

      await refreshFsState()
      if (!localWorkspaceMode && (opts?.enableDiskSync ?? false)) setDiskSyncEnabled(true)

      return {
        ok: true,
        message: `Imported ${Object.keys(normalizedEntries).length} entries and ${normalizedAttachments.length} attachments.`,
      }
    },
    [
      attachmentsStore,
      driveConnection.connectedAccount,
      entryDrafts,
      experiments,
      localWorkspaceMode,
      projects,
      refreshFsState,
    ]
  )

  const readEntryBundles = useCallback(
    async (dir: FileSystemDirectoryHandle, existingSignatures: Set<string>) => {
      const entries: Record<string, Entry> = {}
      const attachments: Attachment[] = []
      // @ts-expect-error async iterable support in FS Access API
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind !== 'directory') continue
        if (!/^\d{4}-\d{2}-\d{2}-/.test(name)) continue
        try {
          const entryHandle = await handle.getFileHandle('entry.md')
          const file = await entryHandle.getFile()
          const parsed = parseEntryMarkdown(await file.text(), name)
          if (!parsed) continue

          const signature = `${parsed.entry.dateBucket}::${parsed.entry.title.toLowerCase()}`
          if (existingSignatures.has(signature)) continue

          if (parsed.projectTitle) {
            const match = projects.find((p) => p.title === parsed.projectTitle)
            if (match) {
              parsed.entry.projectId = match.id
            } else {
              parsed.entry.projectTags = Array.from(
                new Set([...(parsed.entry.projectTags ?? []), parsed.projectTitle])
              )
            }
          }

          if (parsed.experimentTitle) {
            const match = experiments.find((e) => e.title === parsed.experimentTitle)
            if (match) {
              parsed.entry.experimentId = match.id
            } else {
              parsed.entry.experimentTags = Array.from(
                new Set([...(parsed.entry.experimentTags ?? []), parsed.experimentTitle])
              )
            }
          }

          entries[parsed.entry.id] = parsed.entry
          attachments.push(...parsed.attachments)
          existingSignatures.add(signature)
        } catch (err) {
          console.warn('Unable to read entry bundle', name, err)
        }
      }
      return { entries, attachments }
    },
    [experiments, projects]
  )

  const applyLegacyImport = useCallback(
    async (
      dir: FileSystemDirectoryHandle,
      opts?: { enableDiskSync?: boolean }
    ): Promise<{ ok: boolean; message: string }> => {
      try {
        let handle: FileSystemFileHandle
        try {
          handle = await dir.getFileHandle('labnote-state.json')
        } catch {
          return { ok: false, message: 'labnote-state.json not found in that folder.' }
        }

        const file = await handle.getFile()
        const text = await file.text()
        const parsed = JSON.parse(text) as {
          version?: number
          projects?: Project[]
        experiments?: Experiment[]
        entries?: Record<string, Entry>
        attachments?: Attachment[]
      }
        const existingSignatures = new Set<string>()
        Object.values(entryDrafts).forEach((entry) =>
          existingSignatures.add(`${entry.dateBucket}::${entry.title.toLowerCase()}`)
        )
        Object.values(parsed.entries ?? {}).forEach((entry) => {
          if (!entry) return
          existingSignatures.add(`${entry.dateBucket}::${entry.title.toLowerCase()}`)
        })

        const bundleData = await readEntryBundles(dir, existingSignatures)
        if (Object.keys(bundleData.entries).length) {
          parsed.entries = { ...bundleData.entries, ...(parsed.entries ?? {}) }
        }
        if (bundleData.attachments.length) {
          parsed.attachments = [...(parsed.attachments ?? []), ...bundleData.attachments]
        }

        return await applyLegacyData(parsed, { enableDiskSync: opts?.enableDiskSync })
      } catch (err) {
        console.warn('Import failed', err)
        return { ok: false, message: 'Import failed. Check console for details.' }
      }
    },
    [applyLegacyData, entryDrafts, readEntryBundles]
  )

  const importLegacyState = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    if (typeof (window as unknown as DirectoryPickerWindow).showDirectoryPicker !== 'function') {
      return { ok: false, message: 'Folder picker is not supported in this browser. Use "Import backup file" instead.' }
    }
    const dir = await pickCacheDir()
    if (!dir) return { ok: false, message: 'No folder selected.' }
    return applyLegacyImport(dir, { enableDiskSync: true })
  }, [applyLegacyImport])

  const importLegacyFile = useCallback(async (file: File): Promise<{ ok: boolean; message: string }> => {
    try {
      const text = await file.text()
      const parsed = JSON.parse(text) as {
        version?: number
        projects?: Project[]
        experiments?: Experiment[]
        entries?: Record<string, Entry>
        attachments?: Attachment[]
      }
      return await applyLegacyData(parsed, { enableDiskSync: false })
    } catch (err) {
      console.warn('Import file failed', err)
      return { ok: false, message: 'Import failed. Ensure you selected labnote-state.json.' }
    }
  }, [applyLegacyData])

  const persistDiskState = useCallback(async () => {
    if (localWorkspaceMode || !diskSyncEnabled) return
    const dir = await getWritableCacheDir()
    if (!dir) return
    const payload = {
      version: 1,
      projects,
      experiments,
      entries: entryDrafts,
      attachments: attachmentsStore,
    }
    await writeBlobToDir(
      dir,
      'labnote-state.json',
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    )
  }, [attachmentsStore, entryDrafts, experiments, projects, diskSyncEnabled, localWorkspaceMode])

  useEffect(() => {
    if (localWorkspaceMode) return
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      void persistDiskState()
    }, 600)
    return () => window.clearTimeout(id)
  }, [localWorkspaceMode, persistDiskState])

  useEffect(() => {
    if (localWorkspaceMode) {
      setAutoImportAttempted(true)
      return
    }
    if (autoImportAttempted) return
    if (typeof window === 'undefined') return

    const run = async () => {
      const dir = await restoreCacheHandle()
      if (!dir) {
        setAutoImportAttempted(true)
        return
      }
      const dirWithPerm = dir as FsDirectoryWithPerm
      if (dirWithPerm.queryPermission) {
        const perm = await dirWithPerm.queryPermission({ mode: 'read' })
        if (perm !== 'granted') {
          setAutoImportAttempted(true)
          return
        }
      }
      await applyLegacyImport(dir, { enableDiskSync: true })
      setAutoImportAttempted(true)
    }

    void run()
  }, [autoImportAttempted, applyLegacyImport, localWorkspaceMode])

  // Persist drafts to localStorage for quick offline reloads
  useEffect(() => {
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      try {
        writeAccountScopedJson('labnote.entries', entryDrafts, driveConnection.connectedAccount)
      } catch (err) {
        console.warn('Unable to cache entries', err)
      }
    }, 250)
    return () => window.clearTimeout(id)
  }, [driveConnection.connectedAccount, entryDrafts])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      try {
        writeAccountScopedJson('labnote.attachments', attachmentsStore, driveConnection.connectedAccount)
      } catch (err) {
        console.warn('Unable to cache attachments', err)
      }
    }, 250)
    return () => window.clearTimeout(id)
  }, [attachmentsStore, driveConnection.connectedAccount])

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      resetSeed ||
      journalCoreStatus === 'loading' ||
      !journalAccountScope
    ) return
    const id = window.setTimeout(() => {
      void persistJournalSnapshot(
        {
          entries: entryDrafts,
          attachments: attachmentsStore,
          fileBoxItems,
          transfers: transferRecords,
          conflicts: syncConflicts,
          tombstones,
          device: deviceProfile,
        },
        {
          device: deviceProfile,
          lastSyncedAt: driveConnection.lastSyncAt,
          accountScope: journalAccountScope || undefined,
        }
      )
        .then((result) => {
          setJournalCoreQueueCount(result.queueCount)
          setJournalCoreStatus('ready')
          setJournalCoreError('')
        })
        .catch((err) => {
          setJournalCoreStatus('error')
          setJournalCoreError(err instanceof Error ? err.message : String(err))
        })
    }, 400)
    return () => window.clearTimeout(id)
  }, [
    attachmentsStore,
    deviceProfile,
    driveConnection.lastSyncAt,
    entryDrafts,
    fileBoxItems,
    journalAccountScope,
    journalCoreStatus,
    resetSeed,
    syncConflicts,
    tombstones,
    transferRecords,
  ])

  useEffect(() => {
    if (!sharedApiAvailable || !sharedStateReady) return
    const payload = {
      version: SHARED_STATE_VERSION,
      projects,
      experiments,
      entries: entryDrafts,
      attachments: attachmentsStore,
    }
    const serialized = JSON.stringify(payload)
    if (serialized === sharedStateFingerprintRef.current) return

    const id = window.setTimeout(async () => {
      try {
        const response = await fetch(SHARED_API_STATE_URL, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: serialized,
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        sharedStateFingerprintRef.current = serialized
      } catch (err) {
        console.warn('Unable to sync shared notebook state', err)
      }
    }, 350)

    return () => window.clearTimeout(id)
  }, [attachmentsStore, entryDrafts, experiments, projects, sharedApiAvailable, sharedStateReady])

  const attachmentsForEntry = useCallback(
    (entryId: string) => attachmentsStore.filter((a) => a.entryId === entryId),
    [attachmentsStore]
  )

  const addAttachments = useCallback(
    async (entryId: string, files: File[]) => {
      if (!files.length) return []

      const syncRoot = normalizeSyncRoot(masterSyncPath)
      const entry = entryDrafts[entryId]
      const bundleFolder = entry ? entryBundleFolderName(entry) : 'entry'
      const saved: Attachment[] = []

      for (const file of files) {
        const id = `att-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`
        const createdAt = new Date().toISOString()
        const type = file.type.startsWith('image')
          ? 'image'
          : file.type === 'application/pdf'
            ? 'pdf'
            : 'file'
        let localFileCopy: Blob | null = null
        if (localWorkspaceMode) {
          try {
            // Materialize a byte copy while the selected source file is still
            // available; some browsers keep File-backed blobs tied to the path.
            localFileCopy = new Blob([await file.arrayBuffer()], { type: file.type })
          } catch (err) {
            console.warn('Unable to copy attachment bytes into the local workspace', err)
          }
        }
        let sha256 = ''
        try {
          sha256 = await hashBlobSha256(localFileCopy ?? file)
        } catch (err) {
          console.warn('Unable to hash attachment; sync will use generated id only', err)
        }

        let portablePackage: Attachment['portablePackage']
        if (file.name.toLowerCase().endsWith('.easylab.json') || file.name.toLowerCase().endsWith('.qpcr-planner.json')) {
          try {
            portablePackage = extractPortablePackageMetadata(JSON.parse(await file.text()))
          } catch {
            // Keep the selected package bytes even when metadata is unavailable.
          }
        }

        if (!localWorkspaceMode && sharedApiAvailable) {
          try {
            const dataUrl = await readFileAsDataUrl(file)
            const uploadResponse = await fetch(SHARED_API_UPLOAD_URL, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                filename: file.name,
                dataUrl,
                type: file.type,
              }),
            })
            if (uploadResponse.ok) {
              const uploadJson = (await uploadResponse.json()) as { url?: unknown }
              if (typeof uploadJson.url === 'string' && uploadJson.url.trim()) {
                const sharedUrl = new URL(uploadJson.url, window.location.origin).toString()
                saved.push({
                  id,
                  entryId,
                  type,
                  filename: file.name,
                  filesize: `${Math.max(1, Math.round(file.size / 1024))} KB`,
                  bytes: file.size,
                  storagePath: sharedUrl,
                  pinnedOffline: false,
                  thumbnail: type === 'image' ? sharedUrl : undefined,
                  contentType: file.type,
                  mimeType: file.type,
                  sha256,
                  syncStatus: 'queued',
                  createdAt,
                  updatedAt: createdAt,
                })
                continue
              }
            }
          } catch (err) {
            console.warn('Shared upload failed; falling back to local cache', err)
          }
        }

        let cachePath = ''
        let cacheKey = ''
        if (localWorkspaceMode) {
          try {
            if (!localFileCopy) throw new Error('Could not read the selected file into local storage.')
            cacheKey = `attachment-${id}`
            await writeAttachmentBlobToJournalCore(cacheKey, localFileCopy, journalAccountScope)
          } catch (err) {
            cacheKey = ''
            console.warn('Unable to save local attachment copy', err)
          }
        } else {
          try {
            // The connected workspace may keep a convenient filesystem copy.
            const fsPath = await writeFileToCache(file)
            if (fsPath) {
              cachePath = fsPath
              cacheKey = fsPath.replace('fs://', '')
              setFsEnabled(true)
            } else {
              const key = await cacheFile(file, journalAccountScope || undefined)
              cachePath = `idb://${key}`
              cacheKey = key
            }
          } catch (err) {
            // Keep metadata if a connected workspace cannot cache the upload.
            console.warn('Attachment cache failed; keeping metadata-only attachment', err)
          }

          try {
            const journalBlobKey = cacheKey || `attachment-${id}`
            await writeAttachmentBlobToJournalCore(journalBlobKey, file, journalAccountScope || undefined)
            cacheKey = journalBlobKey
          } catch (err) {
            console.warn('Journal blob cache failed; Drive sync will try legacy attachment cache', err)
          }
        }

        const exportName = `${id}-${safeFileName(file.name)}`
        const relativePath = `${bundleFolder}/attachments/${exportName}`
        const storagePath = localWorkspaceMode
          ? `local://${relativePath}`
          : syncRoot ? resolveRelativePath(syncRoot, relativePath) : cachePath || file.name

        saved.push({
          id,
          entryId,
          type,
          filename: file.name,
          filesize: `${Math.max(1, Math.round(file.size / 1024))} KB`,
          bytes: file.size,
          storagePath,
          cachedPath: cachePath,
          cacheKey,
          portablePackage,
          offlineUnavailable: localWorkspaceMode && !cacheKey,
          pinnedOffline: localWorkspaceMode || type === 'image',
          thumbnail: !localWorkspaceMode && type === 'image' ? URL.createObjectURL(file) : undefined,
          contentType: file.type,
          mimeType: file.type,
          sha256,
          syncStatus: localWorkspaceMode ? 'local' : 'queued',
          createdAt,
          updatedAt: createdAt,
        })
      }

      setAttachmentsStore((prev) => [...saved, ...prev])

      setEntryDrafts((prev) => {
        const current = prev[entryId]
        if (!current) return prev
        const updatedLinked = Array.from(new Set([...current.linkedFiles, ...saved.map((a) => a.id)]))
        return {
          ...prev,
          [entryId]: {
            ...current,
            linkedFiles: updatedLinked,
            lastEditedDatetime: new Date().toISOString(),
          },
        }
      })

      return saved
    },
    [entryDrafts, journalAccountScope, localWorkspaceMode, masterSyncPath, sharedApiAvailable]
  )

  const queueFileBoxFiles = useCallback(
    async (entryId: string, files: File[]) => {
      if (!files.length) return
      const saved = await addAttachments(entryId, files)
      if (!saved.length) return
      if (localWorkspaceMode) return

      const nextItems = saved.map((attachment) =>
        makeFileBoxItem({
          entryId,
          attachmentId: attachment.id,
          filename: attachment.filename,
          filesize: attachment.filesize,
          contentType: attachment.contentType,
          device: deviceProfile,
          localObjectUrl: attachment.thumbnail,
          status: 'queued',
        })
      )
      const nextTransfers = saved.map((attachment, index) =>
        makeTransferRecord({
          fileBoxItemId: nextItems[index]?.id,
          entryId,
          attachmentId: attachment.id,
          filename: attachment.filename,
          device: deviceProfile,
          status: 'queued',
          bytesTotal: files[index]?.size,
        })
      )
      setFileBoxItems((prev) => [...nextItems, ...prev])
      setTransferRecords((prev) => [...nextTransfers, ...prev])
    },
    [addAttachments, deviceProfile, localWorkspaceMode]
  )

  const attachFileBoxItem = useCallback(
    (itemId: string) => {
      const item = fileBoxItems.find((candidate) => candidate.id === itemId)
      if (!item?.entryId || !item.attachmentId) return
      const attachment = attachmentsStore.find((candidate) => candidate.id === item.attachmentId)
      const timestamp = new Date().toISOString()
      const block: Block = attachment?.type === 'image'
        ? { id: newId('b-filebox-'), type: 'image', attachmentId: item.attachmentId, caption: item.filename, updatedAt: timestamp, updatedBy: 'filebox' }
        : { id: newId('b-filebox-'), type: 'file', attachmentId: item.attachmentId, label: item.filename, updatedAt: timestamp, updatedBy: 'filebox' }

      setEntryDrafts((prev) => {
        const current = prev[item.entryId]
        if (!current) return prev
        return {
          ...prev,
          [item.entryId]: {
            ...current,
            content: [...current.content, block],
            linkedFiles: Array.from(new Set([...current.linkedFiles, item.attachmentId!])),
            lastEditedDatetime: timestamp,
          },
        }
      })
      setFileBoxItems((prev) =>
        prev.map((candidate) =>
          candidate.id === itemId ? { ...candidate, status: 'attached', updatedAt: timestamp } : candidate
        )
      )
      setTransferRecords((prev) =>
        prev.map((transfer) =>
          transfer.fileBoxItemId === itemId
            ? { ...transfer, status: 'attached', updatedAt: timestamp, completedAt: timestamp, bytesTransferred: transfer.bytesTotal }
            : transfer
        )
      )
      setChangeQueue((prev) => [
        {
          id: `chg-${timestamp}-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`,
          entryId: item.entryId,
          blocks: [block.id],
          status: 'pending',
          updatedAt: timestamp,
          attempts: 0,
        },
        ...prev,
      ])
    },
    [attachmentsStore, fileBoxItems]
  )

  const rejectFileBoxItem = useCallback((itemId: string) => {
    const timestamp = new Date().toISOString()
    setFileBoxItems((prev) =>
      prev.map((item) =>
        item.id === itemId ? { ...item, status: 'rejected', updatedAt: timestamp } : item
      )
    )
    setTransferRecords((prev) =>
      prev.map((transfer) =>
        transfer.fileBoxItemId === itemId ? { ...transfer, status: 'removed', updatedAt: timestamp } : transfer
      )
    )
  }, [])

  const prepareJournalCoreSnapshotForAccount = useCallback(async (
    account: GoogleAccountProfile | string,
    sourceSnapshot: JournalSnapshot
  ) => {
    const accountScope = typeof account === 'string' ? account : googleAccountStorageId(account)
    if (!accountScope) throw new Error('A local workspace or verified Google account is required before opening a notebook.')
    const repositories = await createJournalRepositories({ accountScope })
    const blobStore = new IndexedDbBlobStore(repositories)
    const preparedAttachments = await Promise.all(sourceSnapshot.attachments.map(async (attachment) => {
      if (attachment.cacheKey && await blobStore.has(attachment.cacheKey)) return attachment
      const cacheKey =
        attachment.cacheKey ||
        (attachment.cachedPath?.startsWith('idb://') ? attachment.cachedPath.replace('idb://', '') : '') ||
        (attachment.cachedPath?.startsWith('fs://') ? attachment.cachedPath.replace('fs://', '') : '') ||
        `attachment-${attachment.id}`
      const blob = await readAttachmentBlob(attachment, attachmentUrls, accountScope)
      if (!blob) return attachment
      try {
        await blobStore.put(cacheKey, blob)
        return { ...attachment, cacheKey }
      } catch (err) {
        console.warn('Unable to stage attachment blob for journal core', attachment.id, err)
        return attachment
      }
    }))
    return {
      repositories,
      blobStore,
      snapshot: {
        ...sourceSnapshot,
        attachments: preparedAttachments,
      },
    }
  }, [attachmentUrls])

  const prepareJournalCoreSnapshot = useCallback(async () => {
    const accountScope = googleAccountStorageId(driveConnection.connectedAccount) || journalAccountScope
    if (!accountScope) throw new Error('The local workspace is not ready yet.')
    return prepareJournalCoreSnapshotForAccount(accountScope, {
      entries: entryDrafts,
      attachments: attachmentsStore,
      fileBoxItems,
      transfers: transferRecords,
      conflicts: syncConflicts,
      tombstones,
      device: deviceProfile,
    })
  }, [
    attachmentsStore,
    deviceProfile,
    driveConnection.connectedAccount,
    entryDrafts,
    fileBoxItems,
    journalAccountScope,
    prepareJournalCoreSnapshotForAccount,
    syncConflicts,
    tombstones,
    transferRecords,
  ])

  const runGoogleDriveSync = useCallback(async (options: { silent?: boolean } = {}) => {
    if (localWorkspaceMode) return
    if (devDrivePreview) {
      setDriveConnection((prev) => ({
        ...createDevDrivePreviewConnection(prev),
        lastSyncAt: new Date().toISOString(),
      }))
      setDriveSyncSummary((prev) => ({
        pulledEntries: prev?.pulledEntries ?? 0,
        pushedEntries: prev?.pushedEntries ?? 0,
        pulledAttachments: prev?.pulledAttachments ?? 0,
        pushedAttachments: prev?.pushedAttachments ?? 0,
        uploadedBlobs: prev?.uploadedBlobs ?? 0,
        downloadedBlobs: prev?.downloadedBlobs ?? 0,
        pushedTombstones: prev?.pushedTombstones ?? 0,
        conflicts: prev?.conflicts ?? 0,
        syncedAt: new Date().toISOString(),
      }))
      return
    }
    const driveOAuthClient = resolveDriveClientId(driveConnection)
    if (!driveOAuthClient.clientId) {
      setDriveConnection((prev) => ({ ...prev, status: 'needs-auth', lastError: 'Google Drive sign-in is not configured for this build.' }))
      return
    }
    if (driveOAuthClient.preferredKind === 'web' && isUnsupportedEmbeddedGoogleOAuthHost()) {
      if (options.silent) return
      const appUrl = new URL(window.location.href)
      appUrl.searchParams.delete('embeddedOAuthWarning')
      appUrl.searchParams.delete('codexIab')
      setDriveConnection((prev) => ({
        ...prev,
        status: 'needs-auth',
        lastError: `Google sign-in cannot finish inside this embedded browser. Open ${appUrl.toString()} in Brave or Chrome, then connect Google Drive there.`,
      }))
      return
    }

    setDriveConnection((prev) => ({ ...prev, status: 'syncing', lastError: undefined }))
    try {
      logDriveSyncDebug('sync-start', { preferredKind: driveOAuthClient.preferredKind })
      const desktopClientSecret = driveOAuthClient.preferredKind === 'desktop'
        ? driveConnection.desktopClientSecret?.trim()
        : undefined
      const hasExistingDriveSession = Boolean(driveConnection.folderId || driveConnection.connectedAt || driveConnection.lastSyncAt)
      const preferredAuthPrompt = driveOAuthClient.preferredKind === 'web' && hasExistingDriveSession ? '' : 'consent'
      const makeProvider = (authPrompt = preferredAuthPrompt) => new GoogleDriveSyncProvider({
        clientId: driveOAuthClient.clientId,
        clientSecret: desktopClientSecret,
        folderName: driveConnection.folderName || DRIVE_ROOT_FOLDER,
        folderId: driveConnection.folderId,
        authPrompt,
      })
      let provider = makeProvider()
      let sessionAccount: GoogleAccountProfile | undefined
      try {
        const session = await provider.signIn()
        sessionAccount = session.account
      } catch (err) {
        if (options.silent && isInteractiveGoogleAuthError(err)) {
          setDriveConnection((prev) => ({
            ...prev,
            status: prev.folderId || prev.connectedAt ? 'ready' : 'needs-auth',
            lastError: undefined,
          }))
          return
        }
        if (preferredAuthPrompt === '' && !options.silent && isInteractiveGoogleAuthError(err)) {
          provider = makeProvider('consent')
          const session = await provider.signIn()
          sessionAccount = session.account
        } else {
          throw err
        }
      }
      logDriveSyncDebug('signed-in')
      const connectedScope = googleAccountStorageId(driveConnection.connectedAccount)
      const sessionScope = googleAccountStorageId(sessionAccount)
      if (!sessionAccount || !sessionScope) {
        throw new Error('Google sign-in did not return a verifiable account. Please sign in again.')
      }
      const connectedEmail = driveConnection.connectedAccount?.email.trim().toLowerCase()
      const sessionEmail = sessionAccount.email.trim().toLowerCase()
      const sameGoogleAccount = Boolean(
        (driveConnection.connectedAccount?.subject && sessionAccount.subject
          && driveConnection.connectedAccount.subject === sessionAccount.subject)
        || (connectedEmail && connectedEmail === sessionEmail)
      )
      if (connectedScope && sessionScope && connectedScope !== sessionScope && !sameGoogleAccount) {
        throw new Error('This notebook belongs to a different Google account. Sign out before connecting another account.')
      }
      const storageAccount: GoogleAccountProfile = {
        ...sessionAccount,
        storageScope: connectedScope || sessionScope,
      }
      let preparedCore: Awaited<ReturnType<typeof prepareJournalCoreSnapshot>>
      if (connectedScope) {
        preparedCore = await prepareJournalCoreSnapshot()
      } else {
        const fallback = readAccountJournalFallback(storageAccount, createDeviceProfile())
        const hydrated = await hydrateOrMigrateJournalSnapshot(fallback, {
          device: fallback.device ?? deviceProfile,
          accountScope: sessionScope,
        })
        preparedCore = await prepareJournalCoreSnapshotForAccount(storageAccount, hydrated.snapshot)
      }
      const { repositories, blobStore, snapshot } = preparedCore
      logDriveSyncDebug('snapshot-prepared', {
        entries: Object.keys(snapshot.entries).length,
        attachments: snapshot.attachments.length,
        fileBoxItems: snapshot.fileBoxItems.length,
        transfers: snapshot.transfers.length,
      })
      const store = await createIndexedDbJournalStore(deviceProfile, repositories)
      await store.saveSnapshot(snapshot)
      logDriveSyncDebug('snapshot-saved')
      const syncResult = await syncOnce({ provider, store, device: deviceProfile, blobStore, downloadRemoteBlobs: false })
      logDriveSyncDebug('sync-once-complete', syncResult)
      const workspace = await provider.ensureWorkspace()
      logDriveSyncDebug('workspace-ready', { folderId: workspace.id })
      const syncedSnapshot = await store.getSnapshot()
      const lastSyncAt = new Date().toISOString()
      const attachmentById = new Map(syncedSnapshot.attachments.map((attachment) => [attachment.id, attachment]))
      const syncedFileBoxItems = syncedSnapshot.fileBoxItems.map((item) => {
        const attachment = item.attachmentId ? attachmentById.get(item.attachmentId) : undefined
        if (!attachment?.driveFileId) return item
        const nextStatus = item.status === 'queued' || item.status === 'uploading' ? 'available' as const : item.status
        if (item.driveFileId === attachment.driveFileId && item.status === nextStatus) return item
        return {
          ...item,
          driveFileId: attachment.driveFileId,
          status: nextStatus,
          updatedAt: lastSyncAt,
        }
      })
      const syncedTransfers = syncedSnapshot.transfers.map((transfer) => {
        const attachment = transfer.attachmentId ? attachmentById.get(transfer.attachmentId) : undefined
        if (!attachment?.driveFileId) return transfer
        const nextStatus = transfer.status === 'queued' || transfer.status === 'uploading' ? 'available' as const : transfer.status
        if (transfer.driveFileId === attachment.driveFileId && transfer.status === nextStatus) return transfer
        return {
          ...transfer,
          driveFileId: attachment.driveFileId,
          status: nextStatus,
          updatedAt: lastSyncAt,
        }
      })

      setEntryDrafts(syncedSnapshot.entries)
      setAttachmentsStore(syncedSnapshot.attachments)
      setFileBoxItems(syncedFileBoxItems)
      setTransferRecords(syncedTransfers)
      setSyncConflicts(syncedSnapshot.conflicts)
      setTombstones(syncedSnapshot.tombstones)
      if (!connectedScope) {
        setProjects(readAccountScopedJson<Project[]>('labnote.projects', [], storageAccount))
        setExperiments(readAccountScopedJson<Experiment[]>('labnote.experiments', [], storageAccount))
        setProtocols(readAccountScopedJson<Protocol[]>('labnote.protocols', [], storageAccount))
        setProjectTagOptions(readAccountScopedJson<string[]>('labnote.projectTags', DEFAULT_PROJECT_TAGS, storageAccount))
        setExperimentTagOptions(readAccountScopedJson<string[]>('labnote.experimentTags', DEFAULT_EXPERIMENT_TAGS, storageAccount))
      }
      setDriveSyncSummary({ ...syncResult, syncedAt: lastSyncAt })
      setJournalCoreQueueCount(0)
      setJournalCoreStatus('ready')
      setJournalCoreError('')
      setDriveConnection((prev) => ({
        ...prev,
        storageMode: 'google-drive',
        folderId: workspace.id,
        connectedAccount: storageAccount,
        status: 'ready',
        connectedAt: prev.connectedAt ?? lastSyncAt,
        lastSyncAt,
        lastError: undefined,
      }))
      logDriveSyncDebug('sync-state-updated', { folderId: workspace.id })
    } catch (err) {
      logDriveSyncDebug('sync-error', err instanceof Error ? err.message : String(err))
      setDriveConnection((prev) => ({
        ...prev,
        status: 'error',
        lastError: err instanceof Error ? err.message : String(err),
      }))
    }
  }, [
    deviceProfile,
    devDrivePreview,
    driveConnection,
    localWorkspaceMode,
    prepareJournalCoreSnapshot,
    prepareJournalCoreSnapshotForAccount,
  ])

  const disconnectGoogleDrive = useCallback(async () => {
    const disconnectingAccount = driveConnection.connectedAccount
    const disconnectingScope = googleAccountStorageId(disconnectingAccount)
    if (disconnectingScope) {
      try {
        await persistJournalSnapshot(
          {
            entries: entryDrafts,
            attachments: attachmentsStore,
            fileBoxItems,
            transfers: transferRecords,
            conflicts: syncConflicts,
            tombstones,
            device: deviceProfile,
          },
          {
            accountScope: disconnectingScope,
            device: deviceProfile,
            lastSyncedAt: driveConnection.lastSyncAt,
          }
        )
      } catch (err) {
        console.warn('Unable to finish saving the current notebook before sign out', err)
      }
    }
    try {
      if (window.electronAPI?.disconnectGoogleDrive) {
        const driveOAuthClient = resolveDriveClientId(driveConnection)
        await window.electronAPI.disconnectGoogleDrive({ clientId: driveOAuthClient.clientId })
      }
    } catch (err) {
      console.warn('Unable to revoke desktop Google Drive credentials', err)
    }
    Object.values(attachmentUrls).forEach((url) => {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url)
    })
    setEntryDrafts({})
    setAttachmentsStore([])
    setFileBoxItems([])
    setTransferRecords([])
    setSyncConflicts([])
    setTombstones([])
    setProjects([])
    setExperiments([])
    setProtocols([])
    setProjectTagOptions(DEFAULT_PROJECT_TAGS)
    setExperimentTagOptions(DEFAULT_EXPERIMENT_TAGS)
    setSelectedEntryId('')
    setSelectedProtocolId('')
    setOpenEntryIds([])
    setAttachmentUrls({})
    setChangeQueue([])
    setJournalCoreStatus('loading')
    setJournalCoreQueueCount(0)
    setJournalCoreError('')
    journalCoreHydratedRef.current = false
    setDriveSyncSummary(null)
    setDriveConnection((prev) => ({
      ...prev,
      storageMode: 'local-only',
      folderId: undefined,
      connectedAccount: undefined,
      connectedAt: undefined,
      lastSyncAt: undefined,
      status: 'disconnected',
      lastError: undefined,
    }))
  }, [
    attachmentUrls,
    attachmentsStore,
    deviceProfile,
    driveConnection,
    entryDrafts,
    fileBoxItems,
    syncConflicts,
    tombstones,
    transferRecords,
  ])

  useEffect(() => {
    if (devDrivePreview) return
    const hasReadyDriveWorkspace = Boolean(driveConnection.folderId && driveConnection.connectedAccount)
    if (!hasReadyDriveWorkspace) return
    if (!browserOnline || journalCoreStatus === 'loading' || driveConnection.status === 'syncing') return
    if (!resolveDriveClientId(driveConnection).clientId) return

    const runAutoSync = () => {
      if (autoDriveSyncInFlightRef.current) return
      autoDriveSyncInFlightRef.current = true
      void runGoogleDriveSync({ silent: true }).finally(() => {
        autoDriveSyncInFlightRef.current = false
      })
    }

    const startupTimer = autoDriveSyncStartupAttemptedRef.current
      ? undefined
      : window.setTimeout(() => {
          autoDriveSyncStartupAttemptedRef.current = true
          runAutoSync()
        }, 1200)
    if (!autoDriveSyncStartupAttemptedRef.current) autoDriveSyncStartupAttemptedRef.current = true
    const interval = window.setInterval(runAutoSync, 5 * 60 * 1000)

    return () => {
      if (startupTimer) window.clearTimeout(startupTimer)
      window.clearInterval(interval)
    }
  }, [
    browserOnline,
    driveConnection,
    devDrivePreview,
    journalCoreStatus,
    runGoogleDriveSync,
  ])

  const downloadAttachmentFromDrive = useCallback(
    async (attachmentId: string) => {
      if (localWorkspaceMode) return null
      const attachment = attachmentsStore.find((candidate) => candidate.id === attachmentId)
      if (!attachment) return null

      const driveOAuthClient = resolveDriveClientId(driveConnection)
      if (!driveOAuthClient.clientId) {
        setDriveConnection((prev) => ({
          ...prev,
          status: 'needs-auth',
          lastError: 'Google Drive sign-in is not configured for this build.',
        }))
        return null
      }

      const startedAt = new Date().toISOString()
      setAttachmentsStore((prev) =>
        prev.map((candidate) =>
          candidate.id === attachmentId ? { ...candidate, syncStatus: 'syncing', updatedAt: startedAt } : candidate
        )
      )

      try {
        const hasExistingDriveSession = Boolean(driveConnection.folderId || driveConnection.connectedAt || driveConnection.lastSyncAt)
        const preferredAuthPrompt = driveOAuthClient.preferredKind === 'web' && hasExistingDriveSession ? '' : 'consent'
        const makeProvider = (authPrompt = preferredAuthPrompt) => new GoogleDriveSyncProvider({
          clientId: driveOAuthClient.clientId,
          clientSecret: driveOAuthClient.preferredKind === 'desktop' ? driveConnection.desktopClientSecret?.trim() : undefined,
          folderName: driveConnection.folderName || DRIVE_ROOT_FOLDER,
          folderId: driveConnection.folderId,
          authPrompt,
        })
        let provider = makeProvider()
        try {
          await provider.signIn()
        } catch (err) {
          if (preferredAuthPrompt === '' && isInteractiveGoogleAuthError(err)) {
            provider = makeProvider('consent')
            await provider.signIn()
          } else {
            throw err
          }
        }
        const workspace = await provider.ensureWorkspace()
        const repositories = await createJournalRepositories(journalRepositoryOptions)
        const blobStore = new IndexedDbBlobStore(repositories)
        const result = await downloadAttachmentBlob({
          attachment,
          entries: entryDrafts,
          provider,
          blobStore,
        })

        if (!result.attachment.cacheKey) {
          throw new Error('Drive metadata exists, but the attachment blob was not found in the Drive folder.')
        }

        const updatedAt = new Date().toISOString()
        const nextAttachment = { ...result.attachment, syncStatus: 'synced' as const, updatedAt }
        setAttachmentsStore((prev) =>
          prev.map((candidate) => (candidate.id === attachmentId ? nextAttachment : candidate))
        )
        setFileBoxItems((prev) =>
          prev.map((item) =>
            item.attachmentId === attachmentId
              ? { ...item, driveFileId: nextAttachment.driveFileId ?? item.driveFileId, status: item.status === 'failed' ? 'available' : item.status, updatedAt }
              : item
          )
        )
        setTransferRecords((prev) =>
          prev.map((transfer) =>
            transfer.attachmentId === attachmentId
              ? { ...transfer, driveFileId: nextAttachment.driveFileId ?? transfer.driveFileId, status: transfer.status === 'failed' ? 'available' : transfer.status, updatedAt }
              : transfer
          )
        )
        setDriveConnection((prev) => ({
          ...prev,
          folderId: workspace.id,
          status: 'ready',
          lastError: undefined,
        }))
        return nextAttachment
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setAttachmentsStore((prev) =>
          prev.map((candidate) =>
            candidate.id === attachmentId ? { ...candidate, syncStatus: 'failed', updatedAt: new Date().toISOString() } : candidate
          )
        )
        setDriveConnection((prev) => ({ ...prev, status: 'error', lastError: message }))
        return null
      }
    },
    [attachmentsStore, driveConnection, entryDrafts, journalRepositoryOptions, localWorkspaceMode]
  )

  const openAttachment = useCallback(
    async (attachmentId: string) => {
      const existing = attachmentsStore.find((candidate) => candidate.id === attachmentId)
      if (localWorkspaceMode && existing?.offlineUnavailable) return
      const attachment = existing && (await readAttachmentBlob(existing, attachmentUrls, journalAccountScope || undefined))
        ? existing
        : localWorkspaceMode ? null : await downloadAttachmentFromDrive(attachmentId)
      if (!attachment) return

      const blob = await readAttachmentBlob(attachment, attachmentUrls, journalAccountScope || undefined)
      if (!blob) return
      const url = URL.createObjectURL(blob)
      if (attachment.type === 'image' || (attachment.contentType || '').startsWith('image')) {
        window.open(url, '_blank', 'noopener,noreferrer')
        window.setTimeout(() => URL.revokeObjectURL(url), 15_000)
        return
      }
      downloadBlob(attachment.filename, blob)
      window.setTimeout(() => URL.revokeObjectURL(url), 500)
    },
    [attachmentUrls, attachmentsStore, downloadAttachmentFromDrive, journalAccountScope, localWorkspaceMode]
  )

  const removeLocalAttachmentCopy = useCallback(
    async (attachmentId: string) => {
      const attachment = attachmentsStore.find((candidate) => candidate.id === attachmentId)
      if (!attachment) return
      try {
        if (attachment.cacheKey) {
          const repositories = await createJournalRepositories(journalRepositoryOptions)
          const blobStore = new IndexedDbBlobStore(repositories)
          await blobStore.delete(attachment.cacheKey)
        }
        if (attachment.cachedPath?.startsWith('idb://')) {
          const deleteCopy = localWorkspaceMode ? deleteCachedFileFromScope : deleteCachedFile
          await deleteCopy(attachment.cachedPath.replace('idb://', ''), journalAccountScope || undefined)
        }
        if (!localWorkspaceMode && attachment.cachedPath?.startsWith('fs://')) {
          const handle = await restoreCacheHandle()
          if (handle?.removeEntry) {
            await handle.removeEntry(attachment.cachedPath.replace('fs://', ''))
          }
        }
      } catch (err) {
        console.warn('Unable to remove local attachment copy', err)
      }

      setAttachmentsStore((prev) =>
        prev.map((candidate) =>
          candidate.id === attachmentId
            ? {
                ...candidate,
                cacheKey: undefined,
                cachedPath: undefined,
                thumbnail: undefined,
                syncStatus: candidate.driveFileId ? 'remote-available' : 'local',
                updatedAt: new Date().toISOString(),
              }
            : candidate
        )
      )
      setAttachmentUrls((prev) => {
        const next = { ...prev }
        const url = next[attachmentId]
        delete next[attachmentId]
        if (url) URL.revokeObjectURL(url)
        return next
      })
    },
    [attachmentsStore, journalAccountScope, journalRepositoryOptions, localWorkspaceMode]
  )

  const previewCachedNotebooks = useCallback(async () => {
    setCachedSourceStatus('Checking saved notebook copies on this device…')
    try {
      const sources = await readCachedNotebookSources(window.localStorage)
      setCachedNotebookSources(sources)
      setSelectedCachedSourceId((current) => sources.some((source) => source.id === current) ? current : sources[0]?.id ?? '')
      setCachedSourcesLoaded(true)
      setCachedSourceStatus(sources.length
        ? `Found ${sources.length} saved notebook ${sources.length === 1 ? 'copy' : 'copies'}. Previewing did not change them.`
        : 'No previous cached notes were found on this device.')
    } catch (error) {
      setCachedSourcesLoaded(true)
      setCachedSourceStatus(error instanceof Error ? error.message : 'Unable to read saved notebook copies.')
    }
  }, [])

  const copyCachedNotebook = useCallback(async (sourceId: string) => {
    const source = cachedNotebookSources.find((candidate) => candidate.id === sourceId)
    if (!source) return
    setCachedSourceStatus('Copying notes and available attachments into this local notebook…')

    const entryIds = new Map<string, string>()
    Object.entries(source.snapshot.entries).forEach(([key, entry]) => {
      const copiedId = newId('entry-copy-')
      entryIds.set(key, copiedId)
      entryIds.set(entry.id, copiedId)
    })
    const projectIds = new Map(source.projects.map((project) => [project.id, newId('project-copy-')]))
    const experimentIds = new Map(source.experiments.map((experiment) => [experiment.id, newId('experiment-copy-')]))
    const protocolIds = new Map(source.protocols.map((protocol) => [protocol.id, newId('protocol-copy-')]))
    const attachmentIds = new Map(source.snapshot.attachments.map((attachment) => [attachment.id, newId('attachment-copy-')]))
    let copiedBlobs = 0
    let unavailableBlobs = 0

    const copiedAttachments: Array<Attachment | null> = await Promise.all(source.snapshot.attachments.map(async (attachment): Promise<Attachment | null> => {
      const id = attachmentIds.get(attachment.id) as string
      const entryId = entryIds.get(attachment.entryId)
      if (!entryId) return null
      const blob = await readCachedAttachmentBlob(attachment, source.accountScope).catch(() => null)
      let cacheKey: string | undefined
      if (blob) {
        try {
          cacheKey = `attachment-${id}`
          await writeAttachmentBlobToJournalCore(cacheKey, blob, LOCAL_WORKSPACE_SCOPE)
          copiedBlobs += 1
        } catch {
          cacheKey = undefined
        }
      }
      if (!cacheKey) unavailableBlobs += 1
      const copy: Attachment = {
        ...attachment,
        id,
        entryId,
        storagePath: cacheKey ? `local://${safeFileName(attachment.filename)}` : `unavailable://${safeFileName(attachment.filename)}`,
        cachedPath: undefined,
        cacheKey,
        thumbnail: undefined,
        driveFileId: undefined,
        offlineUnavailable: !cacheKey,
        syncStatus: 'local' as const,
      }
      return copy
    }))

    const attachmentCopies = copiedAttachments.filter((attachment): attachment is Attachment => attachment !== null)
    const copiedEntries = Object.fromEntries(Object.entries(source.snapshot.entries).map(([key, entry]) => {
      const id = entryIds.get(key) as string
      const content = entry.content.map((block) => {
        if (block.type !== 'image' && block.type !== 'file') return block
        return { ...block, attachmentId: attachmentIds.get(block.attachmentId) ?? block.attachmentId }
      })
      return [id, {
        ...entry,
        id,
        projectId: entry.projectId ? projectIds.get(entry.projectId) ?? entry.projectId : undefined,
        experimentId: entry.experimentId ? experimentIds.get(entry.experimentId) ?? entry.experimentId : undefined,
        linkedFiles: entry.linkedFiles.map((attachmentId) => attachmentIds.get(attachmentId) ?? attachmentId),
        content,
      }]
    }))
    const copiedProjects = source.projects.map((project) => ({ ...project, id: projectIds.get(project.id) as string }))
    const copiedExperiments = source.experiments.map((experiment) => ({
      ...experiment,
      id: experimentIds.get(experiment.id) as string,
      projectId: projectIds.get(experiment.projectId) ?? experiment.projectId,
    }))
    const copiedProtocols = source.protocols.map((protocol) => ({ ...protocol, id: protocolIds.get(protocol.id) as string }))

    setProjects((current) => [...copiedProjects, ...current])
    setExperiments((current) => [...copiedExperiments, ...current])
    setProtocols((current) => [...copiedProtocols, ...current])
    if (copiedProtocols[0]) setSelectedProtocolId(copiedProtocols[0].id)
    setAttachmentsStore((current) => [...attachmentCopies, ...current])
    setEntryDrafts((current) => ({ ...copiedEntries, ...current }))
    const firstCopiedEntry = Object.values(copiedEntries).sort((a, b) => entrySortTimestamp(b) - entrySortTimestamp(a))[0]
    if (firstCopiedEntry) {
      setSelectedEntryId(firstCopiedEntry.id)
      setOpenEntryIds((current) => [firstCopiedEntry.id, ...current.filter((id) => id !== firstCopiedEntry.id)].slice(0, 5))
      setActivePane('entries')
    }
    const copiedNoteCount = Object.keys(copiedEntries).length
    setCachedSourceStatus(`Copied ${copiedNoteCount} note${copiedNoteCount === 1 ? '' : 's'} and ${copiedBlobs} attachment files. ${unavailableBlobs ? `${unavailableBlobs} attachment${unavailableBlobs === 1 ? '' : 's'} could not be found offline and are flagged in the notes.` : 'The saved source was left unchanged.'}`)
  }, [cachedNotebookSources])

  const exportLocalBackup = useCallback(async () => {
    setBackupStatus(null)
    try {
      const { repositories, blobStore, snapshot } = await prepareJournalCoreSnapshot()
      const store = await createIndexedDbJournalStore(deviceProfile, repositories)
      await store.saveSnapshot(snapshot)
      const backup = await createJournalBackup(snapshot, blobStore)
      const timestamp = backup.exportedAt.replace(/[:.]/g, '-')
      downloadBlob(
        `easylab-lab-notebook-backup-${timestamp}.json`,
        new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' })
      )
      setBackupStatus({
        ok: true,
        message: `Backup exported with ${Object.keys(snapshot.entries).length} entries, ${snapshot.attachments.length} attachments, and ${backup.blobs.length} cached blobs.`,
      })
    } catch (err) {
      setBackupStatus({ ok: false, message: err instanceof Error ? err.message : String(err) })
    }
  }, [deviceProfile, prepareJournalCoreSnapshot])

  const importLocalBackup = useCallback(async (file: File) => {
    setBackupStatus(null)
    try {
      const backup = parseJournalBackup(JSON.parse(await file.text()))
      const repositories = await createJournalRepositories(journalRepositoryOptions)
      const blobStore = new IndexedDbBlobStore(repositories)
      const store = await createIndexedDbJournalStore(deviceProfile, repositories)
      const result = await restoreJournalBackup({
        backup,
        store,
        blobStore,
        device: deviceProfile,
        localWorkspace: localWorkspaceMode,
      })
      const restored = await store.getSnapshot()
      const normalizedEntries = Object.fromEntries(
        Object.entries(restored.entries).map(([id, entry]) => [id, normalizeEntryForLoad(entry)])
      )

      setEntryDrafts(normalizedEntries)
      setAttachmentsStore(restored.attachments)
      setFileBoxItems(restored.fileBoxItems)
      setTransferRecords(restored.transfers)
      setSyncConflicts(restored.conflicts)
      setTombstones(restored.tombstones)
      setJournalCoreStatus('ready')
      setJournalCoreSource('indexeddb')
      setJournalCoreQueueCount(0)
      setJournalCoreError('')
      setBackupStatus({
        ok: true,
        message: `Backup restored from ${new Date(backup.exportedAt).toLocaleString()}.`,
        result,
      })

      const preferredEntry =
        Object.values(normalizedEntries).find((entry) => entry.dateBucket === todaySeed)?.id ||
        Object.values(normalizedEntries).sort((a, b) => entrySortTimestamp(b) - entrySortTimestamp(a))[0]?.id
      if (preferredEntry) {
        setSelectedEntryId(preferredEntry)
        setOpenEntryIds([preferredEntry])
      }
    } catch (err) {
      setBackupStatus({ ok: false, message: err instanceof Error ? err.message : String(err) })
    }
  }, [deviceProfile, journalRepositoryOptions, localWorkspaceMode, todaySeed])

  const resolveSyncConflict = useCallback(async (conflictId: string, action: ConflictResolutionAction) => {
    try {
      const { repositories, snapshot } = await prepareJournalCoreSnapshot()
      const store = await createIndexedDbJournalStore(deviceProfile, repositories)
      await store.saveSnapshot(snapshot)
      const result = await resolveStoredSyncConflict({
        store,
        device: deviceProfile,
        conflictId,
        resolution: action,
      })
      const normalizedEntries = Object.fromEntries(
        Object.entries(result.snapshot.entries).map(([id, entry]) => [id, normalizeEntryForLoad(entry)])
      )

      setEntryDrafts(normalizedEntries)
      setAttachmentsStore(result.snapshot.attachments)
      setFileBoxItems(result.snapshot.fileBoxItems)
      setTransferRecords(result.snapshot.transfers)
      setSyncConflicts(result.snapshot.conflicts)
      setTombstones(result.snapshot.tombstones)
      setJournalCoreQueueCount((prev) => prev + 1)
      setJournalCoreStatus('ready')
      setJournalCoreError('')

      const preferredEntryId = result.copiedEntityId && normalizedEntries[result.copiedEntityId]
        ? result.copiedEntityId
        : result.conflict.entityKind === 'entry' && normalizedEntries[result.conflict.entityId]
          ? result.conflict.entityId
          : undefined
      if (preferredEntryId) {
        setSelectedEntryId(preferredEntryId)
        setOpenEntryIds((prev) => [preferredEntryId, ...prev.filter((id) => id !== preferredEntryId)].slice(0, 5))
      }
    } catch (err) {
      setJournalCoreStatus('error')
      setJournalCoreError(err instanceof Error ? err.message : String(err))
    }
  }, [deviceProfile, prepareJournalCoreSnapshot])

  const addFileDestination = useCallback((entryId: string, val: { path: string; label?: string }): Attachment => {
    const rawPath = val.path.trim()
    if (!rawPath) {
      throw new Error('Path is required.')
    }

    const syncRoot = normalizeSyncRoot(masterSyncPath)
    const storagePath = resolveRelativePath(syncRoot, rawPath)
    const filename = rawPath.split(/[\\/]/).filter(Boolean).pop() ?? val.label ?? 'file'
    const id = `att-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`
    const att: Attachment = {
      id,
      entryId,
      type: 'raw',
      filename: filename.trim() || 'file',
      filesize: '-',
      storagePath,
    }

    setAttachmentsStore((prev) => [att, ...prev])
    setEntryDrafts((prev) => {
      const current = prev[entryId]
      if (!current) return prev
      const updatedLinked = Array.from(new Set([...current.linkedFiles, att.id]))
      return {
        ...prev,
        [entryId]: {
          ...current,
          linkedFiles: updatedLinked,
          lastEditedDatetime: new Date().toISOString(),
        },
      }
    })

    return att
  }, [masterSyncPath])

  const autoSaveEntryBundle = useCallback(
    async (entryId: string, content: Block[]) => {
      const current = entryDrafts[entryId]
      if (!current) return

      const entry: Entry = {
        ...current,
        content,
        lastEditedDatetime: new Date().toISOString(),
      }

      if (localWorkspaceMode) {
        await persistJournalSnapshot(
          { entries: { ...entryDrafts, [entryId]: entry }, attachments: attachmentsStore, fileBoxItems, transfers: transferRecords, conflicts: syncConflicts, tombstones, device: deviceProfile },
          { device: deviceProfile, accountScope: LOCAL_WORKSPACE_SCOPE }
        )
        return
      }

      const entryAttachments = attachmentsStore.filter((a) => a.entryId === entryId)
      const attachmentsById = Object.fromEntries(entryAttachments.map((a) => [a.id, a]))
      const project = entry.projectId ? projects.find((p) => p.id === entry.projectId) : undefined
      const experiment = entry.experimentId ? experiments.find((e) => e.id === entry.experimentId) : undefined

      const attachmentExportNameById: Record<string, string> = {}
      const attachmentExportPathById: Record<string, string> = {}
      entryAttachments.forEach((att) => {
        const name = attachmentExportName(att)
        attachmentExportNameById[att.id] = name
        if (att.type === 'raw') {
          attachmentExportPathById[att.id] = att.storagePath
        } else {
          attachmentExportPathById[att.id] = `attachments/${name}`
        }
      })

      const markdown = buildEntryMarkdown(entry, project, experiment, attachmentsById, attachmentExportPathById)
      const pdfBytes = await buildEntryPdf(entry, project, experiment, attachmentsById)

      const cacheDir = await getWritableCacheDir()
      if (!cacheDir) {
        if (sharedApiAvailable) return
        downloadBlob(
          `${entryBundleFileBase(entry)}.md`,
          new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
        )
        return
      }

      const bundleFolder = entryBundleFolderName(entry)
      const entryDir = await cacheDir.getDirectoryHandle(bundleFolder, { create: true })
      const attachmentsDir = await entryDir.getDirectoryHandle('attachments', { create: true })

      await writeBlobToDir(entryDir, 'entry.md', new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
      await writeBlobToDir(entryDir, 'entry.pdf', pdfBytesToBlob(pdfBytes))

      for (const att of entryAttachments) {
        if (att.type === 'raw') continue
        const blob = await readAttachmentBlob(att, attachmentUrls, journalAccountScope || undefined)
        if (!blob) continue
        const name = attachmentExportNameById[att.id]
        await writeBlobToDir(attachmentsDir, name, blob)
      }
    },
    [attachmentsStore, attachmentUrls, deviceProfile, entryDrafts, experiments, fileBoxItems, journalAccountScope, localWorkspaceMode, projects, sharedApiAvailable, syncConflicts, tombstones, transferRecords]
  )

  // Hydrate cached attachment thumbnails/URLs from IndexedDB and fs handles
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      const urlMap: Record<string, string> = {}
      const fsDir = localWorkspaceMode ? null : await restoreCacheHandle()
      const fsDirWithPerm = fsDir ? (fsDir as FsDirectoryWithPerm) : null
      const fsCanRead =
        !fsDirWithPerm?.queryPermission
          ? !!fsDir
          : (await fsDirWithPerm.queryPermission({ mode: 'read' })) === 'granted'
      let journalBlobStore: IndexedDbBlobStore | null = null

      for (const att of attachmentsStore) {
        if (att.cachedPath?.startsWith('idb://')) {
          const key = att.cachedPath.replace('idb://', '')
          try {
            const blob = localWorkspaceMode
              ? await getCachedFileReadonly(key, journalAccountScope)
              : await getCachedFile(key, journalAccountScope || undefined)
            if (blob) {
              urlMap[att.id] = URL.createObjectURL(blob)
            }
          } catch (err) {
            console.warn('Unable to load cached file', att.id, err)
          }
        } else if (!localWorkspaceMode && att.cachedPath?.startsWith('fs://')) {
          const name = att.cachedPath.replace('fs://', '')
          if (fsDir && fsCanRead) {
            try {
              const handle = await fsDir.getFileHandle(name)
              const blob = await handle.getFile()
              urlMap[att.id] = URL.createObjectURL(blob)
            } catch (err) {
              console.warn('Unable to read filesystem cached file', att.id, err)
              if (att.thumbnail) urlMap[att.id] = att.thumbnail
            }
          } else if (att.thumbnail) {
            urlMap[att.id] = att.thumbnail
          }
        } else if (att.thumbnail) {
          urlMap[att.id] = att.thumbnail
        }

        if (!urlMap[att.id] && att.cacheKey) {
          try {
            if (!journalBlobStore) {
              journalBlobStore = new IndexedDbBlobStore(await createJournalRepositories(journalRepositoryOptions))
            }
            const blob = await journalBlobStore.get(att.cacheKey)
            if (blob) urlMap[att.id] = URL.createObjectURL(blob)
          } catch (err) {
            console.warn('Unable to load journal blob cache', att.id, err)
          }
        }

        if (!urlMap[att.id] && att.thumbnail) {
          urlMap[att.id] = att.thumbnail
        }
      }
      if (!cancelled) {
        setAttachmentUrls(urlMap)
      }
    }
    load()
    return () => {
      cancelled = true
      Object.values(attachmentUrls).forEach((url) => URL.revokeObjectURL(url))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachmentsStore, localWorkspaceMode, journalAccountScope, journalRepositoryOptions])

  const exportExperiment = useCallback(
    async (experimentId: string, format: 'markdown' | 'pdf') => {
      const experiment = experiments.find((ex) => ex.id === experimentId)
      if (!experiment) {
        window.alert('Experiment not found.')
        return
      }
      const project = projects.find((p) => p.id === experiment.projectId)
      const entries = entryList
        .filter((e) => e.experimentId === experimentId)
        .sort((a, b) => a.createdDatetime.localeCompare(b.createdDatetime))

      const entryIds = new Set(entries.map((e) => e.id))
      const attachments = attachmentsStore.filter((a) => entryIds.has(a.entryId))
      const attachmentsById = Object.fromEntries(attachments.map((a) => [a.id, a]))

      if (format === 'pdf') {
        const html = `
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${safeFileName(experiment.title)}</title>
    <style>
      :root { color-scheme: light; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        color: #142620;
        background:
          linear-gradient(rgba(32, 48, 42, 0.035) 1px, transparent 1px),
          linear-gradient(90deg, rgba(32, 48, 42, 0.035) 1px, transparent 1px),
          #f4efe5;
        background-size: 20px 20px;
        font-family: "IBM Plex Sans", Inter, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif;
      }
      .document { max-width: 1040px; margin: 24px auto; padding: 0 24px 48px; }
      header {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 18px;
        padding: 20px 22px;
        margin-bottom: 18px;
        border: 1px solid rgba(32, 48, 42, 0.12);
        border-radius: 14px;
        background: rgba(255, 252, 245, 0.94);
        box-shadow: 0 16px 44px rgba(20, 38, 32, 0.08);
      }
      h1 { margin: 0; font-size: 26px; line-height: 1.1; letter-spacing: 0; }
      h2 { margin: 0 0 8px; font-size: 19px; line-height: 1.2; }
      h3 { margin: 16px 0 8px; font-size: 14px; color: #405049; text-transform: uppercase; letter-spacing: 0.04em; }
      p { line-height: 1.58; }
      .meta { color: #68736d; font-size: 12px; font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Consolas, monospace; }
      .entry {
        margin-top: 14px;
        padding: 20px 22px;
        border: 1px solid rgba(32, 48, 42, 0.12);
        border-radius: 14px;
        background: rgba(255, 252, 245, 0.92);
      }
      blockquote { border-left: 3px solid #075c49; padding: 10px 12px; margin: 12px 0; background: rgba(7, 92, 73, 0.08); }
      ul.checklist { list-style: none; padding-left: 0; }
      ul.checklist li { margin: 7px 0; }
      .cb { display: inline-block; width: 22px; color: #075c49; }
      ul.symbol-list { list-style: none; padding-left: 0; }
      ul.symbol-list li { margin: 7px 0; display: flex; gap: 8px; }
      ul.symbol-list .symbol { width: 18px; display: inline-block; text-align: center; font-weight: 700; color: #075c49; }
      figure { margin: 14px 0; }
      figure img { max-width: 100%; border-radius: 10px; border: 1px solid rgba(32, 48, 42, 0.16); }
      figcaption { font-size: 12px; color: #68736d; margin-top: 6px; }
      table { border-collapse: separate; border-spacing: 0; width: 100%; overflow: hidden; border: 1px solid rgba(32, 48, 42, 0.14); border-radius: 10px; }
      th, td { border-right: 1px solid rgba(32, 48, 42, 0.12); border-bottom: 1px solid rgba(32, 48, 42, 0.12); padding: 9px 10px; font-size: 12px; text-align: left; }
      th:last-child, td:last-child { border-right: 0; }
      tr:last-child td { border-bottom: 0; }
      th { background: rgba(7, 92, 73, 0.08); font-weight: 700; }
      .caption { font-size: 12px; color: #68736d; margin-top: 6px; }
      .toolbar { margin-top: 0; }
      .toolbar button { border-radius: 999px; border: 1px solid rgba(7, 92, 73, 0.28); background: #075c49; color: #fff; padding: 9px 14px; cursor: pointer; font-weight: 700; }
      @media print {
        body { margin: 0.5in; background: #fff; }
        .document { max-width: none; margin: 0; padding: 0; }
        header, .entry { box-shadow: none; background: #fff; }
        .toolbar { display: none; }
      }
    </style>
  </head>
  <body>
    <main class="document">
    <header>
      <div>
        <h1>${experiment.title}</h1>
        <div class="meta">
          ${project ? `Project: ${project.title} - ` : ''}
          ${experiment.protocolRef ? `Protocol: ${experiment.protocolRef} - ` : ''}
          Exported: ${new Date().toLocaleString()}
        </div>
      </div>
      <div class="toolbar">
        <button onclick="window.print()">Print / Save to PDF</button>
      </div>
    </header>

    ${entries
      .map(
        (e) => `
      <section class="entry">
        <h2>${e.title}</h2>
        <div class="meta">Created ${new Date(e.createdDatetime).toLocaleString()} - Last edited ${new Date(e.lastEditedDatetime).toLocaleString()}</div>
        ${blocksToHtml(e.content, attachmentsById, attachmentUrls)}
      </section>
    `
      )
      .join('\n')}
    </main>
  </body>
</html>
        `.trim()

        const blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
        const win = window.open(blobUrl, '_blank', 'noopener,noreferrer')
        if (!win) {
          URL.revokeObjectURL(blobUrl)
          window.alert('Pop-up blocked. Allow pop-ups to export PDF.')
          return
        }
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 15_000)
        return
      }

      const exportedAt = new Date().toISOString()
      const dateBucket = exportedAt.slice(0, 10)
      const folderName = safeFileName(`labnote_${dateBucket}_${experiment.title}`)
      const exportMdName = safeFileName(`${experiment.title}.md`)

      const attachmentExportNameById: Record<string, string> = {}
      attachments.forEach((a) => {
        const base = safeFileName(a.filename)
        attachmentExportNameById[a.id] = `${a.id}-${base}`
      })

      const attachmentExportPathById: Record<string, string> = Object.fromEntries(
        Object.entries(attachmentExportNameById).map(([id, name]) => [id, `attachments/${name}`])
      )

      const content = [
        `# ${experiment.title}`,
        '',
        project ? `- Project: ${project.title}` : '',
        experiment.protocolRef ? `- Protocol: ${experiment.protocolRef}` : '',
        `- Exported: ${exportedAt}`,
        '',
        ...entries.flatMap((e) => {
          const header = `## ${e.title}`
          const meta = `Created ${dateOnly.format(new Date(e.createdDatetime))} - Last edited ${dateOnly.format(new Date(e.lastEditedDatetime))}`
          const md = blocksToMarkdown(e.content, attachmentsById, attachmentExportPathById)
          return [header, meta, '', md, '']
        }),
      ]
        .filter(Boolean)
        .join('\n')

      const manifest = {
        exportedAt,
        scope: {
          type: 'experiment',
          experimentId: experiment.id,
          experimentTitle: experiment.title,
          projectId: project?.id ?? null,
          projectTitle: project?.title ?? null,
        },
        entries: entries.map((e) => ({
          id: e.id,
          title: e.title,
          dateBucket: e.dateBucket,
          createdDatetime: e.createdDatetime,
          lastEditedDatetime: e.lastEditedDatetime,
          tags: e.tags,
          projectTags: e.projectTags ?? [],
          experimentTags: e.experimentTags ?? [],
          linkedFiles: e.linkedFiles,
        })),
        attachments: attachments.map((a) => ({
          id: a.id,
          entryId: a.entryId,
          type: a.type,
          filename: a.filename,
          filesize: a.filesize,
          storagePath: a.storagePath,
          cachedPath: a.cachedPath ?? null,
          pinnedOffline: !!a.pinnedOffline,
          tag: a.tag ?? null,
          sampleId: a.sampleId ?? null,
          exportPath: attachmentExportPathById[a.id] ?? null,
        })),
      }

      const picker = (window as unknown as DirectoryPickerWindow).showDirectoryPicker
      if (typeof picker !== 'function') {
        downloadBlob(exportMdName, new Blob([content], { type: 'text/markdown;charset=utf-8' }))
        downloadBlob('manifest.json', new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }))
        window.alert('Downloaded Markdown + manifest. For a folder bundle, use Chrome/Edge desktop.')
        return
      }

      const readAttachmentBlob = async (att: Attachment): Promise<Blob | null> => {
        const url = attachmentUrls[att.id] ?? att.thumbnail
        if (att.cachedPath?.startsWith('idb://')) {
          const key = att.cachedPath.replace('idb://', '')
          try {
            return (localWorkspaceMode
              ? await getCachedFileReadonly(key, journalAccountScope)
              : await getCachedFile(key, journalAccountScope || undefined)) ?? null
          } catch {
            return null
          }
        }

        if (!localWorkspaceMode && att.cachedPath?.startsWith('fs://')) {
	          const name = att.cachedPath.replace('fs://', '')
	          const dir = await restoreCacheHandle()
	          if (!dir) return null
	          try {
	            const dirWithPerm = dir as FsDirectoryWithPerm
	            const permFn = dirWithPerm.queryPermission
	            const reqFn = dirWithPerm.requestPermission
	            if (permFn) {
	              const perm = await permFn({ mode: 'read' })
	              if (perm !== 'granted' && reqFn) {
	                const req = await reqFn({ mode: 'read' })
	                if (req !== 'granted') return null
	              }
	            }
	            const handle = await dir.getFileHandle(name)
	            return await handle.getFile()
	          } catch {
	            return null
	          }
	        }

        if (url) {
          if (localWorkspaceMode && !url.startsWith('blob:') && !url.startsWith('data:')) return null
          try {
            const res = await fetch(url)
            if (!res.ok) return null
            return await res.blob()
          } catch {
            return null
          }
        }

        return null
      }

	      try {
	        const root = await picker({ mode: 'readwrite', id: 'labnote-export' })
	        const dir = await root.getDirectoryHandle(folderName, { create: true })

	        const writeText = async (targetDir: FileSystemDirectoryHandle, name: string, text: string) => {
	          const handle = await targetDir.getFileHandle(name, { create: true })
	          const writable = await handle.createWritable()
	          await writable.write(new Blob([text], { type: 'text/plain;charset=utf-8' }))
	          await writable.close()
	        }

	        const ensureDir = async (targetDir: FileSystemDirectoryHandle, name: string) =>
	          await targetDir.getDirectoryHandle(name, { create: true })

        await writeText(dir, exportMdName, content)
        await writeText(dir, 'manifest.json', JSON.stringify(manifest, null, 2))

        const entriesDir = await ensureDir(dir, 'entries')
        for (const e of entries) {
          const entryMd = [
            `# ${e.title}`,
            '',
            `- Created: ${e.createdDatetime}`,
            `- Last edited: ${e.lastEditedDatetime}`,
            (e.tags.length || (e.projectTags?.length ?? 0) || (e.experimentTags?.length ?? 0))
              ? `- Tags: ${[...e.tags, ...(e.projectTags ?? []), ...(e.experimentTags ?? [])].join(', ')}`
              : '',
            '',
            blocksToMarkdown(e.content, attachmentsById, attachmentExportPathById),
          ]
            .filter(Boolean)
            .join('\n')
          await writeText(entriesDir, `${safeFileName(`${e.dateBucket}_${e.id}`)}.md`, entryMd)
        }

        const attachmentsDir = await ensureDir(dir, 'attachments')
        for (const att of attachments) {
          const blob = await readAttachmentBlob(att)
          if (!blob) continue
          const handle = await attachmentsDir.getFileHandle(attachmentExportNameById[att.id]!, { create: true })
          const writable = await handle.createWritable()
          await writable.write(blob)
          await writable.close()
        }
	
	        window.alert('Export complete.')
	      } catch (err: unknown) {
	        if (isAbortError(err)) return
	        console.warn('Export failed', err)
	        window.alert('Export failed. Check console for details.')
	      }
    },
    [attachmentsStore, attachmentUrls, entryList, experiments, journalAccountScope, localWorkspaceMode, projects]
	  )

  const filteredEntries = useMemo(() => {
    let rangeStart = timestampFromDateString(dateRange.start)
    let rangeEnd = timestampFromDateString(dateRange.end)
    const query = entrySearchQuery.trim().toLocaleLowerCase()
    if (rangeStart !== null && rangeEnd !== null && rangeStart > rangeEnd) {
      const temp = rangeStart
      rangeStart = rangeEnd
      rangeEnd = temp
    }
    return entryList.filter((entry) => {
      if (query) {
        const searchable = [
          entry.title,
          entry.dateBucket,
          dateOnly.format(new Date(entry.createdDatetime)),
          dateOnly.format(new Date(entry.lastEditedDatetime)),
          ...(entry.tags ?? []),
          ...(entry.projectTags ?? []),
          ...(entry.experimentTags ?? []),
          ...(entry.searchTerms ?? []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLocaleLowerCase()
        if (!searchable.includes(query)) return false
      }
      if (selectedProject !== 'all' && entry.projectId !== selectedProject) return false
      if (selectedExperiment === 'none') {
        if (entry.experimentId) return false
      } else if (selectedExperiment !== 'all' && entry.experimentId !== selectedExperiment) {
        return false
      }
      if (selectedProjectTags.length) {
        const entryProjectTags = entry.projectTags ?? []
        if (!selectedProjectTags.every((t) => entryProjectTags.includes(t))) return false
      }
      if (selectedExperimentTags.length) {
        const entryExperimentTags = entry.experimentTags ?? []
        if (!selectedExperimentTags.every((t) => entryExperimentTags.includes(t))) return false
      }
      if (filterHasImage) {
        const hasImage = attachmentsForEntry(entry.id).some((a) => a.type === 'image')
        if (!hasImage) return false
      }
      if (filterHasFile) {
        const hasFile = attachmentsForEntry(entry.id).some((a) => a.type === 'file' || a.type === 'raw' || a.type === 'pdf')
        if (!hasFile) return false
      }

      if (selectedDate && entry.dateBucket !== selectedDate) return false
      if (!selectedDate && (rangeStart !== null || rangeEnd !== null)) {
        const entryTime = timestampFromDateString(entry.dateBucket)
        if (entryTime === null) return false
        if (rangeStart !== null && entryTime < rangeStart) return false
        if (rangeEnd !== null && entryTime > rangeEnd) return false
      }
      return true
    })
  }, [
    dateRange,
    selectedProject,
    selectedExperiment,
    selectedProjectTags,
    selectedExperimentTags,
    filterHasImage,
    filterHasFile,
    selectedDate,
    entrySearchQuery,
    entryList,
    attachmentsForEntry,
  ])

  const filteredProtocols = useMemo(() => {
    return protocols
  }, [protocols])

  // Keep experiment filter in sync with project filter.
  useEffect(() => {
    if (selectedExperiment === 'all' || selectedExperiment === 'none') return
    const ex = experiments.find((e) => e.id === selectedExperiment)
    if (!ex) {
      setSelectedExperiment('all')
      return
    }
    if (selectedProject !== 'all' && ex.projectId !== selectedProject) {
      setSelectedExperiment('all')
    }
  }, [experiments, selectedExperiment, selectedProject])

  const entry = entryDrafts[selectedEntryId]
  const project = entry?.projectId ? projects.find((p) => p.id === entry.projectId) : undefined
  const experiment = entry?.experimentId ? experiments.find((ex) => ex.id === entry.experimentId) : undefined
  const attachments = entry ? attachmentsForEntry(entry.id) : []
  const protocol = protocols.find((p) => p.id === selectedProtocolId)

  // Keep selection in sync with filtered list
  useEffect(() => {
    if (filteredEntries.length === 0) {
      if (selectedEntryId) setSelectedEntryId('')
      return
    }
    const stillVisible = filteredEntries.some((e) => e.id === selectedEntryId)
    if (!stillVisible) {
      setSelectedEntryId(filteredEntries[0].id)
    }
  }, [filteredEntries, selectedEntryId])

  useEffect(() => {
    if (filteredProtocols.length === 0) {
      if (selectedProtocolId) setSelectedProtocolId('')
      return
    }
    const stillVisible = filteredProtocols.some((p) => p.id === selectedProtocolId)
    if (!stillVisible) {
      setSelectedProtocolId(filteredProtocols[0].id)
    }
  }, [filteredProtocols, selectedProtocolId])

  const sidebarEntrySignals = useMemo<Record<string, SidebarEntrySignal>>(() => {
    return Object.fromEntries(
      entryList.map((entryItem) => {
        const entryAttachments = attachmentsForEntry(entryItem.id)
        const queueItems = changeQueue.filter((change) => change.entryId === entryItem.id)
        return [
          entryItem.id,
          {
            attachments: entryAttachments.length,
            images: entryAttachments.filter((att) => att.type === 'image').length,
            pending: queueItems.filter((change) => change.status === 'pending').length,
            failed: queueItems.filter((change) => change.status === 'failed').length,
            verified: entryAttachments.filter((att) => Boolean(att.sha256)).length,
            source: entryItem.source,
          },
        ]
      })
    )
  }, [attachmentsForEntry, changeQueue, entryList])

  const appBgRef = useRef<HTMLDivElement | null>(null)

  const handleSuiteShellWheel = useCallback((event: WheelEvent) => {
    if (!isSuiteShell || event.ctrlKey || event.defaultPrevented || event.deltaY === 0) return

    const root = appBgRef.current
    if (!root) return
    if (root.scrollHeight <= root.clientHeight + 1) return

    let node = event.target instanceof HTMLElement ? event.target : null
    while (node && node !== root) {
      const style = window.getComputedStyle(node)
      const canScroll =
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        node.scrollHeight > node.clientHeight + 1

      if (canScroll) {
        const atTop = node.scrollTop <= 1
        const atBottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 1
        if ((event.deltaY < 0 && !atTop) || (event.deltaY > 0 && !atBottom)) return
      }

      node = node.parentElement
    }

    const maxScrollTop = root.scrollHeight - root.clientHeight
    const nextScrollTop = Math.max(0, Math.min(maxScrollTop, root.scrollTop + event.deltaY))
    if (Math.abs(nextScrollTop - root.scrollTop) < 0.5) return

    event.preventDefault()
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    if (reduceMotion) {
      root.scrollTop = nextScrollTop
      return
    }

    root.scrollTo({ top: nextScrollTop, behavior: 'smooth' })
  }, [isSuiteShell])

  useEffect(() => {
    const root = appBgRef.current
    if (!isSuiteShell || !root) return undefined

    root.addEventListener('wheel', handleSuiteShellWheel, { capture: true, passive: false })
    return () => root.removeEventListener('wheel', handleSuiteShellWheel, true)
  }, [handleSuiteShellWheel, isSuiteShell])

  if (!localWorkspaceMode && !isDriveWorkspaceReady(driveConnection)) {
    return (
      <AuthGate
        driveConnection={driveConnection}
        onConnect={runGoogleDriveSync}
        onDisconnect={disconnectGoogleDrive}
        syncing={driveConnection.status === 'syncing'}
      />
    )
  }

  return (
    <div ref={appBgRef} className={`app-bg lab-notebook-app ${isSuiteShell ? 'suite-shell' : ''}`}>
      <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
        <Sidebar
          labs={sampleData.labs}
          projects={projects}
          experiments={experiments}
          entries={filteredEntries}
          allEntries={entryList}
          attachments={attachmentsStore}
          attachmentUrls={attachmentUrls}
          entrySignals={sidebarEntrySignals}
          selectedEntryId={selectedEntryId}
          entrySearchQuery={entrySearchQuery}
          onEntrySearchQueryChange={setEntrySearchQuery}
          protocols={filteredProtocols}
          selectedProtocolId={selectedProtocolId}
          mode={activePane}
          onModeChange={setActivePane}
          deviceName={deviceProfile.name}
          localWorkspace={localWorkspaceMode}
          fileBoxCount={fileBoxItems.filter((item) => item.status !== 'attached' && item.status !== 'rejected').length}
          driveStatus={driveConnection.status}
          driveAccount={driveConnection.connectedAccount}
          selectedProjectTags={selectedProjectTags}
          selectedExperimentTags={selectedExperimentTags}
          projectTagOptions={projectTagOptions}
          experimentTagOptions={experimentTagOptions}
          onRemoveProjectTag={removeProjectTagOption}
          onRemoveExperimentTag={removeExperimentTagOption}
          onClearFilters={handleClearFilters}
          onToggleProjectTag={(tag) =>
            setSelectedProjectTags((prev) =>
              prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
            )
          }
          onToggleExperimentTag={(tag) =>
            setSelectedExperimentTags((prev) =>
              prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
            )
          }
          filterHasImage={filterHasImage}
          filterHasFile={filterHasFile}
          onToggleHasImage={() => setFilterHasImage((v) => !v)}
          onToggleHasFile={() => setFilterHasFile((v) => !v)}
          onSelectEntry={handleSelectEntry}
          onSelectProtocol={handleSelectProtocol}
          onTodayEntry={handleOpenToday}
          onNewProtocol={() => {
            setActivePane('protocols')
            setNewProtocolOpen(true)
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={() => setSidebarCollapsed((prev) => !prev)}
          selectedDate={selectedDate}
          onSelectDate={handleSelectDate}
          dateRange={dateRange}
          onDateRangeChange={handleDateRangeChange}
          onCreateEntryForDate={handleCreateEntryForDate}
          calendarMonth={calendarMonth}
          onCalendarMonthChange={setCalendarMonth}
          mobileOpen={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
        />
        {activePane === 'protocols' ? (
          <ProtocolPane
            key={protocol?.id ?? 'protocol-empty'}
            protocol={protocol}
            onOpenMobileNav={() => setMobileSidebarOpen(true)}
            onUpdateProtocol={(protocolId, content) =>
              setProtocols((prev) =>
                prev.map((p) =>
                  p.id === protocolId
                    ? { ...p, content, lastEditedDatetime: new Date().toISOString() }
                    : p
                )
              )
            }
            onUpdateProtocolMeta={(protocolId, updates) =>
              setProtocols((prev) =>
                prev.map((p) =>
                  p.id === protocolId
                    ? { ...p, ...updates, lastEditedDatetime: new Date().toISOString() }
                    : p
                )
              )
            }
          />
        ) : activePane === 'file-hub' ? (
          <FileHubPane
            entries={entryDrafts}
            attachments={attachmentsStore}
            fileBoxItems={fileBoxItems}
            transfers={transferRecords}
            onSelectEntry={(entryId) => {
              handleSelectEntry(entryId)
              setActivePane('entries')
            }}
            onAttachItem={attachFileBoxItem}
            onRejectItem={rejectFileBoxItem}
            onRetrySync={() => void runGoogleDriveSync()}
            onDownloadAttachment={(attachmentId) => void downloadAttachmentFromDrive(attachmentId)}
            onOpenAttachment={(attachmentId) => void openAttachment(attachmentId)}
            onRemoveLocalAttachmentCopy={(attachmentId) => void removeLocalAttachmentCopy(attachmentId)}
          />
        ) : activePane === 'devices' ? (
          <DevicesPane
            device={deviceProfile}
            onRenameDevice={(name) => setDeviceProfile((prev) => ({ ...prev, name, lastSeenAt: new Date().toISOString() }))}
            driveConnection={driveConnection}
            transferRecords={transferRecords}
          />
        ) : activePane === 'transfers' ? (
          <TransfersPane
            transfers={transferRecords}
            fileBoxItems={fileBoxItems}
            onOpenEntry={(entryId) => {
              handleSelectEntry(entryId)
              setActivePane('entries')
            }}
          />
        ) : activePane === 'settings' ? (
          <MobileSettingsPane
            localWorkspace={localWorkspaceMode}
            appInfo={appInfo}
            driveConnection={driveConnection}
            onDisconnectDrive={disconnectGoogleDrive}
            onOpenAdvancedSettings={() => setSettingsOpen(true)}
            onRunDriveSync={runGoogleDriveSync}
            syncing={driveConnection.status === 'syncing'}
          />
        ) : activePane === 'sync' ? (
          <SyncPane
            localWorkspace={localWorkspaceMode}
            cachedNotebookSources={cachedNotebookSources}
            cachedSourcesLoaded={cachedSourcesLoaded}
            selectedCachedSourceId={selectedCachedSourceId}
            cachedSourceStatus={cachedSourceStatus}
            onPreviewCachedNotebooks={previewCachedNotebooks}
            onSelectCachedSource={setSelectedCachedSourceId}
            onCopyCachedNotebook={(sourceId) => void copyCachedNotebook(sourceId)}
            driveConnection={driveConnection}
            onDriveConnectionChange={setDriveConnection}
            onRunDriveSync={runGoogleDriveSync}
            onDisconnectDrive={disconnectGoogleDrive}
            syncing={driveConnection.status === 'syncing'}
            manifest={createManifest({
              device: deviceProfile,
              entries: entryDrafts,
              attachments: attachmentsStore,
              fileBoxItems,
              transfers: transferRecords,
              folderName: driveConnection.folderName || DRIVE_ROOT_FOLDER,
            })}
            conflicts={syncConflicts}
            syncSummary={driveSyncSummary}
            journalCoreStatus={journalCoreStatus}
            journalCoreSource={journalCoreSource}
            journalCoreQueueCount={journalCoreQueueCount}
            journalCoreError={journalCoreError}
            backupStatus={backupStatus}
            onExportBackup={exportLocalBackup}
            onImportBackup={importLocalBackup}
            onResolveConflict={resolveSyncConflict}
          />
        ) : (
          <EditorPane
            entry={entry}
            project={project}
            experiment={experiment}
            localWorkspace={localWorkspaceMode}
            driveConnected={isDriveWorkspaceReady(driveConnection)}
            openEntries={openEntries}
            allEntries={entryList}
            selectedEntryId={selectedEntryId}
            onSelectEntry={handleSelectEntry}
            onCloseEntryTab={handleCloseEntryTab}
            projectTagOptions={projectTagOptions}
            experimentTagOptions={experimentTagOptions}
            onAddProjectTagOption={addProjectTagOption}
            onAddExperimentTagOption={addExperimentTagOption}
            masterSyncPath={masterSyncPath}
            attachments={attachments}
            attachmentUrls={attachmentUrls}
            onUpdateEntry={(entryId, content) =>
              setEntryDrafts((prev) => {
                const current = prev[entryId]
                if (!current) return prev
                return {
                  ...prev,
                  [entryId]: {
                    ...current,
                    content,
                    lastEditedDatetime: new Date().toISOString(),
                  },
                }
              })
            }
            onUpdateEntryMeta={(entryId, updates) =>
              setEntryDrafts((prev) => {
                const current = prev[entryId]
                if (!current) return prev
                return {
                  ...prev,
                  [entryId]: {
                    ...current,
                    ...updates,
                    lastEditedDatetime: new Date().toISOString(),
                  },
                }
              })
            }
            onAddAttachments={addAttachments}
            fileBoxItems={fileBoxItems.filter((item) => item.entryId === selectedEntryId)}
            transferRecords={transferRecords.filter((transfer) => transfer.entryId === selectedEntryId)}
            onQueueFileBoxFiles={queueFileBoxFiles}
            onAttachFileBoxItem={attachFileBoxItem}
            onRejectFileBoxItem={rejectFileBoxItem}
            onRunDriveSync={() => void runGoogleDriveSync()}
            onAddFileDestination={addFileDestination}
            onDownloadAttachment={(attachmentId) => void downloadAttachmentFromDrive(attachmentId)}
            onOpenAttachment={(attachmentId) => void openAttachment(attachmentId)}
            onRemoveLocalAttachmentCopy={(attachmentId) => void removeLocalAttachmentCopy(attachmentId)}
            onDeleteEntry={handleDeleteEntry}
            onEnqueueChange={(entryId, blockIds, ts) =>
              setChangeQueue((prev) => [
                {
                  id: `chg-${ts}-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`,
                  entryId,
                  blocks: blockIds,
                  status: 'pending',
                  updatedAt: ts,
                  attempts: 0,
                },
                ...prev,
              ])
            }
            onAutoSaveEntry={autoSaveEntryBundle}
            changeQueue={changeQueue.filter((c) => c.entryId === selectedEntryId)}
            syncing={syncing}
            onSyncNow={(includeFailed) => syncNow({ entryId: selectedEntryId, includeFailed })}
            autoEditEntryId={autoEditEntryId}
            onConsumeAutoEdit={() => setAutoEditEntryId(null)}
            onExportExperiment={exportExperiment}
            onOpenMobileNav={() => setMobileSidebarOpen(true)}
            onCreateEntryForDate={handleCreateEntryForDate}
            todayDateBucket={todaySeed}
          />
        )}
      </div>
      <MobilePwaNav
        activePane={activePane}
        onToday={() => {
          handleOpenToday()
          setMobileSidebarOpen(false)
          setMobileCaptureOpen(false)
        }}
        onEntries={() => {
          setActivePane('entries')
          setMobileSidebarOpen(true)
          setMobileCaptureOpen(false)
        }}
        onCapture={() => {
          setMobileSidebarOpen(false)
          setMobileCaptureOpen(true)
        }}
        onFiles={() => {
          setActivePane('file-hub')
          setMobileSidebarOpen(false)
          setMobileCaptureOpen(false)
        }}
        onSync={() => {
          setActivePane('sync')
          setMobileSidebarOpen(false)
          setMobileCaptureOpen(false)
        }}
      />
      <MobileCaptureAction
        open={mobileCaptureOpen && !mobileSidebarOpen}
        disabled={!selectedEntryId}
        onClose={() => setMobileCaptureOpen(false)}
        onQuickNote={() => {
          openDailyEntry(new Date(), { autoEdit: true })
          setMobileCaptureOpen(false)
        }}
        onCaptureFiles={(files) => {
          const todayEntryId = openDailyEntry(new Date(), { focusDate: false })
          return queueFileBoxFiles(todayEntryId, files).finally(() => setMobileCaptureOpen(false))
        }}
      />
      {newProtocolOpen && (
        <NewProtocolModal
          onClose={() => setNewProtocolOpen(false)}
          onCreate={(val) => handleCreateProtocol(val)}
        />
      )}
      {settingsOpen && (
        <SettingsModal
          onClose={() => setSettingsOpen(false)}
          appName={APP_NAME}
          appOwner={APP_OWNER}
          appInfo={appInfo}
          appPaths={appPaths}
          onEditSetup={handleEditSetup}
          fsEnabled={fsEnabled}
          fsNeedsPermission={fsNeedsPermission}
          fsSupported={typeof (window as unknown as DirectoryPickerWindow).showDirectoryPicker === 'function'}
          onEnable={handlePromptFs}
          onPickDir={handlePickCacheDir}
          onDisconnect={handleDisconnectCacheDir}
          onValidate={validateDiskCache}
          onImportLegacy={importLegacyState}
          onImportLegacyFile={importLegacyFile}
        />
      )}
      {setupOpen && (
        <SetupWizard
          initialPaths={appPaths}
          onComplete={handleSetupComplete}
          canPickPaths={canPickPaths}
          appName={APP_NAME}
        />
      )}
      {migrationNoticeOpen && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Google Drive notebook linked">
          <div className="modal settings-modal account-migration-dialog" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <div className="eyebrow">Account</div>
                <div className="title-sm">Google Drive is connected</div>
                <p className="muted">
                  Existing local notes were staged for this Google account and will sync into the connected Drive folder.
                </p>
              </div>
              <button className="ghost subtle" type="button" onClick={() => setMigrationNoticeOpen(false)}>
                Close
              </button>
            </div>
            <div className="settings-row">
              <div>
                <div className="title-sm">{accountDisplayName(driveConnection.connectedAccount)}</div>
                <p className="muted">
                  This device now keeps a separate offline copy for this Google account. Other accounts open their own notebooks.
                </p>
              </div>
              <button className="accent" type="button" onClick={() => setMigrationNoticeOpen(false)}>
                Continue
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

type SidebarEntrySignal = {
  attachments: number
  images: number
  pending: number
  failed: number
  verified: number
  source?: Entry['source']
}

interface SidebarProps {
  labs: typeof sampleData.labs
  projects: Project[]
  experiments: Experiment[]
  entries: Entry[]
  allEntries: Entry[]
  attachments: Attachment[]
  attachmentUrls: Record<string, string>
  entrySignals: Record<string, SidebarEntrySignal>
  selectedEntryId: string
  entrySearchQuery: string
  onEntrySearchQueryChange: (value: string) => void
  protocols: Protocol[]
  selectedProtocolId: string
  mode: AppPane
  onModeChange: (val: AppPane) => void
  deviceName: string
  localWorkspace: boolean
  fileBoxCount: number
  driveStatus: DriveConnectionState['status']
  driveAccount?: GoogleAccountProfile
  selectedProjectTags: string[]
  selectedExperimentTags: string[]
  projectTagOptions: string[]
  experimentTagOptions: string[]
  onRemoveProjectTag: (tag: string) => void
  onRemoveExperimentTag: (tag: string) => void
  onToggleProjectTag: (tag: string) => void
  onToggleExperimentTag: (tag: string) => void
  onClearFilters: () => void
  filterHasImage: boolean
  filterHasFile: boolean
  onToggleHasImage: () => void
  onToggleHasFile: () => void
  onSelectEntry: (id: string) => void
  onSelectProtocol: (id: string) => void
  onTodayEntry: () => void
  onNewProtocol: () => void
  onOpenSettings: () => void
  collapsed: boolean
  onToggleCollapsed: () => void
  selectedDate: string | null
  onSelectDate: (date: string | null) => void
  dateRange: DateRange
  onDateRangeChange: (range: DateRange) => void
  onCreateEntryForDate: (dateBucket: string) => void
  calendarMonth: Date
  onCalendarMonthChange: (next: Date) => void
  mobileOpen: boolean
  onCloseMobile: () => void
}

function Sidebar({
  labs,
  projects,
  experiments,
  entries,
  allEntries,
  attachments,
  attachmentUrls,
  entrySignals,
  selectedEntryId,
  entrySearchQuery,
  onEntrySearchQueryChange,
  protocols,
  selectedProtocolId,
  mode,
  onModeChange,
  deviceName,
  localWorkspace,
  fileBoxCount,
  driveStatus,
  driveAccount,
  selectedProjectTags,
  selectedExperimentTags,
  projectTagOptions,
  experimentTagOptions,
  onRemoveProjectTag,
  onRemoveExperimentTag,
  onToggleProjectTag,
  onToggleExperimentTag,
  onClearFilters,
  filterHasImage,
  filterHasFile,
  onToggleHasImage,
  onToggleHasFile,
  onSelectEntry,
  onSelectProtocol,
  onTodayEntry,
  onNewProtocol,
  onOpenSettings,
  collapsed,
  onToggleCollapsed,
  selectedDate,
  onSelectDate,
  dateRange,
  onDateRangeChange,
  onCreateEntryForDate,
  calendarMonth,
  onCalendarMonthChange,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const imageByEntry = new Map<string, Attachment>()
  for (const attachment of attachments) {
    if (attachment.type === 'image' && !imageByEntry.has(attachment.entryId)) imageByEntry.set(attachment.entryId, attachment)
  }
  const activeLab = labs[0]
  const entrySearchRef = useRef<HTMLInputElement | null>(null)
  const projectLookup = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  const experimentLookup = useMemo(() => new Map(experiments.map((e) => [e.id, e])), [experiments])
  const isEntriesMode = mode === 'entries'
  const isProtocolsMode = mode === 'protocols'
  const sidebarModeClass = isEntriesMode ? 'sidebar-mode-entries' : isProtocolsMode ? 'sidebar-mode-protocols' : 'sidebar-mode-connected'
  const [calendarExpanded, setCalendarExpanded] = useState(false)
  const calendarLabel = useMemo(() => {
    return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(calendarMonth)
  }, [calendarMonth])

  const entryDateSet = useMemo(() => new Set(allEntries.map((entry) => entry.dateBucket)), [allEntries])
  const selectedDateHasEntry = selectedDate ? entryDateSet.has(selectedDate) : false
  const selectedDateLabel = selectedDate ? dateOnly.format(dateFromBucket(selectedDate)) : ''
  const driveReady = driveStatus === 'ready'
  const driveLabel = localWorkspace ? 'Local' : driveReady ? 'Connected' : driveStatus === 'syncing' ? 'Syncing' : 'Needs sign-in'
  const entrySearchLabel = entrySearchQuery.trim()
    ? `Matching "${entrySearchQuery.trim()}"`
    : `Showing ${entries.length} item${entries.length === 1 ? '' : 's'}`

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        onModeChange('entries')
        window.setTimeout(() => entrySearchRef.current?.focus(), 0)
        return
      }

      if (event.key === 'Escape' && document.activeElement === entrySearchRef.current) {
        if (entrySearchQuery) {
          onEntrySearchQueryChange('')
        } else {
          entrySearchRef.current?.blur()
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [entrySearchQuery, onEntrySearchQueryChange, onModeChange])

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px) and (max-height: 680px)')
    const handleChange = (event: MediaQueryListEvent) => {
      if (new URLSearchParams(window.location.search).has('easylabModule')) return
      setCalendarExpanded(!event.matches)
    }

    query.addEventListener('change', handleChange)
    return () => query.removeEventListener('change', handleChange)
  }, [])

  const getEntryPill = useCallback(
    (entry: Entry) => {
      const experimentTitle = entry.experimentId ? experimentLookup.get(entry.experimentId)?.title : undefined
      const projectTitle = entry.projectId ? projectLookup.get(entry.projectId)?.title : undefined

      if (experimentTitle) {
        return { label: experimentTitle, className: 'pill ghost-pill' }
      }
      if (entry.experimentTags?.[0]) {
        return { label: entry.experimentTags[0], className: 'pill ghost-pill' }
      }
      if (projectTitle) {
        return { label: projectTitle, className: 'pill ghost-pill' }
      }
      if (entry.projectTags?.[0]) {
        return { label: entry.projectTags[0], className: 'pill ghost-pill' }
      }
      if (entry.tags[0]) {
        return { label: entry.tags[0], className: 'pill ghost-pill' }
      }
      return { label: 'Entry', className: 'pill soft' }
    },
    [experimentLookup, projectLookup]
  )

  const calendarDays = useMemo(() => {
    const year = calendarMonth.getFullYear()
    const month = calendarMonth.getMonth()
    const firstDay = new Date(year, month, 1)
    const startIndex = (firstDay.getDay() + 6) % 7
    const daysInMonth = new Date(year, month + 1, 0).getDate()
    const prevMonthDays = new Date(year, month, 0).getDate()

    return Array.from({ length: 42 }, (_, index) => {
      const dayNum = index - startIndex + 1
      let day = dayNum
      let isOutside = false
      let date: Date

      if (dayNum < 1) {
        isOutside = true
        day = prevMonthDays + dayNum
        date = new Date(year, month - 1, day)
      } else if (dayNum > daysInMonth) {
        isOutside = true
        day = dayNum - daysInMonth
        date = new Date(year, month + 1, day)
      } else {
        date = new Date(year, month, dayNum)
      }

      const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      return { day, iso, isOutside }
    })
  }, [calendarMonth])

  const today = new Date()
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const mobileCalendarDays = useMemo(() => {
    const currentMonthDays = calendarDays.filter((day) => !day.isOutside)
    const anchorIso = selectedDate ?? todayIso
    const anchorIndex = currentMonthDays.findIndex((day) => day.iso === anchorIso)
    const start = Math.max(0, Math.min(anchorIndex < 0 ? 0 : anchorIndex - 3, Math.max(0, currentMonthDays.length - 7)))
    return currentMonthDays.slice(start, start + 7)
  }, [calendarDays, selectedDate, todayIso])

  return (
    <aside className={`panel sidebar ${sidebarModeClass} ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`} aria-label="Lab navigation">
      <div className="sidebar-header">
        <div className="brand-row">
          <img src={logoMark} alt={`${APP_NAME} logo`} className="brand-mark" />
          <div className="brand-meta">
            <div className="brand-title">{APP_NAME}</div>
            <div className="muted tiny">Research journal</div>
          </div>
        </div>
        <div className="sidebar-header-actions">
          <button
            className="pill soft icon-button sidebar-collapse-button"
            onClick={onToggleCollapsed}
            type="button"
            data-testid="sidebar-toggle"
            aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Show sidebar' : 'Hide sidebar'}
          >
            <span className="icon"><UiIcon name={collapsed ? 'chevronRight' : 'chevronLeft'} /></span>
            <span className="icon-label">{collapsed ? 'Show sidebar' : 'Hide sidebar'}</span>
          </button>
          <div className={`status-chip ${localWorkspace || driveReady ? 'success' : driveStatus === 'syncing' ? 'warning' : 'danger'}`}>{driveLabel}</div>
          <button className="pill soft icon-button mobile-close-sidebar" onClick={onCloseMobile} type="button">
            <span className="icon"><UiIcon name="x" /></span>
            <span className="icon-label">Close</span>
          </button>
          <button
            className="pill soft icon-button"
            onClick={() => {
              onOpenSettings()
              onCloseMobile()
            }}
            type="button"
            data-testid="settings-button"
            aria-label="Settings"
            title="Settings"
          >
            <span className="icon"><UiIcon name="sliders" /></span>
            <span className="icon-label">Settings</span>
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="sidebar-content">
          <div className="lab-card notebook-summary-card">
            <div className="eyebrow">Notebook</div>
            <h2 className="title-sm lab-title">{activeLab?.name ?? 'Research journal'}</h2>
            <div className="muted tiny">
              {localWorkspace ? 'Saved in this browser' : driveAccount?.email ? `Signed in as ${driveAccount.email}` : 'Google Drive notebook'}
            </div>
            <div className="lab-card-meta">
              <div className="pill ghost-pill">{entries.length} entries</div>
              <div className="pill ghost-pill">{protocols.length} protocols</div>
            </div>
          </div>

          <div className="mode-toggle connected-mode-toggle" role="tablist" aria-label="Notebook sections">
            <button
              className={`pill soft ${isEntriesMode ? 'active-pill' : ''}`}
              type="button"
              role="tab"
              aria-label="Entries"
              title="Entries"
              aria-selected={isEntriesMode}
              onClick={() => {
                onModeChange('entries')
                onTodayEntry()
                onCloseMobile()
              }}
            >
              <UiIcon name="note" />
              <span>Entries</span>
            </button>
            <button
              className={`pill soft ${isProtocolsMode ? 'active-pill' : ''}`}
              type="button"
              role="tab"
              aria-label="Protocols"
              title="Protocols"
              aria-selected={isProtocolsMode}
              onClick={() => {
                onModeChange('protocols')
                onCloseMobile()
              }}
            >
              <UiIcon name="book" />
              <span>Protocols</span>
            </button>
            <button
              className={`pill soft ${mode === 'file-hub' ? 'active-pill' : ''}`}
              type="button"
              role="tab"
              aria-label="Files"
              title="Files"
              aria-selected={mode === 'file-hub'}
              onClick={() => {
                onModeChange('file-hub')
                onCloseMobile()
              }}
            >
              <UiIcon name="paperclip" />
              <span>Files</span>
            </button>
            <button
              className={`pill soft ${mode === 'sync' ? 'active-pill' : ''}`}
              type="button"
              role="tab"
              aria-label={localWorkspace ? 'Storage' : 'Sync'}
              title={localWorkspace ? 'Storage' : 'Sync'}
              aria-selected={mode === 'sync'}
              onClick={() => {
                onModeChange('sync')
                onCloseMobile()
              }}
            >
              <UiIcon name={localWorkspace ? 'device' : 'refresh'} />
              <span>{localWorkspace ? 'Storage' : 'Sync'}</span>
            </button>
          </div>

          {isEntriesMode ? (
            <div className="quick-actions entries-quick-actions">
              <button className="accent" onClick={() => { onTodayEntry(); onCloseMobile() }} data-testid="today-entry">
                <span className="icon"><UiIcon name="note" /></span>
                Open today
              </button>
            </div>
          ) : isProtocolsMode ? (
            <div className="quick-actions protocol-quick-actions">
              <button className="accent" onClick={onNewProtocol} data-testid="new-protocol">
                <span className="icon"><UiIcon name="book" /></span>
                New Protocol
              </button>
            </div>
          ) : (
            <>
          <div className="connected-sidebar-summary">
                <div>
                  <span className="muted tiny">This device</span>
                  <strong>{deviceName}</strong>
                </div>
                <div>
                  <span className="muted tiny">Inbox</span>
                  <strong>{fileBoxCount} open</strong>
                </div>
                <div>
                  <span className="muted tiny">Drive</span>
                  <strong>{driveLabel}</strong>
                </div>
              </div>
              <section className="sidebar-section connected-nav-list" aria-label="Notebook tools">
                <div className="section-title">Notebook</div>
                <button
                  className={`entry-item ${mode === 'file-hub' ? 'active' : ''}`}
                  type="button"
                  onClick={() => { onModeChange('file-hub'); onCloseMobile() }}
                >
                  <span className="connected-nav-icon"><UiIcon name="folder" /></span>
                  <div>
                    <div className="title-sm">Files</div>
                    <p className="muted tiny">Evidence attached to notebook entries.</p>
                  </div>
                  <span className="entry-signal summary">{fileBoxCount}</span>
                </button>
                <button
                  className={`entry-item ${mode === 'sync' ? 'active' : ''}`}
                  type="button"
                  onClick={() => { onModeChange('sync'); onCloseMobile() }}
                >
                  <span className="connected-nav-icon"><UiIcon name="drive" /></span>
                  <div>
                    <div className="title-sm">Sync</div>
                    <p className="muted tiny">Google Drive.</p>
                  </div>
                  <span className="entry-signal success">{driveReady ? 'Connected' : 'Review'}</span>
                </button>
              </section>
            </>
          )}

          {isEntriesMode && (
            <div className="sidebar-search-block">
              <div
                className="sidebar-search-reference"
                role="search"
                onClick={() => entrySearchRef.current?.focus()}
              >
                <input
                  ref={entrySearchRef}
                  type="search"
                  value={entrySearchQuery}
                  onChange={(event) => onEntrySearchQueryChange(event.target.value)}
                  placeholder="Search entries"
                  aria-label="Search entries"
                  data-testid="entry-search-input"
                />
                {entrySearchQuery ? (
                  <button
                    className="sidebar-search-clear"
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onEntrySearchQueryChange('')
                      entrySearchRef.current?.focus()
                    }}
                    aria-label="Clear entry search"
                  >
                    Clear
                  </button>
                ) : null}
              </div>
              <div className="sidebar-search-status" aria-live="polite">
                {entrySearchLabel}
              </div>
            </div>
          )}

          {isEntriesMode ? (
            <>
              <section className="sidebar-section sidebar-filter-section">
                <div className="section-row">
                  <div className="section-title">Filters</div>
                  <button className="ghost subtle" type="button" onClick={onClearFilters} data-testid="clear-filters">
                    Clear
                  </button>
                </div>
                <div className="tag-filter-stack">
                  <TagFilterDropdown
                    label="Project tags"
                    icon="P"
                    options={projectTagOptions}
                    selected={selectedProjectTags}
                    onToggle={onToggleProjectTag}
                    onRemoveOption={onRemoveProjectTag}
                    testId="project-tag-filter"
                    placeholder="Project tags"
                  />
                  <TagFilterDropdown
                    label="Experiment tags"
                    icon="E"
                    options={experimentTagOptions}
                    selected={selectedExperimentTags}
                    onToggle={onToggleExperimentTag}
                    onRemoveOption={onRemoveExperimentTag}
                    testId="experiment-tag-filter"
                    placeholder="Experiment tags"
                  />
                </div>

                <div>
                  <div className="section-title">Attachments</div>
                  <div className="chip-row">
                    <button
                      className={`pill soft filter-chip ${filterHasImage ? 'active-pill' : ''}`}
                      onClick={onToggleHasImage}
                    >
                      Images
                    </button>
                    <button
                      className={`pill soft filter-chip ${filterHasFile ? 'active-pill' : ''}`}
                      onClick={onToggleHasFile}
                    >
                      Files
                    </button>
                  </div>
                </div>
              </section>

              <section className={`sidebar-section sidebar-calendar-section ${calendarExpanded ? 'calendar-expanded' : 'calendar-collapsed'}`}>
                <div className="section-row sidebar-calendar-title-row">
                  <div className="section-title">Calendar</div>
                  <button
                    className="sidebar-calendar-toggle"
                    type="button"
                    onClick={() => setCalendarExpanded((expanded) => !expanded)}
                    aria-expanded={calendarExpanded}
                    aria-controls="sidebar-calendar-body"
                    data-testid="sidebar-calendar-toggle"
                  >
                    <span>{calendarExpanded ? 'Collapse' : calendarLabel}</span>
                    <UiIcon name={calendarExpanded ? 'chevronUp' : 'chevronDown'} />
                  </button>
                </div>
                <div className="mobile-days-calendar-strip" aria-label="Mobile calendar">
                  <div className="mobile-days-calendar-head">
                    <button
                      type="button"
                      aria-label="Previous month"
                      onClick={() =>
                        onCalendarMonthChange(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1))
                      }
                    >
                      {'<'}
                    </button>
                    <strong>{calendarLabel}</strong>
                    <button
                      type="button"
                      aria-label="Next month"
                      onClick={() =>
                        onCalendarMonthChange(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1))
                      }
                    >
                      {'>'}
                    </button>
                  </div>
                  <div className="mobile-days-calendar-row">
                    {mobileCalendarDays.map((day) => {
                      const isSelected = selectedDate === day.iso
                      const isToday = todayIso === day.iso
                      const hasEntry = entryDateSet.has(day.iso)
                      const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(new Date(`${day.iso}T00:00:00`))
                      return (
                        <button
                          key={day.iso}
                          type="button"
                          className={`${isSelected ? 'selected' : ''}${isToday ? ' today' : ''}${hasEntry ? ' has-entry' : ''}`}
                          onClick={() => {
                            if (isSelected) {
                              onSelectDate(null)
                              return
                            }
                            onSelectDate(day.iso)
                          }}
                          aria-pressed={isSelected}
                        >
                          <span>{weekday.slice(0, 1)}</span>
                          <strong>{day.day}</strong>
                          {hasEntry && <i aria-hidden="true" />}
                        </button>
                      )
                    })}
                  </div>
                </div>
                <div className="calendar" id="sidebar-calendar-body" data-testid="calendar">
                  <div className="calendar-header">
                    <div className="calendar-month">{calendarLabel}</div>
                    <div className="calendar-nav">
                      <button
                        type="button"
                        aria-label="Previous month"
                        onClick={() =>
                          onCalendarMonthChange(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1))
                        }
                      >
                        {'<'}
                      </button>
                      <button
                        type="button"
                        aria-label="Next month"
                        onClick={() =>
                          onCalendarMonthChange(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1))
                        }
                      >
                        {'>'}
                      </button>
                    </div>
                  </div>
                  <div className="calendar-meta">
                    <span>{selectedDate ? `Selected: ${selectedDate}` : 'All dates'}</span>
                    {selectedDate && (
                      <button
                        type="button"
                        className="calendar-clear"
                        onClick={() => onSelectDate(null)}
                        data-testid="calendar-clear"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <div className="calendar-weekdays">
                    {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((day) => (
                      <div key={day}>{day}</div>
                    ))}
                  </div>
                  <div className="calendar-grid">
                    {calendarDays.map((day) => {
                      const isSelected = selectedDate === day.iso
                      const isToday = todayIso === day.iso
                      const hasEntry = entryDateSet.has(day.iso)
                      return (
                        <button
                          key={day.iso}
                          type="button"
                          className={`calendar-day${day.isOutside ? ' outside' : ''}${isSelected ? ' selected' : ''}${isToday ? ' today' : ''}${hasEntry ? ' has-entry' : ''}`}
                          onClick={() => {
                            if (isSelected) {
                              onSelectDate(null)
                              return
                            }
                            onSelectDate(day.iso)
                          }}
                          aria-pressed={isSelected}
                          aria-label={`${day.day} ${calendarLabel}${hasEntry ? ' (has entry)' : ''}`}
                          data-testid={`calendar-day-${day.iso}`}
                        >
                          {day.day}
                          {hasEntry && <span className="calendar-dot" aria-hidden="true" />}
                        </button>
                      )
                    })}
                  </div>
                </div>
                {selectedDate && !selectedDateHasEntry && (
                  <div className="calendar-create">
                    <div className="muted tiny">No entry for {selectedDateLabel} yet.</div>
                    <button
                      className="accent"
                      type="button"
                      onClick={() => { onCreateEntryForDate(selectedDate); onCloseMobile() }}
                      data-testid="calendar-create-entry"
                    >
                      <span className="icon"><UiIcon name="plus" /></span>
                      Add entry for {selectedDateLabel}
                    </button>
                  </div>
                )}
                <div className="calendar-range">
                  <label className="field">
                    <span className="muted tiny">From</span>
                    <input
                      type="date"
                      value={dateRange.start}
                      onChange={(e) => onDateRangeChange({ start: e.target.value, end: dateRange.end })}
                      data-testid="date-range-start"
                    />
                  </label>
                  <label className="field">
                    <span className="muted tiny">To</span>
                    <input
                      type="date"
                      value={dateRange.end}
                      onChange={(e) => onDateRangeChange({ start: dateRange.start, end: e.target.value })}
                      data-testid="date-range-end"
                    />
                  </label>
                  <button
                    className="ghost"
                    type="button"
                    onClick={() => onDateRangeChange({ start: '', end: '' })}
                    data-testid="date-range-clear"
                  >
                    All
                  </button>
                </div>
              </section>

              <section className="sidebar-section sidebar-entries-section">
                <div className="section-title">Recent entries</div>
                <div className="muted tiny" style={{ marginBottom: 6 }}>
                  {entrySearchLabel}
                </div>
                <div className="entry-list" data-testid="entry-list">
                  {entries.length === 0 && (
                    <div className="muted tiny">No entries match these filters.</div>
                  )}
                  {entries.map((e, index) => {
                    const signals = entrySignals[e.id]
                    const image = imageByEntry.get(e.id)
                    const imageUrl = image ? attachmentUrls[image.id] ?? image.thumbnail : undefined
                    const pill = getEntryPill(e)
                    const title = e.title?.trim()
                    const displayTitle = !title || title === dateOnly.format(new Date(e.createdDatetime)) || title === "Today's Entry"
                      ? pill.label === 'Entry' ? (e.isDaily ? 'Daily note' : 'Untitled entry') : pill.label
                      : title
                    const syncLabel = signals?.failed
                      ? 'Sync failed'
                      : signals?.pending
                        ? 'Sync pending'
                        : 'Synced'
                    const signalSummary = signals?.attachments
                      ? `${signals.attachments} file${signals.attachments === 1 ? '' : 's'}`
                      : ''
                    return (
                      <button
                        key={e.id}
                        className={`entry-item ${selectedEntryId === e.id ? 'active' : ''}${imageUrl ? ' has-thumbnail' : ''}`}
                        onClick={() => { onSelectEntry(e.id); onCloseMobile() }}
                        data-testid={`entry-list-item-${e.id}`}
                        data-workspace-entry-date={e.dateBucket}
                        style={{ '--row-index': index } as React.CSSProperties}
                      >
                        {image && imageUrl ? <span className="entry-thumbnail"><img src={imageUrl} alt="" loading="lazy" /></span> : null}
                        <time className="entry-date-marker" dateTime={e.dateBucket}>
                          <strong>{dateDay.format(new Date(e.createdDatetime))}</strong>
                          <small>{dateMonth.format(new Date(e.createdDatetime))}</small>
                        </time>
                        <div className="entry-main-copy">
                          <div className="title-sm" title={displayTitle}>{displayTitle}</div>
                          <p className="muted tiny">{dateOnly.format(new Date(e.createdDatetime))}</p>
                        </div>
                        <div className="entry-signal-row">
                          {pill.label !== displayTitle && <span className="entry-context-label">{pill.label}</span>}
                          {signalSummary ? <span className="entry-signal summary">{signalSummary}</span> : null}
                          <span className={`entry-signal ${signals?.failed ? 'danger' : signals?.pending ? 'warning' : 'success'}`}>
                            {syncLabel}
                          </span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </section>
            </>
          ) : isProtocolsMode ? (
            <section className="sidebar-section sidebar-protocols-section">
              <div className="section-title">Protocols</div>
              <div className="muted tiny" style={{ marginBottom: 6 }}>
                Showing {protocols.length} item{protocols.length === 1 ? '' : 's'}
              </div>
              <div className="entry-list" data-testid="protocol-list">
                {protocols.length === 0 && (
                  <div className="muted tiny">No protocols yet. Create one to get started.</div>
                )}
                {protocols.map((protocol, index) => (
                  <button
                    key={protocol.id}
                    className={`entry-item ${selectedProtocolId === protocol.id ? 'active' : ''}`}
                    onClick={() => { onSelectProtocol(protocol.id); onCloseMobile() }}
                    data-testid={`protocol-list-item-${protocol.id}`}
                    style={{ '--row-index': index } as React.CSSProperties}
                  >
                    <div>
                      <div className="title-sm">{protocol.title}</div>
                      <p className="muted tiny">Updated {dateOnly.format(new Date(protocol.lastEditedDatetime))}</p>
                    </div>
                    {protocol.tags[0] ? (
                      <div className="pill ghost-pill">{protocol.tags[0]}</div>
                    ) : (
                      <div className="pill soft">Protocol</div>
                    )}
                  </button>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </aside>
  )
}

function MobilePwaNav({
  activePane,
  onToday,
  onEntries,
  onCapture,
  onFiles,
  onSync,
}: {
  activePane: AppPane
  onToday: () => void
  onEntries: () => void
  onCapture: () => void
  onFiles: () => void
  onSync: () => void
}) {
  return (
    <nav className="mobile-pwa-nav" aria-label="Mobile notebook navigation">
      <button className={activePane === 'entries' ? 'active' : ''} type="button" onClick={onToday} data-testid="mobile-nav-today">
        <UiIcon name="note" />
        <span>Today</span>
      </button>
      <button type="button" onClick={onEntries} data-testid="mobile-nav-entries">
        <UiIcon name="list" />
        <span>Entries</span>
      </button>
      <button className="mobile-nav-capture" type="button" onClick={onCapture} data-testid="mobile-nav-capture">
        <UiIcon name="plus" />
        <span>Capture</span>
      </button>
      <button className={activePane === 'file-hub' ? 'active' : ''} type="button" onClick={onFiles} data-testid="mobile-nav-files">
        <UiIcon name="folder" />
        <span>Files</span>
      </button>
      <button className={activePane === 'sync' ? 'active' : ''} type="button" onClick={onSync} data-testid="mobile-nav-sync">
        <UiIcon name="refresh" />
        <span>Sync</span>
      </button>
    </nav>
  )
}

function MobileCaptureAction({
  open,
  disabled,
  onClose,
  onQuickNote,
  onCaptureFiles,
}: {
  open: boolean
  disabled: boolean
  onClose: () => void
  onQuickNote: () => void
  onCaptureFiles: (files: File[]) => Promise<void>
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const cameraRef = useRef<HTMLInputElement | null>(null)
  const sheetRef = useRef<HTMLElement | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return undefined
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    sheetRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab' || !sheetRef.current) return
      const controls = Array.from(
        sheetRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])')
      ).filter((control) => control.getClientRects().length > 0)
      if (!controls.length) return
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      previousFocus?.focus()
    }
  }, [onClose, open])

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (window.localStorage.getItem('labnote.enableSmokeHooks') !== '1') return
    ;(window as unknown as { __labnoteSmokeCaptureReady?: boolean }).__labnoteSmokeCaptureReady = true
    const handleSmokeCapture = (event: Event) => {
      if (disabled) return
      const detail = (event as CustomEvent<{ files?: File[] }>).detail
      const files = Array.isArray(detail?.files) ? detail.files.filter((file) => file instanceof File) : []
      if (!files.length) return
      setBusy(true)
      void onCaptureFiles(files).finally(() => setBusy(false))
    }
    window.addEventListener('labnote:mobile-capture-files', handleSmokeCapture)
    return () => {
      window.removeEventListener('labnote:mobile-capture-files', handleSmokeCapture)
      ;(window as unknown as { __labnoteSmokeCaptureReady?: boolean }).__labnoteSmokeCaptureReady = false
    }
  }, [disabled, onCaptureFiles])

  const submitFiles = (files: File[]) => {
    if (!files.length) return
    setBusy(true)
    void onCaptureFiles(files).finally(() => setBusy(false))
  }

  return (
    <>
      {open && (
        <div className="mobile-capture-sheet-backdrop" role="presentation" onMouseDown={onClose}>
          <section
            ref={sheetRef}
            className="mobile-capture-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-capture-title"
            onMouseDown={(event) => event.stopPropagation()}
            data-testid="mobile-capture-sheet"
          >
            <div className="mobile-capture-sheet-head">
              <div>
                <span className="eyebrow">Capture</span>
                <h2 id="mobile-capture-title">Add to today</h2>
              </div>
              <button className="ghost icon-btn" type="button" onClick={onClose} aria-label="Close capture menu">
                <UiIcon name="x" />
              </button>
            </div>
            <div className="mobile-capture-options">
              <button type="button" onClick={onQuickNote} disabled={disabled || busy}>
                <UiIcon name="edit" />
                <span><strong>Write note</strong><small>Start typing in today's entry</small></span>
              </button>
              <button type="button" onClick={() => cameraRef.current?.click()} disabled={disabled || busy}>
                <UiIcon name="image" />
                <span><strong>Take photo</strong><small>Capture evidence with the camera</small></span>
              </button>
              <button type="button" onClick={() => inputRef.current?.click()} disabled={disabled || busy}>
                <UiIcon name="paperclip" />
                <span><strong>{busy ? 'Adding files...' : 'Choose files'}</strong><small>Images, PDFs, sheets, and documents</small></span>
              </button>
            </div>
          </section>
        </div>
      )}
      <input
        ref={inputRef}
        data-testid="mobile-capture-input"
        type="file"
        accept="image/*,.pdf,.csv,.tsv,.xlsx,.xls,.doc,.docx,text/*"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          submitFiles(files)
        }}
      />
      <input
        ref={cameraRef}
        data-testid="mobile-capture-camera-input"
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          submitFiles(files)
        }}
      />
    </>
  )
}

function MobileSettingsPane({
  localWorkspace,
  appInfo,
  driveConnection,
  onDisconnectDrive,
  onOpenAdvancedSettings,
  onRunDriveSync,
  syncing,
}: {
  localWorkspace: boolean
  appInfo: { name: string; version: string; platform: string } | null
  driveConnection: DriveConnectionState
  onDisconnectDrive: () => void
  onOpenAdvancedSettings: () => void
  onRunDriveSync: () => void | Promise<void>
  syncing: boolean
}) {
  const account = driveConnection.connectedAccount
  const accountName = accountDisplayName(account)
  const accountEmail = accountEmailDisplay(account)
  const lastSyncLabel = driveConnection.lastSyncAt
    ? new Date(driveConnection.lastSyncAt).toLocaleString()
    : 'All changes saved'
  const versionLabel = appInfo?.version ? `v${appInfo.version}` : 'Installed app'
  const platformLabel = appInfo?.platform ?? 'This device'

  return (
    <main className="panel editor mobile-settings-pane" data-testid="mobile-settings-pane">
      <div className="connected-page-head compact">
        <div>
          <div className="eyebrow">Settings</div>
          <h1>Notebook settings</h1>
          <p>{localWorkspace ? 'Local notebook and offline writing.' : 'Account, Drive, and offline writing.'}</p>
        </div>
        {!localWorkspace && <button className="accent" type="button" onClick={() => void onRunDriveSync()} disabled={syncing}>
          <UiIcon name="refresh" />
          {syncing ? 'Syncing' : 'Sync now'}
        </button>}
      </div>

      <section className="mobile-settings-list" aria-label="Notebook settings">
        <div className="mobile-settings-card account">
          <div className="drive-avatar">{localWorkspace ? <UiIcon name="note" /> : account?.picture ? <img src={account.picture} alt="" /> : accountName.slice(0, 1).toUpperCase()}</div>
          <div>
            <span>{localWorkspace ? 'Workspace' : 'Signed in'}</span>
            <strong>{localWorkspace ? 'Local notebook' : accountName}</strong>
            <small>{localWorkspace ? 'Saved in this browser' : accountEmail}</small>
          </div>
          {!localWorkspace && <button className="ghost danger-text" type="button" onClick={onDisconnectDrive}>Sign out</button>}
        </div>

        <div className="mobile-settings-card">
          <UiIcon name={localWorkspace ? 'device' : 'drive'} />
          <div>
            <span>{localWorkspace ? 'Workspace identity' : 'Drive notebook'}</span>
            <strong>{localWorkspace ? `Local notebook · ${LOCAL_WORKSPACE_SCOPE}` : driveConnection.folderName || DRIVE_ROOT_FOLDER}</strong>
            <small>{localWorkspace ? 'Available offline' : driveConnection.status === 'ready' ? 'Connected' : driveConnection.status}</small>
          </div>
        </div>

        <div className="mobile-settings-card">
          <UiIcon name="save" />
          <div>
            <span>Offline access</span>
            <strong>Available on this device</strong>
            <small>Keep writing without internet.</small>
          </div>
        </div>

        <div className="mobile-settings-card">
          <UiIcon name="refresh" />
          <div>
            <span>{localWorkspace ? 'Cloud sync' : 'Last sync'}</span>
            <strong>{localWorkspace ? 'Off' : lastSyncLabel}</strong>
            <small>{localWorkspace ? 'This workspace makes no cloud requests.' : 'Saved to Google Drive.'}</small>
          </div>
        </div>

        <details className="mobile-settings-card mobile-settings-disclosure">
          <summary>
              <UiIcon name="sliders" />
              <div>
                <span>Advanced</span>
                <strong>Backup and troubleshooting</strong>
                <small>{versionLabel} · {platformLabel}</small>
              </div>
          </summary>
          <button className="ghost" type="button" onClick={onOpenAdvancedSettings}>Open Advanced</button>
        </details>
      </section>
    </main>
  )
}

interface EditorPaneProps {
  entry?: Entry
  project?: Project
  experiment?: Experiment
  localWorkspace: boolean
  driveConnected: boolean
  openEntries: Entry[]
  allEntries: Entry[]
  selectedEntryId: string
  onSelectEntry: (id: string) => void
  onCloseEntryTab: (id: string) => void
  projectTagOptions: string[]
  experimentTagOptions: string[]
  onAddProjectTagOption: (value: string) => void
  onAddExperimentTagOption: (value: string) => void
  masterSyncPath: string
  attachments: Attachment[]
  attachmentUrls: Record<string, string>
  fileBoxItems: FileBoxItem[]
  transferRecords: TransferRecord[]
  onUpdateEntry: (entryId: string, content: Block[]) => void
  onUpdateEntryMeta: (entryId: string, updates: Partial<Entry>) => void
  onAddAttachments: (entryId: string, files: File[]) => Promise<Attachment[]>
  onQueueFileBoxFiles: (entryId: string, files: File[]) => Promise<void>
  onAttachFileBoxItem: (itemId: string) => void
  onRejectFileBoxItem: (itemId: string) => void
  onRunDriveSync: () => void
  onAddFileDestination: (entryId: string, val: { path: string; label?: string }) => Attachment
  onDownloadAttachment: (attachmentId: string) => void
  onOpenAttachment: (attachmentId: string) => void
  onRemoveLocalAttachmentCopy: (attachmentId: string) => void
  onDeleteEntry: (entryId: string) => void
  onEnqueueChange: (entryId: string, blockIds: string[], timestamp: string) => void
  onAutoSaveEntry: (entryId: string, content: Block[]) => Promise<void>
  changeQueue: ChangeQueueItem[]
  syncing: boolean
  onSyncNow: (includeFailed: boolean) => void
  autoEditEntryId: string | null
  onConsumeAutoEdit: () => void
  onExportExperiment: (experimentId: string, format: 'markdown' | 'pdf') => Promise<void>
  onOpenMobileNav: () => void
  onCreateEntryForDate: (dateBucket: string) => void
  todayDateBucket: string
}

interface ProtocolPaneProps {
  protocol?: Protocol
  onUpdateProtocol: (protocolId: string, content: Block[]) => void
  onUpdateProtocolMeta: (protocolId: string, updates: Partial<Protocol>) => void
  onOpenMobileNav: () => void
}

function EditorPane({
  entry,
  project,
  experiment,
  localWorkspace,
  openEntries,
  allEntries,
  selectedEntryId,
  onSelectEntry,
  onCloseEntryTab,
  projectTagOptions,
  experimentTagOptions,
  onAddProjectTagOption,
  onAddExperimentTagOption,
  masterSyncPath,
  attachments,
  attachmentUrls,
  fileBoxItems,
  transferRecords,
  onUpdateEntry,
  onUpdateEntryMeta,
  onAddAttachments,
  onQueueFileBoxFiles,
  onAttachFileBoxItem,
  onRejectFileBoxItem,
  onRunDriveSync,
  onAddFileDestination,
  onDownloadAttachment,
  onOpenAttachment,
  onRemoveLocalAttachmentCopy,
  onDeleteEntry,
  onEnqueueChange,
  onAutoSaveEntry,
  changeQueue,
  syncing,
  onSyncNow,
  autoEditEntryId,
  onConsumeAutoEdit,
  onExportExperiment,
  onOpenMobileNav,
  onCreateEntryForDate,
  todayDateBucket,
}: EditorPaneProps) {
  const [exporting, setExporting] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [entryMenuOpen, setEntryMenuOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<EntryTabId>('note')
  const [previewImage, setPreviewImage] = useState<{ src: string; title: string } | null>(null)
  useEffect(() => {
    if (!previewImage) return
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setPreviewImage(null) }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [previewImage])
  const [headerCollapsed, setHeaderCollapsed] = useState(false)
  const [contextCollapsed, setContextCollapsed] = useState(false)
  const [confirmDeleteEntry, setConfirmDeleteEntry] = useState(false)
  const [editor] = useState<HistoryReactEditor>(() =>
    withHistory(withChecklists(withReact(createEditor() as ReactEditor))) as HistoryReactEditor
  )
  const [tabsViewOpen, setTabsViewOpen] = useState(false)
  const lastEntryIdRef = useRef<string | null>(null)
  const [editorRevision, setEditorRevision] = useState(0)
  const [editorValue, setEditorValue] = useState<Descendant[]>(
    () => blocksToSlate(getNoteBlocksForEntry(entry))
  )
  const [workbookData, setWorkbookData] = useState<string[][]>(() => getWorkbookDataForEntry(entry))
  const [workbookStyles, setWorkbookStyles] = useState<WorkbookCellStyles>(() => getWorkbookStylesForEntry(entry))
  const focusEditor = useCallback(() => {
    const editable = typeof document !== 'undefined'
      ? document.querySelector<HTMLElement>('[data-testid="slate-editor"]')
      : null
    if (!editable?.isConnected) return

    try {
      const start = Editor.start(editor, [])
      Transforms.select(editor, start)
      editable.focus({ preventScroll: true })
    } catch {
      // Slate can briefly expose an empty root while switching entries; focus will retry on the next edit action.
    }
  }, [editor])

  const scheduleEditorFocus = useCallback(() => {
    if (typeof window === 'undefined') return
    window.requestAnimationFrame(() => {
      window.setTimeout(() => focusEditor(), 0)
    })
  }, [focusEditor])

  useEffect(() => {
    if (!entry) return
    const isNewEntry = lastEntryIdRef.current !== entry.id
    if (isNewEntry) {
      lastEntryIdRef.current = entry.id
      setIsEditing(false)
      setEditorValue(blocksToSlate(getNoteBlocksForEntry(entry)))
      setWorkbookData(getWorkbookDataForEntry(entry))
      setWorkbookStyles(getWorkbookStylesForEntry(entry))
      setActiveTab('note')
      setConfirmDeleteEntry(false)
      return
    }
    if (!isEditing) {
      setEditorValue(blocksToSlate(getNoteBlocksForEntry(entry)))
      setWorkbookData(getWorkbookDataForEntry(entry))
      setWorkbookStyles(getWorkbookStylesForEntry(entry))
    }
  }, [entry, isEditing])

  useEffect(() => {
    if (!entry) return
    if (autoEditEntryId && entry.id === autoEditEntryId) {
      setActiveTab('note')
      setIsEditing(true)
      scheduleEditorFocus()
      onConsumeAutoEdit()
    }
  }, [autoEditEntryId, entry, onConsumeAutoEdit, scheduleEditorFocus])

  useEffect(() => {
    if (!isEditing || activeTab !== 'note') return
    scheduleEditorFocus()
  }, [activeTab, isEditing, scheduleEditorFocus])

  useEffect(() => {
    if (activeTab === 'workbook') {
      setContextCollapsed(true)
    }
  }, [activeTab])

  useEffect(() => {
    document.body.classList.toggle('entry-editing', isEditing)
    return () => document.body.classList.remove('entry-editing')
  }, [isEditing])

  const attachmentMap = useMemo(
    () => Object.fromEntries(attachments.map((a) => [a.id, a])),
    [attachments]
  )

  const pendingCount = changeQueue.filter((c) => c.status === 'pending').length
  const failedCount = changeQueue.filter((c) => c.status === 'failed').length
  const hasWork = pendingCount > 0 || failedCount > 0
  const imageCount = attachments.filter((a) => a.type === 'image').length
  const fileCount = attachments.length - imageCount
  const latestAttachments = attachments.slice(0, 3)
  const hasWorkbook = workbookHasContent(workbookData)
  const syncedLabel = 'Saved locally'
  const syncedHint = 'Stored in this notebook folder'
  const storedEntryTitle = entry?.title?.trim() ?? ''
  const formattedEntryDate = entry ? dateOnly.format(new Date(entry.createdDatetime)) : ''
  const titleIsGeneratedDate = storedEntryTitle === formattedEntryDate || /^\w{3} \d{1,2}, \d{4}$/.test(storedEntryTitle)
  const pageTitle = (!storedEntryTitle || titleIsGeneratedDate || storedEntryTitle === "Today's Entry")
    ? experiment?.title ?? project?.title ?? (entry?.isDaily ? 'Daily entry' : 'Notebook entry')
    : storedEntryTitle
  const saveStateLabel = syncing
    ? 'Saving...'
    : failedCount
      ? `${failedCount} sync issue${failedCount === 1 ? '' : 's'}`
      : pendingCount
        ? 'Saving...'
        : syncedLabel
  const headerTagSummary = Array.from(
    new Set([
      ...(entry?.projectTags ?? []),
      ...(entry?.experimentTags ?? []),
    ])
  ).filter((tag) => tag !== project?.title)
  const visibleHeaderTags = headerTagSummary.slice(0, 2)
  const hiddenHeaderTagCount = Math.max(0, headerTagSummary.length - visibleHeaderTags.length)
  const hasNoteContent = useMemo(
    () => getNoteBlocksForEntry(entry).some((block) => {
      if (block.type !== 'paragraph' && block.type !== 'heading') return true
      return blockToSearchText(block).replace(/\s+/g, ' ').trim().length > 0
    }),
    [entry]
  )
  const blankCameraInputRef = useRef<HTMLInputElement | null>(null)
  const blankFileInputRef = useRef<HTMLInputElement | null>(null)
  const entryFilesInputRef = useRef<HTMLInputElement | null>(null)
  const experimentRevisionInputRef = useRef<HTMLInputElement | null>(null)
  const figuresInputRef = useRef<HTMLInputElement | null>(null)
  const [packageAttachStatus, setPackageAttachStatus] = useState('')

  const addBlankNoteFiles = useCallback((files: File[]) => {
    if (!entry || !files.length) return
    void onAddAttachments(entry.id, files)
  }, [entry, onAddAttachments])

  const handleEntryTabKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>, currentTab: (typeof ENTRY_TAB_ORDER)[number]) => {
    const currentIndex = ENTRY_TAB_ORDER.indexOf(currentTab)
    let nextIndex = currentIndex
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % ENTRY_TAB_ORDER.length
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + ENTRY_TAB_ORDER.length) % ENTRY_TAB_ORDER.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = ENTRY_TAB_ORDER.length - 1
    else return
    event.preventDefault()
    const nextTab = ENTRY_TAB_ORDER[nextIndex]
    setActiveTab(nextTab)
    window.requestAnimationFrame(() => document.getElementById(`entry-tab-${nextTab}`)?.focus())
  }, [])

  const handleUpdateBlock = useCallback(
    (updated: Block) => {
      if (!entry) return
      const timestamp = new Date().toISOString()
      const next = entry.content.map((b) =>
        b.id === updated.id ? { ...updated, updatedAt: timestamp, updatedBy: 'me' } : b
      )
      onUpdateEntry(entry.id, next)
      onEnqueueChange(entry.id, [updated.id], timestamp)
    },
    [entry, onUpdateEntry, onEnqueueChange]
  )

  const viewSections = useMemo(() => {
    const blocks = getNoteBlocksForEntry(entry)
    const sections: Array<{ key: string; blocks: Block[] }> = []
    let current: { key: string; blocks: Block[] } | null = null

    for (const block of blocks) {
      if (block.type === 'heading' && block.level === 2) {
        current = { key: block.id, blocks: [block] }
        sections.push(current)
        continue
      }

      if (!current) {
        current = { key: 'intro', blocks: [] }
        sections.push(current)
      }

      current.blocks.push(block)
    }

    return sections
  }, [entry])

  const commitEdits = useCallback(async (exitEdit = false) => {
    if (!entry || !isEditing) return
    const timestamp = new Date().toISOString()
    const noteBlocks = slateToBlocks(editor.children as Descendant[]).map((block) => ({ ...block, updatedAt: timestamp, updatedBy: 'me' }))
    const existingWorkbook = getWorkbookBlock(entry)
    const compactWorkbook = compactWorkbookData(workbookData)
    const compactStyles = compactWorkbookStyles(workbookStyles, compactWorkbook)
    const workbookBlock: Block | null = compactWorkbook.length
      ? { id: existingWorkbook?.id ?? newId('b-workbook-'), type: 'workbook', title: 'Workbook', data: compactWorkbook, ...(Object.keys(compactStyles).length ? { styles: compactStyles } : {}), updatedAt: timestamp, updatedBy: 'me' }
      : null
    const updatedBlocks = workbookBlock ? [...noteBlocks, workbookBlock] : noteBlocks
    onUpdateEntry(entry.id, updatedBlocks)
    onEnqueueChange(entry.id, updatedBlocks.map((block) => block.id), timestamp)
    await onAutoSaveEntry(entry.id, updatedBlocks)
    if (exitEdit) setIsEditing(false)
  }, [editor, entry, isEditing, onAutoSaveEntry, onEnqueueChange, onUpdateEntry, workbookData, workbookStyles])

  useEffect(() => {
    window.__easyLabCommitEdits = () => commitEdits(false)
    const flush = () => { void commitEdits(false) }
    window.addEventListener('pagehide', flush)
    return () => {
      if (window.__easyLabCommitEdits) delete window.__easyLabCommitEdits
      window.removeEventListener('pagehide', flush)
    }
  }, [commitEdits])

  const tutorialSteps: TutorialStep[] = useMemo(
    () => [
      {
        selector: '[data-testid="tabs-view-toggle"]',
        title: 'Tab navigator',
        description: 'Use Tabs view to switch quickly between open entries and browse the full notebook list.',
      },
      {
        selector: '[data-testid="entry-date-bucket"]',
        title: 'Entry context',
        description: 'This date bucket shows which entry is active in the current editor panel.',
      },
      {
        selector: '[data-testid="editor-tab-note"]',
        title: 'Note tab',
        description: 'Main writing space for protocols, observations, and decisions.',
      },
      {
        selector: '[data-testid="edit-note-btn"]',
        title: 'Enter edit mode',
        description: 'Click Edit to switch from read mode into the rich editor.',
      },
      {
        selector: '[data-testid="editor-toolbar"]',
        title: 'Formatting toolbar',
        description: 'In edit mode, apply fonts, highlights, emphasis, alignment, and structured blocks.',
      },
      {
        selector: '[data-testid="editor-tab-files"]',
        title: 'Files tab',
        description: 'Review and manage uploaded attachments linked to this note.',
      },
      {
        selector: '[data-testid="editor-tab-workbook"]',
        title: 'Workbook tab',
        description: 'Paste spreadsheet-style data into the day entry only when the entry needs tabular calculations or raw values.',
      },
      {
        selector: '[data-testid="editor-tab-details"]',
        title: 'Details tab',
        description: 'Manage tags and entry settings.',
      },
      {
        selector: '[data-testid="entry-tags-inline"]',
        title: 'Inline tags',
        description: 'Apply project and experiment tags directly from the main editor header.',
      },
      {
        selector: '[data-testid="sync-status-chip"]',
        title: 'Sync status',
        description: 'Tracks whether this entry is synced, pending, syncing, or failed.',
      },
      {
        selector: '[data-testid="export-pdf"]',
        title: 'Export output (final step)',
        description: 'Export experiment records to PDF after review and tagging are complete.',
      },
    ],
    []
  )

  if (!entry) {
    return (
      <main className="panel editor">
        <div className="empty">Select or create a note to get started.</div>
      </main>
    )
  }

  const handleSave = () => { void commitEdits(true) }

  const handleDrop: React.DragEventHandler = (event) => {
    event.preventDefault()
    const files = Array.from(event.dataTransfer.files)
    void (async () => {
      const saved = await onAddAttachments(entry.id, files)
      if (!isEditing) return
      const blocks: Block[] = saved.map((att) => {
        const blockId = newId('b-')
        if (att.type === 'image') return { id: blockId, type: 'image', attachmentId: att.id, caption: att.filename }
        return { id: blockId, type: 'file', attachmentId: att.id, label: att.filename }
      })
      insertAttachmentMetaBlocks(editor, blocks)
    })()
  }

  const handlePaste: React.ClipboardEventHandler = (event) => {
    const files = Array.from(event.clipboardData.files)
    if (files.length) {
      event.preventDefault()
      void (async () => {
        const saved = await onAddAttachments(entry.id, files)
        if (!isEditing) return
        const blocks: Block[] = saved.map((att) => {
          const blockId = newId('b-')
          if (att.type === 'image') return { id: blockId, type: 'image', attachmentId: att.id, caption: att.filename }
          return { id: blockId, type: 'file', attachmentId: att.id, label: att.filename }
        })
        insertAttachmentMetaBlocks(editor, blocks)
      })()
    }
  }

  return (
    <main className="panel editor" onDrop={handleDrop} onDragOver={(e) => e.preventDefault()} onPaste={handlePaste}>
      <div className={`editor-header ${headerCollapsed ? 'collapsed' : ''}`} data-testid="editor-header">
        <div className="editor-header-inner">
          <div className="entry-tabs-row">
            {openEntries.length > 1 && (
              <div className="entry-tabs" role="tablist" aria-label="Open entries">
                {openEntries.map((tab) => {
                  const tabTestId = tab.dateBucket ? `entry-tab-${tab.dateBucket}` : `entry-tab-${tab.id}`
                  return (
                  <div key={tab.id} className={`entry-tab ${selectedEntryId === tab.id ? 'active' : ''}`}>
                    <button
                      type="button"
                      className="entry-tab-main"
                      role="tab"
                      aria-selected={selectedEntryId === tab.id}
                      onClick={() => onSelectEntry(tab.id)}
                      data-testid={tabTestId}
                    >
                      <span className="tab-title">{tab.title}</span>
                      <span className="tab-date">{tab.dateBucket}</span>
                    </button>
                    <button
                      type="button"
                      className="entry-tab-close"
                      onClick={() => onCloseEntryTab(tab.id)}
                      aria-label={`Close ${tab.title}`}
                      disabled={openEntries.length <= 1}
                    >
                      x
                    </button>
                  </div>
                  )
                })}
              </div>
            )}
            <button
              className={`pill soft tabs-view-toggle ${tabsViewOpen ? 'active-pill' : ''}`}
              type="button"
              onClick={() => setTabsViewOpen((prev) => !prev)}
              data-testid="tabs-view-toggle"
              aria-expanded={tabsViewOpen}
            >
              Tabs view
            </button>
          </div>
          {tabsViewOpen && (
            <div className="tabs-view-panel" data-testid="tabs-view">
              <div className="tabs-view-head">
                <div>
                  <div className="section-title">Open tabs</div>
                  <div className="muted tiny">Showing {openEntries.length} open tab{openEntries.length === 1 ? '' : 's'}.</div>
                </div>
                <button
                  className="pill soft"
                  type="button"
                  onClick={() => setTabsViewOpen(false)}
                  data-testid="tabs-view-close"
                >
                  Close
                </button>
              </div>
              <div className="tabs-view-slide-grid">
                {openEntries.map((tab, index) => {
                  const previewLines = entryPreviewLines(tab, 3)
                  return (
                    <div
                      key={`panel-${tab.id}`}
                      className={`tabs-view-slide ${selectedEntryId === tab.id ? 'active' : ''}`}
                      data-testid={`tabs-view-slide-${tab.id}`}
                      style={{ '--stagger': index } as React.CSSProperties}
                    >
                      <button
                        type="button"
                        className="tabs-view-slide-main"
                        onClick={() => onSelectEntry(tab.id)}
                        aria-pressed={selectedEntryId === tab.id}
                      >
                        <div className="tabs-view-slide-header">
                          <span className="tabs-view-slide-title">{tab.title}</span>
                          <span className="tabs-view-slide-date">{tab.dateBucket}</span>
                        </div>
                        <div className="tabs-view-slide-body">
                          {previewLines.map((line, lineIdx) => (
                            <div key={`${tab.id}-line-${lineIdx}`} className="tabs-view-slide-line">
                              <span className="tabs-view-slide-text">{line}</span>
                            </div>
                          ))}
                        </div>
                        <div className="tabs-view-slide-footer">
                          <span>Slide {index + 1}</span>
                          {selectedEntryId === tab.id && <span className="tabs-view-slide-active">Active</span>}
                        </div>
                      </button>
                      <button
                        type="button"
                        className="tabs-view-slide-close"
                        onClick={() => onCloseEntryTab(tab.id)}
                        aria-label={`Close ${tab.title}`}
                        disabled={openEntries.length <= 1}
                      >
                        x
                      </button>
                    </div>
                  )
                })}
                {openEntries.length === 0 && <div className="muted tiny">No open tabs yet.</div>}
              </div>
              <div className="tabs-view-head">
                <div>
                  <div className="section-title">Browse entries</div>
                  <div className="muted tiny">Showing {allEntries.length} total entries.</div>
                </div>
              </div>
              <div className="tabs-view-list">
                {allEntries.length === 0 && <div className="muted tiny">No entries available.</div>}
                {allEntries.map((entryItem) => (
                  <button
                    key={`browse-${entryItem.id}`}
                    className={`entry-item ${selectedEntryId === entryItem.id ? 'active' : ''}`}
                    onClick={() => onSelectEntry(entryItem.id)}
                  >
                    <div>
                      <div className="title-sm">{entryItem.title}</div>
                      <p className="muted tiny">{dateOnly.format(new Date(entryItem.createdDatetime))}</p>
                    </div>
                    {entryItem.experimentTags?.[0] ? (
                      <div className="pill ghost-pill">{entryItem.experimentTags[0]}</div>
                    ) : entryItem.projectTags?.[0] ? (
                      <div className="pill ghost-pill">{entryItem.projectTags[0]}</div>
                    ) : entryItem.tags[0] ? (
                      <div className="pill ghost-pill">{entryItem.tags[0]}</div>
                    ) : (
                      <div className="pill soft">Entry</div>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="breadcrumb-row">
            <button
              className="ghost icon-btn mobile-open-sidebar"
              type="button"
              onClick={onOpenMobileNav}
              aria-label="Open navigation"
              data-testid="mobile-open-sidebar"
            >
              <span className="icon"><UiIcon name="list" /></span>
              Menu
            </button>
            <div className="breadcrumbs">
              <span>Notebook</span>
              <span>/</span>
              <span>{entry.isDaily ? (entry.dateBucket === todayDateBucket ? 'Today' : 'Daily entry') : project?.title ?? 'Entry'}</span>
              <span className="pill soft" data-testid="entry-date-bucket">{entry.dateBucket}</span>
              <span className={`status-chip ${syncing || hasWork ? 'warning' : 'success'}`} data-testid="sync-status-chip">
                {syncing ? 'Syncing' : failedCount ? `${failedCount} failed` : pendingCount ? `${pendingCount} queued` : syncedLabel}
              </span>
            </div>

            <div className="editor-actions">
              <button
                className="accent icon-btn new-entry-action"
                type="button"
                onClick={() => onCreateEntryForDate(todayDateBucket)}
                title="Open today’s entry for writing"
                data-testid="new-entry-action"
              >
                <span className="icon"><UiIcon name="plus" /></span>
                New entry
              </button>
              <div className={`entry-more-menu ${entryMenuOpen ? 'open' : ''}`}>
                <button
                  className="ghost icon-btn"
                  type="button"
                  aria-label="More entry actions"
                  aria-haspopup="menu"
                  aria-expanded={entryMenuOpen}
                  data-testid="entry-more-trigger"
                  onClick={() => setEntryMenuOpen((open) => !open)}
                >
                  <span className="icon"><UiIcon name="more" /></span>
                  More
                </button>
                {entryMenuOpen && <div className="entry-more-popover" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="browse-entries-action"
                    onClick={() => { setTabsViewOpen(true); setEntryMenuOpen(false) }}
                  >
                    <UiIcon name="list" />
                    Browse entries
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setActiveTab('details'); setEntryMenuOpen(false) }}>
                    <UiIcon name="tag" />
                    Details
                  </button>
                  {(pendingCount > 0 || failedCount > 0) && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="sync-action"
                      onClick={() => { onSyncNow(failedCount > 0); setEntryMenuOpen(false) }}
                      disabled={syncing}
                    >
                      <UiIcon name="refresh" />
                      {failedCount > 0 ? 'Retry sync' : 'Sync now'}
                    </button>
                  )}
                  {experiment && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={exporting}
                        data-testid="export-pdf"
                        onClick={async () => {
                          setEntryMenuOpen(false)
                          setExporting(true)
                          try {
                            await onExportExperiment(experiment.id, 'pdf')
                          } finally {
                            setExporting(false)
                          }
                        }}
                      >
                        <UiIcon name="download" />
                        Export PDF
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={exporting}
                        data-testid="export-md"
                        onClick={async () => {
                          setEntryMenuOpen(false)
                          setExporting(true)
                          try {
                            await onExportExperiment(experiment.id, 'markdown')
                          } finally {
                            setExporting(false)
                          }
                        }}
                      >
                        <UiIcon name="download" />
                        Export Markdown
                      </button>
                    </>
                  )}
                  <GuidedTutorial
                    steps={tutorialSteps}
                    startLabel="Open tutorial"
                    onStart={() => {
                      setEntryMenuOpen(false)
                      setHeaderCollapsed(false)
                      setActiveTab('note')
                    }}
                  />
                </div>}
              </div>
              {isEditing ? (
                <div className="edit-actions">
                  <button
                    className="ghost icon-btn"
                    onClick={() => {
                      setIsEditing(false)
                      setEditorValue(blocksToSlate(getNoteBlocksForEntry(entry)))
                      setWorkbookData(getWorkbookDataForEntry(entry))
                      setWorkbookStyles(getWorkbookStylesForEntry(entry))
                    }}
                  >
                    <span className="icon"><UiIcon name="x" /></span>
                    Cancel
                  </button>
                  <button className="accent icon-btn done-edit-btn" onClick={handleSave} data-testid="entry-save">
                    <span className="icon"><UiIcon name="save" /></span>
                    Save
                  </button>
                </div>
              ) : hasNoteContent ? (
                <button className="accent icon-btn" onClick={() => setIsEditing(true)} data-testid="edit-note-btn">
                  <span className="icon"><UiIcon name="edit" /></span>
                  Edit
                </button>
              ) : null}
            </div>
          </div>
          <div className="journal-page-title" data-testid="journal-page-title">
            <div>
              <p>{entry.isDaily ? dateOnly.format(new Date(entry.createdDatetime)) : project?.title ?? 'Notebook'}</p>
              <h1>{pageTitle}</h1>
            </div>
            <div className="journal-page-status">
              <span className={`status-chip ${syncing || hasWork ? 'warning' : 'success'}`}>
                <UiIcon name={syncing ? 'refresh' : 'check'} />
                {saveStateLabel}
              </span>
              <small>{syncing ? 'Saving now' : syncedHint}</small>
            </div>
          </div>
          <button
            className={`entry-metadata-summary ${headerTagSummary.length === 0 ? 'is-empty' : ''}`}
            type="button"
            onClick={() => setActiveTab('details')}
            data-testid="entry-tags-inline"
            aria-label="Open entry details and tags"
          >
            {project?.title ? <span className="entry-project-link">{project.title}</span> : null}
            {visibleHeaderTags.map((tag) => (
              <span key={`header-tag-${tag}`} className="entry-method-tag">{tag}</span>
            ))}
            {hiddenHeaderTagCount > 0 ? <span className="entry-tag-overflow">+{hiddenHeaderTagCount} more</span> : null}
            {headerTagSummary.length > 0 ? <span className="entry-mobile-tag-overflow">+{headerTagSummary.length} more</span> : null}
            {headerTagSummary.length === 0 && !project?.title ? <span>Add project and tags</span> : null}
          </button>
          <div className="meta-row">
            <span className="muted tiny">Edited {dateOnly.format(new Date(entry.lastEditedDatetime))}</span>
          </div>
          <div className="editor-tabs" role="tablist">
            <button
              id="entry-tab-note"
              type="button"
              className={`tab-button ${activeTab === 'note' ? 'active' : ''}`}
              onClick={() => setActiveTab('note')}
              role="tab"
              aria-selected={activeTab === 'note'}
              aria-controls="entry-panel-note"
              tabIndex={activeTab === 'note' ? 0 : -1}
              onKeyDown={(event) => handleEntryTabKeyDown(event, 'note')}
              data-testid="editor-tab-note"
            >
              <span className="icon"><UiIcon name="note" /></span>
              Note
            </button>
            <button
              id="entry-tab-files"
              type="button"
              className={`tab-button ${activeTab === 'files' ? 'active' : ''}`}
              onClick={() => setActiveTab('files')}
              role="tab"
              aria-selected={activeTab === 'files'}
              aria-controls="entry-panel-files"
              tabIndex={activeTab === 'files' ? 0 : -1}
              onKeyDown={(event) => handleEntryTabKeyDown(event, 'files')}
              data-testid="editor-tab-files"
            >
              <span className="icon"><UiIcon name="folder" /></span>
              Files
            </button>
            <button
              id="entry-tab-details"
              type="button"
              className={`tab-button ${activeTab === 'details' ? 'active' : ''}`}
              onClick={() => setActiveTab('details')}
              role="tab"
              aria-selected={activeTab === 'details'}
              aria-controls="entry-panel-details"
              tabIndex={activeTab === 'details' ? 0 : -1}
              onKeyDown={(event) => handleEntryTabKeyDown(event, 'details')}
              data-testid="editor-tab-details"
            >
              <span className="icon"><UiIcon name="tag" /></span>
              Details
            </button>
          </div>
        </div>
      </div>

      <div className={`editor-workspace ${contextCollapsed ? 'context-collapsed' : ''} ${activeTab === 'workbook' ? 'workbook-active' : ''}`}>
        <aside className="entry-browser-rail" aria-label="Entries">
          <div className="entry-browser-head">
            <div>
              <div className="section-title">Entries</div>
              <div className="muted tiny">{allEntries.length} notebook records</div>
            </div>
            <button className="ghost subtle" type="button" onClick={() => setTabsViewOpen((prev) => !prev)}>
              Browse
            </button>
          </div>
          <div className="entry-browser-list">
            {allEntries.slice(0, 8).map((item) => {
              const tag = item.experimentTags?.[0] ?? item.projectTags?.[0] ?? item.tags[0]
              return (
                <button
                  key={`rail-${item.id}`}
                  type="button"
                  className={`entry-browser-item ${item.id === selectedEntryId ? 'active' : ''}`}
                  onClick={() => onSelectEntry(item.id)}
                >
                  <span className="entry-browser-date">{item.dateBucket}</span>
                  <strong>{item.title}</strong>
                  <span className="entry-browser-meta">
                    {tag ? <span className="pill soft">{tag}</span> : <span>General note</span>}
                    <span className="status-dot success" aria-hidden="true" />
                  </span>
                </button>
              )
            })}
          </div>
        </aside>

        <div className="editor-main-stack">
          {failedCount > 0 && (
            <div className="sync-recovery-banner" data-testid="sync-recovery-banner">
              <div>
                <strong>{failedCount} sync issue{failedCount === 1 ? '' : 's'} need review</strong>
                <span>Your edits are saved locally. Retry the folder save.</span>
              </div>
              <button className="ghost subtle" type="button" onClick={() => onSyncNow(true)} disabled={syncing}>
                <span className="icon"><UiIcon name="refresh" /></span>
                Retry
              </button>
            </div>
          )}

      {activeTab === 'note' && !isEditing && (
        <div id="entry-panel-note" className="blocks" data-testid="entry-view" key={`entry-view-${entry.id}`} role="tabpanel" aria-labelledby="entry-tab-note">
          {!hasNoteContent ? (
            <section className="entry-empty-state" data-testid="blank-note-empty-state">
              <div className="entry-empty-icon"><UiIcon name="note" /></div>
              <div>
                <h2>No note for {dateOnly.format(new Date(entry.createdDatetime))}</h2>
                <p>Start a note or add evidence from the lab.</p>
              </div>
              <div className="entry-empty-actions">
                <button className="accent" type="button" onClick={() => { setIsEditing(true); scheduleEditorFocus() }}>
                  <UiIcon name="edit" />
                  Write note
                </button>
                <button className="ghost" type="button" onClick={() => blankCameraInputRef.current?.click()}>
                  <UiIcon name="image" />
                  Take photo
                </button>
                <button className="ghost" type="button" onClick={() => blankFileInputRef.current?.click()}>
                  <UiIcon name="paperclip" />
                  Add files
                </button>
              </div>
              <input
                ref={blankCameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                data-testid="blank-note-camera-input"
                onChange={(event) => {
                  addBlankNoteFiles(Array.from(event.currentTarget.files ?? []))
                  event.currentTarget.value = ''
                }}
              />
              <input
                ref={blankFileInputRef}
                type="file"
                accept="image/*,.pdf,.csv,.tsv,.xlsx,.xls,.doc,.docx,text/*"
                multiple
                hidden
                data-testid="blank-note-files-input"
                onChange={(event) => {
                  addBlankNoteFiles(Array.from(event.currentTarget.files ?? []))
                  event.currentTarget.value = ''
                }}
              />
            </section>
          ) : viewSections.map((section) => (
              <section key={`${entry.id}-${section.key}`} className="content-section">
                {section.blocks.map((block) => (
                  <div key={`${entry.id}-${block.id}`} className="block-shell">
                    <BlockRenderer
                      block={block}
                      attachments={attachmentMap}
                      attachmentUrls={attachmentUrls}
                      onUpdateBlock={handleUpdateBlock}
                      onPreviewImage={(src, title) => setPreviewImage({ src, title })}
                    />
                  </div>
                ))}
              </section>
            ))}
        </div>
      )}

      {activeTab === 'note' && isEditing && (
        <>
          <div id="entry-panel-note" className="editor-surface" role="tabpanel" aria-labelledby="entry-tab-note">
            <div className="editor-toolbar-dock">
              <EditorInsertBar
                editor={editor}
                revision={editorRevision}
                entryId={entry.id}
                onAddAttachments={onAddAttachments}
                onAddFileDestination={onAddFileDestination}
                onShowTags={() => setActiveTab('details')}
                syncRoot={normalizeSyncRoot(masterSyncPath)}
              />
            </div>
            <EditorAttachmentContext.Provider value={{ attachmentsById: attachmentMap, attachmentUrls }}>
              <TableEditContext.Provider value={{ isEditing }}>
                <Slate
                  key={entry.id}
                  editor={editor}
                  initialValue={editorValue}
                  onChange={(value) => {
                    setEditorValue(value)
                    setEditorRevision((rev) => rev + 1)
                  }}
                >
                  <Editable
                    renderElement={renderElement}
                    renderLeaf={renderLeaf}
                    className="slate-editor"
                    placeholder="Type your lab note..."
                    data-testid="slate-editor"
                    onPaste={(event) => {
                      const text = event.clipboardData.getData('text/plain')
                      if (!text) return
                      const table = parseTableFromClipboard(text)
                      if (!table) return
                      event.preventDefault()
                      insertTableBlock(editor, table)
                    }}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
                        const key = event.key.toLowerCase()
                        if (key === 'z') {
                          event.preventDefault()
                          if (event.shiftKey) {
                            HistoryEditor.redo(editor)
                          } else {
                            HistoryEditor.undo(editor)
                          }
                          return
                        }
                        if (key === 'y') {
                          event.preventDefault()
                          HistoryEditor.redo(editor)
                          return
                        }
                        if (key === 'b') {
                          event.preventDefault()
                          toggleMark(editor, 'bold')
                          return
                        }
                        if (key === 'i') {
                          event.preventDefault()
                          toggleMark(editor, 'italic')
                          return
                        }
                        if (key === 'u') {
                          event.preventDefault()
                          toggleMark(editor, 'underline')
                          return
                        }
                      }

                      if (event.key !== 'Enter' && event.key !== 'Backspace' && event.key !== 'Delete') return

                      const selection = editor.selection
                      if (!selection) return
                      if (handleDestructiveSelectionKey(editor, selection, event)) return

                      const checkItemEntry = Editor.above(editor, {
                        match: (n) => SlateElement.isElement(n) && n.type === 'check-item',
                      })

                      if (!checkItemEntry) return

                      const [checkItemNode, checkItemPath] = checkItemEntry
                      const checklistPath = Path.parent(checkItemPath)

                      if (event.key === 'Enter') {
                        event.preventDefault()

                        Transforms.splitNodes(editor, {
                          at: selection,
                          match: (n) => SlateElement.isElement(n) && n.type === 'check-item',
                        })

                        const newEntry = Editor.above(editor, {
                          match: (n) => SlateElement.isElement(n) && n.type === 'check-item',
                        })

                        if (newEntry) {
                          const [, newPath] = newEntry
                          Transforms.setNodes(editor, { done: false, itemId: newId('ci-'), guide: undefined }, { at: newPath })
                        }
                        return
                      }

                      if (event.key === 'Backspace') {
                        if (!Range.isCollapsed(selection)) return
                        if (!Editor.isStart(editor, selection.anchor, checkItemPath)) return
                        if (Node.string(checkItemNode).trim() !== '') return

                        event.preventDefault()

                        const checklistNode = Node.get(editor, checklistPath)
                        const itemCount =
                          SlateElement.isElement(checklistNode) && checklistNode.type === 'checklist'
                            ? checklistNode.children.length
                            : 0

                        if (itemCount <= 1) {
                          const blockId =
                            SlateElement.isElement(checklistNode) && typeof checklistNode.blockId === 'string'
                              ? checklistNode.blockId
                              : undefined
                          Transforms.removeNodes(editor, { at: checklistPath })
                          Transforms.insertNodes(
                            editor,
                            { type: 'paragraph', blockId, children: [{ text: '' }] },
                            { at: checklistPath, select: true }
                          )
                          return
                        }

                        const idx = checkItemPath[checkItemPath.length - 1] as number
                        const fallbackPath = idx > 0 ? Path.previous(checkItemPath) : checkItemPath
                        Transforms.removeNodes(editor, { at: checkItemPath })
                        Transforms.select(editor, Editor.end(editor, fallbackPath))
                      }
                    }}
                  />
                </Slate>
              </TableEditContext.Provider>
            </EditorAttachmentContext.Provider>
            <div className="editor-note-status">
              <span>Saved locally</span>
              <span>Drag, paste, or attach evidence to this entry</span>
            </div>
          </div>
        </>
      )}

      {activeTab === 'note' && (
        <section className="notebook-inline-workbook" aria-label="Entry spreadsheet" data-testid="inline-workbook">
          <div className="inline-workbook-heading">
            <div><span className="eyebrow">Live data</span><h2>Experiment table</h2></div>
            <span className="pill soft">Paste from Excel</span>
          </div>
          <WorkbookSheet
            data={workbookData}
            styles={workbookStyles}
            isEditing={isEditing}
            onRequestEdit={() => setIsEditing(true)}
            onChange={setWorkbookData}
            onStylesChange={setWorkbookStyles}
          />
        </section>
      )}

      {activeTab === 'workbook' && (
        <div id="entry-panel-workbook" className="tab-panel workbook-tab-panel" role="tabpanel" aria-labelledby="entry-tab-workbook">
          <div className="panel-card workbook-card">
            <div className="workbook-stage">
              <div className="workbook-main-pane">
                <WorkbookSheet
                  data={workbookData}
                  styles={workbookStyles}
                  isEditing={isEditing}
                  onRequestEdit={() => setIsEditing(true)}
                  onChange={setWorkbookData}
                  onStylesChange={setWorkbookStyles}
                />
                {!isEditing && !workbookHasContent(workbookData) && (
                  <div className="file-drop-empty workbook-empty-state">
                    <strong>No workbook data for this day</strong>
                    <span>Paste a table or click a cell to start a sheet for this entry.</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'files' && (
        <div id="entry-panel-files" className="tab-panel files-tab-panel" role="tabpanel" aria-labelledby="entry-tab-files">
          <div className="panel-card files-card">
            <div className="panel-card-head">
              <div>
                <div className="section-title">Evidence</div>
                <div className="muted tiny">
                  {attachments.length
                    ? `${attachments.length} file${attachments.length === 1 ? '' : 's'} attached to this entry.`
                    : 'Add images, PDFs, spreadsheets, or documents to this entry.'}
                </div>
              </div>
              <div className="settings-actions files-add-actions">
                <button className="accent icon-btn files-add-action" type="button" onClick={() => entryFilesInputRef.current?.click()}>
                  <UiIcon name="plus" />
                  Add evidence
                </button>
                {localWorkspace && (
                  <>
                    <button className="ghost icon-btn" type="button" onClick={() => experimentRevisionInputRef.current?.click()}>
                      <UiIcon name="file" />
                      Attach EasyLab package
                    </button>
                    <button className="ghost icon-btn" type="button" onClick={() => figuresInputRef.current?.click()}>
                      <UiIcon name="image" />
                      Add figures (optional)
                    </button>
                  </>
                )}
              </div>
              <input
                ref={entryFilesInputRef}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  void onQueueFileBoxFiles(entry.id, Array.from(event.target.files ?? []))
                  event.currentTarget.value = ''
                }}
              />
              {localWorkspace && (
                <>
                  <input
                    ref={experimentRevisionInputRef}
                    type="file"
                    accept=".easylab.json,.qpcr-planner.json,application/json"
                    hidden
                    data-testid="experiment-revision-input"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0]
                      event.currentTarget.value = ''
                      if (!file) return
                      void (async () => {
                        try {
                          const [saved] = await onAddAttachments(entry.id, [file])
                          const metadata = saved?.portablePackage
                          setPackageAttachStatus(metadata
                            ? `Attached a copy of ${metadata.system}: ${metadata.name || file.name}${metadata.revision ? `, revision ${metadata.revision}` : ''}.`
                            : `Attached a copy of ${file.name}. Its bytes are saved; package details were not recognized.`)
                        } catch (error) {
                          setPackageAttachStatus(error instanceof Error ? error.message : 'Could not attach this package.')
                        }
                      })()
                    }}
                  />
                  <input
                    ref={figuresInputRef}
                    type="file"
                    accept="image/*,.pdf"
                    multiple
                    hidden
                    data-testid="experiment-figures-input"
                    onChange={(event) => {
                      const files = Array.from(event.currentTarget.files ?? [])
                      event.currentTarget.value = ''
                      if (!files.length) return
                      void onAddAttachments(entry.id, files).then(() => {
                        setPackageAttachStatus(`Added ${files.length} figure ${files.length === 1 ? 'file' : 'files'} to this note.`)
                      })
                    }}
                  />
                </>
              )}
              {packageAttachStatus && <div className="muted tiny" role="status" style={{ marginTop: 8 }}>{packageAttachStatus}</div>}
            </div>
            {attachments.length === 0 && (
              <div className="file-drop-empty">
                <strong>Add files to this entry</strong>
                <span>Use the file button, camera, paste, or share sheet. Images, PDFs, spreadsheets, and documents stay attached to this entry.</span>
              </div>
            )}
            {attachments.length > 0 && (
              <div className="attachment-list">
                {attachments.map((file) => {
                  const localUrl = attachmentUrls[file.id]
                  const isRemoteOnly = attachmentIsRemoteAvailable(file, localUrl)
                  const availabilityLabel = file.offlineUnavailable
                    ? 'Unavailable offline'
                    : isRemoteOnly
                    ? 'Drive only'
                    : file.cacheKey || file.cachedPath || localUrl
                      ? 'Available offline'
                      : file.driveFileId
                        ? 'Drive only'
                        : 'Waiting to sync'
                  return (
                  <div key={file.id} className={`attachment-row ${isRemoteOnly ? 'remote-only' : ''}`}>
                    <div className="attachment-icon"><UiIcon name="paperclip" /></div>
                    <div className="attachment-body">
                      <div className="title-sm">{file.filename}</div>
                      {file.portablePackage && (
                        <div className="muted tiny" data-testid="experiment-revision-label">
                          EasyLab {file.portablePackage.system} · {file.portablePackage.name || file.filename}
                          {file.portablePackage.revision ? ` · revision ${file.portablePackage.revision}` : ''}
                        </div>
                      )}
                      <div className="attachment-row-meta">
                        <span>{file.type.toUpperCase()} · {file.filesize}</span>
                        <span>{file.source ? `Added from ${file.source}` : 'Added manually'}</span>
                      </div>
                    </div>
                    <span className={`file-status-text ${isRemoteOnly ? 'remote' : 'local'}`}>
                      {availabilityLabel}
                    </span>
                    <div className="attachment-actions">
                      {file.offlineUnavailable ? (
                        <button className="pill soft" type="button" disabled aria-label={`Unavailable offline: ${file.filename}`}>Unavailable</button>
                      ) : isRemoteOnly ? (
                        <button className="pill soft" type="button" onClick={() => onDownloadAttachment(file.id)}>
                          Download
                        </button>
                      ) : (
                        <button className="pill soft" type="button" onClick={() => onOpenAttachment(file.id)}>
                          Open
                        </button>
                      )}
                      {(file.cacheKey || file.cachedPath || localUrl) && file.driveFileId && (
                        <details className="row-more-menu">
                          <summary aria-label={`More actions for ${file.filename}`}><UiIcon name="more" /></summary>
                          <div><button type="button" onClick={() => onRemoveLocalAttachmentCopy(file.id)}>Remove offline copy</button></div>
                        </details>
                      )}
                    </div>
                  </div>
                  )
                })}
              </div>
            )}
          </div>
          <EntryFileBoxPanel
            entry={entry}
            attachments={attachments}
            fileBoxItems={fileBoxItems}
            transfers={transferRecords}
            onAttachItem={onAttachFileBoxItem}
            onRejectItem={onRejectFileBoxItem}
            onRetrySync={onRunDriveSync}
            onDownloadAttachment={onDownloadAttachment}
            onOpenAttachment={onOpenAttachment}
            onRemoveLocalAttachmentCopy={onRemoveLocalAttachmentCopy}
          />
        </div>
      )}

      {activeTab === 'details' && (
        <div id="entry-panel-details" className="tab-panel details-tab-panel" role="tabpanel" aria-labelledby="entry-tab-details">
          <div className="panel-card details-tags-card">
            <div className="section-title">Entry tags</div>
            <TagPicker
              label="Project tags"
              icon="P"
              options={projectTagOptions}
              selected={entry.projectTags ?? []}
              onToggle={(tag) => {
                const next = new Set(entry.projectTags ?? [])
                if (next.has(tag)) next.delete(tag)
                else next.add(tag)
                onUpdateEntryMeta(entry.id, { projectTags: Array.from(next) })
              }}
              onAdd={onAddProjectTagOption}
              testId="entry-project-tags"
            />
            <TagPicker
              label="Experiment tags"
              icon="E"
              options={experimentTagOptions}
              selected={entry.experimentTags ?? []}
              onToggle={(tag) => {
                const next = new Set(entry.experimentTags ?? [])
                if (next.has(tag)) next.delete(tag)
                else next.add(tag)
                onUpdateEntryMeta(entry.id, { experimentTags: Array.from(next) })
              }}
              onAdd={onAddExperimentTagOption}
              testId="entry-experiment-tags"
            />
          </div>

          {(project || experiment) && (
            <div className="panel-card details-secondary-card">
              <div className="section-title">Assignment</div>
              {project && <div className="muted tiny">Project: {project.title}</div>}
              {experiment && <div className="muted tiny">Experiment: {experiment.title}</div>}
            </div>
          )}

          {(syncing || pendingCount > 0 || failedCount > 0) && (
            <div className="panel-card details-secondary-card">
              <div className="section-title">Save status</div>
              <div className="muted tiny" style={{ marginBottom: 6 }}>
                {syncing
                  ? 'Saving changes...'
                  : failedCount
                    ? `${failedCount} item${failedCount === 1 ? '' : 's'} need attention`
                    : `${pendingCount} item${pendingCount === 1 ? '' : 's'} waiting to save`}
              </div>
              {(pendingCount > 0 || failedCount > 0) && (
                <button
                  className="ghost icon-btn"
                  type="button"
                  onClick={() => onSyncNow(failedCount > 0)}
                  disabled={syncing}
                >
                  <span className="icon"><UiIcon name="refresh" /></span>
                  {failedCount > 0 ? 'Retry save' : 'Save now'}
                </button>
              )}
            </div>
          )}

          <details className="panel-card details-secondary-card danger-card">
            <summary className="settings-disclosure-summary">
              <span className="danger-summary-copy">
                <strong>Delete entry</strong>
                <span className="muted tiny">Remove this entry from the notebook.</span>
              </span>
            </summary>
            <div className="settings-disclosure-body">
              <div className="muted tiny">This removes the entry and its attached files from this notebook.</div>
              {confirmDeleteEntry ? (
                <div className="danger-confirm-actions">
                  <button className="ghost" type="button" onClick={() => setConfirmDeleteEntry(false)}>
                    Cancel
                  </button>
                  <button
                    className="ghost danger"
                    type="button"
                    data-testid="delete-entry"
                    onClick={() => onDeleteEntry(entry.id)}
                  >
                    Delete permanently
                  </button>
                </div>
              ) : (
                <button
                  className="ghost danger"
                  type="button"
                  data-testid="delete-entry"
                  onClick={() => setConfirmDeleteEntry(true)}
                >
                  Delete entry
                </button>
              )}
            </div>
          </details>
        </div>
      )}

      {previewImage && (
        <dialog className="journal-image-viewer" open aria-label={`Image preview: ${previewImage.title}`} onClick={(event) => { if (event.target === event.currentTarget) setPreviewImage(null) }} onKeyDown={(event) => { if (event.key === 'Escape') setPreviewImage(null) }}>
          <div className="journal-image-viewer-card">
            <header><div><strong>{previewImage.title}</strong><span>Image attached to this entry</span></div><button type="button" className="ghost" onClick={() => setPreviewImage(null)} aria-label="Close image preview">Close</button></header>
            <img src={previewImage.src} alt={previewImage.title} />
          </div>
        </dialog>
      )}
        </div>

        <aside className="entry-context-panel" aria-label="Entry context">
          <button
            className="ghost context-toggle"
            type="button"
            onClick={() => setContextCollapsed((prev) => !prev)}
            aria-expanded={!contextCollapsed}
            data-testid="context-panel-toggle"
          >
            <span className="icon"><UiIcon name={contextCollapsed ? 'chevronLeft' : 'chevronRight'} /></span>
            <span>{contextCollapsed ? 'Open details' : 'Hide details'}</span>
          </button>

          {!contextCollapsed && (
            <div className="context-panel-body">
              <section className="context-card context-card-primary context-status-card">
                <div className="context-card-head">
                  <div>
                    <div className="section-title">Entry status</div>
                    <div className="title-sm">{entry.dateBucket}</div>
                  </div>
                  <span className={`status-chip ${syncing || hasWork ? 'warning' : 'success'}`}>
                    {syncing ? 'Syncing' : failedCount ? `${failedCount} failed` : pendingCount ? `${pendingCount} queued` : syncedLabel}
                  </span>
                </div>
                <div className="context-metrics">
                  <button type="button" className="context-metric" onClick={() => setActiveTab('files')}>
                    <span>{attachments.length}</span>
                    <small>Files</small>
                  </button>
                  <button type="button" className="context-metric" onClick={() => setActiveTab('files')}>
                    <span>{imageCount}</span>
                    <small>Images</small>
                  </button>
                  <button type="button" className="context-metric" onClick={() => setActiveTab('details')}>
                    <span>{entry?.projectTags?.length ?? 0}</span>
                    <small>Tags</small>
                  </button>
                  <button type="button" className="context-metric" onClick={() => setActiveTab('workbook')}>
                    <span>{hasWorkbook ? 1 : 0}</span>
                    <small>Workbook</small>
                  </button>
                </div>
              </section>

              <section className="context-card context-workspace-card">
                <div className="context-card-head">
                  <div>
                    <div className="section-title">Notebook</div>
                    <div className="muted tiny">{project?.title ?? 'No project selected'}</div>
                  </div>
                  <button className="ghost subtle" type="button" onClick={() => setActiveTab('details')}>
                    Edit
                  </button>
                </div>
                <div className="context-chip-row">
                  {(entry.projectTags ?? []).slice(0, 3).map((tag) => (
                    <span key={`ctx-project-${tag}`} className="pill soft">{tag}</span>
                  ))}
                  {(entry.experimentTags ?? []).slice(0, 3).map((tag) => (
                    <span key={`ctx-exp-${tag}`} className="pill ghost-pill">{tag}</span>
                  ))}
                  {!(entry.projectTags?.length || entry.experimentTags?.length) && (
                    <span className="muted tiny">No tags yet.</span>
                  )}
                </div>
              </section>

              <section className="context-card context-attachment-card">
                <div className="context-card-head">
                  <div>
                    <div className="section-title">Attachments</div>
                    <div className="muted tiny">{imageCount} images - {fileCount} files</div>
                  </div>
                  <button className="ghost subtle" type="button" onClick={() => setActiveTab('files')}>
                    View
                  </button>
                </div>
                <div className="context-list">
                  {latestAttachments.length === 0 && (
                    <button type="button" className="context-drop-target" onClick={() => setActiveTab('files')}>
                      <span className="icon"><UiIcon name="paperclip" /></span>
                      <strong>Add files</strong>
                      <small>Images, PDFs, spreadsheets, and notes attach to this entry.</small>
                    </button>
                  )}
                  {latestAttachments.map((file) => (
                    <button key={`ctx-file-${file.id}`} type="button" className="context-list-item" onClick={() => setActiveTab('files')}>
                      <span className="context-file-icon">{file.type === 'image' ? 'IMG' : 'FILE'}</span>
                      <span>
                        <strong>{file.filename}</strong>
                        <small>{file.filesize}</small>
                      </span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="context-card context-actions-card">
                <div className="section-title">Quick actions</div>
                <div className="context-actions">
                  <button className="ghost" type="button" onClick={() => setActiveTab('note')}>Note</button>
                  <button className="ghost" type="button" onClick={() => setActiveTab('workbook')}>Workbook</button>
                  <button className="ghost" type="button" onClick={() => setActiveTab('files')}>Files</button>
                  <button className="ghost" type="button" onClick={() => setActiveTab('details')}>Details</button>
                  {experiment && (
                    <button
                      className="accent"
                      type="button"
                      disabled={exporting}
                      onClick={async () => {
                        setExporting(true)
                        try {
                          await onExportExperiment(experiment.id, 'pdf')
                        } finally {
                          setExporting(false)
                        }
                      }}
                    >
                      Export
                    </button>
                  )}
                </div>
              </section>
            </div>
          )}
        </aside>
      </div>
    </main>
  )
}

type FileBoxRecoveryHint = {
  label: string
  detail: string
  tone: 'warning' | 'danger'
  canRetry: boolean
}

function fileBoxStatusLabel(status: TransferRecord['status'] | FileBoxItem['status']) {
  return status === 'rejected' ? 'Rejected' : transferStatusLabel(status)
}

function fileBoxRecoveryHint({
  item,
  attachment,
  transfer,
  isLinkedToEntry = true,
}: {
  item: FileBoxItem
  attachment?: Attachment
  transfer?: TransferRecord
  isLinkedToEntry?: boolean
}): FileBoxRecoveryHint | null {
  const errorText = [item.lastError, transfer?.lastError].filter(Boolean).join(' ').toLowerCase()
  if (errorText.includes('hash') || errorText.includes('checksum')) {
    return {
      label: 'Hash mismatch',
      detail: 'The downloaded file did not match the expected checksum. Keep the current copy, then re-add the source file or restore from backup.',
      tone: 'danger',
      canRetry: false,
    }
  }
  if (item.status === 'failed' || transfer?.status === 'failed' || attachment?.syncStatus === 'failed') {
    return {
      label: 'Sync failed',
      detail: 'The file is still linked locally. Retry sync, or reject it if the source file should not be kept.',
      tone: 'danger',
      canRetry: true,
    }
  }
  if (errorText.includes('404') || errorText.includes('not found') || errorText.includes('remote')) {
    return {
      label: 'Remote unavailable',
      detail: 'Drive metadata exists, but the remote blob could not be read. Retry sync after Drive is online or replace the file from this device.',
      tone: 'warning',
      canRetry: true,
    }
  }
  if ((attachment?.driveFileId || item.driveFileId || transfer?.driveFileId) && !attachment?.cacheKey && !attachment?.cachedPath && item.status !== 'attached') {
    return {
      label: 'Remote only',
      detail: 'Metadata is synced from Drive. Download the file only when you need to open or attach the local blob.',
      tone: 'warning',
      canRetry: false,
    }
  }
  if (!item.attachmentId || !isLinkedToEntry) {
    return {
      label: 'Needs local file',
      detail: 'The File Box row is missing a local attachment reference. Add the file again from this device or reject the stale row.',
      tone: 'warning',
      canRetry: false,
    }
  }
  if (transfer?.status === 'conflict') {
    return {
      label: 'Transfer conflict',
      detail: 'Another device changed this transfer. Review the entry before attaching or rejecting it.',
      tone: 'warning',
      canRetry: true,
    }
  }
  return null
}

function EntryFileBoxPanel({
  entry,
  attachments,
  fileBoxItems,
  transfers,
  onAttachItem,
  onRejectItem,
  onRetrySync,
  onDownloadAttachment,
  onOpenAttachment,
  onRemoveLocalAttachmentCopy,
}: {
  entry: Entry
  attachments: Attachment[]
  fileBoxItems: FileBoxItem[]
  transfers: TransferRecord[]
  onAttachItem: (itemId: string) => void
  onRejectItem: (itemId: string) => void
  onRetrySync: () => void
  onDownloadAttachment: (attachmentId: string) => void
  onOpenAttachment: (attachmentId: string) => void
  onRemoveLocalAttachmentCopy: (attachmentId: string) => void
}) {
  const activeItems = fileBoxItems.filter(
    (item) => item.status !== 'attached' && item.status !== 'rejected' && item.status !== 'removed'
  )
  const linkedAttachmentIds = useMemo(() => new Set(entry.linkedFiles), [entry.linkedFiles])
  const attachmentsById = useMemo(() => new Map(attachments.map((attachment) => [attachment.id, attachment])), [attachments])

  if (activeItems.length === 0) return null

  return (
    <div className="tab-panel connected-panel" data-testid="entry-filebox-panel">
      <div className="incoming-section-head">
        <div>
          <div className="section-title">Incoming</div>
          <p className="muted tiny">{activeItems.length} file{activeItems.length === 1 ? '' : 's'} ready to review for this entry.</p>
        </div>
      </div>
      <div className="connected-list incoming-file-list">
            {activeItems.map((item) => {
              const transfer = transfers.find((candidate) => candidate.fileBoxItemId === item.id)
              const attachment = item.attachmentId ? attachmentsById.get(item.attachmentId) : undefined
              const recovery = fileBoxRecoveryHint({
                item,
                attachment,
                transfer,
                isLinkedToEntry: Boolean(item.attachmentId && linkedAttachmentIds.has(item.attachmentId)),
              })
              const isRemoteOnly = attachment ? attachmentIsRemoteAvailable(attachment) : false
              return (
                <div className={`connected-row filebox-row ${recovery ? `has-recovery ${recovery.tone}` : ''}`} key={item.id}>
                <div className="connected-row-icon"><UiIcon name={item.contentType?.startsWith('image') ? 'image' : 'file'} /></div>
                <div className="connected-row-main">
                  <strong>{item.filename}</strong>
                  <span>{item.filesize} - {item.sourceDeviceName} - {fileBoxStatusLabel(transfer?.status ?? item.status)}</span>
                  {recovery && (
                    <div className="filebox-recovery">
                      <span className={`status-chip ${recovery.tone === 'danger' ? 'danger' : 'warning'}`}>{recovery.label}</span>
                      <span>{recovery.detail}</span>
                    </div>
                  )}
                </div>
                <div className="connected-row-actions">
                  {attachment && (
                    isRemoteOnly ? (
                      <button className="pill soft" type="button" onClick={() => onDownloadAttachment(attachment.id)}>
                        Download
                      </button>
                    ) : (
                      <button className="pill soft" type="button" onClick={() => onOpenAttachment(attachment.id)}>
                        Open
                      </button>
                    )
                  )}
                  {item.status !== 'attached' && (
                    <button className="accent subtle" type="button" onClick={() => onAttachItem(item.id)} disabled={!item.attachmentId || item.status === 'failed'}>
                      Attach
                    </button>
                  )}
                  {recovery?.canRetry && (
                    <button className="ghost subtle" type="button" onClick={onRetrySync}>
                      Retry
                    </button>
                  )}
                  {item.status !== 'attached' && (
                    <details className="row-more-menu">
                      <summary aria-label={`More actions for ${item.filename}`}><UiIcon name="more" /></summary>
                      <div>
                        {attachment?.driveFileId && (attachment.cacheKey || attachment.cachedPath) && (
                          <button type="button" onClick={() => onRemoveLocalAttachmentCopy(attachment.id)}>Remove offline copy</button>
                        )}
                        <button type="button" onClick={() => onRejectItem(item.id)}>Reject</button>
                      </div>
                    </details>
                  )}
                </div>
                </div>
              )
            })}
      </div>
    </div>
  )
}

function FileHubPane({
  entries,
  attachments,
  fileBoxItems,
  transfers,
  onSelectEntry,
  onAttachItem,
  onRejectItem,
  onRetrySync,
  onDownloadAttachment,
  onOpenAttachment,
  onRemoveLocalAttachmentCopy,
}: {
  entries: Record<string, Entry>
  attachments: Attachment[]
  fileBoxItems: FileBoxItem[]
  transfers: TransferRecord[]
  onSelectEntry: (entryId: string) => void
  onAttachItem: (itemId: string) => void
  onRejectItem: (itemId: string) => void
  onRetrySync: () => void
  onDownloadAttachment: (attachmentId: string) => void
  onOpenAttachment: (attachmentId: string) => void
  onRemoveLocalAttachmentCopy: (attachmentId: string) => void
}) {
  const [hubQuery, setHubQuery] = useState('')
  const attachmentsById = useMemo(() => new Map(attachments.map((att) => [att.id, att])), [attachments])
  const openItems = fileBoxItems.filter((item) => item.status !== 'attached' && item.status !== 'rejected' && item.status !== 'removed')
  const normalizedHubQuery = hubQuery.trim().toLowerCase()
  const entryRows = useMemo(() => {
    return Object.values(entries)
      .sort((a, b) => new Date(b.lastEditedDatetime).getTime() - new Date(a.lastEditedDatetime).getTime())
      .slice(0, 10)
      .map((entry) => {
        const entryItems = fileBoxItems.filter((item) => item.entryId === entry.id)
        const entryTransfers = transfers
          .filter((transfer) => transfer.entryId === entry.id)
          .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        const linkedIds = new Set(entry.linkedFiles)
        const linkedAttachments = attachments.filter((attachment) => attachment.entryId === entry.id || linkedIds.has(attachment.id))
        return {
          entry,
          openCount: entryItems.filter((item) => item.status !== 'attached' && item.status !== 'rejected' && item.status !== 'removed').length,
          attachedCount: linkedAttachments.length,
          latestTransfer: entryTransfers[0],
        }
      })
      .filter(({ openCount, attachedCount, latestTransfer }) => openCount + attachedCount > 0 || Boolean(latestTransfer))
      .filter(({ entry, latestTransfer }) => {
        if (!normalizedHubQuery) return true
        return [
          entry.title,
          entry.dateBucket,
          latestTransfer?.filename,
          latestTransfer?.fromDeviceName,
        ]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(normalizedHubQuery))
      })
  }, [attachments, entries, fileBoxItems, normalizedHubQuery, transfers])
  const visibleOpenItems = useMemo(() => {
    if (!normalizedHubQuery) return openItems
    return openItems.filter((item) => {
      const entry = entries[item.entryId]
      return [item.filename, item.filesize, item.sourceDeviceName, entry?.title, entry?.dateBucket]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(normalizedHubQuery))
    })
  }, [entries, normalizedHubQuery, openItems])

  return (
    <main className="panel editor connected-workspace" data-testid="file-hub-pane">
      <div className="connected-page-head">
        <div>
          <div className="eyebrow">Files</div>
          <h1>Files</h1>
          <p className="muted">Evidence and attachments for your notes.</p>
        </div>
        {openItems.length > 0 && (
          <div className="filehub-summary-pill">
            <strong>{openItems.length} {openItems.length === 1 ? 'file needs' : 'files need'} attention</strong>
          </div>
        )}
      </div>

      <div className="filehub-toolbar" aria-label="File Hub controls">
        <label className="filehub-search">
          <UiIcon name="search" />
          <input
            type="search"
            value={hubQuery}
            onChange={(event) => setHubQuery(event.target.value)}
            placeholder="Search files"
          />
        </label>
      </div>

      <section className="connected-card filehub-entry-table-card">
        <div className="connected-card-head">
          <div>
            <div className="section-title">Entries with files</div>
          </div>
        </div>
        <div className="connected-table filehub-table" data-testid="filehub-entry-table">
          <div className="connected-table-row head">
            <span>Entry</span>
            <span>Files</span>
            <span>Status</span>
            <span>Action</span>
          </div>
          {entryRows.length === 0 ? (
            <div className="connected-empty">No attached files yet. Add files from an entry when you need evidence.</div>
          ) : (
            entryRows.map(({ entry, openCount, attachedCount, latestTransfer }) => (
              <div className="connected-table-row" key={entry.id}>
                <span className="filehub-entry-cell" data-label="Entry">
                  <span className="filehub-row-expand" aria-hidden="true"><UiIcon name="chevronRight" /></span>
                  <span className="filehub-row-folder" aria-hidden="true"><UiIcon name="folder" /></span>
                  <span className="filehub-row-title">
                    <strong>{entry.title}</strong>
                    <small>{entry.dateBucket}</small>
                  </span>
                </span>
                <span data-label="Files">{attachedCount + openCount}</span>
                <span data-label="Status">
                  <strong>{latestTransfer ? fileBoxStatusLabel(latestTransfer.status) : openCount ? `${openCount} waiting` : 'Ready'}</strong>
                  {latestTransfer && <small>{new Date(latestTransfer.updatedAt).toLocaleString()}</small>}
                </span>
                <span data-label="Action">
                  <button className="pill soft" type="button" onClick={() => onSelectEntry(entry.id)}>
                    Open
                  </button>
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      <div className="connected-grid two">
        <section className="connected-card">
          <div className="connected-card-head">
            <div>
              <div className="section-title">Needs attention</div>
              <div className="muted tiny">Review files that are not yet attached to an entry.</div>
            </div>
          </div>
          <div className="connected-list">
            {visibleOpenItems.length === 0 && (
            <div className="connected-empty filehub-empty-state">
              <span className="filehub-empty-icon"><UiIcon name="paperclip" /></span>
                <strong>No files waiting</strong>
                <span>Open an entry and add files when you need evidence.</span>
                <div className="filehub-empty-actions">
                  {entryRows[0] && (
                    <button className="accent" type="button" onClick={() => onSelectEntry(entryRows[0].entry.id)}>
                      Open latest entry
                    </button>
                  )}
                </div>
              </div>
            )}
            {visibleOpenItems.map((item) => {
              const entry = entries[item.entryId]
              const attachment = item.attachmentId ? attachmentsById.get(item.attachmentId) : undefined
              const transfer = transfers.find((candidate) => candidate.fileBoxItemId === item.id)
              const recovery = fileBoxRecoveryHint({ item, attachment, transfer })
              const isRemoteOnly = attachment ? attachmentIsRemoteAvailable(attachment) : false
              return (
                <div className={`connected-row filebox-row ${recovery ? `has-recovery ${recovery.tone}` : ''}`} key={item.id}>
                  <div className="connected-row-icon"><UiIcon name={attachment?.type === 'image' ? 'image' : 'file'} /></div>
                  <div className="connected-row-main">
                    <strong>{item.filename}</strong>
                    <span>{entry?.title ?? 'Entry'} - {item.filesize} - {fileBoxStatusLabel(transfer?.status ?? item.status)}</span>
                    {recovery && (
                      <div className="filebox-recovery">
                        <span className={`status-chip ${recovery.tone === 'danger' ? 'danger' : 'warning'}`}>{recovery.label}</span>
                        <span>{recovery.detail}</span>
                      </div>
                    )}
                  </div>
                  <div className="connected-row-actions">
                    <button className="accent" type="button" onClick={() => onAttachItem(item.id)} disabled={!item.attachmentId || item.status === 'failed'}>Attach</button>
                    {attachment && (
                      isRemoteOnly ? (
                        <button className="pill soft" type="button" onClick={() => onDownloadAttachment(attachment.id)}>Download</button>
                      ) : (
                        <button className="pill soft" type="button" onClick={() => onOpenAttachment(attachment.id)}>View</button>
                      )
                    )}
                    {recovery?.canRetry && <button className="ghost subtle" type="button" onClick={onRetrySync}>Retry sync</button>}
                    <details className="row-more-menu">
                      <summary aria-label={`More actions for ${item.filename}`}><UiIcon name="more" /></summary>
                      <div>
                        <button type="button" onClick={() => onSelectEntry(item.entryId)}>Open entry</button>
                        {attachment?.driveFileId && (attachment.cacheKey || attachment.cachedPath) && <button type="button" onClick={() => onRemoveLocalAttachmentCopy(attachment.id)}>Remove offline copy</button>}
                        <button type="button" onClick={() => onRejectItem(item.id)}>Reject</button>
                      </div>
                    </details>
                  </div>
                </div>
              )
            })}
          </div>
        </section>

        {transfers.length > 0 && (
          <details className="connected-card filehub-activity-disclosure">
            <summary>
              <span className="section-title">Activity</span>
              <span className="muted tiny">Recent file and Drive events</span>
            </summary>
            <div className="connected-list">
              {transfers.slice(0, 12).map((transfer) => (
                <TransferRow key={transfer.id} transfer={transfer} />
              ))}
            </div>
          </details>
        )}
      </div>
    </main>
  )
}

function DevicesPane({
  device,
  onRenameDevice,
  driveConnection,
  transferRecords,
}: {
  device: DeviceProfile
  onRenameDevice: (name: string) => void
  driveConnection: DriveConnectionState
  transferRecords: TransferRecord[]
}) {
  const deviceTransferCount = transferRecords.filter((transfer) => transfer.fromDeviceId === device.id).length
  const driveStatusLabel = driveConnection.folderId ? 'Linked' : driveConnection.status === 'ready' ? 'Ready' : 'Not linked'
  const lastSeenLabel = new Date(device.lastSeenAt).toLocaleString()
  return (
    <main className="panel editor connected-workspace" data-testid="devices-pane">
      <div className="connected-page-head">
        <div>
          <div className="eyebrow">Devices</div>
          <h1>Devices</h1>
          <p className="muted">Signed-in devices that can sync this notebook.</p>
        </div>
        <div className="connected-metrics">
          <div><strong>1</strong><span>Device</span></div>
          <div><strong>{driveConnection.status === 'ready' ? 'Ready' : 'Setup'}</strong><span>Drive</span></div>
          <div><strong>{deviceTransferCount}</strong><span>File events</span></div>
        </div>
      </div>
      <section className="connected-card devices-table-card">
        <div className="connected-card-head">
          <div>
            <div className="section-title">Registered devices</div>
            <div className="muted tiny">This list updates after each successful Drive sync.</div>
          </div>
        </div>
        <div className="device-toolbar">
          <div className="device-filters" aria-label="Device filters">
            <span className="status-chip success">Current device</span>
            <span className="status-chip warning">{driveStatusLabel}</span>
          </div>
        </div>
        <div className="connected-table devices-table">
          <div className="connected-table-row head">
            <span>Device</span>
            <span>Device type</span>
            <span>Last seen</span>
            <span>Drive</span>
            <span>File events</span>
            <span>Status</span>
          </div>
          <div className="connected-table-row">
            <span data-label="Device">
              <strong>{device.name}</strong>
              <small>This install</small>
            </span>
            <span data-label="Device type">{device.platform}</span>
            <span data-label="Last seen">{lastSeenLabel}</span>
            <span data-label="Drive">{driveStatusLabel}</span>
            <span data-label="File events">{deviceTransferCount}</span>
            <span data-label="Status"><span className="status-chip success">Local device</span></span>
          </div>
        </div>
      </section>
      <div className="connected-grid two">
        <section className="connected-card">
          <div className="section-title">This device</div>
          <div className="settings-grid">
            <label className="field">
              <span>Device name</span>
              <input
                value={device.name}
                onChange={(event) => onRenameDevice(event.target.value)}
                onBlur={(event) => {
                  if (!event.target.value.trim()) onRenameDevice(createDeviceProfile({ id: device.id }).name)
                }}
              />
            </label>
            <label className="field">
              <span>Device type</span>
              <input value={device.platform} readOnly />
            </label>
            <label className="field">
              <span>Last seen</span>
              <input value={lastSeenLabel} readOnly />
            </label>
          </div>
        </section>
        <section className="connected-card">
          <div className="section-title">Drive notebook</div>
          <div className="settings-output-grid compact">
            <div className="settings-path-card">
              <div className="settings-path-label">Google Drive folder</div>
              <div className="settings-path">{driveConnection.folderName || DRIVE_ROOT_FOLDER}</div>
            </div>
            <div className="settings-path-card">
              <div className="settings-path-label">Status</div>
              <div className="settings-path">{driveStatusLabel}</div>
            </div>
            <div className="settings-path-card">
              <div className="settings-path-label">File events from this device</div>
              <div className="settings-path">{deviceTransferCount}</div>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}

function TransfersPane({
  transfers,
  fileBoxItems,
  onOpenEntry,
}: {
  transfers: TransferRecord[]
  fileBoxItems: FileBoxItem[]
  onOpenEntry: (entryId: string) => void
}) {
  const itemById = useMemo(() => new Map(fileBoxItems.map((item) => [item.id, item])), [fileBoxItems])
  const queuedCount = transfers.filter((transfer) => transfer.status === 'queued').length
  const uploadingCount = transfers.filter((transfer) => transfer.status === 'uploading').length
  const availableCount = transfers.filter((transfer) => transfer.status === 'available' || transfer.status === 'attached').length
  const failedCount = transfers.filter((transfer) => transfer.status === 'failed' || transfer.status === 'conflict').length
  const transferStages: Array<{ label: string; value: number; hint: string; icon: UiIconName; tone: 'success' | 'warning' | 'danger' }> = [
    { label: 'Queued', value: queuedCount, hint: 'Waiting to upload', icon: 'list', tone: 'warning' },
    { label: 'Uploading', value: uploadingCount, hint: 'Sending to Drive', icon: 'refresh', tone: 'warning' },
    { label: 'Available', value: availableCount, hint: 'Ready on devices', icon: 'check', tone: 'success' },
    { label: 'Review', value: failedCount, hint: 'Failed or conflict', icon: 'alert', tone: failedCount ? 'danger' : 'success' },
  ]
  return (
    <main className="panel editor connected-workspace" data-testid="transfers-pane">
      <div className="connected-page-head">
        <div>
          <div className="eyebrow">Files</div>
          <h1>File activity</h1>
          <p className="muted">Recent file changes attached to this notebook.</p>
        </div>
        <div className="connected-metrics">
          <div><strong>{transfers.length}</strong><span>Total</span></div>
          <div><strong>{transfers.filter((transfer) => transfer.status === 'queued' || transfer.status === 'uploading').length}</strong><span>Active</span></div>
          <div><strong>{transfers.filter((transfer) => transfer.status === 'failed' || transfer.status === 'conflict').length}</strong><span>Needs review</span></div>
        </div>
      </div>
      <section className="connected-card">
        <div className="transfer-stage-grid" aria-label="File status summary">
          {transferStages.map((stage) => (
            <div className={`transfer-stage ${stage.tone}`} key={stage.label}>
              <span className="transfer-stage-icon"><UiIcon name={stage.icon} /></span>
              <strong>{stage.value}</strong>
              <span>{stage.label}</span>
              <small>{stage.hint}</small>
            </div>
          ))}
        </div>
        <div className="transfer-toolbar">
          <div className="transfer-filters" aria-label="File status filters">
            <span className="status-chip success">All</span>
            <span className="status-chip warning">Queued</span>
            <span className="status-chip warning">Uploading</span>
            <span className="status-chip success">Available</span>
            <span className="status-chip danger">Failed</span>
          </div>
        </div>
        <div className="connected-table">
          <div className="connected-table-row head">
            <span>File</span>
            <span>From</span>
            <span>Status</span>
            <span>Updated</span>
            <span>Entry</span>
          </div>
          {transfers.length === 0 && (
            <div className="connected-empty transfer-empty-state">
              <div className="transfer-empty-icon"><UiIcon name="folder" /></div>
              <strong>No file activity yet</strong>
              <span>Files added to entries will appear here after they are saved.</span>
              <small>Try dropping a file into an entry or capturing a photo from the mobile app.</small>
            </div>
          )}
          {transfers.map((transfer) => {
            const item = transfer.fileBoxItemId ? itemById.get(transfer.fileBoxItemId) : undefined
            return (
              <div className="connected-table-row" key={transfer.id}>
                <span data-label="File">{transfer.filename}</span>
                <span data-label="From">{transfer.fromDeviceName}</span>
                <span data-label="Status"><span className={`status-chip ${transfer.status === 'failed' || transfer.status === 'conflict' ? 'danger' : transfer.status === 'attached' || transfer.status === 'available' ? 'success' : 'warning'}`}>{transferStatusLabel(transfer.status)}</span></span>
                <span data-label="Updated">{new Date(transfer.updatedAt).toLocaleString()}</span>
                <span>{transfer.entryId ? <button className="ghost subtle" type="button" onClick={() => onOpenEntry(transfer.entryId!)}>Open</button> : item?.entryId ? <button className="ghost subtle" type="button" onClick={() => onOpenEntry(item.entryId)}>Open</button> : '-'}</span>
              </div>
            )
          })}
        </div>
      </section>
    </main>
  )
}

function AuthGate({
  driveConnection,
  onConnect,
  onDisconnect,
  syncing,
}: {
  driveConnection: DriveConnectionState
  onConnect: () => Promise<void>
  onDisconnect: () => Promise<void>
  syncing: boolean
}) {
  const driveOAuthClient = resolveDriveClientId(driveConnection)
  const googleOAuthNeedsExternalBrowser = driveOAuthClient.preferredKind === 'web' && isUnsupportedEmbeddedGoogleOAuthHost()
  const hasPartialAccount = Boolean(driveConnection.connectedAccount || driveConnection.connectedAt || driveConnection.folderId)
  const friendlyError = authGateErrorMessage(driveConnection.lastError)
  const connectLabel = syncing
    ? 'Opening notebook...'
    : hasPartialAccount
      ? 'Continue with Google'
      : 'Continue with Google'

  return (
    <main className="app-bg auth-gate-shell" data-testid="auth-gate">
      <section className="auth-gate-panel" aria-labelledby="auth-gate-title">
        <div className="auth-gate-brand">
          <img src={logoMark} alt="" />
          <div>
            <strong>Easylab</strong>
            <span>Lab Notebook</span>
          </div>
        </div>

        <div className="auth-gate-grid">
          <div className="auth-gate-copy">
            <div className="eyebrow">Private notebook</div>
            <h1 id="auth-gate-title">Easylab Lab Notebook</h1>
            <p>
              Sign in with Google to open your notebook. Notes sync through your own Drive and stay available on this device when you are offline.
            </p>
            <div className="auth-gate-actions">
              <button className="accent icon-btn" type="button" onClick={() => void onConnect()} disabled={syncing} data-testid="auth-gate-connect">
                <span className="icon"><UiIcon name="drive" /></span>
                {connectLabel}
              </button>
              {hasPartialAccount && (
                <button className="ghost subtle" type="button" onClick={() => void onDisconnect()} disabled={syncing} data-testid="auth-gate-disconnect">
                  Sign out
                </button>
              )}
            </div>
            <div className="auth-gate-device-strip" aria-label="Notebook promises">
              <span><UiIcon name="save" /> Autosaves</span>
              <span><UiIcon name="refresh" /> Syncs devices</span>
              <span><UiIcon name="check" /> Your Drive</span>
            </div>
            {googleOAuthNeedsExternalBrowser && (
              <div className="auth-gate-note warning" data-testid="embedded-oauth-warning">
                Google sign-in cannot finish inside this embedded browser. Open the app in Brave or Chrome for this local build.
              </div>
            )}
            {friendlyError && (
              <div className="auth-gate-note error" data-testid="auth-gate-error">
                {friendlyError}
              </div>
            )}
          </div>

          <aside className="auth-gate-card auth-gate-benefits" aria-label="How Easylab sync works">
            <div>
              <div className="section-title">Ready after sign-in</div>
              <p>One Google account opens one private notebook.</p>
            </div>
            <div className="auth-benefit-list">
              <div className="auth-benefit">
                <span><UiIcon name="folder" /></span>
                <div>
                <strong>Your Drive notebook</strong>
                <p>Entries and attachments stay in your Google Drive.</p>
                </div>
              </div>
              <div className="auth-benefit">
                <span><UiIcon name="note" /></span>
                <div>
                  <strong>Offline editing</strong>
                  <p>The notebook keeps an offline copy after sign-in, so lab notes remain usable without internet.</p>
                </div>
              </div>
              <div className="auth-benefit">
                <span><UiIcon name="settings" /></span>
                <div>
                  <strong>Account isolation</strong>
                  <p>Different Google accounts open separate notebooks in Drive.</p>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </section>
    </main>
  )
}

function SyncPane({
  localWorkspace,
  cachedNotebookSources,
  cachedSourcesLoaded,
  selectedCachedSourceId,
  cachedSourceStatus,
  onPreviewCachedNotebooks,
  onSelectCachedSource,
  onCopyCachedNotebook,
  driveConnection,
  onDriveConnectionChange,
  onRunDriveSync,
  onDisconnectDrive,
  syncing,
  manifest,
  conflicts,
  syncSummary,
  journalCoreStatus,
  journalCoreSource,
  journalCoreQueueCount,
  journalCoreError,
  backupStatus,
  onExportBackup,
  onImportBackup,
  onResolveConflict,
}: {
  localWorkspace: boolean
  cachedNotebookSources: CachedNotebookSource[]
  cachedSourcesLoaded: boolean
  selectedCachedSourceId: string
  cachedSourceStatus: string
  onPreviewCachedNotebooks: () => Promise<void>
  onSelectCachedSource: (sourceId: string) => void
  onCopyCachedNotebook: (sourceId: string) => void
  driveConnection: DriveConnectionState
  onDriveConnectionChange: React.Dispatch<React.SetStateAction<DriveConnectionState>>
  onRunDriveSync: () => Promise<void>
  onDisconnectDrive: () => Promise<void>
  syncing: boolean
  manifest: SyncManifest
  conflicts: SyncConflict[]
  syncSummary: DriveSyncSummary | null
  journalCoreStatus: 'loading' | 'ready' | 'fallback' | 'error'
  journalCoreSource: JournalHydrationResult['source']
  journalCoreQueueCount: number
  journalCoreError: string
  backupStatus: BackupStatus
  onExportBackup: () => Promise<void>
  onImportBackup: (file: File) => Promise<void>
  onResolveConflict: (conflictId: string, action: ConflictResolutionAction) => void
}) {
  const backupInputRef = useRef<HTMLInputElement | null>(null)
  const [storageHealth, setStorageHealth] = useState<StorageHealth>({ checked: false, supported: false })
  const [storagePersisting, setStoragePersisting] = useState(false)
  const driveOAuthClient = resolveDriveClientId(driveConnection)
  const googleOAuthNeedsExternalBrowser = driveOAuthClient.preferredKind === 'web' && isUnsupportedEmbeddedGoogleOAuthHost()
  const isDriveConnected = driveConnection.storageMode === 'google-drive' && Boolean(driveConnection.folderId || driveConnection.connectedAt)
  const account = driveConnection.connectedAccount
  const connectionStatus = syncing
    ? 'Syncing'
    : isDriveConnected
      ? 'Up to date'
      : driveConnection.status === 'error'
        ? 'Needs attention'
        : 'Sign-in required'
  const driveActionLabel = syncing
    ? 'Syncing...'
    : isDriveConnected
      ? 'Sync now'
      : 'Continue with Google'

  const refreshStorageHealth = useCallback(async () => {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined
    if (!storage) {
      setStorageHealth({ checked: true, supported: false, error: 'This browser does not expose storage health APIs.' })
      return
    }
    try {
      const [persisted, estimate] = await Promise.all([
        typeof storage.persisted === 'function' ? storage.persisted() : Promise.resolve(undefined),
        typeof storage.estimate === 'function' ? storage.estimate() : Promise.resolve({} as StorageEstimate),
      ])
      setStorageHealth({
        checked: true,
        supported: true,
        persisted,
        usage: estimate.usage,
        quota: estimate.quota,
      })
    } catch (error) {
      setStorageHealth({
        checked: true,
        supported: true,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }, [])

  useEffect(() => {
    void refreshStorageHealth()
  }, [refreshStorageHealth])

  const requestPersistentStorage = async () => {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined
    if (!storage || typeof storage.persist !== 'function') {
      setStorageHealth((prev) => ({
        ...prev,
        checked: true,
        supported: Boolean(storage),
        error: 'Persistent storage cannot be requested in this browser.',
      }))
      return
    }
    setStoragePersisting(true)
    try {
      const persisted = await storage.persist()
      const estimate = typeof storage.estimate === 'function' ? await storage.estimate() : {}
      setStorageHealth((prev) => ({
        ...prev,
        checked: true,
        supported: true,
        persisted,
        usage: estimate.usage ?? prev.usage,
        quota: estimate.quota ?? prev.quota,
        error: persisted ? undefined : 'The browser kept this install in best-effort storage. Open the app periodically so it can sync local changes.',
      }))
    } catch (error) {
      setStorageHealth((prev) => ({
        ...prev,
        checked: true,
        supported: true,
        error: error instanceof Error ? error.message : String(error),
      }))
    } finally {
      setStoragePersisting(false)
    }
  }

  const persistenceLabel = !storageHealth.checked
    ? 'Checking'
    : !storageHealth.supported
      ? 'Not available'
      : storageHealth.persisted
        ? 'Persistent'
        : 'Best effort'
  const canRequestPersistentStorage =
    storageHealth.supported &&
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.persist === 'function'

  if (localWorkspace) {
    const selectedCachedSource = cachedNotebookSources.find((source) => source.id === selectedCachedSourceId)
    const cachedEntries = selectedCachedSource
      ? Object.values(selectedCachedSource.snapshot.entries).sort((a, b) => entrySortTimestamp(b) - entrySortTimestamp(a))
      : []
    const unavailableAttachments = selectedCachedSource
      ? selectedCachedSource.snapshot.attachments.length - selectedCachedSource.availableAttachmentIds.length
      : 0

    return (
      <main className="panel editor connected-workspace local-workspace-pane" data-testid="sync-pane">
        <div className="connected-page-head">
          <div>
            <div className="eyebrow">Notebook storage</div>
            <h1>Local notebook</h1>
            <p className="muted">Notes and copied files stay in this browser’s local storage. The workspace identity remains stable when you close and reopen it.</p>
          </div>
        </div>
        <section className="connected-card" data-testid="local-workspace-card">
          <div className="section-title">This device</div>
          <div className="connected-table">
            <div className="connected-table-row"><span>Workspace</span><strong data-testid="local-workspace-identity" data-workspace-scope={LOCAL_WORKSPACE_SCOPE}>This browser</strong></div>
            <div className="connected-table-row"><span>Saved notes</span><strong>{manifest.entryCount}</strong></div>
            <div className="connected-table-row"><span>Copied attachments</span><strong>{manifest.attachmentCount}</strong></div>
            <div className="connected-table-row"><span>Cloud requests</span><strong>Off while using this workspace</strong></div>
          </div>
        </section>

        <section className="connected-card" data-testid="cached-notes-preview">
          <div className="section-title">Previously saved notes</div>
          <p className="muted">Preview an existing on-device notebook cache first. Copying creates new local records and leaves that saved notebook untouched.</p>
          <div className="settings-actions" style={{ marginTop: 10 }}>
            <button className="ghost icon-btn" type="button" onClick={() => void onPreviewCachedNotebooks()}>
              <span className="icon"><UiIcon name="search" /></span>
              {cachedSourcesLoaded ? 'Refresh preview' : 'Preview saved notes'}
            </button>
          </div>
          {cachedSourceStatus && <div className="muted tiny" role="status" style={{ marginTop: 10 }}>{cachedSourceStatus}</div>}
          {cachedNotebookSources.length > 0 && (
            <>
              <label className="field" style={{ marginTop: 12 }}>
                <span>Saved notebook</span>
                <select value={selectedCachedSourceId} onChange={(event) => onSelectCachedSource(event.currentTarget.value)}>
                  {cachedNotebookSources.map((source) => (
                    <option key={source.id} value={source.id}>{source.label}</option>
                  ))}
                </select>
              </label>
              {selectedCachedSource && (
                <>
                  <div className="connected-table" style={{ marginTop: 12 }}>
                    <div className="connected-table-row"><span>Notes</span><strong>{cachedEntries.length}</strong></div>
                    <div className="connected-table-row"><span>Attachments available to copy</span><strong>{selectedCachedSource.availableAttachmentIds.length}</strong></div>
                    <div className="connected-table-row"><span>Attachments unavailable</span><strong>{unavailableAttachments}</strong></div>
                  </div>
                  <ul className="connected-list" data-testid="cached-note-list">
                    {cachedEntries.slice(0, 8).map((entry) => (
                      <li key={entry.id} className="connected-list-item">
                        <span>{entry.dateBucket}</span>
                        <strong>{entry.title || 'Untitled note'}</strong>
                      </li>
                    ))}
                  </ul>
                  <button
                    className="accent icon-btn"
                    type="button"
                    onClick={() => onCopyCachedNotebook(selectedCachedSource.id)}
                    disabled={journalCoreStatus === 'loading'}
                  >
                    <span className="icon"><UiIcon name="download" /></span>
                    Copy these notes here
                  </button>
                </>
              )}
            </>
          )}
        </section>

        <div className="connected-grid two">
          <section className="connected-card" data-testid="storage-health-card">
            <div className="section-title">Local storage</div>
            <div className="connected-table storage-health-table">
              <div className="connected-table-row"><span>Storage access</span><strong>{storageHealth.supported ? 'Available' : storageHealth.checked ? 'Not available' : 'Checking'}</strong></div>
              <div className="connected-table-row"><span>Persistence</span><strong data-testid="storage-persistence-status">{persistenceLabel}</strong></div>
              <div className="connected-table-row"><span>Estimated local usage</span><strong>{storageHealth.usage == null ? 'Unknown' : fileSizeLabel(storageHealth.usage)}</strong></div>
              <div className="connected-table-row"><span>Estimated quota</span><strong>{storageHealth.quota == null ? 'Unknown' : fileSizeLabel(storageHealth.quota)}</strong></div>
            </div>
            <div className="settings-actions" style={{ marginTop: 10 }}>
              <button className="ghost icon-btn" type="button" onClick={() => void requestPersistentStorage()} disabled={!canRequestPersistentStorage || storagePersisting} data-testid="storage-persist-button">
                <span className="icon"><UiIcon name="save" /></span>
                {storagePersisting ? 'Requesting…' : 'Keep offline copy'}
              </button>
            </div>
            {storageHealth.error && <div className="settings-note warning-note">{storageHealth.error}</div>}
          </section>
          <section className="connected-card">
            <div className="section-title">Backup and restore</div>
            <p className="muted">The portable backup includes note data and the actual copied attachment files.</p>
            <div className="settings-actions" style={{ marginTop: 10 }}>
              <button className="ghost icon-btn" type="button" onClick={() => void onExportBackup()}>
                <span className="icon"><UiIcon name="download" /></span>
                Export backup
              </button>
              <button className="ghost icon-btn" type="button" onClick={() => backupInputRef.current?.click()}>
                <span className="icon"><UiIcon name="folder" /></span>
                Restore backup
              </button>
              <input ref={backupInputRef} type="file" accept="application/json,.json" style={{ display: 'none' }} data-testid="restore-backup-input" onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) void onImportBackup(file)
              }} />
            </div>
            {backupStatus && <div className={backupStatus.ok ? 'settings-success' : 'settings-error'}>
              {backupStatus.message}
              {backupStatus.result && <span> Restored {backupStatus.result.entries} notes, {backupStatus.result.attachments} attachments, and {backupStatus.result.blobs} files.</span>}
            </div>}
          </section>
        </div>
        <section className="connected-card">
          <div className="section-title">Notebook save status</div>
          <div className="connected-table">
            <div className="connected-table-row"><span>Local database</span><strong>{journalCoreStatus}</strong></div>
            <div className="connected-table-row"><span>Saved from</span><strong>{journalCoreSource}</strong></div>
            <div className="connected-table-row"><span>Waiting to save</span><strong>{journalCoreQueueCount}</strong></div>
          </div>
          {journalCoreError && <div className="settings-error">{journalCoreError}</div>}
        </section>
      </main>
    )
  }

  return (
    <main className="panel editor connected-workspace" data-testid="sync-pane">
      <div className="connected-page-head">
        <div>
          <div className="eyebrow">Sync</div>
          <h1>Google Drive</h1>
          <p className="muted">
            {isDriveConnected ? 'Your notebook is saved to Drive and available offline on this device.' : 'Sign in with Google to open your notebook.'}
          </p>
        </div>
        <button className="accent icon-btn" type="button" onClick={() => void onRunDriveSync()} disabled={syncing}>
          <span className="icon"><UiIcon name="refresh" /></span>
          {driveActionLabel}
        </button>
      </div>

      <div className="sync-focus-grid">
        <section className="connected-card sync-account-card">
          <div className="section-title">Account</div>
          {isDriveConnected ? (
            <div className="drive-account-card" data-testid="drive-account-card">
              {account?.picture ? <img src={account.picture} alt="" className="drive-account-avatar" /> : <div className="drive-account-avatar fallback">{account?.email?.slice(0, 1).toUpperCase() || 'G'}</div>}
              <div>
                <strong>{accountDisplayName(account)}</strong>
                <span>{accountEmailDisplay(account)}</span>
                <small>{driveConnection.lastSyncAt ? `Last sync ${new Date(driveConnection.lastSyncAt).toLocaleString()}` : 'All changes saved'}</small>
              </div>
              <button className="ghost subtle" type="button" onClick={() => void onDisconnectDrive()} disabled={syncing}>
                Sign out
              </button>
            </div>
          ) : (
            <div className="drive-account-card local-only" data-testid="drive-account-card">
              <div className="drive-account-avatar fallback"><UiIcon name="note" /></div>
              <div>
                <strong>Google account required</strong>
                <span>Sign in to open your notebook.</span>
                <small>Your Drive stores this notebook.</small>
                {googleOAuthNeedsExternalBrowser && (
                  <small className="drive-oauth-browser-note">
                    Open this app in Brave or Chrome to finish sign-in.
                  </small>
                )}
              </div>
              <button className="accent" type="button" onClick={() => void onRunDriveSync()} disabled={syncing}>
                Continue with Google
              </button>
            </div>
          )}
          {driveConnection.lastError && (
            <details className="settings-disclosure sync-advanced debug-details">
              <summary className="settings-disclosure-summary">
              <span><strong>Drive details</strong><span className="muted tiny">View the latest Drive response.</span></span>
                <span className="status-chip warning">Needs review</span>
              </summary>
              <div className="settings-disclosure-body">
                <div className="settings-error">{driveConnection.lastError}</div>
              </div>
            </details>
          )}
        </section>

        <section className="connected-card sync-status-card">
          <div className="section-title">Notebook</div>
          <div className="sync-simple-status">
            <span className={`status-chip ${isDriveConnected ? 'success' : 'warning'}`}>{connectionStatus}</span>
            <span>{driveConnection.folderName || DRIVE_ROOT_FOLDER}</span>
          </div>
          <details className="settings-disclosure sync-advanced debug-details">
            <summary className="settings-disclosure-summary">
              <span><strong>Notebook settings</strong><span className="muted tiny">Folder name and latest save.</span></span>
            </summary>
            <div className="settings-disclosure-body">
              <div className="settings-grid">
                <label className="field">
                  <span>Notebook name</span>
                  <input
                    value={driveConnection.folderName}
                    onChange={(event) => onDriveConnectionChange((prev) => ({ ...prev, folderName: event.target.value || DRIVE_ROOT_FOLDER }))}
                    placeholder={DRIVE_ROOT_FOLDER}
                  />
                </label>
                <label className="field">
                  <span>Last saved</span>
                  <input value={driveConnection.lastSyncAt ? new Date(driveConnection.lastSyncAt).toLocaleString() : 'Not synced yet'} readOnly />
                </label>
              </div>
            </div>
          </details>
        </section>
      </div>

      <details className="settings-disclosure sync-advanced sync-diagnostics">
        <summary className="settings-disclosure-summary">
          <span><strong>Advanced</strong><span className="muted tiny">Backup, offline storage, and conflicts.</span></span>
          <span className={`status-chip ${conflicts.length ? 'warning' : 'success'}`}>{conflicts.length ? `${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}` : 'Up to date'}</span>
        </summary>
        <div className="settings-disclosure-body connected-grid two">
        {syncSummary && (
          <section className="connected-card">
            <div className="section-title">Last save</div>
            <div className="connected-table">
              <div className="connected-table-row"><span>Completed</span><strong>{new Date(syncSummary.syncedAt).toLocaleString()}</strong></div>
              <div className="connected-table-row"><span>Entries</span><strong>{syncSummary.pulledEntries} pulled / {syncSummary.pushedEntries} pushed</strong></div>
              <div className="connected-table-row"><span>Attachments</span><strong>{syncSummary.pulledAttachments} pulled / {syncSummary.pushedAttachments} saved</strong></div>
              <div className="connected-table-row"><span>Files</span><strong>{syncSummary.downloadedBlobs} downloaded / {syncSummary.uploadedBlobs} uploaded</strong></div>
              <div className="connected-table-row"><span>Deletes</span><strong>{syncSummary.pushedTombstones} saved</strong></div>
              <div className="connected-table-row"><span>Conflicts</span><strong>{syncSummary.conflicts}</strong></div>
            </div>
          </section>
        )}
        <section className="connected-card">
          <div className="section-title">Offline access</div>
          <div className="connected-table">
            <div className="connected-table-row"><span>Notebook</span><strong>{journalCoreStatus}</strong></div>
            <div className="connected-table-row"><span>Loaded from</span><strong>{journalCoreSource}</strong></div>
            <div className="connected-table-row"><span>Waiting to save</span><strong>{journalCoreQueueCount}</strong></div>
            <div className="connected-table-row"><span>Drive notebook</span><strong>{driveConnection.folderId ? 'Connected' : 'Not connected'}</strong></div>
          </div>
          {journalCoreError && <div className="settings-error">{journalCoreError}</div>}
        </section>
        <section className="connected-card" data-testid="storage-health-card">
          <div className="section-title">Offline storage</div>
          <p className="muted">The notebook keeps an offline copy on this device. Files download when opened.</p>
          <div className="connected-table storage-health-table">
            <div className="connected-table-row"><span>Storage access</span><strong>{storageHealth.supported ? 'Available' : storageHealth.checked ? 'Not available' : 'Checking'}</strong></div>
            <div className="connected-table-row"><span>Persistence</span><strong data-testid="storage-persistence-status">{persistenceLabel}</strong></div>
            <div className="connected-table-row"><span>Estimated local usage</span><strong>{storageHealth.usage == null ? 'Unknown' : fileSizeLabel(storageHealth.usage)}</strong></div>
            <div className="connected-table-row"><span>Estimated quota</span><strong>{storageHealth.quota == null ? 'Unknown' : fileSizeLabel(storageHealth.quota)}</strong></div>
            <div className="connected-table-row"><span>Attachment blob policy</span><strong>On demand</strong></div>
          </div>
          <div className="settings-actions" style={{ marginTop: 10 }}>
            <button
              className="ghost icon-btn"
              type="button"
              onClick={() => void requestPersistentStorage()}
              disabled={!canRequestPersistentStorage || storagePersisting}
              data-testid="storage-persist-button"
            >
              <span className="icon"><UiIcon name="save" /></span>
              {storagePersisting ? 'Requesting...' : 'Keep offline copy'}
            </button>
          </div>
          {storageHealth.error && <div className="settings-note warning-note" data-testid="storage-health-note">{storageHealth.error}</div>}
        </section>
        <section className="connected-card">
          <div className="section-title">Backup and restore</div>
          <p className="muted">Export a private backup with entries, files, conflicts, and offline file copies.</p>
          <div className="settings-actions" style={{ marginTop: 10 }}>
            <button className="ghost icon-btn" type="button" onClick={() => void onExportBackup()}>
              <span className="icon"><UiIcon name="download" /></span>
              Export backup
            </button>
            <button className="ghost icon-btn" type="button" onClick={() => backupInputRef.current?.click()}>
              <span className="icon"><UiIcon name="folder" /></span>
              Restore backup
            </button>
            <input
              ref={backupInputRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              data-testid="restore-backup-input"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) void onImportBackup(file)
              }}
            />
          </div>
          {backupStatus && (
            <div className={backupStatus.ok ? 'settings-success' : 'settings-error'}>
              {backupStatus.message}
              {backupStatus.result && (
                <span> Restored {backupStatus.result.entries} entries, {backupStatus.result.attachments} attachments, and {backupStatus.result.blobs} blobs.</span>
              )}
            </div>
          )}
        </section>
        <section className="connected-card">
          <div className="section-title">Notebook summary</div>
          <div className="connected-table">
            <div className="connected-table-row"><span>Entries</span><strong>{manifest.entryCount}</strong></div>
            <div className="connected-table-row"><span>Attachments</span><strong>{manifest.attachmentCount}</strong></div>
            <div className="connected-table-row"><span>Inbox files</span><strong>{manifest.fileBoxCount}</strong></div>
            <div className="connected-table-row"><span>File events</span><strong>{manifest.transferCount}</strong></div>
          </div>
        </section>
        <section className="connected-card">
          <div className="section-title">Conflicts</div>
          <div className="connected-list">
            {conflicts.length === 0 && <div className="connected-empty">No conflicts.</div>}
            {conflicts.map((conflict) => (
              <div className="connected-row" key={conflict.id}>
                <div className="connected-row-icon"><UiIcon name="alert" /></div>
                <div className="connected-row-main">
                  <strong>{conflict.entityKind} - {conflict.entityId}</strong>
                  <span>{conflict.summary}</span>
                  {conflict.resolution === 'pending' ? (
                    <div className="conflict-actions">
                      <button className="ghost" type="button" onClick={() => onResolveConflict(conflict.id, 'local-won')}>Use local</button>
                      <button className="ghost" type="button" onClick={() => onResolveConflict(conflict.id, 'remote-won')}>Use Drive copy</button>
                      <button className="ghost" type="button" onClick={() => onResolveConflict(conflict.id, 'kept-copy')}>Keep both</button>
                    </div>
                  ) : (
                    <span className="status-chip success">{conflict.resolution}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
        </div>
      </details>
    </main>
  )
}

function TransferRow({ transfer, compact = false }: { transfer: TransferRecord; compact?: boolean }) {
  return (
    <div className={`connected-row ${compact ? 'compact' : ''}`}>
      <div className="connected-row-icon"><UiIcon name="refresh" /></div>
      <div className="connected-row-main">
        <strong>{transfer.filename}</strong>
        <span>{transfer.fromDeviceName} - {new Date(transfer.updatedAt).toLocaleString()}</span>
      </div>
      <span className={`status-chip ${transfer.status === 'failed' || transfer.status === 'conflict' ? 'danger' : transfer.status === 'attached' || transfer.status === 'available' ? 'success' : 'warning'}`}>
        {transferStatusLabel(transfer.status)}
      </span>
    </div>
  )
}

function ProtocolPane({ protocol, onUpdateProtocol, onUpdateProtocolMeta, onOpenMobileNav }: ProtocolPaneProps) {
  const [isEditing, setIsEditing] = useState(false)
  const [draftTitle, setDraftTitle] = useState(protocol?.title ?? '')
  const [headerCollapsed, setHeaderCollapsed] = useState(false)
  const [editor] = useState<HistoryReactEditor>(() =>
    withHistory(withChecklists(withReact(createEditor() as ReactEditor))) as HistoryReactEditor
  )
  const [editorRevision, setEditorRevision] = useState(0)
  const [editorValue, setEditorValue] = useState<Descendant[]>(
    () => blocksToSlate(protocol?.content ?? [{ id: 'b-empty', type: 'paragraph', text: '' }])
  )

  const focusEditor = useCallback(() => {
    try {
      const start = Editor.start(editor, [])
      Transforms.select(editor, start)
      ReactEditor.focus(editor)
    } catch {
      // Slate can briefly expose an empty root while switching protocols; focus will retry on the next edit action.
    }
  }, [editor])

  useEffect(() => {
    if (!isEditing) return
    window.requestAnimationFrame(() => focusEditor())
  }, [focusEditor, isEditing])

  const viewSections = useMemo(() => {
    const blocks = protocol?.content ?? []
    const sections: Array<{ key: string; blocks: Block[] }> = []
    let current: { key: string; blocks: Block[] } | null = null

    for (const block of blocks) {
      if (block.type === 'heading' && block.level === 2) {
        current = { key: block.id, blocks: [block] }
        sections.push(current)
        continue
      }

      if (!current) {
        current = { key: 'intro', blocks: [] }
        sections.push(current)
      }

      current.blocks.push(block)
    }

    return sections
  }, [protocol?.content])

  if (!protocol) {
    return (
      <main className="panel editor">
        <div className="empty">Select or create a protocol to get started.</div>
      </main>
    )
  }

  const handleSave = () => {
    const updatedBlocks = slateToBlocks(editorValue)
    const timestamp = new Date().toISOString()
    updatedBlocks.forEach((b) => {
      b.updatedAt = timestamp
      b.updatedBy = 'me'
    })
    onUpdateProtocol(protocol.id, updatedBlocks)
    if (draftTitle.trim() && draftTitle.trim() !== protocol.title) {
      onUpdateProtocolMeta(protocol.id, { title: draftTitle.trim() })
    } else if (!draftTitle.trim()) {
      setDraftTitle(protocol.title)
    }
    setIsEditing(false)
  }

  return (
    <main className="panel editor">
      <div className={`editor-header protocol-editor-header ${headerCollapsed ? 'collapsed' : ''}`} data-testid="protocol-header">
        <div className="editor-header-inner">
          <div className="breadcrumb-row">
            <button
              className="ghost icon-btn mobile-open-sidebar"
              type="button"
              onClick={onOpenMobileNav}
              aria-label="Open navigation"
              data-testid="mobile-open-sidebar-protocol"
            >
              <span className="icon"><UiIcon name="list" /></span>
              Menu
            </button>
            <div className="breadcrumbs">
              <span>Protocol</span>
              <span>/</span>
              <span className="pill soft">Library</span>
            </div>
            <div className="editor-actions">
              <button
                className="ghost icon-btn"
                type="button"
                onClick={() => setHeaderCollapsed((prev) => !prev)}
                data-testid="protocol-header-toggle"
              >
                <span className="icon"><UiIcon name={headerCollapsed ? 'chevronDown' : 'chevronUp'} /></span>
                {headerCollapsed ? 'Show header' : 'Hide header'}
              </button>
              {!isEditing ? (
                <button className="accent icon-btn" onClick={() => setIsEditing(true)}>
                  <span className="icon"><UiIcon name="edit" /></span>
                  Edit
                </button>
              ) : (
                <div className="edit-actions">
                  <button
                    className="ghost icon-btn"
                    onClick={() => {
                      setIsEditing(false)
                      setEditorValue(blocksToSlate(protocol.content))
                      setDraftTitle(protocol.title)
                    }}
                  >
                    <span className="icon"><UiIcon name="x" /></span>
                    Cancel
                  </button>
                  <button className="accent icon-btn" onClick={handleSave} data-testid="protocol-save">
                    <span className="icon"><UiIcon name="save" /></span>
                    Save
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="meta-row">
            <span className="muted tiny">Edited {dateOnly.format(new Date(protocol.lastEditedDatetime))}</span>
          </div>
          <div className="title-row">
            {isEditing ? (
              <input
                className="protocol-title-input"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Protocol title"
              />
            ) : (
              <h1>{protocol.title}</h1>
            )}
          </div>
          {isEditing && (
            <div className="editor-toolbar-dock">
              <ProtocolInsertBar editor={editor} revision={editorRevision} />
            </div>
          )}
        </div>
      </div>

      {!isEditing ? (
        <div className="blocks" data-testid="protocol-view" key={`protocol-view-${protocol.id}`}>
          {viewSections.map((section) => (
            <section key={`${protocol.id}-${section.key}`} className="content-section">
              {section.blocks.map((block) => (
                <div key={`${protocol.id}-${block.id}`} className="block-shell">
                  <BlockRenderer block={block} attachments={{}} attachmentUrls={{}} />
                </div>
              ))}
            </section>
          ))}
        </div>
      ) : (
        <div className="editor-surface">
          <Slate
            key={protocol.id}
            editor={editor}
            initialValue={editorValue}
            onChange={(value) => {
              setEditorValue(value)
              setEditorRevision((rev) => rev + 1)
            }}
          >
            <Editable
              renderElement={renderElement}
              renderLeaf={renderLeaf}
              className="slate-editor"
              placeholder="Write your protocol..."
              data-testid="protocol-editor"
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && !event.altKey) {
                  const key = event.key.toLowerCase()
                  if (key === 'z') {
                    event.preventDefault()
                    if (event.shiftKey) {
                      HistoryEditor.redo(editor)
                    } else {
                      HistoryEditor.undo(editor)
                    }
                    return
                  }
                  if (key === 'y') {
                    event.preventDefault()
                    HistoryEditor.redo(editor)
                    return
                  }
                  if (key === 'b') {
                    event.preventDefault()
                    toggleMark(editor, 'bold')
                    return
                  }
                  if (key === 'i') {
                    event.preventDefault()
                    toggleMark(editor, 'italic')
                    return
                  }
                  if (key === 'u') {
                    event.preventDefault()
                    toggleMark(editor, 'underline')
                    return
                  }
                }

                if (event.key !== 'Backspace' && event.key !== 'Delete') return

                const selection = editor.selection
                if (!selection) return
                handleDestructiveSelectionKey(editor, selection, event)
              }}
            />
          </Slate>
          <div className="muted tiny">Tip: use the insert bar above to add sections.</div>
        </div>
      )}
    </main>
  )
}

interface BlockRendererProps {
  block: Block
  attachments: Record<string, Attachment>
  attachmentUrls: Record<string, string>
  onUpdateBlock?: (block: Block) => void
  onPreviewImage?: (src: string, title: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isBlock(value: unknown): value is Block {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' && typeof value.type === 'string'
}

const renderElement = (props: RenderElementProps) => {
  const { element, attributes, children } = props
  const style = getBlockStyle(element.align)
  const locked = element.locked === true
  const guideText = typeof element.guide === 'string' ? element.guide : ''
  const showGuide = guideText && Node.string(element) === ''
  const guideEl = showGuide ? (
    <span className="slate-placeholder" contentEditable={false}>
      {guideText}
    </span>
  ) : null
  switch (element.type) {
    case 'heading-two':
      return locked ? (
        <h2
          className="block-heading h2 locked-block"
          {...attributes}
          style={style}
          data-block-id={(element as { blockId?: string }).blockId}
        >
          {children}
        </h2>
      ) : (
        <h2
          className="block-heading h2"
          {...attributes}
          style={style}
          data-block-id={(element as { blockId?: string }).blockId}
        >
          {children}
        </h2>
      )
    case 'heading-three':
      return locked ? (
        <h3
          className="block-heading h3 locked-block"
          {...attributes}
          style={style}
          data-block-id={(element as { blockId?: string }).blockId}
        >
          {children}
        </h3>
      ) : (
        <h3
          className="block-heading h3"
          {...attributes}
          style={style}
          data-block-id={(element as { blockId?: string }).blockId}
        >
          {children}
        </h3>
      )
    case 'quote':
      return (
        <blockquote className="quote" {...attributes} style={style} data-block-id={(element as { blockId?: string }).blockId}>
          {guideEl}
          {children}
        </blockquote>
      )
    case 'paragraph':
      return (
        <p className="block-paragraph" {...attributes} style={style} data-block-id={(element as { blockId?: string }).blockId}>
          {guideEl}
          {children}
        </p>
      )
    case 'checklist':
      return <ChecklistElement {...props} />
    case 'check-item':
      return <CheckItemElement {...props} />
    case 'list':
      return <ListElement {...props} />
    case 'list-item':
      return <ListItemElement {...props} />
    case 'attachment':
      return <AttachmentElement {...props} />
    case 'table': {
      return <TableElement {...props} />
    }
    case 'divider':
      return (
        <div {...attributes} contentEditable={false} className="readonly-block">
          <hr className="divider" />
          {children}
        </div>
      )
    case 'readonly':
      return (
        <div {...attributes} contentEditable={false} className="readonly-block">
          <span className="pill soft">{typeof element.label === 'string' ? element.label : 'Attachment'}</span>
          {children}
        </div>
      )
    default:
      return (
        <p className="block-paragraph" {...attributes} style={style}>
          {children}
        </p>
      )
  }
}

const renderLeaf = ({ attributes, children, leaf }: RenderLeafProps) => {
  let content = children
  if ((leaf as unknown as { underline?: boolean }).underline) content = <u>{content}</u>
  if ((leaf as unknown as { italic?: boolean }).italic) content = <em>{content}</em>
  if ((leaf as unknown as { bold?: boolean }).bold) content = <strong>{content}</strong>
  const superscript = (leaf as unknown as { superscript?: boolean }).superscript === true
  const subscript = (leaf as unknown as { subscript?: boolean }).subscript === true
  const font = isFontStyle((leaf as unknown as { font?: unknown }).font)
    ? ((leaf as unknown as { font?: FontStyle }).font as FontStyle)
    : undefined
  const fontSize = isFontSize((leaf as unknown as { fontSize?: unknown }).fontSize)
    ? ((leaf as unknown as { fontSize?: FontSize }).fontSize as FontSize)
    : undefined
  const color = normalizeColor((leaf as unknown as { color?: unknown }).color)
  const highlight = normalizeColor((leaf as unknown as { highlight?: unknown }).highlight)
  const style: React.CSSProperties = {}
  if (font) style.fontFamily = FONT_STYLE_MAP[font]
  if (fontSize) style.fontSize = `${fontSize}px`
  if (color) style.color = color
  if (highlight) {
    style.backgroundColor = highlight
    style.padding = '0 2px'
    style.borderRadius = '2px'
    style.boxDecorationBreak = 'clone'
  }
  const hasStyle = Object.keys(style).length > 0
  if (superscript) {
    content = <sup>{content}</sup>
  } else if (subscript) {
    content = <sub>{content}</sub>
  }
  return (
    <span {...attributes} style={hasStyle ? style : undefined}>
      {content}
    </span>
  )
}

type MarkFormat = 'bold' | 'italic' | 'underline'
type ScriptFormat = 'superscript' | 'subscript'
type FontStyle = 'body' | 'display' | 'mono'
type FontSize = 12 | 14 | 16 | 18 | 20 | 24 | 28
type TextAlign = 'left' | 'center' | 'right' | 'justify'

const FONT_STYLE_MAP: Record<FontStyle, string> = {
  body: 'var(--font-body)',
  display: 'var(--font-display)',
  mono: 'var(--font-mono)',
}

const FONT_SIZE_OPTIONS: FontSize[] = [12, 14, 16, 18, 20, 24, 28]
const DEFAULT_FONT_SIZE: FontSize = 16
const FONT_COLOR_SWATCHES = ['#0f172a', '#1d4ed8', '#0f766e', '#b45309', '#b91c1c', '#7c3aed']
const DEFAULT_HIGHLIGHT = '#fef08a'
const HIGHLIGHT_SWATCHES = ['#fef08a', '#bbf7d0', '#bfdbfe', '#fecaca', '#fed7aa', '#e9d5ff']

function isTextAlignValue(value: unknown): value is TextAlign {
  return value === 'left' || value === 'center' || value === 'right' || value === 'justify'
}

function isFontStyle(value: unknown): value is FontStyle {
  return value === 'body' || value === 'display' || value === 'mono'
}

function isFontSize(value: unknown): value is FontSize {
  return typeof value === 'number' && FONT_SIZE_OPTIONS.includes(value as FontSize)
}

function normalizeColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed) || /^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed
  return undefined
}

function isMarkActive(editor: ReactEditor, format: MarkFormat): boolean {
  const marks = Editor.marks(editor) as Record<string, unknown> | null
  return marks?.[format] === true
}

function toggleMark(editor: ReactEditor, format: MarkFormat) {
  if (isMarkActive(editor, format)) {
    Editor.removeMark(editor, format)
  } else {
    Editor.addMark(editor, format, true)
  }
}

function isScriptActive(editor: ReactEditor, format: ScriptFormat): boolean {
  const marks = Editor.marks(editor) as Record<string, unknown> | null
  return marks?.[format] === true
}

function toggleScript(editor: ReactEditor, format: ScriptFormat) {
  const other: ScriptFormat = format === 'superscript' ? 'subscript' : 'superscript'
  if (isScriptActive(editor, format)) {
    Editor.removeMark(editor, format)
  } else {
    Editor.removeMark(editor, other)
    Editor.addMark(editor, format, true)
  }
}

function getActiveFont(editor: ReactEditor): FontStyle {
  const marks = Editor.marks(editor) as Record<string, unknown> | null
  const current = marks?.font
  return isFontStyle(current) ? current : 'body'
}

function setFontMark(editor: ReactEditor, font: FontStyle) {
  if (font === 'body') {
    Editor.removeMark(editor, 'font')
  } else {
    Editor.addMark(editor, 'font', font)
  }
}

function getActiveFontSize(editor: ReactEditor): FontSize {
  const marks = Editor.marks(editor) as Record<string, unknown> | null
  const current = marks?.fontSize
  return isFontSize(current) ? current : DEFAULT_FONT_SIZE
}

function setFontSizeMark(editor: ReactEditor, size: FontSize) {
  if (size === DEFAULT_FONT_SIZE) {
    Editor.removeMark(editor, 'fontSize')
  } else {
    Editor.addMark(editor, 'fontSize', size)
  }
}

function getActiveColor(editor: ReactEditor): string {
  const marks = Editor.marks(editor) as Record<string, unknown> | null
  return normalizeColor(marks?.color) ?? '#0f172a'
}

function setColorMark(editor: ReactEditor, color: string) {
  const normalized = normalizeColor(color)
  if (!normalized || normalized === '#0f172a') {
    Editor.removeMark(editor, 'color')
  } else {
    Editor.addMark(editor, 'color', normalized)
  }
}

function clearColorMark(editor: ReactEditor) {
  Editor.removeMark(editor, 'color')
}

function getActiveHighlight(editor: ReactEditor): string {
  const marks = Editor.marks(editor) as Record<string, unknown> | null
  return normalizeColor(marks?.highlight) ?? DEFAULT_HIGHLIGHT
}

function setHighlightMark(editor: ReactEditor, color: string) {
  const normalized = normalizeColor(color)
  if (!normalized) {
    Editor.removeMark(editor, 'highlight')
  } else {
    Editor.addMark(editor, 'highlight', normalized)
  }
}

function toggleHighlight(editor: ReactEditor, color: string) {
  const normalized = normalizeColor(color)
  if (!normalized) {
    Editor.removeMark(editor, 'highlight')
    return
  }
  const marks = Editor.marks(editor) as Record<string, unknown> | null
  const current = normalizeColor(marks?.highlight)
  if (current === normalized) {
    Editor.removeMark(editor, 'highlight')
  } else {
    Editor.addMark(editor, 'highlight', normalized)
  }
}

function clearHighlightMark(editor: ReactEditor) {
  Editor.removeMark(editor, 'highlight')
}

function getActiveBlockEntry(editor: ReactEditor): [SlateElement, Path] | null {
  const entry = Editor.above(editor, {
    match: (n) => SlateElement.isElement(n) && typeof (n as { blockId?: unknown }).blockId === 'string',
  })
  return entry ? (entry as [SlateElement, Path]) : null
}

const ALIGNABLE_TYPES = new Set(['paragraph', 'heading-two', 'heading-three', 'quote', 'checklist', 'list'])

function getBlockStyle(align?: unknown): React.CSSProperties | undefined {
  if (!isTextAlignValue(align)) return undefined
  return { textAlign: align }
}

function getActiveAlign(editor: ReactEditor): TextAlign {
  const entry = getActiveBlockEntry(editor)
  const align = entry ? (entry[0] as { align?: unknown }).align : undefined
  return isTextAlignValue(align) ? align : 'left'
}

function setAlign(editor: ReactEditor, align: TextAlign) {
  const value = align === 'left' ? undefined : align
  Transforms.setNodes(
    editor,
    { align: value },
    {
      match: (n) => SlateElement.isElement(n) && ALIGNABLE_TYPES.has(String((n as { type?: unknown }).type)),
      split: true,
    }
  )
}

function AlignIcon({ align }: { align: TextAlign }) {
  return (
    <span className={`align-icon align-icon-${align}`} aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </span>
  )
}

function insertHeadingBlock(editor: ReactEditor, level: 2 | 3 = 2) {
  const entry = getActiveBlockEntry(editor)
  const insertAt = entry ? Path.next(entry[1]) : [editor.children.length]
  const blockId = newId('b-')
  const headingNode: Descendant = {
    type: level === 3 ? 'heading-three' : 'heading-two',
    blockId,
    children: [{ text: '' }],
  }
  const paragraphNode: Descendant = { type: 'paragraph', blockId: newId('b-'), children: [{ text: '' }] }
  Transforms.insertNodes(editor, [headingNode, paragraphNode], { at: insertAt })
  Transforms.select(editor, Editor.start(editor, insertAt))
  ReactEditor.focus(editor)
}

function insertSection(editor: ReactEditor, label: string) {
  const entry = getActiveBlockEntry(editor)
  const insertAt = entry ? Path.next(entry[1]) : [editor.children.length]
  const headingNode: Descendant = {
    type: 'heading-two',
    blockId: newId('b-'),
    children: [{ text: label }],
  }
  const paragraphNode: Descendant = { type: 'paragraph', blockId: newId('b-'), children: [{ text: '' }] }
  Transforms.insertNodes(editor, [headingNode, paragraphNode], { at: insertAt })
  const paragraphPath = Path.next(insertAt)
  Transforms.select(editor, Editor.start(editor, paragraphPath))
  ReactEditor.focus(editor)
}

function insertSectionWithChecklist(editor: ReactEditor, label: string) {
  const entry = getActiveBlockEntry(editor)
  const insertAt = entry ? Path.next(entry[1]) : [editor.children.length]
  const headingNode: Descendant = {
    type: 'heading-two',
    blockId: newId('b-'),
    children: [{ text: label }],
  }
  const checklistNode: Descendant = {
    type: 'checklist',
    blockId: newId('b-'),
    children: [{ type: 'check-item', itemId: newId('ci-'), done: false, children: [{ text: '' }] }],
  }
  const paragraphNode: Descendant = { type: 'paragraph', blockId: newId('b-'), children: [{ text: '' }] }
  Transforms.insertNodes(editor, [headingNode, checklistNode, paragraphNode], { at: insertAt })

  const base = typeof insertAt[0] === 'number' ? (insertAt[0] as number) : editor.children.length
  const checklistTextPath: Path = [base + 1, 0, 0]
  Transforms.select(editor, Editor.start(editor, checklistTextPath))
  ReactEditor.focus(editor)
}

function insertAttachmentMetaBlocks(editor: ReactEditor, blocks: Array<Block>) {
  if (blocks.length === 0) return
  const entry = getActiveBlockEntry(editor)
  const insertAt = entry ? Path.next(entry[1]) : [editor.children.length]

  const nodes: Descendant[] = blocks.map((block) => ({
    type: 'attachment',
    blockId: block.id,
    meta: block,
    children: [{ text: '' }],
  }))
  const paragraphNode: Descendant = { type: 'paragraph', blockId: newId('b-'), children: [{ text: '' }] }

  Transforms.insertNodes(editor, [...nodes, paragraphNode], { at: insertAt })

  const base = typeof insertAt[0] === 'number' ? (insertAt[0] as number) : editor.children.length
  const paragraphPath: Path = [base + nodes.length]
  Transforms.select(editor, Editor.start(editor, paragraphPath))
  ReactEditor.focus(editor)
}

function insertChecklistBlock(editor: ReactEditor) {
  const entry = getActiveBlockEntry(editor)
  const insertAt = entry ? Path.next(entry[1]) : [editor.children.length]
  const blockId = newId('b-')
  const checklistNode: Descendant = {
    type: 'checklist',
    blockId,
    children: [{ type: 'check-item', itemId: newId('ci-'), done: false, children: [{ text: '' }] }],
  }
  Transforms.insertNodes(editor, checklistNode, { at: insertAt })
  Transforms.select(editor, Editor.start(editor, insertAt.concat(0, 0)))
  ReactEditor.focus(editor)
}

function insertListBlock(editor: ReactEditor, style: ListStyle = 'dot') {
  const entry = getActiveBlockEntry(editor)
  const insertAt = entry ? Path.next(entry[1]) : [editor.children.length]
  const blockId = newId('b-')
  const listNode: Descendant = {
    type: 'list',
    blockId,
    listStyle: style,
    children: [{ type: 'list-item', itemId: newId('li-'), children: [{ text: '' }] }],
  }
  Transforms.insertNodes(editor, listNode, { at: insertAt })
  Transforms.select(editor, Editor.start(editor, insertAt.concat(0, 0)))
  ReactEditor.focus(editor)
}

function insertDividerBlock(editor: ReactEditor) {
  const entry = getActiveBlockEntry(editor)
  const insertAt = entry ? Path.next(entry[1]) : [editor.children.length]
  const blockId = newId('b-')
  const dividerNode: Descendant = { type: 'divider', blockId, meta: { id: blockId, type: 'divider' }, children: [{ text: '' }] }
  Transforms.insertNodes(editor, dividerNode, { at: insertAt })

  const paragraphPath = Path.next(insertAt)
  const paragraphNode: Descendant = { type: 'paragraph', blockId: newId('b-'), children: [{ text: '' }] }
  Transforms.insertNodes(editor, paragraphNode, { at: paragraphPath })
  Transforms.select(editor, Editor.start(editor, paragraphPath.concat(0)))
  ReactEditor.focus(editor)
}

function parseTableFromClipboard(text: string): string[][] | null {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((row) => row.split('\t'))
    .filter((row) => row.length > 0)
  const hasTable = rows.some((row) => row.length > 1)
  if (!hasTable || rows.length === 0) return null
  return rows
}

function parseWorkbookClipboard(text: string): string[][] {
  const trimmed = text.replace(/\r/g, '').trimEnd()
  if (!trimmed) return [['']]
  return trimmed.split('\n').map((row) => {
    const delimiter = row.includes('\t') ? '\t' : ','
    return row.split(delimiter).map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"'))
  })
}

function WorkbookSheet({
  data,
  styles,
  isEditing,
  onRequestEdit,
  onChange,
  onStylesChange,
}: {
  data: string[][]
  styles: WorkbookCellStyles
  isEditing: boolean
  onRequestEdit: () => void
  onChange: (data: string[][]) => void
  onStylesChange: (styles: WorkbookCellStyles) => void
}) {
  const grid = normalizeWorkbookData(data)
  const gridRef = useRef<HTMLTableElement>(null)
  const [selectedCell, setSelectedCell] = useState<WorkbookCellPosition>({ rowIdx: 0, colIdx: 0 })
  const [confirmClearWorkbook, setConfirmClearWorkbook] = useState(false)
  const [selectedRange, setSelectedRange] = useState<WorkbookCellRange>({
    start: { rowIdx: 0, colIdx: 0 },
    end: { rowIdx: 0, colIdx: 0 },
  })
  const selectedKey = workbookCellKey(selectedCell.rowIdx, selectedCell.colIdx)
  const selectedStyle = styles[selectedKey] ?? {}

  const rangeBounds = (range = selectedRange) => ({
    top: Math.min(range.start.rowIdx, range.end.rowIdx),
    bottom: Math.max(range.start.rowIdx, range.end.rowIdx),
    left: Math.min(range.start.colIdx, range.end.colIdx),
    right: Math.max(range.start.colIdx, range.end.colIdx),
  })

  const selectedBounds = rangeBounds()
  const selectedRangeSize =
    (selectedBounds.bottom - selectedBounds.top + 1) * (selectedBounds.right - selectedBounds.left + 1)
  const selectedRangeLabel = selectedRangeSize > 1
    ? `${workbookCellLabel({ rowIdx: selectedBounds.top, colIdx: selectedBounds.left })}:${workbookCellLabel({ rowIdx: selectedBounds.bottom, colIdx: selectedBounds.right })}`
    : workbookCellLabel(selectedCell)

  const setWorkbookSelection = (cell: WorkbookCellPosition, extend = false) => {
    const nextCell = {
      rowIdx: Math.max(0, Math.min(cell.rowIdx, WORKBOOK_MAX_ROWS - 1)),
      colIdx: Math.max(0, Math.min(cell.colIdx, WORKBOOK_MAX_COLS - 1)),
    }
    setSelectedCell(nextCell)
    setSelectedRange((prev) => (extend ? { start: prev.start, end: nextCell } : { start: nextCell, end: nextCell }))
  }

  const forEachSelectedCell = (callback: (rowIdx: number, colIdx: number) => void) => {
    const bounds = rangeBounds()
    for (let rowIdx = bounds.top; rowIdx <= bounds.bottom; rowIdx += 1) {
      for (let colIdx = bounds.left; colIdx <= bounds.right; colIdx += 1) {
        callback(rowIdx, colIdx)
      }
    }
  }

  const isInSelectedRange = (rowIdx: number, colIdx: number) => {
    const bounds = rangeBounds()
    return rowIdx >= bounds.top && rowIdx <= bounds.bottom && colIdx >= bounds.left && colIdx <= bounds.right
  }

  const ensureEditing = () => {
    if (!isEditing) onRequestEdit()
  }

  const updateCell = (rowIdx: number, colIdx: number, value: string) => {
    ensureEditing()
    const next = normalizeWorkbookData(grid)
    next[rowIdx][colIdx] = value
    onChange(next)
  }

  const updateCellStyle = (patch: Partial<WorkbookCellStyle>) => {
    ensureEditing()
    const nextStyles = { ...styles }
    forEachSelectedCell((rowIdx, colIdx) => {
      const key = workbookCellKey(rowIdx, colIdx)
      const nextStyle: WorkbookCellStyle = { ...(nextStyles[key] ?? {}), ...patch }
      ;(Object.keys(nextStyle) as Array<keyof WorkbookCellStyle>).forEach((styleKey) => {
        if (!nextStyle[styleKey]) delete nextStyle[styleKey]
      })
      if (workbookStyleHasContent(nextStyle)) nextStyles[key] = nextStyle
      else delete nextStyles[key]
    })
    onStylesChange(nextStyles)
  }

  const clearCellStyle = () => {
    ensureEditing()
    const nextStyles = { ...styles }
    forEachSelectedCell((rowIdx, colIdx) => {
      delete nextStyles[workbookCellKey(rowIdx, colIdx)]
    })
    onStylesChange(nextStyles)
  }

  const transformStyles = (transform: (rowIdx: number, colIdx: number) => WorkbookCellPosition | null) => {
    const nextStyles: WorkbookCellStyles = {}
    Object.entries(styles).forEach(([key, style]) => {
      const [rowIdx, colIdx] = key.split(':').map(Number)
      const next = transform(rowIdx, colIdx)
      if (!next || next.rowIdx < 0 || next.colIdx < 0 || next.rowIdx >= WORKBOOK_MAX_ROWS || next.colIdx >= WORKBOOK_MAX_COLS) return
      nextStyles[workbookCellKey(next.rowIdx, next.colIdx)] = style
    })
    onStylesChange(nextStyles)
  }

  const copySelection = async () => {
    const bounds = rangeBounds()
    const value = grid
      .slice(bounds.top, bounds.bottom + 1)
      .map((row) => row.slice(bounds.left, bounds.right + 1).join('\t'))
      .join('\n')
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      const fallback = document.createElement('textarea')
      fallback.value = value
      fallback.setAttribute('readonly', 'true')
      fallback.style.position = 'fixed'
      fallback.style.left = '-9999px'
      document.body.appendChild(fallback)
      fallback.select()
      try {
        document.execCommand('copy')
      } finally {
        fallback.remove()
      }
    }
  }

  const cutCell = async () => {
    ensureEditing()
    await copySelection()
    const next = normalizeWorkbookData(grid)
    forEachSelectedCell((rowIdx, colIdx) => {
      next[rowIdx][colIdx] = ''
    })
    onChange(next)
  }

  const pasteFromClipboard = async () => {
    ensureEditing()
    try {
      const text = await navigator.clipboard.readText()
      if (!text) return
      const bounds = rangeBounds()
      pasteCells(bounds.top, bounds.left, text)
    } catch {
      // The onPaste handler below covers standard browser paste events when direct clipboard read is blocked.
    }
  }

  const pasteCells = (startRow: number, startCol: number, text: string) => {
    ensureEditing()
    const pasted = parseWorkbookClipboard(text)
    const next = normalizeWorkbookData(grid)
    pasted.slice(0, WORKBOOK_MAX_ROWS - startRow).forEach((row, rowOffset) => {
      row.slice(0, WORKBOOK_MAX_COLS - startCol).forEach((cell, colOffset) => {
        next[startRow + rowOffset][startCol + colOffset] = cell
      })
    })
    onChange(normalizeWorkbookData(next))
  }

  const insertRow = (rowIdx: number) => {
    ensureEditing()
    const colCount = grid[0]?.length ?? WORKBOOK_MIN_COLS
    const next = [
      ...grid.slice(0, rowIdx),
      Array.from({ length: colCount }, () => ''),
      ...grid.slice(rowIdx),
    ].slice(0, WORKBOOK_MAX_ROWS)
    onChange(normalizeWorkbookData(next, Math.max(WORKBOOK_MIN_ROWS, next.length), colCount))
    transformStyles((row, col) => (row >= rowIdx ? { rowIdx: row + 1, colIdx: col } : { rowIdx: row, colIdx: col }))
    setWorkbookSelection({ rowIdx: Math.min(rowIdx, WORKBOOK_MAX_ROWS - 1), colIdx: selectedCell.colIdx })
  }

  const deleteRow = () => {
    ensureEditing()
    const next = grid.filter((_, idx) => idx !== selectedCell.rowIdx)
    onChange(normalizeWorkbookData(next, Math.max(WORKBOOK_MIN_ROWS, next.length), grid[0]?.length ?? WORKBOOK_MIN_COLS))
    transformStyles((row, col) => {
      if (row === selectedCell.rowIdx) return null
      return row > selectedCell.rowIdx ? { rowIdx: row - 1, colIdx: col } : { rowIdx: row, colIdx: col }
    })
    setWorkbookSelection({ ...selectedCell, rowIdx: Math.max(0, Math.min(selectedCell.rowIdx, next.length - 1)) })
  }

  const insertColumn = (colIdx: number) => {
    ensureEditing()
    const next = grid.map((row) => [
      ...row.slice(0, colIdx),
      '',
      ...row.slice(colIdx),
    ].slice(0, WORKBOOK_MAX_COLS))
    onChange(normalizeWorkbookData(next, grid.length, Math.min((grid[0]?.length ?? WORKBOOK_MIN_COLS) + 1, WORKBOOK_MAX_COLS)))
    transformStyles((row, col) => (col >= colIdx ? { rowIdx: row, colIdx: col + 1 } : { rowIdx: row, colIdx: col }))
    setWorkbookSelection({ rowIdx: selectedCell.rowIdx, colIdx: Math.min(colIdx, WORKBOOK_MAX_COLS - 1) })
  }

  const deleteColumn = () => {
    ensureEditing()
    const next = grid.map((row) => row.filter((_, idx) => idx !== selectedCell.colIdx))
    onChange(normalizeWorkbookData(next, grid.length, Math.max(WORKBOOK_MIN_COLS, (grid[0]?.length ?? WORKBOOK_MIN_COLS) - 1)))
    transformStyles((row, col) => {
      if (col === selectedCell.colIdx) return null
      return col > selectedCell.colIdx ? { rowIdx: row, colIdx: col - 1 } : { rowIdx: row, colIdx: col }
    })
    setWorkbookSelection({ ...selectedCell, colIdx: Math.max(0, Math.min(selectedCell.colIdx, (next[0]?.length ?? 1) - 1)) })
  }

  const clearWorkbook = () => {
    ensureEditing()
    onChange(makeEmptyWorkbookData())
    onStylesChange({})
    setConfirmClearWorkbook(false)
  }

  const renderFormatButton = (
    label: string,
    active: boolean,
    onClick: () => void,
    title: string,
    className = ''
  ) => (
    <button
      className={`workbook-format-button ${active ? 'active' : ''} ${className}`.trim()}
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
    >
      {label}
    </button>
  )

  const focusWorkbookCell = (cell: WorkbookCellPosition) => {
    window.requestAnimationFrame(() => {
      const input = gridRef.current?.querySelector<HTMLInputElement>(
        `input[data-workbook-row="${cell.rowIdx}"][data-workbook-col="${cell.colIdx}"]`
      )
      input?.focus({ preventScroll: true })
      input?.select()
      input?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }

  const moveWorkbookSelection = (rowIdx: number, colIdx: number, rowDelta: number) => {
    const nextCell = {
      rowIdx: Math.max(0, Math.min(rowIdx + rowDelta, grid.length - 1)),
      colIdx: Math.max(0, Math.min(colIdx, (grid[0]?.length ?? 1) - 1)),
    }
    setWorkbookSelection(nextCell)
    focusWorkbookCell(nextCell)
  }

  const handleCellKeyDown = (event: React.KeyboardEvent<HTMLInputElement>, rowIdx: number, colIdx: number) => {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      moveWorkbookSelection(rowIdx, colIdx, event.shiftKey ? -1 : 1)
      return
    }

    if (!(event.ctrlKey || event.metaKey)) return
    const key = event.key.toLowerCase()
    if (!['c', 'x', 'v'].includes(key)) return
    setWorkbookSelection({ rowIdx, colIdx }, isInSelectedRange(rowIdx, colIdx))
    if (key === 'c') {
      event.preventDefault()
      void copySelection()
      return
    }
    if (key === 'x') {
      event.preventDefault()
      void cutCell()
      return
    }
    ensureEditing()
  }

  return (
    <div className="workbook-shell" data-testid="entry-workbook">
      <div className="workbook-toolbar">
        <div className="muted tiny">
          {grid.length} rows <span aria-hidden="true">·</span> {grid[0]?.length ?? 0} columns
        </div>
      </div>
      <div className="workbook-formula-row">
        <span className="workbook-formula-cell">{selectedRangeLabel}</span>
        <span className="workbook-formula-prefix">fx</span>
        <input
          value={grid[selectedCell.rowIdx]?.[selectedCell.colIdx] ?? ''}
          onFocus={ensureEditing}
          onChange={(event) => updateCell(selectedCell.rowIdx, selectedCell.colIdx, event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.altKey) return
            event.preventDefault()
            moveWorkbookSelection(selectedCell.rowIdx, selectedCell.colIdx, event.shiftKey ? -1 : 1)
          }}
          placeholder="Enter value or formula"
          aria-label={`Formula bar for ${selectedRangeLabel}`}
        />
      </div>
      <div className="workbook-commandbar" aria-label="Workbook commands">
        <details className="workbook-action-menu">
          <summary>Insert <UiIcon name="chevronDown" /></summary>
          <div className="workbook-action-popover">
            <button type="button" onClick={() => insertRow(selectedCell.rowIdx)} disabled={grid.length >= WORKBOOK_MAX_ROWS}>Row above</button>
            <button type="button" onClick={() => insertRow(selectedCell.rowIdx + 1)} disabled={grid.length >= WORKBOOK_MAX_ROWS}>Row below</button>
            <button type="button" onClick={() => insertColumn(selectedCell.colIdx)} disabled={(grid[0]?.length ?? 0) >= WORKBOOK_MAX_COLS}>Column left</button>
            <button type="button" onClick={() => insertColumn(selectedCell.colIdx + 1)} disabled={(grid[0]?.length ?? 0) >= WORKBOOK_MAX_COLS}>Column right</button>
          </div>
        </details>
        <details className="workbook-action-menu">
          <summary>Delete <UiIcon name="chevronDown" /></summary>
          <div className="workbook-action-popover">
            <button type="button" onClick={deleteRow}>Selected row</button>
            <button type="button" onClick={deleteColumn}>Selected column</button>
          </div>
        </details>
        <span className="workbook-format-divider" />
        {renderFormatButton('B', Boolean(selectedStyle.bold), () => updateCellStyle({ bold: !selectedStyle.bold }), 'Bold selected cell', 'bold')}
        {renderFormatButton('I', Boolean(selectedStyle.italic), () => updateCellStyle({ italic: !selectedStyle.italic }), 'Italic selected cell', 'italic')}
        {renderFormatButton('U', Boolean(selectedStyle.underline), () => updateCellStyle({ underline: !selectedStyle.underline }), 'Underline selected cell', 'underline')}
        <span className="workbook-format-divider" />
        {renderFormatButton('Left', selectedStyle.align === 'left' || !selectedStyle.align, () => updateCellStyle({ align: 'left' }), 'Align selected cell left')}
        {renderFormatButton('Center', selectedStyle.align === 'center', () => updateCellStyle({ align: 'center' }), 'Align selected cell center')}
        {renderFormatButton('Right', selectedStyle.align === 'right', () => updateCellStyle({ align: 'right' }), 'Align selected cell right')}
        <details className="workbook-action-menu workbook-more-menu">
          <summary aria-label="More workbook actions"><UiIcon name="more" /> More</summary>
          <div className="workbook-action-popover align-right">
            <button type="button" onClick={() => void copySelection()}>Copy selection</button>
            <button type="button" onClick={() => void cutCell()}>Cut selection</button>
            <button type="button" onClick={() => void pasteFromClipboard()}>Paste</button>
            <button type="button" onClick={clearCellStyle}>Clear formatting</button>
            <span className="workbook-menu-divider" />
            {confirmClearWorkbook ? (
              <div className="workbook-clear-actions" role="group" aria-label="Confirm clearing all workbook cells">
                <span>Clear every cell?</span>
                <div>
                  <button type="button" onClick={() => setConfirmClearWorkbook(false)}>Cancel</button>
                  <button className="danger-text" type="button" onClick={clearWorkbook}>Clear all cells</button>
                </div>
              </div>
            ) : (
              <button className="danger-text" type="button" onClick={() => setConfirmClearWorkbook(true)} disabled={!workbookHasContent(grid)}>
                <UiIcon name="trash" /> Clear all cells…
              </button>
            )}
          </div>
        </details>
        {!isEditing && <span className="workbook-edit-hint">Click a cell to edit</span>}
      </div>
      <div className="workbook-grid-wrap">
        <table ref={gridRef} className="workbook-grid">
          <thead>
            <tr>
              <th className="workbook-corner" aria-label="Workbook row numbers" />
              {(grid[0] ?? []).map((_, colIdx) => (
                <th key={`col-${colIdx}`}>{WORKBOOK_COLUMN_LABELS[colIdx]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, rowIdx) => (
              <tr key={`row-${rowIdx}`}>
                <th>{rowIdx + 1}</th>
                {row.map((cell, colIdx) => {
                  const key = workbookCellKey(rowIdx, colIdx)
                  const cellStyle = styles[key] ?? {}
                  const cellCss: React.CSSProperties = {
                    fontWeight: cellStyle.bold ? 700 : undefined,
                    fontStyle: cellStyle.italic ? 'italic' : undefined,
                    textDecoration: cellStyle.underline ? 'underline' : undefined,
                    textAlign: cellStyle.align ?? 'left',
                  }
                  const isSelected = selectedCell.rowIdx === rowIdx && selectedCell.colIdx === colIdx
                  const isInRange = isInSelectedRange(rowIdx, colIdx)

                  return (
                    <td
                      key={`${rowIdx}-${colIdx}`}
                      className={[
                        isInRange ? 'is-range-selected' : '',
                        isSelected ? 'is-selected' : '',
                      ].filter(Boolean).join(' ') || undefined}
                      onMouseDown={(event) => {
                        setWorkbookSelection({ rowIdx, colIdx }, event.shiftKey)
                      }}
                      onMouseEnter={(event) => {
                        if (event.buttons === 1) setWorkbookSelection({ rowIdx, colIdx }, true)
                      }}
                    >
                      <input
                        value={cell}
                        style={cellCss}
                        aria-label={`Cell ${WORKBOOK_COLUMN_LABELS[colIdx]}${rowIdx + 1}`}
                        data-workbook-row={rowIdx}
                        data-workbook-col={colIdx}
                        onFocus={() => {
                          ensureEditing()
                          setWorkbookSelection({ rowIdx, colIdx })
                        }}
                        onClick={(event) => setWorkbookSelection({ rowIdx, colIdx }, event.shiftKey)}
                        onChange={(event) => updateCell(rowIdx, colIdx, event.target.value)}
                        onKeyDown={(event) => handleCellKeyDown(event, rowIdx, colIdx)}
                        onPaste={(event) => {
                          const text = event.clipboardData.getData('text/plain')
                          if (!text || (!text.includes('\t') && !text.includes('\n') && !text.includes(','))) return
                          event.preventDefault()
                          const bounds = rangeBounds()
                          pasteCells(bounds.top, bounds.left, text)
                        }}
                      />
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="workbook-sheet-strip">
        <button className="active" type="button">Data</button>
        <button type="button">Summary</button>
        <button type="button">qPCR</button>
        <button type="button">ELISA</button>
        <button type="button" aria-label="Add sheet">+</button>
        <span>Ready</span>
        <span>{grid.length} x {grid[0]?.length ?? 0}</span>
      </div>
    </div>
  )
}

function insertTableBlock(editor: ReactEditor, data: string[][]) {
  const entry = getActiveBlockEntry(editor)
  const insertAt = entry ? Path.next(entry[1]) : [editor.children.length]
  const blockId = newId('b-')
  const block: Block = { id: blockId, type: 'table', data, headerRow: true }
  const tableNode: Descendant = { type: 'table', blockId, meta: block, children: [{ text: '' }] }
  const paragraphNode: Descendant = { type: 'paragraph', blockId: newId('b-'), children: [{ text: '' }] }
  Transforms.insertNodes(editor, [tableNode, paragraphNode], { at: insertAt })
  const paragraphPath = Path.next(insertAt)
  Transforms.select(editor, Editor.start(editor, paragraphPath.concat(0)))
  ReactEditor.focus(editor)
}

function FileDestinationModal({
  onClose,
  onSubmit,
  syncRoot,
}: {
  onClose: () => void
  onSubmit: (val: { path: string; label?: string }) => void
  syncRoot?: string
}) {
  const [label, setLabel] = useState('')
  const [path, setPath] = useState('')
  const [error, setError] = useState<string | null>(null)
  const pathRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    window.setTimeout(() => pathRef.current?.focus(), 0)
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(640px, 100%)' }}>
        <div className="modal-head">
          <div>
            <div className="title-sm">Add file destination</div>
            <div className="muted tiny">Store a path to a data file or output folder.</div>
          </div>
          <button className="ghost" onClick={onClose} type="button">Close</button>
        </div>

        <div className="modal-grid">
          <label className="field">
            <span className="muted tiny">Label (optional)</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. qPCR export (CT)" />
          </label>

          <label className="field">
            <span className="muted tiny">Path</span>
            <input
              ref={pathRef}
              data-testid="file-destination-path"
              value={path}
              onChange={(e) => {
                setError(null)
                setPath(e.target.value)
              }}
              placeholder="e.g. \\\\labserver\\project\\2025-12-17\\run1.csv"
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                const cleaned = path.trim()
                if (!cleaned) {
                  setError('Path is required.')
                  return
                }
                onSubmit({ path: cleaned, label: label.trim() || undefined })
              }}
            />
            {error && <div className="field-error tiny">{error}</div>}
            {syncRoot && (
              <div className="muted tiny" style={{ marginTop: 6 }}>
                Relative paths save under: {syncRoot}
              </div>
            )}
          </label>
        </div>

        <div className="modal-actions">
          <button className="ghost" onClick={onClose} type="button">Cancel</button>
          <button
            className="accent"
            type="button"
            data-testid="file-destination-add"
            onClick={() => {
              const cleaned = path.trim()
              if (!cleaned) {
                setError('Path is required.')
                return
              }
              onSubmit({ path: cleaned, label: label.trim() || undefined })
            }}
          >
            Add
          </button>
        </div>
      </div>
    </div>
  )
}

function EditorInsertBar({
  editor,
  revision,
  entryId,
  onAddAttachments,
  onAddFileDestination,
  onShowTags,
  syncRoot,
}: {
  editor: HistoryReactEditor
  revision: number
  entryId: string
  onAddAttachments: (entryId: string, files: File[]) => Promise<Attachment[]>
  onAddFileDestination: (entryId: string, val: { path: string; label?: string }) => Attachment
  onShowTags?: () => void
  syncRoot: string
}) {
  const imgRef = useRef<HTMLInputElement | null>(null)
  const cameraRef = useRef<HTMLInputElement | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const mobileMoreButtonRef = useRef<HTMLButtonElement | null>(null)
  const mobileMoreMenuRef = useRef<HTMLDivElement | null>(null)
  const [destOpen, setDestOpen] = useState(false)
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false)
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(false)
  void revision
  const activeFont = getActiveFont(editor)
  const activeFontSize = getActiveFontSize(editor)
  const activeColor = getActiveColor(editor)
  const activeHighlight = getActiveHighlight(editor)
  const activeAlign = getActiveAlign(editor)
  const isSuperscript = isScriptActive(editor, 'superscript')
  const isSubscript = isScriptActive(editor, 'subscript')
  const canUndo = HistoryEditor.isHistoryEditor(editor) ? editor.history.undos.length > 0 : false
  const canRedo = HistoryEditor.isHistoryEditor(editor) ? editor.history.redos.length > 0 : false

  useEffect(() => {
    if (!mobileMoreOpen) return

    mobileMoreMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setMobileMoreOpen(false)
      mobileMoreButtonRef.current?.focus()
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof globalThis.Node)) return
      if (mobileMoreMenuRef.current?.contains(target) || mobileMoreButtonRef.current?.contains(target)) return
      setMobileMoreOpen(false)
    }

    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [mobileMoreOpen])

  const insertFromAttachments = useCallback(
    (attachments: Attachment[]) => {
      const blocks: Block[] = attachments.map((att) => {
        const blockId = newId('b-')
        if (att.type === 'image') {
          return { id: blockId, type: 'image', attachmentId: att.id, caption: att.filename }
        }
        return { id: blockId, type: 'file', attachmentId: att.id, label: att.filename }
      })
      insertAttachmentMetaBlocks(editor, blocks)
    },
    [editor]
  )

  const pickAndInsert = useCallback(
    async (files: FileList | null) => {
      if (!files?.length) return
      const saved = await onAddAttachments(entryId, Array.from(files))
      insertFromAttachments(saved)
    },
    [entryId, insertFromAttachments, onAddAttachments]
  )

  return (
    <>
      <div className="mobile-editor-toolbar" contentEditable={false} data-testid="mobile-editor-toolbar">
        <div className="toolbar-group">
          <button
            className="pill soft"
            type="button"
            disabled={!canUndo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => HistoryEditor.undo(editor)}
            aria-label="Undo"
          >
            <UiIcon name="undo" />
          </button>
          <button
            className="pill soft"
            type="button"
            disabled={!canRedo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => HistoryEditor.redo(editor)}
            aria-label="Redo"
          >
            <UiIcon name="redo" />
          </button>
        </div>
        <div className="toolbar-group">
          <button
            className={`pill soft ${isMarkActive(editor, 'bold') ? 'active-pill' : ''}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleMark(editor, 'bold')}
            aria-label="Bold"
          >
            B
          </button>
          <button
            className={`pill soft ${isMarkActive(editor, 'italic') ? 'active-pill' : ''}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleMark(editor, 'italic')}
            aria-label="Italic"
          >
            I
          </button>
        </div>
        <div className="toolbar-group">
          <button className="pill soft" type="button" aria-label="Checklist" title="Checklist" onMouseDown={(e) => e.preventDefault()} onClick={() => insertChecklistBlock(editor)}>
            <UiIcon name="check" />
          </button>
        </div>
        <div className="toolbar-overflow mobile-toolbar-overflow">
          <button
            ref={mobileMoreButtonRef}
            className="pill soft toolbar-more-button"
            type="button"
            aria-label="More formatting options"
            aria-expanded={mobileMoreOpen}
            aria-controls="mobile-formatting-menu"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setMobileMoreOpen((open) => !open)}
          >
            <UiIcon name="more" />
          </button>
          {mobileMoreOpen && typeof document !== 'undefined' && createPortal(
            <div ref={mobileMoreMenuRef} className="toolbar-popover mobile-toolbar-popover" id="mobile-formatting-menu" role="menu">
              <button className={`pill soft ${isMarkActive(editor, 'underline') ? 'active-pill' : ''}`} type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { toggleMark(editor, 'underline'); setMobileMoreOpen(false); mobileMoreButtonRef.current?.focus() }}>
                <strong>U</strong><span>Underline</span>
              </button>
              <button className="pill soft" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { insertHeadingBlock(editor, 2); setMobileMoreOpen(false); mobileMoreButtonRef.current?.focus() }}>
                <UiIcon name="note" /><span>Heading</span>
              </button>
              <button className="pill soft" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { insertTableBlock(editor, [['Sample', 'Value']]); setMobileMoreOpen(false); mobileMoreButtonRef.current?.focus() }}>
                <UiIcon name="table" /><span>Table</span>
              </button>
              <button className="pill soft" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { cameraRef.current?.click(); setMobileMoreOpen(false); mobileMoreButtonRef.current?.focus() }}>
                <UiIcon name="camera" /><span>Take photo</span>
              </button>
              {onShowTags && (
                <button className="pill soft" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { onShowTags(); setMobileMoreOpen(false); mobileMoreButtonRef.current?.focus() }}>
                  <UiIcon name="tag" /><span>Tags</span>
                </button>
              )}
            </div>,
            document.body
          )}
        </div>
      </div>
      <div className="editor-toolbar" contentEditable={false} data-testid="editor-toolbar">
        <div className="toolbar-group toolbar-history">
          <button
            className="pill soft"
            type="button"
            disabled={!canUndo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => HistoryEditor.undo(editor)}
            aria-label="Undo"
            data-testid="editor-undo"
          >
            <UiIcon name="undo" />
          </button>
          <button
            className="pill soft"
            type="button"
            disabled={!canRedo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => HistoryEditor.redo(editor)}
            aria-label="Redo"
            data-testid="editor-redo"
          >
            <UiIcon name="redo" />
          </button>
        </div>

        <div className="toolbar-sep" />

        <div className="toolbar-group toolbar-type">
          <label className="toolbar-label">
            <span className="toolbar-label-text">Font</span>
            <select
              value={activeFont}
              onChange={(event) => setFontMark(editor, event.target.value as FontStyle)}
              data-testid="editor-font-select"
            >
              <option value="body">Body</option>
              <option value="display">Display</option>
              <option value="mono">Mono</option>
            </select>
          </label>
          <label className="toolbar-label">
            <span className="toolbar-label-text">Size</span>
            <select
              value={activeFontSize}
              onChange={(event) => setFontSizeMark(editor, Number(event.target.value) as FontSize)}
              data-testid="editor-font-size"
            >
              {FONT_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>
                  {size}px
                </option>
              ))}
            </select>
          </label>
          <button
            className={`pill soft ${isMarkActive(editor, 'bold') ? 'active-pill' : ''}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleMark(editor, 'bold')}
            aria-label="Bold"
            data-testid="editor-bold"
          >
            B
          </button>
          <button
            className={`pill soft ${isMarkActive(editor, 'italic') ? 'active-pill' : ''}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleMark(editor, 'italic')}
            aria-label="Italic"
            data-testid="editor-italic"
          >
            I
          </button>
          <button
            className={`pill soft ${isMarkActive(editor, 'underline') ? 'active-pill' : ''}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleMark(editor, 'underline')}
            aria-label="Underline"
            data-testid="editor-underline"
          >
            U
          </button>
        </div>

        <div className="toolbar-sep" />

        <div className="toolbar-group toolbar-alignment">
          <button
            className={`pill soft align-pill ${activeAlign === 'left' ? 'active-pill' : ''}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAlign(editor, 'left')}
            aria-label="Align left"
            data-testid="editor-align-left"
          >
            <AlignIcon align="left" />
          </button>
          <button
            className={`pill soft align-pill ${activeAlign === 'center' ? 'active-pill' : ''}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAlign(editor, 'center')}
            aria-label="Align center"
            data-testid="editor-align-center"
          >
            <AlignIcon align="center" />
          </button>
          <button
            className={`pill soft align-pill ${activeAlign === 'right' ? 'active-pill' : ''}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAlign(editor, 'right')}
            aria-label="Align right"
            data-testid="editor-align-right"
          >
            <AlignIcon align="right" />
          </button>
          <button
            className={`pill soft align-pill ${activeAlign === 'justify' ? 'active-pill' : ''}`}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAlign(editor, 'justify')}
            aria-label="Justify"
            data-testid="editor-align-justify"
          >
            <AlignIcon align="justify" />
          </button>
        </div>

        <div className="toolbar-sep" />

        <div className="toolbar-group toolbar-structure">
          <button className="pill soft" type="button" aria-label="Checklist" title="Insert checklist" onMouseDown={(e) => e.preventDefault()} onClick={() => insertChecklistBlock(editor)}>
            <UiIcon name="check" />
            Checklist
          </button>
          <button className="pill soft" type="button" aria-label="Table" title="Insert table" onMouseDown={(e) => e.preventDefault()} onClick={() => insertTableBlock(editor, [['Sample', 'Value']])}>
            <UiIcon name="table" />
            Table
          </button>
          <button className="pill soft" type="button" aria-label="Image" title="Insert image" onMouseDown={(e) => e.preventDefault()} onClick={() => imgRef.current?.click()}>
            <UiIcon name="image" />
            Image
          </button>
          <button className="pill soft" type="button" aria-label="Drawing" title="Insert drawing area" onMouseDown={(e) => e.preventDefault()} onClick={() => insertAttachmentMetaBlocks(editor, [{ id: newId('b-'), type: 'drawing', strokes: [], height: 300 }])}>
            <UiIcon name="edit" />
            Draw
          </button>
          <button
            className="pill soft"
            type="button"
            aria-label="Bulleted list"
            title="Insert bulleted list"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insertListBlock(editor, 'dot')}
            data-testid="editor-list-dot"
          >
            <UiIcon name="list" />
            <span>List</span>
          </button>
          <button className="pill soft" type="button" aria-label="File" title="Attach file" onMouseDown={(e) => e.preventDefault()} onClick={() => fileRef.current?.click()}>
            <UiIcon name="file" />
            File
          </button>
        </div>
        <div className="toolbar-overflow desktop-toolbar-overflow">
          <button
            className="pill soft toolbar-more-button"
            type="button"
            aria-label="More editor options"
            aria-expanded={desktopMoreOpen}
            aria-controls="desktop-editor-more-menu"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setDesktopMoreOpen((open) => !open)}
          >
            <UiIcon name="more" />
            <span>More</span>
          </button>
          {desktopMoreOpen && (
            <div className="toolbar-popover desktop-toolbar-popover" id="desktop-editor-more-menu" role="menu">
              <button className="pill soft tablet-more-only" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { setAlign(editor, 'left'); setDesktopMoreOpen(false) }}>
                <AlignIcon align="left" /><span>Align left</span>
              </button>
              <button className="pill soft tablet-more-only" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { setAlign(editor, 'center'); setDesktopMoreOpen(false) }}>
                <AlignIcon align="center" /><span>Align center</span>
              </button>
              <button className="pill soft tablet-more-only" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { setAlign(editor, 'right'); setDesktopMoreOpen(false) }}>
                <AlignIcon align="right" /><span>Align right</span>
              </button>
              <button className="pill soft tablet-more-only" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { setAlign(editor, 'justify'); setDesktopMoreOpen(false) }}>
                <AlignIcon align="justify" /><span>Justify</span>
              </button>
              <button className="pill soft tablet-more-only" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { insertChecklistBlock(editor); setDesktopMoreOpen(false) }}>
                <UiIcon name="check" /><span>Checklist</span>
              </button>
              <button className="pill soft tablet-more-only" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { insertTableBlock(editor, [['Sample', 'Value']]); setDesktopMoreOpen(false) }}>
                <UiIcon name="table" /><span>Table</span>
              </button>
              <button className="pill soft tablet-more-only" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { insertListBlock(editor, 'dot'); setDesktopMoreOpen(false) }}>
                <UiIcon name="list" /><span>Bulleted list</span>
              </button>
              <button className="pill soft tablet-more-only" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { fileRef.current?.click(); setDesktopMoreOpen(false) }}>
                <UiIcon name="file" /><span>Attach file</span>
              </button>
              <button className="pill soft" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { insertHeadingBlock(editor, 2); setDesktopMoreOpen(false) }}>
                <UiIcon name="note" /><span>Heading</span>
              </button>
              <label className="toolbar-popover-field">
                <span>Text color</span>
                <input type="color" value={activeColor} onChange={(event) => setColorMark(editor, event.target.value)} data-testid="editor-font-color" />
              </label>
              <label className="toolbar-popover-field">
                <span>Highlight</span>
                <input type="color" value={activeHighlight} onChange={(event) => setHighlightMark(editor, event.target.value)} data-testid="editor-highlight-color" />
              </label>
              <button className={`pill soft ${isSuperscript ? 'active-pill' : ''}`} type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => toggleScript(editor, 'superscript')} data-testid="editor-superscript">
                <span>Superscript</span>
              </button>
              <button className={`pill soft ${isSubscript ? 'active-pill' : ''}`} type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => toggleScript(editor, 'subscript')} data-testid="editor-subscript">
                <span>Subscript</span>
              </button>
              <button className="pill soft" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { setDestOpen(true); setDesktopMoreOpen(false) }} data-testid="file-destination-button">
                <UiIcon name="folder" /><span>Link file path</span>
              </button>
              {onShowTags && (
                <button className="pill soft" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { onShowTags(); setDesktopMoreOpen(false) }}>
                  <UiIcon name="tag" /><span>Manage tags</span>
                </button>
              )}
              <button className="pill soft" type="button" role="menuitem" onMouseDown={(event) => event.preventDefault()} onClick={() => { clearColorMark(editor); clearHighlightMark(editor); setDesktopMoreOpen(false) }}>
                <span>Clear colors</span>
              </button>
            </div>
          )}
        </div>
        </div>

      <input
        ref={imgRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          void pickAndInsert(e.target.files)
          e.currentTarget.value = ''
        }}
      />
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        data-testid="camera-input"
        style={{ display: 'none' }}
        onChange={(e) => {
          void pickAndInsert(e.target.files)
          e.currentTarget.value = ''
        }}
      />
      <input
        ref={fileRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          void pickAndInsert(e.target.files)
          e.currentTarget.value = ''
        }}
      />

      {destOpen && (
        <FileDestinationModal
          onClose={() => setDestOpen(false)}
          onSubmit={(val) => {
            const attachment = onAddFileDestination(entryId, val)
            const blockId = newId('b-')
            const block: Block = { id: blockId, type: 'file', attachmentId: attachment.id, label: val.label ?? attachment.filename }
            insertAttachmentMetaBlocks(editor, [block])
            setDestOpen(false)
          }}
          syncRoot={syncRoot}
        />
      )}
    </>
  )
}

function ProtocolInsertBar({ editor, revision }: { editor: HistoryReactEditor; revision: number }) {
  void revision
  const activeFont = getActiveFont(editor)
  const activeFontSize = getActiveFontSize(editor)
  const activeColor = getActiveColor(editor)
  const activeHighlight = getActiveHighlight(editor)
  const activeAlign = getActiveAlign(editor)
  const isSuperscript = isScriptActive(editor, 'superscript')
  const isSubscript = isScriptActive(editor, 'subscript')
  const canUndo = HistoryEditor.isHistoryEditor(editor) ? editor.history.undos.length > 0 : false
  const canRedo = HistoryEditor.isHistoryEditor(editor) ? editor.history.redos.length > 0 : false

  return (
    <div className="editor-toolbar" contentEditable={false} data-testid="protocol-toolbar">
      <div className="toolbar-group">
        <button
          className="pill soft"
          type="button"
          disabled={!canUndo}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => HistoryEditor.undo(editor)}
          aria-label="Undo"
          data-testid="protocol-undo"
        >
          <UiIcon name="undo" />
        </button>
        <button
          className="pill soft"
          type="button"
          disabled={!canRedo}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => HistoryEditor.redo(editor)}
          aria-label="Redo"
          data-testid="protocol-redo"
        >
          <UiIcon name="redo" />
        </button>
      </div>

      <div className="toolbar-sep" />

      <div className="toolbar-group">
        <label className="toolbar-label">
          <span className="toolbar-label-text">Font</span>
          <select
            value={activeFont}
            onChange={(event) => setFontMark(editor, event.target.value as FontStyle)}
            data-testid="protocol-font-select"
          >
            <option value="body">Body</option>
            <option value="display">Display</option>
            <option value="mono">Mono</option>
          </select>
        </label>
        <label className="toolbar-label">
          <span className="toolbar-label-text">Size</span>
          <select
            value={activeFontSize}
            onChange={(event) => setFontSizeMark(editor, Number(event.target.value) as FontSize)}
            data-testid="protocol-font-size"
          >
            {FONT_SIZE_OPTIONS.map((size) => (
              <option key={size} value={size}>
                {size}px
              </option>
            ))}
          </select>
        </label>
        <label className="toolbar-label">
          <span className="toolbar-label-text">Color</span>
          <input
            type="color"
            value={activeColor}
            onChange={(event) => setColorMark(editor, event.target.value)}
            data-testid="protocol-font-color"
          />
        </label>
        <button
          className="pill soft"
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => clearColorMark(editor)}
          data-testid="protocol-color-clear"
        >
          Clear
        </button>
        <div className="color-swatches">
          {FONT_COLOR_SWATCHES.map((swatch) => (
            <button
              key={swatch}
              type="button"
              className="color-swatch"
              style={{ backgroundColor: swatch }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setColorMark(editor, swatch)}
              aria-label={`Set color ${swatch}`}
            />
          ))}
        </div>
        <label className="toolbar-label">
          <span className="toolbar-label-text">Highlight</span>
          <input
            type="color"
            value={activeHighlight}
            onChange={(event) => setHighlightMark(editor, event.target.value)}
            data-testid="protocol-highlight-color"
          />
        </label>
        <button
          className="pill soft"
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => clearHighlightMark(editor)}
          data-testid="protocol-highlight-clear"
        >
          Clear HL
        </button>
        <div className="color-swatches">
          {HIGHLIGHT_SWATCHES.map((swatch, idx) => (
            <button
              key={swatch}
              type="button"
              className="color-swatch"
              style={{ backgroundColor: swatch }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleHighlight(editor, swatch)}
              aria-label={`Set highlight ${swatch}`}
              data-testid={`protocol-highlight-swatch-${idx}`}
            />
          ))}
        </div>
        <button
          className={`pill soft ${isMarkActive(editor, 'bold') ? 'active-pill' : ''}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => toggleMark(editor, 'bold')}
          aria-label="Bold"
          data-testid="protocol-bold"
        >
          B
        </button>
        <button
          className={`pill soft ${isMarkActive(editor, 'italic') ? 'active-pill' : ''}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => toggleMark(editor, 'italic')}
          aria-label="Italic"
          data-testid="protocol-italic"
        >
          I
        </button>
        <button
          className={`pill soft ${isMarkActive(editor, 'underline') ? 'active-pill' : ''}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => toggleMark(editor, 'underline')}
          aria-label="Underline"
          data-testid="protocol-underline"
        >
          U
        </button>
        <button
          className={`pill soft ${isSuperscript ? 'active-pill' : ''}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => toggleScript(editor, 'superscript')}
          aria-label="Superscript"
          data-testid="protocol-superscript"
        >
          Sup
        </button>
        <button
          className={`pill soft ${isSubscript ? 'active-pill' : ''}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => toggleScript(editor, 'subscript')}
          aria-label="Subscript"
          data-testid="protocol-subscript"
        >
          Sub
        </button>
      </div>

      <div className="toolbar-sep" />

      <div className="toolbar-group">
        <button
          className={`pill soft align-pill ${activeAlign === 'left' ? 'active-pill' : ''}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setAlign(editor, 'left')}
          aria-label="Align left"
          data-testid="protocol-align-left"
        >
          <AlignIcon align="left" />
        </button>
        <button
          className={`pill soft align-pill ${activeAlign === 'center' ? 'active-pill' : ''}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setAlign(editor, 'center')}
          aria-label="Align center"
          data-testid="protocol-align-center"
        >
          <AlignIcon align="center" />
        </button>
        <button
          className={`pill soft align-pill ${activeAlign === 'right' ? 'active-pill' : ''}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setAlign(editor, 'right')}
          aria-label="Align right"
          data-testid="protocol-align-right"
        >
          <AlignIcon align="right" />
        </button>
        <button
          className={`pill soft align-pill ${activeAlign === 'justify' ? 'active-pill' : ''}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setAlign(editor, 'justify')}
          aria-label="Justify"
          data-testid="protocol-align-justify"
        >
          <AlignIcon align="justify" />
        </button>
      </div>

      <div className="toolbar-sep" />

      <div className="toolbar-group">
        <button className="pill soft" type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertHeadingBlock(editor, 2)}>
          <UiIcon name="note" />
          Header
        </button>
        <button className="pill soft" type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertChecklistBlock(editor)}>
          <UiIcon name="check" />
          Checks
        </button>
        {LIST_STYLE_OPTIONS.map((option) => (
          <button
            key={option.id}
            className="pill soft"
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insertListBlock(editor, option.id)}
            aria-label={option.label}
            data-testid={`protocol-list-${option.id}`}
          >
            {option.symbol}
          </button>
        ))}
      </div>

      <div className="toolbar-sep" />

      <div className="toolbar-group">
        <button className="pill soft" type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertSection(editor, 'Aim')}>
          + Aim
        </button>
        <button className="pill soft" type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertSectionWithChecklist(editor, 'Materials')}>
          + Materials
        </button>
        <button className="pill soft" type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertSection(editor, 'Procedure')}>
          + Procedure
        </button>
      </div>

      <div className="toolbar-sep" />

      <div className="toolbar-group">
        <button className="pill soft" type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertTableBlock(editor, [['Step', 'Notes']])}>
          <UiIcon name="table" />
          Table
        </button>
        <button className="pill soft" type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertDividerBlock(editor)}>
          <UiIcon name="minus" />
          Divider
          </button>
        </div>
      </div>
  )
}

function ChecklistElement({ element, attributes, children }: RenderElementProps) {
  const editor = useSlateStatic()
  const canAdd = element.locked !== true
  const style = getBlockStyle((element as { align?: unknown }).align)

  return (
    <div className="checklist" {...attributes} style={style}>
      {children}
      <div className="checklist-actions" contentEditable={false}>
        <button
          type="button"
          className="pill soft"
          disabled={!canAdd}
          title={canAdd ? 'Add a new checklist item' : 'This checklist is locked'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (!canAdd) return
            const checklistPath = ReactEditor.findPath(editor, element)
            const nextIndex = Array.isArray(element.children) ? element.children.length : 0
            const itemPath = checklistPath.concat(nextIndex)
            Transforms.insertNodes(
              editor,
              { type: 'check-item', itemId: newId('ci-'), done: false, children: [{ text: '' }] },
              { at: itemPath }
            )
            Transforms.select(editor, Editor.start(editor, itemPath.concat(0)))
            ReactEditor.focus(editor)
          }}
        >
          + Step
        </button>
        <span className="muted tiny">Tip: press Enter to add a step</span>
      </div>
    </div>
  )
}

function CheckItemElement({ element, attributes, children }: RenderElementProps) {
  const editor = useSlateStatic()
  const checked = element.done === true
  const guideText = typeof element.guide === 'string' ? element.guide : ''
  const showGuide = guideText && Node.string(element) === ''

  return (
    <div className="check-item" data-done={checked ? 'true' : 'false'} {...attributes}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => {
          const path = ReactEditor.findPath(editor, element)
          Transforms.setNodes(editor, { done: e.target.checked }, { at: path })
          ReactEditor.focus(editor)
        }}
        onMouseDown={(e) => e.preventDefault()}
        contentEditable={false}
      />
      <span className="check-item-text" data-testid="check-item-text">
        {showGuide && (
          <span className="slate-placeholder" contentEditable={false}>
            {guideText}
          </span>
        )}
        {children}
      </span>
    </div>
  )
}

function ListElement({ element, attributes, children }: RenderElementProps) {
  const editor = useSlateStatic()
  const canAdd = element.locked !== true
  const style = getBlockStyle((element as { align?: unknown }).align)
  const listStyle = normalizeListStyle((element as { listStyle?: unknown }).listStyle) ?? 'dot'
  const symbol = getListSymbol(listStyle)

  return (
    <ListSymbolContext.Provider value={symbol}>
      <div className="symbol-list" {...attributes} style={style}>
        {children}
        <div className="checklist-actions" contentEditable={false}>
          <button
            type="button"
            className="pill soft"
            disabled={!canAdd}
            title={canAdd ? 'Add a new list item' : 'This list is locked'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!canAdd) return
              const listPath = ReactEditor.findPath(editor, element)
              const nextIndex = Array.isArray(element.children) ? element.children.length : 0
              const itemPath = listPath.concat(nextIndex)
              Transforms.insertNodes(
                editor,
                { type: 'list-item', itemId: newId('li-'), children: [{ text: '' }] },
                { at: itemPath }
              )
              Transforms.select(editor, Editor.start(editor, itemPath.concat(0)))
              ReactEditor.focus(editor)
            }}
          >
            + Item
          </button>
          <span className="muted tiny">Tip: press Enter to add a line</span>
        </div>
      </div>
    </ListSymbolContext.Provider>
  )
}

function ListItemElement({ element, attributes, children }: RenderElementProps) {
  const symbol = useContext(ListSymbolContext)
  const guideText = typeof element.guide === 'string' ? element.guide : ''
  const showGuide = guideText && Node.string(element) === ''

  return (
    <div className="symbol-row" {...attributes}>
      <span className="symbol-bullet" contentEditable={false} data-testid="list-symbol">
        {symbol}
      </span>
      <span className="symbol-item-text" data-testid="list-item-text">
        {showGuide && (
          <span className="slate-placeholder" contentEditable={false}>
            {guideText}
          </span>
        )}
        {children}
      </span>
    </div>
  )
}

function DrawingSurface({
  strokes,
  onChange,
  height = 300,
}: {
  strokes: DrawingStroke[]
  onChange?: (strokes: DrawingStroke[]) => void
  height?: number
}) {
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen')
  const [draft, setDraft] = useState<DrawingStroke | null>(null)
  const pointsFor = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: ((event.clientX - rect.left) / rect.width) * 720, y: ((event.clientY - rect.top) / rect.height) * height }
  }
  const eraseAt = (point: { x: number; y: number }) => {
    onChange?.(strokes.filter((stroke) => !stroke.points.some((p) => Math.hypot(p.x - point.x, p.y - point.y) < 14)))
  }
  return (
    <div className="notebook-drawing" data-testid="drawing-surface">
      {onChange && <div className="drawing-toolbar">
        <button type="button" className={`pill soft ${tool === 'pen' ? 'active-pill' : ''}`} onClick={() => setTool('pen')}>Pen</button>
        <button type="button" className={`pill soft ${tool === 'eraser' ? 'active-pill' : ''}`} onClick={() => setTool('eraser')}>Eraser</button>
        <button type="button" className="pill soft" onClick={() => onChange([])} disabled={!strokes.length}>Clear</button>
      </div>}
      <svg
        viewBox={`0 0 720 ${height}`}
        role="img"
        aria-label="Freehand notebook drawing"
        onPointerDown={(event) => {
          if (!onChange) return
          event.currentTarget.setPointerCapture(event.pointerId)
          const point = pointsFor(event)
          if (tool === 'eraser') return eraseAt(point)
          setDraft({ id: newId('stroke-'), points: [point], color: '#155e54', width: 3 })
        }}
        onPointerMove={(event) => {
          if (!onChange || !(event.buttons & 1)) return
          const point = pointsFor(event)
          if (tool === 'eraser') return eraseAt(point)
          setDraft((current) => current ? { ...current, points: [...current.points, point] } : current)
        }}
        onPointerUp={() => {
          if (draft && draft.points.length) onChange?.([...strokes, draft])
          setDraft(null)
        }}
      >
        {[...strokes, ...(draft ? [draft] : [])].map((stroke) => (
          <polyline key={stroke.id} points={stroke.points.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={stroke.color} strokeWidth={stroke.width} strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </svg>
    </div>
  )
}

function AttachmentElement({ element, attributes, children }: RenderElementProps) {
  const editor = useSlateStatic()
  const ctx = useContext(EditorAttachmentContext)
  const meta = isBlock(element.meta) ? element.meta : undefined
  const attachmentId = meta && (meta.type === 'image' || meta.type === 'file') ? meta.attachmentId : undefined
  const attachment = attachmentId ? ctx?.attachmentsById[attachmentId] : undefined
  const url = attachmentId ? (ctx?.attachmentUrls[attachmentId] ?? attachment?.thumbnail) : undefined
  const isImageAttachment = meta?.type === 'image'
  const isDrawing = meta?.type === 'drawing'
  const path = ReactEditor.findPath(editor, element)
  const updateMeta = (next: Block) => Transforms.setNodes(editor, { meta: next }, { at: path })

  const iconName: UiIconName = attachment?.type === 'image' ? 'image' : attachment?.type === 'raw' ? 'spark' : 'file'

  const elementLabel = typeof element.label === 'string' ? element.label : 'Attachment'
  const title =
    meta?.type === 'image'
      ? meta.caption ?? attachment?.filename ?? 'Image'
      : meta?.type === 'file'
        ? meta.label ?? attachment?.filename ?? 'File'
        : elementLabel

  const href =
    url ??
    (typeof attachment?.storagePath === 'string' && attachment.storagePath.startsWith('http')
      ? attachment.storagePath
      : undefined)

  if (isDrawing) {
    return <div {...attributes} contentEditable={false} className="readonly-block drawing-block">
      <DrawingSurface strokes={meta.strokes ?? []} height={meta.height ?? 300} onChange={(strokes) => updateMeta({ ...meta, strokes })} />
      {children}
    </div>
  }

  if (isImageAttachment && meta) {
    const width = meta.width ?? 720
    const opacity = meta.opacity ?? 1
    return <div {...attributes} contentEditable={false} className="readonly-block notebook-image-editor" style={{ maxWidth: width, marginInline: meta.align === 'right' ? 'auto 0' : meta.align === 'center' ? 'auto' : '0 auto' }}>
      <div className="image-adjust-toolbar">
        <label>Size <input aria-label="Image width" type="range" min="240" max="960" value={width} onChange={(event) => updateMeta({ ...meta, width: Number(event.target.value) })} /></label>
        <label>Opacity <input aria-label="Image opacity" type="range" min="20" max="100" value={Math.round(opacity * 100)} onChange={(event) => updateMeta({ ...meta, opacity: Number(event.target.value) / 100 })} /></label>
        {(['left', 'center', 'right'] as const).map((align) => <button key={align} type="button" className={`pill soft ${meta.align === align ? 'active-pill' : ''}`} onClick={() => updateMeta({ ...meta, align })}>{align}</button>)}
      </div>
      <div className="annotated-image-stage">
        {url ? <img src={url} alt={title} style={{ opacity }} /> : <div className="media-placeholder">Image preview unavailable</div>}
        <DrawingSurface strokes={meta.strokes ?? []} onChange={(strokes) => updateMeta({ ...meta, strokes })} />
      </div>
      <div className="title-sm">{title}</div>
      {children}
    </div>
  }

  return (
    <div
      {...attributes}
      contentEditable={false}
      className={`readonly-block attachment-block ${isImageAttachment ? 'attachment-block-image' : ''}`}
    >
      <div className="att-left">
        <div className="att-thumb">
          {isImageAttachment && url ? (
            <>
              <img className="att-thumb-preview" src={url} alt={attachment?.filename ?? 'Image'} />
              <span className="att-thumb-icon muted tiny" aria-hidden="true"><UiIcon name="image" /></span>
            </>
          ) : (
            <span className="muted tiny"><UiIcon name={iconName} /></span>
          )}
        </div>
        <div className="att-meta">
          <div className="title-sm">{title}</div>
          {attachment?.filename && meta?.type !== 'file' && <div className="muted tiny">{attachment.filename}</div>}
        </div>
      </div>
      <div className="att-actions">
        {href ? (
          <a className="pill soft pill-link" href={href} target="_blank" rel="noopener noreferrer">
            Open
          </a>
        ) : (
          <span className="pill soft disabled">No preview</span>
        )}
        {attachment?.filesize && <span className="pill soft">{attachment.filesize}</span>}
      </div>
      {children}
    </div>
  )
}

function TableElement({ element, attributes, children }: RenderElementProps) {
  const editor = useSlateStatic()
  const tableCtx = useContext(TableEditContext)
  const isEditing = tableCtx?.isEditing ?? false
  const meta = isBlock(element.meta) && element.meta.type === 'table' ? element.meta : undefined
  const data = Array.isArray(meta?.data) && meta.data.length > 0 ? meta.data : [['']]
  const headerRow = meta?.headerRow !== false
  const path = ReactEditor.findPath(editor, element)

  const updateTable = (nextData: string[][], nextHeader = headerRow) => {
    const blockId =
      typeof element.blockId === 'string'
        ? element.blockId
        : typeof meta?.id === 'string'
          ? meta.id
          : newId('b-')
    const nextMeta: Block = { id: blockId, type: 'table', data: nextData, headerRow: nextHeader }
    Transforms.setNodes(editor, { meta: nextMeta }, { at: path })
  }

  const addRow = () => {
    const columns = Math.max(1, ...data.map((row) => row.length))
    updateTable([...data, Array.from({ length: columns }, () => '')])
  }

  const addColumn = () => {
    updateTable(data.map((row) => [...row, '']))
  }

  const toggleHeader = () => {
    updateTable(data, !headerRow)
  }

  return (
    <div {...attributes} contentEditable={false} className="readonly-block table-block">
      {isEditing && (
        <div className="table-toolbar">
          <button className="pill soft" type="button" onClick={addRow}>
            + Row
          </button>
          <button className="pill soft" type="button" onClick={addColumn}>
            + Column
          </button>
          <button className="pill soft" type="button" onClick={toggleHeader}>
            {headerRow ? 'Header on' : 'Header off'}
          </button>
        </div>
      )}
      <div className="table-editor">
        <table>
          <tbody>
            {data.map((row, rIdx) => (
              <tr key={`${meta?.id ?? 'row'}-${rIdx}`} className={headerRow && rIdx === 0 ? 'header-row' : ''}>
                {row.map((cell, cIdx) => (
                  <td key={`${meta?.id ?? 'cell'}-${rIdx}-${cIdx}`} className={headerRow && rIdx === 0 ? 'th' : ''}>
                    <input
                      value={cell}
                      disabled={!isEditing}
                      onChange={(e) => {
                        const next = data.map((rowData, rowIndex) =>
                          rowIndex === rIdx
                            ? rowData.map((val, colIndex) => (colIndex === cIdx ? e.target.value : val))
                            : rowData
                        )
                        updateTable(next)
                      }}
                      placeholder={headerRow && rIdx === 0 ? 'Header' : 'Value'}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {children}
    </div>
  )
}

function mergeRuns(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = []
  for (const run of runs) {
    const prev = out[out.length - 1]
    const sameMarks =
      prev &&
      (prev.bold ?? false) === (run.bold ?? false) &&
      (prev.italic ?? false) === (run.italic ?? false) &&
      (prev.underline ?? false) === (run.underline ?? false) &&
      (prev.superscript ?? false) === (run.superscript ?? false) &&
      (prev.subscript ?? false) === (run.subscript ?? false) &&
      (prev.font ?? 'body') === (run.font ?? 'body') &&
      (prev.fontSize ?? DEFAULT_FONT_SIZE) === (run.fontSize ?? DEFAULT_FONT_SIZE) &&
      (prev.color ?? '') === (run.color ?? '') &&
      (prev.highlight ?? '') === (run.highlight ?? '')

    if (prev && sameMarks) {
      prev.text += run.text
    } else {
      out.push({ ...run })
    }
  }
  return out
}

function runsFromSlateChildren(children: Descendant[]): TextRun[] | undefined {
  const raw: TextRun[] = []
  for (const child of children) {
    if (Text.isText(child)) {
      raw.push({
        text: child.text,
        bold: (child as unknown as { bold?: boolean }).bold === true ? true : undefined,
        italic: (child as unknown as { italic?: boolean }).italic === true ? true : undefined,
        underline: (child as unknown as { underline?: boolean }).underline === true ? true : undefined,
        superscript: (child as unknown as { superscript?: boolean }).superscript === true ? true : undefined,
        subscript: (child as unknown as { subscript?: boolean }).subscript === true ? true : undefined,
        font: isFontStyle((child as unknown as { font?: unknown }).font)
          ? ((child as unknown as { font?: FontStyle }).font as FontStyle)
          : undefined,
        fontSize: isFontSize((child as unknown as { fontSize?: unknown }).fontSize)
          ? ((child as unknown as { fontSize?: FontSize }).fontSize as FontSize)
          : undefined,
        color: normalizeColor((child as unknown as { color?: unknown }).color),
        highlight: normalizeColor((child as unknown as { highlight?: unknown }).highlight),
      })
      continue
    }

    raw.push({ text: Node.string(child) })
  }

  const merged = mergeRuns(raw)
  const hasFormatting =
    merged.some((r) =>
      r.bold ||
      r.italic ||
      r.underline ||
      r.superscript ||
      r.subscript ||
      r.font ||
      r.fontSize ||
      r.color ||
      r.highlight
    ) || merged.length > 1
  return hasFormatting ? merged : undefined
}

function slateTextChildrenFromRuns(runs: TextRun[] | undefined, fallbackText: string): Descendant[] {
  if (runs && runs.length) {
    return runs.map((r) => ({
      text: r.text,
      bold: r.bold === true ? true : undefined,
      italic: r.italic === true ? true : undefined,
      underline: r.underline === true ? true : undefined,
      superscript: r.superscript === true ? true : undefined,
      subscript: r.subscript === true ? true : undefined,
      font: r.font,
      fontSize: r.fontSize,
      color: r.color,
      highlight: r.highlight,
    }))
  }
  return [{ text: fallbackText }]
}

function renderTextRuns(runs: TextRun[] | undefined, fallbackText: string) {
  if (!runs || runs.length === 0) return fallbackText
  return runs.map((run, idx) => {
    let node: React.ReactNode = run.text
    if (run.underline) node = <u>{node}</u>
    if (run.italic) node = <em>{node}</em>
    if (run.bold) node = <strong>{node}</strong>
    if (run.superscript) {
      node = <sup>{node}</sup>
    } else if (run.subscript) {
      node = <sub>{node}</sub>
    }
    const style: React.CSSProperties = {}
    if (run.font) style.fontFamily = FONT_STYLE_MAP[run.font]
    if (run.fontSize) style.fontSize = `${run.fontSize}px`
    if (run.color) style.color = run.color
    if (run.highlight) {
      style.backgroundColor = run.highlight
      style.padding = '0 2px'
      style.borderRadius = '2px'
      style.boxDecorationBreak = 'clone'
    }
    const hasStyle = Object.keys(style).length > 0
    return (
      <span key={idx} style={hasStyle ? style : undefined}>
        {node}
      </span>
    )
  })
}

function formatJournalDisplayText(text: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(text.trim())) return text
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text
  return new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

const blocksToSlate = (blocks: Block[]): Descendant[] => {
  return blocks.map((block) => {
    switch (block.type) {
      case 'heading':
        return {
          type: block.level === 3 ? 'heading-three' : 'heading-two',
          blockId: block.id,
          locked: block.locked === true,
          align: block.align,
          children: slateTextChildrenFromRuns(block.runs, block.text),
        }
      case 'paragraph':
        return {
          type: 'paragraph',
          blockId: block.id,
          align: block.align,
          guide: block.guide,
          children: slateTextChildrenFromRuns(block.runs, block.text),
        }
      case 'quote':
        return {
          type: 'quote',
          blockId: block.id,
          align: block.align,
          guide: block.guide,
          children: slateTextChildrenFromRuns(block.runs, block.text),
        }
      case 'checklist':
        return {
          type: 'checklist',
          blockId: block.id,
          align: block.align,
          children: block.items.map((item) => ({
            type: 'check-item',
            itemId: item.id,
            done: item.done,
            guide: item.guide,
            children: slateTextChildrenFromRuns(item.runs, item.text),
          })),
        }
      case 'list':
        return {
          type: 'list',
          blockId: block.id,
          align: block.align,
          listStyle: block.style,
          children: block.items.map((item) => ({
            type: 'list-item',
            itemId: item.id,
            guide: item.guide,
            children: slateTextChildrenFromRuns(item.runs, item.text),
          })),
        }
      case 'divider':
        return { type: 'divider', blockId: block.id, meta: block, children: [{ text: '' }] }
      case 'table':
        return {
          type: 'table',
          blockId: block.id,
          meta: { ...block, headerRow: block.headerRow !== false },
          children: [{ text: '' }],
        }
      case 'workbook':
        return { type: 'readonly', blockId: block.id, meta: block, label: 'Workbook', children: [{ text: '' }] }
      case 'image':
      case 'file':
      case 'drawing':
        return { type: 'attachment', blockId: block.id, meta: block, children: [{ text: '' }] }
      default:
        return { type: 'paragraph', blockId: newId('b-'), children: [{ text: '' }] }
    }
  })
}

const slateToBlocks = (nodes: Descendant[]): Block[] => {
  const ensureId = (existing?: string) => existing ?? crypto.randomUUID?.() ?? `b-${Date.now()}`
  return nodes.map((node) => {
    if (!SlateElement.isElement(node)) {
      return { id: ensureId(), type: 'paragraph', text: '' }
    }

    const blockId = typeof node.blockId === 'string' ? node.blockId : undefined
    const align = isTextAlignValue(node.align) ? node.align : undefined
    switch (node.type) {
      case 'heading-two':
        return {
          id: ensureId(blockId),
          type: 'heading',
          level: 2,
          locked: node.locked === true,
          align,
          text: Node.string(node),
          runs: runsFromSlateChildren(node.children as unknown as Descendant[]),
        }
      case 'heading-three':
        return {
          id: ensureId(blockId),
          type: 'heading',
          level: 3,
          locked: node.locked === true,
          align,
          text: Node.string(node),
          runs: runsFromSlateChildren(node.children as unknown as Descendant[]),
        }
      case 'quote':
        return {
          id: ensureId(blockId),
          type: 'quote',
          align,
          text: Node.string(node),
          runs: runsFromSlateChildren(node.children as unknown as Descendant[]),
          guide: typeof node.guide === 'string' ? node.guide : undefined,
        }
      case 'checklist':
        return {
          id: ensureId(blockId),
          type: 'checklist',
          align,
          items: (node.children as unknown as Descendant[])
            .filter((child): child is SlateElement => SlateElement.isElement(child))
            .map((child) => ({
              id: typeof child.itemId === 'string' ? child.itemId : newId('ci-'),
              text: Node.string(child),
              done: child.done === true,
              runs: runsFromSlateChildren(child.children as unknown as Descendant[]),
              guide: typeof child.guide === 'string' ? child.guide : undefined,
            })),
        }
      case 'list':
        return {
          id: ensureId(blockId),
          type: 'list',
          align,
          style: normalizeListStyle((node as { listStyle?: unknown }).listStyle) ?? 'dot',
          items: (node.children as unknown as Descendant[])
            .filter((child): child is SlateElement => SlateElement.isElement(child))
            .map((child) => ({
              id: typeof child.itemId === 'string' ? child.itemId : newId('li-'),
              text: Node.string(child),
              runs: runsFromSlateChildren(child.children as unknown as Descendant[]),
              guide: typeof child.guide === 'string' ? child.guide : undefined,
            })),
        }
      case 'divider':
      case 'attachment':
      case 'readonly':
        return isBlock(node.meta)
          ? node.meta
          : {
              id: ensureId(blockId),
              type: 'divider',
            }
      case 'table': {
        const meta = isBlock(node.meta) && node.meta.type === 'table' ? node.meta : undefined
        const data = Array.isArray(meta?.data) ? meta.data : []
        return {
          id: ensureId(blockId ?? (typeof meta?.id === 'string' ? meta.id : undefined)),
          type: 'table',
          data,
          headerRow: meta?.headerRow !== false,
        }
      }
      default:
        return {
          id: ensureId(blockId),
          type: 'paragraph',
          align,
          text: Node.string(node),
          runs: runsFromSlateChildren(node.children as unknown as Descendant[]),
          guide: typeof node.guide === 'string' ? node.guide : undefined,
        }
    }
  })
}

function BlockRenderer({ block, attachments, attachmentUrls, onUpdateBlock, onPreviewImage }: BlockRendererProps) {
  const style = getBlockStyle(block.align)
  switch (block.type) {
    case 'heading':
      if (block.level === 1) return <h1 className="block-heading h1" style={style}>{renderTextRuns(block.runs, block.text)}</h1>
      if (block.level === 3) return <h3 className="block-heading h3" style={style}>{renderTextRuns(block.runs, block.text)}</h3>
      return <h2 className="block-heading h2" style={style}>{renderTextRuns(block.runs, block.text)}</h2>
    case 'paragraph':
      return <p className="block-paragraph" style={style}>{renderTextRuns(block.runs, formatJournalDisplayText(block.text))}</p>
    case 'checklist': {
      const visibleItems = block.items.filter((item) => item.text.trim() || !item.guide)
      return (
        <div className="checklist" style={style}>
          {visibleItems.map((item) => (
            <ChecklistRow
              key={item.id}
              item={item}
              onToggleDone={
                onUpdateBlock
                  ? (done) =>
                      onUpdateBlock({
                        ...block,
                        items: block.items.map((it) => (it.id === item.id ? { ...it, done } : it)),
                      })
                  : undefined
              }
            />
          ))}
        </div>
      )
    }
    case 'list': {
      const visibleItems = block.items.filter((item) => item.text.trim() || !item.guide)
      const symbol = getListSymbol(block.style)
      return (
        <div className="symbol-list" style={style}>
          {visibleItems.map((item) => (
            <div key={item.id} className="symbol-row">
              <span className="symbol-bullet">{symbol}</span>
              <span className="symbol-item-text">{renderTextRuns(item.runs, item.text)}</span>
            </div>
          ))}
        </div>
      )
    }
    case 'table': {
      const headerRow = block.headerRow !== false
      return (
        <div className="table-wrap semantic-table">
          <table>
            <tbody>
              {block.data.map((row, idx) => (
                <tr key={idx}>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className={headerRow && idx === 0 ? 'th' : ''}
                      data-label={headerRow && idx > 0 ? block.data[0]?.[cIdx] : undefined}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {block.caption && <div className="muted tiny">{block.caption}</div>}
        </div>
      )
    }
    case 'workbook': {
      return (
        <div className="table-wrap workbook-preview">
          <div className="section-title">Workbook</div>
          <table>
            <tbody>
              {block.data.map((row, idx) => (
                <tr key={idx}>
                  {row.map((cell, cIdx) => {
                    const style = block.styles?.[workbookCellKey(idx, cIdx)]
                    const cellCss: React.CSSProperties = {
                      fontWeight: style?.bold ? 700 : undefined,
                      fontStyle: style?.italic ? 'italic' : undefined,
                      textDecoration: style?.underline ? 'underline' : undefined,
                      textAlign: style?.align ?? undefined,
                    }

                    return (
                      <td key={cIdx} className={idx === 0 ? 'th' : ''} style={cellCss}>
                        {cell}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    case 'image': {
      const attachment = attachments[block.attachmentId]
      const src = attachmentUrls[block.attachmentId] ?? attachment?.thumbnail
      const imageTitle = block.caption ?? attachment?.filename ?? 'Image'
      return (
        <figure className="media-card media-image-card" data-testid="image-block-card" style={{ maxWidth: block.width ?? 720, marginInline: block.align === 'right' ? 'auto 0' : block.align === 'center' ? 'auto' : '0 auto' }}>
          <div className="media-thumb media-desktop-preview" data-testid="image-block-preview">
            {src ? (
              onPreviewImage ? (
                <button className="media-image-open" type="button" onClick={() => onPreviewImage(src, imageTitle)} aria-label={`Enlarge ${imageTitle}`} title="Open image preview">
                  <img src={src} alt={imageTitle} style={{ opacity: block.opacity ?? 1 }} />
                  <span>View image</span>
                </button>
              ) : <img src={src} alt={imageTitle} style={{ opacity: block.opacity ?? 1 }} />
            ) : (
              <div className="media-placeholder">Image</div>
            )}
          </div>
          <div className="media-mobile-row" data-testid="image-block-mobile">
            <span className="media-mobile-icon" aria-hidden="true">
              Image
            </span>
            <div className="media-mobile-meta">
              <div className="title-sm">{imageTitle}</div>
              {attachment?.filesize ? <p className="muted tiny">{attachment.filesize}</p> : null}
            </div>
          </div>
          <figcaption>
            <div className="title-sm">{imageTitle}</div>
            <p className="muted tiny">{attachment?.filesize ?? ''}</p>
          </figcaption>
        </figure>
      )
    }
    case 'drawing':
      return <DrawingSurface strokes={block.strokes ?? []} height={block.height ?? 300} onChange={onUpdateBlock ? (strokes) => onUpdateBlock({ ...block, strokes }) : undefined} />
    case 'file': {
      const attachment = attachments[block.attachmentId]
      return (
        <div className="file-card">
          <div>
            <div className="title-sm">{block.label ?? attachment?.filename ?? 'File'}</div>
            <p className="muted tiny">{attachment?.storagePath}</p>
          </div>
          <div className="pill soft">{attachment?.filesize}</div>
        </div>
      )
    }
    case 'quote':
      return <blockquote className="quote" style={style}>{renderTextRuns(block.runs, block.text)}</blockquote>
    case 'divider':
      return <hr className="divider" />
    default:
      return null
  }
}

function ChecklistRow({ item, onToggleDone }: { item: ChecklistItem; onToggleDone?: (done: boolean) => void }) {
  return (
    <label className="check-row">
      <input
        type="checkbox"
        checked={item.done}
        onChange={(e) => onToggleDone?.(e.target.checked)}
        disabled={!onToggleDone}
      />
      <span>{renderTextRuns(item.runs, item.text)}</span>
      {item.timerMinutes && <span className="pill soft">{item.timerMinutes} min</span>}
    </label>
  )
}

function TagFilterDropdown({
  label,
  icon,
  options,
  selected,
  onToggle,
  onRemoveOption,
  testId,
  placeholder,
}: {
  label: string
  icon?: string
  options: string[]
  selected: string[]
  onToggle: (tag: string) => void
  onRemoveOption?: (tag: string) => void
  testId: string
  placeholder?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const panelRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const closePanel = useCallback(() => {
    setOpen(false)
    setQuery('')
  }, [])
  const togglePanel = useCallback(() => {
    setOpen((prev) => {
      const next = !prev
      if (!next) setQuery('')
      return next
    })
  }, [])
  const filteredOptions = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return options
    return options.filter((tag) => tag.toLowerCase().includes(normalized))
  }, [options, query])

  useEffect(() => {
    if (!open) return
    window.setTimeout(() => searchRef.current?.focus(), 0)
  }, [closePanel, open])

  useEffect(() => {
    if (!open) return
    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      closePanel()
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePanel()
    }
    window.addEventListener('mousedown', handleClick)
    window.addEventListener('keydown', handleKey)
    return () => {
      window.removeEventListener('mousedown', handleClick)
      window.removeEventListener('keydown', handleKey)
    }
  }, [closePanel, open])

  return (
    <div className="tag-filter" data-testid={testId}>
      <div className="tag-filter-head">
        <div className="tag-filter-title">
          {icon && <span className="tag-filter-icon">{icon}</span>}
          <span className="title-sm">{label}</span>
        </div>
        {selected.length ? <span className="pill soft">{selected.length} selected</span> : <span className="muted tiny">All</span>}
      </div>
      <button
        ref={triggerRef}
        type="button"
        className={`tag-filter-trigger ${open ? 'open' : ''}`}
        onClick={togglePanel}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={`${testId}-trigger`}
      >
        <span>{selected.length ? `${selected.length} selected` : placeholder ?? `Select ${label.toLowerCase()}`}</span>
        <span className="icon">v</span>
      </button>
      {selected.length > 0 && (
        <div className="tag-selected-row" data-testid={`${testId}-selected`}>
          {selected.map((tag) => (
            <button
              key={tag}
              type="button"
              className="pill soft active-pill"
              onClick={() => onToggle(tag)}
              aria-label={`Remove ${tag}`}
            >
              {tag}
              <span className="icon" aria-hidden="true">
                x
              </span>
            </button>
          ))}
        </div>
      )}
      {open && (
        <div className="tag-filter-panel" ref={panelRef} role="listbox" aria-label={`${label} options`} data-testid={`${testId}-panel`}>
          <div className="tag-filter-search">
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search tags"
              aria-label={`Search ${label.toLowerCase()}`}
              data-testid={`${testId}-search`}
            />
          </div>
          <div className="tag-option-list">
            {filteredOptions.map((tag) => {
              const isSelected = selected.includes(tag)
              return (
                <div key={tag} className={`tag-option ${isSelected ? 'selected' : ''}`} data-tag={tag}>
                  <button
                    type="button"
                    className="tag-option-main"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => onToggle(tag)}
                  >
                    <span className="tag-option-check" aria-hidden="true">
                      {isSelected ? <UiIcon name="check" /> : ''}
                    </span>
                    <span>{tag}</span>
                  </button>
                  {onRemoveOption && (
                    <button
                      type="button"
                      className="tag-option-remove"
                      onClick={(event) => {
                        event.stopPropagation()
                        onRemoveOption(tag)
                      }}
                      aria-label={`Delete tag ${tag}`}
                    >
                      <UiIcon name="x" />
                    </button>
                  )}
                </div>
              )
            })}
            {filteredOptions.length === 0 && <span className="muted tiny">No tags found.</span>}
          </div>
        </div>
      )}
    </div>
  )
}

function TagPicker({
  label,
  icon,
  options,
  selected,
  onToggle,
  onAdd,
  testId,
  variant = 'default',
}: {
  label: string
  icon?: string
  options: string[]
  selected: string[]
  onToggle: (tag: string) => void
  onAdd?: (tag: string) => void
  testId?: string
  variant?: 'default' | 'inline'
}) {
  const [draft, setDraft] = useState('')
  const showMeta = variant !== 'inline' || selected.length > 0
  const visibleOptions = variant === 'inline' ? Array.from(new Set([...selected, ...options])) : options

  const handleAdd = () => {
    if (!onAdd) return
    const cleaned = normalizeTag(draft)
    if (!cleaned) return
    onAdd(cleaned)
    if (!selected.includes(cleaned)) onToggle(cleaned)
    setDraft('')
  }

  return (
    <div className={`tag-picker ${variant === 'inline' ? 'inline' : ''}`}>
      <div className="tag-picker-head">
        <div className="tag-picker-title">
          {icon && (
            <span className="tag-picker-icon" aria-hidden="true">
              {icon}
            </span>
          )}
          <span className="title-sm">{label}</span>
        </div>
        {showMeta &&
          (selected.length ? (
            <span className="pill soft">{selected.length} selected</span>
          ) : options.length ? (
            <span className="muted tiny">Choose tags</span>
          ) : (
            <span className="muted tiny">No tags yet</span>
          ))}
      </div>
      <div className="chip-row" data-testid={testId}>
        {visibleOptions.map((tag) => (
          <button
            key={tag}
            type="button"
            className={`pill soft ${selected.includes(tag) ? 'active-pill' : ''}`}
            onClick={() => onToggle(tag)}
            data-selected={selected.includes(tag)}
            data-tag={tag}
          >
            {tag}
          </button>
        ))}
        {variant !== 'inline' && options.length === 0 && <span className="muted tiny">No tags yet.</span>}
      </div>
      {onAdd && (
        <div className="tag-add-row">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Add a tag"
            aria-label={`${label} add`}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              handleAdd()
            }}
          />
          <button className="ghost" type="button" onClick={handleAdd}>
            + Add
          </button>
        </div>
      )}
    </div>
  )
}

export default App

function NewProtocolModal({
  onClose,
  onCreate,
}: {
  onClose: () => void
  onCreate: (val: { title?: string; templateId: EntryTemplateId }) => void
}) {
  const [title, setTitle] = useState('')
  const [templateId, setTemplateId] = useState<EntryTemplateId>('blank')
  const titleRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    window.setTimeout(() => titleRef.current?.focus(), 0)
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="title-sm">New protocol</div>
            <div className="muted tiny">Write reusable procedures and SOPs.</div>
          </div>
          <button className="ghost" onClick={onClose} type="button">Close</button>
        </div>

        <div className="modal-grid">
          <label className="field" style={{ gridColumn: '1 / -1' }}>
            <span className="muted tiny">Title</span>
            <input
              ref={titleRef}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Immunostaining SOP"
            />
          </label>
        </div>

        <div>
          <div className="section-title">Template</div>
          <div className="template-row">
            <button
              type="button"
              className={`template-card ${templateId === 'guided' ? 'active' : ''}`}
              onClick={() => setTemplateId('guided')}
            >
              <div className="title-sm">Guided protocol</div>
              <div className="muted tiny">Aim, materials, procedure, notes.</div>
            </button>
            <button
              type="button"
              className={`template-card ${templateId === 'blank' ? 'active' : ''}`}
              onClick={() => setTemplateId('blank')}
            >
              <div className="title-sm">Blank protocol</div>
              <div className="muted tiny">Start from a clean page.</div>
            </button>
          </div>
        </div>

        <div className="modal-actions">
          <button className="ghost" onClick={onClose} type="button">Cancel</button>
          <button
            className="accent"
            type="button"
            onClick={() => onCreate({ title: title.trim() || undefined, templateId })}
          >
            Create protocol
          </button>
        </div>
      </div>
    </div>
  )
}


function SettingsModal({
  onClose,
  appName,
  appOwner,
  appInfo,
  appPaths,
  onEditSetup,
  fsEnabled,
  fsNeedsPermission,
  fsSupported,
  onEnable,
  onPickDir,
  onDisconnect,
  onValidate,
  onImportLegacy,
  onImportLegacyFile,
}: {
  onClose: () => void
  appName: string
  appOwner: string
  appInfo: { name: string; version: string; platform: string } | null
  appPaths: AppPaths
  onEditSetup: () => void
  fsEnabled: boolean
  fsNeedsPermission: boolean
  fsSupported: boolean
  onEnable: () => void
  onPickDir: () => void
  onDisconnect: () => void
  onValidate: () => Promise<{ ok: boolean; message?: string }>
  onImportLegacy: () => Promise<{ ok: boolean; message: string }>
  onImportLegacyFile: (file: File) => Promise<{ ok: boolean; message: string }>
}) {
  const [validating, setValidating] = useState(false)
  const [validation, setValidation] = useState<{ ok: boolean; message?: string } | null>(null)
  const [importing, setImporting] = useState(false)
  const [importStatus, setImportStatus] = useState<{ ok: boolean; message: string } | null>(null)
  const importFileRef = useRef<HTMLInputElement | null>(null)
  const versionLabel = appInfo?.version ? `v${appInfo.version}` : 'Installed app'
  const platformLabel = appInfo?.platform ?? 'Web'
  const outputDestinations = [
    {
      label: 'Notebook data',
      path: appPaths.dataRoot,
      use: 'Entries, workbook content, and the local save queue.',
    },
    {
      label: 'Attachments',
      path: appPaths.attachmentsRoot,
      use: 'Files added from this device, camera, or share sheet.',
    },
    {
      label: 'Exports',
      path: appPaths.exportRoot,
      use: 'PDFs, Markdown bundles, manifests, and experiment exports.',
    },
  ]

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  const status = !fsSupported ? 'Unavailable' : fsEnabled ? 'Enabled' : fsNeedsPermission ? 'Needs permission' : 'Off'
  const badgeClass = fsEnabled ? 'success' : fsNeedsPermission ? 'warning' : 'warning'

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" onMouseDown={onClose}>
      <div className="modal settings-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="title-sm">Settings</div>
              <div className="muted tiny">Account, files, and advanced tools.</div>
          </div>
          <button className="ghost" onClick={onClose} type="button">Close</button>
        </div>

        <div className="meta-card">
          <div className="settings-row">
            <div>
              <div className="title-sm">Notebook</div>
              <div className="muted tiny">Google Drive keeps this notebook backed up. This device keeps an offline copy after sign-in.</div>
            </div>
            <button className="ghost" type="button" onClick={onEditSetup}>
              Notebook location
            </button>
          </div>
          <div className="settings-grid">
            <div className="settings-path-card">
              <div className="settings-path-label">Drive notebook</div>
              <div className="title-sm">Primary notebook</div>
              <div className="settings-path-use">Entries, attachments, and devices sync through Google Drive.</div>
            </div>
            <div className="settings-path-card">
              <div className="settings-path-label">Files</div>
              <div className="title-sm">Add from this device</div>
              <div className="settings-path-use">Camera captures, PDFs, spreadsheets, and documents attach to entries.</div>
            </div>
            <div className="settings-path-card">
              <div className="settings-path-label">Offline access</div>
              <div className="title-sm">Available after sign-in</div>
              <div className="settings-path-use">Recent work remains editable without internet.</div>
            </div>
          </div>
        </div>

        <details className="meta-card settings-disclosure" data-testid="settings-advanced">
          <summary className="settings-disclosure-summary">
            <div>
              <div className="title-sm">Advanced</div>
              <div className="muted tiny">Backup, restore, local folders, and troubleshooting.</div>
            </div>
            <span className="status-chip warning">Backup</span>
          </summary>

          <div className="settings-disclosure-body settings-advanced-body">
            <div className="settings-subsection">
              <div className="settings-row">
                <div>
                  <div className="title-sm">Local folders</div>
                  <div className="muted tiny">Used for offline access, attachments, and exports on this device.</div>
                </div>
                <button className="ghost" type="button" onClick={onEditSetup}>Change folders</button>
              </div>
              <div className="settings-output-grid">
                {outputDestinations.map((item) => {
                  const displayPath = formatDisplayPath(item.path)
                  return (
                    <div className="settings-path-card" key={item.label}>
                      <div className="settings-path-card-head">
                        <div className="settings-path-label">{item.label}</div>
                        <span className={`status-chip ${item.path ? 'success' : 'warning'}`}>
                          {item.path ? 'Set' : 'Missing'}
                        </span>
                      </div>
                      <div className="settings-path" title={displayPath || undefined}>{displayPath || 'Not set'}</div>
                      <div className="settings-path-use">{item.use}</div>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="settings-subsection">
              <div className="settings-row">
                <div>
                  <div className="title-sm">File access</div>
                  <div className="muted tiny">Keeps attachments available on this device when supported by the browser.</div>
                </div>
                <div className={`status-chip ${badgeClass}`}>{status}</div>
              </div>

              {!fsSupported && (
                <div className="muted tiny" style={{ marginTop: 8 }}>
                  Attachment files will use browser storage on this device.
                </div>
              )}

              {fsSupported && (
                <div className="settings-actions" style={{ marginTop: 10 }}>
                  {!fsEnabled && (
                    <button className="ghost" type="button" onClick={onEnable}>
                      {fsNeedsPermission ? 'Grant permission' : 'Enable'}
                    </button>
                  )}
                  <button className="ghost" type="button" onClick={onPickDir}>
                    {fsEnabled ? 'Change folder' : 'Choose folder'}
                  </button>
                  <button className="ghost" type="button" onClick={onDisconnect}>
                    Disconnect folder
                  </button>
                  <button
                    className="accent"
                    type="button"
                    disabled={!fsEnabled || validating}
                    onClick={async () => {
                      setValidating(true)
                      try {
                        const res = await onValidate()
                        setValidation(res)
                      } finally {
                        setValidating(false)
                      }
                    }}
                  >
                    Check file access
                  </button>
                </div>
              )}

              {validation && (
                <div className="muted tiny" style={{ marginTop: 10, color: validation.ok ? 'var(--accent)' : 'var(--danger)' }}>
                  {validation.ok ? 'File access looks good.' : `File access error: ${validation.message ?? 'Unknown error'}`}
                </div>
              )}
            </div>

            <div className="settings-subsection">
              <div className="settings-row">
                <div>
                  <div className="title-sm">Import existing notes</div>
                  <div className="muted tiny">Load a previous Easylab backup or state file.</div>
                </div>
              </div>

              <div className="settings-actions" style={{ marginTop: 10 }}>
                <button
                  className="accent"
                  type="button"
                  data-testid="import-legacy"
                  disabled={importing}
                  onClick={async () => {
                    setImporting(true)
                    try {
                      const res = await onImportLegacy()
                      setImportStatus(res)
                    } finally {
                      setImporting(false)
                    }
                  }}
                >
                  {importing ? 'Importing...' : 'Import legacy folder'}
                </button>
                <button
                  className="ghost"
                  type="button"
                  data-testid="import-legacy-file"
                  disabled={importing}
                  onClick={() => importFileRef.current?.click()}
                >
                  Import backup file
                </button>
                <input
                  ref={importFileRef}
                  type="file"
                  accept="application/json"
                  data-testid="import-legacy-file-input"
                  style={{ display: 'none' }}
                  onChange={async (event) => {
                    const file = event.target.files?.[0]
                    if (!file) return
                    setImporting(true)
                    try {
                      const res = await onImportLegacyFile(file)
                      setImportStatus(res)
                    } finally {
                      setImporting(false)
                      event.target.value = ''
                    }
                  }}
                />
              </div>

              {importStatus && (
                <div className="muted tiny" style={{ marginTop: 10, color: importStatus.ok ? 'var(--accent)' : 'var(--danger)' }}>
                  {importStatus.message}
                </div>
              )}
            </div>

            <div className="settings-subsection">
              <div className="settings-row">
                <div>
                  <div className="title-sm">Help & about</div>
                  <div className="muted tiny">App information and support links.</div>
                </div>
              </div>
              <div className="settings-grid">
                <div>
                  <div className="muted tiny">App</div>
                  <div className="settings-path">{appName}</div>
                </div>
                <div>
                  <div className="muted tiny">GitHub</div>
                  <a
                    className="settings-path settings-link"
                    href={APP_GITHUB_URL}
                    target="_blank"
                    rel="noreferrer"
                    data-testid="help-github"
                  >
                    github.com/meghamsh738
                  </a>
                </div>
                <div>
                  <div className="muted tiny">Made by</div>
                  <div className="title-sm">{appOwner}</div>
                </div>
                <div>
                  <div className="muted tiny">Version</div>
                  <div className="settings-path">{versionLabel}</div>
                </div>
                <div>
                  <div className="muted tiny">Device type</div>
                  <div className="settings-path">{platformLabel}</div>
                </div>
                <div>
                  <div className="muted tiny">License</div>
                  <div className="settings-path">All Rights Reserved</div>
                </div>
              </div>
            </div>
          </div>
        </details>

      </div>
    </div>
  )
}

function SetupWizard({
  initialPaths,
  onComplete,
  canPickPaths,
  appName,
}: {
  initialPaths: AppPaths
  onComplete: (paths: AppPaths) => void
  canPickPaths: boolean
  appName: string
}) {
  const [paths, setPaths] = useState<AppPaths>(initialPaths)
  const [error, setError] = useState<string | null>(null)
  const canCreateFolders = typeof window !== 'undefined' && !!window.electronAPI?.ensureDirectories
  const [createFolders, setCreateFolders] = useState(canCreateFolders)
  const [creating, setCreating] = useState(false)

  const updateField = (key: keyof AppPaths, value: string) => {
    setError(null)
    setPaths((prev) => ({ ...prev, [key]: value }))
  }

  const handlePick = async (key: keyof AppPaths, label: string) => {
    if (!window.electronAPI?.selectDirectory) return
    try {
      const selection = await window.electronAPI.selectDirectory({
        title: `Select ${label}`,
        defaultPath: paths[key],
      })
      if (selection) updateField(key, selection)
    } catch (err) {
      console.warn('Unable to select directory', err)
    }
  }

  const handleComplete = async () => {
    if (!paths.dataRoot || !paths.attachmentsRoot || !paths.exportRoot || !paths.syncRoot) {
      setError('Fill in all storage paths to continue.')
      return
    }
    if (createFolders && canCreateFolders && window.electronAPI?.ensureDirectories) {
      setCreating(true)
      try {
        const res = await window.electronAPI.ensureDirectories(paths)
        if (!res?.ok) {
          setError(res?.message || 'Unable to create folders. Check permissions.')
          return
        }
      } finally {
        setCreating(false)
      }
    }
    onComplete(paths)
  }

  return (
    <div className="setup-overlay" role="dialog" aria-modal="true" data-testid="setup-dialog">
      <div className="setup-card">
        <div className="setup-header">
          <div className="setup-brand">
	            <img src={logoMark} alt={`${appName} logo`} className="brand-mark" />
	            <div>
	              <div className="brand-title">{appName}</div>
	              <div className="muted tiny">Notebook storage</div>
	            </div>
	          </div>
	          <span className="pill soft">Required</span>
        </div>

	        <div className="setup-body">
	          <p className="muted tiny">
	            Choose where offline notebook data, attachments, exports, and file references live on this machine.
	            You can edit these later in Settings &gt; Advanced.
	          </p>
          <p className="muted tiny">
            These folders do not need to exist yet - Easylab will create them when you finish setup.
          </p>

	          <div className="setup-grid">
	            <label className="field">
	              <span className="muted tiny">Notebook data</span>
              <div className="field-row">
                <input
                  data-testid="setup-data-root"
                  value={paths.dataRoot}
                  onChange={(e) => updateField('dataRoot', e.target.value)}
                  placeholder={suggestedPaths.dataRoot}
                />
                {canPickPaths && (
                  <button className="ghost" type="button" onClick={() => handlePick('dataRoot', 'data root')}>
                    Browse
                  </button>
                )}
              </div>
	              <span className="field-hint">Entries, workbook content, and save queue.</span>
	            </label>

	            <label className="field">
	              <span className="muted tiny">Attachments</span>
              <div className="field-row">
                <input
                  data-testid="setup-attachments-root"
                  value={paths.attachmentsRoot}
                  onChange={(e) => updateField('attachmentsRoot', e.target.value)}
                  placeholder={suggestedPaths.attachmentsRoot}
                />
                {canPickPaths && (
                  <button className="ghost" type="button" onClick={() => handlePick('attachmentsRoot', 'attachments')}>
                    Browse
                  </button>
                )}
              </div>
	              <span className="field-hint">Files added from this device, camera, or share sheet.</span>
	            </label>

            <label className="field">
              <span className="muted tiny">Generated exports</span>
              <div className="field-row">
                <input
                  data-testid="setup-export-root"
                  value={paths.exportRoot}
                  onChange={(e) => updateField('exportRoot', e.target.value)}
                  placeholder={suggestedPaths.exportRoot}
                />
                {canPickPaths && (
                  <button className="ghost" type="button" onClick={() => handlePick('exportRoot', 'exports')}>
                    Browse
                  </button>
                )}
              </div>
              <span className="field-hint">PDFs, Markdown bundles, manifests, and experiment export folders.</span>
            </label>

	            <label className="field">
	              <span className="muted tiny">File references</span>
              <div className="field-row">
                <input
                  data-testid="setup-sync-root"
                  value={paths.syncRoot}
                  onChange={(e) => updateField('syncRoot', e.target.value)}
                  placeholder={suggestedPaths.syncRoot}
                />
                {canPickPaths && (
                  <button className="ghost" type="button" onClick={() => handlePick('syncRoot', 'sync folder')}>
                    Browse
                  </button>
                )}
              </div>
	              <span className="field-hint">Relative references for lab data paths.</span>
	            </label>
          </div>

          {error && <div className="setup-error">{error}</div>}
        </div>

        <div className="setup-actions">
          <button
            className="ghost"
            type="button"
            onClick={() => {
              setError(null)
              setPaths(suggestedPaths)
            }}
          >
            Use suggested layout
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            {canCreateFolders && (
              <label className="check-row" style={{ padding: '8px 10px' }}>
                <input
                  type="checkbox"
                  checked={createFolders}
                  onChange={(e) => setCreateFolders(e.target.checked)}
                />
                <span className="muted tiny">Create folders now</span>
              </label>
            )}
            <button
              className="accent"
              type="button"
              data-testid="setup-complete"
              onClick={handleComplete}
              disabled={creating}
            >
              {creating ? 'Creating...' : 'Finish setup'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
