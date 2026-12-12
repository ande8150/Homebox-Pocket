import type { ImageResizePreset } from '../types/homebox';

export interface ResizeResult {
  file: File;
  originalBytes: number;
  resizedBytes: number;
  wasResized: boolean;
}

export const IMAGE_RESIZE_PRESET_INFO: Record<
  ImageResizePreset,
  { label: string; detail: string; maxDim: number | null; quality: number }
> = {
  small: { label: 'Small', detail: 'Max 640px', maxDim: 640, quality: 0.75 },
  medium: { label: 'Medium', detail: 'Max 1280px', maxDim: 1280, quality: 0.82 },
  large: { label: 'Large', detail: 'Max 1920px', maxDim: 1920, quality: 0.88 },
  original: { label: 'Original', detail: 'No resize', maxDim: null, quality: 1 },
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function decodeImageSource(
  source: Blob
): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  drawRegion: (
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dw: number,
    dh: number
  ) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(source);
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
      drawRegion: (ctx, sx, sy, sw, sh, dw, dh) =>
        ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh),
      cleanup: () => bitmap.close(),
    };
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(source);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        drawRegion: (ctx, sx, sy, sw, sh, dw, dh) =>
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh),
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Unable to decode image for resizing.'));
    };
    img.src = url;
  });
}

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|heic|heif|avif|bmp)$/i;

export function inferImageMimeType(blob: Blob, fileName = ''): string {
  const rawType = (blob.type || '').trim().toLowerCase();
  if (rawType === 'image/jpg') return 'image/jpeg';
  if (rawType.startsWith('image/')) return rawType;
  const lowerName = fileName.trim().toLowerCase();
  if (lowerName.endsWith('.png')) return 'image/png';
  if (lowerName.endsWith('.webp')) return 'image/webp';
  if (lowerName.endsWith('.heic')) return 'image/heic';
  if (lowerName.endsWith('.heif')) return 'image/heif';
  if (lowerName.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

/**
 * Resizes an image file on the client using HTML5 Canvas according to the user's
 * Settings preset. Falls back to the original file if resizing is not applicable.
 */
export async function resizeImageFile(
  file: File,
  preset: ImageResizePreset
): Promise<ResizeResult> {
  const originalBytes = file.size;
  const spec = IMAGE_RESIZE_PRESET_INFO[preset];
  const looksLikeImage =
    file.type.startsWith('image/') ||
    ((!file.type || file.type === 'application/octet-stream') && IMAGE_EXT_REGEX.test(file.name));

  if (!spec || spec.maxDim === null || !looksLikeImage || file.type === 'image/gif') {
    return { file, originalBytes, resizedBytes: originalBytes, wasResized: false };
  }

  try {
    const decoded = await decodeImageSource(file);
    try {
      const longest = Math.max(decoded.width, decoded.height);
      const scale = longest > spec.maxDim ? spec.maxDim / longest : 1;
      const targetW = Math.max(1, Math.round(decoded.width * scale));
      const targetH = Math.max(1, Math.round(decoded.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          return { file, originalBytes, resizedBytes: originalBytes, wasResized: false };
        }

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        decoded.draw(ctx, targetW, targetH);

        const outputMime = file.type === 'image/png' && scale === 1 ? 'image/png' : 'image/jpeg';
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, outputMime, spec.quality)
        );

        if (!blob) {
          return { file, originalBytes, resizedBytes: originalBytes, wasResized: false };
        }

        // If no downscale happened and re-encoding made the file larger, keep original
        if (scale === 1 && blob.size >= originalBytes) {
          return { file, originalBytes, resizedBytes: originalBytes, wasResized: false };
        }

        const baseName = file.name.replace(/\.[^.]+$/, '') || 'photo';
        const ext = outputMime === 'image/png' ? 'png' : 'jpg';
        const resizedFile = new File([blob], `${baseName}.${ext}`, {
          type: outputMime,
          lastModified: Date.now(),
        });

        return {
          file: resizedFile,
          originalBytes,
          resizedBytes: resizedFile.size,
          wasResized: true,
        };
      } finally {
        // Immediately release GPU/RAM canvas backing buffer on mobile browsers
        canvas.width = 0;
        canvas.height = 0;
      }
    } finally {
      decoded.cleanup();
    }
  } catch {
    return { file, originalBytes, resizedBytes: originalBytes, wasResized: false };
  }
}

