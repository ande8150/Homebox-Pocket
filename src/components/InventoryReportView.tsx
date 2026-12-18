import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  FolderTree,
  Loader2,
  RotateCcw,
  Tag,
  X,
} from 'lucide-react';
import type {
  HomeboxLabelTreeNode,
  HomeboxLocationTreeNode,
  HomeboxSettings,
} from '../types/homebox';
import { useBackHandler } from '../hooks/useBackNavigation';
import {
  collectDescendantLocationIds,
  findLocationTreeNode,
  flattenLabelTree,
  formatLocationPathLabel,
  isToteLocationNode,
} from '../lib/treeUtils';
import { fetchInventoryReportData } from '../lib/homeboxApi';
import {
  generateInventoryCsv,
  generateInventoryPdf,
  triggerBlobDownload,
  type ReportFilterSummary,
  type ReportProgressUpdate,
} from '../lib/reportGenerator';

interface InventoryReportViewProps {
  open: boolean;
  settings: HomeboxSettings;
  locationTree: HomeboxLocationTreeNode[];
  locationAncestorMap: Map<string, HomeboxLocationTreeNode[]>;
  labelTree: HomeboxLabelTreeNode[];
  onClose: () => void;
}

interface FlatLocationOption {
  id: string;
  name: string;
  depth: number;
  isTote: boolean;
}

function flattenLocationOptions(
  nodes: HomeboxLocationTreeNode[],
  depth = 0
): FlatLocationOption[] {
  const out: FlatLocationOption[] = [];
  const sorted = [...nodes].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  );
  for (const node of sorted) {
    out.push({
      id: node.id,
      name: node.name,
      depth,
      isTote: isToteLocationNode(node),
    });
    if (node.children && node.children.length > 0) {
      out.push(...flattenLocationOptions(node.children, depth + 1));
    }
  }
  return out;
}

