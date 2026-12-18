import type {
  HomeboxSettings,
  ImageResizePreset,
  LabelLayoutStyle,
  LabelSizePreset,
  LiveModelId,
  NiimbotModelId,
  PrinterBrand,
  PrinterLabelSettings,
  VoiceEngine,
} from '../types/homebox';

const STORAGE_KEY = 'homebox_pocket_settings_v1';
export const DEFAULT_SERVER_URL = 'https://inventory.theandersons.ca';
export const DEFAULT_IMAGE_RESIZE_PRESET: ImageResizePreset = 'medium';
export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
export const DEFAULT_VOICE_ENGINE: VoiceEngine = 'live';
export const DEFAULT_LIVE_MODEL: LiveModelId = 'gemini-live-1';
export const DEFAULT_LIVE_VOICE = 'Kore';

export const DEFAULT_PRINTER_SETTINGS: PrinterLabelSettings = {
  brand: 'niimbot',
  model: 'B1',
  labelSizePreset: '50x30',
  customWidthMm: 50,
  customHeightMm: 30,
  layout: 'qr-left',
  density: 3,
  defaultCopies: 1,
  fields: {
    showQrCode: true,
    showName: true,
    showLocation: true,
    showAssetId: true,
  },
  customText: '',
};

export interface PrinterBrandOption {
  id: PrinterBrand;
  label: string;
  note: string;
}

export interface NiimbotModelOption {
  id: NiimbotModelId;
  label: string;
  dpi: number;
  maxPrintheadPx: number;
  note: string;
}

export interface LabelSizePresetOption {
  id: LabelSizePreset;
  label: string;
  widthMm: number;
  heightMm: number;
  note: string;
}

export interface LabelLayoutOption {
  id: LabelLayoutStyle;
  label: string;
  note: string;
}

export const PRINTER_BRAND_OPTIONS: PrinterBrandOption[] = [
  {
    id: 'niimbot',
    label: 'Niimbot (Bluetooth LE)',
    note: 'Direct thermal printing over Web Bluetooth',
  },
];

export const NIIMBOT_MODEL_OPTIONS: NiimbotModelOption[] = [
  {
    id: 'B1',
    label: 'Niimbot B1 (203 dpi)',
    dpi: 203,
    maxPrintheadPx: 384,
    note: 'Standard 203 dpi · 20–50 mm rolls',
  },
  {
    id: 'auto',
    label: 'Auto-Detect on Connect',
    dpi: 203,
    maxPrintheadPx: 384,
    note: 'Reads printer model & capabilities over BLE',
  },
  {
    id: 'B1_PRO',
    label: 'Niimbot B1 Pro (300 dpi)',
    dpi: 300,
    maxPrintheadPx: 576,
    note: 'High-res 300 dpi · 20–50 mm rolls',
  },
  {
    id: 'B21',
    label: 'Niimbot B21 (203 dpi)',
    dpi: 203,
    maxPrintheadPx: 384,
    note: 'Retro 203 dpi · 20–50 mm rolls',
  },
  {
    id: 'B3S',
    label: 'Niimbot B3S (203 dpi)',
    dpi: 203,
    maxPrintheadPx: 576,
    note: 'Wide 203 dpi · up to 75 mm rolls',
  },
  {
    id: 'D110',
    label: 'Niimbot D110 (203 dpi)',
    dpi: 203,
    maxPrintheadPx: 96,
    note: 'Compact 203 dpi · 12–15 mm tape',
  },
];

export const LABEL_SIZE_PRESETS: LabelSizePresetOption[] = [
  {
    id: '50x30',
    label: '50 × 30 mm',
    widthMm: 50,
    heightMm: 30,
    note: 'Standard B1',
  },
  {
    id: '40x30',
    label: '40 × 30 mm',
    widthMm: 40,
    heightMm: 30,
    note: 'Medium rect',
  },
  {
    id: '50x80',
    label: '50 × 80 mm',
    widthMm: 50,
    heightMm: 80,
    note: 'Large tote',
  },
  {
    id: '40x20',
    label: '40 × 20 mm',
    widthMm: 40,
    heightMm: 20,
    note: 'Slim shelf',
  },
  {
    id: '30x15',
    label: '30 × 15 mm',
    widthMm: 30,
    heightMm: 15,
    note: 'Compact item',
  },
  {
    id: 'custom',
    label: 'Custom mm',
    widthMm: 50,
    heightMm: 30,
    note: 'Any roll size',
  },
];

