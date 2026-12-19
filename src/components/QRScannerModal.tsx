import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import {
  AlertCircle,
  Camera,
  Check,
  Loader2,
  Minus,
  Plus,
  QrCode,
  Search,
  SwitchCamera,
  X,
  Zap,
  ZapOff,
} from 'lucide-react';
import type { HomeboxSettings } from '../types/homebox';
import {
  extractAssetIdFromScannedCode,
  resolveScannedCode,
} from '../lib/homeboxApi';
import { useBackHandler } from '../hooks/useBackNavigation';

interface QRScannerModalProps {
  open: boolean;
  mode?: 'lookup' | 'capture-asset-id' | 'select-location';
  settings?: HomeboxSettings;
  blockedLocationIds?: Set<string>;
  onClose: () => void;
  onItemFound?: (itemId: string) => void;
  onLocationFound?: (locationId: string) => void;
  onLocationScanned?: (locationId: string, locationName?: string) => void;
  onAssetIdScanned?: (assetId: string, rawCode: string) => void;
}

interface CameraOption {
  id: string;
  label: string;
  isRear: boolean;
}

interface ZoomCapabilities {
  supported: boolean;
  min: number;
  max: number;
  step: number;
}

const DEFAULT_ZOOM_TARGET = 2.0;
const ZOOM_PRESETS = [1, 2, 3];
const INITIAL_ZOOM_CAPS: ZoomCapabilities = {
  supported: false,
  min: 1,
  max: 1,
  step: 0.1,
};

function clampAndSnapZoom(
  target: number,
  min: number,
  max: number,
  step: number
): number {
  const clamped = Math.min(max, Math.max(min, target));
  const safeStep = step > 0 && Number.isFinite(step) ? step : 0.1;
  const snapped = min + Math.round((clamped - min) / safeStep) * safeStep;
  const bounded = Math.min(max, Math.max(min, snapped));
  return Number(bounded.toFixed(2));
}

