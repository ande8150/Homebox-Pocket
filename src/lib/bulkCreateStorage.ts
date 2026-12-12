const BULK_DB_NAME = 'homebox_pocket_bulk_create_v1';
const BULK_STORE_NAME = 'sessions';
const ACTIVE_SESSION_KEY = 'active_bulk_create_session';
const ACTIVE_HINT_LOCAL_KEY = 'homebox_pocket_bulk_create_active_v1';

export type BulkCreatePhase = 'setup' | 'review' | 'summary';
export type BulkPhotoStatus = 'pending' | 'analyzing' | 'done' | 'error';
export type BulkReviewItemStatus = 'pending' | 'created' | 'queued' | 'rejected';

export interface StoredBulkSourcePhoto {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  sizeBytes: number;
  blob: Blob;
  status: BulkPhotoStatus;
  error?: string;
}

export interface StoredBulkReviewItem {
  id: string;
  sourcePhotoId: string;
  croppedPhotoBlob?: Blob | null;
  useCroppedPhoto: boolean;
  entityTypeId?: string;
  name: string;
  locationId: string;
  assetId: string;
  manufacturer: string;
  modelNumber: string;
  serialNumber: string;
  quantity: number;
  description: string;
  selectedLabelIds: string[];
  aiRecommendedLabelIds: string[];
  aiSuggestedNewLabels: string[];
  status: BulkReviewItemStatus;
  createdItemId?: string;
  error?: string;
}

export interface BulkCreateSession {
  sessionId: string;
  locationId: string;
  locationName: string;
  locationPath: string;
  defaultEntityTypeId?: string;
  phase: BulkCreatePhase;
  detectMultiplePerPhoto: boolean;
  batchLabelIds: string[];
  sourcePhotos: StoredBulkSourcePhoto[];
  reviewItems: StoredBulkReviewItem[];
  currentReviewIndex: number;
  updatedAt: number;
}

export function hasActiveBulkCreateSessionHint(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(ACTIVE_HINT_LOCAL_KEY) === '1';
  } catch {
    return false;
  }
}

export function setActiveBulkCreateSessionHint(active: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (active) {
      window.localStorage.setItem(ACTIVE_HINT_LOCAL_KEY, '1');
    } else {
      window.localStorage.removeItem(ACTIVE_HINT_LOCAL_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function openBulkDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(BULK_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(BULK_STORE_NAME)) {
          db.createObjectStore(BULK_STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveBulkCreateSession(session: BulkCreateSession): Promise<void> {
  setActiveBulkCreateSessionHint(true);
  const db = await openBulkDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(BULK_STORE_NAME, 'readwrite');
      tx.objectStore(BULK_STORE_NAME).put(
        { ...session, updatedAt: Date.now() },
        ACTIVE_SESSION_KEY
      );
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

export async function loadBulkCreateSession(): Promise<BulkCreateSession | null> {
  const db = await openBulkDb();
  if (!db) return null;

  return new Promise<BulkCreateSession | null>((resolve) => {
    try {
      const tx = db.transaction(BULK_STORE_NAME, 'readonly');
      const req = tx.objectStore(BULK_STORE_NAME).get(ACTIVE_SESSION_KEY);
      req.onsuccess = () => {
        const value = req.result as BulkCreateSession | undefined;
        db.close();
        if (!value || typeof value !== 'object' || !value.sessionId) {
          setActiveBulkCreateSessionHint(false);
          resolve(null);
          return;
        }
        // Expire abandoned sessions older than 7 days
        if (Date.now() - (value.updatedAt || 0) > 7 * 24 * 60 * 60 * 1000) {
          void clearBulkCreateSession();
          resolve(null);
          return;
        }
        resolve(value);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function clearBulkCreateSession(): Promise<void> {
  setActiveBulkCreateSessionHint(false);
  const db = await openBulkDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(BULK_STORE_NAME, 'readwrite');
      tx.objectStore(BULK_STORE_NAME).delete(ACTIVE_SESSION_KEY);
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