export const LABEL_LAYOUT_OPTIONS: LabelLayoutOption[] = [
  {
    id: 'qr-left',
    label: 'QR Left',
    note: 'QR code on left, text stacked on right',
  },
  {
    id: 'qr-right',
    label: 'QR Right',
    note: 'Text stacked on left, QR code on right',
  },
  {
    id: 'qr-top',
    label: 'QR Top',
    note: 'QR code centered above text (great for tall labels)',
  },
  {
    id: 'text-only',
    label: 'Text Only',
    note: 'Full-width text without a QR code',
  },
];

export interface GeminiModelOption {
  id: string;
  label: string;
  note: string;
}

export interface GeminiVoiceOption {
  id: string;
  label: string;
  tone: string;
}

export interface GeminiLiveModelOption {
  id: LiveModelId;
  label: string;
  shortLabel: string;
  tagline: string;
  note: string;
}

export const GEMINI_LIVE_MODEL_OPTIONS: GeminiLiveModelOption[] = [
  {
    id: 'gemini-live-1',
    label: 'Gemini Live 1',
    shortLabel: 'Live 1',
    tagline: 'Default · Reliable tool calls & Low thinking',
    note: 'Production-grade voice agent with Low background thinking for accurate Homebox lookups, moves, and tagging across 70+ languages.',
  },
  {
    id: 'gemini-live-duplex-1',
    label: 'Gemini Live Duplex 1',
    shortLabel: 'Duplex 1',
    tagline: 'Preview · Simultaneous audio & vision',
    note: 'Full-duplex model that listens, watches your 1 FPS camera, thinks, and speaks at the same time with natural barge-ins and active listening (English-optimized).',
  },
];

export const GEMINI_MODEL_OPTIONS: GeminiModelOption[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Default)',
    note: 'Fast, balanced text & tool-calling model',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash Lite',
    note: 'Ultra-fast lightweight option',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    note: 'Higher reasoning (requires paid API key)',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    note: 'Deep reasoning (requires paid API key)',
  },
];

export const GEMINI_LIVE_VOICE_OPTIONS: GeminiVoiceOption[] = [
  {
    id: 'Kore',
    label: 'Kore (Default)',
    tone: 'Warm and conversational',
  },
  {
    id: 'Puck',
    label: 'Puck',
    tone: 'Bright and energetic',
  },
  {
    id: 'Zephyr',
    label: 'Zephyr',
    tone: 'Calm and crisp',
  },
  {
    id: 'Charon',
    label: 'Charon',
    tone: 'Deep and steady',
  },
  {
    id: 'Fenrir',
    label: 'Fenrir',
    tone: 'Rich and expressive',
  },
  {
    id: 'Aoede',
    label: 'Aoede',
    tone: 'Smooth and articulate',
  },
  {
    id: 'Leda',
    label: 'Leda',
    tone: 'Gentle and friendly',
  },
  {
    id: 'Orus',
    label: 'Orus',
    tone: 'Clear and confident',
  },
];

const VALID_PRESETS: ReadonlySet<string> = new Set([
  'small',
  'medium',
  'large',
  'original',
]);

