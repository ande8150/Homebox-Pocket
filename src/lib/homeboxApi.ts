import type {
  BulkIdentifyPhotoResponse,
  HomeboxEntityType,
  HomeboxItemDetail,
  HomeboxItemSummary,
  HomeboxLabel,
  HomeboxLabelTreeNode,
  HomeboxLocationSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
  HomeboxUserSelf,
  ItemIdentifyResponse,
  PendingVoiceAction,
  VoiceAssistResponse,
  VoiceConfirmResponse,
  VoicePreviewResponse,
} from '../types/homebox';
import { normalizeLabelTree } from './treeUtils';

function buildHeaders(settings: HomeboxSettings, isJson = true): HeadersInit {
  const headers: Record<string, string> = {
    'x-homebox-url': settings.serverUrl.trim(),
    'x-homebox-token': settings.apiToken.trim(),
  };
  if (isJson) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

const OFFLINE_CACHE_PREFIX = 'homebox_pocket_cache_v1';

function cacheKey(serverUrl: string, name: string): string {
  return `${OFFLINE_CACHE_PREFIX}:${serverUrl.trim().toLowerCase()}:${name}`;
}

function writeOfflineCache(serverUrl: string, name: string, value: unknown): void {
  if (typeof window === 'undefined' || !serverUrl.trim()) return;
  try {
    window.localStorage.setItem(cacheKey(serverUrl, name), JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function readOfflineCache<T>(serverUrl: string, name: string): T | null {
  if (typeof window === 'undefined' || !serverUrl.trim()) return null;
  try {
    const raw = window.localStorage.getItem(cacheKey(serverUrl, name));
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function patchCachedItemDetail(
  serverUrl: string,
  itemId: string,
  updater: (prev: HomeboxItemDetail) => HomeboxItemDetail
): void {
  const existing = readOfflineCache<HomeboxItemDetail>(serverUrl, `item:${itemId}`);
  if (existing) {
    writeOfflineCache(serverUrl, `item:${itemId}`, updater(existing));
  }
  const items = readOfflineCache<HomeboxItemSummary[]>(serverUrl, 'items');
  if (Array.isArray(items)) {
    const idx = items.findIndex((it) => it.id === itemId);
    if (idx !== -1 && existing) {
      const updatedDetail = updater(existing);
      const nextItems = [...items];
      nextItems[idx] = {
        ...nextItems[idx],
        name: updatedDetail.name,
        description: updatedDetail.description,
        quantity: updatedDetail.quantity,
        assetId: updatedDetail.assetId,
        location: updatedDetail.location,
        labels: updatedDetail.labels,
        updatedAt: new Date().toISOString(),
      };
      writeOfflineCache(serverUrl, 'items', nextItems);
    }
  }
}

export function removeCachedItem(serverUrl: string, itemId: string): void {
  if (typeof window === 'undefined' || !serverUrl.trim()) return;
  try {
    window.localStorage.removeItem(cacheKey(serverUrl, `item:${itemId}`));
  } catch {
    // Ignore
  }
  const items = readOfflineCache<HomeboxItemSummary[]>(serverUrl, 'items');
  if (Array.isArray(items)) {
    writeOfflineCache(
      serverUrl,
      'items',
      items.filter((it) => it.id !== itemId)
    );
  }
}

function isNetworkFailureError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    const m = err.message.toLowerCase();
    return (
      m.includes('failed to fetch') ||
      m.includes('networkerror') ||
      m.includes('load failed') ||
      m.includes('unable to reach') ||
      m.includes('status 502') ||
      m.includes('status 503') ||
      m.includes('status 504')
    );
  }
  return false;
}

function matchesOfflineItemQuery(item: HomeboxItemSummary, rawQuery: string): boolean {
  const cleaned = rawQuery.trim().replace(/^#/, '').trim().toLowerCase();
  if (!cleaned) return true;
  if ((item.name || '').toLowerCase().includes(cleaned)) return true;
  if ((item.description || '').toLowerCase().includes(cleaned)) return true;
  const assetId = String(item.assetId || '').trim().toLowerCase();
  if (assetId && assetId !== '000-000' && assetId !== '0') {
    if (assetId.includes(cleaned)) return true;
    const compactQ = cleaned.replace(/[-_\s]/g, '');
    if (compactQ.length >= 4 && assetId.replace(/[-_\s]/g, '').includes(compactQ)) return true;
  }
  if (cleaned.length >= 4 && (item.id || '').toLowerCase().includes(cleaned)) return true;
  return false;
}

async function parseApiResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: Record<string, unknown> | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      const trimmed = text.trim();
      const looksLikeHtml =
        trimmed.startsWith('<!DOCTYPE') ||
        trimmed.startsWith('<html') ||
        trimmed.startsWith('<HTML');
      data = {
        message: looksLikeHtml
          ? res.status === 413
            ? 'Photo file is too large for upload (HTTP 413).'
            : `Server returned HTTP ${res.status}.`
          : trimmed.slice(0, 300),
      };
    }
  }
  if (!res.ok) {
    const msg =
      (data?.error as string) ||
      (data?.message as string) ||
      `Request failed with status ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export async function loginHomebox(
  serverUrl: string,
  username: string,
  password: string
): Promise<{ token: string; expiresAt?: string; user: HomeboxUserSelf | null }> {
  const res = await fetch('/api/homebox/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-homebox-url': serverUrl.trim(),
    },
    body: JSON.stringify({
      serverUrl: serverUrl.trim(),
      username: username.trim(),
      password,
      stayLoggedIn: true,
    }),
  });
  return parseApiResponse<{ token: string; expiresAt?: string; user: HomeboxUserSelf | null }>(res);
}

export async function testHomeboxConnection(
  settings: HomeboxSettings
): Promise<HomeboxUserSelf> {
  const res = await fetch('/api/homebox/users/self', {
    method: 'GET',
    headers: buildHeaders(settings, false),
  });
  const data = await parseApiResponse<{ item?: HomeboxUserSelf } & HomeboxUserSelf>(res);
  return data?.item ? data.item : data;
}

export async function getItems(
  settings: HomeboxSettings,
  opts: {
    q?: string;
    locationId?: string;
    locationIds?: string[];
    includeSubLocations?: boolean;
    includeLocations?: boolean;
    labelId?: string;
    page?: number;
    pageSize?: number;
  } = {}
): Promise<{ items: HomeboxItemSummary[]; total: number }> {
  const params = new URLSearchParams();
  if (opts.q?.trim()) params.set('q', opts.q.trim());
  if (opts.locationIds && opts.locationIds.length > 0) {
    for (const id of opts.locationIds) {
      if (id) params.append('locations', id);
    }
  } else if (opts.locationId) {
    params.set('locations', opts.locationId);
  }
  if (opts.includeSubLocations) {
    params.set('includeSubLocations', 'true');
  }
  if (opts.includeLocations) {
    params.set('includeLocations', 'true');
  }
  if (opts.labelId) params.set('labels', opts.labelId);
  params.set('page', String(opts.page ?? 1));
  params.set('pageSize', String(opts.pageSize ?? 50));

  const isUnfilteredList =
    !opts.q?.trim() &&
    !opts.locationId &&
    (!opts.locationIds || opts.locationIds.length === 0) &&
    !opts.labelId &&
    (opts.page ?? 1) === 1;
  const cacheKey = opts.includeLocations ? 'items_with_locations' : 'items';

  try {
    const res = await fetch(`/api/homebox/items?${params.toString()}`, {
      method: 'GET',
      headers: buildHeaders(settings, false),
    });
    const data = await parseApiResponse<{ items?: HomeboxItemSummary[]; total?: number }>(res);
    const items = Array.isArray(data?.items) ? data.items : [];
    if (isUnfilteredList) {
      writeOfflineCache(settings.serverUrl, cacheKey, items);
    }
    return { items, total: typeof data?.total === 'number' ? data.total : items.length };
  } catch (err) {
    if (isNetworkFailureError(err)) {
      const cached =
        readOfflineCache<HomeboxItemSummary[]>(settings.serverUrl, cacheKey) ??
        (opts.includeLocations
          ? readOfflineCache<HomeboxItemSummary[]>(settings.serverUrl, 'items')
          : null);
      if (cached) {
        const locSet = new Set(
          opts.locationIds && opts.locationIds.length > 0
            ? opts.locationIds
            : opts.locationId
              ? [opts.locationId]
              : []
        );
        const filtered = cached.filter((item) => {
          if (opts.q?.trim() && !matchesOfflineItemQuery(item, opts.q)) return false;
          if (locSet.size > 0) {
            const locId = item.location?.id || item.parent?.id || '';
            if (!locSet.has(locId)) return false;
          }
          if (opts.labelId) {
            const labels = item.labels || item.tags || [];
            if (!labels.some((l) => l.id === opts.labelId)) return false;
          }
          return true;
        });
        return { items: filtered, total: filtered.length };
      }
    }
    throw err;
  }
}

export async function getItem(
  settings: HomeboxSettings,
  id: string
): Promise<HomeboxItemDetail> {
  try {
    const res = await fetch(`/api/homebox/items/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: buildHeaders(settings, false),
    });
    const detail = await parseApiResponse<HomeboxItemDetail>(res);
    if (detail?.id) {
      writeOfflineCache(settings.serverUrl, `item:${detail.id}`, detail);
    }
    return detail;
  } catch (err) {
    if (isNetworkFailureError(err)) {
      const cachedDetail = readOfflineCache<HomeboxItemDetail>(
        settings.serverUrl,
        `item:${id}`
      );
      if (cachedDetail) return cachedDetail;

      const cachedList = readOfflineCache<HomeboxItemSummary[]>(settings.serverUrl, 'items');
      const fallbackSummary = cachedList?.find((it) => it.id === id);
      if (fallbackSummary) {
        return {
          ...fallbackSummary,
          notes: '',
          attachments: [],
        };
      }
    }
    throw err;
  }
}

