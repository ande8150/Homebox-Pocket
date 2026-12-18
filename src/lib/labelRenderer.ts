import QRCode from 'qrcode';
import type { PrinterLabelSettings, PrintLabelPayload } from '../types/homebox';
import { NIIMBOT_MODEL_OPTIONS, resolveLabelDimensionsMm } from './storage';

export interface LabelCanvasMetrics {
  widthMm: number;
  heightMm: number;
  widthPx: number;
  heightPx: number;
  dpi: number;
}

export interface RenderLabelOptions {
  serverUrl: string;
  /** Optional per-print custom text override (takes precedence over settings.customText when defined) */
  customTextOverride?: string;
  /** Override DPI from connected printer metadata if detected */
  dpiOverride?: number;
  /** Override max printhead width (in pixels) from connected printer metadata */
  maxPrintheadPx?: number;
  /** Print feed direction of the printer ("top" for B1/B21/B3S, "left" for D110) */
  printDirection?: 'top' | 'left';
}

export function buildHomeboxEntityUrl(
  serverUrl: string,
  kind: 'item' | 'location',
  id: string
): string {
  const base = (serverUrl || 'https://homebox.local')
    .trim()
    .replace(/\/api\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  const pathSegment = kind === 'location' ? 'location' : 'item';
  return `${base}/${pathSegment}/${encodeURIComponent(id)}`;
}

/**
 * Computes exact byte-aligned pixel dimensions for thermal printing.
 * Niimbot B1 (203 dpi) has a 48 mm (384 px) printhead for 50 mm paper rolls,
 * so the cross-feed axis is byte-aligned (multiple of 8) and clamped safely
 * within the printer's physical printhead width to prevent parameter errors.
 */
export function computeLabelCanvasMetrics(
  printer: PrinterLabelSettings,
  options?: {
    dpiOverride?: number;
    maxPrintheadPx?: number;
    printDirection?: 'top' | 'left';
  }
): LabelCanvasMetrics {
  const { widthMm, heightMm } = resolveLabelDimensionsMm(printer);
  const modelOpt = NIIMBOT_MODEL_OPTIONS.find((m) => m.id === printer.model);
  const dpi = options?.dpiOverride || modelOpt?.dpi || 203;
  const maxHeadPx = options?.maxPrintheadPx || modelOpt?.maxPrintheadPx || 384;
  const direction = options?.printDirection || (printer.model === 'D110' ? 'left' : 'top');

  // 203 dpi ~= 7.992 px/mm; NiimBlue uses Math.floor(mm * dpi / 25.4) aligned to 8px
  const pxPerMm = dpi / 25.4;
  const align8 = (n: number) => Math.max(64, Math.floor(n / 8) * 8);

  let widthPx = align8(widthMm * pxPerMm);
  let heightPx = align8(heightMm * pxPerMm);

  if (direction === 'top') {
    if (widthPx > maxHeadPx) {
      widthPx = align8(maxHeadPx);
    }
  } else {
    if (heightPx > maxHeadPx) {
      heightPx = align8(maxHeadPx);
    }
  }

  return {
    widthMm,
    heightMm,
    widthPx,
    heightPx,
    dpi,
  };
}

interface WrappedTextResult {
  lines: string[];
  truncated: boolean;
  visibleChars: number;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): WrappedTextResult {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned || maxWidth <= 10 || maxLines <= 0) {
    return { lines: [], truncated: Boolean(cleaned), visibleChars: 0 };
  }

  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';
  let truncated = false;

  const pushWord = (word: string) => {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
      return;
    }

    if (current) {
      lines.push(current);
      current = '';
      if (lines.length >= maxLines) {
        truncated = true;
        return;
      }
    }

    // If a single word is wider than maxWidth, slice it cleanly
    if (ctx.measureText(word).width > maxWidth) {
      let chunk = '';
      for (let idx = 0; idx < word.length; idx++) {
        const ch = word[idx];
        if (ctx.measureText(chunk + ch).width <= maxWidth) {
          chunk += ch;
        } else {
          if (chunk) {
            lines.push(chunk);
            if (lines.length >= maxLines) {
              truncated = true;
              return;
            }
          }
          chunk = ch;
        }
      }
      current = chunk;
    } else {
      current = word;
    }
  };

  for (let i = 0; i < words.length; i++) {
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }
    pushWord(words[i]);
    if (truncated) break;
  }

  if (current) {
    if (lines.length < maxLines) {
      lines.push(current);
    } else {
      truncated = true;
    }
  }

  // Ellipsize last line if text was truncated
  if (truncated && lines.length > 0) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    lines[lines.length - 1] = `${last}…`;
  }

  const finalLines = lines.slice(0, maxLines);
  const visibleChars = finalLines.join(' ').replace(/…$/, '').length;
  return { lines: finalLines, truncated, visibleChars };
}

