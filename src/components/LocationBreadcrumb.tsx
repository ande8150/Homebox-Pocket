import { ChevronRight, MapPin } from 'lucide-react';
import type { HomeboxLocationRef, HomeboxLocationTreeNode } from '../types/homebox';

interface LocationBreadcrumbProps {
  /** Full ancestor chain [Root, ..., Parent, Current] */
  trail: HomeboxLocationRef[];
  /** Whether the final segment is also clickable (true on Item Detail, false on Location view where you're already in it) */
  lastClickable?: boolean;
  /** Wrap breadcrumb segments across lines so the entire trail stays visible without horizontal clipping */
  wrap?: boolean;
  /** Render the final location segment slightly larger and bolder so it acts as the page title */
  prominentLast?: boolean;
  onSelectLocation: (locationId: string) => void;
  /** Optional root link (e.g. "All Locations") shown before ancestors on Location views */
  onSelectRoot?: () => void;
}

export function LocationBreadcrumb({
  trail,
  lastClickable = true,
  wrap = false,
  prominentLast = false,
  onSelectLocation,
  onSelectRoot,
}: LocationBreadcrumbProps) {
  if (trail.length === 0 && !onSelectRoot) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-[#8E96A4] py-1">
        <MapPin size={13} className="text-[#6B7280] shrink-0" />
        <span>Unassigned location</span>
      </div>
    );
  }

  return (
    <nav
      aria-label="Location hierarchy"
      className={
        wrap
          ? 'flex flex-wrap items-center gap-x-0.5 gap-y-0.5 -mx-1.5 px-0.5'
          : 'flex items-center gap-0.5 overflow-x-auto no-scrollbar -mx-1 px-1'
      }
    >
      {onSelectRoot && (
        <>
          <button
            type="button"
            onClick={onSelectRoot}
            className={`${
              wrap ? 'min-h-[32px] px-1.5 py-0.5' : 'min-h-[38px] px-2'
            } rounded-lg text-xs font-medium text-[#9AA2B1] hover:text-amber-300 hover:bg-white/[0.05] whitespace-nowrap shrink-0 transition-colors`}
          >
            All Locations
          </button>
          {trail.length > 0 && (
            <ChevronRight size={13} className="text-[#565E6E] shrink-0" aria-hidden="true" />
          )}
        </>
      )}

      {trail.map((node, index) => {
        const isLast = index === trail.length - 1;
        const clickable = !isLast || lastClickable;

        return (
          <div
            key={node.id}
            className={`flex items-center gap-0.5 ${
              wrap ? 'min-w-0 max-w-full' : 'shrink-0'
            }`}
          >
            {index > 0 && (
              <ChevronRight size={13} className="text-[#565E6E] shrink-0" aria-hidden="true" />
            )}

            {clickable ? (
              <button
                type="button"
                onClick={() => onSelectLocation(node.id)}
                className={`${
                  wrap
                    ? 'min-h-[32px] px-1.5 py-0.5 text-left break-words'
                    : 'min-h-[38px] px-2 whitespace-nowrap'
                } rounded-lg text-xs transition-colors ${
                  isLast
                    ? 'font-semibold text-amber-300 hover:bg-amber-500/10'
                    : 'font-medium text-[#B8C0CE] hover:text-amber-300 hover:bg-white/[0.05]'
                }`}
              >
                {node.name}
              </button>
            ) : prominentLast ? (
              <h2
                className={`px-1.5 py-0.5 text-base sm:text-lg font-bold text-[#F3F5F8] leading-snug tracking-tight ${
                  wrap ? 'break-words' : 'whitespace-nowrap'
                }`}
              >
                {node.name}
              </h2>
            ) : (
              <span
                className={`${
                  wrap ? 'min-h-[32px] px-1.5 py-0.5 break-words' : 'min-h-[38px] px-2 whitespace-nowrap'
                } flex items-center text-xs font-semibold text-[#F3F5F8]`}
              >
                {node.name}
              </span>
            )}
          </div>
        );
      })}
    </nav>
  );
}

export function resolveLocationTrail(
  locationId: string | undefined | null,
  fallbackLocation: HomeboxLocationRef | null | undefined,
  ancestorMap: Map<string, HomeboxLocationTreeNode[]>
): HomeboxLocationRef[] {
  if (locationId && ancestorMap.has(locationId)) {
    return ancestorMap.get(locationId)!;
  }
  if (fallbackLocation?.id) {
    if (ancestorMap.has(fallbackLocation.id)) {
      return ancestorMap.get(fallbackLocation.id)!;
    }
    return [fallbackLocation];
  }
  return [];
}
