import { useEffect, useState } from 'react';
import { Box, Folder, Package } from 'lucide-react';
import type { HomeboxSettings } from '../types/homebox';
import { fetchAttachmentBlobUrl } from '../lib/homeboxApi';

interface HomeboxImageProps {
  settings: HomeboxSettings;
  itemId: string;
  attachmentId?: string;
  alt: string;
  className?: string;
  iconSize?: number;
  borderless?: boolean;
  fallbackKind?: 'item' | 'location' | 'tote';
}

export function HomeboxImage({
  settings,
  itemId,
  attachmentId,
  alt,
  className = 'w-16 h-16 rounded-xl',
  iconSize = 22,
  borderless = false,
  fallbackKind = 'item',
}: HomeboxImageProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);

    if (!attachmentId || !settings.apiToken) {
      setSrc(null);
      return;
    }

    fetchAttachmentBlobUrl(settings, itemId, attachmentId).then((url) => {
      if (!active) return;
      if (url) {
        setSrc(url);
      } else {
        setSrc(null);
        setFailed(true);
      }
    });

    return () => {
      active = false;
    };
  }, [settings.serverUrl, settings.apiToken, itemId, attachmentId]);

  const borderClass = borderless ? '' : 'border border-white/[0.06]';

  if (!src || failed) {
    const isContainer = fallbackKind === 'location' || fallbackKind === 'tote';
    return (
      <div
        className={`${className} flex items-center justify-center bg-[#1C2028] ${borderClass} ${
          isContainer ? 'text-sky-400/80' : 'text-[#6B7280]'
        } shrink-0`}
        aria-label={alt}
      >
        {fallbackKind === 'tote' ? (
          <Box size={iconSize} strokeWidth={1.75} />
        ) : fallbackKind === 'location' ? (
          <Folder size={iconSize} strokeWidth={1.75} />
        ) : (
          <Package size={iconSize} strokeWidth={1.75} />
        )}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${className} object-cover bg-[#1C2028] ${borderClass} shrink-0`}
    />
  );
}