export async function getLocationDetail(
  settings: HomeboxSettings,
  id: string
): Promise<HomeboxItemDetail> {
  try {
    const res = await fetch(`/api/homebox/locations/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: buildHeaders(settings, false),
    });
    const detail = await parseApiResponse<HomeboxItemDetail>(res);
    if (detail?.id) {
      writeOfflineCache(settings.serverUrl, `item:${detail.id}`, detail);
    }
    return detail;
  } catch (err) {
    if (isNetworkFailureError(err)) {
      const cachedDetail = readOfflineCache<HomeboxItemDetail>(
        settings.serverUrl,
        `item:${id}`
      );
      if (cachedDetail) return cachedDetail;

      const cachedLocs = readOfflineCache<HomeboxLocationSummary[]>(
        settings.serverUrl,
        'locations'
      );
      const fallbackLoc = cachedLocs?.find((l) => l.id === id);
      if (fallbackLoc) {
        return {
          id: fallbackLoc.id,
          name: fallbackLoc.name,
          description: fallbackLoc.description || '',
          quantity: 1,
          isLocation: true,
          notes: '',
          attachments: [],
        };
      }
    }
    throw err;
  }
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeExtractedAssetId(value: string): string {
  return value
    .trim()
    .replace(/^#+/, '')
    .replace(/[\u2010-\u2015\u2212-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function extractAssetIdFromScannedCode(rawCode: string): string {
  const trimmed = rawCode.trim();
  if (!trimmed) return '';

  // Match Homebox short asset URLs like https://homebox.example.com/a/000-142
  const shortAssetMatch = trimmed.match(/\/a\/([^/?#]+)/i);
  if (shortAssetMatch?.[1]) {
    return normalizeExtractedAssetId(safeDecodeURIComponent(shortAssetMatch[1]));
  }

  // Match /assets/000-142 or /asset/000-142 URLs
  const assetPathMatch = trimmed.match(/\/assets?\/([^/?#]+)/i);
  if (assetPathMatch?.[1]) {
    return normalizeExtractedAssetId(safeDecodeURIComponent(assetPathMatch[1]));
  }

  // Parse general URLs (query params like ?assetId=... or trailing path segment)
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const paramId =
        parsed.searchParams.get('assetId') ||
        parsed.searchParams.get('asset_id') ||
        parsed.searchParams.get('asset') ||
        parsed.searchParams.get('id');
      if (paramId && paramId.trim()) {
        return normalizeExtractedAssetId(paramId);
      }
      const segments = parsed.pathname
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean);
      if (segments.length > 0) {
        return normalizeExtractedAssetId(
          safeDecodeURIComponent(segments[segments.length - 1])
        );
      }
    } catch {
      // Fall back to raw trimmed string
    }
  }

  return normalizeExtractedAssetId(trimmed);
}

export interface ScannedCodeResolution {
  kind: 'item' | 'location';
  id: string;
  name?: string;
  assetId?: string;
  entityTypeName?: string;
}

export async function resolveScannedCode(
  settings: HomeboxSettings,
  rawCode: string
): Promise<ScannedCodeResolution | null> {
  const trimmed = rawCode.trim();
  if (!trimmed) return null;

  const res = await fetch('/api/qr/resolve', {
    method: 'POST',
    headers: buildHeaders(settings, true),
    body: JSON.stringify({ rawCode: trimmed }),
  });

  if (res.status === 404) {
    return null;
  }

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const errMsg =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Could not look up "${trimmed}" (HTTP ${res.status}).`;
    throw new Error(errMsg);
  }

  if (parsed && typeof parsed === 'object' && 'id' in parsed) {
    const obj = parsed as Partial<ScannedCodeResolution>;
    if (typeof obj.id === 'string' && obj.id.trim()) {
      return {
        kind: obj.kind === 'location' ? 'location' : 'item',
        id: obj.id.trim(),
        name: typeof obj.name === 'string' ? obj.name : undefined,
        assetId: typeof obj.assetId === 'string' ? obj.assetId : undefined,
        entityTypeName:
          typeof obj.entityTypeName === 'string' ? obj.entityTypeName : undefined,
      };
    }
  }

  return null;
}

export async function resolveScannedCodeToItemId(
  settings: HomeboxSettings,
  rawCode: string
): Promise<string | null> {
  const resolved = await resolveScannedCode(settings, rawCode);
  return resolved?.id || null;
}

export interface ItemUpdatePatch {
  name?: string;
  description?: string;
  quantity?: number;
  locationId?: string;
  labelIds?: string[];
  notes?: string;
  assetId?: string;
  manufacturer?: string;
  modelNumber?: string;
  serialNumber?: string;
  entityTypeId?: string;
  isLocation?: boolean;
}

export function buildMergedItemPayload(
  fullItem: HomeboxItemDetail,
  patch: ItemUpdatePatch
): Record<string, unknown> {
  const existingLabels = fullItem.labels || fullItem.tags || [];
  const existingLabelIds = existingLabels.map((l) => l.id).filter(Boolean);
  const resolvedLocationId =
    patch.locationId !== undefined
      ? patch.locationId
      : (fullItem.location?.id ?? fullItem.parent?.id ?? '');
  const resolvedLabelIds = patch.labelIds !== undefined ? patch.labelIds : existingLabelIds;
  const resolvedEntityTypeId =
    patch.entityTypeId !== undefined
      ? patch.entityTypeId
      : (fullItem.entityTypeId || fullItem.entityType?.id);
  const resolvedIsLocation =
    patch.isLocation !== undefined ? patch.isLocation : fullItem.isLocation;

  const payload: Record<string, unknown> = {
    id: fullItem.id,
    name: patch.name !== undefined ? patch.name : fullItem.name,
    description:
      patch.description !== undefined ? patch.description : (fullItem.description ?? ''),
    quantity: patch.quantity !== undefined ? patch.quantity : (fullItem.quantity ?? 1),
    locationId: resolvedLocationId,
    parentId: resolvedLocationId || null,
    labelIds: resolvedLabelIds,
    tagIds: resolvedLabelIds,
    notes: patch.notes !== undefined ? patch.notes : (fullItem.notes ?? ''),
    assetId: patch.assetId !== undefined ? patch.assetId : (fullItem.assetId ?? ''),
    insured: Boolean(fullItem.insured),
    archived: Boolean(fullItem.archived),
    serialNumber:
      patch.serialNumber !== undefined ? patch.serialNumber : (fullItem.serialNumber ?? ''),
    modelNumber:
      patch.modelNumber !== undefined ? patch.modelNumber : (fullItem.modelNumber ?? ''),
    manufacturer:
      patch.manufacturer !== undefined ? patch.manufacturer : (fullItem.manufacturer ?? ''),
    purchaseFrom: fullItem.purchaseFrom ?? '',
    purchasePrice: fullItem.purchasePrice ?? 0,
    purchaseTime: fullItem.purchaseTime ?? undefined,
    warrantyExpires: fullItem.warrantyExpires ?? undefined,
    warrantyDetails: fullItem.warrantyDetails ?? '',
    lifetimeWarranty: Boolean(fullItem.lifetimeWarranty),
    soldTo: fullItem.soldTo ?? '',
    soldPrice: fullItem.soldPrice ?? 0,
    soldNotes: fullItem.soldNotes ?? '',
    soldTime: fullItem.soldTime ?? undefined,
    syncChildItemsLocations: Boolean(fullItem.syncChildItemsLocations),
    fields: Array.isArray(fullItem.fields) ? fullItem.fields : [],
  };

  if (resolvedEntityTypeId) {
    payload.entityTypeId = resolvedEntityTypeId;
  }
  if (resolvedIsLocation !== undefined) {
    payload.isLocation = resolvedIsLocation;
  }
  return payload;
}

/**
 * Always fetches the complete item object first via GET, merges modified fields,
 * and sends the complete object back via PUT so no fields are ever overwritten.
 */
export async function updateItemSafe(
  settings: HomeboxSettings,
  id: string,
  patch: ItemUpdatePatch | ((fullItem: HomeboxItemDetail) => ItemUpdatePatch)
): Promise<HomeboxItemDetail> {
  const fullItem = await getItem(settings, id);
  const resolvedPatch = typeof patch === 'function' ? patch(fullItem) : patch;
  const merged = buildMergedItemPayload(fullItem, resolvedPatch);

  const res = await fetch(`/api/homebox/items/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: buildHeaders(settings, true),
    body: JSON.stringify(merged),
  });
  return parseApiResponse<HomeboxItemDetail>(res);
}

/**
 * Applies a bulk update across multiple item IDs using safe fetch-merge-PUT
 * in small concurrent batches (3 at a time) with progress callbacks.
 */
export async function bulkUpdateItems(
  settings: HomeboxSettings,
  itemIds: string[],
  patchFactory: (fullItem: HomeboxItemDetail) => ItemUpdatePatch,
  onProgress?: (completed: number, total: number) => void
): Promise<{ succeeded: number; failed: number; errors: string[] }> {
  const total = itemIds.length;
  let completed = 0;
  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];

  const CONCURRENCY = 3;
  for (let i = 0; i < itemIds.length; i += CONCURRENCY) {
    const chunk = itemIds.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (id) => {
        try {
          await updateItemSafe(settings, id, patchFactory);
          succeeded += 1;
        } catch (err) {
          failed += 1;
          errors.push(err instanceof Error ? err.message : `Failed to update ${id}`);
        } finally {
          completed += 1;
          onProgress?.(completed, total);
        }
      })
    );
  }

  return { succeeded, failed, errors };
}

/**
 * Safely moves a single location/tote entity to a new parent location (or Top Level
 * when newParentLocationId is empty) using fetch-merge-PUT against /api/homebox/locations/:id.
 * Works seamlessly on both Homebox v0.26+ Entities API and legacy Homebox <= v0.25.
 */
export async function updateLocationSafe(
  settings: HomeboxSettings,
  locationId: string,
  patch: ItemUpdatePatch | ((fullLocation: HomeboxItemDetail) => ItemUpdatePatch)
): Promise<HomeboxItemDetail> {
  const fullLocation = await getLocationDetail(settings, locationId);
  const resolvedPatch = typeof patch === 'function' ? patch(fullLocation) : patch;
  const merged = buildMergedItemPayload(fullLocation, resolvedPatch);

  const putRes = await fetch(
    `/api/homebox/locations/${encodeURIComponent(locationId)}`,
    {
      method: 'PUT',
      headers: buildHeaders(settings, true),
      body: JSON.stringify(merged),
    }
  );
  const updated = await parseApiResponse<HomeboxItemDetail>(putRes);
  if (updated?.id) {
    writeOfflineCache(settings.serverUrl, `item:${updated.id}`, updated);
  }
  return updated;
}

export async function moveLocationParentSafe(
  settings: HomeboxSettings,
  locationId: string,
  newParentLocationId: string
): Promise<HomeboxItemDetail> {
  return updateLocationSafe(settings, locationId, {
    locationId: newParentLocationId,
  });
}

export async function deleteLocation(
  settings: HomeboxSettings,
  id: string
): Promise<void> {
  const res = await fetch(`/api/homebox/locations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: buildHeaders(settings, false),
  });
  await parseApiResponse<unknown>(res);
}

