import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Battery,
  Bluetooth,
  BluetoothConnected,
  BluetoothOff,
  Check,
  CheckCircle2,
  Copy,
  LayoutGrid,
  Loader2,
  Minus,
  Plus,
  Printer,
  Ruler,
  SlidersHorizontal,
  Type,
} from 'lucide-react';
import type {
  HomeboxSettings,
  LabelLayoutStyle,
  LabelSizePreset,
  NiimbotModelId,
  PrinterBrand,
  PrinterLabelSettings,
  PrintLabelPayload,
} from '../types/homebox';
import {
  LABEL_LAYOUT_OPTIONS,
  LABEL_SIZE_PRESETS,
  NIIMBOT_MODEL_OPTIONS,
  PRINTER_BRAND_OPTIONS,
} from '../lib/storage';
import { niimbotPrinter, usePrinterState } from '../lib/niimbotPrinter';
import { useBackHandler } from '../hooks/useBackNavigation';
import { LabelPreviewCanvas } from './LabelPreviewCanvas';

interface PrinterSettingsViewProps {
  open: boolean;
  settings: HomeboxSettings;
  onSaveSettings: (next: HomeboxSettings) => void;
  onClose: () => void;
}

const SAMPLE_PREVIEW_PAYLOAD: PrintLabelPayload = {
  kind: 'item',
  id: '00000000-0000-4000-8000-000000000296',
  name: 'DeWalt 20V Cordless Drill',
  locationPath: 'Garage › Tool Shelf › Tote 4',
  assetId: '000-296',
};

const DENSITY_LEVELS = [
  { value: 1, label: '1', hint: 'Light' },
  { value: 2, label: '2', hint: 'Soft' },
  { value: 3, label: '3', hint: 'Balanced' },
  { value: 4, label: '4', hint: 'Dark' },
  { value: 5, label: '5', hint: 'Max' },
];

