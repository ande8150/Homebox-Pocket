import type { HomeboxItemDetail, HomeboxSettings } from '../types/homebox';
import {
  bulkMoveLocations,
  bulkUpdateItems,
  createItem,
  createLabel,
  deleteItem,
  deleteLabel,
  updateItemSafe,
  uploadItemAttachment,
  type ItemUpdatePatch,
} from './homeboxApi';

const QUEUE_DB_NAME = 'homebox_pocket_offline_queue_v1';
const QUEUE_STORE_NAME = 'mutations';

export interface QueuedPhotoBlob {
  name: string;
  type: string;
  lastModified: number;
  blob: Blob;
  isPrimary: boolean;
}

interface QueuedOperationBase {
  id: string;
  createdAt: number;
  label: string;
  attempts: number;
  lastError?: string;
}

export interface QueuedCreateItemOp extends QueuedOperationBase {
  kind: 'create_item';
  payload: {
    name: string;
    description?: string;
    quantity?: number;
    locationId?: string;
    labelIds?: string[];
    assetId?: string;
    manufacturer?: string;
    modelNumber?: string;
    serialNumber?: string;
    entityTypeId?: string;
    isLocation?: boolean;
  };
  photos: QueuedPhotoBlob[];
}

export interface QueuedUpdateItemOp extends QueuedOperationBase {
  kind: 'update_item';
  itemId: string;
  patch: ItemUpdatePatch;
}

export interface QueuedBulkUpdateOp extends QueuedOperationBase {
  kind: 'bulk_update_items';
  itemIds: string[];
  mode: 'move' | 'add_label' | 'remove_label';
  targetLocationId?: string;
  targetLabelIds?: string[];
}

export interface QueuedBulkMoveLocationsOp extends QueuedOperationBase {
  kind: 'bulk_move_locations';
  locationIds: string[];
  targetLocationId: string;
}

export interface QueuedUploadAttachmentOp extends QueuedOperationBase {
  kind: 'upload_attachment';
  itemId: string;
  photo: QueuedPhotoBlob;
}

export interface QueuedDeleteItemOp extends QueuedOperationBase {
  kind: 'delete_item';
  itemId: string;
}

export interface QueuedCreateLabelOp extends QueuedOperationBase {
  kind: 'create_label';
  payload: {
    name: string;
    description?: string;
    color?: string;
    parentId?: string;
  };
}

export interface QueuedDeleteLabelOp extends QueuedOperationBase {
  kind: 'delete_label';
  labelId: string;
}

export type QueuedOperation =
  | QueuedCreateItemOp
  | QueuedUpdateItemOp
  | QueuedBulkUpdateOp
  | QueuedBulkMoveLocationsOp
  | QueuedUploadAttachmentOp
  | QueuedDeleteItemOp
  | QueuedCreateLabelOp
  | QueuedDeleteLabelOp;

export type NewQueuedOperation =
  | Omit<QueuedCreateItemOp, 'id' | 'createdAt' | 'attempts' | 'lastError'>
  | Omit<QueuedUpdateItemOp, 'id' | 'createdAt' | 'attempts' | 'lastError'>
  | Omit<QueuedBulkUpdateOp, 'id' | 'createdAt' | 'attempts' | 'lastError'>
  | Omit<QueuedBulkMoveLocationsOp, 'id' | 'createdAt' | 'attempts' | 'lastError'>
  | Omit<QueuedUploadAttachmentOp, 'id' | 'createdAt' | 'attempts' | 'lastError'>
  | Omit<QueuedDeleteItemOp, 'id' | 'createdAt' | 'attempts' | 'lastError'>
  | Omit<QueuedCreateLabelOp, 'id' | 'createdAt' | 'attempts' | 'lastError'>
  | Omit<QueuedDeleteLabelOp, 'id' | 'createdAt' | 'attempts' | 'lastError'>;

export interface OfflineSyncResult {
  syncedCount: number;
  failedCount: number;
  remainingCount: number;
  stoppedOffline: boolean;
}

export interface OfflineQueueStateSnapshot {
  operations: QueuedOperation[];
  syncing: boolean;
  lastSyncedCount: number;
  lastSyncedAt: number | null;
}