/**
 * Bulk-moves multiple locations/totes to a new parent location (or Top Level when
 * newParentLocationId is empty) in concurrent batches of 3 with progress reporting.
 */
export async function bulkMoveLocations(
  settings: HomeboxSettings,
  locationIds: string[],
  newParentLocationId: string,
  onProgress?: (completed: number, total: number) => void
): Promise<{ succeeded: number; failed: number; errors: string[] }> {
  const total = locationIds.length;
  let completed = 0;
  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];

  const CONCURRENCY = 3;
  for (let i = 0; i < locationIds.length; i += CONCURRENCY) {
    const chunk = locationIds.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (id) => {
        try {
          await moveLocationParentSafe(settings, id, newParentLocationId);
          succeeded += 1;
        } catch (err) {
          failed += 1;
          errors.push(err instanceof Error ? err.message : `Failed to move location ${id}`);
        } finally {
          completed += 1;
          onProgress?.(completed, total);
        }
      })
    );
  }

  return { succeeded, failed, errors };
}

export async function createItem(
  settings: HomeboxSettings,
  input: {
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
  }
): Promise<HomeboxItemDetail> {
  const isLocation = input.isLocation === true;
  const trimmedAssetId = (input.assetId || '').trim();
  const trimmedManufacturer = isLocation ? '' : (input.manufacturer || '').trim();
  const trimmedModelNumber = isLocation ? '' : (input.modelNumber || '').trim();
  const trimmedSerialNumber = isLocation ? '' : (input.serialNumber || '').trim();
  const safeQuantity = Math.max(1, Math.round(input.quantity || 1));

  const body: Record<string, unknown> = {
    name: input.name.trim(),
    description: (input.description || '').trim(),
  };
  if (!isLocation) {
    body.quantity = safeQuantity;
  }
  if (input.entityTypeId) body.entityTypeId = input.entityTypeId;
  if (isLocation) body.isLocation = true;
  if (input.locationId) body.locationId = input.locationId;
  if (input.labelIds && input.labelIds.length > 0) body.labelIds = input.labelIds;
  if (trimmedAssetId) body.assetId = trimmedAssetId;
  if (trimmedManufacturer) body.manufacturer = trimmedManufacturer;
  if (trimmedModelNumber) body.modelNumber = trimmedModelNumber;
  if (trimmedSerialNumber) body.serialNumber = trimmedSerialNumber;

  const res = await fetch('/api/homebox/items', {
    method: 'POST',
    headers: buildHeaders(settings, true),
    body: JSON.stringify(body),
  });
  let created = await parseApiResponse<HomeboxItemDetail>(res);

  // Follow-up merge-PUT if Homebox defaulted quantity or ignored detail fields on POST
  const followUpPatch: ItemUpdatePatch = {};
  let needsFollowUp = false;
  if (!isLocation && created?.id && safeQuantity > 1 && created.quantity !== safeQuantity) {
    followUpPatch.quantity = safeQuantity;
    needsFollowUp = true;
  }
  if (created?.id && trimmedAssetId && created.assetId !== trimmedAssetId) {
    followUpPatch.assetId = trimmedAssetId;
    needsFollowUp = true;
  }
  if (!isLocation && created?.id && trimmedManufacturer && created.manufacturer !== trimmedManufacturer) {
    followUpPatch.manufacturer = trimmedManufacturer;
    needsFollowUp = true;
  }
  if (!isLocation && created?.id && trimmedModelNumber && created.modelNumber !== trimmedModelNumber) {
    followUpPatch.modelNumber = trimmedModelNumber;
    needsFollowUp = true;
  }
  if (!isLocation && created?.id && trimmedSerialNumber && created.serialNumber !== trimmedSerialNumber) {
    followUpPatch.serialNumber = trimmedSerialNumber;
    needsFollowUp = true;
  }

  if (needsFollowUp && created?.id) {
    created = await updateItemSafe(settings, created.id, followUpPatch);
  }
  return created;
}

