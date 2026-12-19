import 'dotenv/config';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import multer from 'multer';
import {
  Behavior,
  GoogleGenAI,
  InteractionStatus,
  Modality,
  ThinkingLevel,
  Type,
} from '@google/genai';
import type {
  Content,
  FunctionDeclaration,
  InteractionWebSocketConnection,
  LiveServerMessage,
  Part,
} from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const GEMINI_MODEL = 'gemini-4-hydrogen';
const GEMINI_LIVE_MODEL = 'gemini-live-1';
const GEMINI_LIVE_DUPLEX_MODEL = 'gemini-live-duplex-1';
const GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const DEFAULT_LIVE_VOICE = 'Kore';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

let sharedGeminiClient: GoogleGenAI | null = null;
let sharedGeminiV1BetaClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  if (sharedGeminiClient) return sharedGeminiClient;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  sharedGeminiClient = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return sharedGeminiClient;
}

// Live API (BidiGenerateContent) and TTS (speechConfig/speechMetadata) require v1beta
// because @google/genai >= 3.0 defaults to v1.
function getGeminiV1BetaClient(): GoogleGenAI {
  if (sharedGeminiV1BetaClient) return sharedGeminiV1BetaClient;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  sharedGeminiV1BetaClient = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return sharedGeminiV1BetaClient;
}

function sanitizeVoiceName(raw?: unknown): string {
  const cleaned = typeof raw === 'string' ? raw.trim() : '';
  if (cleaned && /^[a-zA-Z0-9_-]{2,64}$/.test(cleaned)) {
    return cleaned;
  }
  return DEFAULT_LIVE_VOICE;
}

// ---------------------------------------------------------------------------
// SSRF-safe URL validation for user-provided Homebox server URLs
// ---------------------------------------------------------------------------

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb')
  ) {
    return true;
  }
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIPv4(mapped);
  }
  return false;
}

function isBlockedIp(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isPrivateOrReservedIPv4(address);
  if (family === 6) return isPrivateOrReservedIPv6(address);
  return true;
}

async function validateHomeboxBaseUrl(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Homebox Server URL is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Homebox Server URL format.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Homebox Server URL must use http:// or https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Homebox Server URL must not embed credentials.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Local or internal hostnames are not allowed for the Homebox URL.');
  }

  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new Error('Private, loopback, or link-local IP addresses are not allowed.');
    }
  } else {
    let records: Array<{ address: string; family: number }>;
    try {
      records = await dns.lookup(host, { all: true });
    } catch {
      throw new Error(`Could not resolve Homebox host "${host}". Check the server URL.`);
    }
    if (!records.length || records.some((r) => isBlockedIp(r.address))) {
      throw new Error('Homebox host resolves to a restricted private or loopback network.');
    }
  }

  // Strip trailing /api/v1 or trailing slashes if user pasted an API path
  const cleanPath = parsed.pathname.replace(/\/api\/v1\/?$/i, '').replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function normalizeHomeboxToken(rawToken: string): string {
  const trimmed = rawToken.trim();
  if (!trimmed) return '';
  return trimmed.replace(/^Bearer\s+/i, '').trim();
}

function sanitizeSubPath(subPath: string): string {
  const cleaned = subPath.replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('://') || cleaned.includes('\\')) {
    throw new Error('Invalid Homebox API path.');
  }
  return cleaned;
}

async function extractCredentials(req: Request): Promise<{ baseUrl: string; token: string }> {
  const rawUrl = String(req.headers['x-homebox-url'] || '');
  const rawToken = String(req.headers['x-homebox-token'] || '');
  const baseUrl = await validateHomeboxBaseUrl(rawUrl);
  const token = normalizeHomeboxToken(rawToken);
  if (!token) {
    throw new Error('Homebox API Bearer Token is missing. Configure it in Settings.');
  }
  return { baseUrl, token };
}

// ---------------------------------------------------------------------------
// Homebox API Version Compatibility Layer
// Supports both Homebox v0.26+/v0.27+ (Unified /api/v1/entities & /api/v1/tags)
// and legacy Homebox <= v0.25 (/api/v1/items, /api/v1/locations, /api/v1/labels)
// ---------------------------------------------------------------------------

type HomeboxApiMode = 'entities' | 'legacy';

const apiModeCache = new Map<string, { mode: HomeboxApiMode; expiresAt: number }>();
const defaultItemTypeCache = new Map<string, { id: string; expiresAt: number }>();

async function detectHomeboxApiMode(
  baseUrl: string,
  token: string
): Promise<HomeboxApiMode> {
  const cached = apiModeCache.get(baseUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.mode;
  }

  try {
    const probe = await fetch(`${baseUrl}/api/v1/entities?pageSize=1`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });
    const mode: HomeboxApiMode = probe.status !== 404 ? 'entities' : 'legacy';
    apiModeCache.set(baseUrl, { mode, expiresAt: Date.now() + 10 * 60 * 1000 });
    return mode;
  } catch {
    return 'entities';
  }
}

interface CachedEntityType {
  id: string;
  name: string;
  rawName?: string;
  description?: string;
  isLocation?: boolean;
  icon?: string;
  isSystem?: boolean;
}

const entityTypesCache = new Map<
  string,
  { list: CachedEntityType[]; byId: Map<string, CachedEntityType>; expiresAt: number }
>();

function formatEntityTypeName(rawName: unknown): string {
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

function normalizeRawEntityType(raw: Record<string, unknown>): CachedEntityType | null {
  const id = raw.id ? String(raw.id) : '';
  if (!id) return null;
  const rawNameStr = String(raw.name ?? '').trim();
  const rawIsLocation =
    typeof raw.isLocation === 'boolean'
      ? raw.isLocation
      : typeof raw.is_location === 'boolean'
      ? raw.is_location
      : false;
  const isSystem =
    raw.isSystem === true ||
    raw.is_system === true ||
    raw.isGlobal === true ||
    raw.is_global === true ||
    raw.isDefault === true ||
    raw.is_default === true ||
    /^global\./i.test(rawNameStr);
  const entry: CachedEntityType = {
    id,
    name: formatEntityTypeName(rawNameStr),
    ...(rawNameStr ? { rawName: rawNameStr } : {}),
    ...(typeof raw.description === 'string' && raw.description.trim()
      ? { description: raw.description.trim() }
      : {}),
    isLocation: rawIsLocation,
    ...(typeof raw.icon === 'string' && raw.icon.trim()
      ? { icon: raw.icon.trim() }
      : {}),
    ...(isSystem ? { isSystem: true } : {}),
  };
  return entry;
}

async function getEntityTypesCatalog(
  baseUrl: string,
  token: string,
  forceRefresh = false
): Promise<{ list: CachedEntityType[]; byId: Map<string, CachedEntityType> }> {
  const cached = entityTypesCache.get(baseUrl);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return { list: cached.list, byId: cached.byId };
  }

  const list: CachedEntityType[] = [];
  const byId = new Map<string, CachedEntityType>();
  try {
    const res = await homeboxJsonFetch(baseUrl, token, 'entity-types');
    if (res.ok) {
      const rawList = unwrapArrayResponse(res.data);
      for (const raw of rawList) {
        const entry = normalizeRawEntityType(raw);
        if (!entry) continue;
        list.push(entry);
        byId.set(entry.id, entry);
      }
      if (list.length > 0) {
        entityTypesCache.set(baseUrl, {
          list,
          byId,
          expiresAt: Date.now() + 5 * 60 * 1000,
        });
      }
    }
    if (list.length === 0 && cached && cached.list.length > 0) {
      return { list: cached.list, byId: cached.byId };
    }
  } catch {
    if (cached && cached.list.length > 0) {
      return { list: cached.list, byId: cached.byId };
    }
  }
  return { list, byId };
}

async function getDefaultItemEntityTypeId(
  baseUrl: string,
  token: string
): Promise<string | undefined> {
  const cached = defaultItemTypeCache.get(baseUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.id || undefined;
  }

  try {
    const { list } = await getEntityTypesCatalog(baseUrl, token);
    const itemType =
      list.find(
        (t) =>
          t.isLocation === false &&
          t.name.toLowerCase() === 'item'
      ) ||
      list.find((t) => t.isLocation === false && !isToteEntityTypeName(t.name)) ||
      list.find((t) => t.name.toLowerCase().includes('item'));
    const foundId = itemType?.id ? String(itemType.id) : '';
    defaultItemTypeCache.set(baseUrl, {
      id: foundId,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    return foundId || undefined;
  } catch {
    // Optional fallback
  }
  return undefined;
}

function isToteEntityTypeName(name?: string): boolean {
  const lower = (name || '').trim().toLowerCase();
  if (!lower) return false;
  return lower === 'tote' || lower.includes('tote');
}

function isLocationEntityTypeName(name?: string): boolean {
  const lower = (name || '').trim().toLowerCase();
  if (!lower) return false;
  return lower === 'location' || lower.includes('location');
}

function resolveEntityType(
  raw: Record<string, unknown>,
  byId: Map<string, CachedEntityType>
): CachedEntityType | undefined {
  const embedded =
    raw.entityType && typeof raw.entityType === 'object'
      ? (raw.entityType as { id?: string; name?: string; isLocation?: boolean })
      : undefined;
  const id =
    (typeof raw.entityTypeId === 'string' && raw.entityTypeId) ||
    (embedded?.id ? String(embedded.id) : '');
  const catalogMatch = id ? byId.get(id) : undefined;
  const embeddedName = formatEntityTypeName(embedded?.name);
  if (catalogMatch) {
    return {
      id: catalogMatch.id,
      name: embeddedName || catalogMatch.name,
      isLocation:
        typeof embedded?.isLocation === 'boolean'
          ? embedded.isLocation
          : catalogMatch.isLocation,
    };
  }
  if (embedded && (embedded.id || embeddedName)) {
    return {
      id: String(embedded.id || ''),
      name: embeddedName,
      isLocation: typeof embedded.isLocation === 'boolean' ? embedded.isLocation : undefined,
    };
  }
  if (typeof raw.type === 'string' && raw.type) {
    return { id: '', name: formatEntityTypeName(raw.type) };
  }
  return undefined;
}

function isContainerOrToteEntity(
  raw: Record<string, unknown>,
  byId: Map<string, CachedEntityType>
): boolean {
  const et = resolveEntityType(raw, byId);
  const etName = (et?.name || '').trim().toLowerCase();
  if (etName === 'item') return false;
  if (isToteEntityTypeName(etName) || isLocationEntityTypeName(etName)) return true;
  if (raw.isLocation === true || et?.isLocation === true) return true;
  return false;
}

function isToteEntity(
  raw: Record<string, unknown>,
  byId: Map<string, CachedEntityType>
): boolean {
  const et = resolveEntityType(raw, byId);
  return isToteEntityTypeName(et?.name);
}

/**
 * Normalizes a Homebox entity (v0.26+/v0.27+) or legacy item so the frontend
 * always receives consistent `location`, `labels`, and `entityType` fields while
 * preserving all original fields.
 */
function normalizeEntityToItem(
  raw: unknown,
  entityTypesById?: Map<string, CachedEntityType>
): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };

  if (!obj.location && obj.parent && typeof obj.parent === 'object') {
    obj.location = obj.parent;
  }
  if (!obj.parent && obj.location && typeof obj.location === 'object') {
    obj.parent = obj.location;
  }
  if (!obj.labels && Array.isArray(obj.tags)) {
    obj.labels = obj.tags;
  }
  if (!obj.tags && Array.isArray(obj.labels)) {
    obj.tags = obj.labels;
  }
  if (!obj.entityTypeId && obj.entityType && typeof obj.entityType === 'object') {
    const etId = (obj.entityType as { id?: string }).id;
    if (etId) obj.entityTypeId = etId;
  }
  if (entityTypesById) {
    const resolved = resolveEntityType(obj, entityTypesById);
    if (resolved) {
      obj.entityType = resolved;
      if (resolved.id && !obj.entityTypeId) obj.entityTypeId = resolved.id;
      if (resolved.name && !obj.entityTypeName) obj.entityTypeName = resolved.name;
      if (typeof resolved.isLocation === 'boolean' && obj.isLocation === undefined) {
        obj.isLocation = resolved.isLocation;
      }
    }
  }
  if (!obj.thumbnailId && obj.imageId) {
    obj.thumbnailId = obj.imageId;
  }
  return obj;
}

function normalizeItemsPage(
  raw: unknown,
  entityTypesById?: Map<string, CachedEntityType>,
  excludeContainers = false
): { items: Array<Record<string, unknown>>; total: number; page?: number; pageSize?: number } {
  let rawItems: unknown[] = [];
  let pageMeta: Record<string, unknown> = {};

  if (Array.isArray(raw)) {
    rawItems = raw;
  } else if (raw && typeof raw === 'object') {
    pageMeta = { ...(raw as Record<string, unknown>) };
    if (Array.isArray(pageMeta.items)) {
      rawItems = pageMeta.items;
    } else if (Array.isArray(pageMeta.entities)) {
      rawItems = pageMeta.entities;
    }
  }

  const normalized = rawItems.map((entry) =>
    normalizeEntityToItem(entry, entityTypesById)
  ) as Array<Record<string, unknown>>;

  const filtered =
    excludeContainers && entityTypesById
      ? normalized.filter((entry) => !isContainerOrToteEntity(entry, entityTypesById))
      : normalized;

  const removedCount = normalized.length - filtered.length;
  const rawTotal = typeof pageMeta.total === 'number' ? pageMeta.total : filtered.length;
  const adjustedTotal =
    excludeContainers && removedCount > 0
      ? Math.max(filtered.length, rawTotal - removedCount)
      : rawTotal;

  return {
    ...pageMeta,
    items: filtered,
    total: adjustedTotal,
  };
}

function matchesPartialItemId(item: Record<string, unknown>, rawQuery: string): boolean {
  const cleaned = rawQuery.trim().replace(/^#/, '').trim().toLowerCase();
  if (!cleaned) return false;

  const assetId = String(item.assetId ?? '').trim().toLowerCase();
  const isUnassignedPlaceholder = assetId === '000-000' || assetId === '0';

  if (assetId && (!isUnassignedPlaceholder || cleaned === assetId)) {
    // Direct case-insensitive substring match (e.g., "200" matches "000-200")
    if (assetId.includes(cleaned)) return true;

    // Treat spaces as hyphens (e.g., "000 200" matches "000-200")
    const hyphenated = cleaned.replace(/\s+/g, '-');
    if (hyphenated !== cleaned && assetId.includes(hyphenated)) return true;

    // Match compact separator-stripped IDs when query is 4+ chars (e.g., "000200" matches "000-200")
    const compactQuery = cleaned.replace(/[-_\s]/g, '');
    const compactAsset = assetId.replace(/[-_\s]/g, '');
    if (compactQuery.length >= 4 && compactAsset.includes(compactQuery)) return true;
  }

  // Allow partial UUID match for 4+ char queries
  if (cleaned.length >= 4) {
    const itemId = String(item.id ?? '').trim().toLowerCase();
    if (itemId && itemId.includes(cleaned)) return true;
  }

  return false;
}

function mergePartialIdMatches(
  primaryItems: Array<Record<string, unknown>>,
  candidateItems: Array<Record<string, unknown>>,
  rawQuery: string
): Array<Record<string, unknown>> {
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of primaryItems) {
    const id = item.id ? String(item.id) : '';
    if (id) byId.set(id, item);
  }
  for (const item of candidateItems) {
    const id = item.id ? String(item.id) : '';
    if (!id || byId.has(id)) continue;
    if (matchesPartialItemId(item, rawQuery)) {
      byId.set(id, item);
    }
  }
  return Array.from(byId.values());
}

async function fetchUnfilteredItemsForIdMatch(
  baseUrl: string,
  token: string,
  endpoint: 'entities' | 'items',
  sourceParams: URLSearchParams,
  entityTypesById?: Map<string, CachedEntityType>,
  excludeContainers = false
): Promise<Array<Record<string, unknown>>> {
  const pageSize = 500;
  const maxPages = 4;

  const buildPageParams = (pageNum: number) => {
    const p = new URLSearchParams(sourceParams);
    p.delete('q');
    p.set('page', String(pageNum));
    p.set('pageSize', String(pageSize));
    return p.toString();
  };

  try {
    const firstRes = await homeboxJsonFetch(
      baseUrl,
      token,
      `${endpoint}?${buildPageParams(1)}`
    );
    if (!firstRes.ok) return [];

    const firstPage = normalizeItemsPage(firstRes.data, entityTypesById, excludeContainers);
    const collected = [...firstPage.items];
    const total = firstPage.total;

    if (total > pageSize) {
      const totalPages = Math.min(maxPages, Math.ceil(total / pageSize));
      const extraPromises: Array<Promise<Array<Record<string, unknown>>>> = [];
      for (let page = 2; page <= totalPages; page++) {
        extraPromises.push(
          homeboxJsonFetch(baseUrl, token, `${endpoint}?${buildPageParams(page)}`)
            .then((r) =>
              r.ok ? normalizeItemsPage(r.data, entityTypesById, excludeContainers).items : []
            )
            .catch(() => [])
        );
      }
      const extraPages = await Promise.all(extraPromises);
      for (const pageItems of extraPages) {
        collected.push(...pageItems);
      }
    }

    return collected;
  } catch {
    return [];
  }
}

function unwrapArrayResponse(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>;
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.items)) return obj.items as Array<Record<string, unknown>>;
    if (Array.isArray(obj.entities)) return obj.entities as Array<Record<string, unknown>>;
    if (Array.isArray(obj.entityTypes)) return obj.entityTypes as Array<Record<string, unknown>>;
    if (Array.isArray(obj.data)) return obj.data as Array<Record<string, unknown>>;
  }
  return [];
}

const attachmentSizeCache = new Map<string, { sizeBytes: number; expiresAt: number }>();
const ATTACHMENT_SIZE_TTL_MS = 30 * 60 * 1000;

function parsePositiveInt(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return Math.round(val);
  }
  if (typeof val === 'string' && val.trim()) {
    const parsed = Number.parseInt(val.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function extractInlineAttachmentSize(att: Record<string, unknown>): number | undefined {
  const doc =
    att.document && typeof att.document === 'object'
      ? (att.document as Record<string, unknown>)
      : undefined;

  return (
    parsePositiveInt(att.sizeBytes) ??
    parsePositiveInt(att.size) ??
    parsePositiveInt(att.fileSize) ??
    parsePositiveInt(att.file_size) ??
    parsePositiveInt(att.size_bytes) ??
    parsePositiveInt(att.bytes) ??
    parsePositiveInt(att.length) ??
    parsePositiveInt(doc?.sizeBytes) ??
    parsePositiveInt(doc?.size) ??
    parsePositiveInt(doc?.fileSize) ??
    parsePositiveInt(doc?.file_size) ??
    parsePositiveInt(doc?.bytes)
  );
}

function parseContentRangeTotal(header: string | null): number | undefined {
  if (!header) return undefined;
  // Matches e.g. "bytes 0-0/245812" or "bytes */245812"
  const match = header.match(/\/(\d+)\s*$/);
  if (!match) return undefined;
  return parsePositiveInt(match[1]);
}

function cacheAttachmentSize(cacheKey: string, sizeBytes: number) {
  if (sizeBytes > 0) {
    attachmentSizeCache.set(cacheKey, {
      sizeBytes,
      expiresAt: Date.now() + ATTACHMENT_SIZE_TTL_MS,
    });
  }
}

async function probeAttachmentSize(
  baseUrl: string,
  token: string,
  resource: string,
  itemId: string,
  attId: string
): Promise<number | undefined> {
  const cacheKey = `${baseUrl}|${itemId}|${attId}`;
  const cached = attachmentSizeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.sizeBytes;
  }

  const url = `${baseUrl}/api/v1/${resource}/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attId)}`;

  // 1. Try GET with Range: bytes=0-0 (Homebox Go chi router serves GET, not HEAD).
  //    Supports both 206 Partial Content (Content-Range total) and 200 OK (Content-Length or body length).
  try {
    const rangeRes = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Range: 'bytes=0-0',
        'Accept-Encoding': 'identity',
      },
      signal: AbortSignal.timeout(8000),
    });

    const totalFromRange = parseContentRangeTotal(rangeRes.headers.get('content-range'));
    if (totalFromRange) {
      void rangeRes.body?.cancel().catch(() => undefined);
      cacheAttachmentSize(cacheKey, totalFromRange);
      return totalFromRange;
    }

    if (rangeRes.status === 200) {
      const cl = parsePositiveInt(rangeRes.headers.get('content-length'));
      if (cl) {
        void rangeRes.body?.cancel().catch(() => undefined);
        cacheAttachmentSize(cacheKey, cl);
        return cl;
      }
      // Chunked 200 OK without Content-Length: read exact byte length
      const buf = await rangeRes.arrayBuffer();
      if (buf.byteLength > 0) {
        cacheAttachmentSize(cacheKey, buf.byteLength);
        return buf.byteLength;
      }
    } else {
      void rangeRes.body?.cancel().catch(() => undefined);
    }
  } catch {
    // Fall through to plain GET
  }

  // 2. Fallback: plain GET (for servers/proxies that reject Range headers)
  try {
    const getRes = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Accept-Encoding': 'identity',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (getRes.ok) {
      const cl = parsePositiveInt(getRes.headers.get('content-length'));
      if (cl) {
        void getRes.body?.cancel().catch(() => undefined);
        cacheAttachmentSize(cacheKey, cl);
        return cl;
      }
      const buf = await getRes.arrayBuffer();
      if (buf.byteLength > 0) {
        cacheAttachmentSize(cacheKey, buf.byteLength);
        return buf.byteLength;
      }
    } else {
      void getRes.body?.cancel().catch(() => undefined);
    }
  } catch {
    // Non-fatal
  }

  return undefined;
}

async function enrichItemAttachmentsWithSizes(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode,
  itemObj: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const itemId = itemObj.id ? String(itemObj.id) : '';
  const attachments = Array.isArray(itemObj.attachments)
    ? (itemObj.attachments as Array<Record<string, unknown>>)
    : [];
  if (!itemId || attachments.length === 0) return itemObj;

  const resource = mode === 'entities' ? 'entities' : 'items';
  const enriched = await Promise.all(
    attachments.map(async (att, index) => {
      const existingSize = extractInlineAttachmentSize(att);
      if (existingSize !== undefined) {
        return { ...att, sizeBytes: existingSize };
      }

      const attId = att.id ? String(att.id) : '';
      if (!attId || index >= 16) return att;

      const probed = await probeAttachmentSize(baseUrl, token, resource, itemId, attId);
      if (probed !== undefined && probed > 0) {
        return { ...att, sizeBytes: probed };
      }
      return att;
    })
  );

  return { ...itemObj, attachments: enriched };
}

async function fetchAllEntitiesByQuery(
  baseUrl: string,
  token: string,
  baseQuery: string,
  maxPages = 5
): Promise<Array<Record<string, unknown>>> {
  const results: Array<Record<string, unknown>> = [];
  const seenIds = new Set<string>();
  const pageSize = 500;

  for (let page = 1; page <= maxPages; page++) {
    const sep = baseQuery.includes('?') ? '&' : '?';
    const res = await homeboxJsonFetch(
      baseUrl,
      token,
      `${baseQuery}${sep}page=${page}&pageSize=${pageSize}`
    );
    if (!res.ok) break;
    const batch = unwrapArrayResponse(res.data);
    let added = 0;
    for (const ent of batch) {
      const id = ent.id ? String(ent.id) : '';
      if (id && !seenIds.has(id)) {
        seenIds.add(id);
        results.push(ent);
        added++;
      }
    }
    const rawTotal =
      res.data && typeof res.data === 'object' && !Array.isArray(res.data)
        ? (res.data as { total?: unknown }).total
        : undefined;
    const total = typeof rawTotal === 'number' ? rawTotal : undefined;
    if (batch.length < pageSize || added === 0) break;
    if (total !== undefined && results.length >= total) break;
  }

  return results;
}

async function enrichLocationsAndTree(
  baseUrl: string,
  token: string,
  rawTree: Array<Record<string, unknown>>
): Promise<Array<Record<string, unknown>>> {
  const { list: entityTypes, byId: entityTypesById } = await getEntityTypesCatalog(
    baseUrl,
    token
  );

  // Fetch all flat location entities (including custom location types like Tote, Shelf, etc.)
  // plus any non-isLocation Tote entity types so every tree node carries accurate metadata
  // and no sub-location or tote is omitted from the tree.
  const flatById = new Map<string, Record<string, unknown>>();

  const queries: Promise<void>[] = [
    fetchAllEntitiesByQuery(baseUrl, token, 'entities?isLocation=true')
      .then((list) => {
        for (const ent of list) {
          const id = ent.id ? String(ent.id) : '';
          if (id) flatById.set(id, ent);
        }
      })
      .catch(() => undefined),
  ];

  // If Homebox has Tote entity type(s) with isLocation !== true, also query them
  // so Totes appear in the tree, ancestor paths, and recursive item queries.
  const nonLocationToteTypes = entityTypes.filter(
    (t) => isToteEntityTypeName(t.name) && t.isLocation !== true
  );
  for (const toteType of nonLocationToteTypes) {
    queries.push(
      fetchAllEntitiesByQuery(
        baseUrl,
        token,
        `entities?entityTypeIds=${encodeURIComponent(toteType.id)}`
      )
        .then((list) => {
          for (const ent of list) {
            const id = ent.id ? String(ent.id) : '';
            if (id && !flatById.has(id)) {
              flatById.set(id, ent);
            }
          }
        })
        .catch(() => undefined)
    );
  }

  await Promise.all(queries);

  const treeNodeById = new Map<string, Record<string, unknown>>();

  const enrichNode = (node: Record<string, unknown>): Record<string, unknown> => {
    const id = node.id ? String(node.id) : '';
    const flatMatch = id ? flatById.get(id) : undefined;
    const mergedSource: Record<string, unknown> = { ...(flatMatch || {}) };
    for (const [k, v] of Object.entries(node)) {
      if (v !== null && v !== undefined && v !== '') {
        mergedSource[k] = v;
      }
    }
    const resolvedType = resolveEntityType(mergedSource, entityTypesById);

    const childrenRaw = Array.isArray(node.children)
      ? (node.children as Array<Record<string, unknown>>)
      : [];
    const enrichedChildren = childrenRaw.map(enrichNode);

    const out: Record<string, unknown> = {
      ...node,
      assetId:
        (typeof node.assetId === 'string' && node.assetId) ||
        (typeof flatMatch?.assetId === 'string' && flatMatch.assetId) ||
        '',
      description: node.description ?? flatMatch?.description ?? '',
      entityType: resolvedType ?? node.entityType ?? flatMatch?.entityType,
      entityTypeId: resolvedType?.id || node.entityTypeId || flatMatch?.entityTypeId,
      entityTypeName: resolvedType?.name || node.entityTypeName || node.type,
      isLocation:
        typeof mergedSource.isLocation === 'boolean'
          ? mergedSource.isLocation
          : resolvedType?.isLocation,
      children: enrichedChildren,
    };

    if (id) treeNodeById.set(id, out);
    return out;
  };

  const enrichedRoots = rawTree.map(enrichNode);

  // Two-pass attach: ensure ANY location or tote entity returned by the flat API
  // that was omitted from Homebox's entities/tree is still attached under its parent.
  const missingEntries: Array<{
    node: Record<string, unknown>;
    parentId: string;
  }> = [];

  for (const [id, ent] of flatById.entries()) {
    if (!id || treeNodeById.has(id)) continue;
    const resolvedType = resolveEntityType(ent, entityTypesById);
    const parentObj = (ent.parent || ent.location) as { id?: string } | null | undefined;
    const parentId =
      (typeof ent.parentId === 'string' && ent.parentId) || parentObj?.id || '';

    const newNode: Record<string, unknown> = {
      id,
      name: String(ent.name || resolvedType?.name || 'Location'),
      assetId: typeof ent.assetId === 'string' ? ent.assetId : '',
      description: ent.description ? String(ent.description) : '',
      type: resolvedType?.name || (typeof ent.type === 'string' ? ent.type : 'Location'),
      entityType: resolvedType,
      entityTypeId: resolvedType?.id || ent.entityTypeId,
      entityTypeName: resolvedType?.name || 'Location',
      isLocation:
        typeof ent.isLocation === 'boolean'
          ? ent.isLocation
          : resolvedType?.isLocation,
      children: [],
    };
    treeNodeById.set(id, newNode);
    missingEntries.push({ node: newNode, parentId });
  }

  for (const { node, parentId } of missingEntries) {
    const parentNode = parentId && parentId !== node.id ? treeNodeById.get(parentId) : undefined;
    if (parentNode && Array.isArray(parentNode.children)) {
      (parentNode.children as Array<Record<string, unknown>>).push(node);
    } else {
      enrichedRoots.push(node);
    }
  }

  return enrichedRoots;
}

interface HomeboxFetchResult {
  ok: boolean;
  status: number;
  data: unknown;
  rawText?: string;
}

