import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  Check,
  FileUp,
  FolderTree,
  ImagePlus,
  Loader2,
  Minus,
  Package,
  Paperclip,
  Plus,
  Printer,
  QrCode,
  Save,
  Star,
  Trash2,
} from 'lucide-react';
import type {
  HomeboxAttachment,
  HomeboxEntityType,
  HomeboxItemDetail,
  HomeboxLabelTreeNode,
  HomeboxLocationSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
  PrintLabelPayload,
} from '../types/homebox';
import {
  deleteItem,
  deleteItemAttachment,
  deleteLocation,
  formatEntityTypeName,
  getItem,
  getLocationDetail,
  patchCachedItemDetail,
  removeCachedItem,
  setItemPrimaryAttachment,
  updateItemSafe,
  updateLocationSafe,
  uploadItemAttachment,
} from '../lib/homeboxApi';
import { formatBytes, resizeImageFile } from '../lib/imageResize';
import {
  enqueueOfflineOperation,
  isCurrentlyOffline,
  isOfflineOrNetworkError,
} from '../lib/offlineQueue';
import {
  collectDescendantLocationIds,
  findLocationTreeNode,
  flattenLabelTree,
} from '../lib/treeUtils';
import { HomeboxImage } from './HomeboxImage';
import { ImageLightbox } from './ImageLightbox';
import type { LightboxImageItem } from './ImageLightbox';
import { LocationBreadcrumb, resolveLocationTrail } from './LocationBreadcrumb';
import { QRScannerModal } from './QRScannerModal';
import { useBackHandler } from '../hooks/useBackNavigation';

interface ItemDetailViewProps {
  itemId: string;
  entityKind?: 'item' | 'location';
  settings: HomeboxSettings;
  locations: HomeboxLocationSummary[];
  locationTree?: HomeboxLocationTreeNode[];
  locationAncestorMap: Map<string, HomeboxLocationTreeNode[]>;
  labelTree: HomeboxLabelTreeNode[];
  entityTypes: HomeboxEntityType[];
  onClose: () => void;
  onNavigateToLocation: (locationId: string) => void;
  onPrintLabel: (payload: PrintLabelPayload) => void;
  onChanged: () => void;
  onDeleted?: (deletedId: string) => void;
}