export async function deleteItem(
  settings: HomeboxSettings,
  id: string
): Promise<void> {
  const res = await fetch(`/api/homebox/items/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: buildHeaders(settings, false),
  });
  await parseApiResponse<unknown>(res);
}

export async function uploadItemAttachment(
  settings: HomeboxSettings,
  itemId: string,
  file: File,
  isPrimary = true,
  attachmentType: 'photo' | 'attachment' = 'photo'
): Promise<unknown> {
  const form = new FormData();
  form.append('file', file, file.name || 'attachment');
  form.append('name', file.name || 'attachment');
  form.append('type', attachmentType);
  form.append('primary', String(isPrimary));

  const res = await fetch(
    `/api/homebox/items/${encodeURIComponent(itemId)}/attachments`,
    {
      method: 'POST',
      headers: buildHeaders(settings, false),
      body: form,
    }
  );
  return parseApiResponse<unknown>(res);
}

export async function setItemPrimaryAttachment(
  settings: HomeboxSettings,
  itemId: string,
  attachment: { id: string; title?: string; type?: string }
): Promise<unknown> {
  const res = await fetch(
    `/api/homebox/items/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attachment.id)}`,
    {
      method: 'PUT',
      headers: buildHeaders(settings, true),
      body: JSON.stringify({
        primary: true,
        type: attachment.type || 'photo',
        ...(attachment.title ? { title: attachment.title, name: attachment.title } : {}),
      }),
    }
  );
  return parseApiResponse<unknown>(res);
}

export async function deleteItemAttachment(
  settings: HomeboxSettings,
  itemId: string,
  attachmentId: string,
  thumbnailId?: string
): Promise<void> {
  const res = await fetch(
    `/api/homebox/items/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attachmentId)}`,
    {
      method: 'DELETE',
      headers: buildHeaders(settings, false),
    }
  );
  await parseApiResponse<unknown>(res);
  evictCachedAttachmentImage(settings.serverUrl, itemId, attachmentId);
  if (thumbnailId && thumbnailId !== attachmentId) {
    evictCachedAttachmentImage(settings.serverUrl, itemId, thumbnailId);
  }
}

export function formatEntityTypeName(rawName?: string | null): string {
  const trimmed = String(rawName ?? '').trim();
  if (!trimmed) return '';
  if (/^global\./i.test(trimmed)) {
    const key = trimmed.replace(/^global\./i, '').trim();
    if (!key) return '';
    return key
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }
  return trimmed;
}

export function resolveDefaultItemEntityType(
  entityTypes: HomeboxEntityType[]
): HomeboxEntityType | undefined {
  if (!Array.isArray(entityTypes) || entityTypes.length === 0) return undefined;
  return (
    entityTypes.find(
      (t) =>
        !t.isLocation &&
        formatEntityTypeName(t.name).toLowerCase() === 'item'
    ) ||
    entityTypes.find(
      (t) =>
        !t.isLocation &&
        !formatEntityTypeName(t.name).toLowerCase().includes('tote')
    ) ||
    entityTypes.find((t) => !t.isLocation) ||
    entityTypes[0]
  );
}

function normalizeEntityTypeEntry(et: HomeboxEntityType): HomeboxEntityType {
  const rawName = et.rawName || et.name;
  const isSystem =
    et.isSystem === true || /^global\./i.test(String(rawName || '').trim());
  return {
    id: String(et.id),
    name: formatEntityTypeName(et.name),
    ...(rawName ? { rawName: String(rawName) } : {}),
    ...(et.description ? { description: String(et.description) } : {}),
    isLocation: Boolean(et.isLocation),
    ...(et.icon ? { icon: String(et.icon) } : {}),
    ...(isSystem ? { isSystem: true } : {}),
  };
}

export async function getEntityTypes(
  settings: HomeboxSettings,
  forceRefresh = false
): Promise<HomeboxEntityType[]> {
  const normalizeList = (raw: unknown): HomeboxEntityType[] =>
    Array.isArray(raw)
      ? raw
          .filter((et): et is HomeboxEntityType => Boolean(et && et.id && et.name))
          .map(normalizeEntityTypeEntry)
          .filter((et) => Boolean(et.name))
      : [];

  try {
    const url = forceRefresh
      ? '/api/homebox/entity-types?refresh=1'
      : '/api/homebox/entity-types';
    const res = await fetch(url, {
      method: 'GET',
      headers: buildHeaders(settings, false),
    });
    const data = await parseApiResponse<HomeboxEntityType[]>(res);
    const list = normalizeList(data);
    writeOfflineCache(settings.serverUrl, 'entityTypes', list);
    return list;
  } catch (err) {
    if (isNetworkFailureError(err)) {
      const cached = readOfflineCache<HomeboxEntityType[]>(
        settings.serverUrl,
        'entityTypes'
      );
      if (cached) return normalizeList(cached);
    }
    throw err;
  }
}

export interface EntityTypeInput {
  name: string;
  isLocation: boolean;
  description?: string;
  icon?: string;
}

export async function createEntityType(
  settings: HomeboxSettings,
  input: EntityTypeInput
): Promise<HomeboxEntityType> {
  const res = await fetch('/api/homebox/entity-types', {
    method: 'POST',
    headers: buildHeaders(settings, true),
    body: JSON.stringify({
      name: input.name.trim(),
      isLocation: Boolean(input.isLocation),
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      ...(input.icon?.trim() ? { icon: input.icon.trim() } : {}),
    }),
  });
  const data = await parseApiResponse<HomeboxEntityType>(res);
  return normalizeEntityTypeEntry(data);
}

export async function updateEntityType(
  settings: HomeboxSettings,
  id: string,
  input: EntityTypeInput
): Promise<HomeboxEntityType> {
  const res = await fetch(`/api/homebox/entity-types/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: buildHeaders(settings, true),
    body: JSON.stringify({
      id,
      name: input.name.trim(),
      isLocation: Boolean(input.isLocation),
      description: (input.description || '').trim(),
      icon: (input.icon || '').trim(),
    }),
  });
  const data = await parseApiResponse<HomeboxEntityType>(res);
  return normalizeEntityTypeEntry(data);
}