const VALID_VOICE_ENGINES: ReadonlySet<string> = new Set(['live', 'standard']);
const VALID_LIVE_MODELS: ReadonlySet<string> = new Set([
  'gemini-live-1',
  'gemini-live-duplex-1',
]);
const VALID_PRINTER_BRANDS: ReadonlySet<string> = new Set(['niimbot']);
const VALID_NIIMBOT_MODELS: ReadonlySet<string> = new Set([
  'B1',
  'auto',
  'B1_PRO',
  'B21',
  'B3S',
  'D110',
]);
const VALID_LABEL_SIZES: ReadonlySet<string> = new Set([
  '50x30',
  '40x30',
  '50x80',
  '40x20',
  '30x15',
  'custom',
]);
const VALID_LABEL_LAYOUTS: ReadonlySet<string> = new Set([
  'qr-left',
  'qr-right',
  'qr-top',
  'text-only',
]);

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function normalizePrinterSettings(
  raw?: unknown,
  fallback: PrinterLabelSettings = DEFAULT_PRINTER_SETTINGS
): PrinterLabelSettings {
  const base: PrinterLabelSettings = {
    ...DEFAULT_PRINTER_SETTINGS,
    ...fallback,
    fields: {
      ...DEFAULT_PRINTER_SETTINGS.fields,
      ...(fallback?.fields ?? {}),
    },
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const src = raw as Partial<PrinterLabelSettings> & {
    fields?: Partial<PrinterLabelSettings['fields']>;
  };
  const brand: PrinterBrand =
    typeof src.brand === 'string' && VALID_PRINTER_BRANDS.has(src.brand)
      ? (src.brand as PrinterBrand)
      : base.brand;
  const model: NiimbotModelId =
    typeof src.model === 'string' && VALID_NIIMBOT_MODELS.has(src.model)
      ? (src.model as NiimbotModelId)
      : base.model;
  const labelSizePreset: LabelSizePreset =
    typeof src.labelSizePreset === 'string' && VALID_LABEL_SIZES.has(src.labelSizePreset)
      ? (src.labelSizePreset as LabelSizePreset)
      : base.labelSizePreset;
  const layout: LabelLayoutStyle =
    typeof src.layout === 'string' && VALID_LABEL_LAYOUTS.has(src.layout)
      ? (src.layout as LabelLayoutStyle)
      : base.layout;

  const rawFields: Partial<PrinterLabelSettings['fields']> =
    src.fields && typeof src.fields === 'object' && !Array.isArray(src.fields)
      ? src.fields
      : {};

  return {
    brand,
    model,
    labelSizePreset,
    customWidthMm: clampInt(src.customWidthMm, 12, 80, base.customWidthMm),
    customHeightMm: clampInt(src.customHeightMm, 12, 120, base.customHeightMm),
    layout,
    density: clampInt(src.density, 1, 5, base.density),
    defaultCopies: clampInt(src.defaultCopies, 1, 20, base.defaultCopies),
    fields: {
      showQrCode:
        typeof rawFields.showQrCode === 'boolean'
          ? rawFields.showQrCode
          : base.fields.showQrCode,
      showName:
        typeof rawFields.showName === 'boolean'
          ? rawFields.showName
          : base.fields.showName,
      showLocation:
        typeof rawFields.showLocation === 'boolean'
          ? rawFields.showLocation
          : base.fields.showLocation,
      showAssetId:
        typeof rawFields.showAssetId === 'boolean'
          ? rawFields.showAssetId
          : base.fields.showAssetId,
    },
    customText:
      typeof src.customText === 'string'
        ? src.customText.slice(0, 120)
        : base.customText.slice(0, 120),
  };
}

export function resolveLabelDimensionsMm(printer: PrinterLabelSettings): {
  widthMm: number;
  heightMm: number;
} {
  if (printer.labelSizePreset === 'custom') {
    return {
      widthMm: clampInt(printer.customWidthMm, 12, 80, 50),
      heightMm: clampInt(printer.customHeightMm, 12, 120, 30),
    };
  }
  const preset = LABEL_SIZE_PRESETS.find((p) => p.id === printer.labelSizePreset);
  return {
    widthMm: preset?.widthMm ?? 50,
    heightMm: preset?.heightMm ?? 30,
  };
}

function normalizeModelId(raw?: string): string {
  const cleaned = (raw || '').trim().replace(/^models\//i, '');
  if (!cleaned || cleaned.toLowerCase() === 'gemini-4-argon') {
    return DEFAULT_GEMINI_MODEL;
  }
  return cleaned;
}

function normalizeLiveVoice(raw?: string): string {
  const cleaned = (raw || '').trim();
  return cleaned && /^[a-zA-Z0-9_-]{2,64}$/.test(cleaned)
    ? cleaned
    : DEFAULT_LIVE_VOICE;
}

function normalizeLiveModel(raw?: string): LiveModelId {
  const cleaned = (raw || '').trim().replace(/^models\//i, '');
  return VALID_LIVE_MODELS.has(cleaned)
    ? (cleaned as LiveModelId)
    : DEFAULT_LIVE_MODEL;
}

export function loadSettings(): HomeboxSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        serverUrl: DEFAULT_SERVER_URL,
        apiToken: '',
        user: null,
        imageResizePreset: DEFAULT_IMAGE_RESIZE_PRESET,
        geminiModel: DEFAULT_GEMINI_MODEL,
        voiceEngine: DEFAULT_VOICE_ENGINE,
        liveModel: DEFAULT_LIVE_MODEL,
        liveVoiceName: DEFAULT_LIVE_VOICE,
        browserVoiceURI: '',
        itemCreationInstructions: '',
        assistantInstructions: '',
        printer: normalizePrinterSettings(),
      };
    }
    const parsed = JSON.parse(raw) as Partial<HomeboxSettings>;
    const preset =
      parsed.imageResizePreset && VALID_PRESETS.has(parsed.imageResizePreset)
        ? parsed.imageResizePreset
        : DEFAULT_IMAGE_RESIZE_PRESET;
    const voiceEngine: VoiceEngine =
      parsed.voiceEngine && VALID_VOICE_ENGINES.has(parsed.voiceEngine)
        ? parsed.voiceEngine
        : DEFAULT_VOICE_ENGINE;

    return {
      serverUrl: (parsed.serverUrl || DEFAULT_SERVER_URL).trim(),
      apiToken: (parsed.apiToken || '').trim(),
      tokenExpiresAt: parsed.tokenExpiresAt,
      user: parsed.user ?? null,
      imageResizePreset: preset,
      geminiModel: normalizeModelId(parsed.geminiModel),
      voiceEngine,
      liveModel: normalizeLiveModel(parsed.liveModel),
      liveVoiceName: normalizeLiveVoice(parsed.liveVoiceName),
      browserVoiceURI: (parsed.browserVoiceURI || '').trim(),
      itemCreationInstructions:
        typeof parsed.itemCreationInstructions === 'string'
          ? parsed.itemCreationInstructions
          : '',
      assistantInstructions:
        typeof parsed.assistantInstructions === 'string'
          ? parsed.assistantInstructions
          : '',
      printer: normalizePrinterSettings(parsed.printer),
    };
  } catch {
    return {
      serverUrl: DEFAULT_SERVER_URL,
      apiToken: '',
      user: null,
      imageResizePreset: DEFAULT_IMAGE_RESIZE_PRESET,
      geminiModel: DEFAULT_GEMINI_MODEL,
      voiceEngine: DEFAULT_VOICE_ENGINE,
      liveModel: DEFAULT_LIVE_MODEL,
      liveVoiceName: DEFAULT_LIVE_VOICE,
      browserVoiceURI: '',
      itemCreationInstructions: '',
      assistantInstructions: '',
      printer: normalizePrinterSettings(),
    };
  }
}

