import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  FolderInput,
  Loader2,
  Tag,
  X,
} from 'lucide-react';
import type {
  HomeboxItemDetail,
  HomeboxLabelTreeNode,
  HomeboxLocationSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
} from '../types/homebox';
import { bulkMoveLocations, bulkUpdateItems } from '../lib/homeboxApi';
import {
  enqueueOfflineOperation,
  isCurrentlyOffline,
  isOfflineOrNetworkError,
} from '../lib/offlineQueue';
import {
  collectBlockedTargetParentIds,
  flattenLabelTree,
  formatLocationPathLabel,
} from '../lib/treeUtils';

export type BulkActionMode = 'move' | 'add_label' | 'remove_label' | null;

interface BulkActionSheetProps {
  mode: BulkActionMode;
  selectedIds: string[];
  selectedLocationIds?: string[];
  settings: HomeboxSettings;
  locations: HomeboxLocationSummary[];
  locationTree?: HomeboxLocationTreeNode[];
  locationAncestorMap?: Map<string, HomeboxLocationTreeNode[]>;
  labelTree: HomeboxLabelTreeNode[];
  initialTargetLocationId?: string;
  singleLocationName?: string;
  currentParentLabel?: string;
  onClose: () => void;
  onCompleted: (summary: string) => void;
}

