import { jsPDF } from 'jspdf';
import type { HomeboxLocationTreeNode, HomeboxSettings } from '../types/homebox';
import { fetchAttachmentBlobUrl } from './homeboxApi';

export interface ReportFilterSummary {
  locationName?: string;
  labelName?: string;
}

export interface ReportProgressUpdate {
  stage: string;
  completed?: number;
  total?: number;
}

interface CustomFieldEntry {
  id?: string;
  name?: string;
  type?: string;
  textValue?: string | null;
  numberValue?: number | null;
  booleanValue?: boolean | null;
  value?: unknown;
}

interface AttachmentEntry {
  id?: string;
  type?: string;
  primary?: boolean;
  mimeType?: string;
  title?: string;
  document?: {
    id?: string;
    title?: string;
    path?: string;
    fileType?: string;
  };
}

interface LoadedPdfImage {
  dataUrl: string;
  width: number;
  height: number;
}

// Keys explicitly excluded from CSV dynamic field discovery because they either
// represent images/attachments (no images in CSV) or are already mapped into
// structured columns.
const IMAGE_AND_BINARY_KEYS = new Set([
  'attachments',
  'imageId',
  'thumbnailId',
  'thumbnail',
  'images',
  'photo',
  'photos',
  'primaryImage',
]);

const MAPPED_CSV_KEYS = new Set([
  'id',
  'name',
  'description',
  'quantity',
  'assetId',
  'entityId',
  'notes',
  'manufacturer',
  'modelNumber',
  'serialNumber',
  'purchasePrice',
  'purchaseFrom',
  'purchaseTime',
  'warrantyExpires',
  'warrantyDetails',
  'lifetimeWarranty',
  'insured',
  'archived',
  'soldTo',
  'soldPrice',
  'soldTime',
  'soldNotes',
  'syncChildItemsLocations',
  'createdAt',
  'updatedAt',
  'location',
  'parent',
  'parentId',
  'locationId',
  'labels',
  'tags',
  'fields',
  'entityType',
  'entityTypeId',
  'entityTypeName',
  'isLocation',
  'type',
  'itemCount',
  'totalPrice',
  'children',
]);

function strVal(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

function numVal(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const parsed = Number(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function boolVal(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  return null;
}

export function isUnsetDate(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('0001-')) return true;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return true;
  return parsed.getUTCFullYear() <= 1900;
}

function formatDateIso(value: unknown): string {
  if (isUnsetDate(value)) return '';
  return String(value).trim();
}

function formatDateDisplay(value: unknown): string {
  if (isUnsetDate(value)) return '';
  const parsed = new Date(String(value).trim());
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function formatAssetId(record: Record<string, unknown>): string {
  const raw = strVal(record.assetId) || strVal(record.entityId);
  if (!raw || raw === '0' || raw === '000-000') return '';
  return raw;
}

function extractEntityTypeName(record: Record<string, unknown>, isLocation: boolean): string {
  const direct = strVal(record.entityTypeName);
  if (direct) return direct;
  const et = record.entityType;
  if (et && typeof et === 'object' && 'name' in et) {
    const n = strVal((et as { name?: unknown }).name);
    if (n) return n;
  }
  const typeField = strVal(record.type);
  if (typeField) return typeField;
  return isLocation ? 'Location' : 'Item';
}

function extractTagNames(record: Record<string, unknown>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const addFromList = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      let name = '';
      if (typeof entry === 'string') {
        name = entry.trim();
      } else if (entry && typeof entry === 'object' && 'name' in entry) {
        name = strVal((entry as { name?: unknown }).name);
      }
      if (name && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        out.push(name);
      }
    }
  };
  addFromList(record.labels);
  addFromList(record.tags);
  return out;
}

function extractParentLocationInfo(
  record: Record<string, unknown>,
  isLocation: boolean,
  locationAncestorMap: Map<string, HomeboxLocationTreeNode[]>
): {
  parentId: string;
  parentName: string;
  fullPath: string;
} {
  const locObj =
    record.location && typeof record.location === 'object'
      ? (record.location as Record<string, unknown>)
      : null;
  const parentObj =
    record.parent && typeof record.parent === 'object'
      ? (record.parent as Record<string, unknown>)
      : null;

  const selfId = strVal(record.id);
  const selfName = strVal(record.name);

  if (isLocation) {
    const trail = selfId ? locationAncestorMap.get(selfId) : undefined;
    const parentId =
      strVal(record.parentId) ||
      strVal(parentObj?.id) ||
      (trail && trail.length >= 2 ? trail[trail.length - 2].id : '');
    const parentName =
      strVal(parentObj?.name) ||
      (trail && trail.length >= 2 ? trail[trail.length - 2].name : '');
    const fullPath =
      trail && trail.length > 0
        ? trail.map((n) => n.name).join(' › ')
        : parentName
          ? `${parentName} › ${selfName}`
          : selfName;
    return { parentId, parentName, fullPath };
  }

  // Item
  const parentId =
    strVal(locObj?.id) ||
    strVal(parentObj?.id) ||
    strVal(record.locationId) ||
    strVal(record.parentId);
  const trail = parentId ? locationAncestorMap.get(parentId) : undefined;
  const parentName =
    strVal(locObj?.name) ||
    strVal(parentObj?.name) ||
    (trail && trail.length > 0 ? trail[trail.length - 1].name : '');
  const fullPath =
    trail && trail.length > 0
      ? trail.map((n) => n.name).join(' › ')
      : parentName || 'Unassigned';

  return { parentId, parentName, fullPath };
}

function extractCustomFields(record: Record<string, unknown>): Array<{ name: string; value: string }> {
  const rawFields = record.fields;
  if (!Array.isArray(rawFields)) return [];
  const results: Array<{ name: string; value: string }> = [];

  for (const raw of rawFields) {
    if (!raw || typeof raw !== 'object') continue;
    const field = raw as CustomFieldEntry;
    const name = strVal(field.name);
    if (!name) continue;

    const type = (field.type || '').toLowerCase();
    let formatted = '';

    if (type === 'boolean') {
      if (typeof field.booleanValue === 'boolean') {
        formatted = field.booleanValue ? 'Yes' : 'No';
      } else if (typeof field.value === 'boolean') {
        formatted = field.value ? 'Yes' : 'No';
      }
    } else if (type === 'number') {
      const n = numVal(field.numberValue ?? field.value);
      if (n !== null) formatted = String(n);
    } else {
      const text = strVal(field.textValue);
      if (text) {
        formatted = text;
      } else if (field.numberValue !== null && field.numberValue !== undefined) {
        formatted = String(field.numberValue);
      } else if (typeof field.booleanValue === 'boolean') {
        formatted = field.booleanValue ? 'Yes' : 'No';
      } else if (field.value !== null && field.value !== undefined) {
        formatted = strVal(field.value);
      }
    }

    results.push({ name, value: formatted });
  }

  return results;
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Normalize CRLF/CR to LF for clean CSV parsing
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (text.includes('"') || text.includes(',') || text.includes('\n')) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function slugifyFilenamePart(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export function buildReportFilename(
  prefix: string,
  extension: 'csv' | 'pdf',
  filterSummary?: ReportFilterSummary
): string {
  const parts = [prefix];
  if (filterSummary?.locationName) {
    const slug = slugifyFilenamePart(filterSummary.locationName);
    if (slug) parts.push(slug);
  }
  if (filterSummary?.labelName) {
    const slug = slugifyFilenamePart(filterSummary.labelName);
    if (slug) parts.push(slug);
  }
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
  parts.push(stamp);
  return `${parts.join('_')}.${extension}`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function serializeExtraScalarValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    if (isUnsetDate(value) && /^\d{4}-\d{2}-\d{2}T/.test(value)) return '';
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    const primitives = value
      .map((entry) => {
        if (entry === null || entry === undefined) return '';
        if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
          return String(entry);
        }
        if (typeof entry === 'object' && 'name' in entry) {
          return strVal((entry as { name?: unknown }).name);
        }
        return '';
      })
      .filter(Boolean);
    return primitives.join('; ');
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.name === 'string' && obj.name.trim()) return obj.name.trim();
    try {
      return JSON.stringify(obj);
    } catch {
      return '';
    }
  }
  return '';
}

function humanizeApiKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Generates a complete RFC-4180 CSV containing all matching locations and items
 * with every field available from the Homebox API (including custom fields and
 * any additional non-image API properties). No images or attachments are included.
 */
export function generateInventoryCsv(params: {
  items: Record<string, unknown>[];
  locations: Record<string, unknown>[];
  locationAncestorMap: Map<string, HomeboxLocationTreeNode[]>;
  filterSummary?: ReportFilterSummary;
}): {
  blob: Blob;
  filename: string;
  rowCount: number;
  columnCount: number;
} {
  const { items, locations, locationAncestorMap, filterSummary } = params;

  type CombinedRecord = {
    kind: 'Location' | 'Item';
    record: Record<string, unknown>;
    parentInfo: { parentId: string; parentName: string; fullPath: string };
    sortPath: string;
    sortName: string;
  };

  const combined: CombinedRecord[] = [];

  for (const loc of locations) {
    const parentInfo = extractParentLocationInfo(loc, true, locationAncestorMap);
    combined.push({
      kind: 'Location',
      record: loc,
      parentInfo,
      sortPath: parentInfo.fullPath,
      sortName: strVal(loc.name),
    });
  }

  for (const item of items) {
    const parentInfo = extractParentLocationInfo(item, false, locationAncestorMap);
    combined.push({
      kind: 'Item',
      record: item,
      parentInfo,
      sortPath: parentInfo.fullPath,
      sortName: strVal(item.name),
    });
  }

  // Sort Locations first (by full path), then Items (by location path then name)
  combined.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'Location' ? -1 : 1;
    const pathCmp = a.sortPath.localeCompare(b.sortPath, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
    if (pathCmp !== 0) return pathCmp;
    return a.sortName.localeCompare(b.sortName, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  });

  // Discover all dynamic custom field names across items & locations
  const customFieldNamesSet = new Set<string>();
  const extraApiKeysSet = new Set<string>();

  for (const entry of combined) {
    for (const cf of extractCustomFields(entry.record)) {
      customFieldNamesSet.add(cf.name);
    }
    for (const [k, v] of Object.entries(entry.record)) {
      if (MAPPED_CSV_KEYS.has(k) || IMAGE_AND_BINARY_KEYS.has(k)) continue;
      if (k.toLowerCase().includes('image') || k.toLowerCase().includes('thumb') || k.toLowerCase().includes('attachment')) {
        continue;
      }
      if (v !== null && v !== undefined && v !== '') {
        extraApiKeysSet.add(k);
      }
    }
  }

  const customFieldNames = Array.from(customFieldNamesSet).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  );
  const extraApiKeys = Array.from(extraApiKeysSet).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );

  const baseHeaders = [
    'Record Type',
    'ID',
    'Name',
    'Entity Type',
    'Asset ID',
    'Location Path',
    'Parent Location Name',
    'Parent Location ID',
    'Quantity',
    'Item Count',
    'Total Price',
    'Description',
    'Notes',
    'Tags',
    'Manufacturer',
    'Model Number',
    'Serial Number',
    'Purchase Price',
    'Purchased From',
    'Purchase Date',
    'Warranty Expires',
    'Warranty Details',
    'Lifetime Warranty',
    'Insured',
    'Archived',
    'Sold To',
    'Sold Price',
    'Sold Date',
    'Sold Notes',
    'Sync Child Items Locations',
    'Created At',
    'Updated At',
  ];

  const headers = [
    ...baseHeaders,
    ...customFieldNames.map((name) => `Custom Field: ${name}`),
    ...extraApiKeys.map((key) => humanizeApiKey(key)),
  ];

  const lines: string[] = [headers.map(escapeCsvCell).join(',')];

  for (const entry of combined) {
    const r = entry.record;
    const isLoc = entry.kind === 'Location';
    const tags = extractTagNames(r).join('; ');
    const customMap = new Map<string, string>();
    for (const cf of extractCustomFields(r)) {
      customMap.set(cf.name, cf.value);
    }

    const quantityVal = isLoc ? '' : numVal(r.quantity) ?? '';
    const itemCountVal = isLoc ? numVal(r.itemCount) ?? '' : '';
    const totalPriceVal = numVal(r.totalPrice);
    const purchasePriceVal = numVal(r.purchasePrice);
    const soldPriceVal = numVal(r.soldPrice);
    const lifetimeWarranty = boolVal(r.lifetimeWarranty);
    const insured = boolVal(r.insured);
    const archived = boolVal(r.archived);
    const syncChildren = boolVal(r.syncChildItemsLocations);

    const row: unknown[] = [
      entry.kind,
      strVal(r.id),
      strVal(r.name),
      extractEntityTypeName(r, isLoc),
      formatAssetId(r),
      entry.parentInfo.fullPath,
      entry.parentInfo.parentName,
      entry.parentInfo.parentId,
      quantityVal,
      itemCountVal,
      totalPriceVal !== null && totalPriceVal !== 0 ? totalPriceVal : '',
      strVal(r.description),
      strVal(r.notes),
      tags,
      strVal(r.manufacturer),
      strVal(r.modelNumber),
      strVal(r.serialNumber),
      purchasePriceVal !== null && purchasePriceVal !== 0 ? purchasePriceVal : '',
      strVal(r.purchaseFrom),
      formatDateIso(r.purchaseTime),
      formatDateIso(r.warrantyExpires),
      strVal(r.warrantyDetails),
      lifetimeWarranty !== null ? (lifetimeWarranty ? 'true' : 'false') : '',
      insured !== null ? (insured ? 'true' : 'false') : '',
      archived !== null ? (archived ? 'true' : 'false') : '',
      strVal(r.soldTo),
      soldPriceVal !== null && soldPriceVal !== 0 ? soldPriceVal : '',
      formatDateIso(r.soldTime),
      strVal(r.soldNotes),
      syncChildren !== null ? (syncChildren ? 'true' : 'false') : '',
      formatDateIso(r.createdAt),
      formatDateIso(r.updatedAt),
    ];

    for (const name of customFieldNames) {
      row.push(customMap.get(name) ?? '');
    }
    for (const key of extraApiKeys) {
      row.push(serializeExtraScalarValue(r[key]));
    }

    lines.push(row.map(escapeCsvCell).join(','));
  }

  // UTF-8 BOM ensures Excel / Numbers / Sheets preserve international characters
  const csvContent = '\uFEFF' + lines.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const filename = buildReportFilename('homebox-inventory', 'csv', filterSummary);

  return {
    blob,
    filename,
    rowCount: combined.length,
    columnCount: headers.length,
  };
}

