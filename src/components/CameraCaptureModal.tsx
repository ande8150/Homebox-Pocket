import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  Loader2,
  RefreshCw,
  Smartphone,
  X,
  Zap,
  ZapOff,
} from 'lucide-react';
import type { ImageResizePreset } from '../types/homebox';
import { IMAGE_RESIZE_PRESET_INFO } from '../lib/imageResize';
import { useBackHandler } from '../hooks/useBackNavigation';

export interface CapturedCameraPhoto {
  id: string;
  file: File;
  previewUrl: string;
  sizeBytes: number;
}

interface CameraCaptureModalProps {
  open: boolean;
  existingCount: number;
  maxPhotos: number;
  resizePreset: ImageResizePreset;
  onClose: () => void;
  onConfirm: (files: File[]) => void;
  onUseSystemCamera: () => void;
}

export function CameraCaptureModal({
  open,
  existingCount,
  maxPhotos,
  resizePreset,
  onClose,
  onConfirm,
  onUseSystemCamera,
}: CameraCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const capturedRef = useRef<CapturedCameraPhoto[]>([]);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [starting, setStarting] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [flashEffect, setFlashEffect] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [captured, setCaptured] = useState<CapturedCameraPhoto[]>([]);

  capturedRef.current = captured;

  const remainingSlots = Math.max(0, maxPhotos - existingCount - captured.length);

  const stopStream = useCallback(() => {
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      });
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchSupported(false);
    setTorchOn(false);
  }, []);

  const clearCaptured = useCallback(() => {
    capturedRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    setCaptured([]);
  }, []);

  const handleCancel = useCallback(() => {
    stopStream();
    clearCaptured();
    onClose();
  }, [stopStream, clearCaptured, onClose]);

  const handleDone = useCallback(() => {
    const files = capturedRef.current.map((p) => p.file);
    stopStream();
    clearCaptured();
    if (files.length > 0) {
      onConfirm(files);
    } else {
      onClose();
    }
  }, [stopStream, clearCaptured, onConfirm, onClose]);

  // Swiping back while in-app camera is open returns to Create Item (keeping any taken shots if user hits Done, or canceling cleanly)
  useBackHandler(open, handleCancel);

  useEffect(() => {
    if (!open) {
      stopStream();
      clearCaptured();
      setCameraError(null);
      setStarting(false);
      return;
    }

    let cancelled = false;

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('In-app camera is not supported on this browser.');
        return;
      }

      stopStream();
      setStarting(true);
      setCameraError(null);

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: facingMode },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          });
        } catch {
          // Fallback to any available video stream if high-res constraints fail
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: facingMode } },
            audio: false,
          });
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;

        // Detect torch support when available (common on Android Chrome rear cameras)
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & {
            torch?: boolean;
          };
          setTorchSupported(Boolean(caps?.torch));
        }

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {
            // Autoplay with muted+playsInline usually succeeds; ignore transient abort
          });
        }
      } catch (err) {
        if (!cancelled) {
          const message =
            err instanceof Error && err.message
              ? err.message
              : 'Camera permission was denied or no camera was found.';
          setCameraError(message);
        }
      } finally {
        if (!cancelled) {
          setStarting(false);
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [open, facingMode, stopStream, clearCaptured]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // Ignore if device refuses torch toggle
    }
  };

  const handleCaptureFrame = async () => {
    const video = videoRef.current;
    if (!video || capturing || starting || remainingSlots <= 0) return;

    const srcW = video.videoWidth;
    const srcH = video.videoHeight;
    if (!srcW || !srcH) return;

    setCapturing(true);
    setFlashEffect(true);
    window.setTimeout(() => setFlashEffect(false), 140);

    const spec = IMAGE_RESIZE_PRESET_INFO[resizePreset];
    const longest = Math.max(srcW, srcH);
    const scale =
      spec && spec.maxDim !== null && longest > spec.maxDim ? spec.maxDim / longest : 1;
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));
    const quality = spec ? Math.min(0.92, Math.max(0.75, spec.quality)) : 0.88;

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;

    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(video, 0, 0, targetW, targetH);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', quality)
      );
      if (!blob) return;

      const timestamp = Date.now();
      const file = new File([blob], `photo-${timestamp}.jpg`, {
        type: 'image/jpeg',
        lastModified: timestamp,
      });

      const previewUrl = URL.createObjectURL(file);
      const nextPhoto: CapturedCameraPhoto = {
        id: `${timestamp}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl,
        sizeBytes: file.size,
      };

      setCaptured((prev) => [...prev, nextPhoto]);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      setCapturing(false);
    }
  };

  const handleRemoveCaptured = (photoId: string) => {
    setCaptured((prev) => {
      const target = prev.find((p) => p.id === photoId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== photoId);
    });
  };

  if (!open) return null;

  const totalCount = existingCount + captured.length;

  return (
    <div className="fixed inset-0 z-[60] bg-black flex flex-col select-none">
      {/* Top Camera Controls */}
      <div className="shrink-0 px-4 pt-safe pb-3 bg-gradient-to-b from-black/90 to-black/40 flex items-center justify-between gap-2 z-10">
        <button
          type="button"
          onClick={handleCancel}
          aria-label="Close camera"
          className="min-w-[42px] min-h-[42px] rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center"
        >
          <X size={20} />
        </button>

        <div className="flex items-center gap-2 text-xs font-mono text-white/90 bg-white/10 px-3 py-1.5 rounded-xl">
          <Camera size={14} className="text-amber-400" />
          <span>
            {totalCount} / {maxPhotos} photo{maxPhotos === 1 ? '' : 's'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {torchSupported && (
            <button
              type="button"
              onClick={() => void toggleTorch()}
              aria-label={torchOn ? 'Turn flash off' : 'Turn flash on'}
              className={`min-w-[42px] min-h-[42px] rounded-xl flex items-center justify-center transition-colors ${
                torchOn
                  ? 'bg-amber-500 text-[#0B0D10]'
                  : 'bg-white/10 hover:bg-white/20 text-white'
              }`}
            >
              {torchOn ? <Zap size={18} /> : <ZapOff size={18} />}
            </button>
          )}

          <button
            type="button"
            disabled={starting}
            onClick={() =>
              setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))
            }
            aria-label="Switch camera"
            className="min-w-[42px] min-h-[42px] rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center disabled:opacity-50"
          >
            <RefreshCw size={18} />
          </button>
        </div>
      </div>

      {/* Live Viewfinder */}
      <div className="relative flex-1 bg-black overflow-hidden flex items-center justify-center">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover"
        />

        {/* Shutter Flash */}
        {flashEffect && (
          <div className="pointer-events-none absolute inset-0 bg-white/55 transition-opacity" />
        )}

        {starting && !cameraError && (
          <div className="absolute inset-0 bg-black/80 flex flex-col items-center justify-center gap-2.5">
            <Loader2 size={30} className="animate-spin text-amber-400" />
            <p className="text-sm font-medium text-[#E5E9F0]">Starting camera...</p>
          </div>
        )}

        {cameraError && (
          <div className="absolute inset-0 bg-[#0B0D10] p-6 flex flex-col items-center justify-center text-center gap-3">
            <AlertCircle size={32} className="text-amber-400" />
            <p className="text-base font-semibold text-[#F3F5F8]">In-app camera unavailable</p>
            <p className="text-xs text-[#9AA2B1] max-w-xs">{cameraError}</p>
            <button
              type="button"
              onClick={() => {
                handleCancel();
                onUseSystemCamera();
              }}
              className="mt-2 min-h-[46px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold inline-flex items-center gap-2"
            >
              <Smartphone size={17} />
              Open System Camera Instead
            </button>
          </div>
        )}
      </div>

      {/* Bottom Thumbnail Strip + Shutter + Done Bar */}
      <div className="shrink-0 bg-[#0B0D10]/95 border-t border-white/[0.08] px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+14px)] space-y-3">
        {captured.length > 0 && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {captured.map((photo, idx) => (
              <div
                key={photo.id}
                className="relative w-14 h-14 shrink-0 rounded-xl overflow-hidden border border-amber-500/50 bg-[#14171D]"
              >
                <img
                  src={photo.previewUrl}
                  alt={`Captured ${idx + 1}`}
                  decoding="async"
                  className="w-full h-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => handleRemoveCaptured(photo.id)}
                  aria-label={`Remove captured photo ${idx + 1}`}
                  className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-black/80 text-white flex items-center justify-center"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-3 items-center gap-3">
          {/* Left: System camera fallback */}
          <div className="flex justify-start">
            <button
              type="button"
              onClick={() => {
                if (captured.length > 0) {
                  handleDone();
                } else {
                  handleCancel();
                }
                onUseSystemCamera();
              }}
              className="min-h-[42px] px-3 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-[#CBD2DF] inline-flex items-center gap-1.5"
            >
              <Smartphone size={14} className="text-amber-400 shrink-0" />
              <span className="whitespace-nowrap">System</span>
            </button>
          </div>

          {/* Center: Big Shutter Button */}
          <div className="flex justify-center">
            <button
              type="button"
              disabled={starting || capturing || Boolean(cameraError) || remainingSlots <= 0}
              onClick={() => void handleCaptureFrame()}
              aria-label="Take photo"
              className="w-[68px] h-[68px] rounded-full border-4 border-white/90 p-1 flex items-center justify-center active:scale-95 transition-transform disabled:opacity-40"
            >
              <span className="w-full h-full rounded-full bg-white hover:bg-amber-300 transition-colors flex items-center justify-center">
                {capturing && <Loader2 size={20} className="animate-spin text-[#0B0D10]" />}
              </span>
            </button>
          </div>

          {/* Right: Done / Attach button */}
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleDone}
              className={`min-h-[44px] px-4 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5 transition-colors ${
                captured.length > 0
                  ? 'bg-amber-500 hover:bg-amber-400 text-[#0B0D10]'
                  : 'bg-white/[0.08] hover:bg-white/[0.14] text-[#CBD2DF]'
              }`}
            >
              {captured.length > 0 ? (
                <>
                  <Check size={16} />
                  <span className="whitespace-nowrap">Done ({captured.length})</span>
                </>
              ) : (
                <span>Cancel</span>
              )}
            </button>
          </div>
        </div>

        <p className="text-center text-[11px] text-[#8E96A4]">
          {remainingSlots > 0
            ? captured.length === 0
              ? 'Tap the shutter to take 1 or more photos without leaving the app'
              : `Tap shutter for another shot (${remainingSlots} left) or tap Done`
            : `Maximum ${maxPhotos} photos reached — tap Done to attach`}
        </p>
      </div>
    </div>
  );
}
