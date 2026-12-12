import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  RotateCcw,
  Star,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { HomeboxSettings } from '../types/homebox';
import { fetchAttachmentForDownload } from '../lib/homeboxApi';
import { formatBytes } from '../lib/imageResize';
import { useBackHandler } from '../hooks/useBackNavigation';

export interface LightboxImageItem {
  attachmentId: string;
  title: string;
  sizeBytes?: number;
  mimeType?: string;
}

interface ImageLightboxProps {
  open: boolean;
  settings: HomeboxSettings;
  itemId: string;
  images: LightboxImageItem[];
  initialIndex: number;
  onClose: () => void;
  onResolvedSize?: (attachmentId: string, sizeBytes: number) => void;
  featuredAttachmentId?: string;
  settingFeaturedId?: string | null;
  onSetFeatured?: (attachmentId: string) => void;
  onRequestDelete?: (attachmentId: string) => void;
}

function getTouchDistance(t1: React.Touch, t2: React.Touch): number {
  const dx = t1.clientX - t2.clientX;
  const dy = t1.clientY - t2.clientY;
  return Math.hypot(dx, dy);
}

function sanitizeDownloadFilename(title: string, mimeType?: string): string {
  const cleaned = title.replace(/[/\\?%*:|"<>]/g, '_').trim() || 'homebox-image';
  if (/\.[a-z0-9]{2,5}$/i.test(cleaned)) {
    return cleaned;
  }
  const ext =
    mimeType === 'image/png'
      ? 'png'
      : mimeType === 'image/webp'
      ? 'webp'
      : mimeType === 'image/gif'
      ? 'gif'
      : 'jpg';
  return `${cleaned}.${ext}`;
}

export function ImageLightbox({
  open,
  settings,
  itemId,
  images,
  initialIndex,
  onClose,
  onResolvedSize,
  featuredAttachmentId,
  settingFeaturedId,
  onSetFeatured,
  onRequestDelete,
}: ImageLightboxProps) {
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [src, setSrc] = useState<string | null>(null);

  useBackHandler(open, onClose);
  const [resolvedSize, setResolvedSize] = useState<number | undefined>(undefined);
  const [resolvedMime, setResolvedMime] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  // Zoom & pan state
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartScaleRef = useRef(1);
  const panStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const lastTapTimeRef = useRef(0);

  const clampedIndex =
    images.length > 0 ? Math.min(Math.max(activeIndex, 0), images.length - 1) : 0;
  const current = images[clampedIndex] || null;

  useEffect(() => {
    if (open) {
      setActiveIndex(initialIndex);
    }
  }, [open, initialIndex]);

  const resetZoom = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  // Fetch full-resolution image whenever active slide changes
  useEffect(() => {
    if (!open || !current) return;
    let cancelled = false;

    resetZoom();
    setLoading(true);
    setLoadFailed(false);
    setSrc(null);
    setResolvedSize(current.sizeBytes);
    setResolvedMime(current.mimeType);

    fetchAttachmentForDownload(settings, itemId, current.attachmentId).then((result) => {
      if (cancelled) return;
      if (result && result.blobUrl) {
        setSrc(result.blobUrl);
        if (result.sizeBytes > 0) {
          setResolvedSize(result.sizeBytes);
          onResolvedSize?.(current.attachmentId, result.sizeBytes);
        }
        if (result.mimeType) setResolvedMime(result.mimeType);
      } else {
        setLoadFailed(true);
      }
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [open, current?.attachmentId, itemId, settings.serverUrl, settings.apiToken]);

  // Keyboard shortcuts (Escape, ArrowLeft, ArrowRight, +/-)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' && images.length > 1) {
        setActiveIndex((i) => (i - 1 + images.length) % images.length);
      } else if (e.key === 'ArrowRight' && images.length > 1) {
        setActiveIndex((i) => (i + 1) % images.length);
      } else if (e.key === '+' || e.key === '=') {
        setScale((s) => Math.min(4, Number((s + 0.5).toFixed(2))));
      } else if (e.key === '-') {
        setScale((s) => {
          const next = Math.max(1, Number((s - 0.5).toFixed(2)));
          if (next <= 1) setOffset({ x: 0, y: 0 });
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, images.length, onClose]);

  if (!open || !current) return null;

  const clampScale = (val: number) => Math.min(4, Math.max(1, val));

  const clampOffset = (x: number, y: number, currentScale: number) => {
    if (currentScale <= 1) return { x: 0, y: 0 };
    const maxPan = 220 * currentScale;
    return {
      x: Math.min(maxPan, Math.max(-maxPan, x)),
      y: Math.min(maxPan, Math.max(-maxPan, y)),
    };
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      pinchStartDistRef.current = getTouchDistance(e.touches[0], e.touches[1]);
      pinchStartScaleRef.current = scale;
      panStartRef.current = null;
      return;
    }

    if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTapTimeRef.current < 280) {
        // Double-tap toggles zoom cleanly
        if (scale > 1.1) {
          resetZoom();
        } else {
          setScale(2.25);
          setOffset({ x: 0, y: 0 });
        }
        lastTapTimeRef.current = 0;
        return;
      }
      lastTapTimeRef.current = now;

      if (scale > 1) {
        panStartRef.current = {
          x: e.touches[0].clientX,
          y: e.touches[0].clientY,
          ox: offset.x,
          oy: offset.y,
        };
      }
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchStartDistRef.current) {
      const dist = getTouchDistance(e.touches[0], e.touches[1]);
      const ratio = dist / pinchStartDistRef.current;
      const nextScale = clampScale(pinchStartScaleRef.current * ratio);
      setScale(nextScale);
      if (nextScale <= 1.02) {
        setOffset({ x: 0, y: 0 });
      }
      return;
    }

    if (e.touches.length === 1 && panStartRef.current && scale > 1) {
      const dx = e.touches[0].clientX - panStartRef.current.x;
      const dy = e.touches[0].clientY - panStartRef.current.y;
      setOffset(clampOffset(panStartRef.current.ox + dx, panStartRef.current.oy + dy, scale));
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) {
      pinchStartDistRef.current = null;
    }
    if (e.touches.length === 0) {
      panStartRef.current = null;
      if (scale < 1.04) {
        resetZoom();
      }
    }
  };

  // Desktop mouse wheel zoom + drag pan
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setScale((prev) => {
      const next = clampScale(Number((prev + delta).toFixed(2)));
      if (next <= 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (scale <= 1) return;
    setIsDragging(true);
    panStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      ox: offset.x,
      oy: offset.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDragging || !panStartRef.current || scale <= 1) return;
    const dx = e.clientX - panStartRef.current.x;
    const dy = e.clientY - panStartRef.current.y;
    setOffset(clampOffset(panStartRef.current.ox + dx, panStartRef.current.oy + dy, scale));
  };

  const handleMouseUp = () => {
    setIsDragging(false);
    panStartRef.current = null;
  };

  const handleDownload = () => {
    if (!src) return;
    const link = document.createElement('a');
    link.href = src;
    link.download = sanitizeDownloadFilename(current.title, resolvedMime);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const stepZoom = (delta: number) => {
    setScale((prev) => {
      const next = clampScale(Number((prev + delta).toFixed(2)));
      if (next <= 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Full screen image viewer: ${current.title}`}
      className="fixed inset-0 z-[70] bg-black/95 backdrop-blur-md flex flex-col select-none"
    >
      {/* Top Scrim: Filename, File Size, Counter, Close */}
      <div className="pt-safe px-4 py-3 bg-gradient-to-b from-black/85 to-transparent flex items-center justify-between gap-3 z-10">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-[#F3F5F8] truncate">{current.title}</p>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-[#9AA2B1]">
            {resolvedSize !== undefined && resolvedSize > 0 && (
              <span className="font-mono tabular-nums">{formatBytes(resolvedSize)}</span>
            )}
            {resolvedSize !== undefined && resolvedSize > 0 && images.length > 1 && (
              <span aria-hidden="true">·</span>
            )}
            {images.length > 1 && (
              <span className="font-mono tabular-nums">
                {clampedIndex + 1} / {images.length}
              </span>
            )}
            <span aria-hidden="true">·</span>
            <span>Pinch or double-tap to zoom</span>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close full screen image"
          className="min-w-[44px] min-h-[44px] rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center shrink-0 transition-colors"
        >
          <X size={20} />
        </button>
      </div>

      {/* Interactive Zoomable Canvas */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onDoubleClick={() => {
          if (scale > 1.1) resetZoom();
          else setScale(2.25);
        }}
        className={`relative flex-1 overflow-hidden flex items-center justify-center touch-none ${
          scale > 1 ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'
        }`}
      >
        {loading && (
          <div className="flex flex-col items-center gap-2.5 text-[#9AA2B1]">
            <Loader2 size={28} className="animate-spin text-amber-400" />
            <span className="text-xs">Loading full-resolution image...</span>
          </div>
        )}

        {!loading && loadFailed && (
          <div className="text-center px-6 space-y-2">
            <p className="text-sm font-medium text-rose-300">Unable to load full-size image.</p>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl bg-white/10 text-sm text-white"
            >
              Close
            </button>
          </div>
        )}

        {!loading && src && (
          <img
            src={src}
            alt={current.title}
            draggable={false}
            referrerPolicy="no-referrer"
            style={{
              transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
              transition: isDragging || pinchStartDistRef.current ? 'none' : 'transform 140ms cubic-bezier(0.16, 1, 0.3, 1)',
            }}
            className="max-w-full max-h-full object-contain will-change-transform"
          />
        )}

        {/* Multi-photo Prev / Next Side Arrows */}
        {images.length > 1 && scale <= 1.05 && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveIndex((i) => (i - 1 + images.length) % images.length);
              }}
              aria-label="Previous image"
              className="absolute left-3 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] rounded-full bg-black/65 hover:bg-black/85 border border-white/15 text-white flex items-center justify-center transition-colors"
            >
              <ChevronLeft size={22} />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveIndex((i) => (i + 1) % images.length);
              }}
              aria-label="Next image"
              className="absolute right-3 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] rounded-full bg-black/65 hover:bg-black/85 border border-white/15 text-white flex items-center justify-center transition-colors"
            >
              <ChevronRight size={22} />
            </button>
          </>
        )}
      </div>

      {/* Bottom Thumb-Zone Action Controls: Featured, Delete, Zoom, Download */}
      <div className="pb-safe px-4 py-3 bg-gradient-to-t from-black/90 via-black/75 to-transparent z-10 space-y-2">
        {(onSetFeatured || onRequestDelete) && (
          <div className="max-w-lg mx-auto flex items-center justify-between gap-2">
            {onSetFeatured ? (
              (() => {
                const isFeatured = featuredAttachmentId === current.attachmentId;
                const isBusy = settingFeaturedId === current.attachmentId;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      if (!isFeatured && !isBusy) {
                        onSetFeatured(current.attachmentId);
                      }
                    }}
                    disabled={isFeatured || Boolean(settingFeaturedId)}
                    className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                      isFeatured
                        ? 'bg-amber-500/20 border border-amber-400/45 text-amber-300'
                        : 'bg-white/12 hover:bg-white/20 text-white disabled:opacity-50'
                    }`}
                  >
                    {isBusy ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Star size={14} className={isFeatured ? 'fill-current' : ''} />
                    )}
                    <span>{isFeatured ? 'Featured Picture' : 'Set as Featured'}</span>
                  </button>
                );
              })()
            ) : (
              <div />
            )}

            {onRequestDelete && (
              <button
                type="button"
                onClick={() => onRequestDelete(current.attachmentId)}
                className="min-h-[40px] px-3.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/35 text-rose-200 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Trash2 size={14} />
                <span>Delete</span>
              </button>
            )}
          </div>
        )}

        <div className="max-w-lg mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => stepZoom(-0.5)}
              disabled={scale <= 1}
              aria-label="Zoom out"
              className="min-w-[44px] min-h-[44px] rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center disabled:opacity-35 transition-colors"
            >
              <ZoomOut size={18} />
            </button>

            <button
              type="button"
              onClick={resetZoom}
              disabled={scale === 1 && offset.x === 0 && offset.y === 0}
              aria-label="Reset zoom"
              className="min-h-[44px] px-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-mono tabular-nums text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45 transition-colors whitespace-nowrap"
            >
              <RotateCcw size={13} />
              <span>{Math.round(scale * 100)}%</span>
            </button>

            <button
              type="button"
              onClick={() => stepZoom(0.5)}
              disabled={scale >= 4}
              aria-label="Zoom in"
              className="min-w-[44px] min-h-[44px] rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center disabled:opacity-35 transition-colors"
            >
              <ZoomIn size={18} />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownload}
              disabled={!src}
              className="min-h-[44px] px-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap transition-colors"
            >
              <Download size={16} />
              <span>Download</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-3.5 rounded-xl bg-white/12 hover:bg-white/20 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <X size={16} />
              <span>Close</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
