import { Fragment, useMemo, useRef } from 'react';
import { Box, Check, ChevronRight, Folder } from 'lucide-react';
import type {
  HomeboxItemSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
} from '../types/homebox';
import { formatEntityTypeName } from '../lib/homeboxApi';
import { HomeboxImage } from './HomeboxImage';
import { resolveLocationTrail } from './LocationBreadcrumb';

interface ItemCardProps {
  item: HomeboxItemSummary;
  settings: HomeboxSettings;
  locationAncestorMap?: Map<string, HomeboxLocationTreeNode[]>;
  onSelect: (itemId: string) => void;
  compact?: boolean;
  variant?: 'list' | 'grid';
  selectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (itemId: string) => void;
  onLongPressSelect?: (itemId: string) => void;
}

export function ItemCard({
  item,
  settings,
  locationAncestorMap,
  onSelect,
  compact = false,
  variant = 'list',
  selectionMode = false,
  isSelected = false,
  onToggleSelect,
  onLongPressSelect,
}: ItemCardProps) {
  const attachmentId = item.thumbnailId || item.imageId;
  const labelNames = (item.labels || item.tags || []).map((l) => l.name).filter(Boolean);
  const isLocation = Boolean(item.isLocation);
  const rawTypeName = formatEntityTypeName(item.entityType?.name || item.entityTypeName);
  const isTote =
    isLocation &&
    /\b(tote|bin|box|crate|container|tub|case|chest|trunk)\b/i.test(
      `${rawTypeName} ${item.name || ''}`
    );
  const locationTypeLabel = rawTypeName || (isTote ? 'Tote' : 'Location');
  const imageFallbackKind: 'item' | 'location' | 'tote' = isLocation
    ? isTote
      ? 'tote'
      : 'location'
    : 'item';

  const locationTrail = useMemo(() => {
    const locObj = item.location || item.parent;
    const locId = locObj?.id;
    if (locationAncestorMap) {
      return resolveLocationTrail(locId, locObj, locationAncestorMap);
    }
    return locObj?.name ? [{ id: locObj.id || '', name: locObj.name }] : [];
  }, [item.location, item.parent, locationAncestorMap]);

  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!onLongPressSelect || selectionMode) return;
    longPressTriggeredRef.current = false;
    startPosRef.current = { x: e.clientX, y: e.clientY };
    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(15);
        } catch {
          // Ignore vibration restriction
        }
      }
      onLongPressSelect(item.id);
    }, 450);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!startPosRef.current) return;
    const dx = Math.abs(e.clientX - startPosRef.current.x);
    const dy = Math.abs(e.clientY - startPosRef.current.y);
    if (dx > 10 || dy > 10) {
      clearLongPress();
    }
  };

  const handleClick = () => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    if (selectionMode && onToggleSelect) {
      onToggleSelect(item.id);
      return;
    }
    onSelect(item.id);
  };

  if (variant === 'grid') {
    return (
      <button
        type="button"
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={clearLongPress}
        onPointerCancel={clearLongPress}
        onPointerLeave={clearLongPress}
        onContextMenu={(e) => {
          if (onLongPressSelect) {
            e.preventDefault();
          }
        }}
        className={`group relative w-full text-left flex flex-col rounded-xl border overflow-hidden active:scale-[0.98] transition-all duration-150 focus-visible:outline-2 focus-visible:outline-amber-400 select-none ${
          isSelected
            ? isLocation
              ? 'bg-sky-500/12 border-sky-500/60'
              : 'bg-amber-500/12 border-amber-500/60'
            : isLocation
            ? 'bg-[#14171D] border-sky-500/20 hover:border-sky-400/50 hover:bg-[#181C24]'
            : 'bg-[#14171D] border-white/[0.07] hover:border-amber-500/40 hover:bg-[#181C24]'
        }`}
      >
        <div className="relative w-full aspect-square bg-[#1C2028] overflow-hidden">
          <HomeboxImage
            settings={settings}
            itemId={item.id}
            attachmentId={attachmentId}
            alt={item.name}
            borderless
            fallbackKind={imageFallbackKind}
            className="w-full h-full"
            iconSize={26}
          />
          {selectionMode && (
            <span
              aria-hidden="true"
              className={`absolute top-1.5 left-1.5 w-6 h-6 rounded-lg border flex items-center justify-center transition-colors shadow-md ${
                isSelected
                  ? isLocation
                    ? 'bg-sky-500 border-sky-500 text-[#0B0D10]'
                    : 'bg-amber-500 border-amber-500 text-[#0B0D10]'
                  : 'bg-[#0B0D10]/80 border-white/30 text-transparent'
              }`}
            >
              <Check size={14} strokeWidth={3} />
            </span>
          )}
          {isLocation && (
            <span className="absolute bottom-1.5 left-1.5 max-w-[calc(100%-0.75rem)] px-1.5 py-0.5 rounded-md bg-[#0B0D10]/85 backdrop-blur-sm border border-sky-500/35 text-sky-300 text-[10px] font-semibold inline-flex items-center gap-1 shadow-sm">
              {isTote ? (
                <Box size={10} className="shrink-0" />
              ) : (
                <Folder size={10} className="shrink-0" />
              )}
              <span className="truncate">{locationTypeLabel}</span>
            </span>
          )}
        </div>

        <div className="px-2 py-1.5 min-h-[38px] flex items-start">
          <h3 className="text-xs font-medium text-[#F3F5F8] leading-tight line-clamp-2 break-words">
            {item.name}
          </h3>
        </div>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={clearLongPress}
      onPointerCancel={clearLongPress}
      onPointerLeave={clearLongPress}
      onContextMenu={(e) => {
        if (onLongPressSelect) {
          e.preventDefault();
        }
      }}
      className={`group w-full text-left flex items-start gap-3.5 rounded-2xl border active:scale-[0.99] transition-all duration-150 focus-visible:outline-2 focus-visible:outline-amber-400 select-none ${
        isSelected
          ? isLocation
            ? 'bg-sky-500/12 border-sky-500/55'
            : 'bg-amber-500/12 border-amber-500/55'
          : isLocation
          ? 'bg-[#14171D] border-sky-500/20 hover:border-sky-400/50 hover:bg-[#181C24]'
          : 'bg-[#14171D] border-white/[0.07] hover:border-amber-500/40 hover:bg-[#181C24]'
      } ${compact ? 'p-3' : 'p-3.5'}`}
    >
      {selectionMode && (
        <span
          aria-hidden="true"
          className={`mt-1 w-6 h-6 rounded-lg border flex items-center justify-center shrink-0 transition-colors ${
            isSelected
              ? isLocation
                ? 'bg-sky-500 border-sky-500 text-[#0B0D10]'
                : 'bg-amber-500 border-amber-500 text-[#0B0D10]'
              : 'bg-[#0B0D10] border-white/25 text-transparent'
          }`}
        >
          <Check size={14} strokeWidth={3} />
        </span>
      )}

      <HomeboxImage
        settings={settings}
        itemId={item.id}
        attachmentId={attachmentId}
        alt={item.name}
        fallbackKind={imageFallbackKind}
        className={compact ? 'w-12 h-12 rounded-xl' : 'w-16 h-16 rounded-xl'}
        iconSize={compact ? 18 : 22}
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-[15px] font-semibold text-[#F3F5F8] leading-snug break-words">
            {item.name}
          </h3>
          {isLocation ? (
            <span
              className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/30 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              title={`Location type: ${locationTypeLabel}`}
            >
              {isTote ? (
                <Box size={11} className="shrink-0" />
              ) : (
                <Folder size={11} className="shrink-0" />
              )}
              <span>{locationTypeLabel}</span>
            </span>
          ) : (
            <span
              className="font-mono tabular-nums text-xs font-semibold px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/25 whitespace-nowrap shrink-0"
              title={`Quantity: ${item.quantity}`}
            >
              ×{item.quantity ?? 1}
            </span>
          )}
        </div>

        {/* Full Unwrapped Location Hierarchy (parent levels + container/tote) */}
        <div className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs leading-snug">
          {locationTrail.length > 0 ? (
            locationTrail.map((segment, idx) => {
              const isLeaf = idx === locationTrail.length - 1;
              return (
                <Fragment key={`${segment.id || segment.name}-${idx}`}>
                  {idx > 0 && (
                    <span aria-hidden="true" className="text-[#565E6E]">
                      ›
                    </span>
                  )}
                  <span
                    className={
                      isLeaf
                        ? 'text-[#E5E9F0] font-medium break-words'
                        : 'text-[#9AA2B1] break-words'
                    }
                  >
                    {segment.name}
                  </span>
                </Fragment>
              );
            })
          ) : (
            <span className="text-[#7D8596]">
              {isLocation ? 'Top-level location' : 'Unassigned'}
            </span>
          )}
        </div>

        {/* Secondary Metadata: Asset ID & Labels (quiet unboxed text with separators) */}
        {(item.assetId || labelNames.length > 0) && (
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#8E96A4]">
            {item.assetId && (
              <span className="font-mono tabular-nums shrink-0">#{item.assetId}</span>
            )}
            {item.assetId && labelNames.length > 0 && (
              <span aria-hidden="true" className="text-[#565E6E]">
                ·
              </span>
            )}
            {labelNames.length > 0 && (
              <span className="break-words">{labelNames.join(', ')}</span>
            )}
          </div>
        )}

        {!compact && item.description && (
          <p className="mt-1 text-xs text-[#7D8596] line-clamp-1">{item.description}</p>
        )}
      </div>

      {!selectionMode && (
        <ChevronRight
          size={18}
          className="mt-1 text-[#565E6E] group-hover:text-amber-400 transition-colors shrink-0"
        />
      )}
    </button>
  );
}