export async function deleteEntityType(
  settings: HomeboxSettings,
  id: string
): Promise<void> {
  const res = await fetch(`/api/homebox/entity-types/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: buildHeaders(settings, false),
  });
  await parseApiResponse<unknown>(res);
}

export async function getLocations(
  settings: HomeboxSettings
): Promise<HomeboxLocationSummary[]> {
  try {
    const res = await fetch('/api/homebox/locations', {
      method: 'GET',
      headers: buildHeaders(settings, false),
    });
    const data = await parseApiResponse<HomeboxLocationSummary[]>(res);
    const list = Array.isArray(data) ? data : [];
    writeOfflineCache(settings.serverUrl, 'locations', list);
    return list;
  } catch (err) {
    if (isNetworkFailureError(err)) {
      const cached = readOfflineCache<HomeboxLocationSummary[]>(
        settings.serverUrl,
        'locations'
      );
      if (cached) return cached;
    }
    throw err;
  }
}

export async function getLocationsTree(
  settings: HomeboxSettings
): Promise<HomeboxLocationTreeNode[]> {
  try {
    const res = await fetch('/api/homebox/locations/tree', {
      method: 'GET',
      headers: buildHeaders(settings, false),
    });
    const data = await parseApiResponse<HomeboxLocationTreeNode[]>(res);
    const tree = Array.isArray(data) ? data : [];
    writeOfflineCache(settings.serverUrl, 'locationsTree', tree);
    return tree;
  } catch (err) {
    if (isNetworkFailureError(err)) {
      const cached = readOfflineCache<HomeboxLocationTreeNode[]>(
        settings.serverUrl,
        'locationsTree'
      );
      if (cached) return cached;
    }
    throw err;
  }
}

export async function getLabels(
  settings: HomeboxSettings
): Promise<HomeboxLabel[]> {
  const res = await fetch('/api/homebox/tags', {
    method: 'GET',
    headers: buildHeaders(settings, false),
  });
  const data = await parseApiResponse<HomeboxLabel[]>(res);
  return Array.isArray(data) ? data : [];
}

export async function getLabelsTree(
  settings: HomeboxSettings
): Promise<HomeboxLabelTreeNode[]> {
  try {
    const res = await fetch('/api/homebox/tags/tree', {
      method: 'GET',
      headers: buildHeaders(settings, false),
    });
    if (res.ok) {
      const data = await parseApiResponse<HomeboxLabelTreeNode[]>(res);
      const tree = normalizeLabelTree(Array.isArray(data) ? data : []);
      writeOfflineCache(settings.serverUrl, 'labelsTree', tree);
      return tree;
    }
  } catch (err) {
    if (isNetworkFailureError(err)) {
      const cached = readOfflineCache<HomeboxLabelTreeNode[]>(
        settings.serverUrl,
        'labelsTree'
      );
      if (cached) return cached;
    }
    // Fall back to flat labels list
  }
  try {
    const flat = await getLabels(settings);
    const tree = normalizeLabelTree(flat);
    writeOfflineCache(settings.serverUrl, 'labelsTree', tree);
    return tree;
  } catch (err) {
    if (isNetworkFailureError(err)) {
      const cached = readOfflineCache<HomeboxLabelTreeNode[]>(
        settings.serverUrl,
        'labelsTree'
      );
      if (cached) return cached;
    }
    throw err;
  }
}

export async function createLabel(
  settings: HomeboxSettings,
  input: {
    name: string;
    description?: string;
    color?: string;
    parentId?: string;
  }
): Promise<HomeboxLabel> {
  const body: Record<string, unknown> = {
    name: input.name.trim(),
    description: (input.description || '').trim(),
  };
  if (input.color) body.color = input.color;
  if (input.parentId) body.parentId = input.parentId;

  const res = await fetch('/api/homebox/tags', {
    method: 'POST',
    headers: buildHeaders(settings, true),
    body: JSON.stringify(body),
  });
  return parseApiResponse<HomeboxLabel>(res);
}

export async function deleteLabel(
  settings: HomeboxSettings,
  id: string
): Promise<void> {
  const res = await fetch(`/api/homebox/tags/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: buildHeaders(settings, false),
  });
  await parseApiResponse<unknown>(res);
}