/**
 * Draws a razor-sharp integer-grid QR code directly onto the canvas with zero blur.
 */
function drawCrispQrCode(
  ctx: CanvasRenderingContext2D,
  content: string,
  x: number,
  y: number,
  boxSize: number
): void {
  const qr = QRCode.create(content, { errorCorrectionLevel: 'M' });
  const moduleCount = qr.modules.size;
  const quietModules = 1;
  const totalModules = moduleCount + quietModules * 2;
  const cellSize = Math.max(1, Math.floor(boxSize / totalModules));
  const renderedSize = cellSize * totalModules;

  const offsetX = Math.floor(x + (boxSize - renderedSize) / 2);
  const offsetY = Math.floor(y + (boxSize - renderedSize) / 2);

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(boxSize), Math.ceil(boxSize));

  ctx.fillStyle = '#000000';
  for (let row = 0; row < moduleCount; row++) {
    for (let col = 0; col < moduleCount; col++) {
      if (qr.modules.get(row, col)) {
        ctx.fillRect(
          offsetX + (col + quietModules) * cellSize,
          offsetY + (row + quietModules) * cellSize,
          cellSize,
          cellSize
        );
      }
    }
  }
}

interface TextBlockSpec {
  kind: 'name' | 'asset' | 'location' | 'custom';
  text: string;
}

/**
 * Renders a 1-bit monochrome thermal label onto the provided HTML5 canvas.
 * The exact same canvas is displayed in live previews and passed to Niimbot's ImageEncoder.
 */