async function homeboxJsonFetch(
  baseUrl: string,
  token: string,
  apiPath: string,
  init: { method?: string; body?: unknown } = {}
): Promise<HomeboxFetchResult> {
  const safePath = sanitizeSubPath(apiPath);
  const url = `${baseUrl}/api/v1/${safePath}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };
  let body: string | undefined;
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.body);
  }

  const response = await fetch(url, {
    method: init.method || 'GET',
    headers,
    body,
    signal: AbortSignal.timeout(15000),
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }

  return {
    ok: response.ok,
    status: response.status,
    data: parsed,
    rawText: text,
  };
}

function buildEntityCreateBody(
  body: Record<string, unknown>,
  defaultEntityTypeId?: string
): Record<string, unknown> {
  const parentId =
    (body.parentId ? String(body.parentId) : '') ||
    (body.locationId ? String(body.locationId) : '');
  const tagIds = Array.isArray(body.tagIds)
    ? body.tagIds
    : Array.isArray(body.labelIds)
    ? body.labelIds
    : [];

  const isLocation = body.isLocation === true;
  const out: Record<string, unknown> = {
    name: body.name,
    description: body.description ?? '',
  };
  if (!isLocation) {
    out.quantity = typeof body.quantity === 'number' ? body.quantity : 1;
  }
  if (body.assetId !== undefined && String(body.assetId).trim() !== '') {
    out.assetId = String(body.assetId).trim();
  }
  if (!isLocation) {
    if (body.manufacturer !== undefined && String(body.manufacturer).trim() !== '') {
      out.manufacturer = String(body.manufacturer).trim();
    }
    if (body.modelNumber !== undefined && String(body.modelNumber).trim() !== '') {
      out.modelNumber = String(body.modelNumber).trim();
    }
    if (body.serialNumber !== undefined && String(body.serialNumber).trim() !== '') {
      out.serialNumber = String(body.serialNumber).trim();
    }
  }
  if (parentId) out.parentId = parentId;
  if (tagIds.length > 0) out.tagIds = tagIds;
  const entityTypeId = body.entityTypeId
    ? String(body.entityTypeId)
    : defaultEntityTypeId;
  if (entityTypeId) out.entityTypeId = entityTypeId;
  return out;
}

function buildEntityUpdateBody(body: Record<string, unknown>): Record<string, unknown> {
  const existingParent = body.parent as { id?: string } | null | undefined;
  const existingLoc = body.location as { id?: string } | null | undefined;
  const rawParentId =
    body.parentId !== undefined
      ? body.parentId
      : body.locationId !== undefined
      ? body.locationId
      : existingParent?.id ?? existingLoc?.id ?? null;

  const parentId =
    typeof rawParentId === 'string' && rawParentId.trim() !== ''
      ? rawParentId.trim()
      : null;

  const rawTagIds = Array.isArray(body.tagIds)
    ? body.tagIds
    : Array.isArray(body.labelIds)
    ? body.labelIds
    : Array.isArray(body.tags)
    ? (body.tags as Array<{ id?: string }>).map((t) => t.id).filter(Boolean)
    : Array.isArray(body.labels)
    ? (body.labels as Array<{ id?: string }>).map((l) => l.id).filter(Boolean)
    : [];

  const entityTypeId =
    (body.entityTypeId ? String(body.entityTypeId) : undefined) ||
    (body.entityType && typeof body.entityType === 'object'
      ? (body.entityType as { id?: string }).id
      : undefined);

  const out: Record<string, unknown> = {
    id: body.id,
    name: body.name,
    description: body.description ?? '',
    quantity: typeof body.quantity === 'number' ? body.quantity : 1,
    parentId,
    tagIds: rawTagIds,
    notes: body.notes ?? '',
    assetId: body.assetId ?? '',
    insured: Boolean(body.insured),
    archived: Boolean(body.archived),
    serialNumber: body.serialNumber ?? '',
    modelNumber: body.modelNumber ?? '',
    manufacturer: body.manufacturer ?? '',
    purchaseFrom: body.purchaseFrom ?? '',
    purchasePrice: body.purchasePrice ?? 0,
    purchaseTime: body.purchaseTime ?? undefined,
    warrantyExpires: body.warrantyExpires ?? undefined,
    warrantyDetails: body.warrantyDetails ?? '',
    lifetimeWarranty: Boolean(body.lifetimeWarranty),
    soldTo: body.soldTo ?? '',
    soldPrice: body.soldPrice ?? 0,
    soldNotes: body.soldNotes ?? '',
    soldTime: body.soldTime ?? undefined,
    syncChildItemsLocations: Boolean(body.syncChildItemsLocations),
    fields: Array.isArray(body.fields) ? body.fields : [],
  };

  if (entityTypeId) out.entityTypeId = entityTypeId;
  if (body.isLocation !== undefined) out.isLocation = body.isLocation;
  return out;
}

function buildMergedItemUpdatePayload(
  fullItem: Record<string, unknown>,
  patch: {
    name?: string;
    description?: string;
    quantity?: number;
    locationId?: string;
    labelIds?: string[];
    notes?: string;
  },
  mode: HomeboxApiMode
): Record<string, unknown> {
  const existingLoc = (fullItem.location || fullItem.parent) as
    | { id?: string }
    | null
    | undefined;
  const existingLabels = Array.isArray(fullItem.labels)
    ? (fullItem.labels as Array<{ id?: string }>).map((l) => l.id).filter(Boolean)
    : Array.isArray(fullItem.tags)
    ? (fullItem.tags as Array<{ id?: string }>).map((t) => t.id).filter(Boolean)
    : [];

  const resolvedLocationId =
    patch.locationId !== undefined
      ? patch.locationId
      : (existingLoc?.id ??
        (typeof fullItem.parentId === 'string' ? fullItem.parentId : '') ??
        (typeof fullItem.locationId === 'string' ? fullItem.locationId : ''));
  const resolvedLabelIds = patch.labelIds !== undefined ? patch.labelIds : existingLabels;

  const base: Record<string, unknown> = {
    ...fullItem,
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
    assetId: fullItem.assetId ?? '',
    insured: Boolean(fullItem.insured),
    archived: Boolean(fullItem.archived),
    serialNumber: fullItem.serialNumber ?? '',
    modelNumber: fullItem.modelNumber ?? '',
    manufacturer: fullItem.manufacturer ?? '',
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

  return mode === 'entities' ? buildEntityUpdateBody(base) : base;
}

// High-level mode-aware Homebox operations used by Voice Assistant
function flattenLocationTreeToSimple(
  nodes: Array<Record<string, unknown>>,
  ancestors: string[] = [],
  ancestorIds: string[] = [],
  out: Map<string, SimpleLocation> = new Map()
): SimpleLocation[] {
  for (const raw of nodes) {
    const id = raw?.id ? String(raw.id) : '';
    const name = raw?.name ? String(raw.name).trim() : '';
    if (!id || !name) continue;
    const assetId = raw.assetId ? String(raw.assetId).trim() : undefined;
    const description = raw.description ? String(raw.description) : undefined;
    const trail = [...ancestors, name];
    const existing = out.get(id);
    if (!existing || ancestors.length > (existing.parentLocations?.length ?? 0)) {
      out.set(id, {
        id,
        name,
        assetId: assetId || existing?.assetId,
        description,
        parentId: ancestorIds.length > 0 ? ancestorIds[ancestorIds.length - 1] : undefined,
        ancestorIds: [...ancestorIds],
        parentLocations: [...ancestors],
        fullPath: trail.join(' > '),
      });
    }
    const children = Array.isArray(raw.children)
      ? (raw.children as Array<Record<string, unknown>>)
      : [];
    if (children.length > 0) {
      flattenLocationTreeToSimple(children, trail, [...ancestorIds, id], out);
    }
  }
  return Array.from(out.values());
}

async function fetchHomeboxLocations(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode
): Promise<SimpleLocation[]> {
  try {
    const treePath = mode === 'entities' ? 'entities/tree' : 'locations/tree';
    const treeRes = await homeboxJsonFetch(baseUrl, token, treePath);
    if (treeRes.ok) {
      const rawTree = unwrapArrayResponse(treeRes.data);
      const tree =
        mode === 'entities'
          ? await enrichLocationsAndTree(baseUrl, token, rawTree)
          : rawTree;
      const flattened = flattenLocationTreeToSimple(tree);
      if (flattened.length > 0) {
        return flattened;
      }
    }
  } catch {
    // Fall back to flat location list below
  }

  const pathStr =
    mode === 'entities' ? 'entities?isLocation=true&pageSize=500' : 'locations';
  const res = await homeboxJsonFetch(baseUrl, token, pathStr);
  if (!res.ok) return [];
  return unwrapArrayResponse(res.data).map((l) => {
    const name = String(l.name || '');
    return {
      id: String(l.id || ''),
      name,
      assetId: l.assetId ? String(l.assetId).trim() : undefined,
      description: l.description ? String(l.description) : undefined,
      parentLocations: [],
      fullPath: name,
    };
  });
}

interface SimpleTag {
  id: string;
  name: string;
  description?: string;
  parentTag?: string;
  fullPath?: string;
}

function flattenTagTreeToSimple(
  nodes: Array<Record<string, unknown>>,
  ancestors: string[] = [],
  out: Map<string, SimpleTag> = new Map()
): SimpleTag[] {
  for (const raw of nodes) {
    const id = raw?.id ? String(raw.id) : '';
    const name = raw?.name ? String(raw.name).trim() : '';
    if (!id || !name) continue;
    const description = raw.description ? String(raw.description) : undefined;
    const trail = [...ancestors, name];
    const existing = out.get(id);
    if (!existing || trail.length > (existing.fullPath?.split(' > ').length ?? 0)) {
      out.set(id, {
        id,
        name,
        description,
        parentTag: ancestors.length > 0 ? ancestors[ancestors.length - 1] : undefined,
        fullPath: trail.join(' > '),
      });
    }
    const children = Array.isArray(raw.children)
      ? (raw.children as Array<Record<string, unknown>>)
      : [];
    if (children.length > 0) {
      flattenTagTreeToSimple(children, trail, out);
    }
  }
  return Array.from(out.values());
}

async function fetchHomeboxTags(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode
): Promise<SimpleTag[]> {
  if (mode === 'entities') {
    try {
      const treeRes = await homeboxJsonFetch(baseUrl, token, 'tags/tree');
      if (treeRes.ok) {
        const rawTree = unwrapArrayResponse(treeRes.data);
        const flattened = flattenTagTreeToSimple(rawTree);
        if (flattened.length > 0) return flattened;
      }
    } catch {
      // Fall back to flat tags list
    }
  }

  const tagPath = mode === 'entities' ? 'tags' : 'labels';
  try {
    const res = await homeboxJsonFetch(baseUrl, token, tagPath);
    if (!res.ok) return [];
    const list = unwrapArrayResponse(res.data);
    return flattenTagTreeToSimple(list);
  } catch {
    return [];
  }
}

function matchTagByNameOrId(tags: SimpleTag[], input?: string): SimpleTag | null {
  if (!input || !input.trim()) return null;
  const query = input.trim().toLowerCase();

  const byId = tags.find((t) => t.id.toLowerCase() === query);
  if (byId) return byId;

  const exact = tags.find((t) => t.name.trim().toLowerCase() === query);
  if (exact) return exact;

  const exactPath = tags.find(
    (t) => t.fullPath && t.fullPath.trim().toLowerCase() === query
  );
  if (exactPath) return exactPath;

  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const qNorm = norm(query);
  if (!qNorm) return null;

  const normExact = tags.find((t) => norm(t.name) === qNorm);
  if (normExact) return normExact;

  const normPathExact = tags.find((t) => t.fullPath && norm(t.fullPath) === qNorm);
  if (normPathExact) return normPathExact;

  // Partial matches: prefer shortest name containing the query
  const partialMatches = tags.filter((t) => {
    const tNorm = norm(t.name);
    return tNorm.includes(qNorm) || (qNorm.length >= 3 && qNorm.includes(tNorm));
  });
  if (partialMatches.length > 0) {
    partialMatches.sort((a, b) => a.name.length - b.name.length);
    return partialMatches[0];
  }

  return null;
}

function parseTagInputList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .flatMap((v) => String(v || '').split(','))
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

async function ensureTagsExistInHomebox(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode,
  createTagNames: string[]
): Promise<string[]> {
  const cleaned = Array.from(
    new Set(createTagNames.map((n) => String(n || '').trim()).filter(Boolean))
  );
  if (cleaned.length === 0) return [];

  const liveTags = await fetchHomeboxTags(baseUrl, token, mode);
  const createdIds: string[] = [];
  const tagResource = mode === 'entities' ? 'tags' : 'labels';

  for (const name of cleaned) {
    const existing = matchTagByNameOrId(liveTags, name);
    if (existing) {
      createdIds.push(existing.id);
      continue;
    }

    const createRes = await homeboxJsonFetch(baseUrl, token, tagResource, {
      method: 'POST',
      body: { name, description: '' },
    });
    if (createRes.ok && createRes.data && typeof createRes.data === 'object') {
      const id = String((createRes.data as { id?: unknown }).id || '').trim();
      if (id) {
        createdIds.push(id);
        liveTags.push({ id, name, fullPath: name });
      }
    }
  }

  return createdIds;
}

async function ensureLocationsWithHierarchy(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode,
  rawLocations: unknown
): Promise<SimpleLocation[]> {
  const incoming: SimpleLocation[] = Array.isArray(rawLocations)
    ? (rawLocations as Array<Record<string, unknown>>)
        .map((l) => {
          const id = l?.id ? String(l.id) : '';
          const name = l?.name ? String(l.name) : '';
          if (!id || !name) return null;
          const parentLocations = Array.isArray(l.parentLocations)
            ? l.parentLocations.map((p) => String(p || '').trim()).filter(Boolean)
            : undefined;
          const fullPath =
            typeof l.fullPath === 'string' && l.fullPath.trim()
              ? l.fullPath.trim()
              : undefined;
          return {
            id,
            name,
            description: l.description ? String(l.description) : undefined,
            parentLocations,
            fullPath,
          } as SimpleLocation;
        })
        .filter((l): l is SimpleLocation => Boolean(l))
    : [];

  if (incoming.length === 0) {
    return fetchHomeboxLocations(baseUrl, token, mode);
  }

  // If the client already sent hierarchy metadata (fullPath/parentLocations), use it directly.
  const hasHierarchyMetadata = incoming.some(
    (l) => typeof l.fullPath === 'string' || Array.isArray(l.parentLocations)
  );
  if (hasHierarchyMetadata) {
    return incoming.map((l) => {
      const parents = Array.isArray(l.parentLocations) ? l.parentLocations : [];
      return {
        ...l,
        parentLocations: parents,
        fullPath: l.fullPath || [...parents, l.name].join(' > '),
      };
    });
  }

  // Fallback for clients that sent flat locations without parent hierarchy:
  // enrich from Homebox's tree endpoint so parentLocations & fullPath are always available.
  const fetched = await fetchHomeboxLocations(baseUrl, token, mode);
  if (fetched.length === 0) return incoming;

  const byId = new Map<string, SimpleLocation>();
  for (const loc of fetched) {
    byId.set(loc.id, loc);
  }
  for (const loc of incoming) {
    if (!byId.has(loc.id)) {
      byId.set(loc.id, {
        ...loc,
        parentLocations: [],
        fullPath: loc.name,
      });
    }
  }
  return Array.from(byId.values());
}

async function searchHomeboxItems(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode,
  opts: { q?: string; locationId?: string; pageSize?: number }
): Promise<Array<Record<string, unknown>>> {
  const params = new URLSearchParams();
  if (opts.q?.trim()) params.set('q', opts.q.trim());
  if (opts.locationId) {
    params.set(mode === 'entities' ? 'parentIds' : 'locations', opts.locationId);
  }
  params.set('pageSize', String(opts.pageSize ?? 25));

  const endpoint = mode === 'entities' ? 'entities' : 'items';
  const res = await homeboxJsonFetch(baseUrl, token, `${endpoint}?${params.toString()}`);
  if (!res.ok) return [];
  const normalized = normalizeItemsPage(res.data) as {
    items?: Array<Record<string, unknown>>;
  };
  return Array.isArray(normalized?.items) ? normalized.items : [];
}

async function fetchHomeboxItemById(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode,
  itemId: string
): Promise<HomeboxFetchResult> {
  const endpoint = mode === 'entities' ? 'entities' : 'items';
  const res = await homeboxJsonFetch(
    baseUrl,
    token,
    `${endpoint}/${encodeURIComponent(itemId)}`
  );
  if (res.ok) {
    res.data = normalizeEntityToItem(res.data);
  }
  return res;
}

// ---------------------------------------------------------------------------
// Homebox QR Resolution & Candidate Photo Fetching for Visual Recognition
// ---------------------------------------------------------------------------

interface ServerQrResolution {
  qrMatch: {
    kind: 'item' | 'location';
    id: string;
    name: string;
    rawCode: string;
  };
  items: Array<Record<string, unknown>>;
  contextText: string;
}

const SERVER_UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface ExtractedQrIdentifiers {
  uuid: string;
  assetId: string;
}

function normalizeQrAssetCode(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:asset:|hbox:|id:|#+)/i, '')
    .replace(/[\u2010-\u2015\u2212-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Extracts entity UUID and/or Asset ID from any Homebox QR code or URL without
 * assuming whether the entity is currently an Item or a Location.
 */
function extractQrIdentifiers(rawCode: string): ExtractedQrIdentifiers {
  const raw = rawCode.trim();
  if (!raw) return { uuid: '', assetId: '' };

  const uuidMatch = raw.match(SERVER_UUID_RE);
  const uuid = uuidMatch ? uuidMatch[0] : '';
  let assetId = '';

  try {
    const url = new URL(raw);
    const segments = url.pathname
      .split('/')
      .map((s) => {
        try {
          return decodeURIComponent(s).trim();
        } catch {
          return s.trim();
        }
      })
      .filter(Boolean);

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i].toLowerCase();
      const next = segments[i + 1] || '';
      if (!next || SERVER_UUID_RE.test(next)) continue;
      if (
        seg === 'a' ||
        seg === 'asset' ||
        seg === 'assets' ||
        seg === 'l' ||
        seg === 'item' ||
        seg === 'items' ||
        seg === 'location' ||
        seg === 'locations' ||
        seg === 'entity' ||
        seg === 'entities'
      ) {
        assetId = normalizeQrAssetCode(next);
        break;
      }
    }

    if (!assetId) {
      const qAsset =
        url.searchParams.get('assetId') ||
        url.searchParams.get('asset_id') ||
        url.searchParams.get('asset') ||
        url.searchParams.get('id');
      if (qAsset && qAsset.trim() && !SERVER_UUID_RE.test(qAsset.trim())) {
        assetId = normalizeQrAssetCode(qAsset);
      }
    }

    if (!assetId && !uuid && segments.length > 0) {
      const last = segments[segments.length - 1];
      if (last && !SERVER_UUID_RE.test(last)) {
        assetId = normalizeQrAssetCode(last);
      }
    }
  } catch {
    // Not a full URL — extract bare asset ID / item number if not a bare UUID
    if (!uuid) {
      const shortPathMatch = raw.match(
        /\/(?:a|assets?|l|items?|locations?|entit(?:y|ies))\/([^/?#]+)/i
      );
      if (shortPathMatch?.[1] && !SERVER_UUID_RE.test(shortPathMatch[1])) {
        assetId = normalizeQrAssetCode(shortPathMatch[1]);
      } else {
        assetId = normalizeQrAssetCode(raw);
      }
    }
  }

  return { uuid, assetId };
}

interface LiveQrEntityLookupResult {
  kind: 'item' | 'location';
  id: string;
  name: string;
  assetId: string;
  entityTypeName: string;
  entity: Record<string, unknown>;
}

/**
 * Resolves a scanned Homebox QR code (UUID URL, /a/<assetId>, or raw Asset ID)
 * against the live Homebox API and classifies it by its CURRENT entity type
 * (Location/Tote vs Item) rather than trusting the URL path printed on the label.
 */
async function resolveLiveHomeboxEntityForQr(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode,
  rawCode: string,
  preloadedLocations?: SimpleLocation[]
): Promise<LiveQrEntityLookupResult | null> {
  const cleanedRaw = rawCode.trim().slice(0, 500);
  if (!cleanedRaw) return null;

  const { uuid, assetId } = extractQrIdentifiers(cleanedRaw);
  if (!uuid && !assetId) return null;

  let entityTypesById = new Map<string, CachedEntityType>();
  let entityTypesList: CachedEntityType[] = [];
  if (mode === 'entities') {
    const catalog = await getEntityTypesCatalog(baseUrl, token);
    entityTypesById = catalog.byId;
    entityTypesList = catalog.list;
  }

  const classifyLiveEntity = (
    rawObj: Record<string, unknown>,
    fallbackKind: 'item' | 'location'
  ): LiveQrEntityLookupResult => {
    const normalized = (
      mode === 'entities'
        ? normalizeEntityToItem(rawObj, entityTypesById)
        : normalizeEntityToItem(rawObj)
    ) as Record<string, unknown>;
    const isLoc =
      mode === 'entities'
        ? isContainerOrToteEntity(normalized, entityTypesById)
        : fallbackKind === 'location';
    const resolvedType =
      mode === 'entities' ? resolveEntityType(normalized, entityTypesById) : undefined;
    const id = String(normalized.id || rawObj.id || '');
    const name = String(normalized.name || (isLoc ? 'Location' : 'Untitled Item'));
    const resolvedAssetId = normalized.assetId ? String(normalized.assetId).trim() : '';
    const entityTypeName =
      resolvedType?.name ||
      (typeof normalized.entityTypeName === 'string' && normalized.entityTypeName) ||
      (isLoc ? 'Location' : 'Item');
    return {
      kind: isLoc ? 'location' : 'item',
      id,
      name,
      assetId: resolvedAssetId,
      entityTypeName,
      entity: normalized,
    };
  };

  const fetchAuthoritativeById = async (
    targetId: string,
    preferKind?: 'item' | 'location'
  ): Promise<LiveQrEntityLookupResult | null> => {
    if (!targetId) return null;
    if (mode === 'entities') {
      const entRes = await homeboxJsonFetch(
        baseUrl,
        token,
        `entities/${encodeURIComponent(targetId)}`
      );
      if (entRes.ok && entRes.data && typeof entRes.data === 'object') {
        return classifyLiveEntity(entRes.data as Record<string, unknown>, preferKind || 'item');
      }
      return null;
    }

    // Legacy Homebox (<= v0.25): probe both endpoints so converted/moved IDs always resolve cleanly
    const [itemRes, locRes] = await Promise.all([
      homeboxJsonFetch(baseUrl, token, `items/${encodeURIComponent(targetId)}`),
      homeboxJsonFetch(baseUrl, token, `locations/${encodeURIComponent(targetId)}`),
    ]);
    if (preferKind === 'location') {
      if (locRes.ok && locRes.data && typeof locRes.data === 'object') {
        return classifyLiveEntity(locRes.data as Record<string, unknown>, 'location');
      }
      if (itemRes.ok && itemRes.data && typeof itemRes.data === 'object') {
        return classifyLiveEntity(itemRes.data as Record<string, unknown>, 'item');
      }
    } else {
      if (itemRes.ok && itemRes.data && typeof itemRes.data === 'object') {
        return classifyLiveEntity(itemRes.data as Record<string, unknown>, 'item');
      }
      if (locRes.ok && locRes.data && typeof locRes.data === 'object') {
        return classifyLiveEntity(locRes.data as Record<string, unknown>, 'location');
      }
    }
    return null;
  };

  // 1. Direct UUID lookup — always resolves live entity type regardless of /item/ vs /location/ URL
  if (uuid) {
    const byUuid = await fetchAuthoritativeById(uuid);
    if (byUuid) return byUuid;
  }

  // 2. Asset ID / item number lookup across both Items and Locations/Totes
  if (assetId) {
    // 2a. Try direct Homebox /api/v1/assets/{assetId} endpoint first
    const assetRes = await homeboxJsonFetch(
      baseUrl,
      token,
      `assets/${encodeURIComponent(assetId)}`
    );
    if (assetRes.ok && assetRes.data) {
      const rawData = assetRes.data as Record<string, unknown> | Array<Record<string, unknown>>;
      const firstEntry = Array.isArray(rawData)
        ? rawData[0]
        : Array.isArray((rawData as Record<string, unknown>).items)
          ? ((rawData as Record<string, unknown>).items as Array<Record<string, unknown>>)[0]
          : rawData;
      if (firstEntry && typeof firstEntry === 'object' && 'id' in firstEntry) {
        const entryObj = firstEntry as Record<string, unknown>;
        const matchedId = String(entryObj.id || '').trim();
        if (matchedId) {
          // Re-fetch authoritative entity record in entities mode so we always see the latest entityType/isLocation
          const live = await fetchAuthoritativeById(matchedId);
          if (live) return live;
          return classifyLiveEntity(entryObj, 'item');
        }
      }
    }

    // 2b. Search both items AND locations/totes (handles locations/totes omitted from /assets/{id})
    const compactTarget = assetId.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const numTarget = canonicalNumberKey(assetId);

    const loadCandidateLocations = async (): Promise<Array<{ id: string; assetId: string; raw?: Record<string, unknown> }>> => {
      if (preloadedLocations && preloadedLocations.length > 0) {
        return preloadedLocations.map((l) => ({
          id: l.id,
          assetId: l.assetId || '',
        }));
      }
      if (mode === 'entities') {
        const combined = new Map<string, { id: string; assetId: string; raw?: Record<string, unknown> }>();
        const locEntities = await fetchAllEntitiesByQuery(baseUrl, token, 'entities?isLocation=true');
        for (const ent of locEntities) {
          const id = ent.id ? String(ent.id) : '';
          if (id) {
            combined.set(id, {
              id,
              assetId: ent.assetId ? String(ent.assetId).trim() : '',
              raw: ent,
            });
          }
        }
        const nonLocationToteTypes = entityTypesList.filter(
          (t) => isToteEntityTypeName(t.name) && t.isLocation !== true
        );
        for (const toteType of nonLocationToteTypes) {
          const toteEnts = await fetchAllEntitiesByQuery(
            baseUrl,
            token,
            `entities?entityTypeIds=${encodeURIComponent(toteType.id)}`
          );
          for (const ent of toteEnts) {
            const id = ent.id ? String(ent.id) : '';
            if (id && !combined.has(id)) {
              combined.set(id, {
                id,
                assetId: ent.assetId ? String(ent.assetId).trim() : '',
                raw: ent,
              });
            }
          }
        }
        return Array.from(combined.values());
      }

      const locRes = await homeboxJsonFetch(baseUrl, token, 'locations');
      if (!locRes.ok) return [];
      return unwrapArrayResponse(locRes.data)
        .filter((l) => l && typeof l === 'object' && 'id' in l)
        .map((l) => {
          const obj = l as Record<string, unknown>;
          return {
            id: String(obj.id || ''),
            assetId: obj.assetId ? String(obj.assetId).trim() : '',
            raw: obj,
          };
        });
    };

    const [searchedItems, candidateLocations] = await Promise.all([
      searchHomeboxItems(baseUrl, token, mode, { q: assetId, pageSize: 25 }),
      loadCandidateLocations(),
    ]);

    const matchesExactCompact = (candidateAsset?: string) => {
      if (!candidateAsset) return false;
      const clean = candidateAsset.trim();
      if (!clean || clean === '000-000' || clean === '0') return false;
      return clean.replace(/[^a-z0-9]/gi, '').toLowerCase() === compactTarget;
    };

    const matchesCanonicalNum = (candidateAsset?: string) => {
      if (!numTarget || !candidateAsset) return false;
      const clean = candidateAsset.trim();
      if (!clean || clean === '000-000' || clean === '0') return false;
      return canonicalNumberKey(clean) === numTarget;
    };

    // Priority 1: Exact compact Asset ID match across locations/totes or items
    const exactLoc = candidateLocations.find((l) => matchesExactCompact(l.assetId));
    if (exactLoc) {
      const live = await fetchAuthoritativeById(exactLoc.id, 'location');
      if (live) return live;
      if (exactLoc.raw) return classifyLiveEntity(exactLoc.raw, 'location');
    }

    const exactItem = searchedItems.find((it) =>
      matchesExactCompact(it.assetId ? String(it.assetId) : '')
    );
    if (exactItem?.id) {
      const live = await fetchAuthoritativeById(String(exactItem.id), 'item');
      if (live) return live;
      return classifyLiveEntity(exactItem, 'item');
    }

    // Priority 2: Numeric canonical Asset ID match (e.g., "37" matches "000-037")
    const numLoc = candidateLocations.find((l) => matchesCanonicalNum(l.assetId));
    if (numLoc) {
      const live = await fetchAuthoritativeById(numLoc.id, 'location');
      if (live) return live;
      if (numLoc.raw) return classifyLiveEntity(numLoc.raw, 'location');
    }

    const numItem = searchedItems.find((it) =>
      matchesCanonicalNum(it.assetId ? String(it.assetId) : '')
    );
    if (numItem?.id) {
      const live = await fetchAuthoritativeById(String(numItem.id), 'item');
      if (live) return live;
      return classifyLiveEntity(numItem, 'item');
    }

    // Priority 3: Single unambiguous search hit fallback
    if (searchedItems.length === 1 && searchedItems[0].id) {
      const live = await fetchAuthoritativeById(String(searchedItems[0].id), 'item');
      if (live) return live;
      return classifyLiveEntity(searchedItems[0], 'item');
    }
  }

  return null;
}

async function resolveHomeboxQrOnServer(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode,
  locations: SimpleLocation[],
  rawCode: string
): Promise<ServerQrResolution | null> {
  const cleanedRaw = rawCode.trim().slice(0, 500);
  if (!cleanedRaw) return null;

  const live = await resolveLiveHomeboxEntityForQr(
    baseUrl,
    token,
    mode,
    cleanedRaw,
    locations
  );
  if (!live) return null;

  if (live.kind === 'location') {
    const locItems = await searchHomeboxItems(baseUrl, token, mode, {
      locationId: live.id,
      pageSize: 50,
    });
    const locInfo = resolveLocationHierarchy(locations, live.id, live.name);
    const previewNames = locItems
      .slice(0, 12)
      .map((it) => String(it.name || 'Untitled'))
      .join(', ');
    return {
      qrMatch: {
        kind: 'location',
        id: live.id,
        name: locInfo.fullPath || live.name,
        rawCode: cleanedRaw,
      },
      items: locItems,
      contextText: `[HOMEBOX_QR_RESOLVED] Exact Homebox location QR code detected: "${locInfo.name || live.name}" (Full path: "${locInfo.fullPath || live.name}", ${locItems.length} item${locItems.length === 1 ? '' : 's'}${previewNames ? `: ${previewNames}` : ''}).`,
    };
  }

  const itemObj = live.entity;
  const loc = (itemObj.location || itemObj.parent) as
    | { id?: string; name?: string }
    | null
    | undefined;
  const locInfo = resolveLocationHierarchy(locations, loc?.id, loc?.name);
  const qty = typeof itemObj.quantity === 'number' ? itemObj.quantity : 1;
  return {
    qrMatch: {
      kind: 'item',
      id: live.id,
      name: live.name,
      rawCode: cleanedRaw,
    },
    items: [itemObj],
    contextText: `[HOMEBOX_QR_RESOLVED] Exact Homebox item QR code detected: "${live.name}" (item_id: ${live.id}, quantity: ${qty}, stored in "${locInfo.fullPath}"${live.assetId ? `, assetId: ${live.assetId}` : ''}). Treat this as an authoritative exact match.`,
  };
}

async function fetchCandidateItemPhotoBase64(
  baseUrl: string,
  token: string,
  mode: HomeboxApiMode,
  itemObj: Record<string, unknown>
): Promise<{ base64: string; mimeType: string } | null> {
  const itemId = itemObj.id ? String(itemObj.id).trim() : '';
  if (!itemId) return null;

  let attachmentId = '';
  if (typeof itemObj.thumbnailId === 'string' && itemObj.thumbnailId.trim()) {
    attachmentId = itemObj.thumbnailId.trim();
  } else if (typeof itemObj.imageId === 'string' && itemObj.imageId.trim()) {
    attachmentId = itemObj.imageId.trim();
  } else if (Array.isArray(itemObj.attachments)) {
    const imgAtt = (itemObj.attachments as Array<Record<string, unknown>>).find((att) => {
      const mime = String(att.mimeType || '').toLowerCase();
      const type = String(att.type || '').toLowerCase();
      return type === 'photo' || (mime.startsWith('image/') && mime !== 'image/svg+xml');
    });
    if (imgAtt?.id) attachmentId = String(imgAtt.id);
  }

  if (!attachmentId) {
    // Fetch full item details once in case list summary omitted attachments
    const fullRes = await fetchHomeboxItemById(baseUrl, token, mode, itemId);
    if (fullRes.ok && fullRes.data && typeof fullRes.data === 'object') {
      const fullObj = fullRes.data as Record<string, unknown>;
      if (typeof fullObj.thumbnailId === 'string' && fullObj.thumbnailId.trim()) {
        attachmentId = fullObj.thumbnailId.trim();
      } else if (typeof fullObj.imageId === 'string' && fullObj.imageId.trim()) {
        attachmentId = fullObj.imageId.trim();
      } else if (Array.isArray(fullObj.attachments)) {
        const imgAtt = (fullObj.attachments as Array<Record<string, unknown>>).find((att) => {
          const mime = String(att.mimeType || '').toLowerCase();
          const type = String(att.type || '').toLowerCase();
          return type === 'photo' || (mime.startsWith('image/') && mime !== 'image/svg+xml');
        });
        if (imgAtt?.id) attachmentId = String(imgAtt.id);
      }
    }
  }

  if (!attachmentId) return null;

  const resource = mode === 'entities' ? 'entities' : 'items';
  try {
    const upstream = await fetch(
      `${baseUrl}/api/v1/${resource}/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attachmentId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!upstream.ok) return null;

    const rawContentType = (upstream.headers.get('content-type') || 'image/jpeg')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (!rawContentType.startsWith('image/') || rawContentType === 'image/svg+xml') {
      return null;
    }

    const arrayBuf = await upstream.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 4 * 1024 * 1024) {
      return null;
    }

    return {
      base64: Buffer.from(arrayBuf).toString('base64'),
      mimeType: rawContentType,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Location matching helpers for Voice Assistant
// ---------------------------------------------------------------------------

interface SimpleLocation {
  id: string;
  name: string;
  assetId?: string;
  description?: string;
  parentId?: string;
  ancestorIds?: string[];
  parentLocations?: string[];
  fullPath?: string;
}

function resolveLocationHierarchy(
  locations: SimpleLocation[],
  locId?: string | null,
  locName?: string | null
): { name: string; parentLocations: string[]; fullPath: string } {
  const idClean = locId ? String(locId).trim() : '';
  const nameClean = locName ? String(locName).trim() : '';

  let matched: SimpleLocation | null = null;
  if (idClean) {
    matched = locations.find((l) => l.id.toLowerCase() === idClean.toLowerCase()) || null;
  }
  if (!matched && nameClean) {
    matched = matchLocationByNameOrId(locations, nameClean);
  }

  const finalName = matched?.name || nameClean || 'Unassigned';
  const parentLocations = Array.isArray(matched?.parentLocations)
    ? matched!.parentLocations.filter(Boolean)
    : [];
  const fullPath =
    matched?.fullPath ||
    (parentLocations.length > 0 ? [...parentLocations, finalName].join(' > ') : finalName);

  return {
    name: finalName,
    parentLocations,
    fullPath,
  };
}

function canonicalNumberKey(raw: string): string {
  const digits = raw.replace(/\D+/g, '');
  if (!digits) return '';
  return digits.replace(/^0+(?=\d)/, '');
}

function extractNumericKeysFromText(text: string): string[] {
  const keys = new Set<string>();
  // Match formatted Homebox asset IDs like 000-037 or 001-204 as a single number key
  const assetMatches = text.match(/\b\d+(?:-\d+)+\b/g) || [];
  for (const m of assetMatches) {
    const k = canonicalNumberKey(m);
    if (k) keys.add(k);
  }
  // Also match standalone numbers like "Tote 4" or "037"
  const numMatches = text.match(/\b\d+\b/g) || [];
  for (const m of numMatches) {
    const k = canonicalNumberKey(m);
    if (k) keys.add(k);
  }
  return Array.from(keys);
}

function matchLocationByNameOrId(
  locations: SimpleLocation[],
  input?: string
): SimpleLocation | null {
  if (!input || !input.trim()) return null;
  const query = input.trim().toLowerCase();

  const byId = locations.find((l) => l.id.toLowerCase() === query);
  if (byId) return byId;

  // Direct assetId match (e.g. "000-037" or "#000-037")
  const queryAssetNorm = query.replace(/^#/, '').replace(/-+/g, '-').trim();
  const byExactAsset = locations.find(
    (l) => l.assetId && l.assetId.trim().toLowerCase().replace(/-+/g, '-') === queryAssetNorm
  );
  if (byExactAsset) return byExactAsset;

  const exact = locations.find((l) => l.name.trim().toLowerCase() === query);
  if (exact) return exact;

  const exactPath = locations.find(
    (l) => l.fullPath && l.fullPath.trim().toLowerCase() === query
  );
  if (exactPath) return exactPath;

  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const qNorm = norm(query);
  if (!qNorm) return null;

  const normExact = locations.find((l) => norm(l.name) === qNorm);
  if (normExact) return normExact;

  const normPathExact = locations.find((l) => l.fullPath && norm(l.fullPath) === qNorm);
  if (normPathExact) return normPathExact;

  // Numeric tote/container matching (e.g., "37", "037", "000-037", "tote 37", "tote #037", "tote number 37")
  const containerNumMatch = query.match(
    /^(?:(tote|bin|box|crate|tub|container|shelf|rack|locker|location)\s*)?(?:number|num|no\.?|id|#)?\s*#?(\d+(?:-\d+)*)$/i
  );
  if (containerNumMatch) {
    const containerWord = (containerNumMatch[1] || '').toLowerCase();
    const targetNumKey = canonicalNumberKey(containerNumMatch[2]);
    if (targetNumKey) {
      const numericMatches = locations.filter((l) => {
        if (l.assetId && canonicalNumberKey(l.assetId) === targetNumKey) {
          return true;
        }
        const nameKeys = extractNumericKeysFromText(l.name);
        return nameKeys.includes(targetNumKey);
      });
      if (numericMatches.length === 1) {
        return numericMatches[0];
      }
      if (numericMatches.length > 1) {
        if (containerWord) {
          const withKeyword = numericMatches.find((l) =>
            l.name.toLowerCase().includes(containerWord)
          );
          if (withKeyword) return withKeyword;
        }
        const withAssetMatch = numericMatches.find(
          (l) => l.assetId && canonicalNumberKey(l.assetId) === targetNumKey
        );
        if (withAssetMatch) return withAssetMatch;
        return numericMatches[0];
      }
    }
  }

  const partial = locations.find(
    (l) => norm(l.name).includes(qNorm) || qNorm.includes(norm(l.name))
  );
  if (partial) return partial;

  const partialPath = locations.find(
    (l) =>
      l.fullPath &&
      (norm(l.fullPath).includes(qNorm) || qNorm.includes(norm(l.fullPath)))
  );
  return partialPath || null;
}

function isTopLevelTargetName(input?: string): boolean {
  const cleaned = String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
  if (!cleaned) return false;
  return (
    cleaned === 'none' ||
    cleaned === 'no parent' ||
    cleaned === 'top level' ||
    cleaned === 'top level location' ||
    cleaned === 'top' ||
    cleaned === 'root' ||
    cleaned === 'root level' ||
    cleaned === 'unassigned' ||
    cleaned === 'clear' ||
    cleaned === 'clear parent' ||
    cleaned === 'null'
  );
}

function checkLocationMoveCycle(
  locations: SimpleLocation[],
  sourceLocationId: string,
  targetParentId: string
): boolean {
  const srcId = sourceLocationId.trim().toLowerCase();
  const dstId = targetParentId.trim().toLowerCase();
  if (!srcId || !dstId) return false;
  if (srcId === dstId) return true;

  const byId = new Map<string, SimpleLocation>();
  for (const loc of locations) {
    byId.set(loc.id.toLowerCase(), loc);
  }

  const target = byId.get(dstId);
  if (target?.ancestorIds?.some((aid) => aid.toLowerCase() === srcId)) {
    return true;
  }

  // Fallback walk along parentId chain in case ancestorIds were not attached
  const visited = new Set<string>([dstId]);
  let cursor = target?.parentId?.toLowerCase();
  while (cursor && !visited.has(cursor)) {
    if (cursor === srcId) return true;
    visited.add(cursor);
    cursor = byId.get(cursor)?.parentId?.toLowerCase();
  }
  return false;
}

// ---------------------------------------------------------------------------
// Gemini Function Calling Tool Declarations
// ---------------------------------------------------------------------------

const VOICE_TOOLS: FunctionDeclaration[] = [
  {
    name: 'search_inventory',
    description:
      'Search Homebox inventory items by keyword query and optionally filter by location/tote name.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description:
            'Search terms such as item name, brand, or description (e.g., "NOCO charger", "drill").',
        },
        location_name: {
          type: Type.STRING,
          description: 'Optional location or tote name to narrow the search.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_location_contents',
    description:
      'List all inventory items currently stored inside a specific location or tote.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        location_name: {
          type: Type.STRING,
          description:
            'Exact or spoken name of the location/tote (e.g., "Tote 4", "Garage Shelf").',
        },
      },
      required: ['location_name'],
    },
  },
  {
    name: 'create_item',
    description:
      'Propose creating a new inventory item in Homebox (with optional location, quantity, description, and Homebox tags). Always requires user confirmation before execution.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: {
          type: Type.STRING,
          description: 'Name of the new item.',
        },
        quantity: {
          type: Type.NUMBER,
          description: 'Quantity of the item (defaults to 1 if omitted).',
        },
        location_name: {
          type: Type.STRING,
          description: 'Target location or tote name/number where the item will be stored.',
        },
        description: {
          type: Type.STRING,
          description: 'Optional short description of the item.',
        },
        tags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description:
            'Optional Homebox tag names or UUIDs to apply to the new item (prefer exact names from Valid Homebox Tags).',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_tags',
    description:
      'Propose adding and/or removing Homebox tags on one or more inventory items, on one or more locations/totes/containers directly, or on ALL items inside a specific tote/location. Tagging items and totes is fully supported—NEVER put tags in notes or description. You may pass tote/location numbers (e.g., "37", "037", "000-037", "Tote 37"), location names, item names, or UUIDs directly.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        targets: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description:
            'One or more item UUIDs/names and/or tote/location numbers, names, or UUIDs to add or remove tags on directly (e.g., ["Tote 37"], ["000-037"], or ["<item-uuid>"]).',
        },
        location_contents_of: {
          type: Type.STRING,
          description:
            'Optional tote/location number, name, or UUID ONLY when the user wants to tag ALL items currently stored inside that tote/location (e.g., "tag everything in Tote 37").',
        },
        add_tags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description:
            'Homebox tag names or UUIDs to add (strongly prefer exact names from the Valid Homebox Tags catalog).',
        },
        remove_tags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Homebox tag names or UUIDs to remove.',
        },
      },
    },
  },
  {
    name: 'move_location',
    description:
      'Propose moving an existing Homebox location, room, shelf, container, or tote to a different parent location, or to top level (no parent). Moving locations and totes is fully supported and allowed. Match location names, numbers, or UUIDs directly from the Valid Homebox Locations / Totes catalog—do NOT call search_inventory first.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        location_name_or_id: {
          type: Type.STRING,
          description:
            'The name, tote/asset number (e.g., "37" or "000-037"), full path, or UUID of the location, tote, shelf, or container to move.',
        },
        new_parent_location_name: {
          type: Type.STRING,
          description:
            'The name, full path, or UUID of the destination parent location/tote. Omit or pass "top level" / "none" to move the location to top level with no parent.',
        },
        move_to_top_level: {
          type: Type.BOOLEAN,
          description:
            'Set to true to clear the parent location and make this a top-level location.',
        },
      },
      required: ['location_name_or_id'],
    },
  },
  {
    name: 'move_or_update_item',
    description:
      'Propose moving an existing inventory item (or updating an item or tote/location) including its location, quantity, description, notes, and/or adding or removing Homebox tags. NEVER put tags into new_notes or new_description—use add_tags / remove_tags (or the update_tags tool).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        item_id: {
          type: Type.STRING,
          description:
            'The exact UUID of the Homebox item (or tote/location UUID, name, or number such as "000-037" / "Tote 37") to update.',
        },
        new_location_name: {
          type: Type.STRING,
          description:
            'Optional new location or tote name to move the item to (or "none" / "top level" to clear its location).',
        },
        new_quantity: {
          type: Type.NUMBER,
          description: 'Optional updated total quantity for the item.',
        },
        new_description: {
          type: Type.STRING,
          description: 'Optional updated description.',
        },
        new_notes: {
          type: Type.STRING,
          description:
            'Optional updated notes (NEVER put Homebox tags here; use add_tags / remove_tags instead).',
        },
        add_tags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description:
            'Optional Homebox tag names or UUIDs to add to this item or tote/location.',
        },
        remove_tags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description:
            'Optional Homebox tag names or UUIDs to remove from this item or tote/location.',
        },
      },
      required: ['item_id'],
    },
  },
  {
    name: 'bulk_move_entities',
    description:
      'Propose moving MULTIPLE inventory items and/or locations/totes to a single destination parent location (or to top level / unassigned) all in one batch confirmation card. Always prefer this when the user asks to move 2 or more items, 2 or more locations/totes, or all contents of a tote/location.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        targets: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description:
            'List of UUIDs or exact names of every inventory item and/or location/tote to move.',
        },
        new_location_name: {
          type: Type.STRING,
          description:
            'Destination parent location or tote name (or "top level" / "none" to clear parent/location).',
        },
        move_to_top_level: {
          type: Type.BOOLEAN,
          description:
            'Set to true to move all targets to Top Level (No Parent) / Unassigned.',
        },
      },
      required: ['targets'],
    },
  },
  {
    name: 'delete_item',
    description:
      'Propose permanently deleting an existing inventory item by its UUID. Always look up the item_id first via search_inventory if you do not have it.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        item_id: {
          type: Type.STRING,
          description: 'The exact UUID of the Homebox item to delete.',
        },
      },
      required: ['item_id'],
    },
  },
  {
    name: 'lookup_homebox_qr',
    description:
      'Look up a Homebox item or location directly from a scanned QR code URL, UUID, or printed Homebox asset ID (e.g., "000-042").',
    parameters: {
      type: Type.OBJECT,
      properties: {
        code: {
          type: Type.STRING,
          description: 'Raw QR URL, item/location UUID, or asset ID code read from a label.',
        },
      },
      required: ['code'],
    },
  },
];