export function InventoryReportView({
  open,
  settings,
  locationTree,
  locationAncestorMap,
  labelTree,
  onClose,
}: InventoryReportViewProps) {
  const [selectedLocationId, setSelectedLocationId] = useState('');
  const [selectedLabelId, setSelectedLabelId] = useState('');

  // Live scope summary preview
  const [previewSummary, setPreviewSummary] = useState<{
    itemCount: number;
    locationCount: number;
    totalQuantity: number;
  } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Active export state
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'pdf' | null>(null);
  const [progress, setProgress] = useState<ReportProgressUpdate | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const handleClose = useCallback(() => {
    if (exportAbortRef.current) {
      exportAbortRef.current.abort();
      exportAbortRef.current = null;
    }
    onClose();
  }, [onClose]);

  useBackHandler(open, handleClose);

  const locationOptions = useMemo(
    () => flattenLocationOptions(locationTree),
    [locationTree]
  );

  const labelOptions = useMemo(() => flattenLabelTree(labelTree), [labelTree]);

  // Compute selected location + all nested descendant IDs
  const scopedLocationIds = useMemo(() => {
    if (!selectedLocationId) return undefined;
    const node = findLocationTreeNode(locationTree, selectedLocationId);
    if (!node) return [selectedLocationId];
    return collectDescendantLocationIds(node);
  }, [locationTree, selectedLocationId]);

  const filterSummary = useMemo<ReportFilterSummary>(() => {
    const out: ReportFilterSummary = {};
    if (selectedLocationId) {
      const node = findLocationTreeNode(locationTree, selectedLocationId);
      out.locationName = formatLocationPathLabel(
        selectedLocationId,
        node?.name || 'Location',
        locationAncestorMap
      );
    }
    if (selectedLabelId) {
      const lbl = labelOptions.find((l) => l.id === selectedLabelId);
      if (lbl) out.labelName = lbl.name;
    }
    return out;
  }, [
    selectedLocationId,
    selectedLabelId,
    locationTree,
    locationAncestorMap,
    labelOptions,
  ]);

  // Fetch fast scope counts whenever page opens or filters change
  useEffect(() => {
    if (!open) return;
    if (!settings.serverUrl.trim() || !settings.apiToken.trim()) {
      setPreviewSummary(null);
      return;
    }

    const controller = new AbortController();
    setLoadingPreview(true);
    setPreviewError(null);

    void fetchInventoryReportData(
      settings,
      {
        locationIds: scopedLocationIds,
        labelId: selectedLabelId || undefined,
        includeDetails: false,
      },
      controller.signal
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        setPreviewSummary(res.summary);
        setLoadingPreview(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setPreviewError(
          err instanceof Error ? err.message : 'Unable to preview matching inventory.'
        );
        setPreviewSummary(null);
        setLoadingPreview(false);
      });

    return () => {
      controller.abort();
    };
  }, [open, settings, scopedLocationIds, selectedLabelId]);

  // Clear previous messages when filters change
  useEffect(() => {
    setExportSuccess(null);
    setExportError(null);
  }, [selectedLocationId, selectedLabelId]);

  // Cancel any in-flight export if page closes
  useEffect(() => {
    if (!open && exportAbortRef.current) {
      exportAbortRef.current.abort();
      exportAbortRef.current = null;
      setExportingFormat(null);
      setProgress(null);
    }
  }, [open]);

  if (!open) return null;

  const hasActiveFilters = Boolean(selectedLocationId || selectedLabelId);
  const isExporting = exportingFormat !== null;

  const handleResetFilters = () => {
    setSelectedLocationId('');
    setSelectedLabelId('');
  };

  const handleCancelExport = () => {
    if (exportAbortRef.current) {
      exportAbortRef.current.abort();
      exportAbortRef.current = null;
    }
    setExportingFormat(null);
    setProgress(null);
    setExportError('Report generation cancelled.');
  };

  const handleExportCsv = async () => {
    if (isExporting) return;
    const controller = new AbortController();
    exportAbortRef.current = controller;

    setExportingFormat('csv');
    setExportSuccess(null);
    setExportError(null);
    setProgress({ stage: 'Fetching full item and location records from Homebox...' });

    try {
      const data = await fetchInventoryReportData(
        settings,
        {
          locationIds: scopedLocationIds,
          labelId: selectedLabelId || undefined,
          includeDetails: true,
          includeLocationDetails: true,
        },
        controller.signal
      );

      if (controller.signal.aborted) return;

      if (data.items.length === 0 && data.locations.length === 0) {
        setExportError('No items or locations matched the selected filters.');
        return;
      }

      setProgress({ stage: 'Building CSV spreadsheet...' });
      const result = generateInventoryCsv({
        items: data.items,
        locations: data.locations,
        locationAncestorMap,
        filterSummary,
      });

      triggerBlobDownload(result.blob, result.filename);
      setExportSuccess(
        `Downloaded ${result.filename} (${data.items.length} ${
          data.items.length === 1 ? 'item' : 'items'
        } and ${data.locations.length} ${
          data.locations.length === 1 ? 'location' : 'locations'
        }, ${result.columnCount} fields).`
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setExportError(
        err instanceof Error ? err.message : 'Unable to generate CSV report.'
      );
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
      }
      setExportingFormat(null);
      setProgress(null);
    }
  };

  const handleExportPdf = async () => {
    if (isExporting) return;
    const controller = new AbortController();
    exportAbortRef.current = controller;

    setExportingFormat('pdf');
    setExportSuccess(null);
    setExportError(null);
    setProgress({ stage: 'Fetching full item details from Homebox...' });

    try {
      const data = await fetchInventoryReportData(
        settings,
        {
          locationIds: scopedLocationIds,
          labelId: selectedLabelId || undefined,
          includeDetails: true,
          includeLocationDetails: false,
        },
        controller.signal
      );

      if (controller.signal.aborted) return;

      if (data.items.length === 0) {
        setExportError('No items matched the selected filters for the PDF catalog.');
        return;
      }

      const result = await generateInventoryPdf({
        items: data.items,
        locations: data.locations,
        settings,
        locationAncestorMap,
        filterSummary,
        onProgress: (update) => {
          if (!controller.signal.aborted) {
            setProgress(update);
          }
        },
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      triggerBlobDownload(result.blob, result.filename);
      setExportSuccess(
        `Downloaded ${result.filename} (${result.itemCount} ${
          result.itemCount === 1 ? 'item' : 'items'
        } across ${result.locationGroupCount} ${
          result.locationGroupCount === 1 ? 'location' : 'locations'
        }, ${result.pageCount} ${result.pageCount === 1 ? 'page' : 'pages'}).`
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setExportError(
        err instanceof Error ? err.message : 'Unable to generate PDF catalog.'
      );
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
      }
      setExportingFormat(null);
      setProgress(null);
    }
  };

  const progressPct =
    progress?.total && progress.total > 0 && typeof progress.completed === 'number'
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : null;

  const canExportCsv =
    !isExporting &&
    !loadingPreview &&
    previewSummary !== null &&
    (previewSummary.itemCount > 0 || previewSummary.locationCount > 0);

  const canExportPdf =
    !isExporting &&
    !loadingPreview &&
    previewSummary !== null &&
    previewSummary.itemCount > 0;

  return (
    <div className="fixed inset-0 z-50 bg-[#0B0D10] overflow-y-auto">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-10 bg-[#0B0D10]/95 backdrop-blur-md border-b border-white/[0.08]">
        <div className="max-w-3xl mx-auto px-4 h-16 flex items-center gap-3">
          <button
            type="button"
            onClick={handleClose}
            aria-label="Back to Settings"
            className="w-11 h-11 -ml-1.5 rounded-xl flex items-center justify-center text-[#CBD2DF] hover:text-[#F3F5F8] hover:bg-white/[0.06] transition-colors shrink-0"
          >
            <ArrowLeft size={21} />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-base sm:text-lg font-bold text-[#F3F5F8] truncate">
              Inventory Report Generator
            </h1>
            <p className="text-xs text-[#8E96A4] truncate">
              Filter your inventory and export a CSV spreadsheet or card-based PDF catalog
            </p>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 pt-5 pb-24 space-y-5">
        {/* Step 1: Filter Scope */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
                <Filter size={19} />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-[#F3F5F8]">Report Scope</h2>
                <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                  Export your entire inventory, or narrow it down to a specific location, tote, or
                  tag before generating a report.
                </p>
              </div>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                disabled={isExporting}
                className="min-h-[38px] px-3 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.08] text-xs font-medium text-[#CBD2DF] flex items-center gap-1.5 shrink-0 disabled:opacity-50 transition-colors"
              >
                <RotateCcw size={13} />
                <span>Reset</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {/* Location / Tote Filter */}
            <div className="space-y-1.5">
              <label
                htmlFor="report-location-filter"
                className="flex items-center gap-1.5 text-xs font-semibold text-[#CBD2DF]"
              >
                <FolderTree size={14} className="text-amber-400" />
                <span>Location or Tote</span>
              </label>
              <select
                id="report-location-filter"
                value={selectedLocationId}
                onChange={(e) => setSelectedLocationId(e.target.value)}
                disabled={isExporting}
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.1] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60 disabled:opacity-60"
              >
                <option value="">All Locations &amp; Totes</option>
                {locationOptions.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {`${'\u2014 '.repeat(loc.depth)}${loc.name}${loc.isTote ? ' (Tote)' : ''}`}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[#7D8596]">
                Selecting a location automatically includes all nested sub-locations and totes.
              </p>
            </div>

            {/* Tag Filter */}
            <div className="space-y-1.5">
              <label
                htmlFor="report-tag-filter"
                className="flex items-center gap-1.5 text-xs font-semibold text-[#CBD2DF]"
              >
                <Tag size={14} className="text-amber-400" />
                <span>Tag</span>
              </label>
              <select
                id="report-tag-filter"
                value={selectedLabelId}
                onChange={(e) => setSelectedLabelId(e.target.value)}
                disabled={isExporting}
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.1] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60 disabled:opacity-60"
              >
                <option value="">All Tags</option>
                {labelOptions.map((lbl) => (
                  <option key={lbl.id} value={lbl.id}>
                    {`${'\u2014 '.repeat(lbl.depth)}${lbl.name}`}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[#7D8596]">
                Combine with a location to export only tagged items inside that area.
              </p>
            </div>
          </div>

          {/* Quiet Live Preview Summary Strip */}
          <div className="pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs">
            {loadingPreview ? (
              <span className="inline-flex items-center gap-2 text-[#8E96A4]">
                <Loader2 size={14} className="animate-spin text-amber-400" />
                <span>Calculating matching inventory...</span>
              </span>
            ) : previewError ? (
              <span className="inline-flex items-center gap-2 text-rose-300">
                <AlertCircle size={14} className="text-rose-400 shrink-0" />
                <span>{previewError}</span>
              </span>
            ) : previewSummary ? (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[#CBD2DF] tabular-nums">
                <span className="text-[#8E96A4]">Matching scope:</span>
                <span className="font-semibold text-[#F3F5F8]">
                  {previewSummary.itemCount}{' '}
                  {previewSummary.itemCount === 1 ? 'item' : 'items'}
                </span>
                <span className="text-[#565E6E]">·</span>
                <span className="font-semibold text-[#F3F5F8]">
                  {previewSummary.locationCount}{' '}
                  {previewSummary.locationCount === 1 ? 'location' : 'locations'}
                </span>
                <span className="text-[#565E6E]">·</span>
                <span className="text-[#9AA2B1]">
                  {previewSummary.totalQuantity}{' '}
                  {previewSummary.totalQuantity === 1 ? 'total unit' : 'total units'}
                </span>
              </div>
            ) : (
              <span className="text-[#8E96A4]">
                Sign in to Homebox in Settings to generate reports.
              </span>
            )}
          </div>
        </section>

        {/* Active Export Progress */}
        {isExporting && progress && (
          <section className="rounded-3xl bg-[#14171D] border border-amber-500/30 p-5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Loader2 size={18} className="animate-spin text-amber-400 shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#F3F5F8] truncate">
                    {progress.stage}
                  </p>
                  {progress.total && typeof progress.completed === 'number' ? (
                    <p className="text-xs text-[#8E96A4] tabular-nums">
                      {progress.completed} of {progress.total} ({progressPct}%)
                    </p>
                  ) : (
                    <p className="text-xs text-[#8E96A4]">
                      Please keep this page open until the download begins.
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCancelExport}
                className="min-h-[38px] px-3 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.09] text-xs font-medium text-[#CBD2DF] flex items-center gap-1.5 shrink-0 transition-colors"
              >
                <X size={14} />
                <span>Cancel</span>
              </button>
            </div>

            <div className="h-1.5 w-full rounded-full bg-white/[0.07] overflow-hidden">
              {progressPct !== null ? (
                <div
                  className="h-full bg-amber-500 transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              ) : (
                <div className="h-full w-1/3 bg-amber-500/80 animate-pulse rounded-full" />
              )}
            </div>
          </section>
        )}

        {/* Export Feedback Banners */}
        {exportSuccess && !isExporting && (
          <div className="rounded-2xl bg-emerald-500/10 border border-emerald-500/30 p-4 flex items-start gap-2.5 text-xs sm:text-sm text-emerald-200">
            <CheckCircle2 size={18} className="text-emerald-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{exportSuccess}</span>
          </div>
        )}

        {exportError && !isExporting && (
          <div className="rounded-2xl bg-rose-500/15 border border-rose-500/30 p-4 flex items-start gap-2.5 text-xs sm:text-sm text-rose-200">
            <AlertCircle size={18} className="text-rose-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{exportError}</span>
          </div>
        )}

        {/* Step 2: Export Format Options */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Option 1: CSV Export */}
          <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-start gap-3.5">
                <div className="w-11 h-11 rounded-2xl bg-[#1C2028] border border-white/[0.09] flex items-center justify-center text-emerald-400 shrink-0">
                  <FileSpreadsheet size={22} />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-[#F3F5F8]">
                    Complete Data (CSV)
                  </h2>
                  <p className="mt-1 text-xs text-[#8E96A4] leading-relaxed">
                    Spreadsheet export containing all matching items and locations with every
                    available Homebox API field.
                  </p>
                </div>
              </div>

              <ul className="space-y-2 pt-1 text-xs text-[#CBD2DF]">
                <li className="flex items-start gap-2">
                  <Check size={14} className="text-emerald-400 shrink-0 mt-0.5" />
                  <span>Includes both items and locations/totes with full hierarchy paths</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check size={14} className="text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    All standard fields (purchase, warranty, serial, notes, tags) plus custom
                    fields
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <Check size={14} className="text-emerald-400 shrink-0 mt-0.5" />
                  <span>No images included — opens cleanly in Excel, Google Sheets &amp; Numbers</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!canExportCsv}
              className="w-full min-h-[48px] px-4 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.1] text-[#F3F5F8] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            >
              {exportingFormat === 'csv' ? (
                <>
                  <Loader2 size={17} className="animate-spin text-amber-400" />
                  <span>Generating CSV...</span>
                </>
              ) : (
                <>
                  <Download size={17} className="text-emerald-400" />
                  <span>Export CSV Report</span>
                </>
              )}
            </button>
          </section>

          {/* Option 2: Card-Based PDF Export */}
          <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-start gap-3.5">
                <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
                  <FileText size={22} />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-[#F3F5F8]">
                    Visual Catalog (PDF)
                  </h2>
                  <p className="mt-1 text-xs text-[#8E96A4] leading-relaxed">
                    Printable catalog showing each item as an individual card, grouped by location
                    with photos and populated details.
                  </p>
                </div>
              </div>

              <ul className="space-y-2 pt-1 text-xs text-[#CBD2DF]">
                <li className="flex items-start gap-2">
                  <Check size={14} className="text-amber-400 shrink-0 mt-0.5" />
                  <span>Grouped by full location path with item cards (non-tabular layout)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check size={14} className="text-amber-400 shrink-0 mt-0.5" />
                  <span>Embeds primary &amp; additional item photos right inside each card</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check size={14} className="text-amber-400 shrink-0 mt-0.5" />
                  <span>Automatically displays only fields that contain information</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={handleExportPdf}
              disabled={!canExportPdf}
              className="w-full min-h-[48px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            >
              {exportingFormat === 'pdf' ? (
                <>
                  <Loader2 size={17} className="animate-spin" />
                  <span>Generating PDF...</span>
                </>
              ) : (
                <>
                  <Download size={17} />
                  <span>Export PDF Catalog</span>
                </>
              )}
            </button>
          </section>
        </div>
      </main>
    </div>
  );
}
