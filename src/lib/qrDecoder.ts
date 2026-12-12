import jsQR from 'jsqr';
import { extractAssetIdFromScannedCode } from './homeboxApi';

export interface ParsedHomeboxQr {
  rawCode: string;
  kind: 'item' | 'location' | 'asset' | 'unknown';
  id?: string;
  assetId?: string;
  isHomeboxLike: boolean;
}

const UUID_REGEX =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function parseHomeboxQrCode(
  rawCode: string,
  serverUrl?: string
): ParsedHomeboxQr {
  const trimmed = rawCode.trim();
  if (!trimmed) {
    return { rawCode: '', kind: 'unknown', isHomeboxLike: false };
  }

  let matchesConfiguredOrigin = false;
  if (serverUrl && /^https?:\/\//i.test(trimmed)) {
    try {
      const target = new URL(trimmed);
      const configured = new URL(serverUrl.trim());
      matchesConfiguredOrigin = target.origin.toLowerCase() === configured.origin.toLowerCase();
    } catch {
      // Ignore invalid URL
    }
  }

  const locationUuidMatch = trimmed.match(
    /\/locations?\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  if (locationUuidMatch?.[1]) {
    return {
      rawCode: trimmed,
      kind: 'location',
      id: locationUuidMatch[1],
      isHomeboxLike: true,
    };
  }

  const itemUuidMatch = trimmed.match(
    /\/(?:items?|entities|entity)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  if (itemUuidMatch?.[1]) {
    return {
      rawCode: trimmed,
      kind: 'item',
      id: itemUuidMatch[1],
      isHomeboxLike: true,
    };
  }

  const shortAssetMatch = trimmed.match(/\/(?:a|assets?)\/([^/?#]+)/i);
  if (shortAssetMatch?.[1]) {
    return {
      rawCode: trimmed,
      kind: 'asset',
      assetId: extractAssetIdFromScannedCode(trimmed),
      isHomeboxLike: true,
    };
  }

  const bareUuid = trimmed.match(UUID_REGEX);
  if (bareUuid && (matchesConfiguredOrigin || bareUuid[0] === trimmed)) {
    return {
      rawCode: trimmed,
      kind: 'item',
      id: bareUuid[0],
      isHomeboxLike: true,
    };
  }

  // Standard Homebox asset ID format (e.g., 000-296, 0012-0045)
  if (/^#?\d{2,5}-\d{2,5}$/.test(trimmed)) {
    return {
      rawCode: trimmed,
      kind: 'asset',
      assetId: extractAssetIdFromScannedCode(trimmed),
      isHomeboxLike: true,
    };
  }

  if (matchesConfiguredOrigin) {
    const extracted = extractAssetIdFromScannedCode(trimmed);
    if (extracted) {
      return {
        rawCode: trimmed,
        kind: 'asset',
        assetId: extracted,
        isHomeboxLike: true,
      };
    }
  }

  return {
    rawCode: trimmed,
    kind: 'unknown',
    isHomeboxLike: false,
  };
}

interface BarcodeDetectorLike {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
}

let cachedDetector: BarcodeDetectorLike | null | undefined;

function getNativeQrDetector(): BarcodeDetectorLike | null {
  if (cachedDetector !== undefined) return cachedDetector;
  if (typeof window === 'undefined') {
    cachedDetector = null;
    return null;
  }
  const Ctor = (
    window as unknown as {
      BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
    }
  ).BarcodeDetector;
  if (!Ctor) {
    cachedDetector = null;
    return null;
  }
  try {
    cachedDetector = new Ctor({ formats: ['qr_code'] });
    return cachedDetector;
  } catch {
    cachedDetector = null;
    return null;
  }
}

export async function decodeQrFromCanvas(
  canvas: HTMLCanvasElement
): Promise<string | null> {
  if (canvas.width < 16 || canvas.height < 16) return null;

  // 1. Fast native BarcodeDetector when supported (Chrome/Edge/Android)
  const detector = getNativeQrDetector();
  if (detector) {
    try {
      const results = await detector.detect(canvas);
      const hit = results.find((r) => typeof r.rawValue === 'string' && r.rawValue.trim());
      if (hit?.rawValue) {
        return hit.rawValue.trim();
      }
    } catch {
      // Fall through to jsQR
    }
  }

  // 2. Universal pure-JS jsQR fallback (works on Safari, Firefox, iOS, desktop)
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const decoded = jsQR(imgData.data, canvas.width, canvas.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (decoded?.data && decoded.data.trim()) {
      return decoded.data.trim();
    }
  } catch {
    // Ignore decode errors
  }

  return null;
}

function loadImageElement(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Unable to read image file.'));
    };
    img.src = url;
  });
}

export async function decodeQrFromImageFile(file: Blob): Promise<string | null> {
  try {
    const img = await loadImageElement(file);
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) return null;

    // Pass 1: Full frame scaled to at most 1400px (sharp enough for small printed Niimbot QR codes)
    const maxDim = 1400;
    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);

    const fullHit = await decodeQrFromCanvas(canvas);
    if (fullHit) return fullHit;

    // Pass 2: Center crop at higher detail if the photo is large (helps small QR stickers in wide shots)
    if (Math.max(natW, natH) > 1000) {
      const cropW = Math.round(natW * 0.6);
      const cropH = Math.round(natH * 0.6);
      const sx = Math.round((natW - cropW) / 2);
      const sy = Math.round((natH - cropH) / 2);
      const cropScale = Math.min(1, 1000 / Math.max(cropW, cropH));
      canvas.width = Math.max(1, Math.round(cropW * cropScale));
      canvas.height = Math.max(1, Math.round(cropH * cropScale));
      ctx.drawImage(img, sx, sy, cropW, cropH, 0, 0, canvas.width, canvas.height);
      const cropHit = await decodeQrFromCanvas(canvas);
      if (cropHit) return cropHit;
    }

    return null;
  } catch {
    return null;
  }
}

export async function encodeImageFileForAssistant(
  file: Blob,
  maxEdge = 1024,
  quality = 0.84
): Promise<{ base64: string; mimeType: string }> {
  const img = await loadImageElement(file);
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  const scale = Math.min(1, maxEdge / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas unavailable for image processing.');
  }
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Failed to encode photo for Gemini.');
  }
  return {
    base64: dataUrl.slice(commaIdx + 1),
    mimeType: 'image/jpeg',
  };
}
