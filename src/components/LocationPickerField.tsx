import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderTree,
  QrCode,
  Search,
  X,
} from 'lucide-react';
import type {
  HomeboxLocationSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
} from '../types/homebox';
import {
  formatLocationPathLabel,
  isSelectableLocationNode,
  isToteLocationNode,
} from '../lib/treeUtils';
import { useBackHandler } from '../hooks/useBackNavigation';
import { QRScannerModal } from './QRScannerModal';

export interface LocationPickerFieldProps {
  /** Currently selected location ID, or '' for empty/unassigned/all */
  value: string;
  onChange: (nextLocationId: string) => void;
  /** Hierarchical location tree (primary data source) */
  locationTree?: HomeboxLocationTreeNode[];
  /** Flat location list fallback if tree is unavailable */
  locations?: HomeboxLocationSummary[];
  /** Precomputed ancestor map for displaying full breadcrumb paths */
  locationAncestorMap?: Map<string, HomeboxLocationTreeNode[]>;
  /** Optional set of location IDs to exclude (e.g., self + descendants to avoid circular nesting) */
  blockedIds?: Set<string>;
  /** Label for the empty ('') option */
  emptyLabel?: string;
  /** Subtitle shown under the empty option in the picker */
  emptyDescription?: string;
  /** Whether to show the empty ('') option in the picker */
  allowEmpty?: boolean;
  /** Sheet header title */
  pickerTitle?: string;
  /** Optional input ID for associating an external <label htmlFor="..."> */
  id?: string;
  disabled?: boolean;
  /** Background color class for the trigger button to match surrounding form surface */
  surfaceClassName?: string;
  /** When provided (and allowQrScan !== false), displays a QR scan button on the right side of the field */
  settings?: HomeboxSettings;
  allowQrScan?: boolean;
}

interface PickerNode {
  id: string;
  name: string;
  description: string;
  isTote: boolean;
  children: PickerNode[];
}

interface SearchMatchEntry {
  node: PickerNode;
  parentPath: string;
  fullPath: string;
  score: number;
}

const naturalSort = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function buildFilteredTree(
  tree: HomeboxLocationTreeNode[],
  blockedIds?: Set<string>
): PickerNode[] {
  const walk = (nodes: HomeboxLocationTreeNode[]): PickerNode[] => {
    const result: PickerNode[] = [];
    for (const node of nodes) {
      if (!node?.id) continue;
      if (blockedIds?.has(node.id)) continue;
      if (!isSelectableLocationNode(node)) continue;
      const children = node.children ? walk(node.children) : [];
      result.push({
        id: node.id,
        name: node.name || 'Unnamed Location',
        description: node.description || '',
        isTote: isToteLocationNode(node),
        children,
      });
    }
    result.sort((a, b) => naturalSort(a.name, b.name));
    return result;
  };
  return walk(tree);
}

function buildFallbackTreeFromFlat(
  locations: HomeboxLocationSummary[],
  blockedIds?: Set<string>
): PickerNode[] {
  return locations
    .filter((loc) => loc?.id && !blockedIds?.has(loc.id))
    .map((loc) => ({
      id: loc.id,
      name: loc.name || 'Unnamed Location',
      description: loc.description || '',
      isTote: false,
      children: [],
    }))
    .sort((a, b) => naturalSort(a.name, b.name));
}

function collectAncestorIdsInPickerTree(
  nodes: PickerNode[],
  targetId: string,
  trail: string[] = []
): string[] | null {
  for (const node of nodes) {
    if (node.id === targetId) {
      return trail;
    }
    if (node.children.length > 0) {
      const found = collectAncestorIdsInPickerTree(node.children, targetId, [
        ...trail,
        node.id,
      ]);
      if (found) return found;
    }
  }
  return null;
}

