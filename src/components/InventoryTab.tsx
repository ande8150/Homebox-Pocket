import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  CheckSquare,
  ChevronRight,
  Folder,
  FolderInput,
  LayoutGrid,
  List,
  Mic,
  PackageOpen,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  SlidersHorizontal,
  Tag,
  X,
} from 'lucide-react';
import type {
  HomeboxItemSummary,
  HomeboxLabelTreeNode,
  HomeboxLocationSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
} from '../types/homebox';
import { getItems } from '../lib/homeboxApi';
import {
  addRecentSearch,
  clearRecentSearches,
  loadInventoryFilterSort,
  loadRecentlyViewedMap,
  loadRecentSearches,
  recordItemViewed,
  removeRecentSearch,
  saveInventoryFilterSort,
  type InventoryPresenceFilter,
  type InventorySortDirection,
  type InventorySortField,
} from '../lib/storage';
import {
  collectDescendantLocationIds,
  findLocationTreeNode,
  flattenLabelTree,
} from '../lib/treeUtils';
import { ItemCard } from './ItemCard';
import { BulkActionSheet } from './BulkActionSheet';
import type { BulkActionMode } from './BulkActionSheet';
import { RecentSearchesPopover } from './RecentSearchesPopover';
import { useBackHandler } from '../hooks/useBackNavigation';

type SortField = InventorySortField;
type SortDirection = InventorySortDirection;
type PresenceFilter = InventoryPresenceFilter;
type InventoryViewMode = 'list' | 'grid';

const VIEW_MODE_STORAGE_KEY = 'homebox_pocket_inventory_view_mode_v1';

function loadSavedViewMode(): InventoryViewMode {
  if (typeof window === 'undefined') return 'list';
  try {
    return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === 'grid' ? 'grid' : 'list';
  } catch {
    return 'list';
  }
}

const SORT_OPTIONS: Array<{
  id: SortField;
  label: string;
  shortLabel: string;
  defaultDir: SortDirection;
}> = [
  { id: 'name', label: 'Alphabetical', shortLabel: 'A–Z', defaultDir: 'asc' },
  { id: 'createdAt', label: 'Creation Date', shortLabel: 'Created', defaultDir: 'desc' },
  { id: 'updatedAt', label: 'Modified Date', shortLabel: 'Modified', defaultDir: 'desc' },
  {
    id: 'recentlyViewed',
    label: 'Recently Viewed',
    shortLabel: 'Recent',
    defaultDir: 'desc',
  },
];

function itemHasImage(item: HomeboxItemSummary): boolean {
  return Boolean(item.thumbnailId || item.imageId);
}

function itemHasAssetId(item: HomeboxItemSummary): boolean {
  const raw = String(item.assetId || '').trim();
  return Boolean(raw && raw !== '000-000' && raw !== '0');
}

function parseTimestamp(iso?: string): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

interface InventoryTabProps {
  settings: HomeboxSettings;
  locations: HomeboxLocationSummary[];
  locationTree: HomeboxLocationTreeNode[];
  locationAncestorMap: Map<string, HomeboxLocationTreeNode[]>;
  labelTree: HomeboxLabelTreeNode[];
  selectedLabelId: string;
  onChangeSelectedLabelId: (id: string) => void;
  refreshNonce: number;
  recentlyViewedVersion: number;
  onRefreshGlobal: () => void;
  onSelectItem: (itemId: string) => void;
  onNavigateToLocation: (locationId: string) => void;
  onOpenScanner: () => void;
  onGoToSettings: () => void;
  onOpenAddModal: () => void;
  onOpenVoice: () => void;
}

