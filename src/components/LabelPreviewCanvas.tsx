import { useEffect, useRef, useState } from 'react';
import type { PrinterLabelSettings, PrintLabelPayload } from '../types/homebox';
import {
  computeLabelCanvasMetrics,
  renderLabelToCanvas,
  type LabelCanvasMetrics,
} from '../lib/labelRenderer';

interface LabelPreviewCanvasProps {
  payload: PrintLabelPayload;
  printer: PrinterLabelSettings;
  serverUrl: string;
  customTextOverride?: string;
  dpiOverride?: number | null;
  maxPrintheadPx?: number | null;
  printDirection?: 'top' | 'left' | null;
  compact?: boolean;
}

export function LabelPreviewCanvas({
  payload,
  printer,
  serverUrl,
  customTextOverride,
  dpiOverride,
  maxPrintheadPx,
  printDirection,
  compact = false,
}: LabelPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [metrics, setMetrics] = useState<LabelCanvasMetrics>(() =>
    computeLabelCanvasMetrics(printer, {
      dpiOverride: dpiOverride || undefined,
      maxPrintheadPx: maxPrintheadPx || undefined,
      printDirection: printDirection || undefined,
    })
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const next = renderLabelToCanvas(canvas, payload, printer, {
      serverUrl,
      customTextOverride,
      dpiOverride: dpiOverride || undefined,
      maxPrintheadPx: maxPrintheadPx || undefined,
      printDirection: printDirection || undefined,
    });
    setMetrics(next);
  }, [
    payload,
    printer,
    serverUrl,
    customTextOverride,
    dpiOverride,
    maxPrintheadPx,
    printDirection,
  ]);

  const isPortrait = metrics.heightPx > metrics.widthPx;

  return (
    <div className="rounded-2xl bg-[#0B0D10] border border-white/[0.08] p-4 flex flex-col items-center gap-3">
      <div
        className="bg-white rounded-xl p-1.5 shadow-lg shadow-black/40 border border-black/15 flex items-center justify-center max-w-full"
        style={{
          maxWidth: isPortrait ? (compact ? '170px' : '210px') : '100%',
        }}
      >
        <canvas
          ref={canvasRef}
          aria-label={`Thermal label preview for ${payload.name}`}
          className={`block rounded-md max-w-full h-auto ${
            compact ? 'max-h-[168px]' : 'max-h-[210px]'
          }`}
          style={{
            aspectRatio: `${metrics.widthPx} / ${metrics.heightPx}`,
          }}
        />
      </div>

      <div className="flex items-center justify-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-[#7D8596]">
        <span>
          {metrics.widthMm} × {metrics.heightMm} mm
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {metrics.widthPx} × {metrics.heightPx} px
        </span>
        <span aria-hidden="true">·</span>
        <span>{metrics.dpi} dpi</span>
      </div>
    </div>
  );
}