export function renderLabelToCanvas(
  canvas: HTMLCanvasElement,
  payload: PrintLabelPayload,
  printer: PrinterLabelSettings,
  options: RenderLabelOptions
): LabelCanvasMetrics {
  const metrics = computeLabelCanvasMetrics(printer, {
    dpiOverride: options.dpiOverride,
    maxPrintheadPx: options.maxPrintheadPx,
    printDirection: options.printDirection,
  });

  canvas.width = metrics.widthPx;
  canvas.height = metrics.heightPx;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return metrics;

  const W = metrics.widthPx;
  const H = metrics.heightPx;
  const scale = metrics.dpi / 203;
  const pad = Math.max(8, Math.round(Math.min(W, H) * 0.045));

  // Pure white thermal background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'top';

  const qrUrl = buildHomeboxEntityUrl(options.serverUrl, payload.kind, payload.id);
  const effectiveCustomText = (
    options.customTextOverride !== undefined
      ? options.customTextOverride
      : printer.customText
  ).trim();

  const shouldShowQr = printer.fields.showQrCode && printer.layout !== 'text-only';
  const effectiveLayout = shouldShowQr ? printer.layout : 'text-only';

  const blocks: TextBlockSpec[] = [];
  if (printer.fields.showName && payload.name.trim()) {
    blocks.push({ kind: 'name', text: payload.name.trim() });
  }
  if (printer.fields.showAssetId && payload.assetId?.trim()) {
    blocks.push({ kind: 'asset', text: `ID: ${payload.assetId.trim()}` });
  }
  if (printer.fields.showLocation && payload.locationPath?.trim()) {
    blocks.push({ kind: 'location', text: payload.locationPath.trim() });
  }
  if (effectiveCustomText) {
    blocks.push({ kind: 'custom', text: effectiveCustomText });
  }

  const hasText = blocks.length > 0;

  let textRect = { x: pad, y: pad, w: W - pad * 2, h: H - pad * 2 };
  let centerText = false;

  if (effectiveLayout === 'qr-left' || effectiveLayout === 'qr-right') {
    if (!hasText) {
      const qrSize = Math.min(W - pad * 2, H - pad * 2);
      drawCrispQrCode(ctx, qrUrl, (W - qrSize) / 2, (H - qrSize) / 2, qrSize);
    } else {
      const maxQrByHeight = H - pad * 2;
      const maxQrByWidth = Math.floor((W - pad * 2) * 0.44);
      const qrSize = Math.max(48, Math.min(maxQrByHeight, maxQrByWidth));
      const gap = Math.max(8, Math.round(10 * scale));
      const qrY = Math.floor((H - qrSize) / 2);

      if (effectiveLayout === 'qr-left') {
        drawCrispQrCode(ctx, qrUrl, pad, qrY, qrSize);
        textRect = {
          x: pad + qrSize + gap,
          y: pad,
          w: W - pad * 2 - qrSize - gap,
          h: H - pad * 2,
        };
      } else {
        const qrX = W - pad - qrSize;
        drawCrispQrCode(ctx, qrUrl, qrX, qrY, qrSize);
        textRect = {
          x: pad,
          y: pad,
          w: W - pad * 2 - qrSize - gap,
          h: H - pad * 2,
        };
      }
    }
  } else if (effectiveLayout === 'qr-top') {
    centerText = true;
    if (!hasText) {
      const qrSize = Math.min(W - pad * 2, H - pad * 2);
      drawCrispQrCode(ctx, qrUrl, (W - qrSize) / 2, (H - qrSize) / 2, qrSize);
    } else {
      const maxQrByHeight = Math.floor((H - pad * 2) * 0.54);
      const maxQrByWidth = W - pad * 2;
      const qrSize = Math.max(48, Math.min(maxQrByHeight, maxQrByWidth));
      const gap = Math.max(6, Math.round(8 * scale));
      const qrX = Math.floor((W - qrSize) / 2);
      drawCrispQrCode(ctx, qrUrl, qrX, pad, qrSize);
      textRect = {
        x: pad,
        y: pad + qrSize + gap,
        w: W - pad * 2,
        h: H - pad * 2 - qrSize - gap,
      };
    }
  } else {
    // text-only
    centerText = false;
  }

  if (hasText && textRect.w > 20 && textRect.h > 16) {
    // Adaptive typography scaled to available text box height so 30x15mm, 50x30mm, and 50x80mm all look crisp
    const minDim = Math.min(textRect.w, textRect.h);
    const baseScale = Math.max(0.58, Math.min(1.55, (minDim / 180) * (1 / Math.sqrt(scale)) * scale));
    const sansFont = '"Plus Jakarta Sans", "Segoe UI", Arial, Helvetica, sans-serif';
    const monoFont = '"JetBrains Mono", "Consolas", "Courier New", monospace';

    const tryLayout = (multiplier: number) => {
      interface RenderedBlock {
        font: string;
        lines: string[];
        lineHeight: number;
        gapAfter: number;
        isRuleAbove?: boolean;
      }

      const isCompact = textRect.h < 105 * scale;
      const renderedByIndex: Array<RenderedBlock | null> = new Array(blocks.length).fill(null);

      // 1. Measure secondary blocks (asset ID, location, custom text) first so we know
      //    exactly how much vertical space remains for the primary item/location name.
      let secondaryHeight = 0;
      let nameIndex = -1;

      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (b.kind === 'name') {
          nameIndex = i;
          continue;
        }

        let fontSize: number;
        let weight: string;
        let family: string;
        let maxLines: number;
        let gapAfter: number;

        if (b.kind === 'asset') {
          fontSize = Math.max(11, Math.round(20 * baseScale * multiplier));
          weight = '700';
          family = monoFont;
          maxLines = 1;
          gapAfter = Math.max(3, Math.round(6 * baseScale * multiplier));
        } else if (b.kind === 'location') {
          fontSize = Math.max(11, Math.round(18 * baseScale * multiplier));
          weight = '600';
          family = sansFont;
          maxLines = isCompact ? 1 : 2;
          gapAfter = Math.max(3, Math.round(6 * baseScale * multiplier));
        } else {
          fontSize = Math.max(10, Math.round(17 * baseScale * multiplier));
          weight = '600';
          family = sansFont;
          maxLines = isCompact ? 1 : 2;
          gapAfter = 0;
        }

        const font = `${weight} ${fontSize}px ${family}`;
        ctx.font = font;
        const wrapped = wrapTextLines(ctx, b.text, textRect.w, maxLines);
        const lineHeight = Math.round(fontSize * 1.18);
        const isLast = i === blocks.length - 1;
        const blockGap = isLast ? 0 : gapAfter;
        const isRuleAbove = b.kind === 'custom' && i > 0 && !isCompact;

        if (wrapped.lines.length > 0) {
          secondaryHeight +=
            wrapped.lines.length * lineHeight + blockGap + (isRuleAbove ? 7 : 0);
          renderedByIndex[i] = {
            font,
            lines: wrapped.lines,
            lineHeight,
            gapAfter: blockGap,
            isRuleAbove,
          };
        }
      }

      // 2. Give the item/location name as many lines as actually fit in the remaining height
      //    rather than capping prematurely at 2 lines when there is open room on the label.
      let nameHeight = 0;
      let nameTruncated = false;
      let nameVisibleChars = 0;

      if (nameIndex >= 0) {
        const b = blocks[nameIndex];
        const fontSize = Math.max(13, Math.round(28 * baseScale * multiplier));
        const font = `700 ${fontSize}px ${sansFont}`;
        const lineHeight = Math.round(fontSize * 1.15);
        const isLast = nameIndex === blocks.length - 1;
        const blockGap = isLast
          ? 0
          : Math.max(4, Math.round(8 * baseScale * multiplier));

        const remainingHeight = Math.max(
          lineHeight,
          textRect.h - secondaryHeight - blockGap
        );
        const maxLines = Math.max(1, Math.floor(remainingHeight / lineHeight));

        ctx.font = font;
        const wrapped = wrapTextLines(ctx, b.text, textRect.w, maxLines);
        nameTruncated = wrapped.truncated;
        nameVisibleChars = wrapped.visibleChars;

        if (wrapped.lines.length > 0) {
          nameHeight = wrapped.lines.length * lineHeight + blockGap;
          renderedByIndex[nameIndex] = {
            font,
            lines: wrapped.lines,
            lineHeight,
            gapAfter: blockGap,
          };
        }
      }

      const rendered = renderedByIndex.filter((item): item is RenderedBlock => item !== null);
      return {
        rendered,
        totalHeight: secondaryHeight + nameHeight,
        nameTruncated,
        nameVisibleChars,
      };
    };

    // Prefer full size when everything fits cleanly; step down if the label overflows
    // vertically OR if a slightly smaller, still-crisp font prevents cutting off the name.
    const readableTruncateFloor = baseScale >= 0.95 ? 0.64 : 0.7;
    let chosen = tryLayout(1.0);

    if (chosen.totalHeight > textRect.h || chosen.nameTruncated) {
      let bestFitting = chosen.totalHeight <= textRect.h ? chosen : null;

      for (const mult of [0.92, 0.84, 0.76, 0.7, 0.64, 0.58]) {
        // Once we already have a layout that fits vertically, stop shrinking past
        // the crisp readability floor even if an exceptionally long name still truncates.
        if (bestFitting && mult < readableTruncateFloor) {
          break;
        }

        const cand = tryLayout(mult);
        if (cand.totalHeight <= textRect.h) {
          if (!bestFitting) {
            bestFitting = cand;
          } else if (!cand.nameTruncated && bestFitting.nameTruncated) {
            bestFitting = cand;
          } else if (
            cand.nameTruncated &&
            bestFitting.nameTruncated &&
            cand.nameVisibleChars > bestFitting.nameVisibleChars
          ) {
            bestFitting = cand;
          }

          if (!bestFitting.nameTruncated) {
            break;
          }
        } else if (!bestFitting) {
          chosen = cand;
        }
      }

      if (bestFitting) {
        chosen = bestFitting;
      }
    }

    let cursorY =
      textRect.y + Math.max(0, Math.floor((textRect.h - chosen.totalHeight) / 2));

    ctx.textAlign = centerText ? 'center' : 'left';
    const drawX = centerText ? Math.floor(textRect.x + textRect.w / 2) : Math.floor(textRect.x);

    for (const block of chosen.rendered) {
      if (block.isRuleAbove) {
        const ruleY = Math.floor(cursorY + 2);
        ctx.fillStyle = '#000000';
        ctx.fillRect(Math.floor(textRect.x), ruleY, Math.floor(textRect.w), Math.max(1, Math.round(scale)));
        cursorY += 7;
      }

      ctx.font = block.font;
      ctx.fillStyle = '#000000';
      for (const line of block.lines) {
        if (cursorY + block.lineHeight > textRect.y + textRect.h + 4) break;
        ctx.fillText(line, drawX, Math.floor(cursorY));
        cursorY += block.lineHeight;
      }
      cursorY += block.gapAfter;
    }

    ctx.textAlign = 'left';
  }

  // Convert antialiased text edges to crisp 1-bit monochrome thermal dots (threshold 165)
  // so the on-screen preview is 100% identical to what prints on the Niimbot B1.
  const imgData = ctx.getImageData(0, 0, W, H);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const bit = lum < 168 ? 0 : 255;
    d[i] = bit;
    d[i + 1] = bit;
    d[i + 2] = bit;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);

  return metrics;
}
