import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Loader2,
  Mic,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { HomeboxLabelTreeNode, HomeboxSettings } from '../types/homebox';
import { createLabel, deleteLabel } from '../lib/homeboxApi';
import {
  enqueueOfflineOperation,
  isCurrentlyOffline,
  isOfflineOrNetworkError,
} from '../lib/offlineQueue';
import { flattenLabelTree } from '../lib/treeUtils';
import { useBackHandler } from '../hooks/useBackNavigation';

interface LabelsTabProps {
  settings: HomeboxSettings;
  labelTree: HomeboxLabelTreeNode[];
  loading: boolean;
  onRefresh: () => void;
  onSelectLabel: (labelId: string) => void;
  onOpenScanner: () => void;
  onGoToSettings: () => void;
  onOpenVoice: () => void;
}

const COLOR_SWATCHES = [
  '#F59E0B',
  '#10B981',
  '#3B82F6',
  '#EC4899',
  '#8B5CF6',
  '#EF4444',
  '#14B8A6',
  '#64748B',
];

function filterLabelNodes(
  nodes: HomeboxLabelTreeNode[],
  query: string
): { nodes: HomeboxLabelTreeNode[]; autoExpand: Record<string, boolean> } {
  const q = query.trim().toLowerCase();
  if (!q) return { nodes, autoExpand: {} };

  const autoExpand: Record<string, boolean> = {};
  const walk = (list: HomeboxLabelTreeNode[]): HomeboxLabelTreeNode[] => {
    const out: HomeboxLabelTreeNode[] = [];
    for (const node of list) {
      const selfMatches =
        node.name.toLowerCase().includes(q) ||
        (node.description || '').toLowerCase().includes(q);
      const childMatches = node.children ? walk(node.children) : [];
      if (selfMatches || childMatches.length > 0) {
        if (childMatches.length > 0) autoExpand[node.id] = true;
        out.push({
          ...node,
          children: selfMatches && childMatches.length === 0 ? node.children : childMatches,
        });
      }
    }
    return out;
  };

  return { nodes: walk(nodes), autoExpand };
}

function collectExpandableLabelNodes(
  nodes: HomeboxLabelTreeNode[],
  depth = 0
): Array<{ id: string; depth: number }> {
  const result: Array<{ id: string; depth: number }> = [];
  for (const node of nodes) {
    if (node.children && node.children.length > 0) {
      result.push({ id: node.id, depth });
      result.push(...collectExpandableLabelNodes(node.children, depth + 1));
    }
  }
  return result;
}