export function InventoryTab({
  settings,
  locations,
  locationTree,
  locationAncestorMap,
  labelTree,
  selectedLabelId,
  onChangeSelectedLabelId,
  refreshNonce,
  recentlyViewedVersion,
  onRefreshGlobal,
  onSelectItem,
  onNavigateToLocation,
  onOpenScanner,
  onGoToSettings,
  onOpenAddModal,
  onOpenVoice,
}: InventoryTabProps) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    loadRecentSearches('inventory')
  );
  const [recentOpen, setRecentOpen] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastSessionSavedTermRef = useRef<string | undefined>(undefined);

  // Filter & Sort states (restored from last session)
  const initialFilterSort = useMemo(() => loadInventoryFilterSort(), []);
  const [selectedLocationId, setSelectedLocationId] = useState(initialFilterSort.locationId);
  const [imageFilter, setImageFilter] = useState<PresenceFilter>(initialFilterSort.imageFilter);
  const [assetIdFilter, setAssetIdFilter] = useState<PresenceFilter>(
    initialFilterSort.assetIdFilter
  );
  const [showLocations, setShowLocations] = useState<boolean>(initialFilterSort.showLocations);
  const [sortBy, setSortBy] = useState<SortField>(initialFilterSort.sortBy);
  const [sortDir, setSortDir] = useState<SortDirection>(initialFilterSort.sortDir);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [viewMode, setViewMode] = useState<InventoryViewMode>(() => loadSavedViewMode());

  useEffect(() => {
    saveInventoryFilterSort({
      locationId: selectedLocationId,
      imageFilter,
      assetIdFilter,
      showLocations,
      sortBy,
      sortDir,
    });
  }, [selectedLocationId, imageFilter, assetIdFilter, showLocations, sortBy, sortDir]);

  useEffect(() => {
    if (!showLocations) {
      setSelectedLocationIds([]);
    }
  }, [showLocations]);

  const handleChangeViewMode = (nextMode: InventoryViewMode) => {
    setViewMode(nextMode);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage quota / private mode errors
    }
  };

  const [items, setItems] = useState<HomeboxItemSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manualReload, setManualReload] = useState(0);

  // Multi-select bulk edit state (items and matching locations/totes)
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedLocationIds, setSelectedLocationIds] = useState<string[]>([]);
  const [bulkActionMode, setBulkActionMode] = useState<BulkActionMode>(null);
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);

  useBackHandler(recentOpen, () => setRecentOpen(false));
  useBackHandler(selectionMode, () => {
    setSelectionMode(false);
    setSelectedIds([]);
    setSelectedLocationIds([]);
  });
  useBackHandler(filtersOpen, () => setFiltersOpen(false));
  useBackHandler(Boolean(bulkActionMode), () => setBulkActionMode(null));

  const isSignedIn = Boolean(settings.serverUrl.trim() && settings.apiToken.trim());
  const flatLabels = useMemo(() => flattenLabelTree(labelTree), [labelTree]);

  // Clear a restored location or tag filter if that location/tag no longer exists on the server
  useEffect(() => {
    if (selectedLocationId && locations.length > 0) {
      if (!locations.some((loc) => loc.id === selectedLocationId)) {
        setSelectedLocationId('');
      }
    }
  }, [selectedLocationId, locations]);

  useEffect(() => {
    if (selectedLabelId && flatLabels.length > 0) {
      if (!flatLabels.some((lbl) => lbl.id === selectedLabelId)) {
        onChangeSelectedLabelId('');
      }
    }
  }, [selectedLabelId, flatLabels, onChangeSelectedLabelId]);

  const recentlyViewedMap = useMemo(
    () => loadRecentlyViewedMap(),
    [recentlyViewedVersion, refreshNonce]
  );

  const commitRecentSearch = useCallback((rawTerm: string, replacePrevious = false) => {
    const cleaned = rawTerm.trim();
    if (!cleaned) return;
    const replaceTerm = replacePrevious ? lastSessionSavedTermRef.current : undefined;
    const updated = addRecentSearch('inventory', cleaned, replaceTerm);
    lastSessionSavedTermRef.current = cleaned;
    setRecentSearches(updated);
  }, []);

  // Debounce live search query
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Auto-save settled searches after brief pause so mobile searches without Enter are remembered
  useEffect(() => {
    const cleaned = query.trim();
    if (cleaned.length < 2) return;
    const timer = window.setTimeout(() => {
      commitRecentSearch(cleaned, true);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [query, commitRecentSearch]);

  // Close recent searches popover when clicking outside
  useEffect(() => {
    if (!recentOpen) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setRecentOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, [recentOpen]);

  const filteredLocationIds = useMemo(() => {
    if (!selectedLocationId) return [];
    const node = findLocationTreeNode(locationTree, selectedLocationId);
    return node ? collectDescendantLocationIds(node) : [selectedLocationId];
  }, [selectedLocationId, locationTree]);

  const filteredLocationIdsKey = filteredLocationIds.join(',');

  useEffect(() => {
    if (!isSignedIn) {
      setItems([]);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    getItems(settings, {
      q: debouncedQuery,
      locationIds: filteredLocationIds.length > 0 ? filteredLocationIds : undefined,
      includeSubLocations: filteredLocationIds.length > 0,
      includeLocations: showLocations,
      labelId: selectedLabelId || undefined,
      pageSize: 500,
    })
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unable to load inventory.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    isSignedIn,
    settings.serverUrl,
    settings.apiToken,
    debouncedQuery,
    filteredLocationIdsKey,
    showLocations,
    selectedLabelId,
    refreshNonce,
    manualReload,
  ]);

  // Apply client-side filters (Images, Asset ID) and Sort Order (Alphabetical, Created, Modified, Recently Viewed)
  const visibleItems = useMemo(() => {
    const filtered = items.filter((item) => {
      if (imageFilter === 'has' && !itemHasImage(item)) return false;
      if (imageFilter === 'missing' && itemHasImage(item)) return false;
      if (assetIdFilter === 'has' && !itemHasAssetId(item)) return false;
      if (assetIdFilter === 'missing' && itemHasAssetId(item)) return false;
      return true;
    });

    const dirMultiplier = sortDir === 'asc' ? 1 : -1;
    const compareAlpha = (a: HomeboxItemSummary, b: HomeboxItemSummary) =>
      (a.name || '').localeCompare(b.name || '', undefined, {
        sensitivity: 'base',
        numeric: true,
      });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'name') {
        return compareAlpha(a, b) * dirMultiplier;
      }
      if (sortBy === 'createdAt') {
        const diff = parseTimestamp(a.createdAt) - parseTimestamp(b.createdAt);
        return diff !== 0 ? diff * dirMultiplier : compareAlpha(a, b);
      }
      if (sortBy === 'updatedAt') {
        const aTime = parseTimestamp(a.updatedAt) || parseTimestamp(a.createdAt);
        const bTime = parseTimestamp(b.updatedAt) || parseTimestamp(b.createdAt);
        const diff = aTime - bTime;
        return diff !== 0 ? diff * dirMultiplier : compareAlpha(a, b);
      }
      // Recently Viewed: always group viewed items ahead of never-viewed items
      const aViewed = recentlyViewedMap[a.id] || 0;
      const bViewed = recentlyViewedMap[b.id] || 0;
      if (aViewed > 0 && bViewed === 0) return -1;
      if (aViewed === 0 && bViewed > 0) return 1;
      if (aViewed === 0 && bViewed === 0) return compareAlpha(a, b);
      const diff = aViewed - bViewed;
      return diff !== 0 ? diff * dirMultiplier : compareAlpha(a, b);
    });
  }, [items, imageFilter, assetIdFilter, sortBy, sortDir, recentlyViewedMap]);

  // Locations are either excluded (showLocations = false) or returned inline inside visibleItems (showLocations = true)
  const matchingLocations: HomeboxLocationSummary[] = [];

  const visibleItemEntries = useMemo(
    () => visibleItems.filter((it) => !it.isLocation),
    [visibleItems]
  );
  const visibleLocationEntries = useMemo(
    () => visibleItems.filter((it) => Boolean(it.isLocation)),
    [visibleItems]
  );

  const activeLocationName = locations.find((l) => l.id === selectedLocationId)?.name;
  const activeLabelName = flatLabels.find((l) => l.id === selectedLabelId)?.name;
  const isCustomSort = sortBy !== 'name' || sortDir !== 'asc';
  const activeFilterCount =
    (selectedLocationId ? 1 : 0) +
    (selectedLabelId ? 1 : 0) +
    (imageFilter !== 'all' ? 1 : 0) +
    (assetIdFilter !== 'all' ? 1 : 0) +
    (showLocations ? 1 : 0);
  const hasAnyFilter = Boolean(query.trim() || activeFilterCount > 0 || isCustomSort);
  const activeSortMeta = SORT_OPTIONS.find((opt) => opt.id === sortBy) || SORT_OPTIONS[0];

  const resetFiltersAndSort = () => {
    setSelectedLocationId('');
    onChangeSelectedLabelId('');
    setImageFilter('all');
    setAssetIdFilter('all');
    setShowLocations(false);
    setSortBy('name');
    setSortDir('asc');
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleSelectLocationId = (id: string) => {
    setSelectedLocationIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleLongPressSelect = (id: string) => {
    setSelectionMode(true);
    setSelectedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const handleLongPressSelectLocation = (id: string) => {
    setSelectionMode(true);
    setSelectedLocationIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedIds([]);
    setSelectedLocationIds([]);
  };

  const totalSelectableCount = visibleItems.length + matchingLocations.length;
  const totalSelectedCount = selectedIds.length + selectedLocationIds.length;
  const allVisibleSelected =
    totalSelectableCount > 0 &&
    visibleItemEntries.every((it) => selectedIds.includes(it.id)) &&
    visibleLocationEntries.every((loc) => selectedLocationIds.includes(loc.id)) &&
    matchingLocations.every((loc) => selectedLocationIds.includes(loc.id));

  const handleToggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
      setSelectedLocationIds([]);
    } else {
      setSelectedIds(visibleItemEntries.map((it) => it.id));
      setSelectedLocationIds([
        ...visibleLocationEntries.map((loc) => loc.id),
        ...matchingLocations.map((loc) => loc.id),
      ]);
    }
  };

  const handleToggleSelectMatchingLocations = () => {
    const allLocsSelected =
      matchingLocations.length > 0 &&
      matchingLocations.every((loc) => selectedLocationIds.includes(loc.id));
    if (allLocsSelected) {
      setSelectedLocationIds([]);
    } else {
      setSelectedLocationIds(matchingLocations.map((loc) => loc.id));
    }
  };

  const handleSelectItemWithHistory = (itemId: string) => {
    if (query.trim()) {
      commitRecentSearch(query, true);
    }
    setRecentOpen(false);
    onSelectItem(itemId);
  };

  const handleNavigateLocationWithHistory = (locationId: string) => {
    if (query.trim()) {
      commitRecentSearch(query, true);
    }
    recordItemViewed(locationId);
    setRecentOpen(false);
    onNavigateToLocation(locationId);
  };

  if (!isSignedIn) {
    return (
      <div className="max-w-lg mx-auto mt-10 rounded-3xl bg-[#14171D] border border-white/[0.08] p-6 text-center">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400">
          <SettingsIcon size={26} />
        </div>
        <h2 className="mt-4 text-xl font-bold text-[#F3F5F8]">Sign in to Homebox</h2>
        <p className="mt-2 text-sm text-[#9AA2B1] leading-relaxed">
          Sign in with your Homebox username and password in Settings to browse, scan, bulk-edit,
          and control your inventory by voice.
        </p>
        <button
          type="button"
          onClick={onGoToSettings}
          className="mt-5 w-full min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] font-semibold text-sm transition-colors"
        >
          Go to Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Quiet Status & Active Filters / Sort Summary */}
      <div className="flex items-center justify-between gap-2 text-xs text-[#8E96A4]">
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          <span className="font-mono tabular-nums text-[#CBD2DF]">
            {loading
              ? 'Loading...'
              : showLocations
              ? `${visibleItems.length} result${visibleItems.length === 1 ? '' : 's'}`
              : `${visibleItems.length} item${visibleItems.length === 1 ? '' : 's'}`}
          </span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => {
              setRecentOpen(false);
              setFiltersOpen(true);
            }}
            aria-label={`Sorted by ${activeSortMeta.label} (${sortDir === 'asc' ? 'Ascending' : 'Descending'}). Open filter and sort menu.`}
            className={`min-h-[32px] px-2 -mx-1 rounded-lg inline-flex items-center gap-1 transition-colors hover:bg-white/[0.06] active:bg-white/[0.1] ${
              isCustomSort
                ? 'text-amber-300 hover:text-amber-200'
                : 'text-[#CBD2DF] hover:text-amber-300'
            }`}
          >
            {sortDir === 'asc' ? (
              <ArrowUpNarrowWide size={13} className="shrink-0" />
            ) : (
              <ArrowDownWideNarrow size={13} className="shrink-0" />
            )}
            <span>
              {activeSortMeta.shortLabel} {sortDir === 'asc' ? '↑' : '↓'}
            </span>
          </button>
          {showLocations && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-sky-300">Locations Shown</span>
            </>
          )}
          {imageFilter !== 'all' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-300">
                {imageFilter === 'has' ? 'Has Images' : 'Missing Images'}
              </span>
            </>
          )}
          {assetIdFilter !== 'all' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-300">
                {assetIdFilter === 'has' ? 'Has Asset ID' : 'Missing Asset ID'}
              </span>
            </>
          )}
          {activeLocationName && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-300 truncate">In {activeLocationName}</span>
            </>
          )}
          {activeLabelName && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-300 truncate">Tag: {activeLabelName}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {hasAnyFilter && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setDebouncedQuery('');
                resetFiltersAndSort();
              }}
              className="min-h-[34px] px-2 text-xs font-medium text-amber-400 hover:text-amber-300 whitespace-nowrap shrink-0"
            >
              Clear
            </button>
          )}

          <div
            role="group"
            aria-label="Inventory view mode"
            className="inline-flex items-center rounded-lg bg-[#14171D] border border-white/[0.08] p-0.5 shrink-0"
          >
            <button
              type="button"
              onClick={() => handleChangeViewMode('list')}
              aria-label="List view"
              aria-pressed={viewMode === 'list'}
              title="List view"
              className={`w-8 h-7 rounded-md flex items-center justify-center transition-colors ${
                viewMode === 'list'
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'text-[#7D8596] hover:text-[#CBD2DF]'
              }`}
            >
              <List size={15} />
            </button>
            <button
              type="button"
              onClick={() => handleChangeViewMode('grid')}
              aria-label="Grid view"
              aria-pressed={viewMode === 'grid'}
              title="Grid view"
              className={`w-8 h-7 rounded-md flex items-center justify-center transition-colors ${
                viewMode === 'grid'
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'text-[#7D8596] hover:text-[#CBD2DF]'
              }`}
            >
              <LayoutGrid size={15} />
            </button>
          </div>
        </div>
      </div>

      {/* Bulk Action Success Notice */}
      {bulkNotice && (
        <div className="rounded-2xl bg-emerald-500/15 border border-emerald-500/35 p-3.5 flex items-center justify-between gap-2 text-sm text-emerald-300">
          <div className="flex items-center gap-2 min-w-0">
            <Check size={17} className="shrink-0" />
            <span className="truncate">{bulkNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setBulkNotice(null)}
            aria-label="Dismiss notice"
            className="min-w-[32px] min-h-[32px] flex items-center justify-center text-emerald-300/80 hover:text-white"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="rounded-2xl bg-rose-500/10 border border-rose-500/30 p-4 flex items-start gap-3">
          <AlertCircle size={20} className="text-rose-400 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-rose-200">{error}</p>
            <div className="mt-2.5 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setManualReload((n) => n + 1)}
                className="text-xs font-semibold text-rose-300 underline underline-offset-2"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={onGoToSettings}
                className="text-xs font-semibold text-[#CBD2DF] underline underline-offset-2"
              >
                Check Sign In
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unified Search: Matching Locations & Totes (supports multi-select bulk move) */}
      {matchingLocations.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-[#8E96A4]">
              Matching Locations &amp; Totes ({matchingLocations.length})
            </p>
            {selectionMode ? (
              <button
                type="button"
                onClick={handleToggleSelectMatchingLocations}
                className="text-xs font-medium text-sky-300 hover:text-sky-200"
              >
                {matchingLocations.every((loc) => selectedLocationIds.includes(loc.id))
                  ? 'Clear Locations'
                  : 'Select All Locations'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSelectionMode(true)}
                className="text-xs font-medium text-sky-300 hover:text-sky-200 inline-flex items-center gap-1"
              >
                <CheckSquare size={12} />
                <span>Select to Move</span>
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {matchingLocations.map((loc) => {
              const trail = locationAncestorMap.get(loc.id);
              const pathLabel =
                trail && trail.length > 1
                  ? trail
                      .slice(0, -1)
                      .map((n) => n.name)
                      .join(' › ')
                  : loc.description || '';
              const isChecked = selectedLocationIds.includes(loc.id);
              return (
                <button
                  key={loc.id}
                  type="button"
                  onClick={() => {
                    if (selectionMode) {
                      toggleSelectLocationId(loc.id);
                      return;
                    }
                    handleNavigateLocationWithHistory(loc.id);
                  }}
                  className={`w-full min-h-[54px] px-3.5 py-2.5 rounded-2xl border flex items-center gap-3 text-left transition-colors ${
                    selectionMode && isChecked
                      ? 'bg-sky-500/15 border-sky-500/55'
                      : selectionMode
                      ? 'bg-[#14171D] border-white/[0.1] hover:border-sky-500/40'
                      : 'bg-[#14171D] border-amber-500/25 hover:border-amber-500/55'
                  }`}
                >
                  {selectionMode && (
                    <span
                      className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 border transition-colors ${
                        isChecked
                          ? 'bg-sky-500 border-sky-500 text-[#0B0D10]'
                          : 'border-white/25 bg-[#0B0D10]'
                      }`}
                    >
                      {isChecked && <Check size={13} strokeWidth={3} />}
                    </span>
                  )}
                  <Folder
                    size={18}
                    className={
                      selectionMode && isChecked
                        ? 'text-sky-400 shrink-0'
                        : 'text-amber-400 shrink-0'
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-sm font-semibold truncate ${
                        selectionMode && isChecked ? 'text-sky-100' : 'text-[#F3F5F8]'
                      }`}
                    >
                      {loc.name}
                    </p>
                    {pathLabel && (
                      <p className="text-xs text-[#8E96A4] truncate">{pathLabel}</p>
                    )}
                  </div>
                  {!selectionMode && (
                    <ChevronRight size={16} className="text-[#6B7280] shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Loading Skeletons */}
      {loading && items.length === 0 && !error && (
        <div
          className={
            viewMode === 'grid'
              ? 'grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2 sm:gap-2.5 md:gap-3'
              : 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3'
          }
        >
          {Array.from({ length: viewMode === 'grid' ? 12 : 6 }).map((_, idx) => (
            <div
              key={idx}
              className={
                viewMode === 'grid'
                  ? 'aspect-[4/5] rounded-xl bg-[#14171D] border border-white/[0.05] animate-pulse'
                  : 'h-[88px] rounded-2xl bg-[#14171D] border border-white/[0.05] animate-pulse'
              }
            />
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && !error && visibleItems.length === 0 && matchingLocations.length === 0 && (
        <div className="rounded-3xl bg-[#14171D] border border-white/[0.07] p-8 text-center">
          <PackageOpen size={32} className="mx-auto text-[#6B7280]" />
          <h3 className="mt-3 text-base font-semibold text-[#F3F5F8]">
            {hasAnyFilter ? 'No matching items or locations' : 'Your inventory is empty'}
          </h3>
          <p className="mt-1 text-sm text-[#8E96A4]">
            {hasAnyFilter
              ? 'Try another search term or adjust your active filters.'
              : 'Tap + below to add an item or use the microphone to add by voice.'}
          </p>
        </div>
      )}

      {/* Inventory Cards (List or Dense Image+Title Grid) */}
      {visibleItems.length > 0 && (
        <div
          className={
            viewMode === 'grid'
              ? 'grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2 sm:gap-2.5 md:gap-3'
              : 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3'
          }
        >
          {visibleItems.map((item) => {
            const isLoc = Boolean(item.isLocation);
            return (
              <ItemCard
                key={item.id}
                item={item}
                settings={settings}
                locationAncestorMap={locationAncestorMap}
                variant={viewMode}
                onSelect={
                  isLoc ? handleNavigateLocationWithHistory : handleSelectItemWithHistory
                }
                selectionMode={selectionMode}
                isSelected={
                  isLoc ? selectedLocationIds.includes(item.id) : selectedIds.includes(item.id)
                }
                onToggleSelect={isLoc ? toggleSelectLocationId : toggleSelectId}
                onLongPressSelect={
                  isLoc ? handleLongPressSelectLocation : handleLongPressSelect
                }
              />
            );
          })}
        </div>
      )}

      {/* Bottom Thumb-Zone Control Dock (always clears permanent bottom navigation bar) */}
      <div className="fixed bottom-[64px] left-0 right-0 z-30 px-3 pb-2 pointer-events-none">
        <div className="max-w-4xl mx-auto pointer-events-auto rounded-2xl bg-[#14171D]/95 backdrop-blur-md border border-white/[0.1] shadow-2xl p-2">
          {selectionMode ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <span
                  className={`text-xs font-semibold font-mono tabular-nums ${
                    selectedLocationIds.length > 0 && selectedIds.length === 0
                      ? 'text-sky-300'
                      : 'text-amber-300'
                  }`}
                >
                  {selectedLocationIds.length > 0 && selectedIds.length > 0
                    ? `${selectedLocationIds.length} loc, ${selectedIds.length} item${selectedIds.length === 1 ? '' : 's'} selected`
                    : selectedLocationIds.length > 0
                    ? `${selectedLocationIds.length} location${selectedLocationIds.length === 1 ? '' : 's'} selected`
                    : `${selectedIds.length} selected`}
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleToggleSelectAll}
                    className="min-h-[34px] px-2 text-xs font-medium text-[#CBD2DF] hover:text-white"
                  >
                    {allVisibleSelected ? 'Clear All' : 'Select All'}
                  </button>
                  <button
                    type="button"
                    onClick={exitSelectionMode}
                    className="min-h-[34px] px-2 text-xs font-semibold text-amber-400 hover:text-amber-300"
                  >
                    Done
                  </button>
                </div>
              </div>

              {selectedLocationIds.length > 0 && selectedIds.length === 0 ? (
                <button
                  type="button"
                  onClick={() => setBulkActionMode('move')}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-sky-500 hover:bg-sky-400 text-[#0B0D10] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <FolderInput size={15} />
                  <span>
                    Move {selectedLocationIds.length} Location
                    {selectedLocationIds.length === 1 ? '' : 's'}
                  </span>
                </button>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={totalSelectedCount === 0}
                    onClick={() => setBulkActionMode('move')}
                    className="min-h-[44px] px-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
                  >
                    <FolderInput size={15} />
                    <span>Move</span>
                  </button>
                  <button
                    type="button"
                    disabled={selectedIds.length === 0}
                    onClick={() => setBulkActionMode('add_label')}
                    className="min-h-[44px] px-2 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.09] text-[#F3F5F8] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
                  >
                    <Tag size={15} className="text-amber-400" />
                    <span>+ Tag</span>
                  </button>
                  <button
                    type="button"
                    disabled={selectedIds.length === 0}
                    onClick={() => setBulkActionMode('remove_label')}
                    className="min-h-[44px] px-2 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.09] text-[#F3F5F8] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
                  >
                    <X size={15} className="text-rose-400" />
                    <span>- Tag</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {/* Row 1: Unified Search Input (with Last 5 Recent Searches) + Mic */}
              <div className="flex items-center gap-2">
                <div ref={searchContainerRef} className="relative flex-1 min-w-0">
                  <RecentSearchesPopover
                    open={recentOpen}
                    searches={recentSearches}
                    onSelect={(term) => {
                      setQuery(term);
                      setDebouncedQuery(term);
                      commitRecentSearch(term, false);
                      setRecentOpen(false);
                      searchInputRef.current?.blur();
                    }}
                    onRemove={(term) => {
                      setRecentSearches(removeRecentSearch('inventory', term));
                    }}
                    onClearAll={() => {
                      setRecentSearches(clearRecentSearches('inventory'));
                      setRecentOpen(false);
                    }}
                  />

                  <form
                    action="."
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (query.trim()) {
                        commitRecentSearch(query, true);
                      }
                      setDebouncedQuery(query);
                      setRecentOpen(false);
                      searchInputRef.current?.blur();
                      if (document.activeElement instanceof HTMLElement) {
                        document.activeElement.blur();
                      }
                    }}
                  >
                    <Search
                      size={16}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-[#7D8596] pointer-events-none"
                    />
                    <input
                      ref={searchInputRef}
                      type="search"
                      enterKeyHint="search"
                      value={query}
                      onFocus={() => {
                        lastSessionSavedTermRef.current = undefined;
                        setRecentSearches(loadRecentSearches('inventory'));
                        setRecentOpen(true);
                      }}
                      onClick={() => {
                        setRecentSearches(loadRecentSearches('inventory'));
                        setRecentOpen(true);
                      }}
                      onBlur={() => {
                        if (query.trim()) {
                          commitRecentSearch(query, true);
                        }
                        lastSessionSavedTermRef.current = undefined;
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === 'Search') {
                          e.preventDefault();
                          if (query.trim()) {
                            commitRecentSearch(query, true);
                          }
                          setDebouncedQuery(query);
                          setRecentOpen(false);
                          e.currentTarget.blur();
                        } else if (e.key === 'Escape') {
                          setRecentOpen(false);
                          e.currentTarget.blur();
                        }
                      }}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search items, IDs, or locations..."
                      aria-label="Search items, IDs, and locations"
                      className="w-full min-h-[44px] pl-9 pr-8 rounded-xl bg-[#0B0D10] border border-white/[0.07] text-sm text-[#F3F5F8] placeholder:text-[#6B7280] focus:outline-none focus:border-amber-500/60"
                    />
                    {query && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuery('');
                          setDebouncedQuery('');
                        }}
                        aria-label="Clear search"
                        className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[32px] min-h-[32px] flex items-center justify-center text-[#8E96A4] hover:text-white"
                      >
                        <X size={15} />
                      </button>
                    )}
                  </form>
                </div>

                <button
                  type="button"
                  onClick={onOpenVoice}
                  aria-label="Open Voice Assistant"
                  className="min-w-[44px] min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] flex items-center justify-center shrink-0 transition-colors"
                >
                  <Mic size={19} strokeWidth={2.2} />
                </button>
              </div>

              {/* Row 2: Compact Bottom Action Buttons */}
              <div className="grid grid-cols-5 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setRecentOpen(false);
                    setFiltersOpen(true);
                  }}
                  className={`min-h-[40px] px-2 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                    activeFilterCount > 0 || isCustomSort
                      ? 'bg-amber-500/15 border-amber-500/45 text-amber-300'
                      : 'bg-[#1C2028] border-white/[0.06] text-[#CBD2DF] hover:text-white'
                  }`}
                >
                  <SlidersHorizontal size={14} />
                  <span>Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenScanner}
                  className="min-h-[40px] px-2 rounded-xl bg-[#1C2028] border border-white/[0.06] text-[#CBD2DF] hover:text-white text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <QrCode size={14} className="text-amber-400" />
                  <span>Scan</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSelectionMode(true)}
                  disabled={visibleItems.length === 0 && matchingLocations.length === 0}
                  className="min-h-[40px] px-2 rounded-xl bg-[#1C2028] border border-white/[0.06] text-[#CBD2DF] hover:text-white text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
                >
                  <CheckSquare size={14} />
                  <span>Select</span>
                </button>

                <button
                  type="button"
                  onClick={onRefreshGlobal}
                  aria-label="Refresh inventory and entity types"
                  className="min-h-[40px] px-2 rounded-xl bg-[#1C2028] border border-white/[0.06] text-[#CBD2DF] hover:text-white text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                  <span className="hidden sm:inline">Sync</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenAddModal}
                  className="min-h-[40px] px-2 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-300 hover:bg-amber-500/25 text-xs font-semibold flex items-center justify-center gap-1 whitespace-nowrap"
                >
                  <Plus size={15} strokeWidth={2.4} />
                  <span>Add</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Filters & Sort Bottom Sheet */}
      {filtersOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
          <div className="w-full sm:max-w-md max-h-[86vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] shadow-2xl overflow-hidden">
            <div className="sm:hidden pt-3 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1.5 rounded-full bg-white/20" />
            </div>

            <div className="px-5 py-3.5 flex items-center justify-between border-b border-white/[0.07] shrink-0">
              <h2 className="text-base font-bold text-[#F3F5F8]">Filter &amp; Sort Inventory</h2>
              <button
                type="button"
                onClick={() => setFiltersOpen(false)}
                aria-label="Close filters"
                className="min-w-[40px] min-h-[40px] -mr-2 rounded-xl flex items-center justify-center text-[#8E96A4] hover:text-white"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-5 space-y-5 overflow-y-auto flex-1">
              {/* Sort Order */}
              <div className="space-y-2.5">
                <span className="block text-xs font-medium text-[#9AA2B1]">Sort Order</span>
                <div className="grid grid-cols-2 gap-2">
                  {SORT_OPTIONS.map((opt) => {
                    const active = sortBy === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          if (sortBy !== opt.id) {
                            setSortBy(opt.id);
                            setSortDir(opt.defaultDir);
                          }
                        }}
                        className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold text-left transition-colors ${
                          active
                            ? 'bg-amber-500/15 border-amber-500/55 text-amber-200'
                            : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {/* Ascending / Descending Toggle */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setSortDir('asc')}
                    className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                      sortDir === 'asc'
                        ? 'bg-amber-500/15 border-amber-500/55 text-amber-200'
                        : 'bg-[#0B0D10] border-white/[0.08] text-[#9AA2B1] hover:text-white'
                    }`}
                  >
                    <ArrowUpNarrowWide size={15} />
                    <span>Ascending</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortDir('desc')}
                    className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                      sortDir === 'desc'
                        ? 'bg-amber-500/15 border-amber-500/55 text-amber-200'
                        : 'bg-[#0B0D10] border-white/[0.08] text-[#9AA2B1] hover:text-white'
                    }`}
                  >
                    <ArrowDownWideNarrow size={15} />
                    <span>Descending</span>
                  </button>
                </div>
              </div>

              {/* Locations in Results Toggle */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-[#9AA2B1]">
                  Locations in Results
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setShowLocations(false)}
                    className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
                      !showLocations
                        ? 'bg-amber-500/15 border-amber-500/55 text-amber-200'
                        : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                    }`}
                  >
                    Hide Locations
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowLocations(true)}
                    className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
                      showLocations
                        ? 'bg-amber-500/15 border-amber-500/55 text-amber-200'
                        : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                    }`}
                  >
                    Show Locations
                  </button>
                </div>
              </div>

              {/* Images Filter */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-[#9AA2B1]">Images</span>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'has', label: 'Has Images' },
                      { id: 'missing', label: 'Missing Images' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setImageFilter(opt.id)}
                      className={`min-h-[42px] px-2 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
                        imageFilter === opt.id
                          ? 'bg-amber-500/15 border-amber-500/55 text-amber-200'
                          : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Asset ID Filter */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-[#9AA2B1]">Asset ID</span>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'has', label: 'Has Asset ID' },
                      { id: 'missing', label: 'Missing Asset ID' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setAssetIdFilter(opt.id)}
                      className={`min-h-[42px] px-2 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
                        assetIdFilter === opt.id
                          ? 'bg-amber-500/15 border-amber-500/55 text-amber-200'
                          : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Location / Tote Filter */}
              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                  Location / Tote
                </label>
                <select
                  value={selectedLocationId}
                  onChange={(e) => setSelectedLocationId(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                >
                  <option value="">All Locations / Totes</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Tag Filter */}
              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">Tag</label>
                <select
                  value={selectedLabelId}
                  onChange={(e) => onChangeSelectedLabelId(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                >
                  <option value="">All Tags</option>
                  {flatLabels.map((lbl) => (
                    <option key={lbl.id} value={lbl.id}>
                      {'— '.repeat(lbl.depth)}
                      {lbl.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="p-4 pb-safe border-t border-white/[0.07] bg-[#0F1217] flex gap-3 shrink-0">
              <button
                type="button"
                onClick={resetFiltersAndSort}
                className="flex-1 min-h-[48px] rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-sm font-medium text-[#E5E9F0]"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setFiltersOpen(false)}
                className="flex-2 min-h-[48px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Action Sheet */}
      <BulkActionSheet
        mode={bulkActionMode}
        selectedIds={selectedIds}
        selectedLocationIds={selectedLocationIds}
        settings={settings}
        locations={locations}
        locationTree={locationTree}
        locationAncestorMap={locationAncestorMap}
        labelTree={labelTree}
        onClose={() => setBulkActionMode(null)}
        onCompleted={(summary) => {
          setBulkActionMode(null);
          exitSelectionMode();
          setBulkNotice(summary);
          setManualReload((n) => n + 1);
          onRefreshGlobal();
        }}
      />
    </div>
  );
}
