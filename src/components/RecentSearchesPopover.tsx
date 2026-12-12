import { Clock, X } from 'lucide-react';

interface RecentSearchesPopoverProps {
  open: boolean;
  searches: string[];
  onSelect: (term: string) => void;
  onRemove: (term: string) => void;
  onClearAll: () => void;
}

export function RecentSearchesPopover({
  open,
  searches,
  onSelect,
  onRemove,
  onClearAll,
}: RecentSearchesPopoverProps) {
  if (!open || searches.length === 0) return null;

  return (
    <div
      role="listbox"
      aria-label="Recent searches"
      className="absolute left-0 right-0 bottom-full mb-2 z-40 rounded-2xl bg-[#14171D]/98 backdrop-blur-md border border-white/[0.12] shadow-2xl overflow-hidden"
    >
      <div className="px-3.5 py-2 flex items-center justify-between border-b border-white/[0.06]">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8E96A4]">
          Recent Searches
        </span>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClearAll}
          className="text-[11px] font-medium text-[#9AA2B1] hover:text-amber-300 px-1.5 py-0.5 rounded-md transition-colors"
        >
          Clear
        </button>
      </div>

      <div className="divide-y divide-white/[0.05]">
        {searches.map((term) => (
          <div
            key={term}
            className="flex items-center gap-1 hover:bg-white/[0.05] transition-colors"
          >
            <button
              type="button"
              role="option"
              aria-selected="false"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelect(term)}
              className="flex-1 min-h-[42px] px-3.5 py-2 flex items-center gap-2.5 text-left min-w-0"
            >
              <Clock size={14} className="text-amber-400/80 shrink-0" />
              <span className="text-sm text-[#E5E9F0] truncate">{term}</span>
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onRemove(term)}
              aria-label={`Remove "${term}" from recent searches`}
              className="min-w-[38px] min-h-[38px] mr-1 rounded-lg flex items-center justify-center text-[#6B7280] hover:text-white hover:bg-white/[0.06] shrink-0"
            >
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