export function LabelsTab({
  settings,
  labelTree,
  loading,
  onRefresh,
  onSelectLabel,
  onOpenScanner,
  onGoToSettings,
  onOpenVoice,
}: LabelsTabProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [ignoreSearchAutoExpand, setIgnoreSearchAutoExpand] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newParentId, setNewParentId] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newColor, setNewColor] = useState('#F59E0B');
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [pendingDelete, setPendingDelete] = useState<HomeboxLabelTreeNode | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const createFormScrollRef = useRef<HTMLFormElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [viewportRect, setViewportRect] = useState<{ top: number; height: number } | null>(null);

  useBackHandler(createOpen, () => {
    if (!creating) setCreateOpen(false);
  });
  useBackHandler(Boolean(pendingDelete), () => {
    if (!deleting) setPendingDelete(null);
  });

  // Track visualViewport while Create Label sheet is open so the mobile soft keyboard
  // never pushes the focused input off the top of the screen.
  useEffect(() => {
    if (!createOpen) {
      setViewportRect(null);
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const scrollActiveFieldIntoView = () => {
      window.requestAnimationFrame(() => {
        const active = document.activeElement as HTMLElement | null;
        if (active && createFormScrollRef.current?.contains(active)) {
          active.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
      });
    };

    const syncViewport = () => {
      const vv = window.visualViewport;
      if (vv) {
        setViewportRect({ top: vv.offsetTop, height: vv.height });
      } else {
        setViewportRect({ top: 0, height: window.innerHeight });
      }
      scrollActiveFieldIntoView();
    };

    syncViewport();

    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);
    window.addEventListener('resize', syncViewport);

    const focusRaf = window.requestAnimationFrame(() => {
      nameInputRef.current?.focus({ preventScroll: true });
    });

    return () => {
      window.cancelAnimationFrame(focusRaf);
      document.body.style.overflow = previousOverflow;
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
      window.removeEventListener('resize', syncViewport);
    };
  }, [createOpen]);

  const handleCreateFieldFocus = useCallback((e: React.FocusEvent<HTMLElement>) => {
    const target = e.currentTarget;
    window.setTimeout(() => {
      if (createFormScrollRef.current?.contains(target)) {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }, 180);
  }, []);

  const isSignedIn = Boolean(settings.serverUrl.trim() && settings.apiToken.trim());

  const flatParentOptions = useMemo(() => flattenLabelTree(labelTree), [labelTree]);
  const { nodes: visibleTree, autoExpand } = useMemo(
    () => filterLabelNodes(labelTree, searchQuery),
    [labelTree, searchQuery]
  );

  useEffect(() => {
    setIgnoreSearchAutoExpand(false);
  }, [searchQuery]);

  const expandableNodes = useMemo(
    () => collectExpandableLabelNodes(visibleTree),
    [visibleTree]
  );

  const isNodeExpanded = useCallback(
    (id: string, depth: number) => {
      if (searchQuery.trim() && !ignoreSearchAutoExpand) {
        return Boolean(autoExpand[id] || expandedIds[id]);
      }
      return expandedIds[id] ?? depth === 0;
    },
    [searchQuery, ignoreSearchAutoExpand, autoExpand, expandedIds]
  );

  const allExpanded =
    expandableNodes.length > 0 &&
    expandableNodes.every((node) => isNodeExpanded(node.id, node.depth));
  const allCollapsed =
    expandableNodes.length > 0 &&
    expandableNodes.every((node) => !isNodeExpanded(node.id, node.depth));

  const toggleExpand = (id: string, currentlyExpanded: boolean) => {
    if (searchQuery.trim() && !ignoreSearchAutoExpand) {
      const snapshot: Record<string, boolean> = { ...expandedIds };
      for (const node of expandableNodes) {
        snapshot[node.id] = isNodeExpanded(node.id, node.depth);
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
      for (const node of expandableNodes) {
        next[node.id] = true;
      }
      return next;
    });
  };

  const handleContractAll = () => {
    setIgnoreSearchAutoExpand(true);
    setExpandedIds((prev) => {
      const next = { ...prev };
      for (const node of expandableNodes) {
        next[node.id] = false;
      }
      return next;
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      setFormError('Please enter a tag name.');
      return;
    }
    const payload = {
      name: newName.trim(),
      description: newDescription.trim(),
      color: newColor,
      parentId: newParentId || undefined,
    };

    const queueCreateLabelOffline = async () => {
      await enqueueOfflineOperation({
        kind: 'create_label',
        label: `Create tag "${payload.name}"`,
        payload,
      });
      setNewName('');
      setNewDescription('');
      setNewParentId('');
      setCreateOpen(false);
    };

    setCreating(true);
    setFormError(null);
    try {
      if (isCurrentlyOffline()) {
        await queueCreateLabelOffline();
        return;
      }
      await createLabel(settings, payload);
      setNewName('');
      setNewDescription('');
      setNewParentId('');
      setCreateOpen(false);
      onRefresh();
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        await queueCreateLabelOffline();
        return;
      }
      setFormError(err instanceof Error ? err.message : 'Failed to create tag.');
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setActionError(null);
    const target = pendingDelete;

    const queueDeleteLabelOffline = async () => {
      await enqueueOfflineOperation({
        kind: 'delete_label',
        label: `Delete tag "${target.name}"`,
        labelId: target.id,
      });
      setPendingDelete(null);
    };

    try {
      if (isCurrentlyOffline()) {
        await queueDeleteLabelOffline();
        return;
      }
      await deleteLabel(settings, target.id);
      setPendingDelete(null);
      onRefresh();
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        await queueDeleteLabelOffline();
        return;
      }
      setActionError(err instanceof Error ? err.message : 'Failed to delete tag.');
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const renderNode = (node: HomeboxLabelTreeNode, depth = 0) => {
    const hasChildren = Boolean(node.children && node.children.length > 0);
    const isExpanded = isNodeExpanded(node.id, depth);

    return (
      <div key={node.id}>
        <div
          className="flex items-center gap-1 rounded-xl hover:bg-white/[0.04] transition-colors"
          style={{ paddingLeft: `${depth * 18 + 4}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => toggleExpand(node.id, isExpanded)}
              aria-label={isExpanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
              className="min-w-[40px] min-h-[46px] flex items-center justify-center text-[#8E96A4] hover:text-white shrink-0"
            >
              {isExpanded ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
            </button>
          ) : (
            <span className="w-[40px] shrink-0" />
          )}

          <button
            type="button"
            onClick={() => onSelectLabel(node.id)}
            className="flex-1 min-h-[48px] py-2 pr-2 flex items-center gap-3 text-left min-w-0"
          >
            <Tag
              size={16}
              className="shrink-0"
              style={{ color: node.color || '#F59E0B' }}
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-[#F3F5F8] truncate">{node.name}</p>
              {node.description && (
                <p className="text-xs text-[#7D8596] truncate">{node.description}</p>
              )}
            </div>
            {hasChildren && (
              <span className="text-xs font-mono tabular-nums text-[#6B7280] shrink-0">
                {node.children!.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setPendingDelete(node)}
            aria-label={`Delete tag ${node.name}`}
            className="min-w-[42px] min-h-[44px] rounded-xl flex items-center justify-center text-[#6B7280] hover:text-rose-400 hover:bg-rose-500/10 transition-colors shrink-0"
          >
            <Trash2 size={16} />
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
          Sign in to your Homebox server in Settings to view and manage your nested tags.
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
      {actionError && (
        <div className="rounded-2xl bg-rose-500/15 border border-rose-500/30 p-3.5 flex items-center gap-2.5 text-xs text-rose-200">
          <AlertCircle size={17} className="text-rose-400 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      <section className="rounded-2xl bg-[#14171D] border border-white/[0.07] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-2.5 mb-2 border-b border-white/[0.06]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-medium text-[#8E96A4] truncate">
              {flatParentOptions.length} tag{flatParentOptions.length === 1 ? '' : 's'}
            </span>
            <span className="hidden sm:inline text-xs text-[#6B7280] truncate">
              · Tap a tag to filter Inventory
            </span>
          </div>
          {expandableNodes.length > 0 && (
            <div className="flex items-center gap-1.5 shrink-0">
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
            </div>
          )}
        </div>

        {loading && labelTree.length === 0 && (
          <div className="py-10 flex justify-center">
            <Loader2 size={22} className="animate-spin text-amber-400" />
          </div>
        )}

        {!loading && visibleTree.length === 0 && (
          <div className="py-10 text-center space-y-2">
            <Tag size={28} className="mx-auto text-[#565E6E]" />
            <p className="text-sm text-[#8E96A4]">
              {searchQuery.trim()
                ? 'No tags match your search.'
                : 'No tags yet. Tap + below to create your first tag.'}
            </p>
          </div>
        )}

        <div className="space-y-0.5">{visibleTree.map((node) => renderNode(node, 0))}</div>
      </section>

      {/* Bottom Thumb-Zone Search & Action Dock */}
      <div className="fixed bottom-[64px] left-0 right-0 z-30 px-3 pb-2 pointer-events-none">
        <div className="max-w-3xl mx-auto pointer-events-auto rounded-2xl bg-[#14171D]/95 backdrop-blur-md border border-white/[0.1] shadow-2xl p-2 space-y-2">
          {/* Row 1: Search + Primary Voice Button */}
          <div className="flex items-center gap-2">
            <form
              action="."
              onSubmit={(e) => {
                e.preventDefault();
                searchInputRef.current?.blur();
                if (document.activeElement instanceof HTMLElement) {
                  document.activeElement.blur();
                }
              }}
              className="relative flex-1 min-w-0"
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
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === 'Search' || e.key === 'Escape') {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search tags..."
                aria-label="Search tags"
                className="w-full min-h-[44px] pl-9 pr-8 rounded-xl bg-[#0B0D10] border border-white/[0.07] text-sm text-[#F3F5F8] placeholder:text-[#6B7280] focus:outline-none focus:border-amber-500/60"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear tag search"
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[32px] min-h-[32px] flex items-center justify-center text-[#8E96A4] hover:text-white"
                >
                  <X size={15} />
                </button>
              )}
            </form>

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
          <div className="grid grid-cols-3 gap-1.5">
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
              onClick={onRefresh}
              aria-label="Refresh tags"
              className="min-h-[40px] px-2 rounded-xl bg-[#1C2028] border border-white/[0.06] text-[#CBD2DF] hover:text-white text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              <span>Sync</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setCreateOpen(true);
              }}
              aria-label="Create new tag"
              className="min-h-[40px] px-2 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-300 hover:bg-amber-500/25 text-xs font-semibold flex items-center justify-center gap-1 whitespace-nowrap"
            >
              <Plus size={15} strokeWidth={2.4} />
              <span>New</span>
            </button>
          </div>
        </div>
      </div>

      {/* Create Label Sheet */}
      {createOpen && (
        <div
          style={
            viewportRect
              ? { top: `${viewportRect.top}px`, height: `${viewportRect.height}px` }
              : undefined
          }
          className="fixed left-0 right-0 top-0 h-[100dvh] z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center pt-[max(0.5rem,env(safe-area-inset-top))] sm:p-4"
        >
          <div className="w-full sm:max-w-md max-h-full sm:max-h-[90%] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] shadow-2xl overflow-hidden">
            <div className="sm:hidden pt-3 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1.5 rounded-full bg-white/20" />
            </div>

            <div className="px-5 py-3 flex items-center justify-between border-b border-white/[0.07] shrink-0">
              <h2 className="text-base font-bold text-[#F3F5F8]">Create Tag</h2>
              <button
                type="button"
                onClick={() => !creating && setCreateOpen(false)}
                aria-label="Close create tag"
                className="min-w-[40px] min-h-[40px] -mr-2 rounded-xl flex items-center justify-center text-[#8E96A4] hover:text-white"
              >
                <X size={20} />
              </button>
            </div>

            <form
              ref={createFormScrollRef}
              onSubmit={handleCreate}
              className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 space-y-4 pb-safe"
            >
              {formError && (
                <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 flex items-center gap-2 text-xs text-rose-200">
                  <AlertCircle size={16} className="text-rose-400 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                  Tag Name *
                </label>
                <input
                  ref={nameInputRef}
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onFocus={handleCreateFieldFocus}
                  placeholder="e.g., Power Tools"
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-base sm:text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60 scroll-my-6"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                  Parent Tag (optional)
                </label>
                <select
                  value={newParentId}
                  onChange={(e) => setNewParentId(e.target.value)}
                  onFocus={handleCreateFieldFocus}
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-base sm:text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60 scroll-my-6"
                >
                  <option value="">None (Top-level tag)</option>
                  {flatParentOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {'— '.repeat(opt.depth)}
                      {opt.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                  Description
                </label>
                <input
                  type="text"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  onFocus={handleCreateFieldFocus}
                  placeholder="Optional description..."
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-base sm:text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60 scroll-my-6"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-[#9AA2B1] mb-2">Color</span>
                <div className="flex items-center gap-2.5 flex-wrap">
                  {COLOR_SWATCHES.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      onClick={() => setNewColor(swatch)}
                      aria-label={`Select color ${swatch}`}
                      className={`w-9 h-9 rounded-xl transition-transform ${
                        newColor === swatch
                          ? 'ring-2 ring-white ring-offset-2 ring-offset-[#14171D] scale-105'
                          : 'opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: swatch }}
                    />
                  ))}
                </div>
              </div>

              <div className="pt-2 flex gap-3">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  disabled={creating}
                  className="flex-1 min-h-[48px] rounded-xl bg-[#1C2028] text-sm font-medium text-[#E5E9F0]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="flex-2 min-h-[48px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {creating ? <Loader2 size={16} className="animate-spin" /> : <Plus size={17} />}
                  {creating ? 'Creating...' : 'Create Tag'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Tag Confirmation */}
      {pendingDelete && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#14171D] border border-white/[0.1] p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-[#F3F5F8]">Delete tag?</h3>
            <p className="mt-2 text-sm text-[#9AA2B1] leading-relaxed">
              Remove <strong className="text-[#F3F5F8]">{pendingDelete.name}</strong> from your
              Homebox server? Items with this tag will remain in your inventory.
            </p>
            <div className="mt-6 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                disabled={deleting}
                className="min-h-[46px] rounded-xl bg-[#1C2028] text-sm font-medium text-[#E5E9F0]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleting}
                className="min-h-[46px] rounded-xl bg-rose-600 hover:bg-rose-500 text-sm font-semibold text-white flex items-center justify-center gap-2"
              >
                {deleting ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
