const DRAFT_DB_NAME = 'homebox_pocket_drafts_v1';
const DRAFT_STORE_NAME = 'drafts';
const CREATE_ITEM_DRAFT_KEY = 'create_item_draft';
const MODAL_OPEN_SESSION_KEY = 'homebox_pocket_add_modal_open_v1';
const MODAL_LOCATION_SESSION_KEY = 'homebox_pocket_add_modal_location_v1';

export interface StoredDraftPhoto {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  sizeBytes: number;
  blob: Blob;
}

export interface CreateItemDraft {
  entityTypeId?: string;
  name: string;
  assetId: string;
  manufacturer: string;
  modelNumber: string;
  serialNumber: string;
  description: string;
  quantity: number;
  locationId: string;
  selectedLabelIds: string[];
  aiHasPopulated: boolean;
  aiRecommendedLabelIds: string[];
  aiSuggestedNewLabels: string[];
  photos: StoredDraftPhoto[];
  updatedAt: number;
}

export function getSavedAddModalOpenState(): { open: boolean; defaultLocationId: string } {
  if (typeof window === 'undefined') {
    return { open: false, defaultLocationId: '' };
  }
  try {
    const open = window.sessionStorage.getItem(MODAL_OPEN_SESSION_KEY) === '1';
    const defaultLocationId = window.sessionStorage.getItem(MODAL_LOCATION_SESSION_KEY) || '';
    return { open, defaultLocationId };
  } catch {
    return { open: false, defaultLocationId: '' };
  }
}

export function setSavedAddModalOpenState(open: boolean, defaultLocationId = ''): void {
  if (typeof window === 'undefined') return;
  try {
    if (open) {
      window.sessionStorage.setItem(MODAL_OPEN_SESSION_KEY, '1');
      window.sessionStorage.setItem(MODAL_LOCATION_SESSION_KEY, defaultLocationId);
    } else {
      window.sessionStorage.removeItem(MODAL_OPEN_SESSION_KEY);
      window.sessionStorage.removeItem(MODAL_LOCATION_SESSION_KEY);
    }
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DRAFT_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(DRAFT_STORE_NAME)) {
          db.createObjectStore(DRAFT_STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveCreateItemDraft(draft: CreateItemDraft): Promise<void> {
  const db = await openDraftDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(DRAFT_STORE_NAME, 'readwrite');
      tx.objectStore(DRAFT_STORE_NAME).put(draft, CREATE_ITEM_DRAFT_KEY);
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

export async function loadCreateItemDraft(): Promise<CreateItemDraft | null> {
  const db = await openDraftDb();
  if (!db) return null;

  return new Promise<CreateItemDraft | null>((resolve) => {
    try {
      const tx = db.transaction(DRAFT_STORE_NAME, 'readonly');
      const req = tx.objectStore(DRAFT_STORE_NAME).get(CREATE_ITEM_DRAFT_KEY);
      req.onsuccess = () => {
        const value = req.result as CreateItemDraft | undefined;
        db.close();
        if (!value || typeof value !== 'object') {
          resolve(null);
          return;
        }
        // Expire stale drafts older than 24 hours
        if (Date.now() - (value.updatedAt || 0) > 24 * 60 * 60 * 1000) {
          void clearCreateItemDraft();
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

export async function clearCreateItemDraft(): Promise<void> {
  setSavedAddModalOpenState(false);
  const db = await openDraftDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(DRAFT_STORE_NAME, 'readwrite');
      tx.objectStore(DRAFT_STORE_NAME).delete(CREATE_ITEM_DRAFT_KEY);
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
