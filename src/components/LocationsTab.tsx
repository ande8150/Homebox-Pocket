import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Box,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  FolderInput,
  FolderOpen,
  Layers,
  Loader2,
  Mic,
  PackageOpen,
  Pencil,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  Tag,
  X,
} from 'lucide-react';
import type {
  HomeboxItemSummary,
  HomeboxLabelTreeNode,
  HomeboxLocationSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
  PrintLabelPayload,
} from '../types/homebox';
import { formatEntityTypeName, getItems } from '../lib/homeboxApi';
import {
  addRecentSearch,
  clearRecentSearches,
  loadRecentSearches,
  removeRecentSearch,
} from '../lib/storage';
import {
  collectDescendantLocationIds,
  filterLocationTree,
  findLocationTreeNode,
  getDirectChildLocations,
  isToteLocationNode,
} from '../lib/treeUtils';
import { ItemCard } from './ItemCard';
import { LocationBreadcrumb } from './LocationBreadcrumb';
import { BulkActionSheet } from './BulkActionSheet';
import type { BulkActionMode } from './BulkActionSheet';
import { RecentSearchesPopover } from './RecentSearchesPopover';
import { useBackHandler } from '../hooks/useBackNavigation';

interface LocationsTabProps {
  settings: HomeboxSettings;
  locations: HomeboxLocationSummary[];
  locationTree: HomeboxLocationTreeNode[];
  locationAncestorMap: Map<string, HomeboxLocationTreeNode[]>;
  labelTree: HomeboxLabelTreeNode[];
  loadingTree: boolean;
  treeError: string | null;
  activeLocationId: string | null;
  onSelectLocationId: (id: string | null) => void;
  refreshNonce: number;
  onRefreshGlobal: () => void;
  onSelectItem: (itemId: string) => void;
  onOpenScanner: () => void;
  onGoToSettings: () => void;
  onOpenAddModal: (defaultLocationId?: string) => void;
  onOpenBulkCreate: (location: { id: string; name: string; path: string }) => void;
  onPrintLabel: (payload: PrintLabelPayload) => void;
  onEditLocation: (locationId: string) => void;
  onOpenVoice: () => void;
}