// ---------------------------------------------------------------------------
// Card-Based PDF Catalog Generator
// ---------------------------------------------------------------------------

/**
 * Normalizes strings for jsPDF's built-in Helvetica WinAnsi encoding so
 * arrows, bullets, smart quotes, and unicode symbols render cleanly without
 * mojibake.
 */
function toPdfSafeText(input: string): string {
  return input
    .replace(/\u203A/g, '>')
    .replace(/\u2192/g, '->')
    .replace(/\u2018|\u2019/g, "'")
    .replace(/\u201C|\u201D/g, '"')
    .replace(/\u2013|\u2014/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/\u00D7/g, 'x')
    .replace(/\u2022/g, '*')
    .replace(/\u00B7/g, '|')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Strip control chars (keep newline & tab) and non-Latin1 glyphs unsupported by Helvetica
    .replace(/[^\x09\x0A\x20-\x7E\xA1-\xFF]/g, '');
}

function isImageAttachment(att: AttachmentEntry): boolean {
  const type = (att.type || '').toLowerCase();
  if (type === 'photo' || type === 'image') return true;
  const mime = (att.mimeType || att.document?.fileType || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  const titleOrPath = `${att.title || ''} ${att.document?.title || ''} ${att.document?.path || ''}`.toLowerCase();
  return /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)(\?|$)/.test(titleOrPath);
}