export interface VoiceLocationPayload {
  id: string;
  name: string;
  description?: string;
  parentLocations?: string[];
  fullPath?: string;
}

export function buildVoiceLocationPayload(
  locations: HomeboxLocationSummary[],
  locationAncestorMap?: Map<string, HomeboxLocationTreeNode[]>
): VoiceLocationPayload[] {
  const hasTree = Boolean(locationAncestorMap && locationAncestorMap.size > 0);
  const byId = new Map<string, VoiceLocationPayload>();

  for (const l of locations) {
    if (!l.id) continue;
    if (!hasTree) {
      byId.set(l.id, {
        id: l.id,
        name: l.name,
        description: l.description,
      });
      continue;
    }

    const trail = locationAncestorMap?.get(l.id);
    const trailNames =
      trail && trail.length > 0
        ? trail.map((n) => n.name.trim()).filter(Boolean)
        : [l.name.trim()].filter(Boolean);
    const parentLocations = trailNames.length > 1 ? trailNames.slice(0, -1) : [];
    const fullPath = trailNames.length > 0 ? trailNames.join(' > ') : l.name;

    byId.set(l.id, {
      id: l.id,
      name: l.name,
      description: l.description,
      parentLocations,
      fullPath,
    });
  }

  // Also include any nested locations/totes present in the tree map that may not
  // appear in the flat locations list.
  if (hasTree && locationAncestorMap) {
    for (const [id, trail] of locationAncestorMap.entries()) {
      if (!id || byId.has(id) || trail.length === 0) continue;
      const leaf = trail[trail.length - 1];
      const trailNames = trail.map((n) => n.name.trim()).filter(Boolean);
      const parentLocations = trailNames.length > 1 ? trailNames.slice(0, -1) : [];
      byId.set(id, {
        id,
        name: leaf.name,
        description: leaf.description,
        parentLocations,
        fullPath: trailNames.length > 0 ? trailNames.join(' > ') : leaf.name,
      });
    }
  }

  return Array.from(byId.values());
}

