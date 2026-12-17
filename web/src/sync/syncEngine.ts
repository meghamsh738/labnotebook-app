import type { DeviceProfile, SyncEntityEnvelope } from '../domain/types'
import { applyTombstonesToSnapshot, type JournalSnapshot } from './dataCore'
import { createJournalRepositories, type JournalRepositories, type JournalStoreReplacements } from './repositories'

// Local journal and atomic backup restore. Existing metadata stays readable.
export type SyncEngineMeta = {
  entryHashes: Record<string, string>
  attachmentHashes: Record<string, string>
  fileBoxHashes: Record<string, string>
  transferHashes: Record<string, string>
  lastSyncedAt?: string
}

export type LocalJournalStore = {
  getSnapshot(): Promise<JournalSnapshot>
  saveSnapshot(snapshot: JournalSnapshot): Promise<void>
  getMeta(): Promise<SyncEngineMeta>
  saveMeta(meta: SyncEngineMeta): Promise<void>
  saveState?(snapshot: JournalSnapshot, meta: SyncEngineMeta): Promise<void>
  getRevision(): Promise<number>
  saveStateIfRevision(snapshot: JournalSnapshot, meta: SyncEngineMeta, expectedRevision: number): Promise<boolean>
}

const SYNC_ENGINE_META_ID = 'sync-engine'
function nowIso() {
  return new Date().toISOString()
}

function clone<T>(value: T): T {
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)) as T
}

function defaultMeta(): SyncEngineMeta {
  return { entryHashes: {}, attachmentHashes: {}, fileBoxHashes: {}, transferHashes: {} }
}

function isSyncEngineMeta(value: unknown): value is SyncEngineMeta {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record.entryHashes === 'object' && record.entryHashes !== null && typeof record.attachmentHashes === 'object' && record.attachmentHashes !== null
}

function envelopeRecord<T>(envelopes: SyncEntityEnvelope<T>[]) {
  return Object.fromEntries(envelopes.map((envelope) => [envelope.id, envelope.payload]))
}

export class MemoryJournalStore implements LocalJournalStore {
  private snapshot: JournalSnapshot
  private meta: SyncEngineMeta
  private revision = 0

  constructor(snapshot: JournalSnapshot, meta: SyncEngineMeta = defaultMeta()) {
    this.snapshot = clone(snapshot)
    this.meta = clone(meta)
  }

  async getSnapshot() {
    return clone(this.snapshot)
  }

  async saveSnapshot(snapshot: JournalSnapshot) {
    this.revision += 1
    this.snapshot = clone(snapshot)
  }

  async getMeta() {
    return clone(this.meta)
  }

  async saveMeta(meta: SyncEngineMeta) {
    this.revision += 1
    this.meta = clone(meta)
  }

  async saveState(snapshot: JournalSnapshot, meta: SyncEngineMeta) {
    this.revision += 1
    this.snapshot = clone(snapshot)
    this.meta = clone(meta)
  }

  async getRevision() {
    return this.revision
  }

  async saveStateIfRevision(snapshot: JournalSnapshot, meta: SyncEngineMeta, expectedRevision: number) {
    if (this.revision !== expectedRevision) return false
    this.revision += 1
    this.snapshot = clone(snapshot)
    this.meta = clone(meta)
    return true
  }
}

export class IndexedDbJournalStore implements LocalJournalStore {
  private readonly repositories: JournalRepositories
  private readonly device: DeviceProfile

  constructor(repositories: JournalRepositories, device: DeviceProfile) {
    this.repositories = repositories
    this.device = device
  }

  async getSnapshot() {
    const [entryEnvelopes, attachmentEnvelopes, fileBoxItems, transfers, conflicts, tombstones, devices] = await Promise.all([
      this.repositories.entries.all(),
      this.repositories.attachments.all(),
      this.repositories.fileBoxItems.all(),
      this.repositories.transfers.all(),
      this.repositories.conflicts.all(),
      this.repositories.tombstones.all(),
      this.repositories.devices.all(),
    ])
    return applyTombstonesToSnapshot({
      entries: envelopeRecord(entryEnvelopes),
      attachments: attachmentEnvelopes.map((envelope) => envelope.payload),
      fileBoxItems,
      transfers,
      conflicts,
      tombstones,
      device: devices.find((candidate) => candidate.id === this.device.id) ?? devices[0] ?? this.device,
    }, tombstones)
  }

  async saveSnapshot(snapshot: JournalSnapshot) {
    const device = snapshot.device ?? this.device
    await this.repositories.replaceStores(snapshotReplacements(snapshot, device))
  }

  async getMeta() {
    const record = await this.repositories.meta.get(SYNC_ENGINE_META_ID)
    return isSyncEngineMeta(record?.value) ? record.value : defaultMeta()
  }

  async saveMeta(meta: SyncEngineMeta) {
    await this.repositories.replaceStores({ meta: [syncEngineMetaRecord(meta)] })
  }

  async saveState(snapshot: JournalSnapshot, meta: SyncEngineMeta) {
    const device = snapshot.device ?? this.device
    await this.repositories.replaceStores({
      ...snapshotReplacements(snapshot, device),
      meta: [syncEngineMetaRecord(meta)],
    })
  }

  getRevision() {
    return this.repositories.getRevision()
  }

  async saveStateIfRevision(snapshot: JournalSnapshot, meta: SyncEngineMeta, expectedRevision: number) {
    const device = snapshot.device ?? this.device
    const result = await this.repositories.replaceStoresIfRevision({
      ...snapshotReplacements(snapshot, device),
      meta: [syncEngineMetaRecord(meta)],
    }, expectedRevision)
    return result.applied
  }
}

function snapshotReplacements(snapshot: JournalSnapshot, device: DeviceProfile): JournalStoreReplacements {
  return {
    // IndexedDB is the local journal, so retain local-only cache/provenance fields here.
    entries: Object.values(snapshot.entries).map((entry) => ({
      id: entry.id,
      kind: 'entry' as const,
      version: 1 as const,
      updatedAt: entry.lastEditedDatetime,
      updatedByDeviceId: entry.updatedByDeviceId || device.id,
      payload: entry,
    })),
    attachments: snapshot.attachments.map((attachment) => ({
      id: attachment.id,
      kind: 'attachment' as const,
      version: 1 as const,
      updatedAt: attachment.updatedAt || attachment.createdAt || nowIso(),
      updatedByDeviceId: device.id,
      payload: attachment,
    })),
    fileBoxItems: snapshot.fileBoxItems,
    transfers: snapshot.transfers,
    conflicts: snapshot.conflicts,
    tombstones: snapshot.tombstones,
    devices: [device],
  }
}

function syncEngineMetaRecord(meta: SyncEngineMeta) {
  return {
    id: SYNC_ENGINE_META_ID,
    updatedAt: nowIso(),
    lastSyncedAt: meta.lastSyncedAt,
    value: meta,
  }
}

export async function createIndexedDbJournalStore(device: DeviceProfile, repositories?: JournalRepositories) {
  return new IndexedDbJournalStore(repositories ?? await createJournalRepositories(), device)
}