function extractPhotoAttachmentIds(item: Record<string, unknown>): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const pushId = (id: unknown) => {
    const clean = strVal(id);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      ids.push(clean);
    }
  };

  if (Array.isArray(item.attachments)) {
    const photos = (item.attachments as AttachmentEntry[]).filter(
      (att) => att && typeof att === 'object' && isImageAttachment(att)
    );
    // Primary photo first
    for (const att of photos) {
      if (att.primary) pushId(att.id);
    }
    for (const att of photos) {
      pushId(att.id);
    }
  }

  // Fallback to thumbnailId / imageId if attachments didn't list one
  pushId(item.thumbnailId);
  pushId(item.imageId);

  // Cap at 4 photos per item (1 primary + up to 3 secondary thumbnails)
  return ids.slice(0, 4);
}

async function blobUrlToPdfJpeg(
  blobUrl: string,
  maxDimension = 420
): Promise<LoadedPdfImage | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const naturalW = img.naturalWidth || img.width;
        const naturalH = img.naturalHeight || img.height;
        if (!naturalW || !naturalH) {
          resolve(null);
          return;
        }
        const scale = Math.min(1, maxDimension / Math.max(naturalW, naturalH));
        const targetW = Math.max(1, Math.round(naturalW * scale));
        const targetH = Math.max(1, Math.round(naturalH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        // White backdrop for transparent PNGs
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve({ dataUrl, width: targetW, height: targetH });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = blobUrl;
  });
}