export function BulkActionSheet({
  mode,
  selectedIds,
  selectedLocationIds = [],
  settings,
  locations,
  locationTree,
  locationAncestorMap,
  labelTree,
  initialTargetLocationId = '',
  singleLocationName,
  currentParentLabel,
  onClose,
  onCompleted,
}: BulkActionSheetProps) {
  const [targetLocationId, setTargetLocationId] = useState(initialTargetLocationId);
  const [pickedLabelIds, setPickedLabelIds] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);

  const flatLabels = useMemo(() => flattenLabelTree(labelTree), [labelTree]);

  const blockedTargetIds = useMemo(() => {
    if (selectedLocationIds.length === 0) return new Set<string>();
    if (locationTree && locationTree.length > 0) {
      return collectBlockedTargetParentIds(locationTree, selectedLocationIds);
    }
    return new Set<string>(selectedLocationIds);
  }, [locationTree, selectedLocationIds]);

  const selectableLocations = useMemo(() => {
    return locations
      .filter((loc) => !blockedTargetIds.has(loc.id))
      .map((loc) => ({
        id: loc.id,
        name: loc.name,
        pathLabel: formatLocationPathLabel(loc.id, loc.name, locationAncestorMap),
      }))
      .sort((a, b) => a.pathLabel.localeCompare(b.pathLabel));
  }, [locations, blockedTargetIds, locationAncestorMap]);

  useEffect(() => {
    if (!mode) return;
    const initial =
      initialTargetLocationId && !blockedTargetIds.has(initialTargetLocationId)
        ? initialTargetLocationId
        : '';
    setTargetLocationId(initial);
    setPickedLabelIds([]);
    setError(null);
  }, [mode, initialTargetLocationId, blockedTargetIds]);

  if (!mode) return null;

  const hasLocations = selectedLocationIds.length > 0;
  const hasItems = selectedIds.length > 0;
  const isSingleLocationMove =
    mode === 'move' && selectedLocationIds.length === 1 && selectedIds.length === 0;
  const moveTotalCount = selectedLocationIds.length + selectedIds.length;

  const togglePickedLabel = (id: string) => {
    setPickedLabelIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleClose = () => {
    if (running) return;
    setPickedLabelIds([]);
    setTargetLocationId('');
    setError(null);
    onClose();
  };

  const formatTargetLabel = (locId: string) => {
    if (!locId) {
      return hasLocations ? 'Top Level (No Parent)' : 'Unassigned';
    }
    const found = locations.find((l) => l.id === locId);
    if (!found) return hasLocations ? 'Top Level (No Parent)' : 'Unassigned';
    return formatLocationPathLabel(found.id, found.name, locationAncestorMap);
  };

  const formatMoveSummary = (movedLocs: number, movedItems: number, locLabel: string) => {
    if (isSingleLocationMove && singleLocationName && movedLocs === 1) {
      return `Moved "${singleLocationName}" to ${locLabel}`;
    }
    const parts: string[] = [];
    if (movedLocs > 0) {
      parts.push(`${movedLocs} location${movedLocs === 1 ? '' : 's'}`);
    }
    if (movedItems > 0) {
      parts.push(`${movedItems} item${movedItems === 1 ? '' : 's'}`);
    }
    return `Moved ${parts.join(' and ')} to ${locLabel}`;
  };

  const handleApply = async () => {
    if (mode === 'move' && moveTotalCount === 0) return;
    if (mode !== 'move' && selectedIds.length === 0) return;

    if ((mode === 'add_label' || mode === 'remove_label') && pickedLabelIds.length === 0) {
      setError('Select at least one tag to apply.');
      return;
    }

    if (mode === 'move' && targetLocationId && blockedTargetIds.has(targetLocationId)) {
      setError('Cannot move a location into itself or one of its own sub-locations.');
      return;
    }

    const totalWork = mode === 'move' ? moveTotalCount : selectedIds.length;
    setRunning(true);
    setError(null);
    setProgress({ done: 0, total: totalWork });

    const locLabel = formatTargetLabel(targetLocationId);

    const queueBulkOffline = async () => {
      if (mode === 'move') {
        const actionLabel = formatMoveSummary(
          selectedLocationIds.length,
          selectedIds.length,
          locLabel
        );
        if (selectedLocationIds.length > 0) {
          await enqueueOfflineOperation({
            kind: 'bulk_move_locations',
            label:
              selectedIds.length === 0
                ? actionLabel
                : `Move ${selectedLocationIds.length} location${selectedLocationIds.length === 1 ? '' : 's'} to ${locLabel}`,
            locationIds: [...selectedLocationIds],
            targetLocationId,
          });
        }
        if (selectedIds.length > 0) {
          await enqueueOfflineOperation({
            kind: 'bulk_update_items',
            label:
              selectedLocationIds.length === 0
                ? actionLabel
                : `Move ${selectedIds.length} item${selectedIds.length === 1 ? '' : 's'} to ${locLabel}`,
            itemIds: [...selectedIds],
            mode: 'move',
            targetLocationId,
          });
        }
        setPickedLabelIds([]);
        setTargetLocationId('');
        setRunning(false);
        onCompleted(`Queued: ${actionLabel} (will sync online)`);
        return;
      }

      const actionLabel =
        mode === 'add_label'
          ? `Add tag${pickedLabelIds.length === 1 ? '' : 's'} to ${selectedIds.length} item${selectedIds.length === 1 ? '' : 's'}`
          : `Remove tag${pickedLabelIds.length === 1 ? '' : 's'} from ${selectedIds.length} item${selectedIds.length === 1 ? '' : 's'}`;

      await enqueueOfflineOperation({
        kind: 'bulk_update_items',
        label: actionLabel,
        itemIds: [...selectedIds],
        mode,
        targetLabelIds: [...pickedLabelIds],
      });

      setPickedLabelIds([]);
      setTargetLocationId('');
      setRunning(false);
      onCompleted(`Queued: ${actionLabel} (will sync online)`);
    };

    try {
      if (isCurrentlyOffline()) {
        await queueBulkOffline();
        return;
      }

      if (mode === 'move') {
        let locSucceeded = 0;
        let locFailed = 0;
        let itemSucceeded = 0;
        let itemFailed = 0;
        const errors: string[] = [];
        let locDone = 0;
        let itemDone = 0;

        if (selectedLocationIds.length > 0) {
          const locRes = await bulkMoveLocations(
            settings,
            selectedLocationIds,
            targetLocationId,
            (done) => {
              locDone = done;
              setProgress({ done: locDone + itemDone, total: totalWork });
            }
          );
          locSucceeded = locRes.succeeded;
          locFailed = locRes.failed;
          errors.push(...locRes.errors);
        }

        if (selectedIds.length > 0) {
          const itemRes = await bulkUpdateItems(
            settings,
            selectedIds,
            () => ({ locationId: targetLocationId }),
            (done) => {
              itemDone = done;
              setProgress({ done: locDone + itemDone, total: totalWork });
            }
          );
          itemSucceeded = itemRes.succeeded;
          itemFailed = itemRes.failed;
          errors.push(...itemRes.errors);
        }

        const totalSucceeded = locSucceeded + itemSucceeded;
        const totalFailed = locFailed + itemFailed;

        if (totalFailed > 0 && totalSucceeded === 0) {
          const firstErr = errors[0] || '';
          if (isOfflineOrNetworkError(new Error(firstErr))) {
            await queueBulkOffline();
            return;
          }
          setError(firstErr || 'Move failed.');
          setRunning(false);
          return;
        }

        const actionDesc = formatMoveSummary(locSucceeded, itemSucceeded, locLabel);
        const suffix = totalFailed > 0 ? ` (${totalFailed} failed)` : '';
        setPickedLabelIds([]);
        setTargetLocationId('');
        setRunning(false);
        onCompleted(`${actionDesc}${suffix}`);
        return;
      }

      const result = await bulkUpdateItems(
        settings,
        selectedIds,
        (fullItem: HomeboxItemDetail) => {
          const currentLabelIds = (fullItem.labels || fullItem.tags || [])
            .map((l) => l.id)
            .filter(Boolean);

          if (mode === 'add_label') {
            const merged = Array.from(new Set([...currentLabelIds, ...pickedLabelIds]));
            return { labelIds: merged };
          }
          const removeSet = new Set(pickedLabelIds);
          return {
            labelIds: currentLabelIds.filter((id) => !removeSet.has(id)),
          };
        },
        (done, total) => setProgress({ done, total })
      );

      if (result.failed > 0 && result.succeeded === 0) {
        const firstErr = result.errors[0] || '';
        if (isOfflineOrNetworkError(new Error(firstErr))) {
          await queueBulkOffline();
          return;
        }
        setError(firstErr || 'Bulk update failed.');
        setRunning(false);
        return;
      }

      const actionDesc =
        mode === 'add_label'
          ? `Added tag${pickedLabelIds.length === 1 ? '' : 's'} to ${result.succeeded} item${result.succeeded === 1 ? '' : 's'}`
          : `Removed tag${pickedLabelIds.length === 1 ? '' : 's'} from ${result.succeeded} item${result.succeeded === 1 ? '' : 's'}`;

      const suffix = result.failed > 0 ? ` (${result.failed} failed)` : '';
      setPickedLabelIds([]);
      setTargetLocationId('');
      setRunning(false);
      onCompleted(`${actionDesc}${suffix}`);
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        await queueBulkOffline();
        return;
      }
      setError(err instanceof Error ? err.message : 'Bulk update failed.');
      setRunning(false);
    }
  };

  const title = (() => {
    if (mode === 'move') {
      if (isSingleLocationMove && singleLocationName) {
        return `Move "${singleLocationName}"`;
      }
      if (hasLocations && hasItems) {
        return `Move ${selectedLocationIds.length} Location${selectedLocationIds.length === 1 ? '' : 's'} & ${selectedIds.length} Item${selectedIds.length === 1 ? '' : 's'}`;
      }
      if (hasLocations) {
        return `Move ${selectedLocationIds.length} Location${selectedLocationIds.length === 1 ? '' : 's'}`;
      }
      return `Move ${selectedIds.length} Item${selectedIds.length === 1 ? '' : 's'}`;
    }
    return mode === 'add_label'
      ? `Add Tags to ${selectedIds.length} Item${selectedIds.length === 1 ? '' : 's'}`
      : `Remove Tags from ${selectedIds.length} Item${selectedIds.length === 1 ? '' : 's'}`;
  })();

  const applyButtonLabel = (() => {
    if (running) return 'Applying...';
    if (isSingleLocationMove) return 'Save Move';
    return 'Apply to Selected';
  })();

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
      <div className="w-full sm:max-w-md max-h-[85vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] shadow-2xl overflow-hidden">
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-white/20" />
        </div>

        <div className="px-5 py-3.5 flex items-center justify-between border-b border-white/[0.07]">
          <div className="flex items-center gap-2 min-w-0">
            {mode === 'move' ? (
              <FolderInput
                size={18}
                className={hasLocations ? 'text-sky-400 shrink-0' : 'text-amber-400 shrink-0'}
              />
            ) : (
              <Tag size={18} className="text-amber-400 shrink-0" />
            )}
            <h2 className="text-base font-bold text-[#F3F5F8] truncate">{title}</h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={running}
            aria-label="Close bulk action sheet"
            className="min-w-[40px] min-h-[40px] -mr-2 rounded-xl flex items-center justify-center text-[#8E96A4] hover:text-white shrink-0"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {error && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 flex items-center gap-2 text-xs text-rose-200">
              <AlertCircle size={16} className="text-rose-400 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {mode === 'move' ? (
            <div className="space-y-3">
              {isSingleLocationMove && currentParentLabel && (
                <div className="rounded-xl bg-[#0B0D10] border border-white/[0.06] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <span className="text-[#8E96A4] shrink-0">Current Parent</span>
                  <span className="font-medium text-[#E5E9F0] truncate">
                    {currentParentLabel}
                  </span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-2">
                  New Parent Location / Tote
                </label>
                <select
                  value={targetLocationId}
                  onChange={(e) => setTargetLocationId(e.target.value)}
                  disabled={running}
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                >
                  <option value="">
                    {hasLocations && !hasItems
                      ? 'Top Level (No Parent)'
                      : hasLocations
                      ? 'Top Level / Unassigned (No Parent)'
                      : 'Unassigned (No Parent)'}
                  </option>
                  {selectableLocations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.pathLabel}
                    </option>
                  ))}
                </select>
                {hasLocations && (
                  <p className="mt-2 text-[11px] text-[#7D8596] leading-relaxed">
                    Choose <span className="text-[#CBD2DF] font-medium">Top Level (No Parent)</span> to move out of its current parent, or pick any other location. Selected locations and their sub-locations are hidden to prevent circular nesting.
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div>
              <p className="text-xs font-medium text-[#9AA2B1] mb-2.5">
                {mode === 'add_label'
                  ? 'Select tag(s) to add to every selected item:'
                  : 'Select tag(s) to remove from every selected item:'}
              </p>
              {flatLabels.length === 0 ? (
                <p className="text-sm text-[#7D8596] py-4 text-center">
                  No tags exist yet. Create tags in the Tags tab.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-[42vh] overflow-y-auto pr-1">
                  {flatLabels.map((lbl) => {
                    const active = pickedLabelIds.includes(lbl.id);
                    return (
                      <button
                        key={lbl.id}
                        type="button"
                        disabled={running}
                        onClick={() => togglePickedLabel(lbl.id)}
                        style={{ paddingLeft: `${lbl.depth * 18 + 12}px` }}
                        className={`w-full min-h-[44px] pr-3 rounded-xl flex items-center justify-between gap-2 text-left text-sm transition-colors ${
                          active
                            ? 'bg-amber-500/15 border border-amber-500/45 text-amber-200 font-medium'
                            : 'bg-[#0B0D10] border border-white/[0.06] text-[#CBD2DF] hover:border-white/20'
                        }`}
                      >
                        <span className="truncate">{lbl.name}</span>
                        <span
                          className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 border ${
                            active
                              ? 'bg-amber-500 border-amber-500 text-[#0B0D10]'
                              : 'border-white/20'
                          }`}
                        >
                          {active && <Check size={13} strokeWidth={3} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {running && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-xs text-[#CBD2DF]">
                <span>
                  {hasLocations && !hasItems
                    ? 'Safely moving locations...'
                    : 'Safely updating records...'}
                </span>
                <span className="font-mono tabular-nums text-amber-300">
                  {progress.done} / {progress.total}
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#0B0D10] overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    hasLocations && !hasItems ? 'bg-sky-500' : 'bg-amber-500'
                  }`}
                  style={{
                    width: `${
                      progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0
                    }%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="pt-2 pb-safe flex gap-3">
            <button
              type="button"
              onClick={handleClose}
              disabled={running}
              className="flex-1 min-h-[48px] rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-sm font-medium text-[#E5E9F0]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={running}
              className="flex-2 min-h-[48px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {running ? <Loader2 size={16} className="animate-spin" /> : <Check size={17} />}
              {applyButtonLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