function formatZoomLabel(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}x` : `${rounded.toFixed(1)}x`;
}

function formatCameraOptions(
  rawCameras: Array<{ id: string; label: string }>
): CameraOption[] {
  let backIdx = 0;
  let frontIdx = 0;
  let otherIdx = 0;

  const mapped = rawCameras.map((cam) => {
    const raw = (cam.label || '').trim();
    const lower = raw.toLowerCase();
    const isFront = /\b(front|user|selfie|facetime)\b/i.test(lower);
    const isRear = !isFront && /\b(back|rear|environment|world|telephoto|macro)\b/i.test(lower);

    const lensHints: string[] = [];
    if (/ultra\s*-?\s*wide/i.test(lower)) lensHints.push('Ultra-Wide');
    else if (/\bwide\b/i.test(lower)) lensHints.push('Wide');
    if (/telephoto|\btele\b/i.test(lower)) lensHints.push('Telephoto');
    if (/macro/i.test(lower)) lensHints.push('Macro');

    const isGenericAndroidLabel = /^camera\d*\s+\d+/i.test(raw) || raw.length === 0;

    let label: string;
    if (isRear) {
      backIdx += 1;
      if (isGenericAndroidLabel) {
        label =
          lensHints.length > 0
            ? `Back Camera ${backIdx} (${lensHints.join(', ')})`
            : `Back Camera ${backIdx}`;
      } else {
        label = raw;
      }
    } else if (isFront) {
      frontIdx += 1;
      label = isGenericAndroidLabel ? `Front Camera ${frontIdx}` : raw;
    } else {
      otherIdx += 1;
      label = raw || `Camera ${otherIdx}`;
    }

    return {
      id: cam.id,
      label,
      isRear,
    };
  });

  // Sort rear cameras first so multi-lens phone cameras appear at the top
  return mapped.sort((a, b) => Number(b.isRear) - Number(a.isRear));
}

export function QRScannerModal({
  open,
  mode = 'lookup',
  settings,
  blockedLocationIds,
  onClose,
  onItemFound,
  onLocationFound,
  onLocationScanned,
  onAssetIdScanned,
}: QRScannerModalProps) {
  const reactId = useId();
  const readerElementId = `homebox-qr-reader-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const handlingScanRef = useRef(false);
  const startAttemptRef = useRef(0);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [startingCamera, setStartingCamera] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [scanRestartNonce, setScanRestartNonce] = useState(0);

  const [availableCameras, setAvailableCameras] = useState<CameraOption[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('auto');
  const [zoomCaps, setZoomCaps] = useState<ZoomCapabilities>(INITIAL_ZOOM_CAPS);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  const isCaptureMode = mode === 'capture-asset-id';
  const isSelectLocationMode = mode === 'select-location';

  useBackHandler(open, onClose);

  const stopScanner = useCallback(async () => {
    const inst = scannerRef.current;
    scannerRef.current = null;
    if (inst) {
      try {
        if (inst.isScanning) {
          try {
            const torch = inst.getRunningTrackCameraCapabilities().torchFeature();
            if (torch.isSupported() && torch.value()) {
              await torch.apply(false);
            }
          } catch {
            // Ignore torch reset errors during teardown
          }
          await inst.stop();
        }
        inst.clear();
      } catch {
        // Ignore teardown race errors
      }
    }
  }, []);

  const applyZoom = useCallback(
    async (targetZoom: number, capsOverride?: ZoomCapabilities) => {
      const inst = scannerRef.current;
      const caps = capsOverride || zoomCaps;
      if (!inst || !inst.isScanning || !caps.supported) return;

      const snapped = clampAndSnapZoom(targetZoom, caps.min, caps.max, caps.step);
      try {
        const zoomFeature = inst.getRunningTrackCameraCapabilities().zoomFeature();
        if (zoomFeature.isSupported()) {
          await zoomFeature.apply(snapped);
          setZoomLevel(snapped);
          return;
        }
      } catch {
        // Fall through to direct track constraint fallback
      }

      try {
        await inst.applyVideoConstraints({
          advanced: [{ zoom: snapped } as MediaTrackConstraintSet],
        } as MediaTrackConstraints);
        setZoomLevel(snapped);
      } catch {
        // Ignore if active lens rejects this zoom value
      }
    },
    [zoomCaps]
  );

  const handleToggleTorch = async () => {
    const inst = scannerRef.current;
    if (!inst || !inst.isScanning || !torchSupported) return;
    const next = !torchOn;
    try {
      const torchFeature = inst.getRunningTrackCameraCapabilities().torchFeature();
      if (torchFeature.isSupported()) {
        await torchFeature.apply(next);
        setTorchOn(next);
        return;
      }
    } catch {
      // Fall through to direct constraint fallback
    }
    try {
      await inst.applyVideoConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      } as MediaTrackConstraints);
      setTorchOn(next);
    } catch {
      // Ignore if lens refuses torch toggle
    }
  };

  const handleCodeDetected = async (decodedText: string) => {
    if (handlingScanRef.current) return;
    handlingScanRef.current = true;
    setLookupError(null);

    if (isCaptureMode) {
      await stopScanner();
      const extracted = extractAssetIdFromScannedCode(decodedText);
      if (extracted) {
        onAssetIdScanned?.(extracted, decodedText);
      } else {
        setLookupError('Could not read an Asset ID from that QR code.');
        handlingScanRef.current = false;
      }
      return;
    }

    setResolving(true);
    await stopScanner();

    try {
      if (!settings) {
        setLookupError('Homebox settings are not available.');
        handlingScanRef.current = false;
        return;
      }

      // Always resolve against Homebox live so entities converted between Item and
      // Location open in the page layout matching their current type, not the QR URL path.
      const resolved = await resolveScannedCode(settings, decodedText);
      if (isSelectLocationMode) {
        if (!resolved) {
          setLookupError(`No Homebox location or tote matched "${decodedText}".`);
          handlingScanRef.current = false;
          return;
        }
        if (resolved.kind !== 'location') {
          setLookupError(
            `"${resolved.name || decodedText}" is an Item, not a Location or Tote.`
          );
          handlingScanRef.current = false;
          return;
        }
        if (blockedLocationIds?.has(resolved.id)) {
          setLookupError(
            `"${resolved.name || 'That location'}" cannot be set as its own parent.`
          );
          handlingScanRef.current = false;
          return;
        }
        onLocationScanned?.(resolved.id, resolved.name);
        return;
      }

      if (resolved) {
        if (resolved.kind === 'location' && onLocationFound) {
          onLocationFound(resolved.id);
        } else {
          onItemFound?.(resolved.id);
        }
      } else {
        setLookupError(`No Homebox item or location matched "${decodedText}".`);
        handlingScanRef.current = false;
      }
    } catch (err) {
      setLookupError(
        err instanceof Error ? err.message : `Could not look up "${decodedText}".`
      );
      handlingScanRef.current = false;
    } finally {
      setResolving(false);
    }
  };

  useEffect(() => {
    if (!open) {
      startAttemptRef.current += 1;
      void stopScanner();
      handlingScanRef.current = false;
      setCameraError(null);
      setStartingCamera(false);
      setLookupError(null);
      setManualCode('');
      setSelectedCameraId('auto');
      setZoomCaps(INITIAL_ZOOM_CAPS);
      setZoomLevel(1);
      setTorchSupported(false);
      setTorchOn(false);
      return;
    }

    let cancelled = false;
    const attemptId = ++startAttemptRef.current;
    handlingScanRef.current = false;
    setCameraError(null);
    setLookupError(null);
    setStartingCamera(true);
    setZoomCaps(INITIAL_ZOOM_CAPS);
    setZoomLevel(1);
    setTorchSupported(false);
    setTorchOn(false);

    const startCamera = async () => {
      await stopScanner();
      if (cancelled || attemptId !== startAttemptRef.current) return;

      const scanner = new Html5Qrcode(readerElementId);
      scannerRef.current = scanner;

      const onDecoded = (decodedText: string) => {
        if (!cancelled && attemptId === startAttemptRef.current) {
          void handleCodeDetected(decodedText);
        }
      };
      const onFrameMiss = () => {
        // Ignore per-frame decode misses
      };

      const cameraIdOrConfig =
        selectedCameraId === 'auto'
          ? { facingMode: 'environment' }
          : selectedCameraId;

      const hdVideoConstraints: MediaTrackConstraints =
        selectedCameraId === 'auto'
          ? {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            }
          : {
              deviceId: { exact: selectedCameraId },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            };

      try {
        try {
          await scanner.start(
            cameraIdOrConfig,
            {
              fps: 10,
              qrbox: { width: 230, height: 230 },
              aspectRatio: 1,
              videoConstraints: hdVideoConstraints,
            },
            onDecoded,
            onFrameMiss
          );
        } catch {
          // Fallback to default resolution constraints if HD constraints are rejected
          if (cancelled || attemptId !== startAttemptRef.current) return;
          try {
            if (scanner.isScanning) {
              await scanner.stop();
            }
            scanner.clear();
          } catch {
            // Ignore
          }
          await scanner.start(
            cameraIdOrConfig,
            {
              fps: 10,
              qrbox: { width: 230, height: 230 },
              aspectRatio: 1,
            },
            onDecoded,
            onFrameMiss
          );
        }

        if (cancelled || attemptId !== startAttemptRef.current) {
          await stopScanner();
          return;
        }

        // Encourage continuous autofocus when supported by the camera hardware
        try {
          const trackCaps = scanner.getRunningTrackCapabilities() as MediaTrackCapabilities & {
            focusMode?: string[];
          };
          if (
            Array.isArray(trackCaps?.focusMode) &&
            trackCaps.focusMode.includes('continuous')
          ) {
            await scanner.applyVideoConstraints({
              advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
            } as MediaTrackConstraints);
          }
        } catch {
          // Non-fatal
        }

        // Inspect hardware zoom & torch capabilities on the active camera track
        let nextZoomCaps: ZoomCapabilities = INITIAL_ZOOM_CAPS;
        try {
          const capabilities = scanner.getRunningTrackCameraCapabilities();
          const zoomFeature = capabilities.zoomFeature();
          if (zoomFeature.isSupported()) {
            const min = Number(zoomFeature.min()) || 1;
            const max = Number(zoomFeature.max()) || min;
            const step = Number(zoomFeature.step()) || 0.1;
            if (max > min) {
              nextZoomCaps = {
                supported: true,
                min,
                max,
                step,
              };
            }
          }

          const torchFeature = capabilities.torchFeature();
          if (torchFeature.isSupported()) {
            setTorchSupported(true);
            setTorchOn(Boolean(torchFeature.value()));
          }
        } catch {
          // Fall back to raw track capabilities if needed
          try {
            const rawCaps = scanner.getRunningTrackCapabilities() as MediaTrackCapabilities & {
              zoom?: { min?: number; max?: number; step?: number };
              torch?: boolean;
            };
            if (
              rawCaps?.zoom &&
              typeof rawCaps.zoom.min === 'number' &&
              typeof rawCaps.zoom.max === 'number' &&
              rawCaps.zoom.max > rawCaps.zoom.min
            ) {
              nextZoomCaps = {
                supported: true,
                min: rawCaps.zoom.min,
                max: rawCaps.zoom.max,
                step: rawCaps.zoom.step || 0.1,
              };
            }
            if (rawCaps?.torch) {
              setTorchSupported(true);
            }
          } catch {
            // Zoom/torch not available on this device/browser
          }
        }

        if (cancelled || attemptId !== startAttemptRef.current) return;

        setZoomCaps(nextZoomCaps);
        if (nextZoomCaps.supported) {
          const defaultZoom = clampAndSnapZoom(
            DEFAULT_ZOOM_TARGET,
            nextZoomCaps.min,
            nextZoomCaps.max,
            nextZoomCaps.step
          );
          await applyZoom(defaultZoom, nextZoomCaps);
        }

        // Enumerate cameras after permission is active so readable labels are available
        try {
          const devices = await Html5Qrcode.getCameras();
          if (!cancelled && attemptId === startAttemptRef.current && Array.isArray(devices)) {
            setAvailableCameras(formatCameraOptions(devices));
          }
        } catch {
          // Optional lens switcher simply stays hidden if enumeration fails
        }
      } catch (err) {
        if (!cancelled && attemptId === startAttemptRef.current) {
          const msg =
            err instanceof Error
              ? err.message
              : typeof err === 'string'
                ? err
                : 'Camera access was denied or unavailable on this device.';
          setCameraError(msg);
        }
      } finally {
        if (!cancelled && attemptId === startAttemptRef.current) {
          setStartingCamera(false);
        }
      }
    };

    const timer = window.setTimeout(() => {
      void startCamera();
    }, 100);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      void stopScanner();
    };
  }, [open, readerElementId, selectedCameraId, scanRestartNonce, stopScanner]);

  if (!open) return null;

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    void handleCodeDetected(manualCode.trim());
  };

  const zoomStepAmount = Math.max(0.5, zoomCaps.step || 0.5);
  const visiblePresets = zoomCaps.supported
    ? ZOOM_PRESETS.filter(
        (preset) =>
          preset >= zoomCaps.min - 0.05 && preset <= zoomCaps.max + 0.05
      )
    : [];
  const canZoomOut = zoomCaps.supported && zoomLevel > zoomCaps.min + 0.05;
  const canZoomIn = zoomCaps.supported && zoomLevel < zoomCaps.max - 0.05;

  return (
    <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
      <div className="w-full sm:max-w-md max-h-[94dvh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] overflow-hidden shadow-2xl">
        <div className="px-5 py-4 flex items-center justify-between border-b border-white/[0.07] shrink-0">
          <div className="flex items-center gap-2.5">
            {isCaptureMode || isSelectLocationMode ? (
              <QrCode size={19} className="text-amber-400" />
            ) : (
              <Camera size={19} className="text-amber-400" />
            )}
            <h2 className="text-base font-bold text-[#F3F5F8]">
              {isCaptureMode
                ? 'Scan Asset ID Label'
                : isSelectLocationMode
                  ? 'Scan Parent Location QR'
                  : 'Scan Asset QR / Barcode'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scanner"
            className="min-w-[40px] min-h-[40px] -mr-2 rounded-xl flex items-center justify-center text-[#8E96A4] hover:text-white"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-3.5 pb-safe overflow-y-auto">
          {isCaptureMode && (
            <p className="text-xs text-[#9AA2B1] leading-relaxed">
              Point your camera at a pre-printed Homebox QR label to automatically assign its Asset ID to this item.
            </p>
          )}
          {isSelectLocationMode && (
            <p className="text-xs text-[#9AA2B1] leading-relaxed">
              Point your camera at a Location or Tote QR label to set it as the parent location.
            </p>
          )}

          {/* Camera Preview Box */}
          <div className="relative rounded-2xl overflow-hidden bg-[#0B0D10] border border-white/[0.08] min-h-[260px] flex items-center justify-center">
            <div id={readerElementId} className="w-full" />

            {/* Live Zoom Readout Badge */}
            {zoomCaps.supported && !cameraError && !startingCamera && !resolving && (
              <div className="pointer-events-none absolute bottom-2.5 right-2.5 z-10 px-2.5 py-1 rounded-lg bg-black/75 border border-white/15 font-mono tabular-nums text-xs font-semibold text-amber-300 shadow-md">
                {formatZoomLabel(zoomLevel)}
              </div>
            )}

            {startingCamera && !resolving && !cameraError && (
              <div className="absolute inset-0 bg-[#0B0D10]/85 flex flex-col items-center justify-center gap-2.5 z-10">
                <Loader2 size={26} className="animate-spin text-amber-400" />
                <p className="text-xs font-medium text-[#CBD2DF]">
                  {selectedCameraId === 'auto' ? 'Starting camera...' : 'Switching camera...'}
                </p>
              </div>
            )}

            {resolving && (
              <div className="absolute inset-0 bg-[#0B0D10]/90 flex flex-col items-center justify-center gap-2.5 z-20">
                <Loader2 size={28} className="animate-spin text-amber-400" />
                <p className="text-sm font-medium text-[#F3F5F8]">
                  {isSelectLocationMode
                    ? 'Looking up Homebox location...'
                    : 'Looking up Homebox record...'}
                </p>
              </div>
            )}

            {cameraError && !resolving && (
              <div className="absolute inset-0 p-6 flex flex-col items-center justify-center text-center bg-[#0B0D10] z-20">
                <AlertCircle size={26} className="text-amber-400" />
                <p className="mt-2.5 text-sm font-medium text-[#E5E9F0]">Camera unavailable</p>
                <p className="mt-1 text-xs text-[#8E96A4] max-w-xs">{cameraError}</p>
                {selectedCameraId !== 'auto' && (
                  <button
                    type="button"
                    onClick={() => setSelectedCameraId('auto')}
                    className="mt-3 min-h-[38px] px-3.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-xs font-semibold text-amber-300 transition-colors"
                  >
                    Switch back to default camera
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Hardware Zoom Controls: [-] [1x] [2x] [3x] [+] */}
          {zoomCaps.supported && !cameraError && (
            <div className="flex items-center gap-1.5 rounded-2xl bg-[#0B0D10] border border-white/[0.08] p-1.5">
              <button
                type="button"
                onClick={() => void applyZoom(zoomLevel - zoomStepAmount)}
                disabled={!canZoomOut || startingCamera}
                aria-label="Zoom out"
                className="min-w-[42px] min-h-[40px] rounded-xl bg-[#181C24] hover:bg-[#232935] text-[#F3F5F8] flex items-center justify-center disabled:opacity-35 transition-colors shrink-0"
              >
                <Minus size={16} />
              </button>

              <div className="flex-1 flex items-center justify-center gap-1.5 min-w-0">
                {visiblePresets.map((preset) => {
                  const isActive = Math.abs(zoomLevel - preset) < 0.15;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => void applyZoom(preset)}
                      disabled={startingCamera}
                      aria-pressed={isActive}
                      className={`flex-1 min-h-[40px] px-2 rounded-xl font-mono tabular-nums text-xs font-semibold transition-colors ${
                        isActive
                          ? 'bg-amber-500 text-[#0B0D10] shadow-sm'
                          : 'bg-[#181C24] hover:bg-[#232935] text-[#CBD2DF]'
                      }`}
                    >
                      {preset}x
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => void applyZoom(zoomLevel + zoomStepAmount)}
                disabled={!canZoomIn || startingCamera}
                aria-label="Zoom in"
                className="min-w-[42px] min-h-[40px] rounded-xl bg-[#181C24] hover:bg-[#232935] text-[#F3F5F8] flex items-center justify-center disabled:opacity-35 transition-colors shrink-0"
              >
                <Plus size={16} />
              </button>
            </div>
          )}

          {/* Optional Camera Lens Switcher & Flashlight / Torch Toggle */}
          {(availableCameras.length > 1 || torchSupported) && (
            <div className="flex items-center gap-2">
              {availableCameras.length > 1 ? (
                <div className="relative flex-1 min-w-0">
                  <SwitchCamera
                    size={15}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-amber-400"
                  />
                  <select
                    value={selectedCameraId}
                    onChange={(e) => setSelectedCameraId(e.target.value)}
                    disabled={startingCamera || resolving}
                    aria-label="Choose camera lens"
                    className="w-full min-h-[40px] pl-9 pr-3 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-xs font-medium text-[#E5E9F0] focus:outline-none focus:border-amber-500/60 disabled:opacity-50 truncate"
                  >
                    <option value="auto">Default Back Camera</option>
                    {availableCameras.map((cam) => (
                      <option key={cam.id} value={cam.id}>
                        {cam.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="flex-1" />
              )}

              {torchSupported && !cameraError && (
                <button
                  type="button"
                  onClick={() => void handleToggleTorch()}
                  disabled={startingCamera || resolving}
                  aria-label={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                  aria-pressed={torchOn}
                  className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors ${
                    torchOn
                      ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                      : 'bg-[#0B0D10] hover:bg-[#181C24] border-white/[0.08] text-[#CBD2DF]'
                  }`}
                >
                  {torchOn ? <Zap size={14} /> : <ZapOff size={14} />}
                  <span>{torchOn ? 'Light On' : 'Light'}</span>
                </button>
              )}
            </div>
          )}

          {lookupError && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 flex items-center justify-between gap-2.5 text-xs text-rose-200">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle size={16} className="text-rose-400 shrink-0" />
                <span>{lookupError}</span>
              </div>
              <button
                type="button"
                onClick={() => setScanRestartNonce((n) => n + 1)}
                className="min-h-[34px] px-2.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 text-rose-100 font-semibold whitespace-nowrap shrink-0 transition-colors"
              >
                Scan Again
              </button>
            </div>
          )}

          {/* Manual Asset ID / QR URL Fallback */}
          <form onSubmit={handleManualSubmit} className="space-y-2">
            <label className="block text-xs font-medium text-[#8E96A4]">
              {isSelectLocationMode
                ? 'Or enter a Location / Tote Asset ID or Homebox URL'
                : 'Or enter an Asset ID or Homebox URL'}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="e.g., 000-142"
                className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
              />
              <button
                type="submit"
                disabled={resolving || !manualCode.trim()}
                className="min-h-[44px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] font-semibold text-sm flex items-center gap-1.5 disabled:opacity-50"
              >
                {isCaptureMode || isSelectLocationMode ? <Check size={15} /> : <Search size={15} />}
                {isCaptureMode ? 'Assign' : isSelectLocationMode ? 'Select' : 'Open'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