export function LocationPickerField({
  value,
  onChange,
  locationTree = [],
  locations = [],
  locationAncestorMap,
  blockedIds,
  emptyLabel = 'Unassigned',
  emptyDescription,
  allowEmpty = true,
  pickerTitle = 'Select Location / Tote',
  id,
  disabled = false,
  surfaceClassName = 'bg-[#0B0D10]',
  settings,
  allowQrScan = true,
}: LocationPickerFieldProps) {
  const [open, setOpen] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [scannedLabelById, setScannedLabelById] = useState<Record<string, string>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const selectedRowRef = useRef<HTMLDivElement>(null);

  const canScanQr = Boolean(
    allowQrScan && settings?.serverUrl?.trim() && settings?.apiToken?.trim()
  );

  const handleClose = useCallback(() => {
    setOpen(false);
  }, []);

  useBackHandler(open, handleClose);

  // Build clean, sorted, non-blocked hierarchical tree (falling back to flat locations if tree is empty)
  const rootNodes = useMemo(() => {
    if (locationTree && locationTree.length > 0) {
      return buildFilteredTree(locationTree, blockedIds);
    }
    return buildFallbackTreeFromFlat(locations, blockedIds);
  }, [locationTree, locations, blockedIds]);

  // Fast flat index for search + lookup
  const flatIndex = useMemo(() => {
    const entries: Array<{
      node: PickerNode;
      parentPath: string;
      fullPath: string;
    }> = [];

    const walk = (nodes: PickerNode[], ancestors: string[]) => {
      for (const node of nodes) {
        const parentPath = ancestors.join(' › ');
        const fullPath = ancestors.length > 0 ? `${parentPath} › ${node.name}` : node.name;
        entries.push({ node, parentPath, fullPath });
        if (node.children.length > 0) {
          walk(node.children, [...ancestors, node.name]);
        }
      }
    };
    walk(rootNodes, []);
    return entries;
  }, [rootNodes]);

  // Display label for the trigger button
  const selectedDisplay = useMemo(() => {
    if (!value) {
      return { label: emptyLabel, isTote: false, isEmpty: true };
    }
    const fromIndex = flatIndex.find((entry) => entry.node.id === value);
    if (fromIndex) {
      return {
        label: fromIndex.fullPath,
        isTote: fromIndex.node.isTote,
        isEmpty: false,
      };
    }
    const fallbackFlat = locations.find((l) => l.id === value);
    const label = formatLocationPathLabel(
      value,
      fallbackFlat?.name || scannedLabelById[value] || 'Selected Location',
      locationAncestorMap
    );
    return { label, isTote: false, isEmpty: false };
  }, [value, emptyLabel, flatIndex, locations, locationAncestorMap, scannedLabelById]);

  // Reset search & start collapsed at top level whenever sheet opens
  useEffect(() => {
    if (!open) return;
    setSearchQuery('');
    setExpandedIds({});
  }, [open]);

  // Escape key closes the picker sheet
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const trimmedQuery = searchQuery.trim().toLowerCase();

  // Ranked search results across entire hierarchy
  const searchResults = useMemo<SearchMatchEntry[]>(() => {
    if (!trimmedQuery) return [];
    const tokens = trimmedQuery.split(/\s+/).filter(Boolean);
    const matches: SearchMatchEntry[] = [];

    for (const entry of flatIndex) {
      const nameLower = entry.node.name.toLowerCase();
      const pathLower = entry.fullPath.toLowerCase();
      const descLower = entry.node.description.toLowerCase();
      const combined = `${pathLower} ${descLower}`;

      if (!tokens.every((t) => combined.includes(t))) continue;

      let score = 3;
      if (nameLower === trimmedQuery) score = 0;
      else if (nameLower.startsWith(trimmedQuery)) score = 1;
      else if (nameLower.includes(trimmedQuery)) score = 2;

      matches.push({ ...entry, score });
    }

    matches.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      return naturalSort(a.fullPath, b.fullPath);
    });
    return matches;
  }, [flatIndex, trimmedQuery]);

  const selectedAncestors = useMemo(() => {
    if (!value) return null;
    return collectAncestorIdsInPickerTree(rootNodes, value);
  }, [rootNodes, value]);

  const expandedCount = useMemo(
    () => Object.values(expandedIds).filter(Boolean).length,
    [expandedIds]
  );

  const toggleExpand = (nodeId: string) => {
    setExpandedIds((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
  };

  const handleSelect = (nextId: string) => {
    onChange(nextId);
    setOpen(false);
  };

  const handleLocateSelectedInTree = () => {
    if (!value || !selectedAncestors) return;
    const nextExpanded: Record<string, boolean> = {};
    for (const ancId of selectedAncestors) {
      nextExpanded[ancId] = true;
    }
    setSearchQuery('');
    setExpandedIds(nextExpanded);
    window.requestAnimationFrame(() => {
      selectedRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  const handleDrillIntoFromSearch = (nodeId: string) => {
    const ancestors = collectAncestorIdsInPickerTree(rootNodes, nodeId) || [];
    const nextExpanded: Record<string, boolean> = {};
    for (const ancId of ancestors) {
      nextExpanded[ancId] = true;
    }
    nextExpanded[nodeId] = true;
    setSearchQuery('');
    setExpandedIds(nextExpanded);
  };

  const renderTreeNodes = (nodes: PickerNode[], depth = 0) => {
    const indentPx = Math.min(depth, 4) * 18;

    return nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isExpanded = Boolean(expandedIds[node.id]);
      const isSelected = value === node.id;

      return (
        <div key={node.id} ref={isSelected ? selectedRowRef : undefined}>
          <div
            style={depth > 0 ? { paddingLeft: `${indentPx}px` } : undefined}
            className="flex items-stretch gap-1"
          >
            {/* Visual hierarchy rail for nested levels */}
            {depth > 0 && (
              <div
                aria-hidden="true"
                className="w-2.5 shrink-0 flex items-center justify-center"
              >
                <div className="w-px h-full bg-white/[0.08]" />
              </div>
            )}

            <div
              className={`flex-1 min-w-0 flex items-center rounded-xl border transition-colors ${
                isSelected
                  ? 'bg-amber-500/15 border-amber-500/45'
                  : 'bg-[#0B0D10] border-white/[0.06] hover:border-white/[0.16]'
              }`}
            >
              {/* Primary selection button */}
              <button
                type="button"
                onClick={() => handleSelect(node.id)}
                className="flex-1 min-w-0 min-h-[48px] px-3 py-2 flex items-center gap-2.5 text-left"
              >
                <span
                  className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                    isSelected
                      ? 'bg-amber-500/20 text-amber-300'
                      : node.isTote
                      ? 'bg-amber-500/10 text-amber-400/90'
                      : 'bg-white/[0.05] text-[#9AA2B1]'
                  }`}
                >
                  {node.isTote ? (
                    <Box size={15} />
                  ) : isExpanded && hasChildren ? (
                    <FolderOpen size={15} />
                  ) : (
                    <Folder size={15} />
                  )}
                </span>

                <div className="min-w-0 flex-1">
                  <div
                    className={`text-sm truncate ${
                      isSelected ? 'font-semibold text-amber-200' : 'font-medium text-[#F3F5F8]'
                    }`}
                  >
                    {node.name}
                  </div>
                  {node.description && (
                    <div className="text-[11px] text-[#7D8596] truncate">
                      {node.description}
                    </div>
                  )}
                </div>

                {isSelected && (
                  <Check size={16} className="text-amber-400 shrink-0" />
                )}
              </button>

              {/* Dedicated expand/collapse button for sub-locations */}
              {hasChildren && (
                <button
                  type="button"
                  onClick={() => toggleExpand(node.id)}
                  aria-expanded={isExpanded}
                  aria-label={
                    isExpanded
                      ? `Collapse sub-locations of ${node.name}`
                      : `Expand ${node.children.length} sub-locations of ${node.name}`
                  }
                  className="min-w-[52px] min-h-[48px] px-2.5 border-l border-white/[0.06] flex items-center justify-center gap-1 text-xs font-medium text-[#9AA2B1] hover:text-[#F3F5F8] hover:bg-white/[0.04] rounded-r-xl transition-colors shrink-0 tabular-nums"
                >
                  <span>{node.children.length}</span>
                  {isExpanded ? (
                    <ChevronDown size={16} className="text-amber-400" />
                  ) : (
                    <ChevronRight size={16} />
                  )}
                </button>
              )}
            </div>
          </div>

          {hasChildren && isExpanded && (
            <div className="mt-1.5 space-y-1.5">
              {renderTreeNodes(node.children, depth + 1)}
            </div>
          )}
        </div>
      );
    });
  };

  const qrBtnSurfaceClass =
    surfaceClassName === 'bg-[#14171D]' ? 'bg-[#1C2028]' : 'bg-[#181C24]';

  return (
    <>
      {/* Trigger button + optional right-side QR scan button matching Asset ID field */}
      <div className="flex items-stretch gap-2">
        <button
          id={id}
          type="button"
          disabled={disabled}
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={`flex-1 min-w-0 min-h-[48px] px-3.5 rounded-xl ${surfaceClassName} border border-white/[0.08] hover:border-white/[0.18] focus:outline-none focus:border-amber-500/60 flex items-center justify-between gap-2.5 text-left transition-colors disabled:opacity-60 disabled:cursor-not-allowed`}
        >
          <span className="flex items-center gap-2 min-w-0 flex-1">
            {selectedDisplay.isEmpty ? (
              <FolderTree size={16} className="text-[#7D8596] shrink-0" />
            ) : selectedDisplay.isTote ? (
              <Box size={16} className="text-amber-400 shrink-0" />
            ) : (
              <Folder size={16} className="text-amber-400 shrink-0" />
            )}
            <span
              className={`text-sm truncate ${
                selectedDisplay.isEmpty ? 'text-[#9AA2B1]' : 'text-[#F3F5F8]'
              }`}
            >
              {selectedDisplay.label}
            </span>
          </span>
          <ChevronDown size={16} className="text-[#8E96A4] shrink-0" />
        </button>

        {canScanQr && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setQrScannerOpen(true)}
            aria-label="Scan QR label to set parent location"
            title="Scan location QR label"
            className={`min-w-[48px] min-h-[48px] rounded-xl ${qrBtnSurfaceClass} hover:bg-amber-500/20 border border-white/[0.08] hover:border-amber-500/45 text-amber-400 flex items-center justify-center shrink-0 disabled:opacity-45 disabled:cursor-not-allowed transition-colors`}
          >
            <QrCode size={18} />
          </button>
        )}
      </div>

      {canScanQr && settings && (
        <QRScannerModal
          open={qrScannerOpen}
          mode="select-location"
          settings={settings}
          blockedLocationIds={blockedIds}
          onClose={() => setQrScannerOpen(false)}
          onLocationScanned={(scannedLocId, scannedName) => {
            if (scannedName) {
              setScannedLabelById((prev) => ({ ...prev, [scannedLocId]: scannedName }));
            }
            onChange(scannedLocId);
            setQrScannerOpen(false);
          }}
        />
      )}

      {/* Hierarchical Location Picker Sheet / Modal */}
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={pickerTitle}
          onClick={(e) => {
            if (e.target === e.currentTarget) handleClose();
          }}
          className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
        >
          <div className="w-full sm:max-w-lg max-h-[86dvh] sm:max-h-[80vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] shadow-2xl overflow-hidden">
            {/* Mobile Drag Handle */}
            <div className="sm:hidden pt-3 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1.5 rounded-full bg-white/20" />
            </div>

            {/* Sticky Header */}
            <div className="px-5 py-3 flex items-center justify-between gap-3 border-b border-white/[0.07] shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <FolderTree size={18} className="text-amber-400 shrink-0" />
                <h3 className="text-base font-bold text-[#F3F5F8] truncate">
                  {pickerTitle}
                </h3>
              </div>
              <button
                type="button"
                onClick={handleClose}
                aria-label="Close location selector"
                className="min-w-[44px] min-h-[44px] -mr-2 rounded-xl flex items-center justify-center text-[#8E96A4] hover:text-white hover:bg-white/[0.06] transition-colors shrink-0"
              >
                <X size={20} />
              </button>
            </div>

            {/* Search Input */}
            <div className="px-4 pt-3.5 pb-3 border-b border-white/[0.06] space-y-2.5 shrink-0">
              <div className="relative flex items-center">
                <Search
                  size={16}
                  className="absolute left-3.5 text-[#7D8596] pointer-events-none"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search locations or totes..."
                  aria-label="Search locations or totes"
                  className="w-full min-h-[44px] pl-10 pr-10 rounded-xl bg-[#0B0D10] border border-white/[0.09] text-sm text-[#F3F5F8] placeholder:text-[#6B7384] focus:outline-none focus:border-amber-500/60"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Clear location search"
                    className="absolute right-1.5 min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center text-[#8E96A4] hover:text-white"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>

              {/* Helper bar: Current selection jump or collapse control */}
              {!trimmedQuery && (
                <div className="flex items-center justify-between gap-2 text-xs text-[#8E96A4]">
                  {value && selectedAncestors && selectedAncestors.length > 0 ? (
                    <button
                      type="button"
                      onClick={handleLocateSelectedInTree}
                      className="min-h-[32px] text-left truncate text-amber-300/90 hover:text-amber-200 transition-colors"
                    >
                      Current: <span className="font-medium">{selectedDisplay.label}</span>
                    </button>
                  ) : (
                    <span className="truncate">
                      Tap a location to select · Tap arrow to expand sub-locations
                    </span>
                  )}

                  {expandedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setExpandedIds({})}
                      className="text-xs font-medium text-[#CBD2DF] hover:text-amber-300 whitespace-nowrap shrink-0 pl-2"
                    >
                      Collapse all
                    </button>
                  )}
                </div>
              )}

              {trimmedQuery && (
                <div className="text-xs text-[#8E96A4] tabular-nums">
                  {searchResults.length}{' '}
                  {searchResults.length === 1 ? 'match' : 'matches'}
                </div>
              )}
            </div>

            {/* Scrollable Location List */}
            <div
              ref={listContainerRef}
              className="flex-1 overflow-y-auto px-4 py-3 space-y-1.5 pb-[max(1rem,env(safe-area-inset-bottom))]"
            >
              {trimmedQuery ? (
                searchResults.length === 0 ? (
                  <div className="py-10 text-center space-y-1.5">
                    <p className="text-sm font-medium text-[#CBD2DF]">
                      No locations match &ldquo;{searchQuery.trim()}&rdquo;
                    </p>
                    <p className="text-xs text-[#7D8596]">
                      Try a different room, shelf, or tote name.
                    </p>
                  </div>
                ) : (
                  searchResults.map(({ node, parentPath }) => {
                    const isSelected = value === node.id;
                    const hasChildren = node.children.length > 0;
                    return (
                      <div
                        key={node.id}
                        className={`flex items-center rounded-xl border transition-colors ${
                          isSelected
                            ? 'bg-amber-500/15 border-amber-500/45'
                            : 'bg-[#0B0D10] border-white/[0.06] hover:border-white/[0.16]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelect(node.id)}
                          className="flex-1 min-w-0 min-h-[50px] px-3 py-2 flex items-center gap-2.5 text-left"
                        >
                          <span
                            className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                              isSelected
                                ? 'bg-amber-500/20 text-amber-300'
                                : node.isTote
                                ? 'bg-amber-500/10 text-amber-400/90'
                                : 'bg-white/[0.05] text-[#9AA2B1]'
                            }`}
                          >
                            {node.isTote ? <Box size={15} /> : <Folder size={15} />}
                          </span>

                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-sm truncate ${
                                isSelected
                                  ? 'font-semibold text-amber-200'
                                  : 'font-medium text-[#F3F5F8]'
                              }`}
                            >
                              {node.name}
                            </div>
                            {parentPath && (
                              <div className="text-[11px] text-[#8E96A4] truncate">
                                {parentPath}
                              </div>
                            )}
                          </div>

                          {isSelected && (
                            <Check size={16} className="text-amber-400 shrink-0" />
                          )}
                        </button>

                        {hasChildren && (
                          <button
                            type="button"
                            onClick={() => handleDrillIntoFromSearch(node.id)}
                            title={`Browse sub-locations inside ${node.name}`}
                            aria-label={`Browse ${node.children.length} sub-locations inside ${node.name}`}
                            className="min-w-[52px] min-h-[50px] px-2.5 border-l border-white/[0.06] flex items-center justify-center gap-1 text-xs font-medium text-[#9AA2B1] hover:text-amber-300 hover:bg-white/[0.04] rounded-r-xl transition-colors shrink-0 tabular-nums"
                          >
                            <span>{node.children.length}</span>
                            <ChevronRight size={16} />
                          </button>
                        )}
                      </div>
                    );
                  })
                )
              ) : (
                <>
                  {/* Empty / Unassigned / Top-level option */}
                  {allowEmpty && (
                    <button
                      type="button"
                      onClick={() => handleSelect('')}
                      className={`w-full min-h-[48px] px-3 py-2 rounded-xl border flex items-center justify-between gap-2.5 text-left transition-colors ${
                        value === ''
                          ? 'bg-amber-500/15 border-amber-500/45'
                          : 'bg-[#0B0D10] border-white/[0.06] hover:border-white/[0.16]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                            value === ''
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-white/[0.05] text-[#8E96A4]'
                          }`}
                        >
                          <FolderTree size={15} />
                        </span>
                        <div className="min-w-0">
                          <div
                            className={`text-sm truncate ${
                              value === ''
                                ? 'font-semibold text-amber-200'
                                : 'font-medium text-[#CBD2DF]'
                            }`}
                          >
                            {emptyLabel}
                          </div>
                          {emptyDescription && (
                            <div className="text-[11px] text-[#7D8596] truncate">
                              {emptyDescription}
                            </div>
                          )}
                        </div>
                      </div>
                      {value === '' && (
                        <Check size={16} className="text-amber-400 shrink-0" />
                      )}
                    </button>
                  )}

                  {rootNodes.length === 0 ? (
                    <div className="py-8 text-center text-sm text-[#7D8596]">
                      No locations available yet.
                    </div>
                  ) : (
                    renderTreeNodes(rootNodes, 0)
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
