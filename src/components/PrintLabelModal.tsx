import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Battery,
  Bluetooth,
  BluetoothConnected,
  CheckCircle2,
  Loader2,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { HomeboxSettings, PrintLabelPayload } from '../types/homebox';
import { niimbotPrinter, usePrinterState } from '../lib/niimbotPrinter';
import { useBackHandler } from '../hooks/useBackNavigation';
import { LabelPreviewCanvas } from './LabelPreviewCanvas';

interface PrintLabelModalProps {
  open: boolean;
  payload: PrintLabelPayload | null;
  settings: HomeboxSettings;
  onClose: () => void;
  onOpenPrinterSettings?: () => void;
}

export function PrintLabelModal({
  open,
  payload,
  settings,
  onClose,
  onOpenPrinterSettings,
}: PrintLabelModalProps) {
  const printerState = usePrinterState();
  const [copies, setCopies] = useState(settings.printer.defaultCopies || 1);
  const [customText, setCustomText] = useState(settings.printer.customText || '');
  const [localError, setLocalError] = useState<string | null>(null);
  const autoCloseTimerRef = useRef<number | null>(null);

  const clearAutoCloseTimer = useCallback(() => {
    if (autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
  }, []);

  // Reset modal state whenever opened for a payload
  useEffect(() => {
    clearAutoCloseTimer();
    if (open && payload) {
      setCopies(settings.printer.defaultCopies || 1);
      setCustomText(settings.printer.customText || '');
      setLocalError(null);
      niimbotPrinter.resetPrintStatus();
    }
  }, [
    open,
    payload?.id,
    payload?.kind,
    settings.printer.defaultCopies,
    settings.printer.customText,
    clearAutoCloseTimer,
  ]);

  useEffect(() => {
    return () => {
      clearAutoCloseTimer();
    };
  }, [clearAutoCloseTimer]);

  const isBusy =
    printerState.printState === 'connecting' ||
    printerState.printState === 'preparing' ||
    printerState.printState === 'sending' ||
    printerState.printState === 'printing';

  const handleClose = useCallback(() => {
    if (isBusy) return;
    clearAutoCloseTimer();
    niimbotPrinter.resetPrintStatus();
    onClose();
  }, [isBusy, clearAutoCloseTimer, onClose]);

  useBackHandler(open && Boolean(payload), handleClose);

  const handleConnect = async () => {
    setLocalError(null);
    try {
      await niimbotPrinter.connect();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to connect to printer.');
    }
  };

  const handlePrint = async () => {
    if (!payload || isBusy) return;
    clearAutoCloseTimer();
    setLocalError(null);

    try {
      await niimbotPrinter.printLabel({
        payload,
        printerSettings: settings.printer,
        serverUrl: settings.serverUrl,
        copies,
        customTextOverride: customText,
      });

      // Auto-close shortly after printing succeeds so user sees live confirmation
      autoCloseTimerRef.current = window.setTimeout(() => {
        autoCloseTimerRef.current = null;
        niimbotPrinter.resetPrintStatus();
        onClose();
      }, 950);
    } catch (err) {
      // Stay open with error details when printing fails
      setLocalError(err instanceof Error ? err.message : 'Label printing failed.');
    }
  };

  if (!open || !payload) return null;

  const isConnected = printerState.connectionState === 'connected';
  const isConnecting = printerState.connectionState === 'connecting';
  const isSuccess = printerState.printState === 'success';
  const isError = printerState.printState === 'error' || Boolean(localError);
  const errorDetail = printerState.errorMessage || localError || printerState.connectionError;

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) {
          handleClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="print-label-modal-title"
        className="w-full sm:max-w-md max-h-[92dvh] rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Drag handle affordance on mobile */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <div className="w-10 h-1 rounded-full bg-white/20" />
        </div>

        {/* Modal Header */}
        <div className="px-5 pt-3 sm:pt-5 pb-3.5 border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="print-label-modal-title"
              className="text-base font-bold text-[#F3F5F8] truncate"
            >
              Print {payload.kind === 'location' ? 'Location' : 'Item'} Label
            </h2>
            <p className="text-xs text-[#8E96A4] truncate mt-0.5">{payload.name}</p>
          </div>

          <button
            type="button"
            onClick={handleClose}
            disabled={isBusy}
            aria-label="Close print dialog"
            className="min-w-[44px] min-h-[44px] -mr-2 rounded-xl flex items-center justify-center text-[#9AA2B1] hover:text-white hover:bg-white/[0.06] disabled:opacity-40 shrink-0 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Printer Connection Status */}
          <div className="rounded-2xl bg-[#0B0D10] border border-white/[0.08] p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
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
                  <Loader2 size={17} className="animate-spin" />
                ) : isConnected ? (
                  <BluetoothConnected size={17} />
                ) : (
                  <Bluetooth size={17} />
                )}
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#F3F5F8] truncate">
                  {isConnected
                    ? printerState.deviceName || 'Niimbot Printer'
                    : isConnecting
                      ? 'Connecting via Bluetooth LE...'
                      : printerState.supported
                        ? 'Printer Not Connected'
                        : 'Web Bluetooth Unavailable'}
                </div>
                <div className="mt-0.5 flex items-center flex-wrap gap-x-1.5 text-[11px] text-[#8E96A4]">
                  <span className={isConnected ? 'text-emerald-400 font-medium' : ''}>
                    {isConnected
                      ? 'Connected'
                      : isConnecting
                        ? 'Pairing...'
                        : printerState.supported
                          ? 'Will connect when you tap Print'
                          : 'Use Chrome, Edge, or Bluefy'}
                  </span>
                  {isConnected && printerState.batteryPercent !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-0.5 font-mono tabular-nums">
                        <Battery size={12} />
                        {printerState.batteryPercent}%
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {!isConnected && printerState.supported && (
              <button
                type="button"
                onClick={() => void handleConnect()}
                disabled={isConnecting || isBusy}
                className="min-h-[40px] px-3 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.1] text-xs font-semibold text-[#F3F5F8] whitespace-nowrap shrink-0 disabled:opacity-50 transition-colors"
              >
                {isConnecting ? 'Pairing...' : 'Connect'}
              </button>
            )}
          </div>

          {/* Live Monochrome Thermal Label Preview */}
          <LabelPreviewCanvas
            payload={payload}
            printer={settings.printer}
            serverUrl={settings.serverUrl}
            customTextOverride={customText}
            dpiOverride={printerState.detectedDpi}
            maxPrintheadPx={printerState.detectedPrintheadPx}
            printDirection={printerState.detectedDirection}
            compact
          />

          {/* Copies Stepper */}
          <div className="rounded-2xl bg-[#0B0D10] border border-white/[0.08] px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[#F3F5F8]">Number of Labels</div>
              <div className="text-xs text-[#8E96A4]">
                Default: {settings.printer.defaultCopies}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setCopies((c) => Math.max(1, c - 1))}
                disabled={copies <= 1 || isBusy}
                aria-label="Decrease label count"
                className="w-11 h-11 rounded-xl bg-[#14171D] hover:bg-[#1C2028] border border-white/[0.1] flex items-center justify-center text-[#F3F5F8] disabled:opacity-40 transition-colors"
              >
                <Minus size={16} />
              </button>
              <span className="w-8 text-center font-mono tabular-nums text-base font-bold text-[#F3F5F8]">
                {copies}
              </span>
              <button
                type="button"
                onClick={() => setCopies((c) => Math.min(20, c + 1))}
                disabled={copies >= 20 || isBusy}
                aria-label="Increase label count"
                className="w-11 h-11 rounded-xl bg-[#14171D] hover:bg-[#1C2028] border border-white/[0.1] flex items-center justify-center text-[#F3F5F8] disabled:opacity-40 transition-colors"
              >
                <Plus size={16} />
              </button>
            </div>
          </div>

          {/* Per-Print Custom Text Override */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="print-custom-text-override"
                className="text-xs font-medium text-[#9AA2B1]"
              >
                Custom Text (Optional)
              </label>
              {customText.trim().length > 0 && !isBusy && (
                <button
                  type="button"
                  onClick={() => setCustomText('')}
                  className="text-xs font-medium text-[#9AA2B1] hover:text-amber-300"
                >
                  Clear
                </button>
              )}
            </div>
            <input
              id="print-custom-text-override"
              type="text"
              maxLength={120}
              disabled={isBusy}
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              placeholder="Optional note printed on this label"
              className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60 disabled:opacity-60"
            />
          </div>

          {/* Live Print Progress */}
          {isBusy && (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-amber-200 flex items-center gap-2 min-w-0">
                  <Loader2 size={14} className="animate-spin text-amber-400 shrink-0" />
                  <span className="truncate">{printerState.statusMessage}</span>
                </span>
                <span className="font-mono tabular-nums font-semibold text-amber-300 shrink-0">
                  {printerState.progressPercent}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#0B0D10] overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-transform duration-200 origin-left"
                  style={{
                    transform: `scaleX(${Math.max(0.05, printerState.progressPercent / 100)})`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Success Confirmation (auto-closes) */}
          {isSuccess && (
            <div className="rounded-2xl bg-emerald-500/15 border border-emerald-500/35 p-3.5 flex items-center gap-2.5 text-sm text-emerald-300 font-medium">
              <CheckCircle2 size={18} className="text-emerald-400 shrink-0" />
              <span>{printerState.statusMessage}</span>
            </div>
          )}

          {/* Detailed Error Banner (keeps dialog open) */}
          {isError && errorDetail && !isBusy && !isSuccess && (
            <div className="rounded-2xl bg-rose-500/15 border border-rose-500/35 p-3.5 flex items-start gap-2.5 text-xs text-rose-200 leading-relaxed">
              <AlertCircle size={17} className="text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0 space-y-1">
                <div className="font-semibold text-rose-300">Printing unsuccessful</div>
                <div className="break-words">{errorDetail}</div>
              </div>
            </div>
          )}
        </div>

        {/* Pinned Bottom Action Bar */}
        <div className="px-5 py-4 border-t border-white/[0.08] bg-[#101318] pb-[max(1rem,env(safe-area-inset-bottom))] flex items-center gap-2.5 shrink-0">
          {onOpenPrinterSettings && !isBusy && !isSuccess && (
            <button
              type="button"
              onClick={() => {
                handleClose();
                onOpenPrinterSettings();
              }}
              aria-label="Label & Printer Settings"
              className="min-w-[48px] min-h-[50px] px-3.5 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.09] text-[#CBD2DF] hover:text-white flex items-center justify-center shrink-0 transition-colors"
            >
              <SlidersHorizontal size={18} />
            </button>
          )}

          <button
            type="button"
            onClick={() => void handlePrint()}
            disabled={isBusy || isSuccess || !printerState.supported}
            className="flex-1 min-h-[50px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-55 transition-colors active:scale-[0.99]"
          >
            {isBusy ? (
              <>
                <Loader2 size={18} className="animate-spin" />
                <span>Printing...</span>
              </>
            ) : isSuccess ? (
              <>
                <CheckCircle2 size={18} />
                <span>Done</span>
              </>
            ) : isError ? (
              <>
                <RotateCcw size={17} />
                <span>Retry Print ({copies})</span>
              </>
            ) : (
              <>
                <Printer size={18} />
                <span>
                  {copies === 1 ? 'Print Label' : `Print ${copies} Labels`}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