const COMPARE_PHOTOS_TOOL: FunctionDeclaration = {
  name: 'compare_candidate_item_photos',
  description:
    'Fetch the stored Homebox photos of up to 4 candidate inventory items (returned by search_inventory with hasPhoto=true) so you can visually compare them side-by-side against the user photo to confirm whether they are the exact same item.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      item_ids: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description:
          'Up to 4 Homebox item UUIDs whose stored photos should be fetched for visual comparison.',
      },
    },
    required: ['item_ids'],
  },
};

const VOICE_TOOLS_WITH_VISION: FunctionDeclaration[] = [
  ...VOICE_TOOLS,
  COMPARE_PHOTOS_TOOL,
];

// Gemini Live 1 with ThinkingLevel.LOW requires non-blocking function declarations
const LIVE_VOICE_TOOLS: FunctionDeclaration[] = VOICE_TOOLS.map((tool) => ({
  ...tool,
  behavior: Behavior.NON_BLOCKING,
}));

function convertDeclarationSchemaToJsonSchema(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(convertDeclarationSchemaToJsonSchema);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'type' && typeof value === 'string') {
      out[key] = value.toLowerCase();
    } else {
      out[key] = convertDeclarationSchemaToJsonSchema(value);
    }
  }
  return out;
}

const INTERACTIONS_VOICE_TOOLS = VOICE_TOOLS.map((tool) => ({
  type: 'function' as const,
  name: tool.name,
  description: tool.description,
  parameters: convertDeclarationSchemaToJsonSchema(tool.parameters),
}));

type LiveModelChoice = typeof GEMINI_LIVE_MODEL | typeof GEMINI_LIVE_DUPLEX_MODEL;

function sanitizeLiveModel(raw: unknown): LiveModelChoice {
  return raw === GEMINI_LIVE_DUPLEX_MODEL
    ? GEMINI_LIVE_DUPLEX_MODEL
    : GEMINI_LIVE_MODEL;
}

// 200 ms of silent 16 kHz, 16-bit mono PCM (6400 bytes) for Duplex 1 WebSocket keepalive
const DUPLEX_SILENT_PCM_200MS_BASE64 = Buffer.alloc(6400).toString('base64');

interface VoiceToolExecutionResult {
  toolResponse: Record<string, unknown>;
  items?: Array<Record<string, unknown>>;
  pendingAction?: Record<string, unknown> | null;
  pendingActions?: Array<Record<string, unknown>>;
  spokenText?: string;
  qrMatch?: ServerQrResolution['qrMatch'];
  visualComparisonParts?: Part[];
  comparedPhotoCount?: number;
}