async function loadItemImagesForPdf(
  items: Record<string, unknown>[],
  settings: HomeboxSettings,
  onProgress?: (update: ReportProgressUpdate) => void,
  signal?: AbortSignal
): Promise<Map<string, LoadedPdfImage[]>> {
  const photoJobs: Array<{ itemId: string; attId: string; order: number }> = [];

  for (const item of items) {
    const itemId = strVal(item.id);
    if (!itemId) continue;
    const attIds = extractPhotoAttachmentIds(item);
    attIds.forEach((attId, order) => {
      photoJobs.push({ itemId, attId, order });
    });
  }

  const resultsByItem = new Map<string, Array<{ order: number; img: LoadedPdfImage }>>();
  if (photoJobs.length === 0) return new Map();

  let completed = 0;
  const total = photoJobs.length;
  onProgress?.({ stage: 'Loading item photos...', completed: 0, total });

  let cursor = 0;
  const concurrency = Math.min(4, total);

  const worker = async () => {
    while (cursor < total) {
      if (signal?.aborted) {
        throw new DOMException('Export cancelled', 'AbortError');
      }
      const idx = cursor++;
      const job = photoJobs[idx];
      try {
        const blobUrl = await fetchAttachmentBlobUrl(settings, job.itemId, job.attId);
        if (blobUrl && !signal?.aborted) {
          const loaded = await blobUrlToPdfJpeg(blobUrl, job.order === 0 ? 440 : 280);
          if (loaded) {
            const list = resultsByItem.get(job.itemId) || [];
            list.push({ order: job.order, img: loaded });
            resultsByItem.set(job.itemId, list);
          }
        }
      } catch {
        // Skip unreadable attachment without failing report
      } finally {
        completed++;
        onProgress?.({ stage: 'Loading item photos...', completed, total });
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const finalMap = new Map<string, LoadedPdfImage[]>();
  for (const [itemId, entries] of resultsByItem.entries()) {
    entries.sort((a, b) => a.order - b.order);
    finalMap.set(
      itemId,
      entries.map((e) => e.img)
    );
  }
  return finalMap;
}

interface DetailPair {
  label: string;
  value: string;
}

function extractPopulatedItemDetails(item: Record<string, unknown>): DetailPair[] {
  const pairs: DetailPair[] = [];

  const pushIf = (label: string, val: string) => {
    const clean = toPdfSafeText(val).trim();
    if (clean) pairs.push({ label, value: clean });
  };

  pushIf('Manufacturer', strVal(item.manufacturer));
  pushIf('Model Number', strVal(item.modelNumber));
  pushIf('Serial Number', strVal(item.serialNumber));

  const purchasePrice = numVal(item.purchasePrice);
  if (purchasePrice !== null && purchasePrice > 0) {
    pushIf('Purchase Price', formatCurrency(purchasePrice));
  }
  pushIf('Purchased From', strVal(item.purchaseFrom));
  pushIf('Purchase Date', formatDateDisplay(item.purchaseTime));

  const lifetimeWarranty = boolVal(item.lifetimeWarranty) === true;
  const warrantyExpires = formatDateDisplay(item.warrantyExpires);
  const warrantyDetails = strVal(item.warrantyDetails);
  if (lifetimeWarranty) {
    pushIf('Warranty', warrantyDetails ? `Lifetime - ${warrantyDetails}` : 'Lifetime Warranty');
  } else if (warrantyExpires || warrantyDetails) {
    const parts = [];
    if (warrantyExpires) parts.push(`Expires ${warrantyExpires}`);
    if (warrantyDetails) parts.push(warrantyDetails);
    pushIf('Warranty', parts.join(' - '));
  }

  pushIf('Sold To', strVal(item.soldTo));
  const soldPrice = numVal(item.soldPrice);
  if (soldPrice !== null && soldPrice > 0) {
    pushIf('Sold Price', formatCurrency(soldPrice));
  }
  pushIf('Sold Date', formatDateDisplay(item.soldTime));
  pushIf('Sold Notes', strVal(item.soldNotes));

  // Custom fields (only populated ones)
  for (const cf of extractCustomFields(item)) {
    const val = cf.value.trim();
    if (!val) continue;
    pushIf(cf.name, val);
  }

  return pairs;
}

interface PreparedItemCard {
  id: string;
  name: string;
  metaLine: string;
  tagsLine: string;
  description: string;
  details: DetailPair[];
  notes: string;
  primaryImage: LoadedPdfImage | null;
  secondaryImages: LoadedPdfImage[];
}

interface LocationGroup {
  key: string;
  path: string;
  description: string;
  items: PreparedItemCard[];
  isUnassigned: boolean;
}

function drawFittedImage(
  doc: jsPDF,
  img: LoadedPdfImage,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  pad = 2
) {
  // Subtle frame background & hairline border
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.6);
  doc.roundedRect(boxX, boxY, boxW, boxH, 4, 4, 'FD');

  const innerW = boxW - pad * 2;
  const innerH = boxH - pad * 2;
  const scale = Math.min(innerW / img.width, innerH / img.height);
  const drawW = img.width * scale;
  const drawH = img.height * scale;
  const drawX = boxX + pad + (innerW - drawW) / 2;
  const drawY = boxY + pad + (innerH - drawH) / 2;

  doc.addImage(img.dataUrl, 'JPEG', drawX, drawY, drawW, drawH, undefined, 'FAST');
}

/**
 * Generates a visual, card-based PDF catalog grouped by location, including
 * item photos and all populated item details (omitting empty fields).
 */
export async function generateInventoryPdf(params: {
  items: Record<string, unknown>[];
  locations: Record<string, unknown>[];
  settings: HomeboxSettings;
  locationAncestorMap: Map<string, HomeboxLocationTreeNode[]>;
  filterSummary?: ReportFilterSummary;
  onProgress?: (update: ReportProgressUpdate) => void;
  signal?: AbortSignal;
}): Promise<{
  blob: Blob;
  filename: string;
  pageCount: number;
  itemCount: number;
  locationGroupCount: number;
}> {
  const {
    items,
    locations,
    settings,
    locationAncestorMap,
    filterSummary,
    onProgress,
    signal,
  } = params;

  if (signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError');
  }

  // Load item photos concurrently
  const imageMap = await loadItemImagesForPdf(items, settings, onProgress, signal);

  if (signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError');
  }

  onProgress?.({ stage: 'Laying out PDF catalog...' });

  // Build lookup of location descriptions
  const locationDescById = new Map<string, string>();
  for (const loc of locations) {
    const id = strVal(loc.id);
    const desc = strVal(loc.description);
    if (id && desc) locationDescById.set(id, desc);
  }

  // Group items by location
  const groupMap = new Map<string, LocationGroup>();
  let totalQuantity = 0;
  let totalValue = 0;

  for (const item of items) {
    const itemId = strVal(item.id);
    const name = toPdfSafeText(strVal(item.name) || 'Untitled Item');
    const parentInfo = extractParentLocationInfo(item, false, locationAncestorMap);
    const isUnassigned = !parentInfo.parentId && parentInfo.fullPath === 'Unassigned';
    const groupKey = isUnassigned ? '__unassigned__' : parentInfo.parentId || parentInfo.fullPath;

    const qty = numVal(item.quantity);
    const safeQty = qty !== null && qty >= 0 ? qty : 1;
    totalQuantity += safeQty;

    const price = numVal(item.purchasePrice);
    if (price !== null && price > 0) {
      totalValue += price * Math.max(1, safeQty);
    }

    // Build quiet metadata tokens
    const metaTokens: string[] = [];
    metaTokens.push(`Qty: ${safeQty}`);
    const assetId = formatAssetId(item);
    if (assetId) metaTokens.push(`Asset #${assetId}`);
    const typeName = extractEntityTypeName(item, false);
    if (typeName && typeName.toLowerCase() !== 'item' && typeName.toLowerCase() !== 'global.item') {
      metaTokens.push(typeName);
    }
    if (boolVal(item.insured) === true) metaTokens.push('Insured');
    if (boolVal(item.archived) === true) metaTokens.push('Archived');

    const tags = extractTagNames(item);
    const tagsLine = tags.length > 0 ? toPdfSafeText(`Tags: ${tags.join(', ')}`) : '';
    const description = toPdfSafeText(strVal(item.description));
    const notes = toPdfSafeText(strVal(item.notes));
    const details = extractPopulatedItemDetails(item);

    const imgs = imageMap.get(itemId) || [];
    const primaryImage = imgs[0] || null;
    const secondaryImages = imgs.slice(1, 4);

    const prepared: PreparedItemCard = {
      id: itemId,
      name,
      metaLine: toPdfSafeText(metaTokens.join('  |  ')),
      tagsLine,
      description,
      details,
      notes,
      primaryImage,
      secondaryImages,
    };

    let group = groupMap.get(groupKey);
    if (!group) {
      group = {
        key: groupKey,
        path: toPdfSafeText(isUnassigned ? 'Unassigned Location' : parentInfo.fullPath),
        description: toPdfSafeText(
          parentInfo.parentId ? locationDescById.get(parentInfo.parentId) || '' : ''
        ),
        items: [],
        isUnassigned,
      };
      groupMap.set(groupKey, group);
    }
    group.items.push(prepared);
  }

  const groups = Array.from(groupMap.values()).sort((a, b) => {
    if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
    return a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' });
  });

  for (const g of groups) {
    g.items.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    );
  }

  // PDF geometry (US Letter: 612 x 792 pt)
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter',
    compress: true,
  });

  const PAGE_W = doc.internal.pageSize.getWidth(); // 612
  const PAGE_H = doc.internal.pageSize.getHeight(); // 792
  const MARGIN_X = 36;
  const TOP_Y = 38;
  const BOTTOM_Y = PAGE_H - 46; // Leave room for footer
  const CONTENT_W = PAGE_W - MARGIN_X * 2; // 540

  let cursorY = TOP_Y;

  // --- Cover / Masthead Header on Page 1 ---
  const generatedDate = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const hasScope = Boolean(filterSummary?.locationName || filterSummary?.labelName);
  const scopeParts: string[] = [];
  if (filterSummary?.locationName) {
    scopeParts.push(`Location: ${toPdfSafeText(filterSummary.locationName)}`);
  }
  if (filterSummary?.labelName) {
    scopeParts.push(`Tag: ${toPdfSafeText(filterSummary.labelName)}`);
  }
  const scopeText = scopeParts.join('   |   ');

  const bannerH = hasScope ? 68 : 54;
  doc.setFillColor(17, 24, 39); // #111827 slate-900
  doc.roundedRect(MARGIN_X, cursorY, CONTENT_W, bannerH, 6, 6, 'F');

  // Subtle bottom amber accent hairline inside masthead
  doc.setFillColor(217, 119, 6); // #D97706 amber-600
  doc.rect(MARGIN_X, cursorY + bannerH - 3, CONTENT_W, 3, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(248, 250, 252);
  doc.text('Homebox Inventory Catalog', MARGIN_X + 16, cursorY + 25);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(148, 163, 184);
  doc.text(`Generated ${generatedDate}`, MARGIN_X + CONTENT_W - 16, cursorY + 24, {
    align: 'right',
  });

  doc.setFontSize(9.5);
  doc.setTextColor(203, 213, 225);
  if (hasScope) {
    const wrappedScope = doc.splitTextToSize(scopeText, CONTENT_W - 32) as string[];
    doc.text(wrappedScope[0] || '', MARGIN_X + 16, cursorY + 46);
  } else {
    doc.text('Complete Inventory grouped by Location', MARGIN_X + 16, cursorY + 41);
  }

  cursorY += bannerH + 10;

  // --- Summary Strip ---
  const summaryStats: Array<{ label: string; value: string }> = [
    { label: 'ITEMS', value: String(items.length) },
    { label: 'LOCATIONS', value: String(groups.length) },
    { label: 'TOTAL UNITS', value: String(totalQuantity) },
  ];
  if (totalValue > 0) {
    summaryStats.push({ label: 'EST. VALUE', value: formatCurrency(totalValue) });
  }

  const stripH = 42;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.75);
  doc.roundedRect(MARGIN_X, cursorY, CONTENT_W, stripH, 5, 5, 'FD');

  const colW = CONTENT_W / summaryStats.length;
  summaryStats.forEach((stat, idx) => {
    const cx = MARGIN_X + idx * colW;
    if (idx > 0) {
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.6);
      doc.line(cx, cursorY + 8, cx, cursorY + stripH - 8);
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(stat.label, cx + 14, cursorY + 15);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.setTextColor(15, 23, 42);
    doc.text(stat.value, cx + 14, cursorY + 32);
  });

  cursorY += stripH + 18;

  // --- Measurement & Drawing Helpers for Item Cards ---
  const CARD_PAD = 12;
  const PHOTO_SIZE = 84;
  const PHOTO_GAP = 12;
  const INNER_W = CONTENT_W - CARD_PAD * 2;
  const DETAIL_GAP_X = 14;
  const DETAIL_COL_W = (INNER_W - DETAIL_GAP_X) / 2;
  const SEC_PHOTO_SIZE = 54;
  const SEC_PHOTO_GAP = 8;

  interface CardLayoutPlan {
    totalHeight: number;
    hasPhoto: boolean;
    textXOffset: number;
    textW: number;
    nameLines: string[];
    metaLines: string[];
    tagLines: string[];
    descLines: string[];
    topSectionH: number;
    detailRows: Array<{
      left: { label: string; lines: string[] };
      right?: { label: string; lines: string[] };
      rowH: number;
    }>;
    detailsSectionH: number;
    noteLines: string[];
    notesSectionH: number;
    secPhotosSectionH: number;
  }

  const measureCard = (card: PreparedItemCard): CardLayoutPlan => {
    const hasPhoto = Boolean(card.primaryImage);
    const textXOffset = hasPhoto ? PHOTO_SIZE + PHOTO_GAP : 0;
    const textW = INNER_W - textXOffset;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    const nameLines = doc.splitTextToSize(card.name, textW) as string[];

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const metaLines = card.metaLine ? (doc.splitTextToSize(card.metaLine, textW) as string[]) : [];

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const tagLines = card.tagsLine ? (doc.splitTextToSize(card.tagsLine, textW) as string[]) : [];

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    const descLines = card.description
      ? (doc.splitTextToSize(card.description, textW) as string[]).slice(0, 10)
      : [];

    let textBlockH = nameLines.length * 14;
    if (metaLines.length > 0) textBlockH += 3 + metaLines.length * 11;
    if (tagLines.length > 0) textBlockH += 3 + tagLines.length * 11;
    if (descLines.length > 0) textBlockH += 5 + descLines.length * 12;

    const topSectionH = hasPhoto ? Math.max(PHOTO_SIZE, textBlockH) : textBlockH;

    // 2-column details grid
    const detailRows: CardLayoutPlan['detailRows'] = [];
    let detailsSectionH = 0;

    if (card.details.length > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.8);

      for (let i = 0; i < card.details.length; i += 2) {
        const leftPair = card.details[i];
        const rightPair = card.details[i + 1];

        const leftLines = (doc.splitTextToSize(leftPair.value, DETAIL_COL_W) as string[]).slice(0, 4);
        const rightLines = rightPair
          ? (doc.splitTextToSize(rightPair.value, DETAIL_COL_W) as string[]).slice(0, 4)
          : [];

        const maxLines = Math.max(leftLines.length, rightLines.length, 1);
        const rowH = 10 + maxLines * 11.2 + 5;
        detailRows.push({
          left: { label: leftPair.label.toUpperCase(), lines: leftLines },
          right: rightPair ? { label: rightPair.label.toUpperCase(), lines: rightLines } : undefined,
          rowH,
        });
        detailsSectionH += rowH;
      }
      // Divider + top padding
      detailsSectionH += 12;
    }

    // Notes block (dynamically capped so a single card never overflows a page)
    let noteLines: string[] = [];
    let notesSectionH = 0;
    const secPhotosPlannedH = card.secondaryImages.length > 0 ? 12 + 12 + SEC_PHOTO_SIZE : 0;
    if (card.notes) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.8);
      const rawLines = doc.splitTextToSize(card.notes, INNER_W) as string[];
      const maxCardH = BOTTOM_Y - TOP_Y - 26;
      const usedH = CARD_PAD + topSectionH + detailsSectionH + secPhotosPlannedH + CARD_PAD + 23;
      const maxNoteLines = Math.max(2, Math.min(22, Math.floor((maxCardH - usedH) / 11.5)));
      if (rawLines.length > maxNoteLines) {
        const lastIdx = maxNoteLines - 1;
        noteLines = [
          ...rawLines.slice(0, lastIdx),
          `${rawLines[lastIdx].slice(0, 60)}...`,
        ];
      } else {
        noteLines = rawLines;
      }
      notesSectionH = 12 + 11 + noteLines.length * 11.5;
    }

    // Secondary photos block
    const secPhotosSectionH = secPhotosPlannedH;

    const totalHeight =
      CARD_PAD +
      topSectionH +
      detailsSectionH +
      notesSectionH +
      secPhotosSectionH +
      CARD_PAD;

    return {
      totalHeight,
      hasPhoto,
      textXOffset,
      textW,
      nameLines,
      metaLines,
      tagLines,
      descLines,
      topSectionH,
      detailRows,
      detailsSectionH,
      noteLines,
      notesSectionH,
      secPhotosSectionH,
    };
  };

  const drawCard = (card: PreparedItemCard, plan: CardLayoutPlan, startY: number) => {
    const x = MARGIN_X;
    const y = startY;

    // Card outer shell
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225); // #CBD5E1
    doc.setLineWidth(0.75);
    doc.roundedRect(x, y, CONTENT_W, plan.totalHeight, 6, 6, 'FD');

    const innerX = x + CARD_PAD;
    let curY = y + CARD_PAD;

    // Top row: Primary photo (if present) + Header text
    if (plan.hasPhoto && card.primaryImage) {
      drawFittedImage(doc, card.primaryImage, innerX, curY, PHOTO_SIZE, PHOTO_SIZE, 2);
    }

    const textX = innerX + plan.textXOffset;
    let textY = curY + 10.5;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(15, 23, 42); // #0F172A
    doc.text(plan.nameLines, textX, textY);
    textY += plan.nameLines.length * 14;

    if (plan.metaLines.length > 0) {
      textY += 1;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.3);
      doc.setTextColor(100, 116, 139); // #64748B
      doc.text(plan.metaLines, textX, textY);
      textY += plan.metaLines.length * 11;
    }

    if (plan.tagLines.length > 0) {
      textY += 2;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.4);
      doc.setTextColor(180, 83, 9); // #B45309 amber-700
      doc.text(plan.tagLines, textX, textY);
      textY += plan.tagLines.length * 11;
    }

    if (plan.descLines.length > 0) {
      textY += 4;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(51, 65, 85); // #334155
      doc.text(plan.descLines, textX, textY);
    }

    curY += plan.topSectionH;

    // Populated Details Grid (2 columns)
    if (plan.detailRows.length > 0) {
      curY += 7;
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.5);
      doc.line(innerX, curY, innerX + INNER_W, curY);
      curY += 11;

      for (const row of plan.detailRows) {
        // Left cell
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7);
        doc.setTextColor(100, 116, 139);
        doc.text(row.left.label, innerX, curY);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.8);
        doc.setTextColor(15, 23, 42);
        doc.text(row.left.lines, innerX, curY + 10.5);

        // Right cell
        if (row.right) {
          const rightX = innerX + DETAIL_COL_W + DETAIL_GAP_X;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7);
          doc.setTextColor(100, 116, 139);
          doc.text(row.right.label, rightX, curY);

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(8.8);
          doc.setTextColor(15, 23, 42);
          doc.text(row.right.lines, rightX, curY + 10.5);
        }

        curY += row.rowH;
      }
      // Adjust for initial padding math alignment
      curY -= 6;
    }

    // Notes Section
    if (plan.noteLines.length > 0) {
      curY += 7;
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.5);
      doc.line(innerX, curY, innerX + INNER_W, curY);
      curY += 11;

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text('NOTES', innerX, curY);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.8);
      doc.setTextColor(51, 65, 85);
      doc.text(plan.noteLines, innerX, curY + 11);

      curY += 5 + plan.noteLines.length * 11.5;
    }

    // Additional Photos Strip
    if (card.secondaryImages.length > 0) {
      curY += 7;
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.5);
      doc.line(innerX, curY, innerX + INNER_W, curY);
      curY += 11;

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text('ADDITIONAL PHOTOS', innerX, curY);

      const photoRowY = curY + 5;
      card.secondaryImages.forEach((img, idx) => {
        const px = innerX + idx * (SEC_PHOTO_SIZE + SEC_PHOTO_GAP);
        drawFittedImage(doc, img, px, photoRowY, SEC_PHOTO_SIZE, SEC_PHOTO_SIZE, 2);
      });
    }
  };

  // --- Empty Inventory Guard ---
  if (groups.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.setTextColor(100, 116, 139);
    doc.text('No items matched the selected report filters.', MARGIN_X, cursorY + 12);
  }

  // --- Render Grouped Sections & Item Cards ---
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const group = groups[gIdx];
    if (gIdx > 0) {
      cursorY += 10;
    }

    // Measure location header
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    const locTitleLines = doc.splitTextToSize(group.path, CONTENT_W - 86) as string[];
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const locDescLines = group.description
      ? (doc.splitTextToSize(group.description, CONTENT_W) as string[]).slice(0, 3)
      : [];

    const locHeaderH =
      locTitleLines.length * 15 +
      (locDescLines.length > 0 ? 3 + locDescLines.length * 11 : 0) +
      10;

    // Pre-measure first item card so we never orphan a location header at page bottom
    const firstCardPlan = group.items[0] ? measureCard(group.items[0]) : null;
    const neededForStart = locHeaderH + Math.min(firstCardPlan ? firstCardPlan.totalHeight : 0, 160);

    if (cursorY + neededForStart > BOTTOM_Y && cursorY > TOP_Y + 4) {
      doc.addPage();
      cursorY = TOP_Y;
    }

    // Draw Location Header
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(locTitleLines, MARGIN_X, cursorY + 11);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    const countLabel = `${group.items.length} ${group.items.length === 1 ? 'item' : 'items'}`;
    doc.text(countLabel, MARGIN_X + CONTENT_W, cursorY + 11, { align: 'right' });

    let headerBottomY = cursorY + locTitleLines.length * 15;
    if (locDescLines.length > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      doc.text(locDescLines, MARGIN_X, headerBottomY + 2);
      headerBottomY += 3 + locDescLines.length * 11;
    }

    // Clean editorial divider with short amber lead
    const ruleY = headerBottomY + 2;
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.75);
    doc.line(MARGIN_X, ruleY, MARGIN_X + CONTENT_W, ruleY);
    doc.setDrawColor(217, 119, 6);
    doc.setLineWidth(1.8);
    doc.line(MARGIN_X, ruleY, MARGIN_X + 36, ruleY);

    cursorY = ruleY + 10;

    // Draw Item Cards in this Location
    for (let i = 0; i < group.items.length; i++) {
      const card = group.items[i];
      const plan = i === 0 && firstCardPlan ? firstCardPlan : measureCard(card);

      // Move card cleanly to next page if it doesn't fit
      if (cursorY + plan.totalHeight > BOTTOM_Y && cursorY > TOP_Y + 4) {
        doc.addPage();
        cursorY = TOP_Y;

        // Subtle continuation header so reader always knows which location they are viewing
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9);
        doc.setTextColor(100, 116, 139);
        doc.text(`${group.path} (continued)`, MARGIN_X, cursorY + 8);
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.6);
        doc.line(MARGIN_X, cursorY + 14, MARGIN_X + CONTENT_W, cursorY + 14);
        cursorY += 22;
      }

      drawCard(card, plan, cursorY);
      cursorY += plan.totalHeight + 10;
    }
  }

  // --- Add Page Footers to Every Page ---
  const totalPages = doc.getNumberOfPages();
  const footerLeft = hasScope
    ? `Homebox Inventory Catalog  |  ${scopeText}`
    : 'Homebox Inventory Catalog';
  const truncatedFooterLeft =
    footerLeft.length > 82 ? `${footerLeft.slice(0, 79)}...` : footerLeft;

  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    const footerRuleY = PAGE_H - 34;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.5);
    doc.line(MARGIN_X, footerRuleY, MARGIN_X + CONTENT_W, footerRuleY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(truncatedFooterLeft, MARGIN_X, PAGE_H - 21);
    doc.text(`Page ${p} of ${totalPages}`, MARGIN_X + CONTENT_W, PAGE_H - 21, {
      align: 'right',
    });
  }

  const blob = doc.output('blob');
  const filename = buildReportFilename('homebox-catalog', 'pdf', filterSummary);

  return {
    blob,
    filename,
    pageCount: totalPages,
    itemCount: items.length,
    locationGroupCount: groups.length,
  };
}