export function ItemDetailView({
  itemId,
  entityKind = 'item',
  settings,
  locations,
  locationTree = [],
  locationAncestorMap,
  labelTree,
  entityTypes,
  onClose,
  onNavigateToLocation,
  onPrintLabel,
  onChanged,
  onDeleted,
}: ItemDetailViewProps) {
  const [item, setItem] = useState<HomeboxItemDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedEntityTypeId, setSelectedEntityTypeId] = useState('');
  const [name, setName] = useState('');
  const [assetId, setAssetId] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [modelNumber, setModelNumber] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [locationId, setLocationId] = useState('');
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [notes, setNotes] = useState('');

  const [savingQty, setSavingQty] = useState(false);
  const [savingForm, setSavingForm] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [settingFeaturedId, setSettingFeaturedId] = useState<string | null>(null);
  const [confirmDeleteAttachment, setConfirmDeleteAttachment] =
    useState<HomeboxAttachment | null>(null);
  const [deletingAttachment, setDeletingAttachment] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [resolvedSizes, setResolvedSizes] = useState<Record<string, number>>({});

  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadFileInputRef = useRef<HTMLInputElement>(null);
  const flatLabels = useMemo(() => flattenLabelTree(labelTree), [labelTree]);
  const isLocationMode = entityKind === 'location';

  const canEditEntityType = useMemo(
    () =>
      entityTypes.length > 0 &&
      !entityTypes.every((et) => et.id.startsWith('legacy-')),
    [entityTypes]
  );

  useBackHandler(qrScannerOpen, () => setQrScannerOpen(false));

  useBackHandler(confirmDeleteOpen, () => {
    if (!deleting) setConfirmDeleteOpen(false);
  });

  useBackHandler(Boolean(confirmDeleteAttachment), () => {
    if (!deletingAttachment) setConfirmDeleteAttachment(null);
  });

  const loadItemDetail = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = isLocationMode
        ? await getLocationDetail(settings, itemId)
        : await getItem(settings, itemId);
      setItem(data);
      setSelectedEntityTypeId(data.entityTypeId || data.entityType?.id || '');
      setName(data.name || '');
      setAssetId(data.assetId || '');
      setManufacturer(data.manufacturer || '');
      setModelNumber(data.modelNumber || '');
      setSerialNumber(data.serialNumber || '');
      setDescription(data.description || '');
      setQuantity(typeof data.quantity === 'number' ? data.quantity : 1);
      setLocationId(data.location?.id || data.parent?.id || '');
      setSelectedLabelIds((data.labels || data.tags || []).map((l) => l.id));
      setNotes(data.notes || '');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isLocationMode
          ? 'Failed to load location details.'
          : 'Failed to load item details.'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadItemDetail();
  }, [itemId, entityKind, settings.serverUrl, settings.apiToken]);

  const flashSaved = (msg: string) => {
    setSavedNotice(msg);
    window.setTimeout(() => setSavedNotice(null), 2800);
  };

  const handleQuickQuantity = async (delta: number) => {
    if (savingQty || !item) return;
    const nextQty = Math.max(0, quantity + delta);
    setQuantity(nextQty);
    setSavingQty(true);
    setError(null);
    const queueQtyUpdate = async () => {
      await enqueueOfflineOperation({
        kind: 'update_item',
        label: `Set "${item.name}" quantity to ${nextQty}`,
        itemId: item.id,
        patch: { quantity: nextQty },
      });
      setItem((prev) => (prev ? { ...prev, quantity: nextQty } : prev));
      patchCachedItemDetail(settings.serverUrl, item.id, (prev) => ({
        ...prev,
        quantity: nextQty,
      }));
      onChanged();
      flashSaved(`Quantity queued (${nextQty}) — will sync online`);
    };

    try {
      if (isCurrentlyOffline()) {
        await queueQtyUpdate();
        return;
      }
      const updated = await updateItemSafe(settings, item.id, { quantity: nextQty });
      setItem(updated);
      setQuantity(typeof updated.quantity === 'number' ? updated.quantity : nextQty);
      onChanged();
      flashSaved(`Quantity saved (${nextQty})`);
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        await queueQtyUpdate();
        return;
      }
      setQuantity(item.quantity);
      setError(err instanceof Error ? err.message : 'Failed to update quantity.');
    } finally {
      setSavingQty(false);
    }
  };

  const toggleLabel = (id: string) => {
    setSelectedLabelIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const selectedEntityType = useMemo(
    () =>
      entityTypes.find((et) => et.id === selectedEntityTypeId) ||
      (item?.entityType?.id
        ? entityTypes.find((et) => et.id === item.entityType?.id)
        : undefined) ||
      null,
    [entityTypes, selectedEntityTypeId, item?.entityType?.id]
  );

  const isLocationEntity = selectedEntityType
    ? Boolean(selectedEntityType.isLocation)
    : Boolean(item?.isLocation || item?.entityType?.isLocation || isLocationMode);

  const handleSaveChanges = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item || !name.trim()) return;
    setSavingForm(true);
    setError(null);
    const resolvedTypeId = canEditEntityType
      ? selectedEntityTypeId || selectedEntityType?.id || undefined
      : undefined;
    const patch = {
      name: name.trim(),
      assetId: assetId.trim(),
      ...(resolvedTypeId ? { entityTypeId: resolvedTypeId, isLocation: isLocationEntity } : {}),
      ...(isLocationEntity
        ? {}
        : {
            manufacturer: manufacturer.trim(),
            modelNumber: modelNumber.trim(),
            serialNumber: serialNumber.trim(),
            quantity,
          }),
      description,
      locationId,
      labelIds: selectedLabelIds,
      notes,
    };

    const queueSaveOffline = async () => {
      await enqueueOfflineOperation({
        kind: 'update_item',
        label: `Update "${patch.name}"`,
        itemId: item.id,
        patch,
      });
      const resolvedLoc = locations.find((l) => l.id === locationId);
      const resolvedLabels = flatLabels
        .filter((l) => selectedLabelIds.includes(l.id))
        .map((l) => ({ id: l.id, name: l.name, color: l.color }));
      const applyOptimistic = (prev: HomeboxItemDetail): HomeboxItemDetail => ({
        ...prev,
        name: patch.name,
        assetId: patch.assetId,
        ...(resolvedTypeId
          ? {
              entityTypeId: resolvedTypeId,
              isLocation: isLocationEntity,
              entityType: selectedEntityType
                ? {
                    id: selectedEntityType.id,
                    name: selectedEntityType.name,
                    isLocation: selectedEntityType.isLocation,
                  }
                : prev.entityType,
            }
          : {}),
        ...(patch.manufacturer !== undefined ? { manufacturer: patch.manufacturer } : {}),
        ...(patch.modelNumber !== undefined ? { modelNumber: patch.modelNumber } : {}),
        ...(patch.serialNumber !== undefined ? { serialNumber: patch.serialNumber } : {}),
        description: patch.description,
        ...(patch.quantity !== undefined ? { quantity: patch.quantity } : {}),
        notes: patch.notes,
        location: resolvedLoc
          ? { id: resolvedLoc.id, name: resolvedLoc.name }
          : locationId
            ? prev.location
            : null,
        labels: resolvedLabels,
      });
      setItem((prev) => (prev ? applyOptimistic(prev) : prev));
      patchCachedItemDetail(settings.serverUrl, item.id, applyOptimistic);
      onChanged();
      flashSaved('Saved to offline queue — will sync online');
    };

    try {
      if (isCurrentlyOffline()) {
        await queueSaveOffline();
        return;
      }
      const updated = isLocationMode
        ? await updateLocationSafe(settings, item.id, patch)
        : await updateItemSafe(settings, item.id, patch);
      setItem(updated);
      if (updated.entityTypeId || updated.entityType?.id) {
        setSelectedEntityTypeId(updated.entityTypeId || updated.entityType?.id || '');
      }
      onChanged();
      flashSaved('All changes saved');
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        await queueSaveOffline();
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to save changes.');
    } finally {
      setSavingForm(false);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawFile = e.target.files?.[0];
    if (!rawFile || !item) return;
    setUploadingPhoto(true);
    setError(null);
    let uploadFile: File | null = null;
    let isPrimary = false;
    const isImage = rawFile.type.startsWith('image/');
    try {
      let wasResized = false;
      let originalBytes = rawFile.size;
      let resizedBytes = rawFile.size;

      if (isImage) {
        const resized = await resizeImageFile(rawFile, settings.imageResizePreset);
        uploadFile = resized.file;
        wasResized = resized.wasResized;
        originalBytes = resized.originalBytes;
        resizedBytes = resized.resizedBytes;
        const hasPhotos = (item.attachments || []).some((a) => a.type === 'photo');
        isPrimary = !hasPhotos;
      } else {
        uploadFile = rawFile;
        isPrimary = false;
      }

      if (isCurrentlyOffline()) {
        await enqueueOfflineOperation({
          kind: 'upload_attachment',
          label: `Upload attachment for "${item.name}"`,
          itemId: item.id,
          photo: {
            name: uploadFile.name || (isImage ? 'photo.jpg' : 'attachment'),
            type: uploadFile.type || (isImage ? 'image/jpeg' : 'application/octet-stream'),
            lastModified: uploadFile.lastModified || Date.now(),
            blob: uploadFile,
            isPrimary,
          },
        });
        flashSaved('Attachment queued — will upload when online');
        return;
      }

      await uploadItemAttachment(
        settings,
        item.id,
        uploadFile,
        isPrimary,
        isImage ? 'photo' : 'attachment'
      );
      await loadItemDetail();
      onChanged();
      flashSaved(
        isImage
          ? wasResized
            ? `Photo attached (${formatBytes(originalBytes)} → ${formatBytes(resizedBytes)})`
            : `Photo attached (${formatBytes(originalBytes)})`
          : `File attached (${formatBytes(originalBytes)})`
      );
    } catch (err) {
      if (uploadFile && isOfflineOrNetworkError(err)) {
        await enqueueOfflineOperation({
          kind: 'upload_attachment',
          label: `Upload attachment for "${item.name}"`,
          itemId: item.id,
          photo: {
            name: uploadFile.name || (isImage ? 'photo.jpg' : 'attachment'),
            type: uploadFile.type || (isImage ? 'image/jpeg' : 'application/octet-stream'),
            lastModified: uploadFile.lastModified || Date.now(),
            blob: uploadFile,
            isPrimary,
          },
        });
        flashSaved('Attachment queued — will upload when online');
        return;
      }
      setError(err instanceof Error ? err.message : 'Attachment upload failed.');
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (uploadInputRef.current) uploadInputRef.current.value = '';
      if (uploadFileInputRef.current) uploadFileInputRef.current.value = '';
    }
  };

  const handleConfirmDelete = async () => {
    if (!item) return;
    setDeleting(true);
    setError(null);
    const queueDeleteOffline = async () => {
      await enqueueOfflineOperation({
        kind: 'delete_item',
        label: `Delete "${item.name}"`,
        itemId: item.id,
      });
      removeCachedItem(settings.serverUrl, item.id);
      onChanged();
      onDeleted?.(item.id);
      onClose();
    };
    try {
      if (isCurrentlyOffline()) {
        await queueDeleteOffline();
        return;
      }
      if (isLocationMode) {
        await deleteLocation(settings, item.id);
      } else {
        await deleteItem(settings, item.id);
      }
      removeCachedItem(settings.serverUrl, item.id);
      onChanged();
      onDeleted?.(item.id);
      onClose();
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        await queueDeleteOffline();
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : isLocationEntity
          ? 'Failed to delete location.'
          : 'Failed to delete item.'
      );
      setDeleting(false);
      setConfirmDeleteOpen(false);
    }
  };

  const refreshItemSilently = async (): Promise<HomeboxItemDetail | null> => {
    try {
      const fresh = isLocationMode
        ? await getLocationDetail(settings, itemId)
        : await getItem(settings, itemId);
      setItem(fresh);
      return fresh;
    } catch {
      return null;
    }
  };

  const handleSetFeaturedAttachment = async (att: HomeboxAttachment) => {
    if (!item || settingFeaturedId) return;
    if (isCurrentlyOffline()) {
      setError('You must be online to change the featured picture.');
      return;
    }
    setSettingFeaturedId(att.id);
    setError(null);
    try {
      await setItemPrimaryAttachment(settings, item.id, {
        id: att.id,
        title: att.title,
        type: att.type || 'photo',
      });
      const fresh = await refreshItemSilently();
      if (!fresh) {
        // Optimistic fallback if refresh failed transiently
        setItem((prev) =>
          prev
            ? {
                ...prev,
                imageId: att.id,
                thumbnailId: att.thumbnail?.id || att.id,
                attachments: (prev.attachments || []).map((a) => ({
                  ...a,
                  primary: a.id === att.id,
                })),
              }
            : prev
        );
      }
      onChanged();
      flashSaved('Featured picture updated');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to set featured picture.'
      );
    } finally {
      setSettingFeaturedId(null);
    }
  };

  const handleConfirmDeleteAttachment = async () => {
    if (!item || !confirmDeleteAttachment || deletingAttachment) return;
    if (isCurrentlyOffline()) {
      setError('You must be online to delete attachments.');
      setConfirmDeleteAttachment(null);
      return;
    }
    const target = confirmDeleteAttachment;
    setDeletingAttachment(true);
    setError(null);
    try {
      await deleteItemAttachment(settings, item.id, target.id, target.thumbnail?.id);
      const fresh = await refreshItemSilently();
      const nextAttachments = fresh
        ? fresh.attachments || []
        : (item.attachments || []).filter((a) => a.id !== target.id);
      if (!fresh) {
        setItem((prev) => {
          if (!prev) return prev;
          const remaining = (prev.attachments || []).filter((a) => a.id !== target.id);
          const nextPrimary =
            remaining.find((a) => a.primary) ||
            remaining.find((a) => isImageAttachment(a));
          const deletedWasHero =
            prev.imageId === target.id ||
            prev.thumbnailId === target.id ||
            (target.thumbnail?.id &&
              (prev.imageId === target.thumbnail.id ||
                prev.thumbnailId === target.thumbnail.id));
          return {
            ...prev,
            imageId: deletedWasHero ? nextPrimary?.id : prev.imageId,
            thumbnailId: deletedWasHero
              ? nextPrimary?.thumbnail?.id || nextPrimary?.id
              : prev.thumbnailId,
            attachments: remaining,
          };
        });
      }
      const remainingImages = nextAttachments.filter((a) => isImageAttachment(a));
      if (lightboxIndex !== null) {
        if (remainingImages.length === 0) {
          setLightboxIndex(null);
        } else if (lightboxIndex >= remainingImages.length) {
          setLightboxIndex(remainingImages.length - 1);
        }
      }
      setConfirmDeleteAttachment(null);
      onChanged();
      flashSaved('Attachment deleted');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete attachment.');
      setConfirmDeleteAttachment(null);
    } finally {
      setDeletingAttachment(false);
    }
  };

  const locationTrail = useMemo(
    () =>
      resolveLocationTrail(
        item?.location?.id || item?.parent?.id || locationId,
        item?.location || item?.parent,
        locationAncestorMap
      ),
    [item, locationId, locationAncestorMap]
  );

  const isImageAttachment = (att: {
    type?: string;
    mimeType?: string;
    thumbnail?: { id?: string };
    title?: string;
  }) => {
    if (att.mimeType) return att.mimeType.startsWith('image/');
    if (att.type === 'photo') return true;
    if (att.thumbnail?.id) return true;
    return /\.(jpe?g|png|webp|gif|heic|avif)$/i.test(att.title || '');
  };

  const featuredAttachment = useMemo(() => {
    const atts = item?.attachments || [];
    if (atts.length === 0) return null;
    const explicitPrimary = atts.find((a) => a.primary);
    if (explicitPrimary) return explicitPrimary;
    if (item?.imageId) {
      const byImageId = atts.find(
        (a) => a.id === item.imageId || a.thumbnail?.id === item.imageId
      );
      if (byImageId) return byImageId;
    }
    if (item?.thumbnailId) {
      const byThumbId = atts.find(
        (a) => a.id === item.thumbnailId || a.thumbnail?.id === item.thumbnailId
      );
      if (byThumbId) return byThumbId;
    }
    return atts.find((a) => isImageAttachment(a)) || null;
  }, [item]);

  const primaryAttachmentId =
    featuredAttachment?.id ||
    item?.imageId ||
    item?.thumbnailId ||
    item?.attachments?.find((a) => a.primary)?.id ||
    item?.attachments?.find((a) => a.type === 'photo' || a.mimeType?.startsWith('image/'))?.id;

  const heroThumbnailId =
    featuredAttachment?.thumbnail?.id ||
    featuredAttachment?.id ||
    item?.thumbnailId ||
    item?.imageId;

  const lightboxImages = useMemo<LightboxImageItem[]>(() => {
    if (!item) return [];
    const fromAttachments: LightboxImageItem[] = (item.attachments || [])
      .filter((att) => isImageAttachment(att))
      .map((att) => ({
        attachmentId: att.id,
        title: att.title || item.name || 'Attachment',
        sizeBytes: att.sizeBytes ?? att.size ?? att.fileSize,
        mimeType: att.mimeType,
      }));

    if (fromAttachments.length > 0) return fromAttachments;
    if (primaryAttachmentId) {
      return [
        {
          attachmentId: primaryAttachmentId,
          title: item.name || 'Item Photo',
        },
      ];
    }
    return [];
  }, [item, primaryAttachmentId]);

  const entityTypeLabel =
    formatEntityTypeName(selectedEntityType?.name || item?.entityType?.name) ||
    (isLocationEntity ? 'Location' : 'Item');

  // Prevent selecting self or any descendant location as parent (avoids circular nesting)
  const blockedParentLocationIds = useMemo(() => {
    const blocked = new Set<string>();
    if (!item?.id) return blocked;
    blocked.add(item.id);
    if (isLocationEntity && locationTree.length > 0) {
      const selfNode = findLocationTreeNode(locationTree, item.id);
      if (selfNode) {
        for (const descId of collectDescendantLocationIds(selfNode)) {
          blocked.add(descId);
        }
      }
    }
    return blocked;
  }, [item?.id, isLocationEntity, locationTree]);

  const selectableParentLocations = useMemo(() => {
    return locations
      .filter((loc) => !blockedParentLocationIds.has(loc.id))
      .map((loc) => {
        const trail = locationAncestorMap.get(loc.id);
        const pathLabel =
          trail && trail.length > 0 ? trail.map((t) => t.name).join(' › ') : loc.name;
        return { ...loc, pathLabel };
      })
      .sort((a, b) => a.pathLabel.localeCompare(b.pathLabel, undefined, { numeric: true }));
  }, [locations, blockedParentLocationIds, locationAncestorMap]);

  const openLightboxForAttachment = (attachmentId?: string) => {
    if (!attachmentId || lightboxImages.length === 0) return;
    const idx = lightboxImages.findIndex((img) => img.attachmentId === attachmentId);
    setLightboxIndex(idx >= 0 ? idx : 0);
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#0B0D10] overflow-y-auto">
      {/* Minimal Context Header with Full Clickable Location Hierarchy */}
      <header className="sticky top-0 z-20 bg-[#0B0D10]/95 backdrop-blur-md border-b border-white/[0.08] pt-safe">
        <div className="max-w-3xl mx-auto px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <h2 className="text-base font-bold text-[#F3F5F8] truncate">
              {loading
                ? isLocationMode
                  ? 'Loading location...'
                  : 'Loading item...'
                : item?.name || (isLocationMode ? 'Edit Location' : 'Item Detail')}
            </h2>
            {!loading && item && (
              <LocationBreadcrumb
                trail={locationTrail}
                lastClickable
                onSelectLocation={(locId) => {
                  onClose();
                  onNavigateToLocation(locId);
                }}
              />
            )}
          </div>

          {!loading && item && (
            <button
              type="button"
              onClick={() =>
                onPrintLabel({
                  kind: isLocationEntity ? 'location' : 'item',
                  id: item.id,
                  name: name.trim() || item.name,
                  locationPath:
                    locationTrail.length > 0
                      ? locationTrail.map((t) => t.name).join(' › ')
                      : item.location?.name || '',
                  assetId: assetId.trim() || item.assetId || '',
                  entityTypeName: entityTypeLabel,
                })
              }
              aria-label={`Print label for ${item.name}`}
              title="Print Label"
              className="min-w-[44px] min-h-[44px] rounded-xl bg-[#14171D] hover:bg-[#1C2028] border border-white/[0.1] hover:border-amber-500/50 text-amber-400 flex items-center justify-center shrink-0 transition-colors"
            >
              <Printer size={19} />
            </button>
          )}
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 pt-4 pb-32">
        {error && (
          <div className="mb-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 p-3.5 flex items-center gap-2.5 text-sm text-rose-200">
            <AlertCircle size={18} className="text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {savedNotice && (
          <div className="mb-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 p-3 flex items-center gap-2 text-sm text-emerald-300">
            <Check size={16} className="shrink-0" />
            <span>{savedNotice}</span>
          </div>
        )}

        {loading && (
          <div className="py-16 flex flex-col items-center gap-3 text-[#8E96A4]">
            <Loader2 size={28} className="animate-spin text-amber-400" />
            <p className="text-sm">
              {isLocationMode ? 'Fetching location details...' : 'Fetching full item record...'}
            </p>
          </div>
        )}

        {!loading && item && (
          <form id="item-detail-form" onSubmit={handleSaveChanges} className="space-y-6">
            {/* Hero Header Card: Prominent Image, Full-Width Wrapping Name, & Quantity */}
            <div className="rounded-2xl bg-[#14171D] border border-white/[0.07] p-4 space-y-4">
              {/* Featured Image */}
              {primaryAttachmentId && lightboxImages.length > 0 ? (
                <button
                  type="button"
                  onClick={() => openLightboxForAttachment(primaryAttachmentId)}
                  aria-label={`View ${item.name} photo full screen`}
                  className="block w-full rounded-2xl overflow-hidden focus-visible:outline-2 focus-visible:outline-amber-400 hover:ring-2 hover:ring-amber-400/60 transition-all cursor-zoom-in"
                >
                  <HomeboxImage
                    settings={settings}
                    itemId={item.id}
                    attachmentId={primaryAttachmentId || heroThumbnailId}
                    alt={item.name}
                    className="w-full h-56 sm:h-72 rounded-2xl"
                    iconSize={40}
                  />
                </button>
              ) : (
                <HomeboxImage
                  settings={settings}
                  itemId={item.id}
                  attachmentId={primaryAttachmentId || heroThumbnailId}
                  alt={item.name}
                  className="w-full h-36 sm:h-44 rounded-2xl"
                  iconSize={36}
                />
              )}

              {/* Full-Width Wrapping Item Name Row */}
              <div className="space-y-1.5">
                {(isLocationEntity || item.assetId) && (
                  <div className="flex items-center gap-2 flex-wrap">
                    {isLocationEntity && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/35 text-[11px] font-semibold">
                        <FolderTree size={11} />
                        <span>{entityTypeLabel}</span>
                      </span>
                    )}
                    {item.assetId && (
                      <span className="font-mono tabular-nums text-xs text-amber-300/90">
                        Asset #{item.assetId}
                      </span>
                    )}
                  </div>
                )}
                <h1 className="text-xl font-bold text-[#F3F5F8] leading-snug break-words">
                  {item.name}
                </h1>
              </div>

              {/* Instant-Save Quantity Stepper (Item entities only) */}
              {!isLocationEntity && (
                <div className="flex items-center justify-between gap-3 pt-3 border-t border-white/[0.06]">
                  <span className="text-xs font-medium text-[#8E96A4]">
                    Quantity (instant save)
                  </span>
                  <div className="flex items-center gap-2 bg-[#0B0D10] border border-white/[0.08] rounded-xl p-1">
                    <button
                      type="button"
                      onClick={() => handleQuickQuantity(-1)}
                      disabled={savingQty || quantity <= 0}
                      aria-label="Decrease quantity"
                      className="min-w-[44px] min-h-[44px] rounded-lg bg-[#181C24] hover:bg-[#232935] text-[#F3F5F8] flex items-center justify-center disabled:opacity-40 transition-colors"
                    >
                      <Minus size={18} />
                    </button>
                    <div className="min-w-[44px] text-center font-mono tabular-nums text-lg font-bold text-amber-300">
                      {savingQty ? <Loader2 size={16} className="animate-spin mx-auto" /> : quantity}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleQuickQuantity(1)}
                      disabled={savingQty}
                      aria-label="Increase quantity"
                      className="min-w-[44px] min-h-[44px] rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D10] flex items-center justify-center disabled:opacity-40 transition-colors"
                    >
                      <Plus size={18} />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Editable Fields */}
            <div className="space-y-4">
              {canEditEntityType && (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor="detail-entity-type-select"
                      className="block text-xs font-medium text-[#9AA2B1]"
                    >
                      Entity Type
                    </label>
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-medium ${
                        isLocationEntity ? 'text-sky-300' : 'text-amber-300'
                      }`}
                    >
                      {isLocationEntity ? <FolderTree size={12} /> : <Package size={12} />}
                      <span>{isLocationEntity ? 'Location' : 'Item'}</span>
                    </span>
                  </div>
                  <select
                    id="detail-entity-type-select"
                    value={selectedEntityType?.id || selectedEntityTypeId}
                    disabled={savingForm}
                    onChange={(e) => setSelectedEntityTypeId(e.target.value)}
                    className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] text-sm font-medium text-[#F3F5F8] focus:outline-none focus:border-amber-500/60 disabled:opacity-60"
                  >
                    {!selectedEntityType && selectedEntityTypeId && (
                      <option value={selectedEntityTypeId}>{entityTypeLabel}</option>
                    )}
                    {entityTypes.map((et) => (
                      <option key={et.id} value={et.id}>
                        {formatEntityTypeName(et.name)} ({et.isLocation ? 'Location' : 'Item'})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                    {isLocationEntity ? `${entityTypeLabel} Name` : 'Item Name'}
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                    {isLocationEntity ? 'Entity ID' : 'Asset ID'}
                  </label>
                  <div className="relative flex items-center">
                    <input
                      type="text"
                      value={assetId}
                      onChange={(e) => setAssetId(e.target.value)}
                      placeholder="000-142"
                      className="w-full min-h-[48px] pl-3.5 pr-12 rounded-xl bg-[#14171D] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                    />
                    <button
                      type="button"
                      disabled={savingForm}
                      onClick={() => setQrScannerOpen(true)}
                      aria-label={
                        isLocationEntity
                          ? 'Scan QR label to assign Entity ID'
                          : 'Scan QR label to assign Asset ID'
                      }
                      title="Scan QR label"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[38px] min-h-[38px] rounded-lg bg-[#1C2028] hover:bg-amber-500/20 border border-white/[0.08] hover:border-amber-500/45 text-amber-400 flex items-center justify-center disabled:opacity-45 transition-colors"
                    >
                      <QrCode size={17} />
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                  {isLocationEntity ? 'Parent Location' : 'Parent Location / Tote'}
                </label>
                <select
                  value={locationId}
                  onChange={(e) => setLocationId(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                >
                  <option value="">
                    {isLocationEntity ? 'Top-level (No Parent)' : 'Unassigned'}
                  </option>
                  {selectableParentLocations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.pathLabel}
                    </option>
                  ))}
                </select>
              </div>

              {!isLocationEntity && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                      Manufacturer
                    </label>
                    <input
                      type="text"
                      value={manufacturer}
                      onChange={(e) => setManufacturer(e.target.value)}
                      placeholder="e.g., NOCO, DeWalt"
                      className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                      Model Number
                    </label>
                    <input
                      type="text"
                      value={modelNumber}
                      onChange={(e) => setModelNumber(e.target.value)}
                      placeholder="e.g., GB40"
                      className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                      Serial Number
                    </label>
                    <input
                      type="text"
                      value={serialNumber}
                      onChange={(e) => setSerialNumber(e.target.value)}
                      placeholder="e.g., SN-12345678"
                      className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={
                    isLocationEntity
                      ? `Short description of this ${entityTypeLabel.toLowerCase()}...`
                      : 'Short description of the item...'
                  }
                  className="w-full p-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60 resize-y"
                />
              </div>

              {flatLabels.length > 0 && (
                <div>
                  <span className="block text-xs font-medium text-[#9AA2B1] mb-2">Tags</span>
                  <div className="flex flex-wrap gap-2">
                    {flatLabels.map((lbl) => {
                      const active = selectedLabelIds.includes(lbl.id);
                      return (
                        <button
                          key={lbl.id}
                          type="button"
                          onClick={() => toggleLabel(lbl.id)}
                          className={`min-h-[38px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-amber-500 text-[#0B0D10] font-semibold'
                              : 'bg-[#14171D] text-[#B8C0CE] border border-white/[0.08] hover:border-white/20'
                          }`}
                        >
                          {lbl.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">Notes</label>
                <textarea
                  rows={4}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Serial info, maintenance notes, accessories included..."
                  className="w-full p-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60 resize-y"
                />
              </div>
            </div>

            {/* Attachments Section */}
            <div className="pt-2 border-t border-white/[0.07]">
              <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
                <h3 className="text-sm font-semibold text-[#E5E9F0] flex items-center gap-2">
                  <Paperclip size={15} className="text-[#8E96A4]" />
                  Attachments ({item.attachments?.length || 0})
                </h3>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingPhoto}
                    className="min-h-[38px] px-3 rounded-lg bg-[#14171D] border border-white/[0.08] hover:border-amber-500/50 text-xs font-medium text-amber-400 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                  >
                    {uploadingPhoto ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Camera size={13} />
                    )}
                    <span>Take Photo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => uploadInputRef.current?.click()}
                    disabled={uploadingPhoto}
                    className="min-h-[38px] px-3 rounded-lg bg-[#14171D] border border-white/[0.08] hover:border-amber-500/50 text-xs font-medium text-amber-400 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                  >
                    <ImagePlus size={13} />
                    <span>Upload Photo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => uploadFileInputRef.current?.click()}
                    disabled={uploadingPhoto}
                    className="min-h-[38px] px-3 rounded-lg bg-[#14171D] border border-white/[0.08] hover:border-white/20 text-xs font-medium text-[#CBD2DF] hover:text-white inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                  >
                    <FileUp size={13} />
                    <span>Upload File</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handlePhotoUpload}
                    className="hidden"
                  />
                  <input
                    ref={uploadInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoUpload}
                    className="hidden"
                  />
                  <input
                    ref={uploadFileInputRef}
                    type="file"
                    onChange={handlePhotoUpload}
                    className="hidden"
                  />
                </div>
              </div>

              {item.attachments && item.attachments.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                  {item.attachments.map((att) => {
                    const byteSize =
                      resolvedSizes[att.id] ?? att.sizeBytes ?? att.size ?? att.fileSize;
                    const canPreview = isImageAttachment(att);
                    const isFeatured = featuredAttachment?.id === att.id;
                    const isSettingThisFeatured = settingFeaturedId === att.id;

                    return (
                      <div
                        key={att.id}
                        className={`rounded-xl bg-[#14171D] border p-2 flex flex-col gap-2 transition-colors ${
                          isFeatured
                            ? 'border-amber-500/60 ring-1 ring-amber-500/20'
                            : 'border-white/[0.07]'
                        }`}
                      >
                        {canPreview ? (
                          <button
                            type="button"
                            onClick={() => openLightboxForAttachment(att.id)}
                            aria-label={`View ${att.title || 'attachment'} full screen`}
                            className="relative w-full text-left rounded-lg overflow-hidden focus-visible:outline-2 focus-visible:outline-amber-400 cursor-zoom-in group"
                          >
                            <HomeboxImage
                              settings={settings}
                              itemId={item.id}
                              attachmentId={att.thumbnail?.id || att.id}
                              alt={att.title || 'Attachment'}
                              className="w-full aspect-square rounded-lg"
                            />
                            {isFeatured && (
                              <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-amber-500 text-[#0B0D10] text-[10px] font-bold uppercase tracking-wide inline-flex items-center gap-1 shadow-md">
                                <Star size={10} className="fill-current" />
                                Featured
                              </span>
                            )}
                          </button>
                        ) : (
                          <div className="relative w-full rounded-lg overflow-hidden opacity-85">
                            <HomeboxImage
                              settings={settings}
                              itemId={item.id}
                              attachmentId={att.thumbnail?.id || att.id}
                              alt={att.title || 'Attachment'}
                              className="w-full aspect-square rounded-lg"
                            />
                          </div>
                        )}

                        <div className="px-0.5 space-y-0.5 min-w-0">
                          <p className="text-xs font-medium text-[#CBD2DF] truncate">
                            {att.title || att.type || 'Attachment'}
                          </p>
                          <p className="text-[11px] font-mono tabular-nums text-[#7D8596] truncate">
                            {typeof byteSize === 'number' && byteSize > 0
                              ? formatBytes(byteSize)
                              : 'Size unavailable'}
                          </p>
                        </div>

                        <div className="mt-auto pt-1 flex items-center gap-1.5">
                          {canPreview ? (
                            <button
                              type="button"
                              onClick={() => {
                                if (!isFeatured && !settingFeaturedId) {
                                  void handleSetFeaturedAttachment(att);
                                }
                              }}
                              disabled={isFeatured || Boolean(settingFeaturedId)}
                              aria-label={
                                isFeatured
                                  ? `${att.title || 'Photo'} is the featured picture`
                                  : `Set ${att.title || 'photo'} as featured picture`
                              }
                              className={`flex-1 min-h-[34px] px-2 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
                                isFeatured
                                  ? 'bg-amber-500/15 border border-amber-500/35 text-amber-300'
                                  : 'bg-[#1C2028] hover:bg-amber-500/15 border border-white/[0.08] hover:border-amber-500/40 text-[#CBD2DF] hover:text-amber-300 disabled:opacity-50'
                              }`}
                            >
                              {isSettingThisFeatured ? (
                                <Loader2 size={12} className="animate-spin shrink-0" />
                              ) : (
                                <Star
                                  size={12}
                                  className={`shrink-0 ${isFeatured ? 'fill-current' : ''}`}
                                />
                              )}
                              <span>
                                {isSettingThisFeatured
                                  ? 'Saving...'
                                  : isFeatured
                                    ? 'Featured'
                                    : 'Set Featured'}
                              </span>
                            </button>
                          ) : (
                            <span className="flex-1 text-[11px] text-[#6B7280] truncate px-1">
                              {att.type || 'File'}
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => setConfirmDeleteAttachment(att)}
                            disabled={deletingAttachment}
                            aria-label={`Delete ${att.title || 'attachment'}`}
                            title="Delete attachment"
                            className="min-w-[34px] min-h-[34px] rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 text-rose-400 flex items-center justify-center shrink-0 disabled:opacity-45 transition-colors"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-[#6B7280]">No attachments uploaded for this item yet.</p>
              )}
            </div>
          </form>
        )}
      </main>

      {/* Bottom Thumb-Zone Action Bar (Back, Delete, Save Changes all within thumb reach) */}
      <div className="fixed bottom-0 left-0 right-0 z-20 p-3 pb-safe bg-[#0F1217]/95 backdrop-blur-md border-t border-white/[0.08]">
        <div className="max-w-3xl mx-auto flex items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back"
            className="min-w-[48px] min-h-[48px] px-3.5 rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-[#E5E9F0] text-sm font-medium flex items-center justify-center gap-1.5 shrink-0"
          >
            <ArrowLeft size={18} />
            <span className="hidden sm:inline">Back</span>
          </button>

          <button
            type="button"
            onClick={() => setConfirmDeleteOpen(true)}
            disabled={loading || !item}
            aria-label="Delete item"
            className="min-w-[48px] min-h-[48px] px-3.5 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 border border-rose-500/25 text-rose-400 flex items-center justify-center disabled:opacity-40 shrink-0 transition-colors"
          >
            <Trash2 size={18} />
          </button>

          <button
            type="submit"
            form="item-detail-form"
            disabled={savingForm || loading || !item}
            className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-amber-500/15 disabled:opacity-50 active:scale-[0.99] transition-all"
          >
            {savingForm ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
            {savingForm ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>

      {/* Delete Confirmation Dialog */}
      {confirmDeleteOpen && item && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#14171D] border border-white/[0.1] p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-[#F3F5F8]">
              Delete this {isLocationEntity ? entityTypeLabel.toLowerCase() : 'item'}?
            </h3>
            <p className="mt-2 text-sm text-[#9AA2B1] leading-relaxed">
              Permanently remove <strong className="text-[#F3F5F8]">{item.name}</strong> from your
              Homebox inventory? This cannot be undone.
            </p>
            <div className="mt-6 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(false)}
                disabled={deleting}
                className="min-h-[46px] rounded-xl bg-[#1C2028] hover:bg-[#252A35] text-sm font-medium text-[#E5E9F0] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleting}
                className="min-h-[46px] rounded-xl bg-rose-600 hover:bg-rose-500 text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors"
              >
                {deleting ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* QR Code Scanner for Assigning Entity ID / Asset ID */}
      <QRScannerModal
        open={qrScannerOpen}
        settings={settings}
        mode="capture-asset-id"
        onClose={() => setQrScannerOpen(false)}
        onAssetIdScanned={(scannedId) => {
          setAssetId(scannedId);
          setQrScannerOpen(false);
        }}
      />
      {/* Full-Screen Pinch-to-Zoom Image Lightbox */}
      {item && lightboxIndex !== null && (
        <ImageLightbox
          open={lightboxIndex !== null}
          settings={settings}
          itemId={item.id}
          images={lightboxImages}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onResolvedSize={(attId, sizeBytes) => {
            setResolvedSizes((prev) =>
              prev[attId] === sizeBytes ? prev : { ...prev, [attId]: sizeBytes }
            );
          }}
          featuredAttachmentId={featuredAttachment?.id}
          settingFeaturedId={settingFeaturedId}
          onSetFeatured={(attId) => {
            const target = (item.attachments || []).find((a) => a.id === attId);
            if (target) {
              void handleSetFeaturedAttachment(target);
            }
          }}
          onRequestDelete={(attId) => {
            const target = (item.attachments || []).find((a) => a.id === attId);
            if (target) {
              setConfirmDeleteAttachment(target);
            }
          }}
        />
      )}

      {/* Delete Attachment Confirmation Dialog (renders above lightbox if triggered there) */}
      {confirmDeleteAttachment && item && (
        <div className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#14171D] border border-white/[0.1] p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-[#F3F5F8]">Delete attachment?</h3>
            <div className="mt-3 flex items-center gap-3 rounded-2xl bg-[#0B0D10] border border-white/[0.07] p-2.5">
              <HomeboxImage
                settings={settings}
                itemId={item.id}
                attachmentId={
                  confirmDeleteAttachment.thumbnail?.id || confirmDeleteAttachment.id
                }
                alt={confirmDeleteAttachment.title || 'Attachment'}
                className="w-12 h-12 rounded-xl shrink-0"
                iconSize={20}
              />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#F3F5F8] truncate">
                  {confirmDeleteAttachment.title ||
                    confirmDeleteAttachment.type ||
                    'Attachment'}
                </p>
                {featuredAttachment?.id === confirmDeleteAttachment.id && (
                  <p className="text-xs text-amber-300 mt-0.5">
                    Currently the featured picture
                  </p>
                )}
              </div>
            </div>
            <p className="mt-3 text-sm text-[#9AA2B1] leading-relaxed">
              Permanently delete this attachment from{' '}
              <strong className="text-[#F3F5F8]">{item.name}</strong>? This cannot be undone.
            </p>
            <div className="mt-6 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setConfirmDeleteAttachment(null)}
                disabled={deletingAttachment}
                className="min-h-[46px] rounded-xl bg-[#1C2028] hover:bg-[#252A35] text-sm font-medium text-[#E5E9F0] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteAttachment}
                disabled={deletingAttachment}
                className="min-h-[46px] rounded-xl bg-rose-600 hover:bg-rose-500 text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors"
              >
                {deletingAttachment ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <Trash2 size={16} />
                )}
                {deletingAttachment ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