async function executeVoiceToolCall(params: {
  callName: string;
  args: Record<string, unknown>;
  baseUrl: string;
  token: string;
  mode: HomeboxApiMode;
  locations: SimpleLocation[];
  tags?: SimpleTag[];
}): Promise<VoiceToolExecutionResult> {
  const { callName, args, baseUrl, token, mode, locations } = params;
  const tagsCatalog = Array.isArray(params.tags) ? params.tags : [];

  if (callName === 'create_item') {
    const name = String(args.name || '').trim() || 'Untitled Item';
    const quantity =
      typeof args.quantity === 'number' && args.quantity > 0
        ? Math.round(args.quantity)
        : 1;
    const requestedLocName = args.location_name ? String(args.location_name) : '';
    let matchedLoc = matchLocationByNameOrId(locations, requestedLocName);
    if (!matchedLoc && requestedLocName) {
      const liveLocs = await fetchHomeboxLocations(baseUrl, token, mode);
      matchedLoc = matchLocationByNameOrId(liveLocs, requestedLocName);
    }
    const description = args.description ? String(args.description) : '';
    const requestedTags = parseTagInputList(args.tags);

    const addTagIds: string[] = [];
    const addTagNames: string[] = [];
    const createTagNames: string[] = [];
    if (requestedTags.length > 0) {
      const liveTags =
        tagsCatalog.length > 0
          ? tagsCatalog
          : await fetchHomeboxTags(baseUrl, token, mode);
      const seenNames = new Set<string>();
      for (const rawTag of requestedTags) {
        const matched = matchTagByNameOrId(liveTags, rawTag);
        if (matched) {
          if (!addTagIds.includes(matched.id)) {
            addTagIds.push(matched.id);
            addTagNames.push(matched.name);
            seenNames.add(matched.name.toLowerCase());
          }
        } else if (!seenNames.has(rawTag.toLowerCase())) {
          seenNames.add(rawTag.toLowerCase());
          createTagNames.push(rawTag);
          addTagNames.push(rawTag);
        }
      }
    }

    const locDisplay = matchedLoc?.name || requestedLocName || 'Unassigned';
    const locHierarchy = resolveLocationHierarchy(
      locations,
      matchedLoc?.id,
      locDisplay
    );
    const tagSuffix =
      addTagNames.length > 0 ? ` with tag${addTagNames.length === 1 ? '' : 's'} ${addTagNames.join(', ')}` : '';
    const summary = `Create "${name}" (Qty ${quantity}) in ${locDisplay}${tagSuffix}`;
    const spokenText = `Ready to add ${quantity} ${name} to ${locDisplay}${tagSuffix}. Tap Confirm to save.`;
    const pendingAction = {
      id: crypto.randomUUID(),
      type: 'create_item',
      itemName: name,
      newQuantity: quantity,
      newLocationId: matchedLoc?.id || '',
      newLocationName: locDisplay,
      newDescription: description,
      ...(addTagIds.length > 0 ? { addTagIds } : {}),
      ...(addTagNames.length > 0 ? { addTagNames } : {}),
      ...(createTagNames.length > 0 ? { createTagNames } : {}),
      summary,
    };

    return {
      pendingAction,
      spokenText,
      toolResponse: {
        status: 'awaiting_user_confirmation',
        summary,
        location: locHierarchy.name,
        parentLocations: locHierarchy.parentLocations,
        fullLocationPath: locHierarchy.fullPath,
        ...(addTagNames.length > 0 ? { tags: addTagNames } : {}),
        instruction:
          'A confirmation card is now shown on screen. Briefly ask the user to review and tap Confirm to save this new item.',
      },
    };
  }

  if (callName === 'update_tags') {
    const rawTargets = Array.isArray(args.targets)
      ? args.targets
      : args.target
      ? [args.target]
      : args.item_id
      ? [args.item_id]
      : args.location_name_or_id
      ? [args.location_name_or_id]
      : [];
    const directTargets = rawTargets
      .map((t) => String(t || '').trim())
      .filter(Boolean);
    const locationContentsOf = String(args.location_contents_of || '').trim();

    let addTagInputs = parseTagInputList(args.add_tags);
    const removeTagInputs = parseTagInputList(args.remove_tags);
    if (addTagInputs.length === 0 && removeTagInputs.length === 0) {
      addTagInputs = parseTagInputList(args.tags);
    }

    if (addTagInputs.length === 0 && removeTagInputs.length === 0) {
      return {
        pendingAction: null,
        pendingActions: [],
        spokenText: 'Please specify which tag you want to add or remove.',
        toolResponse: {
          error: 'You must specify at least one tag in add_tags or remove_tags.',
        },
      };
    }

    if (directTargets.length === 0 && !locationContentsOf) {
      return {
        pendingAction: null,
        pendingActions: [],
        spokenText: 'Please specify which item, tote, or location you want to tag.',
        toolResponse: {
          error: 'Specify at least one target in targets or a location in location_contents_of.',
        },
      };
    }

    const [liveLocations, liveTags] = await Promise.all([
      fetchHomeboxLocations(baseUrl, token, mode),
      fetchHomeboxTags(baseUrl, token, mode),
    ]);
    const catalog = liveLocations.length > 0 ? liveLocations : locations;
    const effectiveTags = liveTags.length > 0 ? liveTags : tagsCatalog;

    const resolvedTargetIds: string[] = [];
    const skippedErrors: string[] = [];
    const seenTargetIds = new Set<string>();

    const pushTargetId = (id: string) => {
      const clean = id.trim();
      if (!clean || seenTargetIds.has(clean.toLowerCase())) return;
      seenTargetIds.add(clean.toLowerCase());
      resolvedTargetIds.push(clean);
    };

    if (locationContentsOf) {
      const matchedLoc = matchLocationByNameOrId(catalog, locationContentsOf);
      if (!matchedLoc) {
        skippedErrors.push(
          `No location or tote matched "${locationContentsOf}". Available locations: ${catalog
            .slice(0, 30)
            .map((l) => (l.assetId ? `${l.name} (${l.assetId})` : l.name))
            .join(', ')}`
        );
      } else {
        const locItems = await searchHomeboxItems(baseUrl, token, mode, {
          locationId: matchedLoc.id,
          pageSize: 50,
        });
        if (locItems.length === 0) {
          skippedErrors.push(`"${matchedLoc.name}" currently has no items inside it.`);
        } else {
          for (const it of locItems) {
            if (it.id) pushTargetId(String(it.id));
          }
        }
      }
    }

    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    for (const rawTarget of directTargets) {
      if (uuidRegex.test(rawTarget)) {
        pushTargetId(rawTarget);
        continue;
      }

      const matchedLoc = matchLocationByNameOrId(catalog, rawTarget);
      if (matchedLoc) {
        pushTargetId(matchedLoc.id);
        continue;
      }

      // Check QR / Asset ID lookup (e.g., item asset number "000-221" or "221")
      const numOnlyMatch = rawTarget.match(/^(?:item|asset)?\s*#?(\d+(?:-\d+)*)$/i);
      if (numOnlyMatch) {
        const assetRes = await resolveHomeboxQrOnServer(
          baseUrl,
          token,
          mode,
          catalog,
          numOnlyMatch[1]
        );
        if (assetRes?.qrMatch?.id) {
          pushTargetId(assetRes.qrMatch.id);
          continue;
        }
      }

      const searched = await searchHomeboxItems(baseUrl, token, mode, {
        q: rawTarget,
        pageSize: 10,
      });
      if (searched.length > 0) {
        const numKey = canonicalNumberKey(rawTarget);
        const exactAssetHit =
          numKey &&
          searched.find(
            (it) => it.assetId && canonicalNumberKey(String(it.assetId)) === numKey
          );
        const exactNameHit = searched.find(
          (it) => String(it.name || '').trim().toLowerCase() === rawTarget.toLowerCase()
        );
        const chosen = exactAssetHit || exactNameHit || searched[0];
        if (chosen?.id) {
          pushTargetId(String(chosen.id));
          continue;
        }
      }

      skippedErrors.push(`Could not find any item or tote matching "${rawTarget}".`);
    }

    const actions: Array<Record<string, unknown>> = [];
    const unchangedNotes: string[] = [];

    for (const targetId of resolvedTargetIds) {
      const sub = await executeVoiceToolCall({
        callName: 'move_or_update_item',
        args: {
          item_id: targetId,
          ...(addTagInputs.length > 0 ? { add_tags: addTagInputs } : {}),
          ...(removeTagInputs.length > 0 ? { remove_tags: removeTagInputs } : {}),
        },
        baseUrl,
        token,
        mode,
        locations: catalog,
        tags: effectiveTags,
      });

      if (sub.pendingAction) {
        actions.push(sub.pendingAction);
      } else if (sub.toolResponse.unchanged) {
        unchangedNotes.push(String(sub.toolResponse.message || 'Already up to date.'));
      } else if (sub.toolResponse.error) {
        skippedErrors.push(String(sub.toolResponse.error));
      }
    }

    if (actions.length === 0) {
      const msg =
        unchangedNotes[0] ||
        skippedErrors[0] ||
        'Could not prepare any tag changes for those targets.';
      return {
        pendingAction: null,
        pendingActions: [],
        spokenText: msg,
        toolResponse: {
          ...(unchangedNotes.length > 0
            ? { status: 'no_changes_needed', message: unchangedNotes.join(' ') }
            : { error: skippedErrors.join('; ') || msg }),
        },
      };
    }

    if (actions.length === 1) {
      const single = actions[0];
      return {
        pendingAction: single,
        pendingActions: actions,
        spokenText: String(single.summary || 'Ready to update tags. Tap Confirm to apply.'),
        toolResponse: {
          status: 'awaiting_user_confirmation',
          summary: single.summary,
          itemName: single.itemName,
          isLocation: Boolean(single.isLocation),
          addTags: single.addTagNames || [],
          removeTags: single.removeTagNames || [],
          createNewTags: single.createTagNames || [],
          ...(skippedErrors.length > 0 ? { skipped: skippedErrors } : {}),
          instruction:
            'A confirmation card with the exact tag changes is now shown on screen. Briefly confirm the tag update and ask the user to tap Confirm.',
        },
      };
    }

    const summary = `Update tags on ${actions.length} records`;
    const spokenText = `Ready to update tags on ${actions.length} items. Review and tap Confirm All to apply.`;
    return {
      pendingAction: actions[0],
      pendingActions: actions,
      spokenText,
      toolResponse: {
        status: 'awaiting_user_confirmation',
        queuedCount: actions.length,
        summary,
        items: actions.map((a) => ({
          name: a.itemName,
          isLocation: Boolean(a.isLocation),
          addTags: a.addTagNames || [],
          removeTags: a.removeTagNames || [],
        })),
        ...(unchangedNotes.length > 0 ? { alreadyUpToDateCount: unchangedNotes.length } : {}),
        ...(skippedErrors.length > 0 ? { skipped: skippedErrors } : {}),
        instruction:
          'A batch confirmation card listing all proposed tag changes is now shown on screen. Briefly summarize them and ask the user to tap Confirm All.',
      },
    };
  }

  if (callName === 'bulk_move_entities') {
    const rawTargets = Array.isArray(args.targets)
      ? args.targets
      : Array.isArray(args.item_ids)
      ? args.item_ids
      : Array.isArray(args.entity_ids)
      ? args.entity_ids
      : [];
    const targets = rawTargets
      .map((t) => String(t || '').trim())
      .filter(Boolean);

    if (targets.length === 0) {
      return {
        pendingAction: null,
        pendingActions: [],
        spokenText: 'Please specify which items or locations you want to move.',
        toolResponse: { error: 'targets array must contain at least one item or location ID/name.' },
      };
    }

    const moveToTopLevelFlag = args.move_to_top_level === true;
    const requestedDest =
      args.new_location_name !== undefined
        ? String(args.new_location_name || '').trim()
        : args.new_parent_location_name !== undefined
        ? String(args.new_parent_location_name || '').trim()
        : '';

    const liveLocations = await fetchHomeboxLocations(baseUrl, token, mode);
    const catalog = liveLocations.length > 0 ? liveLocations : locations;

    const actions: Array<Record<string, unknown>> = [];
    const skippedErrors: string[] = [];
    const seenIds = new Set<string>();

    for (const target of targets) {
      const matchedLocation = matchLocationByNameOrId(catalog, target);
      if (matchedLocation) {
        if (seenIds.has(matchedLocation.id)) continue;
        seenIds.add(matchedLocation.id);
        const sub = await executeVoiceToolCall({
          callName: 'move_location',
          args: {
            location_name_or_id: matchedLocation.id,
            new_parent_location_name: requestedDest,
            move_to_top_level: moveToTopLevelFlag,
          },
          baseUrl,
          token,
          mode,
          locations: catalog,
        });
        if (sub.pendingAction) {
          actions.push(sub.pendingAction);
        } else if (sub.toolResponse.error) {
          skippedErrors.push(String(sub.toolResponse.error));
        }
        continue;
      }

      const sub = await executeVoiceToolCall({
        callName: 'move_or_update_item',
        args: {
          item_id: target,
          new_location_name: moveToTopLevelFlag ? 'top level' : requestedDest,
        },
        baseUrl,
        token,
        mode,
        locations: catalog,
      });
      if (sub.pendingAction) {
        const actionItemId = String(sub.pendingAction.itemId || target);
        if (!seenIds.has(actionItemId)) {
          seenIds.add(actionItemId);
          actions.push(sub.pendingAction);
        }
      } else if (sub.toolResponse.error) {
        skippedErrors.push(`${target}: ${String(sub.toolResponse.error)}`);
      }
    }

    if (actions.length === 0) {
      const errMsg =
        skippedErrors[0] || 'Could not find any of those items or locations to move.';
      return {
        pendingAction: null,
        pendingActions: [],
        spokenText: errMsg,
        toolResponse: { error: skippedErrors.join('; ') || errMsg },
      };
    }

    const destLabel =
      String(actions[0]?.newLocationName || '').trim() ||
      (moveToTopLevelFlag ? 'Top Level (No Parent)' : requestedDest || 'the new location');
    const summary = `Move ${actions.length} record${actions.length === 1 ? '' : 's'} to ${destLabel}`;
    const spokenText = `Ready to move ${actions.length} item${actions.length === 1 ? '' : 's'} to ${destLabel}. Review and tap Confirm All to apply.`;

    return {
      pendingAction: actions[0],
      pendingActions: actions,
      spokenText,
      toolResponse: {
        status: 'awaiting_user_confirmation',
        queuedCount: actions.length,
        summary,
        items: actions.map((a) => ({
          name: a.itemName,
          type: a.type,
          from: a.oldLocationName,
          to: a.newLocationName,
        })),
        ...(skippedErrors.length > 0 ? { skipped: skippedErrors } : {}),
        instruction:
          'A batch confirmation card listing all proposed moves is now shown on screen. Briefly summarize them and ask the user to tap Confirm All.',
      },
    };
  }

  if (callName === 'move_location') {
    const requestedLoc = String(
      args.location_name_or_id || args.location_name || args.location_id || ''
    ).trim();
    const moveToTopLevelFlag = args.move_to_top_level === true;
    const requestedParentRaw =
      args.new_parent_location_name !== undefined
        ? String(args.new_parent_location_name || '').trim()
        : args.new_location_name !== undefined
        ? String(args.new_location_name || '').trim()
        : '';

    // Always pull live hierarchy when checking cycles / resolving locations
    const liveLocations = await fetchHomeboxLocations(baseUrl, token, mode);
    const catalog = liveLocations.length > 0 ? liveLocations : locations;

    const sourceLoc = matchLocationByNameOrId(catalog, requestedLoc);
    if (!sourceLoc) {
      return {
        pendingAction: null,
        spokenText: `I couldn't find a location or tote matching "${requestedLoc}".`,
        toolResponse: {
          error: `No location or tote matched "${requestedLoc}". Available locations: ${catalog
            .map((l) => l.fullPath || l.name)
            .join(', ')}`,
        },
      };
    }

    const wantsTopLevel =
      moveToTopLevelFlag ||
      !requestedParentRaw ||
      isTopLevelTargetName(requestedParentRaw);

    let targetParent: SimpleLocation | null = null;
    if (!wantsTopLevel) {
      targetParent = matchLocationByNameOrId(catalog, requestedParentRaw);
      if (!targetParent) {
        return {
          pendingAction: null,
          spokenText: `I couldn't find a destination parent location matching "${requestedParentRaw}".`,
          toolResponse: {
            error: `No destination parent location matched "${requestedParentRaw}". Available locations: ${catalog
              .map((l) => l.fullPath || l.name)
              .join(', ')}`,
          },
        };
      }
      if (checkLocationMoveCycle(catalog, sourceLoc.id, targetParent.id)) {
        const msg =
          targetParent.id === sourceLoc.id
            ? `Cannot move "${sourceLoc.name}" into itself.`
            : `Cannot move "${sourceLoc.name}" inside its own sub-location "${targetParent.name}".`;
        return {
          pendingAction: null,
          spokenText: msg,
          toolResponse: { error: msg },
        };
      }
    }

    const oldParentId = sourceLoc.parentId || '';
    const oldParentHierarchy = oldParentId
      ? resolveLocationHierarchy(catalog, oldParentId)
      : null;
    const oldParentName =
      oldParentHierarchy?.fullPath ||
      (sourceLoc.parentLocations && sourceLoc.parentLocations.length > 0
        ? sourceLoc.parentLocations.join(' > ')
        : 'Top Level (No Parent)');

    const newParentId = targetParent ? targetParent.id : '';
    const newParentHierarchy = targetParent
      ? resolveLocationHierarchy(catalog, targetParent.id, targetParent.name)
      : null;
    const newParentName = newParentHierarchy
      ? newParentHierarchy.fullPath
      : 'Top Level (No Parent)';

    const summary = targetParent
      ? `Move "${sourceLoc.name}" to ${newParentName}`
      : `Move "${sourceLoc.name}" to Top Level (No Parent)`;
    const spokenText = targetParent
      ? `Ready to move ${sourceLoc.name} into ${targetParent.name}. Tap Confirm to apply.`
      : `Ready to move ${sourceLoc.name} to top level with no parent. Tap Confirm to apply.`;

    const pendingAction = {
      id: crypto.randomUUID(),
      type: 'move_location',
      itemId: sourceLoc.id,
      itemName: sourceLoc.name,
      oldLocationId: oldParentId,
      oldLocationName: oldParentName,
      newLocationId: newParentId,
      newLocationName: newParentName,
      summary,
    };

    return {
      pendingAction,
      spokenText,
      toolResponse: {
        status: 'awaiting_user_confirmation',
        summary,
        locationName: sourceLoc.name,
        oldParentLocation: oldParentName,
        newParentLocation: newParentName,
        instruction:
          'A confirmation card for moving this location is now shown on screen. Briefly ask the user to review and tap Confirm to apply.',
      },
    };
  }

  if (callName === 'move_or_update_item') {
    let itemId = String(args.item_id || '').trim();
    let itemRes = await fetchHomeboxItemById(baseUrl, token, mode, itemId);
    if (!itemRes.ok && itemId) {
      let matchedLocFallback = matchLocationByNameOrId(locations, itemId);
      if (!matchedLocFallback) {
        const liveLocs = await fetchHomeboxLocations(baseUrl, token, mode);
        matchedLocFallback = matchLocationByNameOrId(liveLocs, itemId);
      }
      if (matchedLocFallback) {
        itemId = matchedLocFallback.id;
        itemRes = await fetchHomeboxItemById(baseUrl, token, mode, itemId);
      }
    }
    if (!itemRes.ok && itemId) {
      const qrFallback = await resolveHomeboxQrOnServer(
        baseUrl,
        token,
        mode,
        locations,
        itemId
      );
      if (qrFallback?.qrMatch?.id) {
        itemId = qrFallback.qrMatch.id;
        itemRes = await fetchHomeboxItemById(baseUrl, token, mode, itemId);
      }
    }
    if (!itemRes.ok && itemId) {
      const fallbackItems = await searchHomeboxItems(baseUrl, token, mode, {
        q: itemId,
        pageSize: 5,
      });
      if (fallbackItems.length > 0 && fallbackItems[0].id) {
        itemId = String(fallbackItems[0].id);
        itemRes = await fetchHomeboxItemById(baseUrl, token, mode, itemId);
      }
    }
    if (!itemRes.ok || !itemRes.data || typeof itemRes.data !== 'object') {
      return {
        pendingAction: null,
        spokenText: `I couldn't load that item or tote from Homebox to prepare the update.`,
        toolResponse: {
          error: 'Could not find or load that item or tote from Homebox.',
        },
      };
    }

    const current = itemRes.data as Record<string, unknown>;
    const currentIsLocation =
      current.isLocation === true ||
      Boolean(
        current.entityType &&
          typeof current.entityType === 'object' &&
          (current.entityType as { isLocation?: boolean }).isLocation === true
      ) ||
      locations.some((l) => l.id.toLowerCase() === itemId.toLowerCase());

    const addTagInputs = parseTagInputList(args.add_tags);
    const removeTagInputs = parseTagInputList(args.remove_tags);
    const hasTagEdits = addTagInputs.length > 0 || removeTagInputs.length > 0;

    const hasNonMoveItemEdits =
      typeof args.new_quantity === 'number' ||
      args.new_description !== undefined ||
      args.new_notes !== undefined ||
      hasTagEdits;

    // If Gemini passed a location/tote UUID to move_or_update_item without other edits,
    // delegate seamlessly to the dedicated move_location handler for cycle checks & clean UI.
    if (currentIsLocation && !hasNonMoveItemEdits && args.new_location_name !== undefined) {
      return executeVoiceToolCall({
        callName: 'move_location',
        args: {
          location_name_or_id: itemId,
          new_parent_location_name: String(args.new_location_name || ''),
          move_to_top_level: isTopLevelTargetName(String(args.new_location_name || '')),
        },
        baseUrl,
        token,
        mode,
        locations,
        tags: tagsCatalog,
      });
    }

    if (currentIsLocation && hasTagEdits && mode !== 'entities') {
      const msg =
        'Your Homebox server is running legacy mode (v0.25 or earlier), which only supports tags on items rather than locations. Ask me to tag all items inside that tote instead.';
      return {
        pendingAction: null,
        spokenText: msg,
        toolResponse: { error: msg },
      };
    }

    const currentLoc = (current.location || current.parent) as
      | { id?: string; name?: string }
      | null
      | undefined;
    const oldLocationId = currentLoc?.id || '';
    const oldLocationName = currentLoc?.name || (currentIsLocation ? 'Top Level (No Parent)' : 'Unassigned');
    const oldQuantity = typeof current.quantity === 'number' ? current.quantity : 1;
    const oldDescription = String(current.description || '');
    const oldNotes = String(current.notes || '');

    const rawCurrentTags = Array.isArray(current.tags)
      ? current.tags
      : Array.isArray(current.labels)
      ? current.labels
      : [];
    const existingTagObjects = rawCurrentTags
      .map((t) => {
        if (!t || typeof t !== 'object') return null;
        const rec = t as { id?: unknown; name?: unknown };
        const id = rec.id ? String(rec.id).trim() : '';
        const name = rec.name ? String(rec.name).trim() : '';
        return id ? { id, name: name || id } : null;
      })
      .filter((t): t is { id: string; name: string } => Boolean(t));
    const existingTagIdSet = new Set(existingTagObjects.map((t) => t.id.toLowerCase()));
    const existingTagNameSet = new Set(existingTagObjects.map((t) => t.name.toLowerCase()));
    const existingTagNames = existingTagObjects.map((t) => t.name);

    const addTagIds: string[] = [];
    const addTagNames: string[] = [];
    const createTagNames: string[] = [];
    const removeTagIds: string[] = [];
    const removeTagNames: string[] = [];

    if (hasTagEdits) {
      const effectiveTags =
        tagsCatalog.length > 0
          ? tagsCatalog
          : await fetchHomeboxTags(baseUrl, token, mode);
      const seenAddNames = new Set<string>();
      for (const rawTag of addTagInputs) {
        const matched = matchTagByNameOrId(effectiveTags, rawTag);
        if (matched) {
          if (
            !existingTagIdSet.has(matched.id.toLowerCase()) &&
            !addTagIds.includes(matched.id)
          ) {
            addTagIds.push(matched.id);
            addTagNames.push(matched.name);
            seenAddNames.add(matched.name.toLowerCase());
          }
        } else {
          const lower = rawTag.toLowerCase();
          if (!existingTagNameSet.has(lower) && !seenAddNames.has(lower)) {
            seenAddNames.add(lower);
            createTagNames.push(rawTag);
            addTagNames.push(rawTag);
          }
        }
      }

      for (const rawTag of removeTagInputs) {
        const matchedFromEntity = existingTagObjects.find(
          (t) =>
            t.id.toLowerCase() === rawTag.toLowerCase() ||
            t.name.toLowerCase() === rawTag.toLowerCase()
        );
        const matchedFromCatalog = matchedFromEntity
          ? null
          : matchTagByNameOrId(effectiveTags, rawTag);
        const resolvedId = matchedFromEntity?.id || matchedFromCatalog?.id || '';
        const resolvedName = matchedFromEntity?.name || matchedFromCatalog?.name || '';
        if (
          resolvedId &&
          existingTagIdSet.has(resolvedId.toLowerCase()) &&
          !removeTagIds.includes(resolvedId)
        ) {
          removeTagIds.push(resolvedId);
          removeTagNames.push(resolvedName || rawTag);
        }
      }
    }

    const requestedLocName = args.new_location_name
      ? String(args.new_location_name)
      : '';
    const clearingLocation =
      args.new_location_name !== undefined && isTopLevelTargetName(requestedLocName);
    const matchedNewLoc =
      !clearingLocation && requestedLocName
        ? matchLocationByNameOrId(locations, requestedLocName)
        : null;

    if (currentIsLocation && matchedNewLoc) {
      const liveLocations = await fetchHomeboxLocations(baseUrl, token, mode);
      const catalog = liveLocations.length > 0 ? liveLocations : locations;
      if (checkLocationMoveCycle(catalog, itemId, matchedNewLoc.id)) {
        const msg =
          matchedNewLoc.id === itemId
            ? `Cannot move "${String(current.name || 'location')}" into itself.`
            : `Cannot move "${String(current.name || 'location')}" inside its own sub-location "${matchedNewLoc.name}".`;
        return {
          pendingAction: null,
          spokenText: msg,
          toolResponse: { error: msg },
        };
      }
    }

    const newLocationId = clearingLocation
      ? ''
      : matchedNewLoc
      ? matchedNewLoc.id
      : oldLocationId;
    const newLocationName = clearingLocation
      ? 'Top Level (No Parent)'
      : matchedNewLoc
      ? matchedNewLoc.name
      : requestedLocName || oldLocationName;

    const oldLocHierarchy = resolveLocationHierarchy(
      locations,
      oldLocationId,
      oldLocationName
    );
    const newLocHierarchy = clearingLocation
      ? { name: 'Top Level (No Parent)', parentLocations: [], fullPath: 'Top Level (No Parent)' }
      : resolveLocationHierarchy(locations, newLocationId, newLocationName);

    const newQuantity =
      typeof args.new_quantity === 'number' && args.new_quantity >= 0
        ? Math.round(args.new_quantity)
        : oldQuantity;
    const newDescription =
      args.new_description !== undefined
        ? String(args.new_description)
        : oldDescription;
    const newNotes =
      args.new_notes !== undefined ? String(args.new_notes) : oldNotes;

    const itemName = String(current.name || (currentIsLocation ? 'Location' : 'Item'));
    const changes: string[] = [];
    if (newLocationId !== oldLocationId || newLocationName !== oldLocationName) {
      changes.push(`move from ${oldLocationName} to ${newLocationName}`);
    }
    if (!currentIsLocation && newQuantity !== oldQuantity) {
      changes.push(`change quantity from ${oldQuantity} to ${newQuantity}`);
    }
    if (addTagNames.length > 0) {
      changes.push(
        `add tag${addTagNames.length === 1 ? '' : 's'} ${addTagNames.join(', ')}`
      );
    }
    if (removeTagNames.length > 0) {
      changes.push(
        `remove tag${removeTagNames.length === 1 ? '' : 's'} ${removeTagNames.join(', ')}`
      );
    }
    if (newDescription !== oldDescription) {
      changes.push('update description');
    }
    if (newNotes !== oldNotes) {
      changes.push('update notes');
    }

    if (changes.length === 0 && hasTagEdits) {
      const alreadyMsg =
        addTagInputs.length > 0 && removeTagInputs.length === 0
          ? `"${itemName}" already has ${addTagInputs.length === 1 ? 'that tag' : 'those tags'}.`
          : `No tag changes were needed on "${itemName}".`;
      return {
        pendingAction: null,
        spokenText: alreadyMsg,
        toolResponse: {
          unchanged: true,
          message: alreadyMsg,
          existingTags: existingTagNames,
        },
      };
    }

    const changeText =
      changes.length > 0 ? changes.join(' and ') : 'update item details';
    const summary = `Update "${itemName}": ${changeText}`;
    const spokenText = `Ready to ${changeText} for ${itemName}. Tap Confirm to apply.`;
    const pendingAction = {
      id: crypto.randomUUID(),
      type: 'move_or_update_item',
      itemId,
      itemName,
      isLocation: currentIsLocation,
      oldLocationId,
      oldLocationName,
      newLocationId,
      newLocationName,
      oldQuantity: currentIsLocation ? undefined : oldQuantity,
      newQuantity: currentIsLocation ? undefined : newQuantity,
      oldDescription,
      newDescription,
      oldNotes,
      newNotes,
      ...(existingTagNames.length > 0 ? { existingTags: existingTagNames } : {}),
      ...(addTagIds.length > 0 ? { addTagIds } : {}),
      ...(addTagNames.length > 0 ? { addTagNames } : {}),
      ...(createTagNames.length > 0 ? { createTagNames } : {}),
      ...(removeTagIds.length > 0 ? { removeTagIds } : {}),
      ...(removeTagNames.length > 0 ? { removeTagNames } : {}),
      summary,
    };

    return {
      pendingAction,
      spokenText,
      toolResponse: {
        status: 'awaiting_user_confirmation',
        summary,
        isLocation: currentIsLocation,
        oldLocationFullPath: oldLocHierarchy.fullPath,
        newLocationFullPath: newLocHierarchy.fullPath,
        newParentLocations: newLocHierarchy.parentLocations,
        ...(addTagNames.length > 0 ? { addTags: addTagNames } : {}),
        ...(createTagNames.length > 0 ? { createNewTags: createTagNames } : {}),
        ...(removeTagNames.length > 0 ? { removeTags: removeTagNames } : {}),
        instruction:
          'A confirmation card with the exact changes is now shown on screen. Briefly ask the user to review and tap Confirm to apply.',
      },
    };
  }

  if (callName === 'delete_item') {
    let itemId = String(args.item_id || '').trim();
    let itemRes = await fetchHomeboxItemById(baseUrl, token, mode, itemId);
    if (!itemRes.ok && itemId) {
      const fallbackItems = await searchHomeboxItems(baseUrl, token, mode, {
        q: itemId,
        pageSize: 5,
      });
      if (fallbackItems.length > 0 && fallbackItems[0].id) {
        itemId = String(fallbackItems[0].id);
        itemRes = await fetchHomeboxItemById(baseUrl, token, mode, itemId);
      }
    }
    if (!itemRes.ok || !itemRes.data || typeof itemRes.data !== 'object') {
      return {
        pendingAction: null,
        spokenText: `I couldn't find that item to prepare deletion.`,
        toolResponse: {
          error: 'Could not find that item in Homebox.',
        },
      };
    }

    const current = itemRes.data as Record<string, unknown>;
    const currentLoc = (current.location || current.parent) as
      | { id?: string; name?: string }
      | null
      | undefined;
    const itemName = String(current.name || 'Item');
    const oldLocationName = currentLoc?.name || 'Unassigned';
    const oldLocHierarchy = resolveLocationHierarchy(
      locations,
      currentLoc?.id,
      oldLocationName
    );
    const oldQuantity = typeof current.quantity === 'number' ? current.quantity : 1;
    const summary = `Delete "${itemName}" from ${oldLocationName}`;
    const spokenText = `Are you sure you want to delete ${itemName} from ${oldLocationName}? Tap Confirm to permanently delete it.`;
    const pendingAction = {
      id: crypto.randomUUID(),
      type: 'delete_item',
      itemId,
      itemName,
      oldLocationId: currentLoc?.id || '',
      oldLocationName,
      oldQuantity,
      summary,
    };

    return {
      pendingAction,
      spokenText,
      toolResponse: {
        status: 'awaiting_user_confirmation',
        summary,
        location: oldLocHierarchy.name,
        parentLocations: oldLocHierarchy.parentLocations,
        fullLocationPath: oldLocHierarchy.fullPath,
        instruction:
          'A delete confirmation card is now shown on screen. Briefly ask the user to confirm before permanently deleting.',
      },
    };
  }

  if (callName === 'search_inventory') {
    const query = String(args.query || '').trim();
    const locName = args.location_name ? String(args.location_name) : '';
    const matchedLoc = locName ? matchLocationByNameOrId(locations, locName) : null;

    const foundItems = await searchHomeboxItems(baseUrl, token, mode, {
      q: query,
      locationId: matchedLoc?.id,
      pageSize: 25,
    });

    return {
      items: foundItems,
      toolResponse: {
        count: foundItems.length,
        items: foundItems.map((it) => {
          const loc = (it.location || it.parent) as
            | { id?: string; name?: string }
            | null
            | undefined;
          const locInfo = resolveLocationHierarchy(locations, loc?.id, loc?.name);
          const rawTags = Array.isArray(it.labels)
            ? it.labels
            : Array.isArray(it.tags)
              ? it.tags
              : [];
          const tags = rawTags
            .map((t) =>
              t && typeof t === 'object' && 'name' in t
                ? String((t as { name?: unknown }).name || '').trim()
                : ''
            )
            .filter(Boolean);
          return {
            id: it.id,
            name: it.name,
            quantity: it.quantity,
            location: locInfo.name,
            parentLocations: locInfo.parentLocations,
            fullLocationPath: locInfo.fullPath,
            locationId: loc?.id || '',
            tags,
            description: it.description || '',
            assetId: it.assetId || '',
            hasPhoto: Boolean(it.thumbnailId || it.imageId),
          };
        }),
      },
    };
  }

  if (callName === 'get_location_contents') {
    const locName = String(args.location_name || '').trim();
    let catalog = locations;
    let matchedLoc = matchLocationByNameOrId(catalog, locName);
    if (!matchedLoc) {
      const liveLocations = await fetchHomeboxLocations(baseUrl, token, mode);
      if (liveLocations.length > 0) {
        catalog = liveLocations;
        matchedLoc = matchLocationByNameOrId(catalog, locName);
      }
    }

    if (!matchedLoc) {
      return {
        items: [],
        toolResponse: {
          error: `No location matched "${locName}". Available locations: ${catalog
            .map((l) => l.fullPath || l.name)
            .join(', ')}`,
        },
      };
    }

    const foundItems = await searchHomeboxItems(baseUrl, token, mode, {
      locationId: matchedLoc.id,
      pageSize: 50,
    });

    const locInfo = resolveLocationHierarchy(catalog, matchedLoc.id, matchedLoc.name);

    return {
      items: foundItems,
      toolResponse: {
        locationName: locInfo.name,
        parentLocations: locInfo.parentLocations,
        fullLocationPath: locInfo.fullPath,
        locationId: matchedLoc.id,
        count: foundItems.length,
        items: foundItems.map((it) => {
          const itemLoc = (it.location || it.parent) as
            | { id?: string; name?: string }
            | null
            | undefined;
          const itemLocInfo = resolveLocationHierarchy(
            catalog,
            itemLoc?.id || matchedLoc.id,
            itemLoc?.name || matchedLoc.name
          );
          const rawTags = Array.isArray(it.labels)
            ? it.labels
            : Array.isArray(it.tags)
              ? it.tags
              : [];
          const tags = rawTags
            .map((t) =>
              t && typeof t === 'object' && 'name' in t
                ? String((t as { name?: unknown }).name || '').trim()
                : ''
            )
            .filter(Boolean);
          return {
            id: it.id,
            name: it.name,
            quantity: it.quantity,
            location: itemLocInfo.name,
            parentLocations: itemLocInfo.parentLocations,
            fullLocationPath: itemLocInfo.fullPath,
            tags,
            description: it.description || '',
            assetId: it.assetId || '',
            hasPhoto: Boolean(it.thumbnailId || it.imageId),
          };
        }),
      },
    };
  }

  if (callName === 'lookup_homebox_qr') {
    const code = String(args.code || '').trim();
    if (!code) {
      return { toolResponse: { error: 'QR code or asset ID is required.' } };
    }
    const resolved = await resolveHomeboxQrOnServer(baseUrl, token, mode, locations, code);
    if (!resolved) {
      return {
        items: [],
        toolResponse: {
          matched: false,
          message: `No Homebox item or location matched code "${code}".`,
        },
      };
    }
    return {
      items: resolved.items,
      qrMatch: resolved.qrMatch,
      toolResponse: {
        matched: true,
        kind: resolved.qrMatch.kind,
        id: resolved.qrMatch.id,
        name: resolved.qrMatch.name,
        itemCount: resolved.items.length,
        summary: resolved.contextText,
      },
    };
  }

  if (callName === 'compare_candidate_item_photos') {
    const rawIds = Array.isArray(args.item_ids) ? args.item_ids : [];
    const uniqueIds = Array.from(
      new Set(
        rawIds
          .map((id) => String(id || '').trim())
          .filter(Boolean)
      )
    ).slice(0, 4);

    if (uniqueIds.length === 0) {
      return {
        toolResponse: { comparedCount: 0, message: 'No candidate item IDs were provided.' },
      };
    }

    const fetched = await Promise.all(
      uniqueIds.map(async (itemId) => {
        const itemRes = await fetchHomeboxItemById(baseUrl, token, mode, itemId);
        if (!itemRes.ok || !itemRes.data || typeof itemRes.data !== 'object') {
          return null;
        }
        const itemObj = itemRes.data as Record<string, unknown>;
        const photo = await fetchCandidateItemPhotoBase64(baseUrl, token, mode, itemObj);
        return { itemObj, photo };
      })
    );

    const visualComparisonParts: Part[] = [];
    const foundItems: Array<Record<string, unknown>> = [];
    const summaries: Array<Record<string, unknown>> = [];
    let comparedPhotoCount = 0;

    for (const entry of fetched) {
      if (!entry) continue;
      const { itemObj, photo } = entry;
      foundItems.push(itemObj);
      const loc = (itemObj.location || itemObj.parent) as
        | { id?: string; name?: string }
        | null
        | undefined;
      const locInfo = resolveLocationHierarchy(locations, loc?.id, loc?.name);
      const itemName = String(itemObj.name || 'Untitled Item');
      const itemId = String(itemObj.id || '');
      summaries.push({
        id: itemId,
        name: itemName,
        location: locInfo.fullPath,
        photoAttachedForVisualComparison: Boolean(photo),
      });
      if (photo) {
        comparedPhotoCount += 1;
        visualComparisonParts.push({
          text: `Stored Homebox photo for candidate item "${itemName}" (item_id: ${itemId}, stored in "${locInfo.fullPath}"):`,
        });
        visualComparisonParts.push({
          inlineData: {
            mimeType: photo.mimeType,
            data: photo.base64,
          },
        });
      }
    }

    if (visualComparisonParts.length > 0) {
      visualComparisonParts.push({
        text: 'Compare the user photo directly against the stored Homebox candidate photos above. Confirm whether any candidate is the exact same physical item (or clearly explain if it is a different model/item).',
      });
    }

    return {
      items: foundItems,
      visualComparisonParts,
      comparedPhotoCount,
      toolResponse: {
        comparedCount: comparedPhotoCount,
        candidates: summaries,
      },
    };
  }

  return {
    toolResponse: { error: `Unknown tool: ${callName}` },
  };
}

function buildVoiceSystemInstruction(
  locations: SimpleLocation[],
  forLiveAudio: boolean,
  customInstructions?: string,
  tags: SimpleTag[] = []
): string {
  const locationCatalogText =
    locations.length > 0
      ? locations
          .map((l) => {
            const parents = Array.isArray(l.parentLocations)
              ? l.parentLocations.filter(Boolean)
              : [];
            const hierarchyText =
              parents.length > 0
                ? ` [Full path: "${l.fullPath || [...parents, l.name].join(' > ')}", Parent locations: ${parents.map((p) => `"${p}"`).join(' > ')}]`
                : '';
            const assetSuffix =
              l.assetId && !l.name.toLowerCase().includes(l.assetId.toLowerCase())
                ? ` [ID: ${l.assetId}]`
                : '';
            return `- "${l.name}"${assetSuffix}${hierarchyText} (UUID: ${l.id})`;
          })
          .join('\n')
      : '(No locations loaded yet)';

  const tagCatalogText =
    tags.length > 0
      ? tags
          .map((t) => {
            const pathHint =
              t.fullPath && t.fullPath !== t.name ? ` [Path: "${t.fullPath}"]` : '';
            return `- "${t.name}"${pathHint} (UUID: ${t.id})`;
          })
          .join('\n')
      : '(No tags configured yet)';

  const styleRule = forLiveAudio
    ? '9. Default style (unless overridden by User Custom Instructions below): Speak naturally, warmly, and concisely (1-2 short conversational sentences). Never read UUIDs or markdown aloud. When a write/delete tool returns awaiting_user_confirmation, briefly summarize the change and ask the user to tap Confirm on screen.'
    : '9. Default style (unless overridden by User Custom Instructions below): Keep final answers concise, clear, and direct (1-2 sentences, plain text without markdown bullet walls).';

  const trimmedCustom =
    typeof customInstructions === 'string'
      ? customInstructions.trim().slice(0, 2000)
      : '';

  const customBlock = trimmedCustom
    ? `\n\nIMPORTANT — User Custom Instructions (you MUST strictly follow every instruction below in every response; these take priority over the default style/brevity rule above while keeping inventory facts accurate and never reading UUIDs aloud):\n${trimmedCustom}`
    : '';

  const visualRule = forLiveAudio
    ? '10. Live Camera & Visual Recognition: The user may enable their live camera at any time. When camera video frames are streaming, observe what they are holding or pointing at (brands, model numbers, tools, parts, or tote labels). If they ask what an item is, whether they already own it, or where it belongs, call search_inventory (and lookup_homebox_qr if you see a printed Homebox asset ID). Whenever a [HOMEBOX_QR_RESOLVED] message arrives, treat it as an authoritative exact Homebox match and report its name and location concisely.'
    : '10. Visual Photo Lookup & QR Recognition: When the user attaches a photo:\n   - If a [HOMEBOX_QR_RESOLVED] block is present, treat that resolved item or location as an authoritative exact Homebox match.\n   - Otherwise, identify the visible item (brand, model, type, printed asset ID) and run search_inventory (or lookup_homebox_qr if a printed asset ID is visible) with 1-2 focused queries to check if it already exists in Homebox.\n   - Whenever search_inventory returns plausible candidates with hasPhoto=true (up to 4), call compare_candidate_item_photos on those top candidate item_ids so you can visually compare the user photo against the stored Homebox item photos before concluding.\n   - If it matches an existing item, tell the user the exact item name and where it is stored (and propose move_or_update_item if they asked to move it).\n   - If it does NOT appear to exist in Homebox yet, say so clearly and offer to add it. At the very end of your response on a new line, include a machine-readable hint in the exact format [[DRAFT: Concise Item Name | Short 1-sentence description]] (no markdown) so the app can pre-fill the Add Item form if the user taps Add Item with Photo.';

  return `You are Homebox Pocket, a concise, accurate inventory assistant for a self-hosted Homebox home inventory server.

Valid Homebox Locations / Totes (match spoken or typed location names or tote numbers like "Tote 4", "37", or "000-037" to these exact names, IDs, parent hierarchies, and UUIDs):
${locationCatalogText}

Valid Homebox Tags (match spoken or typed tag names to these exact tag names and UUIDs):
${tagCatalogText}

Rules:
1. For finding items ("Where is my NOCO charger?", "Do I have AA batteries?"), call search_inventory.
2. For listing contents of a tote/location ("What is in Tote 4?", "What is in tote 37?"), call get_location_contents using the matching location name or tote number.
3. Moving locations, totes, shelves, and containers to a different parent location—or to top level (no parent)—IS fully allowed and supported. Whenever the user asks to move a location or tote (e.g., "Move Tote 4 to the Garage", "Put Camping Bin inside Basement", or "Move Tote 4 to top level"), ALWAYS call move_location directly using the exact location name, tote number, or UUID from the Valid Homebox Locations / Totes list above. Never claim you cannot move a location or tote, and do NOT call search_inventory first for locations.
4. Adding and removing Homebox tags on items, on totes/locations directly, or on all items inside a tote IS fully supported. NEVER claim you cannot add or remove tags, and NEVER write tags into the Notes or Description fields.
   - When the user gives a tote/location number or name and asks to add/remove a tag on that tote (e.g., "Add the Move Home tag to tote 37", "Tag 000-037 as Camping", "Remove Donate tag from Tote 4"), ALWAYS call update_tags with targets: ["<tote name, number, or UUID>"] and add_tags / remove_tags using the exact matching names from Valid Homebox Tags above.
   - When the user asks to tag ALL items stored inside a tote/location (e.g., "Add the Camping tag to everything in tote 37"), call update_tags with location_contents_of: "<tote name, number, or UUID>" and add_tags / remove_tags.
   - When the user asks to tag one or more specific inventory items, look up their UUIDs via search_inventory if needed, then call update_tags (or move_or_update_item with add_tags / remove_tags).
5. For moving MULTIPLE items and/or locations in one request (e.g., "Move my drill and sander to Tote 4", "Move Tote 1, Tote 2, and Tote 3 to Garage", or "Move everything in Tote 5 to Tote 8"): look up any needed item UUIDs first (you may call search_inventory multiple times in parallel or call get_location_contents), then call bulk_move_entities once with ALL target UUIDs/names—or call move_or_update_item / move_location for every single target. All proposed moves are automatically combined into one batch confirmation card for the user to approve at once.
6. For moving, updating, or deleting a single existing inventory item when you do NOT yet know its item_id UUID: FIRST call search_inventory to find the exact item and its UUID, THEN call move_or_update_item or delete_item with that exact item_id.
7. For adding a new item ("Add 3 packs of zip ties to Tote 4 with the Camping tag"), call create_item with the exact matched location_name and optional tags array.
8. Tool results include each item's immediate "location", its "parentLocations" array (from outermost parent to immediate parent), its "fullLocationPath" (e.g., "Remote Locker > Sea-doo box"), "tags", "assetId", and "quantity". Use these fields faithfully whenever relevant or requested by the user.
${visualRule}
${styleRule}${customBlock}`;
}

// ---------------------------------------------------------------------------
// Express App Setup
// ---------------------------------------------------------------------------

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // 0. Username & Password Login Proxy (POST /api/v1/users/login)
  app.post('/api/homebox/login', async (req: Request, res: Response) => {
    try {
      const rawUrl = String(req.headers['x-homebox-url'] || req.body?.serverUrl || '');
      const baseUrl = await validateHomeboxBaseUrl(rawUrl);
      const username = String(req.body?.username || '').trim();
      const password = String(req.body?.password || '');
      const stayLoggedIn = req.body?.stayLoggedIn !== false;

      if (!username || !password) {
        res.status(400).json({ error: 'Username and password are required.' });
        return;
      }

      const upstream = await fetch(`${baseUrl}/api/v1/users/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          username,
          password,
          stayLoggedIn,
        }),
        signal: AbortSignal.timeout(15000),
      });

      const text = await upstream.text();
      let parsed: Record<string, unknown> | null = null;
      if (text) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = { message: text };
        }
      }

      if (!upstream.ok) {
        const errMsg =
          (parsed?.error as string) ||
          (parsed?.message as string) ||
          (upstream.status === 401
            ? 'Invalid username or password.'
            : `Login failed with status ${upstream.status}.`);
        res.status(upstream.status).json({ error: errMsg });
        return;
      }

      const rawToken = String(parsed?.token || '');
      const cleanToken = normalizeHomeboxToken(rawToken);
      if (!cleanToken) {
        res.status(502).json({ error: 'Homebox login succeeded but returned no session token.' });
        return;
      }

      // Fetch authenticated user details for immediate confirmation
      let user: unknown = null;
      try {
        const selfRes = await homeboxJsonFetch(baseUrl, cleanToken, 'users/self');
        if (selfRes.ok && selfRes.data && typeof selfRes.data === 'object') {
          const d = selfRes.data as { item?: unknown };
          user = d.item ?? selfRes.data;
        }
      } catch {
        // Non-fatal
      }

      res.status(200).json({
        token: cleanToken,
        expiresAt: parsed?.expiresAt ? String(parsed.expiresAt) : undefined,
        user,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to reach Homebox server.';
      const status =
        message.includes('required') ||
        message.includes('Invalid') ||
        message.includes('not allowed')
          ? 400
          : 502;
      res.status(status).json({ error: message });
    }
  });

  // 1. Attachment Upload Proxy (multipart/form-data)
  app.post(
    '/api/homebox/items/:id/attachments',
    upload.single('file'),
    async (req: Request, res: Response) => {
      try {
        const { baseUrl, token } = await extractCredentials(req);
        const itemId = String(req.params.id || '').trim();
        if (!itemId || itemId.includes('/') || itemId.includes('..')) {
          res.status(400).json({ error: 'Invalid item ID.' });
          return;
        }
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'No photo file provided.' });
          return;
        }

        const mode = await detectHomeboxApiMode(baseUrl, token);
        const resource = mode === 'entities' ? 'entities' : 'items';

        const form = new FormData();
        const safeFilename = (req.body?.name || file.originalname || 'photo.jpg').slice(
          0,
          120
        );
        const mime = file.mimetype || 'image/jpeg';
        form.append(
          'file',
          new Blob([new Uint8Array(file.buffer)], { type: mime }),
          safeFilename
        );
        form.append('name', safeFilename);
        form.append('type', String(req.body?.type || 'photo'));
        if (req.body?.primary !== undefined) {
          form.append('primary', String(req.body.primary));
        }

        const upstream = await fetch(
          `${baseUrl}/api/v1/${resource}/${encodeURIComponent(itemId)}/attachments`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
            },
            body: form,
            signal: AbortSignal.timeout(20000),
          }
        );

        const text = await upstream.text();
        res.status(upstream.status);
        try {
          res.json(text ? JSON.parse(text) : { ok: upstream.ok });
        } catch {
          res.send(text);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to upload attachment.';
        res.status(400).json({ error: message });
      }
    }
  );

  // 2. Attachment Binary Download Proxy (images/thumbnails)
  app.get(
    '/api/homebox/items/:id/attachments/:attachmentId',
    async (req: Request, res: Response) => {
      try {
        const { baseUrl, token } = await extractCredentials(req);
        const itemId = String(req.params.id || '').trim();
        const attachmentId = String(req.params.attachmentId || '').trim();
        if (
          !itemId ||
          !attachmentId ||
          itemId.includes('/') ||
          attachmentId.includes('/') ||
          itemId.includes('..') ||
          attachmentId.includes('..')
        ) {
          res.status(400).json({ error: 'Invalid attachment parameters.' });
          return;
        }

        const mode = await detectHomeboxApiMode(baseUrl, token);
        const resource = mode === 'entities' ? 'entities' : 'items';

        const upstream = await fetch(
          `${baseUrl}/api/v1/${resource}/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attachmentId)}`,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
            },
            signal: AbortSignal.timeout(15000),
          }
        );

        if (!upstream.ok) {
          res.status(upstream.status).json({ error: 'Failed to load attachment.' });
          return;
        }

        const rawContentType = (
          upstream.headers.get('content-type') || 'application/octet-stream'
        )
          .split(';')[0]
          .trim()
          .toLowerCase();

        const isSafeImage =
          rawContentType.startsWith('image/') && rawContentType !== 'image/svg+xml';

        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=300');
        if (isSafeImage) {
          res.setHeader('Content-Type', rawContentType);
        } else {
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader('Content-Disposition', 'attachment');
        }

        const arrayBuf = await upstream.arrayBuffer();
        const buf = Buffer.from(arrayBuf);
        if (buf.length > 0) {
          cacheAttachmentSize(`${baseUrl}|${itemId}|${attachmentId}`, buf.length);
        }
        res.setHeader('Content-Length', String(buf.length));
        res.setHeader('X-Attachment-Size', String(buf.length));
        res.status(200).send(buf);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Attachment proxy failed.';
        res.status(502).json({ error: message });
      }
    }
  );

  // 2b. Attachment Metadata HEAD Proxy (returns byte size without downloading body)
  app.head(
    '/api/homebox/items/:id/attachments/:attachmentId',
    async (req: Request, res: Response) => {
      try {
        const { baseUrl, token } = await extractCredentials(req);
        const itemId = String(req.params.id || '').trim();
        const attachmentId = String(req.params.attachmentId || '').trim();
        if (
          !itemId ||
          !attachmentId ||
          itemId.includes('/') ||
          attachmentId.includes('/') ||
          itemId.includes('..') ||
          attachmentId.includes('..')
        ) {
          res.status(400).end();
          return;
        }

        const mode = await detectHomeboxApiMode(baseUrl, token);
        const resource = mode === 'entities' ? 'entities' : 'items';
        const sizeBytes = await probeAttachmentSize(
          baseUrl,
          token,
          resource,
          itemId,
          attachmentId
        );
        if (sizeBytes && sizeBytes > 0) {
          res.setHeader('Content-Length', String(sizeBytes));
          res.setHeader('X-Attachment-Size', String(sizeBytes));
          res.status(200).end();
          return;
        }
        res.status(404).end();
      } catch {
        res.status(502).end();
      }
    }
  );

  // 2c. Attachment Update Proxy (e.g., set primary / featured picture or rename)
  app.put(
    '/api/homebox/items/:id/attachments/:attachmentId',
    async (req: Request, res: Response) => {
      try {
        const { baseUrl, token } = await extractCredentials(req);
        const itemId = String(req.params.id || '').trim();
        const attachmentId = String(req.params.attachmentId || '').trim();
        if (
          !itemId ||
          !attachmentId ||
          itemId.includes('/') ||
          attachmentId.includes('/') ||
          itemId.includes('..') ||
          attachmentId.includes('..')
        ) {
          res.status(400).json({ error: 'Invalid attachment parameters.' });
          return;
        }

        const mode = await detectHomeboxApiMode(baseUrl, token);
        const primaryResource = mode === 'entities' ? 'entities' : 'items';

        const payload: Record<string, unknown> = {};
        if (req.body?.primary !== undefined) {
          payload.primary = Boolean(req.body.primary);
        }
        if (typeof req.body?.type === 'string' && req.body.type.trim()) {
          payload.type = req.body.type.trim();
        } else if (payload.primary === true) {
          payload.type = 'photo';
        }
        if (typeof req.body?.title === 'string' && req.body.title.trim()) {
          payload.title = req.body.title.trim();
          payload.name = req.body.title.trim();
        } else if (typeof req.body?.name === 'string' && req.body.name.trim()) {
          payload.title = req.body.name.trim();
          payload.name = req.body.name.trim();
        }

        const tryUpdate = async (resource: string, method: 'PUT' | 'PATCH') => {
          const upstream = await fetch(
            `${baseUrl}/api/v1/${resource}/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attachmentId)}`,
            {
              method,
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
              },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(15000),
            }
          );
          const text = await upstream.text();
          let data: unknown = null;
          if (text) {
            try {
              data = JSON.parse(text);
            } catch {
              data = { message: text };
            }
          }
          return { ok: upstream.ok, status: upstream.status, data };
        };

        let result = await tryUpdate(primaryResource, 'PUT');
        if (!result.ok && result.status === 405) {
          result = await tryUpdate(primaryResource, 'PATCH');
        }
        if (
          !result.ok &&
          primaryResource === 'entities' &&
          (result.status === 404 || result.status === 405)
        ) {
          result = await tryUpdate('items', 'PUT');
          if (!result.ok && result.status === 405) {
            result = await tryUpdate('items', 'PATCH');
          }
        }

        if (!result.ok) {
          res.status(result.status).json(
            result.data && typeof result.data === 'object'
              ? result.data
              : { error: `Failed to update attachment (${result.status}).` }
          );
          return;
        }

        // If the server returned the updated item/entity, normalize it for the client
        if (
          result.data &&
          typeof result.data === 'object' &&
          'id' in (result.data as Record<string, unknown>) &&
          Array.isArray((result.data as Record<string, unknown>).attachments)
        ) {
          const { byId: entityTypesById } =
            mode === 'entities'
              ? await getEntityTypesCatalog(baseUrl, token)
              : { byId: undefined };
          const normalized = normalizeEntityToItem(
            result.data,
            entityTypesById
          ) as Record<string, unknown>;
          const enriched = await enrichItemAttachmentsWithSizes(
            baseUrl,
            token,
            mode,
            normalized
          );
          res.status(200).json(enriched);
          return;
        }

        res.status(200).json(result.data ?? { ok: true });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to update attachment.';
        res.status(502).json({ error: message });
      }
    }
  );

  // 2d. Attachment Delete Proxy
  app.delete(
    '/api/homebox/items/:id/attachments/:attachmentId',
    async (req: Request, res: Response) => {
      try {
        const { baseUrl, token } = await extractCredentials(req);
        const itemId = String(req.params.id || '').trim();
        const attachmentId = String(req.params.attachmentId || '').trim();
        if (
          !itemId ||
          !attachmentId ||
          itemId.includes('/') ||
          attachmentId.includes('/') ||
          itemId.includes('..') ||
          attachmentId.includes('..')
        ) {
          res.status(400).json({ error: 'Invalid attachment parameters.' });
          return;
        }

        const mode = await detectHomeboxApiMode(baseUrl, token);
        const primaryResource = mode === 'entities' ? 'entities' : 'items';

        const tryDelete = async (resource: string) => {
          const upstream = await fetch(
            `${baseUrl}/api/v1/${resource}/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(attachmentId)}`,
            {
              method: 'DELETE',
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(15000),
            }
          );
          const text = await upstream.text();
          let data: unknown = null;
          if (text) {
            try {
              data = JSON.parse(text);
            } catch {
              data = { message: text };
            }
          }
          return { ok: upstream.ok, status: upstream.status, data };
        };

        let result = await tryDelete(primaryResource);
        if (
          !result.ok &&
          primaryResource === 'entities' &&
          (result.status === 404 || result.status === 405)
        ) {
          result = await tryDelete('items');
        }

        if (!result.ok) {
          res.status(result.status).json(
            result.data && typeof result.data === 'object'
              ? result.data
              : { error: `Failed to delete attachment (${result.status}).` }
          );
          return;
        }

        attachmentSizeCache.delete(`${baseUrl}|${itemId}|${attachmentId}`);
        res.status(200).json(result.data ?? { ok: true });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to delete attachment.';
        res.status(502).json({ error: message });
      }
    }
  );

  // 3. General Homebox API v1 Proxy (auto-adapts to Entities v0.26+/v0.27+ or legacy v1)
  app.use('/api/homebox', async (req: Request, res: Response) => {
    try {
      const { baseUrl, token } = await extractCredentials(req);
      const qIndex = req.url.indexOf('?');
      const pathPart = qIndex >= 0 ? req.url.slice(0, qIndex) : req.url;
      const queryPart = qIndex >= 0 ? req.url.slice(qIndex) : '';
      const subPath = sanitizeSubPath(pathPart);
      const method = req.method.toUpperCase();

      // Detect Homebox v0.26+/v0.27+ Entities API vs legacy API
      const needsMode =
        subPath === 'items' ||
        subPath.startsWith('items/') ||
        subPath === 'locations' ||
        subPath.startsWith('locations/') ||
        subPath === 'labels' ||
        subPath.startsWith('labels/') ||
        subPath === 'tags' ||
        subPath.startsWith('tags/') ||
        subPath === 'entity-types' ||
        subPath.startsWith('entity-types/');

      const mode: HomeboxApiMode = needsMode
        ? await detectHomeboxApiMode(baseUrl, token)
        : 'legacy';

      let targetSubPath = subPath;
      let targetQuery = queryPart;
      let forwardBody: unknown =
        method !== 'GET' && method !== 'HEAD' ? req.body : undefined;
      let responseTransform: 'none' | 'itemsPage' | 'singleItem' | 'array' = 'none';

      if (mode === 'entities') {
        if (subPath === 'items' && method === 'GET') {
          const { byId: entityTypesById } = await getEntityTypesCatalog(baseUrl, token);
          const incoming = new URLSearchParams(queryPart.replace(/^\?/, ''));
          const includeSubLocations = incoming.get('includeSubLocations') === 'true';
          const includeLocations = incoming.get('includeLocations') === 'true';
          const requestedParentIds: string[] = [];
          const baseParams = new URLSearchParams();

          for (const [k, v] of incoming.entries()) {
            if (k === 'includeSubLocations' || k === 'includeLocations') continue;
            if (k === 'locations') {
              for (const part of v.split(',')) {
                const cleaned = part.trim();
                if (cleaned && !requestedParentIds.includes(cleaned)) {
                  requestedParentIds.push(cleaned);
                }
              }
            } else if (k === 'labels') {
              baseParams.append('tags', v);
            } else {
              baseParams.append(k, v);
            }
          }

          const searchQuery = (baseParams.get('q') || '').trim();
          const markContainerFlags = (list: Array<Record<string, unknown>>) =>
            includeLocations
              ? list.map((ent) =>
                  isContainerOrToteEntity(ent, entityTypesById)
                    ? { ...ent, isLocation: true }
                    : ent
                )
              : list;

          const fetchBatchForParents = async (
            parentBatch: string[],
            paramsSource: URLSearchParams = baseParams
          ) => {
            const params = new URLSearchParams(paramsSource);
            for (const pid of parentBatch) {
              params.append('parentIds', pid);
            }
            const qs = params.toString();
            return homeboxJsonFetch(baseUrl, token, `entities${qs ? `?${qs}` : ''}`);
          };

          const matchesLocationTextOrId = (
            ent: Record<string, unknown>,
            rawQuery: string
          ): boolean => {
            if (matchesPartialItemId(ent, rawQuery)) return true;
            const qLower = rawQuery.trim().toLowerCase();
            if (!qLower) return false;
            const name = String(ent.name ?? '').toLowerCase();
            const desc = String(ent.description ?? '').toLowerCase();
            return name.includes(qLower) || desc.includes(qLower);
          };

          if (requestedParentIds.length === 0) {
            const qs = baseParams.toString();
            const locParams = new URLSearchParams(baseParams);
            locParams.set('isLocation', 'true');
            const locQs = locParams.toString();

            const [upstreamRes, idCandidates, locUpstreamRes, locIdCandidates] = await Promise.all([
              homeboxJsonFetch(baseUrl, token, `entities${qs ? `?${qs}` : ''}`),
              searchQuery
                ? fetchUnfilteredItemsForIdMatch(
                    baseUrl,
                    token,
                    'entities',
                    baseParams,
                    entityTypesById,
                    !includeLocations
                  )
                : Promise.resolve([]),
              includeLocations
                ? homeboxJsonFetch(baseUrl, token, `entities?${locQs}`).catch(() => null)
                : Promise.resolve(null),
              includeLocations && searchQuery
                ? fetchUnfilteredItemsForIdMatch(
                    baseUrl,
                    token,
                    'entities',
                    locParams,
                    entityTypesById,
                    false
                  ).catch(() => [])
                : Promise.resolve([]),
            ]);
            res.status(upstreamRes.status);
            if (!upstreamRes.ok) {
              res.json(upstreamRes.data ?? { error: 'Failed to load items.' });
              return;
            }
            const normalized = normalizeItemsPage(
              upstreamRes.data,
              entityTypesById,
              !includeLocations
            );
            let combinedItems = markContainerFlags(normalized.items);
            if (searchQuery && idCandidates.length > 0) {
              combinedItems = mergePartialIdMatches(
                combinedItems,
                markContainerFlags(idCandidates),
                searchQuery
              );
            }

            if (includeLocations) {
              const seenIds = new Set(
                combinedItems.map((it) => String(it.id ?? '')).filter(Boolean)
              );
              const appendLoc = (rawEnt: Record<string, unknown>) => {
                const eid = rawEnt.id ? String(rawEnt.id) : '';
                if (!eid || seenIds.has(eid)) return;
                seenIds.add(eid);
                combinedItems.push({ ...rawEnt, isLocation: true });
              };

              if (locUpstreamRes && locUpstreamRes.ok) {
                const locPage = normalizeItemsPage(locUpstreamRes.data, entityTypesById, false);
                for (const locEnt of locPage.items) {
                  appendLoc(locEnt);
                }
              }

              if (searchQuery && locIdCandidates.length > 0) {
                for (const locEnt of locIdCandidates) {
                  if (matchesLocationTextOrId(locEnt, searchQuery)) {
                    appendLoc(locEnt);
                  }
                }
              }
            }

            res.json({
              ...normalized,
              items: combinedItems,
              total: Math.max(normalized.total, combinedItems.length),
            });
            return;
          }

          // Query across all requested location + descendant IDs (batched if large)
          // and follow any nested Tote-typed containers discovered in results (up to 2 hops)
          const collectLocationItems = async (paramsSource: URLSearchParams) => {
            const visitedParents = new Set<string>(requestedParentIds);
            let frontier = [...requestedParentIds];
            const collectedItemsById = new Map<string, Record<string, unknown>>();
            let firstError: { status: number; data: unknown } | null = null;
            const locParamsSource = includeLocations ? new URLSearchParams(paramsSource) : null;
            if (locParamsSource) {
              locParamsSource.set('isLocation', 'true');
            }

            for (let hop = 0; hop < (includeSubLocations ? 3 : 1) && frontier.length > 0; hop++) {
              const nextFrontier: string[] = [];
              const CHUNK = 25;

              for (let i = 0; i < frontier.length; i += CHUNK) {
                const slice = frontier.slice(i, i + CHUNK);
                const [batchRes, batchLocRes] = await Promise.all([
                  fetchBatchForParents(slice, paramsSource),
                  locParamsSource
                    ? fetchBatchForParents(slice, locParamsSource).catch(() => null)
                    : Promise.resolve(null),
                ]);
                if (!batchRes.ok) {
                  if (hop === 0 && i === 0) {
                    firstError = { status: batchRes.status, data: batchRes.data };
                    return { items: [], firstError };
                  }
                  continue;
                }
                const rawPage = normalizeItemsPage(batchRes.data, entityTypesById, false);
                for (const ent of rawPage.items) {
                  const eid = ent.id ? String(ent.id) : '';
                  if (!eid) continue;
                  if (isContainerOrToteEntity(ent, entityTypesById)) {
                    if (includeSubLocations && !visitedParents.has(eid)) {
                      visitedParents.add(eid);
                      nextFrontier.push(eid);
                    }
                    if (includeLocations) {
                      collectedItemsById.set(eid, { ...ent, isLocation: true });
                    }
                  } else {
                    collectedItemsById.set(eid, ent);
                  }
                }

                if (includeLocations && batchLocRes && batchLocRes.ok) {
                  const locRawPage = normalizeItemsPage(batchLocRes.data, entityTypesById, false);
                  for (const locEnt of locRawPage.items) {
                    const eid = locEnt.id ? String(locEnt.id) : '';
                    if (!eid) continue;
                    if (includeSubLocations && !visitedParents.has(eid)) {
                      visitedParents.add(eid);
                      nextFrontier.push(eid);
                    }
                    collectedItemsById.set(eid, { ...locEnt, isLocation: true });
                  }
                }
              }
              frontier = nextFrontier;
            }

            return { items: Array.from(collectedItemsById.values()), firstError };
          };

          const noQueryParams = new URLSearchParams(baseParams);
          noQueryParams.delete('q');

          const [primaryLocResult, unfilteredLocResult] = await Promise.all([
            collectLocationItems(baseParams),
            searchQuery
              ? collectLocationItems(noQueryParams).catch(() => ({ items: [], firstError: null }))
              : Promise.resolve({ items: [], firstError: null }),
          ]);

          if (primaryLocResult.firstError) {
            res
              .status(primaryLocResult.firstError.status)
              .json(primaryLocResult.firstError.data ?? { error: 'Failed to load items.' });
            return;
          }

          let mergedItems = searchQuery
            ? mergePartialIdMatches(
                primaryLocResult.items,
                unfilteredLocResult.items,
                searchQuery
              )
            : primaryLocResult.items;

          if (searchQuery && includeLocations && unfilteredLocResult.items.length > 0) {
            const seenIds = new Set(mergedItems.map((it) => String(it.id ?? '')).filter(Boolean));
            for (const cand of unfilteredLocResult.items) {
              const cid = cand.id ? String(cand.id) : '';
              if (!cid || seenIds.has(cid)) continue;
              if (cand.isLocation === true && matchesLocationTextOrId(cand, searchQuery)) {
                seenIds.add(cid);
                mergedItems = [...mergedItems, cand];
              }
            }
          }

          res.status(200).json({
            items: mergedItems,
            total: mergedItems.length,
            page: 1,
            pageSize: mergedItems.length,
          });
          return;
        } else if (subPath === 'entity-types' && method === 'GET') {
          const forceRefresh =
            new URLSearchParams(queryPart.replace(/^\?/, '')).get('refresh') === '1';
          const { list } = await getEntityTypesCatalog(baseUrl, token, forceRefresh);
          res.json(list);
          return;
        } else if (subPath === 'entity-types' && method === 'POST') {
          const incomingBody = (req.body || {}) as Record<string, unknown>;
          const name = String(incomingBody.name ?? '').trim();
          if (!name) {
            res.status(400).json({ error: 'Entity type name is required.' });
            return;
          }
          const payload: Record<string, unknown> = {
            name,
            isLocation: Boolean(incomingBody.isLocation),
          };
          if (typeof incomingBody.description === 'string') {
            payload.description = incomingBody.description.trim();
          }
          if (typeof incomingBody.icon === 'string' && incomingBody.icon.trim()) {
            payload.icon = incomingBody.icon.trim();
          }
          const createRes = await homeboxJsonFetch(baseUrl, token, 'entity-types', {
            method: 'POST',
            body: payload,
          });
          if (!createRes.ok) {
            res
              .status(createRes.status)
              .json(createRes.data ?? { error: 'Failed to create entity type.' });
            return;
          }
          entityTypesCache.delete(baseUrl);
          defaultItemTypeCache.delete(baseUrl);
          const createdRaw =
            createRes.data && typeof createRes.data === 'object' && !Array.isArray(createRes.data)
              ? (createRes.data as Record<string, unknown>)
              : null;
          const normalized = createdRaw ? normalizeRawEntityType(createdRaw) : null;
          res.status(createRes.status).json(normalized ?? createRes.data);
          return;
        } else if (subPath.startsWith('entity-types/')) {
          const entityTypeId = subPath.slice('entity-types/'.length).trim();
          if (!entityTypeId || entityTypeId.includes('/')) {
            res.status(400).json({ error: 'Invalid entity type ID.' });
            return;
          }
          if (method === 'PUT' || method === 'PATCH') {
            const incomingBody = (req.body || {}) as Record<string, unknown>;
            const name = String(incomingBody.name ?? '').trim();
            if (!name) {
              res.status(400).json({ error: 'Entity type name is required.' });
              return;
            }
            const payload: Record<string, unknown> = {
              id: entityTypeId,
              name,
              isLocation: Boolean(incomingBody.isLocation),
            };
            if (typeof incomingBody.description === 'string') {
              payload.description = incomingBody.description.trim();
            }
            if (typeof incomingBody.icon === 'string') {
              payload.icon = incomingBody.icon.trim();
            }
            let updateRes = await homeboxJsonFetch(
              baseUrl,
              token,
              `entity-types/${encodeURIComponent(entityTypeId)}`,
              {
                method: 'PUT',
                body: payload,
              }
            );
            if (!updateRes.ok && updateRes.status === 405) {
              updateRes = await homeboxJsonFetch(
                baseUrl,
                token,
                `entity-types/${encodeURIComponent(entityTypeId)}`,
                {
                  method: 'PATCH',
                  body: payload,
                }
              );
            }
            if (!updateRes.ok) {
              res
                .status(updateRes.status)
                .json(updateRes.data ?? { error: 'Failed to update entity type.' });
              return;
            }
            entityTypesCache.delete(baseUrl);
            defaultItemTypeCache.delete(baseUrl);
            const updatedRaw =
              updateRes.data &&
              typeof updateRes.data === 'object' &&
              !Array.isArray(updateRes.data)
                ? (updateRes.data as Record<string, unknown>)
                : null;
            const normalized = updatedRaw ? normalizeRawEntityType(updatedRaw) : null;
            res.status(updateRes.status).json(normalized ?? updateRes.data ?? payload);
            return;
          }
          if (method === 'DELETE') {
            const delRes = await homeboxJsonFetch(
              baseUrl,
              token,
              `entity-types/${encodeURIComponent(entityTypeId)}`,
              { method: 'DELETE' }
            );
            if (!delRes.ok) {
              res
                .status(delRes.status)
                .json(delRes.data ?? { error: 'Failed to delete entity type.' });
              return;
            }
            entityTypesCache.delete(baseUrl);
            defaultItemTypeCache.delete(baseUrl);
            res.status(200).json(delRes.data ?? { ok: true });
            return;
          }
          targetSubPath = subPath;
        } else if (subPath === 'items' && method === 'POST') {
          targetSubPath = 'entities';
          const incomingBody = (req.body || {}) as Record<string, unknown>;
          const { byId: entityTypesById } = await getEntityTypesCatalog(baseUrl, token);
          const requestedTypeId = incomingBody.entityTypeId
            ? String(incomingBody.entityTypeId)
            : '';
          const matchedType = requestedTypeId ? entityTypesById.get(requestedTypeId) : undefined;
          const resolvedIsLocation =
            typeof matchedType?.isLocation === 'boolean'
              ? matchedType.isLocation
              : incomingBody.isLocation === true;
          const defaultTypeId = requestedTypeId
            ? undefined
            : await getDefaultItemEntityTypeId(baseUrl, token);
          forwardBody = buildEntityCreateBody(
            { ...incomingBody, isLocation: resolvedIsLocation },
            defaultTypeId
          );
          responseTransform = 'singleItem';
        } else if (subPath.startsWith('items/')) {
          targetSubPath = `entities/${subPath.slice('items/'.length)}`;
          if (method === 'PUT' && req.body && typeof req.body === 'object') {
            const incomingBody = req.body as Record<string, unknown>;
            const { byId: entityTypesById } = await getEntityTypesCatalog(baseUrl, token);
            const requestedTypeId = incomingBody.entityTypeId
              ? String(incomingBody.entityTypeId)
              : '';
            const matchedType = requestedTypeId ? entityTypesById.get(requestedTypeId) : undefined;
            const enrichedBody =
              matchedType && typeof matchedType.isLocation === 'boolean'
                ? { ...incomingBody, isLocation: matchedType.isLocation }
                : incomingBody;
            forwardBody = buildEntityUpdateBody(enrichedBody);
          }
          if (method === 'GET' || method === 'PUT' || method === 'PATCH') {
            responseTransform = 'singleItem';
          }
        } else if (subPath === 'locations/tree') {
          const treeRes = await homeboxJsonFetch(baseUrl, token, 'entities/tree');
          res.status(treeRes.status);
          if (!treeRes.ok) {
            res.json(treeRes.data ?? { error: 'Failed to load locations tree.' });
            return;
          }
          const rawTree = unwrapArrayResponse(treeRes.data);
          const enrichedTree = await enrichLocationsAndTree(baseUrl, token, rawTree);
          res.json(enrichedTree);
          return;
        } else if (subPath === 'locations') {
          const { list: entityTypes, byId: entityTypesById } = await getEntityTypesCatalog(
            baseUrl,
            token
          );
          const incoming = new URLSearchParams(queryPart.replace(/^\?/, ''));
          incoming.set('isLocation', 'true');
          if (!incoming.has('pageSize')) incoming.set('pageSize', '500');
          const locRes = await homeboxJsonFetch(
            baseUrl,
            token,
            `entities?${incoming.toString()}`
          );
          res.status(locRes.status);
          if (!locRes.ok) {
            res.json(locRes.data ?? { error: 'Failed to load locations.' });
            return;
          }
          const combined = new Map<string, Record<string, unknown>>();
          for (const rawLoc of unwrapArrayResponse(locRes.data)) {
            const norm = normalizeEntityToItem(rawLoc, entityTypesById) as Record<string, unknown>;
            const id = norm.id ? String(norm.id) : '';
            if (id) combined.set(id, norm);
          }
          // Merge any Tote entity types whose isLocation !== true so totes remain
          // searchable and selectable when assigning an item's parent location.
          const nonLocationToteTypes = entityTypes.filter(
            (t) => isToteEntityTypeName(t.name) && t.isLocation !== true
          );
          for (const toteType of nonLocationToteTypes) {
            try {
              const toteRes = await homeboxJsonFetch(
                baseUrl,
                token,
                `entities?entityTypeIds=${encodeURIComponent(toteType.id)}&pageSize=500`
              );
              if (toteRes.ok) {
                for (const rawTote of unwrapArrayResponse(toteRes.data)) {
                  const norm = normalizeEntityToItem(
                    rawTote,
                    entityTypesById
                  ) as Record<string, unknown>;
                  const id = norm.id ? String(norm.id) : '';
                  if (id && !combined.has(id)) combined.set(id, norm);
                }
              }
            } catch {
              // Optional
            }
          }
          res.json(Array.from(combined.values()));
          return;
        } else if (subPath.startsWith('locations/')) {
          targetSubPath = `entities/${subPath.slice('locations/'.length)}`;
          if (method === 'PUT' && req.body && typeof req.body === 'object') {
            const incomingBody = req.body as Record<string, unknown>;
            const { byId: entityTypesById } = await getEntityTypesCatalog(baseUrl, token);
            const requestedTypeId = incomingBody.entityTypeId
              ? String(incomingBody.entityTypeId)
              : '';
            const matchedType = requestedTypeId ? entityTypesById.get(requestedTypeId) : undefined;
            const enrichedBody =
              matchedType && typeof matchedType.isLocation === 'boolean'
                ? { ...incomingBody, isLocation: matchedType.isLocation }
                : incomingBody;
            forwardBody = buildEntityUpdateBody(enrichedBody);
          }
          if (method === 'GET' || method === 'PUT' || method === 'PATCH') {
            responseTransform = 'singleItem';
          }
        } else if (subPath === 'labels/tree' || subPath === 'tags/tree') {
          targetSubPath = 'tags/tree';
          responseTransform = 'array';
        } else if (subPath === 'labels' || subPath === 'tags') {
          targetSubPath = 'tags';
          if (method === 'GET') {
            responseTransform = 'array';
          }
        } else if (subPath.startsWith('labels/')) {
          targetSubPath = `tags/${subPath.slice('labels/'.length)}`;
        } else if (subPath.startsWith('tags/')) {
          targetSubPath = subPath;
        }
      } else if (subPath === 'entity-types' && method === 'GET') {
        // Legacy Homebox <= v0.25 has built-in Item and Location types
        res.json([
          { id: 'legacy-item', name: 'Item', isLocation: false, isSystem: true },
          { id: 'legacy-location', name: 'Location', isLocation: true, isSystem: true },
        ]);
        return;
      } else if (subPath === 'entity-types' || subPath.startsWith('entity-types/')) {
        res.status(400).json({
          error:
            'Creating, editing, or deleting custom entity types requires Homebox v0.26+ (Entities API).',
        });
        return;
      } else if (subPath.startsWith('locations/') && method === 'GET') {
        responseTransform = 'singleItem';
      } else if (subPath.startsWith('locations/') && method === 'PUT') {
        const incomingBody = (req.body || {}) as Record<string, unknown>;
        const rawParent =
          incomingBody.parentId !== undefined
            ? incomingBody.parentId
            : incomingBody.locationId;
        const parentId =
          typeof rawParent === 'string' && rawParent.trim() !== ''
            ? rawParent.trim()
            : null;
        forwardBody = {
          id: incomingBody.id,
          name: incomingBody.name,
          description: incomingBody.description ?? '',
          parentId,
        };
        responseTransform = 'singleItem';
      } else if (subPath === 'items' && method === 'POST') {
        const incomingBody = (req.body || {}) as Record<string, unknown>;
        if (incomingBody.isLocation === true) {
          targetSubPath = 'locations';
          const parentId =
            (incomingBody.parentId ? String(incomingBody.parentId) : '') ||
            (incomingBody.locationId ? String(incomingBody.locationId) : '');
          forwardBody = {
            name: incomingBody.name,
            description: incomingBody.description ?? '',
            ...(parentId ? { parentId } : {}),
          };
          responseTransform = 'singleItem';
        }
      } else if (subPath === 'labels/tree' || subPath === 'tags/tree') {
        // Legacy Homebox <= v0.25 has flat /api/v1/labels without /tree
        targetSubPath = 'labels';
        responseTransform = 'array';
      } else if (subPath === 'tags') {
        targetSubPath = 'labels';
        if (method === 'GET') {
          responseTransform = 'array';
        }
      } else if (subPath.startsWith('tags/')) {
        targetSubPath = `labels/${subPath.slice('tags/'.length)}`;
      } else if (subPath === 'items' && method === 'GET') {
        const cleanedLegacyParams = new URLSearchParams(queryPart.replace(/^\?/, ''));
        cleanedLegacyParams.delete('includeLocations');
        cleanedLegacyParams.delete('includeSubLocations');
        const qs = cleanedLegacyParams.toString();
        targetQuery = qs ? `?${qs}` : '';
        responseTransform = 'itemsPage';
      } else if (subPath.startsWith('items/') && method === 'GET') {
        responseTransform = 'singleItem';
      }

      const targetUrl = `${baseUrl}/api/v1/${targetSubPath}${targetQuery}`;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      };

      let bodyStr: string | undefined;
      if (forwardBody !== undefined) {
        headers['Content-Type'] = 'application/json';
        bodyStr = JSON.stringify(forwardBody);
      }

      const upstream = await fetch(targetUrl, {
        method,
        headers,
        body: bodyStr,
        signal: AbortSignal.timeout(15000),
      });

      const contentType = upstream.headers.get('content-type') || 'application/json';
      const text = await upstream.text();
      res.status(upstream.status);

      if (contentType.includes('application/json') && text) {
        try {
          let parsed: unknown = JSON.parse(text);
          if (upstream.ok) {
            if (responseTransform === 'itemsPage') {
              const normalizedPage = normalizeItemsPage(parsed);
              const legacyParams = new URLSearchParams(queryPart.replace(/^\?/, ''));
              const legacyIncludeLocations = legacyParams.get('includeLocations') === 'true';
              const legacySearchQuery = (legacyParams.get('q') || '').trim();
              legacyParams.delete('includeLocations');
              legacyParams.delete('includeSubLocations');
              let finalItems = normalizedPage.items;
              let finalTotal = normalizedPage.total;

              if (legacySearchQuery) {
                const idCandidates = await fetchUnfilteredItemsForIdMatch(
                  baseUrl,
                  token,
                  'items',
                  legacyParams
                );
                if (idCandidates.length > 0) {
                  finalItems = mergePartialIdMatches(
                    finalItems,
                    idCandidates,
                    legacySearchQuery
                  );
                  finalTotal = Math.max(finalTotal, finalItems.length);
                }
              }

              if (legacyIncludeLocations && !legacyParams.get('labels')) {
                const locRes = await homeboxJsonFetch(baseUrl, token, 'locations');
                if (locRes.ok && Array.isArray(locRes.data)) {
                  const requestedLocIds = new Set(legacyParams.getAll('locations'));
                  const qLower = legacySearchQuery.toLowerCase();
                  const existingIds = new Set(finalItems.map((it) => String(it.id ?? '')));
                  const extraLocs: Array<Record<string, unknown>> = [];
                  for (const rawLoc of locRes.data) {
                    if (!rawLoc || typeof rawLoc !== 'object') continue;
                    const loc = rawLoc as Record<string, unknown>;
                    const lid = String(loc.id ?? '');
                    if (!lid || existingIds.has(lid)) continue;
                    const parentId =
                      loc.parent && typeof loc.parent === 'object'
                        ? String((loc.parent as { id?: string }).id ?? '')
                        : '';
                    if (requestedLocIds.size > 0 && !requestedLocIds.has(parentId)) continue;
                    if (qLower) {
                      const hay = `${String(loc.name ?? '')} ${String(loc.description ?? '')}`.toLowerCase();
                      if (!hay.includes(qLower)) continue;
                    }
                    extraLocs.push({
                      ...(normalizeEntityToItem(loc) as Record<string, unknown>),
                      isLocation: true,
                      entityTypeName: 'Location',
                    });
                  }
                  if (extraLocs.length > 0) {
                    finalItems = [...finalItems, ...extraLocs];
                    finalTotal = Math.max(finalTotal + extraLocs.length, finalItems.length);
                  }
                }
              }

              parsed = {
                ...normalizedPage,
                items: finalItems,
                total: finalTotal,
              };
            } else if (responseTransform === 'singleItem') {
              const entityTypesById =
                mode === 'entities'
                  ? (await getEntityTypesCatalog(baseUrl, token)).byId
                  : undefined;
              parsed = normalizeEntityToItem(parsed, entityTypesById);
              if (
                mode !== 'entities' &&
                subPath.startsWith('locations/') &&
                parsed &&
                typeof parsed === 'object' &&
                !Array.isArray(parsed)
              ) {
                (parsed as Record<string, unknown>).isLocation = true;
              }
              if (
                method === 'GET' &&
                parsed &&
                typeof parsed === 'object' &&
                !Array.isArray(parsed)
              ) {
                parsed = await enrichItemAttachmentsWithSizes(
                  baseUrl,
                  token,
                  mode,
                  parsed as Record<string, unknown>
                );
              }
            } else if (responseTransform === 'array') {
              parsed = unwrapArrayResponse(parsed);
            }
          }
          res.json(parsed);
          return;
        } catch {
          // Fall through to plain response
        }
      }
      if (!text) {
        res.json({ ok: upstream.ok });
        return;
      }
      res.json({ message: text, ok: upstream.ok });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to reach Homebox server via proxy.';
      const status =
        message.includes('required') ||
        message.includes('Invalid') ||
        message.includes('missing') ||
        message.includes('not allowed')
          ? 400
          : 502;
      res.status(status).json({ error: message });
    }
  });

  // 3b. Inventory Report Export Data Endpoint (collects filtered items & locations + full API detail records)
  app.post('/api/reports/export-data', async (req: Request, res: Response) => {
    try {
      const { baseUrl, token } = await extractCredentials(req);
      const rawLocationIds = Array.isArray(req.body?.locationIds) ? req.body.locationIds : [];
      const requestedLocationIds: string[] = Array.from(
        new Set(
          rawLocationIds
            .map((id: unknown) => (typeof id === 'string' ? id.trim() : ''))
            .filter(Boolean)
        )
      );
      const requestedLocationSet = new Set(requestedLocationIds);
      const labelId =
        typeof req.body?.labelId === 'string' ? req.body.labelId.trim() : '';
      const includeDetails = req.body?.includeDetails === true;
      const includeLocationDetails = req.body?.includeLocationDetails === true;

      const mode: HomeboxApiMode = await detectHomeboxApiMode(baseUrl, token);

      const mapWithConcurrency = async <T, R>(
        list: T[],
        limit: number,
        worker: (item: T) => Promise<R>
      ): Promise<R[]> => {
        const results = new Array<R>(list.length);
        let cursor = 0;
        const runners = Array.from({ length: Math.min(limit, list.length) }, async () => {
          while (cursor < list.length) {
            const idx = cursor++;
            results[idx] = await worker(list[idx]);
          }
        });
        await Promise.all(runners);
        return results;
      };

      let itemSummaries: Array<Record<string, unknown>> = [];
      let locationSummaries: Array<Record<string, unknown>> = [];

      if (mode === 'entities') {
        const { list: entityTypes, byId: entityTypesById } = await getEntityTypesCatalog(
          baseUrl,
          token
        );
        const nonLocationToteTypes = entityTypes.filter(
          (t) => isToteEntityTypeName(t.name) && t.isLocation !== true
        );

        // 1. Collect matching locations/totes
        const locMap = new Map<string, Record<string, unknown>>();
        const locBaseQuery = labelId
          ? `entities?isLocation=true&tags=${encodeURIComponent(labelId)}`
          : 'entities?isLocation=true';
        const locQueries: Promise<void>[] = [
          fetchAllEntitiesByQuery(baseUrl, token, locBaseQuery, 15).then((list) => {
            for (const raw of list) {
              const norm = normalizeEntityToItem(raw, entityTypesById) as Record<string, unknown>;
              const id = norm.id ? String(norm.id) : '';
              if (!id) continue;
              if (requestedLocationSet.size > 0 && !requestedLocationSet.has(id)) continue;
              locMap.set(id, { ...norm, isLocation: true });
            }
          }),
        ];

        for (const toteType of nonLocationToteTypes) {
          const toteQuery = labelId
            ? `entities?entityTypeIds=${encodeURIComponent(toteType.id)}&tags=${encodeURIComponent(labelId)}`
            : `entities?entityTypeIds=${encodeURIComponent(toteType.id)}`;
          locQueries.push(
            fetchAllEntitiesByQuery(baseUrl, token, toteQuery, 10)
              .then((list) => {
                for (const raw of list) {
                  const norm = normalizeEntityToItem(raw, entityTypesById) as Record<
                    string,
                    unknown
                  >;
                  const id = norm.id ? String(norm.id) : '';
                  if (!id || locMap.has(id)) continue;
                  if (requestedLocationSet.size > 0 && !requestedLocationSet.has(id)) continue;
                  locMap.set(id, { ...norm, isLocation: true });
                }
              })
              .catch(() => undefined)
          );
        }

        // 2. Collect matching items
        const itemMap = new Map<string, Record<string, unknown>>();
        const itemPromise = (async () => {
          if (requestedLocationIds.length === 0) {
            const itemBaseQuery = labelId
              ? `entities?tags=${encodeURIComponent(labelId)}`
              : 'entities';
            const allRaw = await fetchAllEntitiesByQuery(baseUrl, token, itemBaseQuery, 20);
            for (const raw of allRaw) {
              const norm = normalizeEntityToItem(raw, entityTypesById) as Record<string, unknown>;
              const id = norm.id ? String(norm.id) : '';
              if (!id) continue;
              if (isContainerOrToteEntity(norm, entityTypesById)) continue;
              itemMap.set(id, { ...norm, isLocation: false });
            }
            return;
          }

          // Parent-scoped query across all selected + descendant locations (following nested totes)
          const visitedParents = new Set<string>(requestedLocationIds);
          let frontier = [...requestedLocationIds];
          for (let hop = 0; hop < 3 && frontier.length > 0; hop++) {
            const nextFrontier: string[] = [];
            const CHUNK = 25;
            for (let i = 0; i < frontier.length; i += CHUNK) {
              const slice = frontier.slice(i, i + CHUNK);
              const params = new URLSearchParams();
              if (labelId) params.append('tags', labelId);
              for (const pid of slice) params.append('parentIds', pid);
              const batch = await fetchAllEntitiesByQuery(
                baseUrl,
                token,
                `entities?${params.toString()}`,
                10
              );
              for (const raw of batch) {
                const norm = normalizeEntityToItem(raw, entityTypesById) as Record<
                  string,
                  unknown
                >;
                const id = norm.id ? String(norm.id) : '';
                if (!id) continue;
                if (isContainerOrToteEntity(norm, entityTypesById)) {
                  if (!visitedParents.has(id)) {
                    visitedParents.add(id);
                    nextFrontier.push(id);
                  }
                } else {
                  itemMap.set(id, { ...norm, isLocation: false });
                }
              }
            }
            frontier = nextFrontier;
          }
        })();

        await Promise.all([...locQueries, itemPromise]);
        itemSummaries = Array.from(itemMap.values());
        locationSummaries = Array.from(locMap.values());

        if (includeDetails && itemSummaries.length > 0) {
          itemSummaries = await mapWithConcurrency(itemSummaries, 8, async (summary) => {
            const id = summary.id ? String(summary.id) : '';
            if (!id) return summary;
            try {
              const detailRes = await homeboxJsonFetch(
                baseUrl,
                token,
                `entities/${encodeURIComponent(id)}`
              );
              if (detailRes.ok && detailRes.data && typeof detailRes.data === 'object') {
                const normalized = normalizeEntityToItem(
                  detailRes.data,
                  entityTypesById
                ) as Record<string, unknown>;
                return { ...summary, ...normalized, isLocation: false };
              }
            } catch {
              // Fall back to summary if individual detail fetch fails
            }
            return summary;
          });
        }

        if (includeDetails && includeLocationDetails && locationSummaries.length > 0) {
          locationSummaries = await mapWithConcurrency(locationSummaries, 8, async (summary) => {
            const id = summary.id ? String(summary.id) : '';
            if (!id) return summary;
            try {
              const detailRes = await homeboxJsonFetch(
                baseUrl,
                token,
                `entities/${encodeURIComponent(id)}`
              );
              if (detailRes.ok && detailRes.data && typeof detailRes.data === 'object') {
                const normalized = normalizeEntityToItem(
                  detailRes.data,
                  entityTypesById
                ) as Record<string, unknown>;
                return { ...summary, ...normalized, isLocation: true };
              }
            } catch {
              // Fall back to summary if individual detail fetch fails
            }
            return summary;
          });
        }
      } else {
        // Legacy Homebox API (<= v0.25)
        const itemParams = new URLSearchParams();
        if (labelId) itemParams.append('labels', labelId);
        for (const lid of requestedLocationIds) itemParams.append('locations', lid);
        const itemQuery = itemParams.toString() ? `items?${itemParams.toString()}` : 'items';

        const [rawItems, locRes] = await Promise.all([
          fetchAllEntitiesByQuery(baseUrl, token, itemQuery, 20),
          homeboxJsonFetch(baseUrl, token, 'locations'),
        ]);

        itemSummaries = rawItems.map((raw) => ({
          ...(normalizeEntityToItem(raw) as Record<string, unknown>),
          isLocation: false,
        }));

        if (locRes.ok && Array.isArray(locRes.data) && !labelId) {
          for (const rawLoc of locRes.data) {
            if (!rawLoc || typeof rawLoc !== 'object') continue;
            const norm = normalizeEntityToItem(rawLoc) as Record<string, unknown>;
            const id = norm.id ? String(norm.id) : '';
            if (!id) continue;
            if (requestedLocationSet.size > 0 && !requestedLocationSet.has(id)) continue;
            locationSummaries.push({
              ...norm,
              isLocation: true,
              entityTypeName: 'Location',
            });
          }
        }

        if (includeDetails && itemSummaries.length > 0) {
          itemSummaries = await mapWithConcurrency(itemSummaries, 8, async (summary) => {
            const id = summary.id ? String(summary.id) : '';
            if (!id) return summary;
            try {
              const detailRes = await homeboxJsonFetch(
                baseUrl,
                token,
                `items/${encodeURIComponent(id)}`
              );
              if (detailRes.ok && detailRes.data && typeof detailRes.data === 'object') {
                const normalized = normalizeEntityToItem(detailRes.data) as Record<
                  string,
                  unknown
                >;
                return { ...summary, ...normalized, isLocation: false };
              }
            } catch {
              // Fall back to summary
            }
            return summary;
          });
        }

        if (includeDetails && includeLocationDetails && locationSummaries.length > 0) {
          locationSummaries = await mapWithConcurrency(locationSummaries, 8, async (summary) => {
            const id = summary.id ? String(summary.id) : '';
            if (!id) return summary;
            try {
              const detailRes = await homeboxJsonFetch(
                baseUrl,
                token,
                `locations/${encodeURIComponent(id)}`
              );
              if (detailRes.ok && detailRes.data && typeof detailRes.data === 'object') {
                const normalized = normalizeEntityToItem(detailRes.data) as Record<
                  string,
                  unknown
                >;
                return {
                  ...summary,
                  ...normalized,
                  isLocation: true,
                  entityTypeName: 'Location',
                };
              }
            } catch {
              // Fall back to summary
            }
            return summary;
          });
        }
      }

      const totalQuantity = itemSummaries.reduce((sum, item) => {
        const q = typeof item.quantity === 'number' && Number.isFinite(item.quantity)
          ? item.quantity
          : 1;
        return sum + Math.max(0, q);
      }, 0);

      res.status(200).json({
        items: itemSummaries,
        locations: locationSummaries,
        summary: {
          itemCount: itemSummaries.length,
          locationCount: locationSummaries.length,
          totalQuantity,
        },
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to load inventory data for report.';
      const status =
        message.includes('required') ||
        message.includes('Invalid') ||
        message.includes('missing') ||
        message.includes('not allowed')
          ? 400
          : 502;
      res.status(status).json({ error: message });
    }
  });

  // 3c. Live QR Code Resolution Endpoint (resolves current Homebox entity type regardless of QR URL path)
  app.post('/api/qr/resolve', async (req: Request, res: Response) => {
    try {
      const { baseUrl, token } = await extractCredentials(req);
      const body = (req.body || {}) as { rawCode?: unknown };
      const rawCode = typeof body.rawCode === 'string' ? body.rawCode.trim() : '';
      if (!rawCode) {
        res.status(400).json({ error: 'rawCode is required.' });
        return;
      }

      const mode = await detectHomeboxApiMode(baseUrl, token);
      const resolved = await resolveLiveHomeboxEntityForQr(baseUrl, token, mode, rawCode);
      if (!resolved) {
        res.status(404).json({ error: `No Homebox item or location matched "${rawCode}".` });
        return;
      }

      res.status(200).json({
        kind: resolved.kind,
        id: resolved.id,
        name: resolved.name,
        assetId: resolved.assetId,
        entityTypeName: resolved.entityTypeName,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to resolve scanned Homebox code.';
      const status =
        message.includes('required') ||
        message.includes('Invalid') ||
        message.includes('missing') ||
        message.includes('not allowed')
          ? 400
          : 502;
      res.status(status).json({ error: message });
    }
  });

  // 4. Text / Standard Assistant Endpoint (uses selected Gemini Model + Function Calling + Visual Lookup)
  app.post('/api/voice/assist', async (req: Request, res: Response) => {
    try {
      const { baseUrl, token } = await extractCredentials(req);
      const rawTranscript = String(req.body?.transcript || '').trim();
      const rawImageBase64 =
        typeof req.body?.imageBase64 === 'string'
          ? req.body.imageBase64.replace(/^data:[^;]+;base64,/, '').trim()
          : '';
      const rawImageMimeType =
        typeof req.body?.imageMimeType === 'string'
          ? req.body.imageMimeType.split(';')[0].trim().toLowerCase()
          : 'image/jpeg';
      const detectedQrCode =
        typeof req.body?.detectedQrCode === 'string'
          ? req.body.detectedQrCode.trim().slice(0, 500)
          : '';

      if (rawImageBase64.length > 4_800_000) {
        res.status(413).json({ error: 'Attached photo is too large. Please try a smaller photo.' });
        return;
      }

      const allowedImageMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
      const imageMimeType = allowedImageMimes.has(rawImageMimeType)
        ? rawImageMimeType
        : 'image/jpeg';
      const hasImage = rawImageBase64.length > 0;

      if (!rawTranscript && !hasImage && !detectedQrCode) {
        res.status(400).json({ error: 'Prompt or photo is required.' });
        return;
      }

      const transcript =
        rawTranscript ||
        (detectedQrCode
          ? 'Identify this Homebox QR code and tell me what item or location it belongs to.'
          : 'Identify this item and check if it already exists in my Homebox inventory. Tell me where it is stored if found, or offer to add it if not.');

      const mode = await detectHomeboxApiMode(baseUrl, token);

      const [locations, tags] = await Promise.all([
        ensureLocationsWithHierarchy(baseUrl, token, mode, req.body?.locations),
        fetchHomeboxTags(baseUrl, token, mode),
      ]);

      const customInstructions =
        typeof req.body?.customInstructions === 'string'
          ? req.body.customInstructions.trim().slice(0, 2000)
          : '';

      const systemInstruction = buildVoiceSystemInstruction(
        locations,
        false,
        customInstructions,
        tags
      );

      const rawRequestedModel =
        typeof req.body?.model === 'string'
          ? req.body.model.trim().replace(/^models\//i, '')
          : '';
      if (rawRequestedModel && !/^[a-zA-Z0-9._-]{3,80}$/.test(rawRequestedModel)) {
        res.status(400).json({ error: 'Invalid Gemini model name.' });
        return;
      }
      const activeModel = rawRequestedModel || GEMINI_MODEL;
      const supportsLowThinking = activeModel.toLowerCase().startsWith('gemini-4-');

      let collectedItems: Array<Record<string, unknown>> = [];
      let resolvedQrMatch: ServerQrResolution['qrMatch'] | undefined;
      let comparedPhotoCount = 0;

      const initialParts: Part[] = [];
      if (detectedQrCode) {
        const qrResolution = await resolveHomeboxQrOnServer(
          baseUrl,
          token,
          mode,
          locations,
          detectedQrCode
        );
        if (qrResolution) {
          resolvedQrMatch = qrResolution.qrMatch;
          collectedItems = [...qrResolution.items];
          initialParts.push({ text: `${qrResolution.contextText}\n\nUser request: ${transcript}` });
        } else {
          initialParts.push({ text: transcript });
        }
      } else {
        initialParts.push({ text: transcript });
      }

      if (hasImage) {
        initialParts.push({
          inlineData: {
            mimeType: imageMimeType,
            data: rawImageBase64,
          },
        });
      }

      const ai = getGeminiClient();
      const contents: Content[] = [{ role: 'user', parts: initialParts }];
      const collectedPendingActions: Array<Record<string, unknown>> = [];
      const seenPendingKeys = new Set<string>();
      let lastWriteSpokenText = '';

      const enqueuePending = (action: Record<string, unknown> | null | undefined) => {
        if (!action) return;
        const addTagKey = Array.isArray(action.addTagNames)
          ? (action.addTagNames as string[]).join(',')
          : '';
        const removeTagKey = Array.isArray(action.removeTagNames)
          ? (action.removeTagNames as string[]).join(',')
          : '';
        const key = `${String(action.type || '')}:${String(action.itemId || action.itemName || '')}:${String(action.newLocationId || '')}:${addTagKey}:${removeTagKey}`;
        if (seenPendingKeys.has(key)) return;
        seenPendingKeys.add(key);
        collectedPendingActions.push(action);
      };

      const extractDraftAndCleanReply = (rawText: string) => {
        const draftRegex = /\[\[DRAFT:\s*([^|\]]+?)(?:\s*\|\s*([^\]]*))?\s*\]\]/i;
        const match = rawText.match(draftRegex);
        const cleaned = rawText.replace(draftRegex, '').trim();
        let suggestedNewItem:
          | {
              name: string;
              description?: string;
              locationId?: string;
              locationName?: string;
            }
          | undefined;

        const createAction = collectedPendingActions.find((a) => a.type === 'create_item');
        if (createAction) {
          suggestedNewItem = {
            name: String(createAction.itemName || '').trim() || 'New Item',
            description: createAction.description ? String(createAction.description) : undefined,
            locationId: createAction.newLocationId ? String(createAction.newLocationId) : undefined,
            locationName: createAction.newLocationName
              ? String(createAction.newLocationName)
              : undefined,
          };
        } else if (match?.[1]) {
          suggestedNewItem = {
            name: match[1].trim().slice(0, 120),
            description: match[2]?.trim().slice(0, 400) || undefined,
          };
        }

        return { cleaned, suggestedNewItem };
      };

      const activeTools = hasImage ? VOICE_TOOLS_WITH_VISION : VOICE_TOOLS;

      for (let step = 0; step < 8; step++) {
        const response = await ai.models.generateContent({
          model: activeModel,
          contents,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: activeTools }],
            ...(supportsLowThinking
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          },
        });

        const functionCalls = response.functionCalls;
        if (!functionCalls || functionCalls.length === 0) {
          const fallbackWriteReply =
            collectedPendingActions.length > 1
              ? `Ready to apply ${collectedPendingActions.length} changes. Review them below and tap Confirm All.`
              : lastWriteSpokenText || 'Review the proposed change and tap Confirm.';
          const rawReplyText =
            (response.text || '').trim() ||
            (collectedPendingActions.length > 0
              ? fallbackWriteReply
              : collectedItems.length > 0
              ? `I found ${collectedItems.length} matching item${collectedItems.length === 1 ? '' : 's'}.`
              : "I couldn't find any matching items.");
          const { cleaned: replyText, suggestedNewItem } = extractDraftAndCleanReply(rawReplyText);
          res.json({
            reply: replyText,
            spokenText: replyText,
            items: collectedItems,
            pendingAction: collectedPendingActions[0] ?? null,
            pendingActions: collectedPendingActions,
            ...(resolvedQrMatch ? { qrMatch: resolvedQrMatch } : {}),
            ...(comparedPhotoCount > 0 ? { comparedPhotoCount } : {}),
            ...(suggestedNewItem ? { suggestedNewItem } : {}),
          });
          return;
        }

        const modelContent = response.candidates?.[0]?.content;
        if (modelContent) {
          contents.push(modelContent);
        }

        const responseParts: Part[] = [];
        const comparisonFollowUpParts: Part[] = [];

        for (const call of functionCalls) {
          const callName = call.name || '';
          const args = (call.args || {}) as Record<string, unknown>;

          const execResult = await executeVoiceToolCall({
            callName,
            args,
            baseUrl,
            token,
            mode,
            locations,
            tags,
          });

          if (execResult.qrMatch && !resolvedQrMatch) {
            resolvedQrMatch = execResult.qrMatch;
          }
          if (execResult.comparedPhotoCount) {
            comparedPhotoCount += execResult.comparedPhotoCount;
          }
          if (execResult.visualComparisonParts && execResult.visualComparisonParts.length > 0) {
            comparisonFollowUpParts.push(...execResult.visualComparisonParts);
          }

          if (execResult.items && execResult.items.length > 0) {
            const mergedById = new Map<string, Record<string, unknown>>();
            for (const existing of collectedItems) {
              const id = String(existing.id || '');
              if (id) mergedById.set(id, existing);
            }
            for (const nextItem of execResult.items) {
              const id = String(nextItem.id || '');
              if (id) mergedById.set(id, nextItem);
            }
            collectedItems = Array.from(mergedById.values());
          }

          if (Array.isArray(execResult.pendingActions) && execResult.pendingActions.length > 0) {
            for (const act of execResult.pendingActions) {
              enqueuePending(act);
            }
            if (execResult.spokenText) lastWriteSpokenText = execResult.spokenText;
          } else if (execResult.pendingAction) {
            enqueuePending(execResult.pendingAction);
            if (execResult.spokenText) lastWriteSpokenText = execResult.spokenText;
          }

          responseParts.push({
            functionResponse: {
              id: call.id,
              name: callName,
              response: execResult.toolResponse,
            },
          });
        }

        contents.push({
          role: 'user',
          parts: [...responseParts, ...comparisonFollowUpParts],
        });
      }

      const finalFallback =
        collectedPendingActions.length > 1
          ? `Ready to apply ${collectedPendingActions.length} changes. Review them below and tap Confirm All.`
          : collectedPendingActions.length === 1
          ? lastWriteSpokenText || 'Review the proposed change and tap Confirm.'
          : 'Finished looking through your inventory.';

      res.json({
        reply: finalFallback,
        spokenText: finalFallback,
        items: collectedItems,
        pendingAction: collectedPendingActions[0] ?? null,
        pendingActions: collectedPendingActions,
        ...(resolvedQrMatch ? { qrMatch: resolvedQrMatch } : {}),
        ...(comparedPhotoCount > 0 ? { comparedPhotoCount } : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Assistant request failed.';
      res.status(500).json({ error: message });
    }
  });

  // 4b. Voice Preview Endpoint (Gemini 3.8 Flash Lite TTS -> audio/wav)
  app.post('/api/voice/preview', async (req: Request, res: Response) => {
    try {
      const voiceName = sanitizeVoiceName(req.body?.voiceName);
      const ttsAi = getGeminiV1BetaClient();

      const response = await ttsAi.models.generateContent({
        model: GEMINI_TTS_MODEL,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: "Hi! I'm your Homebox Pocket assistant. Ask me where anything is stored, or tell me what you'd like to move.",
                speechMetadata: {
                  style: 'Warm, friendly, natural conversational home inventory assistant',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        res.status(502).json({ error: 'Voice preview returned no audio data.' });
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: 'audio/wav',
        voiceName,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to generate voice preview.';
      res.status(500).json({ error: message });
    }
  });

  // 4c. Identify Item from 1..10 Photos (Gemini multimodal -> name, description, manufacturer, model, serial, labels)
  app.post(
    '/api/ai/identify-item',
    upload.fields([
      { name: 'images', maxCount: 10 },
      { name: 'image', maxCount: 1 },
    ]),
    async (req: Request, res: Response) => {
      try {
        const filesMap = (req.files || {}) as Record<string, Express.Multer.File[]>;
        const uploadedFiles: Express.Multer.File[] = [
          ...(Array.isArray(filesMap.images) ? filesMap.images : []),
          ...(Array.isArray(filesMap.image) ? filesMap.image : []),
        ].filter((f) => Boolean(f && f.buffer && f.buffer.length > 0));

        if (uploadedFiles.length === 0) {
          res.status(400).json({ error: 'Please attach at least one image before identifying.' });
          return;
        }
        const imageFiles = uploadedFiles.slice(0, 10);
        for (const file of imageFiles) {
          const mimeType = file.mimetype || 'image/jpeg';
          if (!mimeType.startsWith('image/')) {
            res.status(400).json({ error: 'All uploaded files must be images.' });
            return;
          }
        }

        const rawRequestedModel =
          typeof req.body?.model === 'string'
            ? req.body.model.trim().replace(/^models\//i, '')
            : '';
        if (rawRequestedModel && !/^[a-zA-Z0-9._-]{3,80}$/.test(rawRequestedModel)) {
          res.status(400).json({ error: 'Invalid Gemini model name.' });
          return;
        }
        const activeModel = rawRequestedModel || GEMINI_MODEL;
        const supportsLowThinking = activeModel.toLowerCase().startsWith('gemini-4-');

        let existingLabels: Array<{ id: string; name: string; description?: string }> = [];
        if (typeof req.body?.labels === 'string' && req.body.labels.trim()) {
          try {
            const parsedLabels = JSON.parse(req.body.labels);
            if (Array.isArray(parsedLabels)) {
              existingLabels = parsedLabels
                .filter(
                  (l): l is { id: string; name: string; description?: string } =>
                    Boolean(l && typeof l.id === 'string' && typeof l.name === 'string')
                )
                .slice(0, 200);
            }
          } catch {
            existingLabels = [];
          }
        }

        const customInstructions =
          typeof req.body?.customInstructions === 'string'
            ? req.body.customInstructions.trim().slice(0, 2000)
            : '';

        const isLocationEntity =
          String(req.body?.isLocation || '').toLowerCase() === 'true';
        const entityTypeName =
          typeof req.body?.entityTypeName === 'string' && req.body.entityTypeName.trim()
            ? req.body.entityTypeName.trim().slice(0, 80)
            : isLocationEntity
              ? 'Location'
              : 'Item';

        const labelCatalogText =
          existingLabels.length > 0
            ? existingLabels
                .map((l) =>
                  l.description
                    ? `- id="${l.id}" name="${l.name}" (${l.description})`
                    : `- id="${l.id}" name="${l.name}"`
                )
                .join('\n')
            : '(No existing tags configured in Homebox yet.)';

        const systemInstruction = isLocationEntity
          ? [
              `You are an expert home inventory assistant analyzing one or more photos of a storage location or container (Homebox entity type: "${entityTypeName}") to be cataloged in Homebox.`,
              'Combine details across ALL provided photos (such as container exterior, labels/markings, shelving, or visible contents) and return structured JSON with:',
              `1. "name": A short, clear, descriptive name for this ${entityTypeName.toLowerCase()} (typically 2 to 6 words, e.g., "Black & Yellow 27-Gallon Tote", "Garage Metal Shelving Unit", "Clear Camping Gear Bin").`,
              '2. "description": A helpful description (2 to 4 sentences) of the storage location/container: type, size, color, material, visible labels or contents summary, and condition. Do not invent unseen facts.',
              '3. "manufacturer": Return an empty string "" (not used for location entities).',
              '4. "modelNumber": Return an empty string "" (not used for location entities).',
              '5. "serialNumber": Return an empty string "" (not used for location entities).',
              '6. "recommendedLabelIds": An array of exact "id" values from the provided Existing Homebox Tags list that genuinely apply to this location or what it stores. Strongly prefer matching existing tags.',
              '7. "recommendedNewLabels": An array of 0 to 2 short category tag names ONLY if a very useful category is clearly missing from the existing tags list. Leave empty if existing tags already cover it well.',
              'Follow any User Custom Instructions provided in the prompt as long as they fit the requested JSON fields.',
            ].join('\n')
          : [
              'You are an expert home inventory assistant analyzing one or more photos of the SAME item to be cataloged in Homebox.',
              'Combine details across ALL provided photos (for example, an overall photo showing appearance/condition plus close-up photos of logos, packaging, rating plates, barcodes, or serial stickers) and return structured JSON with:',
              '1. "name": A short, clear, descriptive item name (typically 2 to 6 words). Include brand and model if clearly visible in any photo.',
              '2. "description": A longer, helpful inventory description (2 to 4 sentences) synthesizing what is visible across all photos: brand/model if shown, color, material, visible features or accessories, approximate condition, and intended use. Do not invent unseen serial numbers or facts.',
              '3. "manufacturer": The brand or manufacturer name if clearly visible or confidently recognizable in any photo (e.g., "DeWalt", "NOCO", "Sony"). Return an empty string "" if unknown.',
              '4. "modelNumber": The exact model number or product code if clearly readable on the item, label, nameplate, or packaging in any photo (e.g., "GB40", "DCD771"). Return an empty string "" if not visible or uncertain—never guess.',
              '5. "serialNumber": The exact serial number (S/N or Serial) ONLY if clearly printed and readable in any photo. Return an empty string "" if not visible—never fabricate or guess.',
              '6. "recommendedLabelIds": An array of exact "id" values from the provided Existing Homebox Tags list that genuinely apply to this item. Strongly prefer matching existing tags.',
              '7. "recommendedNewLabels": An array of 0 to 2 short category tag names ONLY if a very useful category is clearly missing from the existing tags list. Leave empty if existing tags already cover the item well.',
              'Follow any User Custom Instructions provided in the prompt as long as they fit the requested JSON fields.',
            ].join('\n');

        const promptSections = [
          isLocationEntity
            ? imageFiles.length === 1
              ? `Identify the storage ${entityTypeName.toLowerCase()} or location shown in this photo for my Homebox inventory.`
              : `Identify the storage ${entityTypeName.toLowerCase()} or location shown across these ${imageFiles.length} photos for my Homebox inventory.`
            : imageFiles.length === 1
              ? 'Identify the primary item shown in this photo for my Homebox inventory.'
              : `Identify the item shown across these ${imageFiles.length} photos of the same item for my Homebox inventory. Use details from all photos (including any close-ups of labels, model plates, or serial numbers).`,
          '',
          'Existing Homebox Tags:',
          labelCatalogText,
        ];
        if (customInstructions) {
          promptSections.push('', 'User Custom Instructions:', customInstructions);
        }

        const imageParts = imageFiles.map((file) => ({
          inlineData: {
            mimeType: file.mimetype || 'image/jpeg',
            data: file.buffer.toString('base64'),
          },
        }));

        const ai = getGeminiClient();
        const response = await ai.models.generateContent({
          model: activeModel,
          contents: {
            parts: [
              ...imageParts,
              {
                text: promptSections.join('\n'),
              },
            ],
          },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                name: {
                  type: Type.STRING,
                  description: 'Short descriptive item name (2-6 words).',
                },
                description: {
                  type: Type.STRING,
                  description: 'Longer detailed inventory description (2-4 sentences).',
                },
                manufacturer: {
                  type: Type.STRING,
                  description:
                    'Manufacturer or brand name if visible or confidently recognized, otherwise empty string.',
                },
                modelNumber: {
                  type: Type.STRING,
                  description:
                    'Exact model number if readable in the photo, otherwise empty string.',
                },
                serialNumber: {
                  type: Type.STRING,
                  description:
                    'Exact serial number if clearly printed and readable in the photo, otherwise empty string.',
                },
                recommendedLabelIds: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Matching IDs from the provided Existing Homebox Tags list.',
                },
                recommendedNewLabels: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description:
                    'Optional 0-2 short new tag names if no existing tag fits.',
                },
              },
              required: [
                'name',
                'description',
                'manufacturer',
                'modelNumber',
                'serialNumber',
                'recommendedLabelIds',
                'recommendedNewLabels',
              ],
            },
            ...(supportsLowThinking
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          },
        });

        const rawText = (response.text || '').trim();
        if (!rawText) {
          res.status(502).json({ error: 'Gemini returned an empty identification result.' });
          return;
        }

        const cleanedJson = rawText
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(cleanedJson) as Record<string, unknown>;
        } catch {
          res.status(502).json({
            error: 'Gemini returned an unexpected format while identifying this item.',
          });
          return;
        }

        const labelById = new Map(existingLabels.map((l) => [l.id, l]));
        const labelByLowerName = new Map(
          existingLabels.map((l) => [l.name.trim().toLowerCase(), l])
        );

        const matchedIdSet = new Set<string>();
        const newLabelSet = new Set<string>();

        const rawRecIds = Array.isArray(parsed.recommendedLabelIds)
          ? parsed.recommendedLabelIds
          : [];
        for (const entry of rawRecIds) {
          if (typeof entry !== 'string') continue;
          const trimmed = entry.trim();
          if (!trimmed) continue;
          if (labelById.has(trimmed)) {
            matchedIdSet.add(trimmed);
          } else {
            const byName = labelByLowerName.get(trimmed.toLowerCase());
            if (byName) matchedIdSet.add(byName.id);
          }
        }

        const rawNewLabels = Array.isArray(parsed.recommendedNewLabels)
          ? parsed.recommendedNewLabels
          : [];
        for (const entry of rawNewLabels) {
          if (typeof entry !== 'string') continue;
          const trimmed = entry.trim();
          if (!trimmed || trimmed.length > 48) continue;
          const existingMatch = labelByLowerName.get(trimmed.toLowerCase());
          if (existingMatch) {
            matchedIdSet.add(existingMatch.id);
          } else {
            newLabelSet.add(trimmed);
          }
        }

        res.json({
          name: typeof parsed.name === 'string' ? parsed.name.trim() : '',
          description:
            typeof parsed.description === 'string' ? parsed.description.trim() : '',
          manufacturer:
            typeof parsed.manufacturer === 'string' ? parsed.manufacturer.trim() : '',
          modelNumber:
            typeof parsed.modelNumber === 'string' ? parsed.modelNumber.trim() : '',
          serialNumber:
            typeof parsed.serialNumber === 'string' ? parsed.serialNumber.trim() : '',
          recommendedLabelIds: Array.from(matchedIdSet),
          recommendedNewLabels: Array.from(newLabelSet).slice(0, 3),
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to identify item from photo.';
        res.status(500).json({ error: message });
      }
    }
  );

  // 4d. Identify 1 or Multiple Items from a Photo for Bulk Create (with optional box2d regions)
  app.post(
    '/api/ai/identify-items-batch',
    (req: Request, res: Response, next) => {
      upload.single('image')(req, res, (err: unknown) => {
        if (!err) {
          next();
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to receive uploaded photo.';
        res.status(400).json({ error: msg });
      });
    },
    async (req: Request, res: Response) => {
      try {
        const file = req.file;
        if (!file || !file.buffer || file.buffer.length === 0) {
          res.status(400).json({ error: 'Please attach an image before analyzing.' });
          return;
        }

        const sniffImageMime = (
          buf: Buffer,
          declared: string,
          fileName: string
        ): string | null => {
          // Magic-byte detection handles browsers that send application/octet-stream or ""
          if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
            return 'image/jpeg';
          }
          if (
            buf.length >= 8 &&
            buf[0] === 0x89 &&
            buf[1] === 0x50 &&
            buf[2] === 0x4e &&
            buf[3] === 0x47
          ) {
            return 'image/png';
          }
          if (
            buf.length >= 12 &&
            buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
            buf.subarray(8, 12).toString('ascii') === 'WEBP'
          ) {
            return 'image/webp';
          }
          if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii').startsWith('GIF8')) {
            return 'image/gif';
          }
          if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
            const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
            if (brand.startsWith('hei') || brand.startsWith('mif') || brand.startsWith('msf')) {
              return 'image/heic';
            }
            if (brand.startsWith('avi')) {
              return 'image/avif';
            }
          }

          const lowerDeclared = (declared || '').trim().toLowerCase();
          if (lowerDeclared === 'image/jpg') return 'image/jpeg';
          if (lowerDeclared.startsWith('image/')) return lowerDeclared;

          const ext = path.extname(fileName || '').toLowerCase();
          if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
          if (ext === '.png') return 'image/png';
          if (ext === '.webp') return 'image/webp';
          if (ext === '.heic') return 'image/heic';
          if (ext === '.heif') return 'image/heif';
          if (ext === '.gif') return 'image/gif';
          return null;
        };

        const mimeType = sniffImageMime(
          file.buffer,
          file.mimetype || '',
          file.originalname || ''
        );
        if (!mimeType) {
          res.status(400).json({
            error: `Unsupported file format (${file.mimetype || file.originalname || 'unknown'}). Please upload a JPEG, PNG, WebP, or HEIC photo.`,
          });
          return;
        }

        const detectMultiple =
          String(req.body?.detectMultiple || '').toLowerCase() === 'true';

        const rawRequestedModel =
          typeof req.body?.model === 'string'
            ? req.body.model.trim().replace(/^models\//i, '')
            : '';
        if (rawRequestedModel && !/^[a-zA-Z0-9._-]{3,80}$/.test(rawRequestedModel)) {
          res.status(400).json({ error: 'Invalid Gemini model name.' });
          return;
        }
        const activeModel = rawRequestedModel || GEMINI_MODEL;

        let existingLabels: Array<{ id: string; name: string; description?: string }> = [];
        if (typeof req.body?.labels === 'string' && req.body.labels.trim()) {
          try {
            const parsedLabels = JSON.parse(req.body.labels);
            if (Array.isArray(parsedLabels)) {
              existingLabels = parsedLabels
                .filter(
                  (l): l is { id: string; name: string; description?: string } =>
                    Boolean(l && typeof l.id === 'string' && typeof l.name === 'string')
                )
                .slice(0, 200);
            }
          } catch {
            existingLabels = [];
          }
        }

        const customInstructions =
          typeof req.body?.customInstructions === 'string'
            ? req.body.customInstructions.trim().slice(0, 2000)
            : '';

        const isLocationEntity =
          String(req.body?.isLocation || '').toLowerCase() === 'true';
        const entityTypeName =
          typeof req.body?.entityTypeName === 'string' && req.body.entityTypeName.trim()
            ? req.body.entityTypeName.trim().slice(0, 80)
            : isLocationEntity
              ? 'Location'
              : 'Item';

        const labelCatalogText =
          existingLabels.length > 0
            ? existingLabels
                .map((l) =>
                  l.description
                    ? `- id="${l.id}" name="${l.name}" (${l.description})`
                    : `- id="${l.id}" name="${l.name}"`
                )
                .join('\n')
            : '(No existing tags configured in Homebox yet.)';

        const labelById = new Map(existingLabels.map((l) => [l.id, l]));
        const labelByLowerName = new Map(
          existingLabels.map((l) => [l.name.trim().toLowerCase(), l])
        );

        const extractReadableGeminiError = (err: unknown): string => {
          const raw = err instanceof Error ? err.message : String(err || '');
          const trimmed = raw.trim();
          if (!trimmed) return 'Gemini analysis failed.';
          if (trimmed.startsWith('{')) {
            try {
              const parsed = JSON.parse(trimmed) as {
                error?: { message?: string; status?: string };
                message?: string;
              };
              if (parsed?.error?.message) return parsed.error.message;
              if (parsed?.message) return parsed.message;
            } catch {
              // Fall through
            }
          }
          return trimmed;
        };

        const runGeminiWithResilience = async (
          invoke: (modelName: string, supportsLowThinking: boolean) => Promise<{ text?: string }>
        ): Promise<{ text?: string }> => {
          let currentModel = activeModel;
          let fellBackToDefault = false;

          for (let attempt = 0; attempt < 3; attempt += 1) {
            const lowThinking = currentModel.toLowerCase().startsWith('gemini-4-');
            try {
              return await invoke(currentModel, lowThinking);
            } catch (err) {
              const readable = extractReadableGeminiError(err);
              const lower = readable.toLowerCase();

              // Auto-fallback to default model if a retired/unavailable model was saved in Settings
              const isModelUnavailable =
                lower.includes('no longer available') ||
                lower.includes('not_found') ||
                lower.includes('is not found') ||
                lower.includes('not supported for generatecontent');
              if (isModelUnavailable && !fellBackToDefault && currentModel !== GEMINI_MODEL) {
                fellBackToDefault = true;
                currentModel = GEMINI_MODEL;
                continue;
              }

              // Retry transient rate limits or temporary service errors with backoff
              const isTransient =
                lower.includes('429') ||
                lower.includes('resource_exhausted') ||
                lower.includes('503') ||
                lower.includes('unavailable') ||
                lower.includes('overloaded') ||
                lower.includes('timeout') ||
                lower.includes('fetch failed') ||
                lower.includes('econnreset');
              if (isTransient && attempt < 2) {
                await new Promise((r) => setTimeout(r, (attempt + 1) * 1400));
                continue;
              }

              throw new Error(readable);
            }
          }

          throw new Error('Gemini analysis failed after retries.');
        };

        const normalizeIdentifiedItem = (
          raw: Record<string, unknown>,
          includeBox: boolean
        ) => {
          const matchedIdSet = new Set<string>();
          const newLabelSet = new Set<string>();

          const rawRecIds = Array.isArray(raw.recommendedLabelIds)
            ? raw.recommendedLabelIds
            : [];
          for (const entry of rawRecIds) {
            if (typeof entry !== 'string') continue;
            const trimmed = entry.trim();
            if (!trimmed) continue;
            if (labelById.has(trimmed)) {
              matchedIdSet.add(trimmed);
            } else {
              const byName = labelByLowerName.get(trimmed.toLowerCase());
              if (byName) matchedIdSet.add(byName.id);
            }
          }

          const rawNewLabels = Array.isArray(raw.recommendedNewLabels)
            ? raw.recommendedNewLabels
            : [];
          for (const entry of rawNewLabels) {
            if (typeof entry !== 'string') continue;
            const trimmed = entry.trim();
            if (!trimmed || trimmed.length > 48) continue;
            const existingMatch = labelByLowerName.get(trimmed.toLowerCase());
            if (existingMatch) {
              matchedIdSet.add(existingMatch.id);
            } else {
              newLabelSet.add(trimmed);
            }
          }

          let box2d: [number, number, number, number] | undefined;
          if (includeBox && Array.isArray(raw.box2d) && raw.box2d.length === 4) {
            const nums = raw.box2d.map((n) => Number(n));
            if (nums.every((n) => Number.isFinite(n))) {
              const ymin = Math.max(0, Math.min(1000, Math.round(nums[0])));
              const xmin = Math.max(0, Math.min(1000, Math.round(nums[1])));
              const ymax = Math.max(0, Math.min(1000, Math.round(nums[2])));
              const xmax = Math.max(0, Math.min(1000, Math.round(nums[3])));
              if (ymax - ymin >= 15 && xmax - xmin >= 15) {
                box2d = [ymin, xmin, ymax, xmax];
              }
            }
          }

          return {
            name: typeof raw.name === 'string' ? raw.name.trim() : '',
            description:
              typeof raw.description === 'string' ? raw.description.trim() : '',
            manufacturer:
              typeof raw.manufacturer === 'string' ? raw.manufacturer.trim() : '',
            modelNumber:
              typeof raw.modelNumber === 'string' ? raw.modelNumber.trim() : '',
            serialNumber:
              typeof raw.serialNumber === 'string' ? raw.serialNumber.trim() : '',
            recommendedLabelIds: Array.from(matchedIdSet),
            recommendedNewLabels: Array.from(newLabelSet).slice(0, 3),
            ...(box2d ? { box2d } : {}),
          };
        };

        const ai = getGeminiClient();
        const imagePart = {
          inlineData: {
            mimeType,
            data: file.buffer.toString('base64'),
          },
        };

        if (!detectMultiple) {
          const systemInstruction = isLocationEntity
            ? [
                `You are an expert home inventory assistant analyzing a photo of a storage location or container (Homebox entity type: "${entityTypeName}") to be cataloged in Homebox.`,
                'Return structured JSON with:',
                `1. "name": A short, clear, descriptive name for this ${entityTypeName.toLowerCase()} (typically 2 to 6 words, e.g., "27-Gallon Black Storage Tote", "Garage Wall Shelf").`,
                '2. "description": A helpful description (2 to 4 sentences) describing the container/location: type, size, color, material, visible labels or contents summary, and condition.',
                '3. "manufacturer": Return an empty string "" (not used for location entities).',
                '4. "modelNumber": Return an empty string "" (not used for location entities).',
                '5. "serialNumber": Return an empty string "" (not used for location entities).',
                '6. "recommendedLabelIds": An array of exact "id" values from the provided Existing Homebox Tags list that genuinely apply to this location or its contents.',
                '7. "recommendedNewLabels": An array of 0 to 2 short category tag names ONLY if a useful category is missing from the existing tags list.',
                'Follow any User Custom Instructions provided in the prompt as long as they fit the requested JSON fields.',
              ].join('\n')
            : [
                'You are an expert home inventory assistant analyzing a photo of a single item to be cataloged in Homebox.',
                'Return structured JSON with:',
                '1. "name": A short, clear, descriptive item name (typically 2 to 6 words). Include brand and model if clearly visible.',
                '2. "description": A longer, helpful inventory description (2 to 4 sentences) synthesizing what is visible: brand/model if shown, color, material, visible features or accessories, approximate condition, and intended use. Do not invent unseen serial numbers or facts.',
                '3. "manufacturer": The brand or manufacturer name if clearly visible or confidently recognizable (e.g., "DeWalt", "NOCO", "Sony"). Return an empty string "" if unknown.',
                '4. "modelNumber": The exact model number or product code if clearly readable on the item, label, nameplate, or packaging. Return an empty string "" if not visible or uncertain—never guess.',
                '5. "serialNumber": The exact serial number (S/N or Serial) ONLY if clearly printed and readable. Return an empty string "" if not visible—never fabricate or guess.',
                '6. "recommendedLabelIds": An array of exact "id" values from the provided Existing Homebox Tags list that genuinely apply to this item. Strongly prefer matching existing tags.',
                '7. "recommendedNewLabels": An array of 0 to 2 short category tag names ONLY if a very useful category is clearly missing from the existing tags list. Leave empty if existing tags already cover the item well.',
                'Follow any User Custom Instructions provided in the prompt as long as they fit the requested JSON fields.',
              ].join('\n');

          const promptSections = [
            isLocationEntity
              ? `Identify the storage ${entityTypeName.toLowerCase()} or location shown in this photo for my Homebox inventory.`
              : 'Identify the primary item shown in this photo for my Homebox inventory.',
            '',
            'Existing Homebox Tags:',
            labelCatalogText,
          ];
          if (customInstructions) {
            promptSections.push('', 'User Custom Instructions:', customInstructions);
          }

          const response = await runGeminiWithResilience((modelName, lowThinking) =>
            ai.models.generateContent({
              model: modelName,
              contents: {
                parts: [imagePart, { text: promptSections.join('\n') }],
              },
              config: {
                systemInstruction,
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING, description: 'Short descriptive item name (2-6 words).' },
                    description: { type: Type.STRING, description: 'Detailed inventory description (2-4 sentences).' },
                    manufacturer: { type: Type.STRING, description: 'Brand/manufacturer name or empty string.' },
                    modelNumber: { type: Type.STRING, description: 'Exact readable model number or empty string.' },
                    serialNumber: { type: Type.STRING, description: 'Exact readable serial number or empty string.' },
                    recommendedLabelIds: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: 'Matching IDs from Existing Homebox Tags.',
                    },
                    recommendedNewLabels: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: 'Optional 0-2 short new tag names.',
                    },
                  },
                  required: [
                    'name',
                    'description',
                    'manufacturer',
                    'modelNumber',
                    'serialNumber',
                    'recommendedLabelIds',
                    'recommendedNewLabels',
                  ],
                },
                ...(lowThinking
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
              },
            })
          );

          const rawText = (response.text || '').trim();
          if (!rawText) {
            res.status(502).json({ error: 'Gemini returned an empty identification result.' });
            return;
          }
          const cleanedJson = rawText
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(cleanedJson) as Record<string, unknown>;
          } catch {
            res.status(502).json({
              error: 'Gemini returned an unexpected format while analyzing this photo.',
            });
            return;
          }

          res.json({ items: [normalizeIdentifiedItem(parsed, false)] });
          return;
        }

        // Multi-item detection mode with normalized [ymin, xmin, ymax, xmax] bounding boxes (0-1000)
        const multiSystemInstruction = isLocationEntity
          ? [
              `You are an expert home inventory assistant analyzing a photo that may contain MULTIPLE distinct storage containers or locations (Homebox entity type: "${entityTypeName}") to catalog separately in Homebox.`,
              `Detect every distinct ${entityTypeName.toLowerCase()} / container clearly visible in the photo (up to 15), ordered roughly left-to-right, top-to-bottom.`,
              'If only one container/location is visible, return an array with that single entry.',
              'For EACH detected location/container, return structured JSON inside the "items" array with:',
              `1. "name": A short, clear, descriptive name for this ${entityTypeName.toLowerCase()} (typically 2 to 6 words). Include any readable bin/label text if visible.`,
              '2. "description": A helpful description (2 to 4 sentences) of the container/location: type, size, color, material, visible markings/labels, and condition.',
              '3. "manufacturer": Return an empty string "" (not used for location entities).',
              '4. "modelNumber": Return an empty string "" (not used for location entities).',
              '5. "serialNumber": Return an empty string "" (not used for location entities).',
              '6. "recommendedLabelIds": Array of exact "id" values from Existing Homebox Tags that apply.',
              '7. "recommendedNewLabels": Array of 0 to 2 short category tag names ONLY if a useful category is missing from existing tags.',
              '8. "box2d": A tight bounding box around ONLY that specific container/location as 4 integers [ymin, xmin, ymax, xmax] normalized to a 0–1000 scale (0 is top/left edge, 1000 is bottom/right edge).',
              'Follow any User Custom Instructions provided in the prompt as long as they fit the requested JSON fields.',
            ].join('\n')
          : [
              'You are an expert home inventory assistant analyzing a photo that may contain MULTIPLE distinct items to catalog separately in Homebox.',
              'Detect every distinct catalogable item clearly visible in the photo (up to 15 items), ordered roughly left-to-right, top-to-bottom. Ignore background surfaces (tables, shelves, walls, floors, hands) unless a container itself is clearly a standalone catalogable item.',
              'If only one catalogable item is visible, return an array with that single item.',
              'For EACH detected item, return structured JSON inside the "items" array with:',
              '1. "name": A short, clear, descriptive item name (typically 2 to 6 words). Include brand and model if clearly visible.',
              '2. "description": A helpful inventory description (2 to 4 sentences) covering visible details: brand/model if shown, color, material, visible features or accessories, approximate condition, and intended use. Do not invent unseen serial numbers or facts.',
              '3. "manufacturer": Brand or manufacturer name if clearly visible or confidently recognizable, else "".',
              '4. "modelNumber": Exact readable model number or product code if clearly visible, else "".',
              '5. "serialNumber": Exact readable serial number ONLY if clearly printed and readable, else "".',
              '6. "recommendedLabelIds": Array of exact "id" values from Existing Homebox Tags that apply to this item.',
              '7. "recommendedNewLabels": Array of 0 to 2 short category tag names ONLY if a useful category is missing from existing tags.',
              '8. "box2d": A tight bounding box around ONLY that specific item as 4 integers [ymin, xmin, ymax, xmax] normalized to a 0–1000 scale (0 is top/left edge, 1000 is bottom/right edge).',
              'Follow any User Custom Instructions provided in the prompt as long as they fit the requested JSON fields.',
            ].join('\n');

        const multiPromptSections = [
          isLocationEntity
            ? `Detect and catalog each distinct ${entityTypeName.toLowerCase()} / storage container visible in this photo for my Homebox inventory, including a normalized 0–1000 [ymin, xmin, ymax, xmax] box2d bounding box for each.`
            : 'Detect and catalog each distinct item visible in this photo for my Homebox inventory, including a normalized 0–1000 [ymin, xmin, ymax, xmax] box2d bounding box for each item.',
          '',
          'Existing Homebox Tags:',
          labelCatalogText,
        ];
        if (customInstructions) {
          multiPromptSections.push('', 'User Custom Instructions:', customInstructions);
        }

        const multiResponse = await runGeminiWithResilience((modelName, lowThinking) =>
          ai.models.generateContent({
            model: modelName,
            contents: {
              parts: [imagePart, { text: multiPromptSections.join('\n') }],
            },
            config: {
              systemInstruction: multiSystemInstruction,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  items: {
                    type: Type.ARRAY,
                    description: 'All distinct catalogable items detected in the photo.',
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: { type: Type.STRING, description: 'Short descriptive item name (2-6 words).' },
                        description: { type: Type.STRING, description: 'Detailed inventory description (2-4 sentences).' },
                        manufacturer: { type: Type.STRING, description: 'Brand/manufacturer name or empty string.' },
                        modelNumber: { type: Type.STRING, description: 'Exact readable model number or empty string.' },
                        serialNumber: { type: Type.STRING, description: 'Exact readable serial number or empty string.' },
                        recommendedLabelIds: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                          description: 'Matching IDs from Existing Homebox Tags.',
                        },
                        recommendedNewLabels: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                          description: 'Optional 0-2 short new tag names.',
                        },
                        box2d: {
                          type: Type.ARRAY,
                          items: { type: Type.INTEGER },
                          description: 'Normalized 0-1000 bounding box [ymin, xmin, ymax, xmax] around this item.',
                        },
                      },
                      required: [
                        'name',
                        'description',
                        'manufacturer',
                        'modelNumber',
                        'serialNumber',
                        'recommendedLabelIds',
                        'recommendedNewLabels',
                        'box2d',
                      ],
                    },
                  },
                },
                required: ['items'],
              },
              ...(lowThinking
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          })
        );

        const rawMultiText = (multiResponse.text || '').trim();
        if (!rawMultiText) {
          res.status(502).json({ error: 'Gemini returned an empty multi-item analysis result.' });
          return;
        }
        const cleanedMultiJson = rawMultiText
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();

        let parsedMulti: Record<string, unknown>;
        try {
          parsedMulti = JSON.parse(cleanedMultiJson) as Record<string, unknown>;
        } catch {
          res.status(502).json({
            error: 'Gemini returned an unexpected format while detecting multiple items.',
          });
          return;
        }

        const rawItems = Array.isArray(parsedMulti.items) ? parsedMulti.items : [];
        const normalizedItems = rawItems
          .filter((entry): entry is Record<string, unknown> =>
            Boolean(entry && typeof entry === 'object')
          )
          .slice(0, 15)
          .map((entry) => normalizeIdentifiedItem(entry, true));

        res.json({ items: normalizedItems });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to analyze photo for bulk create.';
        console.error('[identify-items-batch] error:', message);
        res.status(500).json({ error: message });
      }
    }
  );

  // 5. Execute Confirmed Voice Write/Delete Action
  app.post('/api/voice/confirm', async (req: Request, res: Response) => {
    try {
      const { baseUrl, token } = await extractCredentials(req);
      const action = req.body?.action as Record<string, unknown> | undefined;
      if (!action || typeof action !== 'object') {
        res.status(400).json({ error: 'Missing action payload.' });
        return;
      }

      const mode = await detectHomeboxApiMode(baseUrl, token);
      const resource = mode === 'entities' ? 'entities' : 'items';
      const actionType = String(action.type || '');

      if (actionType === 'create_item') {
        const name = String(action.itemName || '').trim();
        if (!name) {
          res.status(400).json({ error: 'Item name is required.' });
          return;
        }
        const quantity =
          typeof action.newQuantity === 'number' && action.newQuantity > 0
            ? Math.round(action.newQuantity)
            : 1;
        const locationId = action.newLocationId ? String(action.newLocationId) : undefined;
        const description = action.newDescription ? String(action.newDescription) : '';

        const addTagIds = Array.isArray(action.addTagIds)
          ? (action.addTagIds as unknown[]).map((id) => String(id || '').trim()).filter(Boolean)
          : [];
        const createTagNames = Array.isArray(action.createTagNames)
          ? (action.createTagNames as unknown[])
              .map((n) => String(n || '').trim())
              .filter(Boolean)
          : [];
        const createdTagIds =
          createTagNames.length > 0
            ? await ensureTagsExistInHomebox(baseUrl, token, mode, createTagNames)
            : [];
        const initialTagIds = Array.from(new Set([...addTagIds, ...createdTagIds]));

        let createBody: Record<string, unknown>;
        if (mode === 'entities') {
          const defaultTypeId = await getDefaultItemEntityTypeId(baseUrl, token);
          createBody = buildEntityCreateBody(
            {
              name,
              description,
              quantity,
              parentId: locationId,
              ...(initialTagIds.length > 0 ? { tagIds: initialTagIds } : {}),
            },
            defaultTypeId
          );
        } else {
          createBody = { name, description, quantity };
          if (locationId) createBody.locationId = locationId;
          if (initialTagIds.length > 0) createBody.labelIds = initialTagIds;
        }

        const createdRes = await homeboxJsonFetch(baseUrl, token, resource, {
          method: 'POST',
          body: createBody,
        });

        if (!createdRes.ok || !createdRes.data || typeof createdRes.data !== 'object') {
          res.status(createdRes.status || 502).json({
            error:
              (createdRes.data as { message?: string; error?: string } | null)?.error ||
              (createdRes.data as { message?: string } | null)?.message ||
              'Failed to create item in Homebox.',
          });
          return;
        }

        let createdItem = normalizeEntityToItem(createdRes.data) as Record<
          string,
          unknown
        >;
        const needsFollowUpPut =
          createdItem.id &&
          ((quantity !== 1 && createdItem.quantity !== quantity) ||
            initialTagIds.length > 0);
        if (needsFollowUpPut) {
          const fullRes = await fetchHomeboxItemById(
            baseUrl,
            token,
            mode,
            String(createdItem.id)
          );
          if (fullRes.ok && fullRes.data && typeof fullRes.data === 'object') {
            const existingOnCreated = Array.isArray(
              (fullRes.data as { labels?: unknown[] }).labels
            )
              ? ((fullRes.data as { labels: Array<{ id?: string }> }).labels || [])
                  .map((l) => l.id)
                  .filter(Boolean)
              : Array.isArray((fullRes.data as { tags?: unknown[] }).tags)
              ? ((fullRes.data as { tags: Array<{ id?: string }> }).tags || [])
                  .map((t) => t.id)
                  .filter(Boolean)
              : [];
            const missingTags = initialTagIds.some((id) => !existingOnCreated.includes(id));
            if ((quantity !== 1 && createdItem.quantity !== quantity) || missingTags) {
              const merged = buildMergedItemUpdatePayload(
                fullRes.data as Record<string, unknown>,
                {
                  quantity,
                  ...(initialTagIds.length > 0 ? { labelIds: initialTagIds } : {}),
                },
                mode
              );
              const putRes = await homeboxJsonFetch(
                baseUrl,
                token,
                `${resource}/${encodeURIComponent(String(createdItem.id))}`,
                { method: 'PUT', body: merged }
              );
              if (putRes.ok && putRes.data && typeof putRes.data === 'object') {
                createdItem = normalizeEntityToItem(putRes.data) as Record<
                  string,
                  unknown
                >;
              }
            }
          }
        }

        res.json({
          success: true,
          message: `Added ${quantity} × ${name} to ${String(
            action.newLocationName || 'inventory'
          )}.`,
          item: createdItem,
        });
        return;
      }

      if (actionType === 'move_location') {
        const locationId = String(action.itemId || '').trim();
        if (!locationId) {
          res.status(400).json({ error: 'Location ID is required.' });
          return;
        }

        const newParentId =
          action.newLocationId !== undefined && action.newLocationId !== null
            ? String(action.newLocationId).trim()
            : '';

        if (newParentId) {
          const liveLocations = await fetchHomeboxLocations(baseUrl, token, mode);
          if (checkLocationMoveCycle(liveLocations, locationId, newParentId)) {
            res.status(400).json({
              error: 'Cannot move a location into itself or one of its own sub-locations.',
            });
            return;
          }
        }

        if (mode === 'entities') {
          const fullRes = await fetchHomeboxItemById(baseUrl, token, mode, locationId);
          if (!fullRes.ok || !fullRes.data || typeof fullRes.data !== 'object') {
            res
              .status(fullRes.status || 502)
              .json({ error: 'Failed to fetch current location state.' });
            return;
          }

          const merged = buildMergedItemUpdatePayload(
            fullRes.data as Record<string, unknown>,
            { locationId: newParentId },
            mode
          );

          const putRes = await homeboxJsonFetch(
            baseUrl,
            token,
            `entities/${encodeURIComponent(locationId)}`,
            { method: 'PUT', body: merged }
          );

          if (!putRes.ok) {
            res.status(putRes.status || 502).json({
              error:
                (putRes.data as { error?: string; message?: string } | null)?.error ||
                (putRes.data as { message?: string } | null)?.message ||
                'Failed to move location in Homebox.',
            });
            return;
          }

          const targetLabel = String(action.newLocationName || '').trim() || 'Top Level';
          res.json({
            success: true,
            message: `Moved ${String(action.itemName || 'location')} to ${targetLabel}.`,
            item: normalizeEntityToItem(putRes.data),
          });
          return;
        } else {
          const fullRes = await homeboxJsonFetch(
            baseUrl,
            token,
            `locations/${encodeURIComponent(locationId)}`
          );
          if (!fullRes.ok || !fullRes.data || typeof fullRes.data !== 'object') {
            res
              .status(fullRes.status || 502)
              .json({ error: 'Failed to fetch current location state.' });
            return;
          }
          const fullLoc = fullRes.data as Record<string, unknown>;
          const putRes = await homeboxJsonFetch(
            baseUrl,
            token,
            `locations/${encodeURIComponent(locationId)}`,
            {
              method: 'PUT',
              body: {
                id: fullLoc.id || locationId,
                name: fullLoc.name || action.itemName || 'Location',
                description: fullLoc.description ?? '',
                parentId: newParentId || null,
              },
            }
          );
          if (!putRes.ok) {
            res.status(putRes.status || 502).json({
              error:
                (putRes.data as { error?: string; message?: string } | null)?.error ||
                (putRes.data as { message?: string } | null)?.message ||
                'Failed to move location in Homebox.',
            });
            return;
          }
          const targetLabel = String(action.newLocationName || '').trim() || 'Top Level';
          res.json({
            success: true,
            message: `Moved ${String(action.itemName || 'location')} to ${targetLabel}.`,
            item: normalizeEntityToItem(putRes.data),
          });
          return;
        }
      }

      if (actionType === 'move_or_update_item') {
        const itemId = String(action.itemId || '').trim();
        if (!itemId) {
          res.status(400).json({ error: 'Item ID is required.' });
          return;
        }

        const addTagIds = Array.isArray(action.addTagIds)
          ? (action.addTagIds as unknown[]).map((id) => String(id || '').trim()).filter(Boolean)
          : [];
        const removeTagIds = Array.isArray(action.removeTagIds)
          ? (action.removeTagIds as unknown[])
              .map((id) => String(id || '').trim())
              .filter(Boolean)
          : [];
        const createTagNames = Array.isArray(action.createTagNames)
          ? (action.createTagNames as unknown[])
              .map((n) => String(n || '').trim())
              .filter(Boolean)
          : [];
        const hasTagMutation =
          addTagIds.length > 0 || removeTagIds.length > 0 || createTagNames.length > 0;

        if (action.isLocation === true && hasTagMutation && mode !== 'entities') {
          res.status(400).json({
            error:
              'Legacy Homebox servers (v0.25 and earlier) only support tags on items, not locations.',
          });
          return;
        }

        // Always fetch full item/entity first before PUT so no fields are lost
        const fullRes = await fetchHomeboxItemById(baseUrl, token, mode, itemId);
        if (!fullRes.ok || !fullRes.data || typeof fullRes.data !== 'object') {
          res
            .status(fullRes.status || 502)
            .json({ error: 'Failed to fetch current item state.' });
          return;
        }

        const fullObj = fullRes.data as Record<string, unknown>;
        let nextLabelIds: string[] | undefined;

        if (hasTagMutation) {
          const existingRaw = Array.isArray(fullObj.tags)
            ? fullObj.tags
            : Array.isArray(fullObj.labels)
            ? fullObj.labels
            : [];
          const existingIds = existingRaw
            .map((t) =>
              t && typeof t === 'object' && 'id' in t
                ? String((t as { id?: unknown }).id || '').trim()
                : ''
            )
            .filter(Boolean);
          const createdIds =
            createTagNames.length > 0
              ? await ensureTagsExistInHomebox(baseUrl, token, mode, createTagNames)
              : [];
          const removeSet = new Set(removeTagIds.map((id) => id.toLowerCase()));
          const mergedIds = Array.from(new Set([...existingIds, ...addTagIds, ...createdIds]))
            .filter((id) => !removeSet.has(id.toLowerCase()));
          nextLabelIds = mergedIds;
        }

        const merged = buildMergedItemUpdatePayload(
          fullObj,
          {
            locationId:
              action.newLocationId !== undefined
                ? String(action.newLocationId)
                : undefined,
            quantity:
              typeof action.newQuantity === 'number'
                ? Math.round(action.newQuantity)
                : undefined,
            description:
              action.newDescription !== undefined
                ? String(action.newDescription)
                : undefined,
            notes: action.newNotes !== undefined ? String(action.newNotes) : undefined,
            ...(nextLabelIds !== undefined ? { labelIds: nextLabelIds } : {}),
          },
          mode
        );

        const putRes = await homeboxJsonFetch(
          baseUrl,
          token,
          `${resource}/${encodeURIComponent(itemId)}`,
          { method: 'PUT', body: merged }
        );

        if (!putRes.ok) {
          res.status(putRes.status || 502).json({
            error:
              (putRes.data as { error?: string; message?: string } | null)?.error ||
              (putRes.data as { message?: string } | null)?.message ||
              'Failed to update item in Homebox.',
          });
          return;
        }

        res.json({
          success: true,
          message: `Updated ${String(action.itemName || 'item')}.`,
          item: normalizeEntityToItem(putRes.data),
        });
        return;
      }

      if (actionType === 'delete_item') {
        const itemId = String(action.itemId || '').trim();
        if (!itemId) {
          res.status(400).json({ error: 'Item ID is required.' });
          return;
        }
        const delRes = await homeboxJsonFetch(
          baseUrl,
          token,
          `${resource}/${encodeURIComponent(itemId)}`,
          { method: 'DELETE' }
        );
        if (!delRes.ok) {
          res.status(delRes.status || 502).json({
            error:
              (delRes.data as { error?: string; message?: string } | null)?.error ||
              (delRes.data as { message?: string } | null)?.message ||
              'Failed to delete item in Homebox.',
          });
          return;
        }
        res.json({
          success: true,
          message: `Deleted ${String(action.itemName || 'item')}.`,
          item: null,
        });
        return;
      }

      res.status(400).json({ error: `Unsupported action type: ${actionType}` });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to execute confirmed action.';
      res.status(500).json({ error: message });
    }
  });

  const httpServer = http.createServer(app);

  // 6. Gemini Live Two-Way Voice WebSocket Bridge (/api/voice/live)
  const liveWss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (pathname === '/api/voice/live') {
        liveWss.handleUpgrade(req, socket, head, (ws) => {
          liveWss.emit('connection', ws, req);
        });
      }
    } catch {
      // Ignore unrelated upgrade paths
    }
  });

  liveWss.on('connection', (clientWs: WebSocket) => {
    let session: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    let duplexSession: InteractionWebSocketConnection | null = null;
    let duplexKeepaliveTimer: ReturnType<typeof setInterval> | null = null;
    let lastAudioFrameAt = 0;
    let activeToolCalls = 0;
    let closed = false;
    let initStarted = false;
    let liveContext: {
      baseUrl: string;
      token: string;
      mode: HomeboxApiMode;
      locations: SimpleLocation[];
      tags: SimpleTag[];
      liveModel: LiveModelChoice;
    } | null = null;

    const safeSend = (payload: Record<string, unknown>) => {
      if (!closed && clientWs.readyState === WebSocket.OPEN) {
        try {
          clientWs.send(JSON.stringify(payload));
        } catch {
          // Ignore send error on closing socket
        }
      }
    };

    const emitToolExecSideEffects = (execResult: VoiceToolExecutionResult) => {
      if (execResult.items) {
        safeSend({ type: 'items', items: execResult.items });
      }
      if (
        Array.isArray(execResult.pendingActions) &&
        execResult.pendingActions.length > 0
      ) {
        safeSend({
          type: 'pending_actions',
          pendingActions: execResult.pendingActions,
        });
      } else if (execResult.pendingAction) {
        safeSend({
          type: 'pending_action',
          pendingAction: execResult.pendingAction,
        });
      }
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (duplexKeepaliveTimer) {
        clearInterval(duplexKeepaliveTimer);
        duplexKeepaliveTimer = null;
      }
      const activeSession = session;
      session = null;
      if (activeSession) {
        try {
          activeSession.close();
        } catch {
          // Ignore cleanup errors
        }
      }
      const activeDuplex = duplexSession;
      duplexSession = null;
      if (activeDuplex) {
        void activeDuplex.cancel().catch(() => {
          try {
            activeDuplex.detach();
          } catch {
            // Ignore detach errors
          }
        });
      }
    };

    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);

    clientWs.on('message', async (raw) => {
      if (closed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type || '');

      if (type === 'init') {
        if (initStarted) return;
        initStarted = true;
        try {
          const baseUrl = await validateHomeboxBaseUrl(String(msg.serverUrl || ''));
          const token = normalizeHomeboxToken(String(msg.apiToken || ''));
          if (!token) {
            throw new Error('Sign in to your Homebox account in Settings first.');
          }
          const voiceName = sanitizeVoiceName(msg.voiceName);
          const liveModel = sanitizeLiveModel(msg.liveModel);
          const mode = await detectHomeboxApiMode(baseUrl, token);

          const [locations, tags] = await Promise.all([
            ensureLocationsWithHierarchy(
              baseUrl,
              token,
              mode,
              msg.locations
            ),
            fetchHomeboxTags(baseUrl, token, mode),
          ]);
          liveContext = { baseUrl, token, mode, locations, tags, liveModel };

          const customInstructions =
            typeof msg.customInstructions === 'string'
              ? msg.customInstructions.trim().slice(0, 2000)
              : '';

          const systemInstruction = buildVoiceSystemInstruction(
            locations,
            true,
            customInstructions,
            tags
          );
          const liveAi = getGeminiV1BetaClient();

          if (liveModel === GEMINI_LIVE_DUPLEX_MODEL) {
            // Gemini Live Duplex 1 uses the Live Interactions API (v1beta) with store: false
            const interaction = await liveAi.interactions.create({
              model: GEMINI_LIVE_DUPLEX_MODEL,
              store: false,
              api_version: 'v1beta',
              response_format: [{ type: 'audio' }],
              generation_config: {
                thinking_level: 'low',
                speech_config: [{ voice: voiceName, language: 'en-US' }],
              },
              tools: INTERACTIONS_VOICE_TOOLS,
              system_instruction: systemInstruction,
            });

            if (closed) return;

            const conn = await liveAi.interactions.connect(interaction.id, {
              transport: 'websocket',
              api_version: 'v1beta',
            });

            if (closed) {
              void conn.cancel().catch(() => conn.detach());
              return;
            }

            duplexSession = conn;
            lastAudioFrameAt = Date.now();

            // Duplex 1 requires a continuous 16 kHz PCM audio stream on WebSockets
            duplexKeepaliveTimer = setInterval(() => {
              if (closed || !duplexSession) return;
              if (Date.now() - lastAudioFrameAt >= 320) {
                lastAudioFrameAt = Date.now();
                void duplexSession
                  .send({
                    event_type: 'input.audio.append',
                    data: DUPLEX_SILENT_PCM_200MS_BASE64,
                  })
                  .catch(() => undefined);
              }
            }, 200);

            const transcriptSources = new Map<string, string>();

            // Drain Live Interactions server events asynchronously
            void (async () => {
              try {
                for await (const ev of conn.receive()) {
                  if (closed) break;

                  if (ev.event_type === 'output.audio.append' && ev.data) {
                    safeSend({ type: 'audio', data: ev.data });
                    continue;
                  }

                  if (ev.event_type === 'output.interrupted') {
                    safeSend({ type: 'interrupted' });
                    continue;
                  }

                  if (ev.event_type === 'output.audio.stop') {
                    safeSend({ type: 'turn_complete' });
                    continue;
                  }

                  if (ev.event_type === 'output.transcript.start') {
                    if (ev.transcript_id && ev.source) {
                      transcriptSources.set(ev.transcript_id, String(ev.source));
                    }
                    continue;
                  }

                  if (ev.event_type === 'output.transcript.delta') {
                    if (ev.transcription_type === 'interim') continue;
                    const text = typeof ev.text === 'string' ? ev.text : '';
                    if (!text) continue;
                    const source = ev.transcript_id
                      ? transcriptSources.get(ev.transcript_id)
                      : 'model';
                    if (source === 'user') {
                      safeSend({ type: 'input_transcript', text });
                    } else {
                      safeSend({ type: 'output_transcript', text });
                    }
                    continue;
                  }

                  if (ev.event_type === 'output.transcript.stop') {
                    const source = ev.transcript_id
                      ? transcriptSources.get(ev.transcript_id)
                      : undefined;
                    if (ev.transcript_id) {
                      transcriptSources.delete(ev.transcript_id);
                    }
                    if (source === 'model') {
                      safeSend({ type: 'turn_complete' });
                    }
                    continue;
                  }

                  if (ev.event_type === 'function_call') {
                    const callId = ev.call_id;
                    const callName = ev.name || '';
                    const args = (ev.arguments || {}) as Record<string, unknown>;
                    activeToolCalls += 1;
                    safeSend({ type: 'tool_status', active: true });

                    // Execute Homebox tools without blocking Duplex 1 audio streaming
                    void (async () => {
                      try {
                        const execResult = await executeVoiceToolCall({
                          callName,
                          args,
                          baseUrl,
                          token,
                          mode,
                          locations,
                          tags,
                        });
                        if (!closed) {
                          emitToolExecSideEffects(execResult);
                          if (duplexSession) {
                            await duplexSession.send({
                              event_type: 'function_result',
                              call_id: callId,
                              name: callName,
                              result: execResult.toolResponse,
                            });
                          }
                        }
                      } catch (toolErr) {
                        if (!closed && duplexSession) {
                          await duplexSession
                            .send({
                              event_type: 'function_result',
                              call_id: callId,
                              name: callName,
                              is_error: true,
                              result: {
                                error:
                                  toolErr instanceof Error
                                    ? toolErr.message
                                    : 'Homebox tool execution failed.',
                              },
                            })
                            .catch(() => undefined);
                        }
                      } finally {
                        activeToolCalls = Math.max(0, activeToolCalls - 1);
                        if (!closed && activeToolCalls === 0) {
                          safeSend({ type: 'tool_status', active: false });
                        }
                      }
                    })();
                    continue;
                  }

                  if (ev.event_type === 'error') {
                    const errMsg =
                      ev.error?.message || 'Gemini Live Duplex 1 connection error.';
                    safeSend({ type: 'error', message: errMsg });
                    continue;
                  }

                  if (
                    ev.event_type === 'interaction.completed' ||
                    ev.event_type === 'interaction.cancelled'
                  ) {
                    if (!closed) {
                      safeSend({ type: 'closed' });
                    }
                    break;
                  }
                }
              } catch (streamErr) {
                if (!closed) {
                  const errMsg =
                    streamErr instanceof Error
                      ? streamErr.message
                      : 'Gemini Live Duplex 1 stream ended unexpectedly.';
                  safeSend({ type: 'error', message: errMsg });
                }
              } finally {
                if (!closed) {
                  safeSend({ type: 'closed' });
                }
              }
            })();

            safeSend({ type: 'ready', voiceName, liveModel });
            return;
          }

          // Default: Gemini Live 1 via BidiGenerateContent with Low thinking & non-blocking tools
          const liveSession = await liveAi.live.connect({
            model: GEMINI_LIVE_MODEL,
            config: {
              responseModalities: [Modality.AUDIO],
              thinkingConfig: {
                thinkingLevel: ThinkingLevel.LOW,
              },
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              tools: [{ functionDeclarations: LIVE_VOICE_TOOLS }],
              systemInstruction,
            },
            callbacks: {
              onmessage: async (message: LiveServerMessage) => {
                if (closed) return;
                const sc = message.serverContent;
                if (sc?.interrupted) {
                  safeSend({ type: 'interrupted' });
                }
                if (sc?.inputTranscription?.text) {
                  safeSend({ type: 'input_transcript', text: sc.inputTranscription.text });
                }
                if (sc?.outputTranscription?.text) {
                  safeSend({
                    type: 'output_transcript',
                    text: sc.outputTranscription.text,
                  });
                }
                for (const part of sc?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    safeSend({ type: 'audio', data: part.inlineData.data });
                  }
                }
                if (sc?.turnComplete || sc?.interactionStatus === InteractionStatus.IDLE) {
                  safeSend({ type: 'turn_complete' });
                }

                const calls = message.toolCall?.functionCalls;
                if (calls && calls.length > 0 && session) {
                  activeToolCalls += calls.length;
                  safeSend({ type: 'tool_status', active: true });
                  const functionResponses: Array<{
                    id?: string;
                    name?: string;
                    response: Record<string, unknown>;
                  }> = [];

                  try {
                    for (const call of calls) {
                      const callName = call.name || '';
                      const args = (call.args || {}) as Record<string, unknown>;
                      try {
                        const execResult = await executeVoiceToolCall({
                          callName,
                          args,
                          baseUrl,
                          token,
                          mode,
                          locations,
                          tags,
                        });
                        emitToolExecSideEffects(execResult);
                        functionResponses.push({
                          id: call.id,
                          name: callName,
                          response: execResult.toolResponse,
                        });
                      } catch (toolErr) {
                        functionResponses.push({
                          id: call.id,
                          name: callName,
                          response: {
                            error:
                              toolErr instanceof Error
                                ? toolErr.message
                                : 'Homebox tool execution failed.',
                          },
                        });
                      }
                    }
                  } finally {
                    activeToolCalls = Math.max(0, activeToolCalls - calls.length);
                    if (activeToolCalls === 0) {
                      safeSend({ type: 'tool_status', active: false });
                    }
                  }

                  if (!closed && session && functionResponses.length > 0) {
                    // Do not set `scheduling` on functionResponses when thinkingLevel is LOW
                    session.sendToolResponse({ functionResponses });
                  }
                }
              },
              onerror: (err: unknown) => {
                const errMsg =
                  err instanceof Error
                    ? err.message
                    : (err as { message?: string })?.message ||
                      'Gemini Live connection error.';
                safeSend({ type: 'error', message: errMsg });
              },
              onclose: () => {
                if (!closed) {
                  safeSend({ type: 'closed' });
                }
              },
            },
          });

          if (closed) {
            try {
              liveSession.close();
            } catch {
              // Ignore
            }
            return;
          }

          session = liveSession;
          safeSend({ type: 'ready', voiceName, liveModel });
        } catch (err) {
          const message =
            err instanceof Error
              ? err.message
              : 'Unable to start Gemini Live voice session.';
          safeSend({ type: 'error', message });
          cleanup();
          try {
            clientWs.close();
          } catch {
            // Ignore
          }
        }
        return;
      }

      if (type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
        if (duplexSession) {
          lastAudioFrameAt = Date.now();
          void duplexSession
            .send({
              event_type: 'input.audio.append',
              data: msg.data,
            })
            .catch(() => undefined);
        } else if (session) {
          try {
            session.sendRealtimeInput({
              audio: {
                data: msg.data,
                mimeType: 'audio/pcm;rate=16000',
              },
            });
          } catch {
            // Ignore transient send errors while closing
          }
        }
        return;
      }

      if (
        type === 'video' &&
        typeof msg.data === 'string' &&
        msg.data.length > 0 &&
        msg.data.length < 1_500_000
      ) {
        if (duplexSession) {
          void duplexSession
            .send({
              event_type: 'input.video.append',
              mime_type: 'image/jpeg',
              data: msg.data,
            })
            .catch(() => undefined);
        } else if (session) {
          try {
            session.sendRealtimeInput({
              video: {
                data: msg.data,
                mimeType: 'image/jpeg',
              },
            });
          } catch {
            // Ignore transient send errors while closing
          }
        }
        return;
      }

      if (
        type === 'qr_detected' &&
        (session || duplexSession) &&
        liveContext &&
        typeof msg.rawCode === 'string' &&
        msg.rawCode.trim().length > 0
      ) {
        try {
          const resolved = await resolveHomeboxQrOnServer(
            liveContext.baseUrl,
            liveContext.token,
            liveContext.mode,
            liveContext.locations,
            msg.rawCode
          );
          if (resolved && !closed) {
            safeSend({ type: 'qr_match', qrMatch: resolved.qrMatch });
            if (resolved.items.length > 0) {
              safeSend({ type: 'items', items: resolved.items });
            }
            // Duplex 1 rejects discrete mid-session text input events; only inject on Live 1
            if (session) {
              session.sendRealtimeInput({ text: resolved.contextText });
            }
          }
        } catch {
          // Ignore transient QR lookup errors
        }
        return;
      }

      if (type === 'action_result' && session && typeof msg.message === 'string') {
        const text = msg.message.trim();
        if (text) {
          try {
            session.sendRealtimeInput({ text });
          } catch {
            // Ignore
          }
        }
        return;
      }

      if (type === 'stop') {
        cleanup();
        try {
          clientWs.close();
        } catch {
          // Ignore
        }
      }
    });
  });

  // Mount Vite middlewares in dev, or serve dist/ in production
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        hmr: process.env.DISABLE_HMR === 'true' ? false : true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Homebox Pocket server running on http://0.0.0.0:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
