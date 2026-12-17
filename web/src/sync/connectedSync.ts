import type { DevicePlatform, DeviceProfile, FileBoxItem, TransferRecord, TransferStatus } from '../domain/types'

// Keep local file-box and device keys compatible with existing journals.
export const CONNECTED_STORAGE_KEYS = {
  device: 'labnote.connected.device',
  fileBox: 'labnote.connected.fileBox',
  transfers: 'labnote.connected.transfers',
  conflicts: 'labnote.connected.conflicts',
  tombstones: 'labnote.connected.tombstones',
} as const

function nowIso() {
  return new Date().toISOString()
}

export function loadJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export function saveJson<T>(key: string, value: T) {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(key, JSON.stringify(value))
}

export function detectDevicePlatform(): DevicePlatform {
  if (typeof navigator === 'undefined') return 'web'
  const ua = navigator.userAgent.toLowerCase()
  if (/ipad|tablet/.test(ua)) return 'tablet'
  if (/android|iphone|mobile/.test(ua)) return 'mobile'
  if (typeof window !== 'undefined' && window.electronAPI) return 'desktop'
  return 'web'
}

export function createDeviceProfile(existing?: Partial<DeviceProfile>): DeviceProfile {
  const now = nowIso()
  const platform = existing?.platform ?? detectDevicePlatform()
  const defaultName =
    platform === 'desktop'
      ? 'Desktop Lab Notebook'
      : platform === 'mobile'
        ? 'Mobile Lab Notebook'
        : platform === 'tablet'
          ? 'Tablet Lab Notebook'
          : 'Web Lab Notebook'

  return {
    id: existing?.id || `dev-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`,
    name: existing?.name || defaultName,
    platform,
    createdAt: existing?.createdAt || now,
    lastSeenAt: now,
    userAgent: typeof navigator === 'undefined' ? existing?.userAgent : navigator.userAgent,
    appVersion: existing?.appVersion,
  }
}

export function fileSizeLabel(bytes?: number) {
  if (!bytes || bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

export function transferStatusLabel(status: TransferStatus) {
  switch (status) {
    case 'queued':
      return 'Queued'
    case 'uploading':
      return 'Uploading'
    case 'available':
      return 'Available'
    case 'attached':
      return 'Attached'
    case 'failed':
      return 'Failed'
    case 'conflict':
      return 'Conflict'
    case 'removed':
      return 'Removed'
    default:
      return status
  }
}

export function makeFileBoxItem(params: {
  entryId: string
  attachmentId?: string
  filename: string
  filesize: string
  contentType?: string
  device: DeviceProfile
  status?: FileBoxItem['status']
  localObjectUrl?: string
}): FileBoxItem {
  const now = nowIso()
  return {
    id: `fb-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`,
    entryId: params.entryId,
    attachmentId: params.attachmentId,
    filename: params.filename,
    filesize: params.filesize,
    contentType: params.contentType,
    sourceDeviceId: params.device.id,
    sourceDeviceName: params.device.name,
    status: params.status ?? 'available',
    createdAt: now,
    updatedAt: now,
    localObjectUrl: params.localObjectUrl,
  }
}

export function makeTransferRecord(params: {
  fileBoxItemId?: string
  entryId?: string
  attachmentId?: string
  filename: string
  device: DeviceProfile
  status?: TransferStatus
  bytesTotal?: number
}): TransferRecord {
  const now = nowIso()
  return {
    id: `tr-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}`,
    fileBoxItemId: params.fileBoxItemId,
    entryId: params.entryId,
    attachmentId: params.attachmentId,
    filename: params.filename,
    fromDeviceId: params.device.id,
    fromDeviceName: params.device.name,
    provider: 'local',
    status: params.status ?? 'available',
    bytesTotal: params.bytesTotal,
    bytesTransferred: params.status === 'attached' ? params.bytesTotal : undefined,
    createdAt: now,
    updatedAt: now,
    completedAt: params.status === 'attached' ? now : undefined,
  }
}