export function PrinterSettingsView({
  open,
  settings,
  onSaveSettings,
  onClose,
}: PrinterSettingsViewProps) {
  const printerState = usePrinterState();
  const [testPrinting, setTestPrinting] = useState(false);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  useBackHandler(open, onClose);

  const printer = settings.printer;

  const updatePrinter = (patch: Partial<PrinterLabelSettings>) => {
    onSaveSettings({
      ...settings,
      printer: {
        ...printer,
        ...patch,
      },
    });
  };

  const updateField = (key: keyof PrinterLabelSettings['fields'], value: boolean) => {
    const nextFields = { ...printer.fields, [key]: value };
    // Keep layout consistent if user enables QR while layout was text-only
    const nextLayout: LabelLayoutStyle =
      key === 'showQrCode' && value && printer.layout === 'text-only'
        ? 'qr-left'
        : printer.layout;
    onSaveSettings({
      ...settings,
      printer: {
        ...printer,
        layout: nextLayout,
        fields: nextFields,
      },
    });
  };

  const handleLayoutChange = (layout: LabelLayoutStyle) => {
    const nextFields =
      layout === 'text-only'
        ? { ...printer.fields, showQrCode: false }
        : { ...printer.fields, showQrCode: true };
    onSaveSettings({
      ...settings,
      printer: {
        ...printer,
        layout,
        fields: nextFields,
      },
    });
  };

  const handleConnectToggle = async () => {
    setTestError(null);
    setTestNotice(null);
    if (printerState.connectionState === 'connected') {
      await niimbotPrinter.disconnect();
      return;
    }
    try {
      await niimbotPrinter.connect();
    } catch {
      // Connection error is already stored in printerState.connectionError
    }
  };

  const handleTestPrint = async () => {
    setTestPrinting(true);
    setTestError(null);
    setTestNotice(null);
    try {
      await niimbotPrinter.printLabel({
        payload: SAMPLE_PREVIEW_PAYLOAD,
        printerSettings: printer,
        serverUrl: settings.serverUrl,
        copies: 1,
      });
      setTestNotice('Test label printed successfully.');
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Test print failed.');
    } finally {
      setTestPrinting(false);
    }
  };

  const selectedModelMeta = useMemo(
    () => NIIMBOT_MODEL_OPTIONS.find((m) => m.id === printer.model),
    [printer.model]
  );

  if (!open) return null;

  const isConnected = printerState.connectionState === 'connected';
  const isConnecting = printerState.connectionState === 'connecting';

  return (
    <div className="fixed inset-0 z-50 bg-[#0B0D10] overflow-y-auto">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-20 bg-[#0B0D10]/95 backdrop-blur-md border-b border-white/[0.08] pt-safe">
        <div className="max-w-xl mx-auto px-4 h-[54px] flex items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back to Settings"
            className="min-w-[44px] min-h-[44px] -ml-2 rounded-xl flex items-center justify-center text-[#9AA2B1] hover:text-white hover:bg-white/[0.06] shrink-0 transition-colors"
          >
            <ArrowLeft size={20} />
          </button>
          <div className="min-w-0">
            <h1 className="text-base font-bold text-[#F3F5F8] truncate">
              Printer &amp; Label Settings
            </h1>
          </div>
        </div>
      </header>

      <main className="max-w-xl mx-auto px-4 pt-4 pb-24 space-y-5">
        {/* Live Thermal Label Preview */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[#F3F5F8]">Live Label Preview</h2>
              <p className="mt-0.5 text-xs text-[#8E96A4]">
                Actual monochrome thermal output rendered for your configured size and fields.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleTestPrint()}
              disabled={testPrinting || !printerState.supported}
              className="min-h-[44px] px-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50 transition-colors"
            >
              {testPrinting ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <Printer size={15} />
              )}
              <span>{testPrinting ? 'Printing...' : 'Test Print'}</span>
            </button>
          </div>

          <LabelPreviewCanvas
            payload={SAMPLE_PREVIEW_PAYLOAD}
            printer={printer}
            serverUrl={settings.serverUrl}
            dpiOverride={printerState.detectedDpi}
            maxPrintheadPx={printerState.detectedPrintheadPx}
            printDirection={printerState.detectedDirection}
          />

          {testPrinting && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-[#CBD2DF]">
                <span className="truncate">{printerState.statusMessage}</span>
                <span className="font-mono tabular-nums text-amber-300 shrink-0">
                  {printerState.progressPercent}%
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-[#0B0D10] overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-transform duration-200 origin-left"
                  style={{
                    transform: `scaleX(${Math.max(0.05, printerState.progressPercent / 100)})`,
                  }}
                />
              </div>
            </div>
          )}

          {testNotice && !testPrinting && (
            <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/30 p-3 flex items-start gap-2 text-xs text-emerald-300">
              <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
              <span>{testNotice}</span>
            </div>
          )}

          {testError && !testPrinting && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 flex items-start gap-2 text-xs text-rose-200">
              <AlertCircle size={15} className="text-rose-400 shrink-0 mt-0.5" />
              <span>{testError}</span>
            </div>
          )}
        </section>

        {/* Bluetooth LE Printer Connection & Hardware */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
              <Printer size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#F3F5F8]">Bluetooth LE Printer</h3>
              <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                Pair directly with your thermal label maker over Bluetooth LE. Once connected,
                the printer stays ready across items and locations.
              </p>
            </div>
          </div>

          {!printerState.supported && (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3.5 flex items-start gap-2.5 text-xs text-amber-200 leading-relaxed">
              <AlertCircle size={16} className="text-amber-400 shrink-0 mt-0.5" />
              <span>
                Web Bluetooth is unavailable in this browser. For direct Bluetooth LE printing,
                open Homebox Pocket in Chrome or Edge (Android, Windows, macOS) or the Bluefy
                browser on iOS.
              </span>
            </div>
          )}

          {/* Live BLE Connection Status Box */}
          <div className="rounded-2xl bg-[#0B0D10] border border-white/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  isConnected
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : isConnecting
                      ? 'bg-amber-500/15 text-amber-400'
                      : 'bg-white/[0.05] text-[#8E96A4]'
                }`}
              >
                {isConnecting ? (
                  <Loader2 size={18} className="animate-spin" />
                ) : isConnected ? (
                  <BluetoothConnected size={18} />
                ) : (
                  <Bluetooth size={18} />
                )}
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#F3F5F8] truncate">
                  {isConnected
                    ? printerState.deviceName || 'Niimbot Printer'
                    : isConnecting
                      ? 'Connecting via Bluetooth LE...'
                      : 'No printer connected'}
                </div>
                <div className="mt-0.5 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-[#8E96A4]">
                  <span className={isConnected ? 'text-emerald-400 font-medium' : ''}>
                    {isConnected
                      ? 'Connected'
                      : isConnecting
                        ? 'Waiting for pairing'
                        : 'Disconnected'}
                  </span>
                  {isConnected && printerState.detectedModel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{printerState.detectedModel}</span>
                    </>
                  )}
                  {isConnected && printerState.batteryPercent !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Battery size={13} />
                        {printerState.batteryPercent}%
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleConnectToggle()}
              disabled={isConnecting || !printerState.supported}
              className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                isConnected
                  ? 'bg-[#1C2028] hover:bg-rose-500/15 border border-white/[0.1] hover:border-rose-500/40 text-[#E5E9F0] hover:text-rose-200'
                  : 'bg-amber-500 hover:bg-amber-400 text-[#0B0D10]'
              }`}
            >
              {isConnected ? <BluetoothOff size={15} /> : <Bluetooth size={15} />}
              <span>
                {isConnected ? 'Disconnect' : isConnecting ? 'Connecting...' : 'Connect'}
              </span>
            </button>
          </div>

          {printerState.connectionError && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 flex items-start gap-2 text-xs text-rose-200">
              <AlertCircle size={15} className="text-rose-400 shrink-0 mt-0.5" />
              <span>{printerState.connectionError}</span>
            </div>
          )}

          {/* Brand & Model */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="printer-brand-select"
                className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
              >
                Printer Brand
              </label>
              <select
                id="printer-brand-select"
                value={printer.brand}
                onChange={(e) => updatePrinter({ brand: e.target.value as PrinterBrand })}
                className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
              >
                {PRINTER_BRAND_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="printer-model-select"
                className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
              >
                Printer Model
              </label>
              <select
                id="printer-model-select"
                value={printer.model}
                onChange={(e) => updatePrinter({ model: e.target.value as NiimbotModelId })}
                className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
              >
                {NIIMBOT_MODEL_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedModelMeta && (
            <p className="text-xs text-[#7D8596]">{selectedModelMeta.note}</p>
          )}

          {/* Print Darkness / Density */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-medium text-[#9AA2B1]">Print Darkness</span>
              <span className="text-xs font-mono tabular-nums text-[#CBD2DF]">
                Level {printer.density} / 5
              </span>
            </div>
            <div className="grid grid-cols-5 gap-2">
              {DENSITY_LEVELS.map((lvl) => {
                const active = printer.density === lvl.value;
                return (
                  <button
                    key={lvl.value}
                    type="button"
                    onClick={() => updatePrinter({ density: lvl.value })}
                    className={`min-h-[48px] px-2 py-1.5 rounded-xl border text-center transition-colors ${
                      active
                        ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                        : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                    }`}
                  >
                    <div className="text-sm font-bold font-mono tabular-nums">{lvl.label}</div>
                    <div className="text-[10px] text-[#8E96A4] truncate">{lvl.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Label Size */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
              <Ruler size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#F3F5F8]">Label Size</h3>
              <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                Select the physical thermal label roll loaded in your Niimbot B1 or enter a
                custom size in millimeters.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {LABEL_SIZE_PRESETS.map((preset) => {
              const active = printer.labelSizePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    updatePrinter({
                      labelSizePreset: preset.id as LabelSizePreset,
                      ...(preset.id !== 'custom'
                        ? {
                            customWidthMm: preset.widthMm,
                            customHeightMm: preset.heightMm,
                          }
                        : {}),
                    })
                  }
                  className={`min-h-[58px] px-3 py-2 rounded-xl border text-left transition-colors ${
                    active
                      ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                      : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                  }`}
                >
                  <div className="text-sm font-semibold font-mono tabular-nums whitespace-nowrap">
                    {preset.label}
                  </div>
                  <div className="text-[11px] text-[#8E96A4] mt-0.5 truncate">
                    {preset.note}
                  </div>
                </button>
              );
            })}
          </div>

          {printer.labelSizePreset === 'custom' && (
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <label
                  htmlFor="custom-label-width"
                  className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
                >
                  Width (mm)
                </label>
                <input
                  id="custom-label-width"
                  type="number"
                  min={12}
                  max={80}
                  value={printer.customWidthMm}
                  onChange={(e) =>
                    updatePrinter({
                      customWidthMm: Math.max(12, Math.min(80, Number(e.target.value) || 50)),
                    })
                  }
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] font-mono tabular-nums text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                />
              </div>
              <div>
                <label
                  htmlFor="custom-label-height"
                  className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
                >
                  Height (mm)
                </label>
                <input
                  id="custom-label-height"
                  type="number"
                  min={12}
                  max={120}
                  value={printer.customHeightMm}
                  onChange={(e) =>
                    updatePrinter({
                      customHeightMm: Math.max(12, Math.min(120, Number(e.target.value) || 30)),
                    })
                  }
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] font-mono tabular-nums text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                />
              </div>
            </div>
          )}
        </section>

        {/* Layout Arrangement */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
              <LayoutGrid size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#F3F5F8]">Label Layout</h3>
              <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                Choose how the QR code and text details are arranged on each printed label.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {LABEL_LAYOUT_OPTIONS.map((opt) => {
              const active = printer.layout === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleLayoutChange(opt.id)}
                  className={`min-h-[62px] px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                    active
                      ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                      : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                  }`}
                >
                  <div className="text-sm font-semibold">{opt.label}</div>
                  <div className="text-[11px] text-[#8E96A4] mt-0.5">{opt.note}</div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Fields to Include & Custom Text */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
              <SlidersHorizontal size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#F3F5F8]">Label Content</h3>
              <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                Toggle which details appear on every item or location label.
              </p>
            </div>
          </div>

          <div className="divide-y divide-white/[0.06] rounded-2xl bg-[#0B0D10] border border-white/[0.08] overflow-hidden">
            {[
              {
                key: 'showQrCode' as const,
                title: 'QR Code',
                desc: 'Encodes full Homebox item or location URL',
                checked: printer.fields.showQrCode && printer.layout !== 'text-only',
              },
              {
                key: 'showName' as const,
                title: 'Item / Location Name',
                desc: 'Primary bold title at the top of the text block',
                checked: printer.fields.showName,
              },
              {
                key: 'showLocation' as const,
                title: 'Location Path',
                desc: 'Item storage path or parent location hierarchy',
                checked: printer.fields.showLocation,
              },
              {
                key: 'showAssetId' as const,
                title: 'Asset ID',
                desc: 'Monospace asset tag when assigned (e.g., 000-296)',
                checked: printer.fields.showAssetId,
              },
            ].map((row) => (
              <button
                key={row.key}
                type="button"
                role="switch"
                aria-checked={row.checked}
                onClick={() => updateField(row.key, !row.checked)}
                className="w-full min-h-[58px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[#F3F5F8]">{row.title}</div>
                  <div className="text-xs text-[#8E96A4] mt-0.5">{row.desc}</div>
                </div>
                <span
                  className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 border transition-colors ${
                    row.checked
                      ? 'bg-amber-500 border-amber-500 text-[#0B0D10]'
                      : 'bg-[#14171D] border-white/20 text-transparent'
                  }`}
                >
                  <Check size={14} strokeWidth={3} />
                </span>
              </button>
            ))}
          </div>

          {/* Optional Custom User-Defined Text */}
          <div className="pt-1 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="label-custom-text"
                className="text-xs font-medium text-[#9AA2B1] flex items-center gap-1.5"
              >
                <Type size={13} className="text-amber-400" />
                <span>Custom Label Text (Optional)</span>
              </label>
              {printer.customText.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => updatePrinter({ customText: '' })}
                  className="text-xs font-medium text-[#9AA2B1] hover:text-amber-300"
                >
                  Clear
                </button>
              )}
            </div>
            <input
              id="label-custom-text"
              type="text"
              maxLength={120}
              value={printer.customText}
              onChange={(e) => updatePrinter({ customText: e.target.value })}
              placeholder="e.g., Property of Anderson Family · Return if found"
              className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
            />
            <p className="text-[11px] text-[#7D8596]">
              Shown at the bottom of every printed label by default. Can also be overridden per
              print in the Print pop-up.
            </p>
          </div>
        </section>

        {/* Default Copies */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
                <Copy size={20} />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#F3F5F8]">Default Label Copies</h3>
                <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                  How many identical labels to pre-fill whenever you open the Print pop-up.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  updatePrinter({ defaultCopies: Math.max(1, printer.defaultCopies - 1) })
                }
                disabled={printer.defaultCopies <= 1}
                aria-label="Decrease default copies"
                className="w-11 h-11 rounded-xl bg-[#0B0D10] hover:bg-[#1C2028] border border-white/[0.1] flex items-center justify-center text-[#F3F5F8] disabled:opacity-40 transition-colors"
              >
                <Minus size={16} />
              </button>
              <span className="w-8 text-center font-mono tabular-nums text-base font-bold text-[#F3F5F8]">
                {printer.defaultCopies}
              </span>
              <button
                type="button"
                onClick={() =>
                  updatePrinter({ defaultCopies: Math.min(20, printer.defaultCopies + 1) })
                }
                disabled={printer.defaultCopies >= 20}
                aria-label="Increase default copies"
                className="w-11 h-11 rounded-xl bg-[#0B0D10] hover:bg-[#1C2028] border border-white/[0.1] flex items-center justify-center text-[#F3F5F8] disabled:opacity-40 transition-colors"
              >
                <Plus size={16} />
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