function collectExpandableLocationIds(nodes: HomeboxLocationTreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (list: HomeboxLocationTreeNode[]) => {
    for (const node of list) {
      if (node.children && node.children.length > 0) {
        ids.push(node.id);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

function collectAllTreeIds(nodes: HomeboxLocationTreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (list: HomeboxLocationTreeNode[]) => {
    for (const node of list) {
      ids.push(node.id);
      if (node.children && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

export function LocationsTab({
  settings,
  locations,
  locationTree,
  locationAncestorMap,
  labelTree,
  loadingTree,
  treeError,
  activeLocationId,
  onSelectLocationId,
  refreshNonce,
  onRefreshGlobal,
  onSelectItem,
  onOpenScanner,
  onGoToSettings,
  onOpenAddModal,
  onOpenBulkCreate,
  onPrintLabel,
  onEditLocation,
  onOpenVoice,
}: LocationsTabProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    loadRecentSearches('locations')
  );
  const [recentOpen, setRecentOpen] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastSessionSavedTermRef = useRef<string | undefined>(undefined);
  const hasAutoExpandedRef = useRef(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [ignoreSearchAutoExpand, setIgnoreSearchAutoExpand] = useState(false);
  const [locationItems, setLocationItems] = useState<HomeboxItemSummary[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [itemsReload, setItemsReload] = useState(0);

  // Multi-select bulk edit state on Location page (sub-locations/totes + items)
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedSubLocationIds, setSelectedSubLocationIds] = useState<string[]>([]);
  const [bulkActionMode, setBulkActionMode] = useState<BulkActionMode>(null);
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);
  const subLocLongPressRef = useRef<number | null>(null);
  const subLocLongPressTriggeredRef = useRef(false);

  // Multi-select & single-move state for Location / Tote reparenting in the tree
  const [locationSelectionMode, setLocationSelectionMode] = useState(false);
  const [selectedLocationIds, setSelectedLocationIds] = useState<string[]>([]);
  const [locationMoveTarget, setLocationMoveTarget] = useState<{
    ids: string[];
    singleName?: string;
    currentParentId?: string;
    currentParentLabel?: string;
  } | null>(null);

  useBackHandler(recentOpen, () => setRecentOpen(false));
  useBackHandler(selectionMode, () => {
    setSelectionMode(false);
    setSelectedIds([]);
    setSelectedSubLocationIds([]);
  });
  useBackHandler(locationSelectionMode, () => {
    setLocationSelectionMode(false);
    setSelectedLocationIds([]);
  });
  useBackHandler(Boolean(bulkActionMode), () => setBulkActionMode(null));
  useBackHandler(Boolean(locationMoveTarget), () => setLocationMoveTarget(null));

  const isSignedIn = Boolean(settings.serverUrl.trim() && settings.apiToken.trim());

  const commitRecentSearch = useCallback((rawTerm: string, replacePrevious = false) => {
    const cleaned = rawTerm.trim();
    if (!cleaned) return;
    const replaceTerm = replacePrevious ? lastSessionSavedTermRef.current : undefined;
    const updated = addRecentSearch('locations', cleaned, replaceTerm);
    lastSessionSavedTermRef.current = cleaned;
    setRecentSearches(updated);
  }, []);

  useEffect(() => {
    const cleaned = searchQuery.trim();
    if (cleaned.length < 2) return;
    const timer = window.setTimeout(() => {
      commitRecentSearch(cleaned, true);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [searchQuery, commitRecentSearch]);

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

  // Auto-expand top-level locations on initial load
  useEffect(() => {
    if (locationTree.length > 0 && !hasAutoExpandedRef.current) {
      hasAutoExpandedRef.current = true;
      const initial: Record<string, boolean> = {};
      locationTree.forEach((n) => {
        if (n.children && n.children.length > 0) initial[n.id] = true;
      });
      setExpandedIds(initial);
    }
  }, [locationTree]);

  // Re-enable search auto-expansion whenever the search query changes
  useEffect(() => {
    setIgnoreSearchAutoExpand(false);
  }, [searchQuery]);

  // Reset multi-select when switching active location
  useEffect(() => {
    setSelectionMode(false);
    setSelectedIds([]);
    setSelectedSubLocationIds([]);
  }, [activeLocationId]);

  const activeTreeNode = useMemo(
    () => (activeLocationId ? findLocationTreeNode(locationTree, activeLocationId) : null),
    [locationTree, activeLocationId]
  );

  const directSubLocations = useMemo(
    () => getDirectChildLocations(activeTreeNode),
    [activeTreeNode]
  );

  const recursiveLocationIds = useMemo(() => {
    if (!activeLocationId) return [];
    if (activeTreeNode) {
      return collectDescendantLocationIds(activeTreeNode);
    }
    return [activeLocationId];
  }, [activeLocationId, activeTreeNode]);

  const recursiveLocationIdsKey = recursiveLocationIds.join(',');

  // Load items inside active location AND all nested sub-locations / totes
  useEffect(() => {
    if (!activeLocationId || !isSignedIn) {
      setLocationItems([]);
      return;
    }

    let cancelled = false;
    setLoadingItems(true);

    getItems(settings, {
      locationIds: recursiveLocationIds,
      includeSubLocations: true,
      pageSize: 200,
    })
      .then((res) => {
        if (!cancelled) setLocationItems(res.items);
      })
      .catch(() => {
        if (!cancelled) setLocationItems([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingItems(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeLocationId,
    recursiveLocationIdsKey,
    isSignedIn,
    settings.serverUrl,
    settings.apiToken,
    refreshNonce,
    itemsReload,
  ]);

  const { nodes: visibleTree, autoExpandIds } = useMemo(
    () => filterLocationTree(locationTree, searchQuery),
    [locationTree, searchQuery]
  );

  const activeTrail = useMemo(() => {
    if (!activeLocationId) return [];
    const found = locationAncestorMap.get(activeLocationId);
    if (found && found.length > 0) return found;
    const flatMatch = locations.find((l) => l.id === activeLocationId);
    return flatMatch ? [flatMatch] : [];
  }, [activeLocationId, locationAncestorMap, locations]);

  const activeNode = activeTrail.length > 0 ? activeTrail[activeTrail.length - 1] : null;

  const expandableIds = useMemo(
    () => collectExpandableLocationIds(visibleTree),
    [visibleTree]
  );

  const isNodeExpanded = useCallback(
    (id: string) => {
      if (searchQuery.trim() && !ignoreSearchAutoExpand) {
        return Boolean(autoExpandIds[id] || expandedIds[id]);
      }
      return Boolean(expandedIds[id]);
    },
    [searchQuery, ignoreSearchAutoExpand, autoExpandIds, expandedIds]
  );

  const allExpanded =
    expandableIds.length > 0 && expandableIds.every((id) => isNodeExpanded(id));
  const allCollapsed =
    expandableIds.length > 0 && expandableIds.every((id) => !isNodeExpanded(id));

  const toggleExpand = (id: string, currentlyExpanded: boolean) => {
    if (searchQuery.trim() && !ignoreSearchAutoExpand) {
      const snapshot: Record<string, boolean> = { ...expandedIds };
      for (const expId of expandableIds) {
        snapshot[expId] = isNodeExpanded(expId);
      }
      snapshot[id] = !currentlyExpanded;
      setExpandedIds(snapshot);
      setIgnoreSearchAutoExpand(true);
      return;
    }
    setExpandedIds((prev) => ({ ...prev, [id]: !currentlyExpanded }));
  };

  const handleExpandAll = () => {
    setIgnoreSearchAutoExpand(true);
    setExpandedIds((prev) => {
      const next = { ...prev };
      for (const id of expandableIds) {
        next[id] = true;
      }
      return next;
    });
  };

  const handleContractAll = () => {
    setIgnoreSearchAutoExpand(true);
    setExpandedIds((prev) => {
      const next = { ...prev };
      for (const id of expandableIds) {
        next[id] = false;
      }
      return next;
    });
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleSelectSubLocationId = (id: string) => {
    setSelectedSubLocationIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleLongPressSelect = (id: string) => {
    setLocationSelectionMode(false);
    setSelectedLocationIds([]);
    setSelectionMode(true);
    setSelectedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const handleLongPressSelectSubLocation = (id: string) => {
    setLocationSelectionMode(false);
    setSelectedLocationIds([]);
    setSelectionMode(true);
    setSelectedSubLocationIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const clearSubLocLongPress = () => {
    if (subLocLongPressRef.current !== null) {
      window.clearTimeout(subLocLongPressRef.current);
      subLocLongPressRef.current = null;
    }
  };

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedIds([]);
    setSelectedSubLocationIds([]);
  };

  const totalSelectableOnLocationPage = locationItems.length + directSubLocations.length;
  const totalSelectedOnLocationPage = selectedIds.length + selectedSubLocationIds.length;
  const allSelectedOnLocationPage =
    totalSelectableOnLocationPage > 0 &&
    selectedIds.length === locationItems.length &&
    selectedSubLocationIds.length === directSubLocations.length;

  const handleToggleSelectAll = () => {
    if (allSelectedOnLocationPage) {
      setSelectedIds([]);
      setSelectedSubLocationIds([]);
    } else {
      setSelectedIds(locationItems.map((it) => it.id));
      setSelectedSubLocationIds(directSubLocations.map((sub) => sub.id));
    }
  };

  const allSubLocationsSelected =
    directSubLocations.length > 0 &&
    directSubLocations.every((sub) => selectedSubLocationIds.includes(sub.id));

  const handleToggleSelectAllSubLocations = () => {
    if (allSubLocationsSelected) {
      setSelectedSubLocationIds([]);
    } else {
      setSelectedSubLocationIds(directSubLocations.map((sub) => sub.id));
    }
  };

  const visibleLocationIds = useMemo(
    () => collectAllTreeIds(visibleTree),
    [visibleTree]
  );

  const toggleSelectLocationId = (id: string) => {
    setSelectedLocationIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const exitLocationSelectionMode = () => {
    setLocationSelectionMode(false);
    setSelectedLocationIds([]);
  };

  const handleToggleSelectAllLocations = () => {
    const allSelected =
      visibleLocationIds.length > 0 &&
      visibleLocationIds.every((id) => selectedLocationIds.includes(id));
    if (allSelected) {
      setSelectedLocationIds([]);
    } else {
      setSelectedLocationIds(visibleLocationIds);
    }
  };

  const renderNode = (node: HomeboxLocationTreeNode, depth = 0) => {
    const hasChildren = Boolean(node.children && node.children.length > 0);
    const isExpanded = isNodeExpanded(node.id);
    const isSelected = activeLocationId === node.id;
    const isChecked = selectedLocationIds.includes(node.id);

    return (
      <div key={node.id}>
        <div
          className={`flex items-center gap-1.5 rounded-xl transition-colors ${
            locationSelectionMode && isChecked
              ? 'bg-sky-500/15 border border-sky-500/40'
              : isSelected && !locationSelectionMode
              ? 'bg-amber-500/15 border border-amber-500/35'
              : 'hover:bg-white/[0.04] border border-transparent'
          }`}
          style={{ paddingLeft: `${depth * 18 + 6}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => toggleExpand(node.id, isExpanded)}
              aria-label={isExpanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
              className="min-w-[40px] min-h-[44px] flex items-center justify-center text-[#8E96A4] hover:text-white shrink-0"
            >
              {isExpanded ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
            </button>
          ) : (
            <span className="w-[40px] shrink-0" />
          )}

          <button
            type="button"
            onClick={() => {
              if (locationSelectionMode) {
                toggleSelectLocationId(node.id);
                return;
              }
              if (searchQuery.trim()) {
                commitRecentSearch(searchQuery, true);
              }
              setRecentOpen(false);
              onSelectLocationId(node.id);
            }}
            className="flex-1 min-h-[48px] py-2 pr-3 flex items-center gap-3 text-left min-w-0"
          >
            {locationSelectionMode && (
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
            {isExpanded && hasChildren ? (
              <FolderOpen
                size={18}
                className={
                  locationSelectionMode && isChecked
                    ? 'text-sky-400 shrink-0'
                    : isSelected
                    ? 'text-amber-400 shrink-0'
                    : 'text-[#8E96A4] shrink-0'
                }
              />
            ) : isToteLocationNode(node) ? (
              <Box
                size={18}
                className={
                  locationSelectionMode && isChecked
                    ? 'text-sky-400 shrink-0'
                    : isSelected
                    ? 'text-amber-400 shrink-0'
                    : 'text-sky-400/80 shrink-0'
                }
              />
            ) : (
              <Folder
                size={18}
                className={
                  locationSelectionMode && isChecked
                    ? 'text-sky-400 shrink-0'
                    : isSelected
                    ? 'text-amber-400 shrink-0'
                    : 'text-[#8E96A4] shrink-0'
                }
              />
            )}
            <div className="min-w-0 flex-1">
              <p
                className={`text-sm font-medium truncate ${
                  locationSelectionMode && isChecked
                    ? 'text-sky-200'
                    : isSelected
                    ? 'text-amber-200'
                    : 'text-[#F3F5F8]'
                }`}
              >
                {node.name}
              </p>
              {node.description && (
                <p className="text-xs text-[#7D8596] truncate">{node.description}</p>
              )}
            </div>
            {hasChildren && (
              <span className="text-xs font-mono tabular-nums text-[#6B7280] shrink-0">
                {node.children?.length}
              </span>
            )}
          </button>
        </div>

        {hasChildren && isExpanded && (
          <div className="mt-0.5 space-y-0.5">
            {node.children!.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  if (!isSignedIn) {
    return (
      <div className="max-w-lg mx-auto mt-10 rounded-3xl bg-[#14171D] border border-white/[0.08] p-6 text-center">
        <p className="text-sm text-[#9AA2B1]">
          Sign in to your Homebox server in Settings to browse your Locations and Totes tree.
        </p>
        <button
          type="button"
          onClick={onGoToSettings}
          className="mt-4 min-h-[46px] px-5 rounded-xl bg-amber-500 text-[#0B0D10] text-sm font-semibold"
        >
          Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Expandable Locations Tree */}
        <section
          className={`lg:col-span-5 rounded-2xl bg-[#14171D] border border-white/[0.07] p-3 ${
            activeLocationId ? 'hidden lg:block' : 'block'
          }`}
        >
          {treeError && (
            <div className="p-3 mb-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle size={16} className="text-rose-400 shrink-0" />
              <span>{treeError}</span>
            </div>
          )}

          {loadingTree && locationTree.length === 0 && (
            <div className="py-10 flex justify-center">
              <Loader2 size={22} className="animate-spin text-amber-400" />
            </div>
          )}

          {!loadingTree && !treeError && visibleTree.length === 0 && (
            <p className="py-8 text-center text-sm text-[#7D8596]">
              {searchQuery.trim()
                ? 'No locations or totes match your search.'
                : 'No locations found in Homebox.'}
            </p>
          )}

          {visibleTree.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-2.5 mb-2 border-b border-white/[0.06]">
              <span className="text-xs font-medium text-[#8E96A4] truncate">
                {searchQuery.trim()
                  ? `${visibleLocationIds.length} matching`
                  : `${locations.length} location${locations.length === 1 ? '' : 's'}`}
              </span>
              <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    if (locationSelectionMode) {
                      exitLocationSelectionMode();
                    } else {
                      exitSelectionMode();
                      setLocationSelectionMode(true);
                    }
                  }}
                  className={`min-h-[34px] px-2.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap transition-colors ${
                    locationSelectionMode
                      ? 'bg-sky-500/20 border-sky-500/45 text-sky-200 hover:bg-sky-500/30'
                      : 'bg-[#1C2028] hover:bg-[#252B36] border-white/[0.07] text-[#CBD2DF] hover:text-white'
                  }`}
                >
                  <CheckSquare size={13} className="text-sky-400 shrink-0" />
                  <span>{locationSelectionMode ? 'Done' : 'Select'}</span>
                </button>
                {expandableIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={handleExpandAll}
                      disabled={allExpanded}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.07] text-[11px] font-medium text-[#CBD2DF] hover:text-white inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-40 disabled:pointer-events-none transition-colors"
                    >
                      <ChevronsUpDown size={13} className="text-amber-400 shrink-0" />
                      <span>Expand All</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleContractAll}
                      disabled={allCollapsed}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.07] text-[11px] font-medium text-[#CBD2DF] hover:text-white inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-40 disabled:pointer-events-none transition-colors"
                    >
                      <ChevronsDownUp size={13} className="text-[#8E96A4] shrink-0" />
                      <span>Contract All</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="space-y-0.5">{visibleTree.map((node) => renderNode(node, 0))}</div>
        </section>

        {/* Active Location Contents with Full Clickable Ancestor Breadcrumb */}
        <section
          className={`lg:col-span-7 ${activeLocationId ? 'block' : 'hidden lg:block'}`}
        >
          {!activeLocationId || !activeNode ? (
            <div className="rounded-2xl bg-[#14171D] border border-white/[0.07] p-10 text-center">
              <FolderOpen size={30} className="mx-auto text-[#6B7280]" />
              <h3 className="mt-3 text-base font-semibold text-[#F3F5F8]">
                Select a location or tote
              </h3>
              <p className="mt-1 text-sm text-[#8E96A4]">
                Tap any room, shelf, or tote to view its full hierarchy path and stored items.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Sticky Full Breadcrumb Bar — remains visible at top while scrolling */}
              <div className="sticky top-[calc(46px+env(safe-area-inset-top))] lg:top-[calc(54px+env(safe-area-inset-top))] z-10 -mx-4 px-4 py-2.5 bg-[#0B0D10]/95 backdrop-blur-md border-b border-white/[0.07] lg:mx-0 lg:rounded-2xl lg:bg-[#14171D]/95 lg:border lg:border-white/[0.08] lg:px-4 lg:py-3 lg:shadow-lg lg:shadow-black/30">
                <LocationBreadcrumb
                  trail={activeTrail}
                  lastClickable={false}
                  wrap
                  prominentLast
                  onSelectRoot={() => onSelectLocationId(null)}
                  onSelectLocation={(id) => onSelectLocationId(id)}
                />
              </div>

              {/* Location Item Count & Actions (Edit, Print, Move, Bulk Create) */}
              <div className="rounded-2xl bg-[#14171D] border border-white/[0.07] px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
                <p className="text-xs text-[#8E96A4] font-mono tabular-nums">
                  {loadingItems
                    ? 'Loading items...'
                    : `${locationItems.length} item${locationItems.length === 1 ? '' : 's'}`}
                </p>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onEditLocation(activeNode.id)}
                    aria-label={`Edit ${activeNode.name}`}
                    title="Edit Location"
                    className="min-w-[44px] min-h-[44px] rounded-xl bg-[#0B0D10] hover:bg-[#1C2028] border border-white/[0.1] hover:border-amber-500/50 text-[#E5E9F0] hover:text-amber-300 flex items-center justify-center shrink-0 transition-colors"
                  >
                    <Pencil size={18} />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onPrintLabel({
                        kind: 'location',
                        id: activeNode.id,
                        name: activeNode.name,
                        locationPath:
                          activeTrail.length > 1
                            ? activeTrail
                                .slice(0, -1)
                                .map((t) => t.name)
                                .join(' › ')
                            : 'Top Level',
                      })
                    }
                    aria-label={`Print label for ${activeNode.name}`}
                    title="Print Location Label"
                    className="min-w-[44px] min-h-[44px] rounded-xl bg-[#0B0D10] hover:bg-[#1C2028] border border-white/[0.1] hover:border-amber-500/50 text-amber-400 flex items-center justify-center shrink-0 transition-colors"
                  >
                    <Printer size={18} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const parentNode =
                        activeTrail.length > 1
                          ? activeTrail[activeTrail.length - 2]
                          : null;
                      const parentLabel =
                        activeTrail.length > 1
                          ? activeTrail
                              .slice(0, -1)
                              .map((t) => t.name)
                              .join(' › ')
                          : 'Top Level (No Parent)';
                      setLocationMoveTarget({
                        ids: [activeNode.id],
                        singleName: activeNode.name,
                        currentParentId: parentNode?.id || '',
                        currentParentLabel: parentLabel,
                      });
                    }}
                    className="min-h-[44px] px-3 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <FolderInput size={15} className="text-sky-400 shrink-0" />
                    <span>Move</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenBulkCreate({
                        id: activeNode.id,
                        name: activeNode.name,
                        path: activeTrail.map((t) => t.name).join(' / ') || activeNode.name,
                      })
                    }
                    className="min-h-[44px] px-3.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-amber-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <Layers size={15} className="text-amber-400 shrink-0" />
                    <span>Bulk Create</span>
                  </button>
                </div>
              </div>

              {/* Selectable Child Sub-Locations (Locations, Totes, and custom location types) */}
              {directSubLocations.length > 0 && (
                <div className="rounded-2xl bg-[#14171D] border border-white/[0.07] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    <div className="flex items-center gap-2">
                      <h3 className="text-xs font-semibold text-[#9AA2B1]">Sub-Locations</h3>
                      <span className="text-xs font-mono tabular-nums text-[#6B7280]">
                        {directSubLocations.length}
                      </span>
                    </div>
                    {selectionMode && (
                      <button
                        type="button"
                        onClick={handleToggleSelectAllSubLocations}
                        className="text-[11px] font-medium text-sky-400 hover:text-sky-300"
                      >
                        {allSubLocationsSelected ? 'Deselect All' : 'Select All Sub-Locations'}
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {directSubLocations.map((sub) => {
                      const subChildLocCount = getDirectChildLocations(sub).length;
                      const rawTypeName = formatEntityTypeName(
                        sub.entityType?.name || sub.entityTypeName || sub.type
                      );
                      const showTypeLabel =
                        Boolean(rawTypeName) && rawTypeName.toLowerCase() !== 'location';
                      const isTote = isToteLocationNode(sub);
                      const isSubSelected = selectedSubLocationIds.includes(sub.id);
                      const metaParts = [
                        showTypeLabel ? rawTypeName : null,
                        subChildLocCount > 0
                          ? `${subChildLocCount} sub-location${subChildLocCount === 1 ? '' : 's'}`
                          : null,
                      ].filter(Boolean);
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onPointerDown={(e) => {
                            if (selectionMode || e.button !== 0) return;
                            subLocLongPressTriggeredRef.current = false;
                            clearSubLocLongPress();
                            subLocLongPressRef.current = window.setTimeout(() => {
                              subLocLongPressTriggeredRef.current = true;
                              handleLongPressSelectSubLocation(sub.id);
                            }, 450);
                          }}
                          onPointerUp={clearSubLocLongPress}
                          onPointerLeave={clearSubLocLongPress}
                          onPointerCancel={clearSubLocLongPress}
                          onPointerMove={clearSubLocLongPress}
                          onClick={() => {
                            if (subLocLongPressTriggeredRef.current) {
                              subLocLongPressTriggeredRef.current = false;
                              return;
                            }
                            if (selectionMode) {
                              toggleSelectSubLocationId(sub.id);
                              return;
                            }
                            onSelectLocationId(sub.id);
                          }}
                          className={`min-h-[48px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-2.5 text-left transition-colors ${
                            selectionMode && isSubSelected
                              ? 'bg-sky-500/15 border-sky-500/50'
                              : 'bg-[#0B0D10] border-white/[0.08] hover:border-amber-500/50'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {selectionMode && (
                              <span
                                className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 border transition-colors ${
                                  isSubSelected
                                    ? 'bg-sky-500 border-sky-500 text-[#0B0D10]'
                                    : 'border-white/25 bg-[#14171D]'
                                }`}
                              >
                                {isSubSelected && <Check size={13} strokeWidth={3} />}
                              </span>
                            )}
                            {isTote ? (
                              <Box size={17} className="text-sky-400 shrink-0" />
                            ) : (
                              <Folder size={17} className="text-amber-400 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <p
                                className={`text-sm font-medium truncate ${
                                  selectionMode && isSubSelected
                                    ? 'text-sky-200'
                                    : 'text-[#F3F5F8]'
                                }`}
                              >
                                {sub.name}
                              </p>
                              {metaParts.length > 0 && (
                                <p className="text-[11px] text-[#7D8596] truncate">
                                  {metaParts.join(' · ')}
                                </p>
                              )}
                            </div>
                          </div>
                          {!selectionMode && (
                            <ChevronRight size={16} className="text-[#6B7280] shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {loadingItems ? (
                <div className="py-12 flex justify-center">
                  <Loader2 size={24} className="animate-spin text-amber-400" />
                </div>
              ) : locationItems.length === 0 ? (
                <div className="rounded-2xl bg-[#14171D] border border-white/[0.07] p-8 text-center">
                  <PackageOpen size={28} className="mx-auto text-[#6B7280]" />
                  <p className="mt-2.5 text-sm text-[#8E96A4]">
                    No items are currently stored in {activeNode.name} or its sub-locations.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {locationItems.map((item) => (
                    <ItemCard
                      key={item.id}
                      item={item}
                      settings={settings}
                      locationAncestorMap={locationAncestorMap}
                      onSelect={onSelectItem}
                      selectionMode={selectionMode}
                      isSelected={selectedIds.includes(item.id)}
                      onToggleSelect={toggleSelectId}
                      onLongPressSelect={handleLongPressSelect}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Bottom Thumb-Zone Dock (always clears permanent bottom navigation bar) */}
      <div className="fixed bottom-[64px] left-0 right-0 z-30 px-3 pb-2 pointer-events-none">
        <div className="max-w-4xl mx-auto pointer-events-auto rounded-2xl bg-[#14171D]/95 backdrop-blur-md border border-white/[0.1] shadow-2xl p-2">
          {locationSelectionMode ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-semibold text-sky-300 font-mono tabular-nums">
                  {selectedLocationIds.length} location
                  {selectedLocationIds.length === 1 ? '' : 's'} selected
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleToggleSelectAllLocations}
                    className="min-h-[34px] px-2 text-xs font-medium text-[#CBD2DF] hover:text-white"
                  >
                    {visibleLocationIds.length > 0 &&
                    visibleLocationIds.every((id) => selectedLocationIds.includes(id))
                      ? 'Clear All'
                      : 'Select All'}
                  </button>
                  <button
                    type="button"
                    onClick={exitLocationSelectionMode}
                    className="min-h-[34px] px-2 text-xs font-semibold text-sky-400 hover:text-sky-300"
                  >
                    Done
                  </button>
                </div>
              </div>

              <button
                type="button"
                disabled={selectedLocationIds.length === 0}
                onClick={() =>
                  setLocationMoveTarget({
                    ids: [...selectedLocationIds],
                  })
                }
                className="w-full min-h-[44px] px-3 rounded-xl bg-sky-500 hover:bg-sky-400 text-[#0B0D10] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
              >
                <FolderInput size={15} />
                <span>
                  Move {selectedLocationIds.length > 0 ? `${selectedLocationIds.length} ` : ''}
                  Selected Location{selectedLocationIds.length === 1 ? '' : 's'}
                </span>
              </button>
            </div>
          ) : selectionMode && activeLocationId ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <span
                  className={`text-xs font-semibold font-mono tabular-nums ${
                    selectedSubLocationIds.length > 0 && selectedIds.length === 0
                      ? 'text-sky-300'
                      : 'text-amber-300'
                  }`}
                >
                  {totalSelectedOnLocationPage === 0
                    ? '0 selected'
                    : selectedSubLocationIds.length > 0 && selectedIds.length > 0
                    ? `${selectedSubLocationIds.length} loc · ${selectedIds.length} item${selectedIds.length === 1 ? '' : 's'}`
                    : selectedSubLocationIds.length > 0
                    ? `${selectedSubLocationIds.length} location${selectedSubLocationIds.length === 1 ? '' : 's'} selected`
                    : `${selectedIds.length} item${selectedIds.length === 1 ? '' : 's'} selected`}
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleToggleSelectAll}
                    className="min-h-[34px] px-2 text-xs font-medium text-[#CBD2DF] hover:text-white"
                  >
                    {allSelectedOnLocationPage ? 'Clear All' : 'Select All'}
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

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={totalSelectedOnLocationPage === 0}
                  onClick={() => setBulkActionMode('move')}
                  className={`min-h-[44px] px-2 rounded-xl text-[#0B0D10] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 whitespace-nowrap ${
                    selectedSubLocationIds.length > 0 && selectedIds.length === 0
                      ? 'bg-sky-500 hover:bg-sky-400'
                      : 'bg-amber-500 hover:bg-amber-400'
                  }`}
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
            </div>
          ) : (
            <div className="space-y-2">
              {/* Row 1: Search (or Back on mobile location view) + Primary Voice Button */}
              <div className="flex items-center gap-2">
                {activeLocationId && (
                  <button
                    type="button"
                    onClick={() => onSelectLocationId(null)}
                    aria-label="Back to locations tree"
                    className="lg:hidden flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#0B0D10] hover:bg-[#1C2028] border border-white/[0.07] text-[#E5E9F0] text-sm font-medium flex items-center gap-2 transition-colors"
                  >
                    <ArrowLeft size={17} className="text-amber-400 shrink-0" />
                    <span className="truncate">All Locations</span>
                  </button>
                )}

                {/* Bottom Search Bar for Locations / Totes (with Last 5 Recent Searches) */}
                <div
                  ref={searchContainerRef}
                  className={`relative flex-1 min-w-0 ${activeLocationId ? 'hidden lg:block' : 'block'}`}
                >
                  <RecentSearchesPopover
                    open={recentOpen}
                    searches={recentSearches}
                    onSelect={(term) => {
                      setSearchQuery(term);
                      commitRecentSearch(term, false);
                      setRecentOpen(false);
                      searchInputRef.current?.blur();
                    }}
                    onRemove={(term) => {
                      setRecentSearches(removeRecentSearch('locations', term));
                    }}
                    onClearAll={() => {
                      setRecentSearches(clearRecentSearches('locations'));
                      setRecentOpen(false);
                    }}
                  />
                  <form
                    action="."
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (searchQuery.trim()) {
                        commitRecentSearch(searchQuery, true);
                      }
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
                      value={searchQuery}
                      onFocus={() => {
                        lastSessionSavedTermRef.current = undefined;
                        setRecentSearches(loadRecentSearches('locations'));
                        setRecentOpen(true);
                      }}
                      onClick={() => {
                        setRecentSearches(loadRecentSearches('locations'));
                        setRecentOpen(true);
                      }}
                      onBlur={() => {
                        if (searchQuery.trim()) {
                          commitRecentSearch(searchQuery, true);
                        }
                        lastSessionSavedTermRef.current = undefined;
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === 'Search') {
                          e.preventDefault();
                          if (searchQuery.trim()) {
                            commitRecentSearch(searchQuery, true);
                          }
                          setRecentOpen(false);
                          e.currentTarget.blur();
                        } else if (e.key === 'Escape') {
                          setRecentOpen(false);
                          e.currentTarget.blur();
                        }
                      }}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Find a location or tote..."
                      aria-label="Search locations and totes"
                      className="w-full min-h-[44px] pl-9 pr-8 rounded-xl bg-[#0B0D10] border border-white/[0.07] text-sm text-[#F3F5F8] placeholder:text-[#6B7280] focus:outline-none focus:border-amber-500/60"
                    />
                  </form>
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear location search"
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[32px] min-h-[32px] flex items-center justify-center text-[#8E96A4] hover:text-white"
                    >
                      <X size={15} />
                    </button>
                  )}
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
              <div className={`grid gap-1.5 ${activeLocationId ? 'grid-cols-4' : 'grid-cols-3'}`}>
                <button
                  type="button"
                  onClick={onOpenScanner}
                  className="min-h-[40px] px-2 rounded-xl bg-[#1C2028] border border-white/[0.06] text-[#CBD2DF] hover:text-white text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <QrCode size={14} className="text-amber-400" />
                  <span>Scan</span>
                </button>

                {activeLocationId && (
                  <button
                    type="button"
                    onClick={() => {
                      exitLocationSelectionMode();
                      setSelectionMode(true);
                    }}
                    disabled={locationItems.length === 0 && directSubLocations.length === 0}
                    className="min-h-[40px] px-2 rounded-xl bg-[#1C2028] border border-white/[0.06] text-[#CBD2DF] hover:text-white text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
                  >
                    <CheckSquare size={14} />
                    <span>Select</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onRefreshGlobal}
                  aria-label="Refresh locations"
                  className="min-h-[40px] px-2 rounded-xl bg-[#1C2028] border border-white/[0.06] text-[#CBD2DF] hover:text-white text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw size={14} className={loadingTree || loadingItems ? 'animate-spin' : ''} />
                  <span>Sync</span>
                </button>

                <button
                  type="button"
                  onClick={() => onOpenAddModal(activeLocationId || undefined)}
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

      {/* Bulk Action Sheet (Sub-Locations/Totes & Items inside active location) */}
      <BulkActionSheet
        mode={bulkActionMode}
        selectedIds={selectedIds}
        selectedLocationIds={selectedSubLocationIds}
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
          setItemsReload((n) => n + 1);
          onRefreshGlobal();
        }}
      />

      {/* Location Parent Picker Sheet (Single location header Move & Bulk Locations Move) */}
      <BulkActionSheet
        mode={locationMoveTarget ? 'move' : null}
        selectedIds={[]}
        selectedLocationIds={locationMoveTarget?.ids || []}
        settings={settings}
        locations={locations}
        locationTree={locationTree}
        locationAncestorMap={locationAncestorMap}
        labelTree={labelTree}
        initialTargetLocationId={locationMoveTarget?.currentParentId || ''}
        singleLocationName={locationMoveTarget?.singleName}
        currentParentLabel={locationMoveTarget?.currentParentLabel}
        onClose={() => setLocationMoveTarget(null)}
        onCompleted={(summary) => {
          setLocationMoveTarget(null);
          exitLocationSelectionMode();
          setBulkNotice(summary);
          setItemsReload((n) => n + 1);
          onRefreshGlobal();
        }}
      />
    </div>
  );
}