export function saveSettings(settings: HomeboxSettings): HomeboxSettings {
  const preset = VALID_PRESETS.has(settings.imageResizePreset)
    ? settings.imageResizePreset
    : DEFAULT_IMAGE_RESIZE_PRESET;
  const voiceEngine: VoiceEngine = VALID_VOICE_ENGINES.has(settings.voiceEngine)
    ? settings.voiceEngine
    : DEFAULT_VOICE_ENGINE;

  const cleaned: HomeboxSettings = {
    serverUrl: (settings.serverUrl || DEFAULT_SERVER_URL)
      .trim()
      .replace(/\/api\/v1\/?$/i, '')
      .replace(/\/+$/, ''),
    apiToken: settings.apiToken.trim().replace(/^Bearer\s+/i, '').trim(),
    tokenExpiresAt: settings.tokenExpiresAt,
    user: settings.user ?? null,
    imageResizePreset: preset,
    geminiModel: normalizeModelId(settings.geminiModel),
    voiceEngine,
    liveModel: normalizeLiveModel(settings.liveModel),
    liveVoiceName: normalizeLiveVoice(settings.liveVoiceName),
    browserVoiceURI: (settings.browserVoiceURI || '').trim(),
    itemCreationInstructions: (settings.itemCreationInstructions || '').trim(),
    assistantInstructions: (settings.assistantInstructions || '').trim(),
    printer: normalizePrinterSettings(settings.printer),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cleaned));
  return cleaned;
}

// ---------------------------------------------------------------------------
// Recent Searches (last 5 queries per scope)
// ---------------------------------------------------------------------------

export type SearchHistoryScope = 'inventory' | 'locations';

const RECENT_SEARCHES_PREFIX = 'homebox_pocket_recent_searches_v1_';
const MAX_RECENT_SEARCHES = 5;