type QueueListener = (snapshot: OfflineQueueStateSnapshot) => void;

const listeners = new Set<QueueListener>();
let currentSyncing = false;
let lastSyncedCount = 0;
let lastSyncedAt: number | null = null;
let inFlightSync: Promise<OfflineSyncResult> | null = null;

/**
 * Returns true if the browser is currently offline or if an error represents
 * a network/connectivity failure (as opposed to a 4xx validation/auth error).
 */
export function isOfflineOrNetworkError(err?: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (!err) return false;
  if (err instanceof TypeError) {
    return true;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('load failed') ||
      msg.includes('network request failed') ||
      msg.includes('unable to reach') ||
      msg.includes('status 502') ||
      msg.includes('status 503') ||
      msg.includes('status 504') ||
      msg.includes('econnrefused') ||
      msg.includes('enotfound') ||
      msg.includes('timed out') ||
      msg.includes('timeout')
    ) {
      return true;
    }
  }
  return false;
}

export function isCurrentlyOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function openQueueDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(QUEUE_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(QUEUE_STORE_NAME)) {
          db.createObjectStore(QUEUE_STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function listOfflineOperations(): Promise<QueuedOperation[]> {
  const db = await openQueueDb();
  if (!db) return [];

  return new Promise<QueuedOperation[]>((resolve) => {
    try {
      const tx = db.transaction(QUEUE_STORE_NAME, 'readonly');
      const req = tx.objectStore(QUEUE_STORE_NAME).getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as QueuedOperation[]) : [];
        rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        db.close();
        resolve(rows);
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

async function putOfflineOperation(op: QueuedOperation): Promise<void> {
  const db = await openQueueDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(QUEUE_STORE_NAME, 'readwrite');
      tx.objectStore(QUEUE_STORE_NAME).put(op);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function deleteOfflineOperationRecord(id: string): Promise<void> {
  const db = await openQueueDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(QUEUE_STORE_NAME, 'readwrite');
      tx.objectStore(QUEUE_STORE_NAME).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function notifyOfflineQueueListeners(): Promise<OfflineQueueStateSnapshot> {
  const operations = await listOfflineOperations();
  const snapshot: OfflineQueueStateSnapshot = {
    operations,
    syncing: currentSyncing,
    lastSyncedCount,
    lastSyncedAt,
  };
  listeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // Ignore individual subscriber errors
    }
  });
  return snapshot;
}

export function subscribeOfflineQueue(listener: QueueListener): () => void {
  listeners.add(listener);
  void notifyOfflineQueueListeners();
  return () => {
    listeners.delete(listener);
  };
}

export async function enqueueOfflineOperation(
  input: NewQueuedOperation
): Promise<QueuedOperation> {
  const op: QueuedOperation = {
    ...input,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    createdAt: Date.now(),
    attempts: 0,
  } as QueuedOperation;

  await putOfflineOperation(op);
  await notifyOfflineQueueListeners();
  return op;
}

export async function removeOfflineOperation(id: string): Promise<void> {
  await deleteOfflineOperationRecord(id);
  await notifyOfflineQueueListeners();
}

export async function clearOfflineQueue(): Promise<void> {
  const db = await openQueueDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(QUEUE_STORE_NAME, 'readwrite');
        tx.objectStore(QUEUE_STORE_NAME).clear();
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  }
  await notifyOfflineQueueListeners();
}

async function executeQueuedOperation(
  settings: HomeboxSettings,
  op: QueuedOperation
): Promise<void> {
  switch (op.kind) {
    case 'create_item': {
      const created = await createItem(settings, op.payload);
      if (op.photos.length > 0 && created?.id) {
        for (const photo of op.photos) {
          const file = new File([photo.blob], photo.name || 'photo.jpg', {
            type: photo.type || photo.blob.type || 'image/jpeg',
            lastModified: photo.lastModified || Date.now(),
          });
          await uploadItemAttachment(settings, created.id, file, photo.isPrimary);
        }
      }
      return;
    }
    case 'update_item': {
      await updateItemSafe(settings, op.itemId, op.patch);
      return;
    }
    case 'bulk_update_items': {
      const res = await bulkUpdateItems(settings, op.itemIds, (fullItem: HomeboxItemDetail) => {
        if (op.mode === 'move') {
          return { locationId: op.targetLocationId ?? '' };
        }
        const currentLabelIds = (fullItem.labels || fullItem.tags || [])
          .map((l) => l.id)
          .filter(Boolean);
        const picked = op.targetLabelIds || [];
        if (op.mode === 'add_label') {
          return { labelIds: Array.from(new Set([...currentLabelIds, ...picked])) };
        }
        const removeSet = new Set(picked);
        return { labelIds: currentLabelIds.filter((id) => !removeSet.has(id)) };
      });
      if (res.failed > 0 && res.succeeded === 0) {
        throw new Error(res.errors[0] || 'Bulk update failed during sync.');
      }
      return;
    }
    case 'bulk_move_locations': {
      const res = await bulkMoveLocations(
        settings,
        op.locationIds,
        op.targetLocationId ?? ''
      );
      if (res.failed > 0 && res.succeeded === 0) {
        throw new Error(res.errors[0] || 'Bulk location move failed during sync.');
      }
      return;
    }
    case 'upload_attachment': {
      const file = new File([op.photo.blob], op.photo.name || 'photo.jpg', {
        type: op.photo.type || op.photo.blob.type || 'image/jpeg',
        lastModified: op.photo.lastModified || Date.now(),
      });
      await uploadItemAttachment(settings, op.itemId, file, op.photo.isPrimary);
      return;
    }
    case 'delete_item': {
      await deleteItem(settings, op.itemId);
      return;
    }
    case 'create_label': {
      await createLabel(settings, op.payload);
      return;
    }
    case 'delete_label': {
      await deleteLabel(settings, op.labelId);
      return;
    }
  }
}

/**
 * Processes queued offline mutations in FIFO order whenever online and signed in.
 * Stops early if connectivity drops mid-sync so remaining operations stay intact.
 */
export function syncOfflineQueue(
  settings: HomeboxSettings
): Promise<OfflineSyncResult> {
  if (inFlightSync) return inFlightSync;

  const runner = (async (): Promise<OfflineSyncResult> => {
    if (
      isCurrentlyOffline() ||
      !settings.serverUrl.trim() ||
      !settings.apiToken.trim()
    ) {
      const remaining = await listOfflineOperations();
      return {
        syncedCount: 0,
        failedCount: 0,
        remainingCount: remaining.length,
        stoppedOffline: isCurrentlyOffline(),
      };
    }

    const queue = await listOfflineOperations();
    if (queue.length === 0) {
      return { syncedCount: 0, failedCount: 0, remainingCount: 0, stoppedOffline: false };
    }

    currentSyncing = true;
    await notifyOfflineQueueListeners();

    let syncedCount = 0;
    let failedCount = 0;
    let stoppedOffline = false;

    try {
      for (const op of queue) {
        if (isCurrentlyOffline()) {
          stoppedOffline = true;
          break;
        }
        try {
          await executeQueuedOperation(settings, op);
          await deleteOfflineOperationRecord(op.id);
          syncedCount += 1;
          await notifyOfflineQueueListeners();
        } catch (err) {
          if (isOfflineOrNetworkError(err)) {
            stoppedOffline = true;
            break;
          }
          failedCount += 1;
          const updated: QueuedOperation = {
            ...op,
            attempts: (op.attempts || 0) + 1,
            lastError: err instanceof Error ? err.message : 'Sync failed.',
          };
          await putOfflineOperation(updated);
          await notifyOfflineQueueListeners();
        }
      }
    } finally {
      currentSyncing = false;
      if (syncedCount > 0) {
        lastSyncedCount = syncedCount;
        lastSyncedAt = Date.now();
      }
      const snapshot = await notifyOfflineQueueListeners();
      inFlightSync = null;
      return {
        syncedCount,
        failedCount,
        remainingCount: snapshot.operations.length,
        stoppedOffline,
      };
    }
  })();

  inFlightSync = runner;
  return runner;
}