export interface VoiceTranscriptVisualOptions {
  imageBase64?: string;
  imageMimeType?: string;
  detectedQrCode?: string;
}

export async function sendVoiceTranscript(
  settings: HomeboxSettings,
  transcript: string,
  locations: HomeboxLocationSummary[],
  locationAncestorMap?: Map<string, HomeboxLocationTreeNode[]>,
  visual?: VoiceTranscriptVisualOptions
): Promise<VoiceAssistResponse> {
  const res = await fetch('/api/voice/assist', {
    method: 'POST',
    headers: buildHeaders(settings, true),
    body: JSON.stringify({
      transcript,
      model: settings.geminiModel,
      customInstructions: settings.assistantInstructions.trim() || undefined,
      locations: buildVoiceLocationPayload(locations, locationAncestorMap),
      ...(visual?.imageBase64
        ? {
            imageBase64: visual.imageBase64,
            imageMimeType: visual.imageMimeType || 'image/jpeg',
          }
        : {}),
      ...(visual?.detectedQrCode
        ? { detectedQrCode: visual.detectedQrCode }
        : {}),
    }),
  });
  return parseApiResponse<VoiceAssistResponse>(res);
}

export async function confirmVoiceAction(
  settings: HomeboxSettings,
  action: PendingVoiceAction
): Promise<VoiceConfirmResponse> {
  const res = await fetch('/api/voice/confirm', {
    method: 'POST',
    headers: buildHeaders(settings, true),
    body: JSON.stringify({ action }),
  });
  return parseApiResponse<VoiceConfirmResponse>(res);
}

export async function previewGeminiVoice(
  voiceName: string
): Promise<VoicePreviewResponse> {
  const res = await fetch('/api/voice/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voiceName }),
  });
  return parseApiResponse<VoicePreviewResponse>(res);
}

export interface IdentifyEntityContext {
  entityTypeName?: string;
  isLocation?: boolean;
}

export async function identifyItemFromPhoto(
  settings: HomeboxSettings,
  photoFiles: File | File[],
  labels: Array<{ id: string; name: string; description?: string }>,
  entityContext?: IdentifyEntityContext
): Promise<ItemIdentifyResponse> {
  const files = Array.isArray(photoFiles) ? photoFiles : [photoFiles];
  const form = new FormData();
  files.forEach((file, idx) => {
    form.append('images', file, file.name || `item-photo-${idx + 1}.jpg`);
  });
  form.append(
    'labels',
    JSON.stringify(
      labels.map((l) => ({
        id: l.id,
        name: l.name,
        description: l.description || '',
      }))
    )
  );
  if (settings.itemCreationInstructions.trim()) {
    form.append('customInstructions', settings.itemCreationInstructions.trim());
  }
  if (settings.geminiModel) {
    form.append('model', settings.geminiModel);
  }
  if (entityContext?.isLocation !== undefined) {
    form.append('isLocation', entityContext.isLocation ? 'true' : 'false');
  }
  if (entityContext?.entityTypeName?.trim()) {
    form.append('entityTypeName', entityContext.entityTypeName.trim());
  }

  const res = await fetch('/api/ai/identify-item', {
    method: 'POST',
    body: form,
  });
  return parseApiResponse<ItemIdentifyResponse>(res);
}