export function loadRecentSearches(scope: SearchHistoryScope): string[] {
  try {
    const raw = localStorage.getItem(`${RECENT_SEARCHES_PREFIX}${scope}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

export function addRecentSearch(
  scope: SearchHistoryScope,
  rawTerm: string,
  replaceTerm?: string
): string[] {
  const term = rawTerm.trim();
  if (!term) return loadRecentSearches(scope);
  const existing = loadRecentSearches(scope);
  const lower = term.toLowerCase();
  const replaceLower = replaceTerm ? replaceTerm.trim().toLowerCase() : '';
  const deduped = existing.filter((item) => {
    const itemLower = item.toLowerCase();
    if (itemLower === lower) return false;
    if (replaceLower && itemLower === replaceLower) return false;
    return true;
  });
  const next = [term, ...deduped].slice(0, MAX_RECENT_SEARCHES);
  try {
    localStorage.setItem(`${RECENT_SEARCHES_PREFIX}${scope}`, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function removeRecentSearch(scope: SearchHistoryScope, term: string): string[] {
  const lower = term.trim().toLowerCase();
  const next = loadRecentSearches(scope).filter((item) => item.toLowerCase() !== lower);
  try {
    localStorage.setItem(`${RECENT_SEARCHES_PREFIX}${scope}`, JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export function clearRecentSearches(scope: SearchHistoryScope): string[] {
  try {
    localStorage.removeItem(`${RECENT_SEARCHES_PREFIX}${scope}`);
  } catch {
    // Ignore
  }
  return [];
}

// ---------------------------------------------------------------------------
// Recently Viewed Items (itemId -> epoch ms timestamp)
// ---------------------------------------------------------------------------

const RECENTLY_VIEWED_KEY = 'homebox_pocket_recently_viewed_v1';
const MAX_RECENTLY_VIEWED = 500;

export function loadRecentlyViewedMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(RECENTLY_VIEWED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [id, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
        out[id] = ts;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function recordItemViewed(itemId: string): Record<string, number> {
  const cleaned = itemId.trim();
  if (!cleaned) return loadRecentlyViewedMap();
  const map = loadRecentlyViewedMap();
  map[cleaned] = Date.now();
  const entries = Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_RECENTLY_VIEWED);
  const trimmed = Object.fromEntries(entries);
  try {
    localStorage.setItem(RECENTLY_VIEWED_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Inventory Sort & Filter Preferences
// ---------------------------------------------------------------------------

export type InventorySortField = 'name' | 'createdAt' | 'updatedAt' | 'recentlyViewed';
export type InventorySortDirection = 'asc' | 'desc';
export type InventoryPresenceFilter = 'all' | 'has' | 'missing';

export interface InventoryFilterSortPreferences {
  sortBy: InventorySortField;
  sortDir: InventorySortDirection;
  imageFilter: InventoryPresenceFilter;
  assetIdFilter: InventoryPresenceFilter;
  showLocations: boolean;
  locationId: string;
  labelId: string;
}

export const DEFAULT_INVENTORY_FILTER_SORT: InventoryFilterSortPreferences = {
  sortBy: 'name',
  sortDir: 'asc',
  imageFilter: 'all',
  assetIdFilter: 'all',
  showLocations: false,
  locationId: '',
  labelId: '',
};

const INVENTORY_FILTER_SORT_STORAGE_KEY = 'homebox_pocket_inventory_filter_sort_v1';

const VALID_INVENTORY_SORT_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'createdAt',
  'updatedAt',
  'recentlyViewed',
]);
const VALID_INVENTORY_SORT_DIRS: ReadonlySet<string> = new Set(['asc', 'desc']);
const VALID_INVENTORY_PRESENCE_FILTERS: ReadonlySet<string> = new Set([
  'all',
  'has',
  'missing',
]);

export function normalizeInventoryFilterSort(
  raw?: unknown,
  fallback: InventoryFilterSortPreferences = DEFAULT_INVENTORY_FILTER_SORT
): InventoryFilterSortPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const src = raw as Partial<InventoryFilterSortPreferences>;
  return {
    sortBy:
      typeof src.sortBy === 'string' && VALID_INVENTORY_SORT_FIELDS.has(src.sortBy)
        ? (src.sortBy as InventorySortField)
        : fallback.sortBy,
    sortDir:
      typeof src.sortDir === 'string' && VALID_INVENTORY_SORT_DIRS.has(src.sortDir)
        ? (src.sortDir as InventorySortDirection)
        : fallback.sortDir,
    imageFilter:
      typeof src.imageFilter === 'string' && VALID_INVENTORY_PRESENCE_FILTERS.has(src.imageFilter)
        ? (src.imageFilter as InventoryPresenceFilter)
        : fallback.imageFilter,
    assetIdFilter:
      typeof src.assetIdFilter === 'string' &&
      VALID_INVENTORY_PRESENCE_FILTERS.has(src.assetIdFilter)
        ? (src.assetIdFilter as InventoryPresenceFilter)
        : fallback.assetIdFilter,
    showLocations:
      typeof src.showLocations === 'boolean' ? src.showLocations : fallback.showLocations,
    locationId: typeof src.locationId === 'string' ? src.locationId.trim() : fallback.locationId,
    labelId: typeof src.labelId === 'string' ? src.labelId.trim() : fallback.labelId,
  };
}

export function loadInventoryFilterSort(): InventoryFilterSortPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_INVENTORY_FILTER_SORT };
  try {
    const raw = localStorage.getItem(INVENTORY_FILTER_SORT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_INVENTORY_FILTER_SORT };
    return normalizeInventoryFilterSort(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_INVENTORY_FILTER_SORT };
  }
}

export function saveInventoryFilterSort(
  patch: Partial<InventoryFilterSortPreferences>
): InventoryFilterSortPreferences {
  const current = loadInventoryFilterSort();
  const next = normalizeInventoryFilterSort({ ...current, ...patch }, current);
  try {
    localStorage.setItem(INVENTORY_FILTER_SORT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private mode errors
  }
  return next;
}

// ---------------------------------------------------------------------------
// Settings Backup Export & Import
// ---------------------------------------------------------------------------

const INVENTORY_VIEW_MODE_STORAGE_KEY = 'homebox_pocket_inventory_view_mode_v1';

export interface SettingsBackupPayload {
  app: 'homebox-pocket';
  schemaVersion: 2;
  exportedAt: string;
  appVersion: string;
  includesSession: boolean;
  settings: {
    serverUrl: string;
    imageResizePreset: ImageResizePreset;
    geminiModel: string;
    voiceEngine: VoiceEngine;
    liveModel?: LiveModelId;
    liveVoiceName: string;
    browserVoiceURI: string;
    itemCreationInstructions: string;
    assistantInstructions: string;
    printer: PrinterLabelSettings;
    apiToken?: string;
    tokenExpiresAt?: string;
    user?: HomeboxSettings['user'];
  };
  preferences: {
    inventoryViewMode?: 'list' | 'grid';
    inventoryFilterSort?: InventoryFilterSortPreferences;
    recentSearches?: {
      inventory: string[];
      locations: string[];
    };
    recentlyViewed?: Record<string, number>;
  };
}

export interface RestoreSettingsResult {
  settings: HomeboxSettings;
  restoredSession: boolean;
  restoredSections: string[];
  restoredPreferences: string[];
}

export function buildSettingsBackup(
  settings: HomeboxSettings,
  options: { includeSession: boolean; appVersion: string }
): SettingsBackupPayload {
  let inventoryViewMode: 'list' | 'grid' = 'list';
  try {
    if (localStorage.getItem(INVENTORY_VIEW_MODE_STORAGE_KEY) === 'grid') {
      inventoryViewMode = 'grid';
    }
  } catch {
    // Ignore storage read errors
  }

  const baseSettings: SettingsBackupPayload['settings'] = {
    serverUrl: (settings.serverUrl || DEFAULT_SERVER_URL).trim(),
    imageResizePreset: VALID_PRESETS.has(settings.imageResizePreset)
      ? settings.imageResizePreset
      : DEFAULT_IMAGE_RESIZE_PRESET,
    geminiModel: normalizeModelId(settings.geminiModel),
    voiceEngine: VALID_VOICE_ENGINES.has(settings.voiceEngine)
      ? settings.voiceEngine
      : DEFAULT_VOICE_ENGINE,
    liveModel: normalizeLiveModel(settings.liveModel),
    liveVoiceName: normalizeLiveVoice(settings.liveVoiceName),
    browserVoiceURI: (settings.browserVoiceURI || '').trim(),
    itemCreationInstructions: (settings.itemCreationInstructions || '').trim(),
    assistantInstructions: (settings.assistantInstructions || '').trim(),
    printer: normalizePrinterSettings(settings.printer),
  };

  const hasToken = Boolean(settings.apiToken && settings.apiToken.trim());
  const includeSession = Boolean(options.includeSession && hasToken);
  if (includeSession) {
    baseSettings.apiToken = settings.apiToken.trim();
    if (settings.tokenExpiresAt) {
      baseSettings.tokenExpiresAt = settings.tokenExpiresAt;
    }
    if (settings.user) {
      baseSettings.user = settings.user;
    }
  }

  return {
    app: 'homebox-pocket',
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    appVersion: options.appVersion,
    includesSession: includeSession,
    settings: baseSettings,
    preferences: {
      inventoryViewMode,
      inventoryFilterSort: loadInventoryFilterSort(),
      recentSearches: {
        inventory: loadRecentSearches('inventory'),
        locations: loadRecentSearches('locations'),
      },
      recentlyViewed: loadRecentlyViewedMap(),
    },
  };
}

function sanitizeServerUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw
    .trim()
    .replace(/\/api\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Server URL must start with http:// or https://.');
    }
    return trimmed;
  } catch {
    throw new Error('Backup contains an invalid Homebox Server URL.');
  }
}

export function parseAndRestoreSettingsBackup(
  rawJson: string,
  currentSettings: HomeboxSettings
): RestoreSettingsResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid JSON file. Please select a Homebox Pocket settings backup.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Unrecognized backup format.');
  }

  const root = parsed as Record<string, unknown>;
  const hasEnvelope =
    root.app === 'homebox-pocket' &&
    root.settings &&
    typeof root.settings === 'object' &&
    !Array.isArray(root.settings);

  const rawSettings = hasEnvelope
    ? (root.settings as Record<string, unknown>)
    : (root as Record<string, unknown>);

  const recognizedKeys = [
    'serverUrl',
    'imageResizePreset',
    'geminiModel',
    'voiceEngine',
    'liveModel',
    'liveVoiceName',
    'browserVoiceURI',
    'itemCreationInstructions',
    'assistantInstructions',
    'printer',
  ];
  const hasAnyRecognizedKey = recognizedKeys.some((k) => k in rawSettings);
  if (!hasEnvelope && !hasAnyRecognizedKey) {
    throw new Error('This file does not appear to be a Homebox Pocket settings backup.');
  }

  const nextServerUrl = sanitizeServerUrl(
    rawSettings.serverUrl,
    currentSettings.serverUrl || DEFAULT_SERVER_URL
  );
  const currentNormalizedUrl = (currentSettings.serverUrl || DEFAULT_SERVER_URL)
    .trim()
    .replace(/\/api\/v1\/?$/i, '')
    .replace(/\/+$/, '');

  const importedToken =
    typeof rawSettings.apiToken === 'string'
      ? rawSettings.apiToken.trim().replace(/^Bearer\s+/i, '').trim()
      : '';
  const restoredSession = Boolean(importedToken);
  const keepCurrentSession =
    !restoredSession &&
    Boolean(currentSettings.apiToken) &&
    nextServerUrl.toLowerCase() === currentNormalizedUrl.toLowerCase();

  const nextApiToken = restoredSession
    ? importedToken
    : keepCurrentSession
      ? currentSettings.apiToken
      : '';

  const nextTokenExpiresAt = restoredSession
    ? typeof rawSettings.tokenExpiresAt === 'string'
      ? rawSettings.tokenExpiresAt
      : undefined
    : keepCurrentSession
      ? currentSettings.tokenExpiresAt
      : undefined;

  const nextUser = restoredSession
    ? rawSettings.user && typeof rawSettings.user === 'object' && !Array.isArray(rawSettings.user)
      ? (rawSettings.user as HomeboxSettings['user'])
      : null
    : keepCurrentSession
      ? currentSettings.user ?? null
      : null;

  const rawPreset =
    typeof rawSettings.imageResizePreset === 'string'
      ? rawSettings.imageResizePreset
      : currentSettings.imageResizePreset;
  const nextPreset: ImageResizePreset = VALID_PRESETS.has(rawPreset)
    ? (rawPreset as ImageResizePreset)
    : DEFAULT_IMAGE_RESIZE_PRESET;

  const rawEngine =
    typeof rawSettings.voiceEngine === 'string'
      ? rawSettings.voiceEngine
      : currentSettings.voiceEngine;
  const nextVoiceEngine: VoiceEngine = VALID_VOICE_ENGINES.has(rawEngine)
    ? (rawEngine as VoiceEngine)
    : DEFAULT_VOICE_ENGINE;

  const nextModel =
    typeof rawSettings.geminiModel === 'string'
      ? normalizeModelId(rawSettings.geminiModel)
      : currentSettings.geminiModel;

  const nextLiveModel =
    typeof rawSettings.liveModel === 'string'
      ? normalizeLiveModel(rawSettings.liveModel)
      : normalizeLiveModel(currentSettings.liveModel);

  const nextLiveVoice =
    typeof rawSettings.liveVoiceName === 'string'
      ? normalizeLiveVoice(rawSettings.liveVoiceName)
      : currentSettings.liveVoiceName;

  const nextBrowserVoice =
    typeof rawSettings.browserVoiceURI === 'string'
      ? rawSettings.browserVoiceURI.trim()
      : currentSettings.browserVoiceURI;

  const nextItemInstructions =
    typeof rawSettings.itemCreationInstructions === 'string'
      ? rawSettings.itemCreationInstructions.trim().slice(0, 2000)
      : currentSettings.itemCreationInstructions;

  const nextAssistantInstructions =
    typeof rawSettings.assistantInstructions === 'string'
      ? rawSettings.assistantInstructions.trim().slice(0, 2000)
      : currentSettings.assistantInstructions;

  const hasPrinterSection = Boolean(
    rawSettings.printer &&
      typeof rawSettings.printer === 'object' &&
      !Array.isArray(rawSettings.printer)
  );
  const nextPrinter = hasPrinterSection
    ? normalizePrinterSettings(rawSettings.printer, currentSettings.printer)
    : normalizePrinterSettings(currentSettings.printer);

  const restoredSections: string[] = [];
  if (typeof rawSettings.serverUrl === 'string' && rawSettings.serverUrl.trim()) {
    restoredSections.push('server URL');
  }
  if (typeof rawSettings.imageResizePreset === 'string') {
    restoredSections.push('image upload size');
  }
  if (
    typeof rawSettings.geminiModel === 'string' ||
    typeof rawSettings.voiceEngine === 'string' ||
    typeof rawSettings.liveModel === 'string' ||
    typeof rawSettings.liveVoiceName === 'string' ||
    typeof rawSettings.browserVoiceURI === 'string' ||
    typeof rawSettings.itemCreationInstructions === 'string' ||
    typeof rawSettings.assistantInstructions === 'string'
  ) {
    restoredSections.push('AI & voice');
  }
  if (hasPrinterSection) {
    restoredSections.push('printer & labels');
  }

  const savedSettings = saveSettings({
    serverUrl: nextServerUrl,
    apiToken: nextApiToken,
    tokenExpiresAt: nextTokenExpiresAt,
    user: nextUser,
    imageResizePreset: nextPreset,
    geminiModel: nextModel,
    voiceEngine: nextVoiceEngine,
    liveModel: nextLiveModel,
    liveVoiceName: nextLiveVoice,
    browserVoiceURI: nextBrowserVoice,
    itemCreationInstructions: nextItemInstructions,
    assistantInstructions: nextAssistantInstructions,
    printer: nextPrinter,
  });

  const restoredPreferences: string[] = [];

  if (
    root.preferences &&
    typeof root.preferences === 'object' &&
    !Array.isArray(root.preferences)
  ) {
    const prefs = root.preferences as Record<string, unknown>;

    if (prefs.inventoryViewMode === 'grid' || prefs.inventoryViewMode === 'list') {
      try {
        localStorage.setItem(INVENTORY_VIEW_MODE_STORAGE_KEY, prefs.inventoryViewMode);
        restoredPreferences.push('view mode');
      } catch {
        // Ignore
      }
    }

    if (
      prefs.inventoryFilterSort &&
      typeof prefs.inventoryFilterSort === 'object' &&
      !Array.isArray(prefs.inventoryFilterSort)
    ) {
      const normalized = normalizeInventoryFilterSort(prefs.inventoryFilterSort);
      try {
        localStorage.setItem(INVENTORY_FILTER_SORT_STORAGE_KEY, JSON.stringify(normalized));
        restoredPreferences.push('sort & filter');
      } catch {
        // Ignore
      }
    }

    if (
      prefs.recentSearches &&
      typeof prefs.recentSearches === 'object' &&
      !Array.isArray(prefs.recentSearches)
    ) {
      const searches = prefs.recentSearches as Record<string, unknown>;
      let restoredAnySearch = false;
      for (const scope of ['inventory', 'locations'] as const) {
        const list = searches[scope];
        if (Array.isArray(list)) {
          const cleaned = list
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim())
            .slice(0, MAX_RECENT_SEARCHES);
          try {
            localStorage.setItem(
              `${RECENT_SEARCHES_PREFIX}${scope}`,
              JSON.stringify(cleaned)
            );
            restoredAnySearch = true;
          } catch {
            // Ignore
          }
        }
      }
      if (restoredAnySearch) restoredPreferences.push('recent searches');
    }

    if (
      prefs.recentlyViewed &&
      typeof prefs.recentlyViewed === 'object' &&
      !Array.isArray(prefs.recentlyViewed)
    ) {
      const entries = Object.entries(prefs.recentlyViewed as Record<string, unknown>)
        .filter(([, ts]) => typeof ts === 'number' && Number.isFinite(ts) && ts > 0)
        .sort((a, b) => Number(b[1]) - Number(a[1]))
        .slice(0, MAX_RECENTLY_VIEWED);
      try {
        localStorage.setItem(RECENTLY_VIEWED_KEY, JSON.stringify(Object.fromEntries(entries)));
        if (entries.length > 0) restoredPreferences.push('recently viewed');
      } catch {
        // Ignore
      }
    }
  }

  return {
    settings: savedSettings,
    restoredSession,
    restoredSections,
    restoredPreferences,
  };
}