/**
 * Crops a normalized [ymin, xmin, ymax, xmax] (0-1000) bounding box out of a source photo
 * with ~8% visual padding so each detected item in a multi-item photo gets a clean thumbnail.
 * Returns null if the box is invalid or covers virtually the entire frame.
 */
export async function cropImageByBox2d(
  sourceBlob: Blob,
  box2d: [number, number, number, number],
  preset: ImageResizePreset
): Promise<Blob | null> {
  const [rawYmin, rawXmin, rawYmax, rawXmax] = box2d;
  if (
    !Number.isFinite(rawYmin) ||
    !Number.isFinite(rawXmin) ||
    !Number.isFinite(rawYmax) ||
    !Number.isFinite(rawXmax)
  ) {
    return null;
  }

  const ymin = Math.max(0, Math.min(1000, rawYmin));
  const xmin = Math.max(0, Math.min(1000, rawXmin));
  const ymax = Math.max(0, Math.min(1000, rawYmax));
  const xmax = Math.max(0, Math.min(1000, rawXmax));

  const boxW = xmax - xmin;
  const boxH = ymax - ymin;
  if (boxW < 15 || boxH < 15) return null;

  // Add ~8% visual margin around the item
  const padX = boxW * 0.08;
  const padY = boxH * 0.08;
  const paddedXmin = Math.max(0, xmin - padX);
  const paddedYmin = Math.max(0, ymin - padY);
  const paddedXmax = Math.min(1000, xmax + padX);
  const paddedYmax = Math.min(1000, ymax + padY);

  const spec = IMAGE_RESIZE_PRESET_INFO[preset] || IMAGE_RESIZE_PRESET_INFO.medium;

  try {
    const decoded = await decodeImageSource(sourceBlob);
    try {
      const sx = Math.floor((paddedXmin / 1000) * decoded.width);
      const sy = Math.floor((paddedYmin / 1000) * decoded.height);
      const sw = Math.max(16, Math.min(decoded.width - sx, Math.ceil(((paddedXmax - paddedXmin) / 1000) * decoded.width)));
      const sh = Math.max(16, Math.min(decoded.height - sy, Math.ceil(((paddedYmax - paddedYmin) / 1000) * decoded.height)));

      const longest = Math.max(sw, sh);
      const maxDim = spec.maxDim ?? 1920;
      const scale = longest > maxDim ? maxDim / longest : 1;
      const dw = Math.max(16, Math.round(sw * scale));
      const dh = Math.max(16, Math.round(sh * scale));

      const canvas = document.createElement('canvas');
      canvas.width = dw;
      canvas.height = dh;
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        decoded.drawRegion(ctx, sx, sy, sw, sh, dw, dh);

        const quality = spec.quality < 1 ? spec.quality : 0.9;
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', quality)
        );
        return blob;
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    } finally {
      decoded.cleanup();
    }
  } catch {
    return null;
  }
}

/**
 * Produces a lightweight, Gemini-compatible JPEG copy (max 1024px) for fast, reliable
 * bulk AI analysis regardless of the user's upload preset or device gallery MIME quirks.
 */
export async function prepareImageForAiAnalysis(
  sourceBlob: Blob,
  fileName = 'photo.jpg'
): Promise<File> {
  const baseName = fileName.replace(/\.[^.]+$/, '') || 'photo';
  const fallbackMime = inferImageMimeType(sourceBlob, fileName);

  try {
    const decoded = await decodeImageSource(sourceBlob);
    try {
      const longest = Math.max(decoded.width, decoded.height);
      const maxDim = 1024;
      const scale = longest > maxDim ? maxDim / longest : 1;
      const targetW = Math.max(1, Math.round(decoded.width * scale));
      const targetH = Math.max(1, Math.round(decoded.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          return new File([sourceBlob], `${baseName}.jpg`, {
            type: fallbackMime,
            lastModified: Date.now(),
          });
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        decoded.draw(ctx, targetW, targetH);

        const jpegBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', 0.8)
        );
        if (jpegBlob && jpegBlob.size > 0) {
          return new File([jpegBlob], `${baseName}.jpg`, {
            type: 'image/jpeg',
            lastModified: Date.now(),
          });
        }
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    } finally {
      decoded.cleanup();
    }
  } catch {
    // Fall back to original blob with normalized image MIME type (e.g., HEIC on desktop browsers)
  }

  return new File([sourceBlob], fileName || `${baseName}.jpg`, {
    type: fallbackMime,
    lastModified: Date.now(),
  });
}