export async function identifyItemsFromBulkPhoto(
  settings: HomeboxSettings,
  photoFile: File,
  labels: Array<{ id: string; name: string; description?: string }>,
  detectMultiple: boolean,
  entityContext?: IdentifyEntityContext
): Promise<BulkIdentifyPhotoResponse> {
  const form = new FormData();
  form.append('image', photoFile, photoFile.name || 'bulk-photo.jpg');
  form.append('detectMultiple', detectMultiple ? 'true' : 'false');
  form.append(
    'labels',
    JSON.stringify(
      labels.map((l) => ({
        id: l.id,
        name: l.name,
        description: l.description || '',
      }))
    )
  );
  if (settings.itemCreationInstructions.trim()) {
    form.append('customInstructions', settings.itemCreationInstructions.trim());
  }
  if (settings.geminiModel) {
    form.append('model', settings.geminiModel);
  }
  if (entityContext?.isLocation !== undefined) {
    form.append('isLocation', entityContext.isLocation ? 'true' : 'false');
  }
  if (entityContext?.entityTypeName?.trim()) {
    form.append('entityTypeName', entityContext.entityTypeName.trim());
  }

  const res = await fetch('/api/ai/identify-items-batch', {
    method: 'POST',
    body: form,
  });
  return parseApiResponse<BulkIdentifyPhotoResponse>(res);
}

// ---------------------------------------------------------------------------
// Authenticated attachment blob URL cache (keeps session token out of URLs)
// ---------------------------------------------------------------------------

const imageBlobCache = new Map<string, string>();
const inFlightFetches = new Map<string, Promise<string | null>>();

export function clearImageCache() {
  for (const url of imageBlobCache.values()) {
    URL.revokeObjectURL(url);
  }
  imageBlobCache.clear();
  inFlightFetches.clear();
}

export function evictCachedAttachmentImage(
  serverUrl: string,
  itemId: string,
  attachmentId: string
) {
  const key = `${serverUrl}|${itemId}|${attachmentId}`;
  const url = imageBlobCache.get(key);
  if (url) {
    URL.revokeObjectURL(url);
    imageBlobCache.delete(key);
  }
  inFlightFetches.delete(key);
}

export async function fetchAttachmentBlobUrl(
  settings: HomeboxSettings,
  itemId: string,
  attachmentId: string
): Promise<string | null> {
  const key = `${settings.serverUrl}|${itemId}|${attachmentId}`;
  const cached = imageBlobCache.get(key);
  if (cached) return cached;

  const existingPromise = inFlightFetches.get(key);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    try {
      const res = await fetch(
        `/api/homebox/items/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attachmentId)}`,
        {
          method: 'GET',
          headers: buildHeaders(settings, false),
        }
      );
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob.type.startsWith('image/')) return null;
      const objectUrl = URL.createObjectURL(blob);
      imageBlobCache.set(key, objectUrl);
      return objectUrl;
    } catch {
      return null;
    } finally {
      inFlightFetches.delete(key);
    }
  })();

  inFlightFetches.set(key, promise);
  return promise;
}

export async function fetchAttachmentForDownload(
  settings: HomeboxSettings,
  itemId: string,
  attachmentId: string
): Promise<{ blobUrl: string; sizeBytes: number; mimeType: string } | null> {
  try {
    const res = await fetch(
      `/api/homebox/items/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attachmentId)}`,
      {
        method: 'GET',
        headers: buildHeaders(settings, false),
      }
    );
    if (!res.ok) return null;
    const blob = await res.blob();
    const key = `${settings.serverUrl}|${itemId}|${attachmentId}`;
    let blobUrl = imageBlobCache.get(key);
    if (!blobUrl) {
      blobUrl = URL.createObjectURL(blob);
      if (blob.type.startsWith('image/')) {
        imageBlobCache.set(key, blobUrl);
      }
    }
    return {
      blobUrl,
      sizeBytes: blob.size,
      mimeType: blob.type || 'application/octet-stream',
    };
  } catch {
    return null;
  }
}

export interface ReportExportDataResponse {
  items: Record<string, unknown>[];
  locations: Record<string, unknown>[];
  summary: {
    itemCount: number;
    locationCount: number;
    totalQuantity: number;
  };
}

export async function fetchInventoryReportData(
  settings: HomeboxSettings,
  options: {
    locationIds?: string[];
    labelId?: string;
    includeDetails: boolean;
    includeLocationDetails?: boolean;
  },
  signal?: AbortSignal
): Promise<ReportExportDataResponse> {
  const res = await fetch('/api/reports/export-data', {
    method: 'POST',
    headers: buildHeaders(settings, true),
    body: JSON.stringify({
      locationIds: options.locationIds && options.locationIds.length > 0 ? options.locationIds : undefined,
      labelId: options.labelId || undefined,
      includeDetails: options.includeDetails,
      includeLocationDetails: options.includeLocationDetails,
    }),
    signal,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Unable to load inventory report data (HTTP ${res.status}).`;
    throw new Error(errMsg);
  }

  const data = (parsed || {}) as Partial<ReportExportDataResponse>;
  return {
    items: Array.isArray(data.items) ? data.items : [],
    locations: Array.isArray(data.locations) ? data.locations : [],
    summary: data.summary || {
      itemCount: Array.isArray(data.items) ? data.items.length : 0,
      locationCount: Array.isArray(data.locations) ? data.locations.length : 0,
      totalQuantity: 0,
    },
  };
}

