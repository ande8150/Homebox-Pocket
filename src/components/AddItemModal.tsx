import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  FolderTree,
  ImagePlus,
  Loader2,
  Minus,
  Package,
  Plus,
  QrCode,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import type {
  HomeboxEntityType,
  HomeboxLabel,
  HomeboxLabelTreeNode,
  HomeboxLocationSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
} from '../types/homebox';
import {
  createItem,
  createLabel,
  identifyItemFromPhoto,
  resolveDefaultItemEntityType,
  uploadItemAttachment,
} from '../lib/homeboxApi';
import {
  formatBytes,
  IMAGE_RESIZE_PRESET_INFO,
  resizeImageFile,
} from '../lib/imageResize';
import {
  clearCreateItemDraft,
  loadCreateItemDraft,
  saveCreateItemDraft,
  setSavedAddModalOpenState,
} from '../lib/itemDraftStorage';
import { flattenLabelTree } from '../lib/treeUtils';
import {
  enqueueOfflineOperation,
  isCurrentlyOffline,
  isOfflineOrNetworkError,
} from '../lib/offlineQueue';
import { useBackHandler } from '../hooks/useBackNavigation';
import { CameraCaptureModal } from './CameraCaptureModal';
import { LocationPickerField } from './LocationPickerField';
import { QRScannerModal } from './QRScannerModal';

const MAX_ITEM_PHOTOS = 10;

interface PendingPhoto {
  id: string;
  file: File;
  previewUrl: string;
  sizeBytes: number;
}

export interface InitialAddItemPhotoDraft {
  photoFile: File;
  name?: string;
  description?: string;
  locationId?: string;
}

interface AddItemModalProps {
  open: boolean;
  settings: HomeboxSettings;
  locations: HomeboxLocationSummary[];
  locationTree?: HomeboxLocationTreeNode[];
  locationAncestorMap?: Map<string, HomeboxLocationTreeNode[]>;
  labelTree: HomeboxLabelTreeNode[];
  entityTypes: HomeboxEntityType[];
  defaultLocationId?: string;
  initialPhotoDraft?: InitialAddItemPhotoDraft | null;
  onConsumeInitialDraft?: () => void;
  onClose: () => void;
  onCreated: (itemId: string) => void;
  onLabelsChanged?: () => void;
}

export function AddItemModal({
  open,
  settings,
  locations,
  locationTree = [],
  locationAncestorMap,
  labelTree,
  entityTypes,
  defaultLocationId = '',
  initialPhotoDraft = null,
  onConsumeInitialDraft,
  onClose,
  onCreated,
  onLabelsChanged,
}: AddItemModalProps) {
  const defaultEntityType = useMemo(
    () => resolveDefaultItemEntityType(entityTypes),
    [entityTypes]
  );
  const [selectedEntityTypeId, setSelectedEntityTypeId] = useState('');
  const [name, setName] = useState('');
  const [assetId, setAssetId] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [modelNumber, setModelNumber] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [locationId, setLocationId] = useState(defaultLocationId);
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [locallyCreatedLabels, setLocallyCreatedLabels] = useState<HomeboxLabel[]>([]);

  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [resizingPhoto, setResizingPhoto] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [draftReady, setDraftReady] = useState(false);

  // Gemini auto-populate state
  const [identifying, setIdentifying] = useState(false);
  const [aiHasPopulated, setAiHasPopulated] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiRecommendedLabelIds, setAiRecommendedLabelIds] = useState<string[]>([]);
  const [aiSuggestedNewLabels, setAiSuggestedNewLabels] = useState<string[]>([]);
  const [creatingSuggestedLabel, setCreatingSuggestedLabel] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const photosRef = useRef<PendingPhoto[]>(photos);
  photosRef.current = photos;

  const flatLabels = useMemo(() => {
    const base = flattenLabelTree(labelTree);
    if (locallyCreatedLabels.length === 0) return base;
    const seenIds = new Set(base.map((l) => l.id));
    const extras = locallyCreatedLabels
      .filter((l) => !seenIds.has(l.id))
      .map((l) => ({ ...l, depth: 0 }));
    return [...base, ...extras];
  }, [labelTree, locallyCreatedLabels]);

  const activeEntityType = useMemo(
    () =>
      entityTypes.find((et) => et.id === selectedEntityTypeId) || defaultEntityType,
    [entityTypes, selectedEntityTypeId, defaultEntityType]
  );
  const isLocationEntity = Boolean(activeEntityType?.isLocation);
  const activeTypeLabel =
    activeEntityType?.name?.trim() || (isLocationEntity ? 'Location' : 'Item');

  const buildCurrentDraft = () => ({
    entityTypeId: selectedEntityTypeId || activeEntityType?.id || '',
    name,
    assetId,
    manufacturer,
    modelNumber,
    serialNumber,
    description,
    quantity,
    locationId,
    selectedLabelIds,
    aiHasPopulated,
    aiRecommendedLabelIds,
    aiSuggestedNewLabels,
    photos: photosRef.current.map((p) => ({
      id: p.id,
      name: p.file.name || 'photo.jpg',
      type: p.file.type || 'image/jpeg',
      lastModified: p.file.lastModified || Date.now(),
      sizeBytes: p.sizeBytes,
      blob: p.file,
    })),
    updatedAt: Date.now(),
  });

  const buildDraftRef = useRef(buildCurrentDraft);
  buildDraftRef.current = buildCurrentDraft;
  const initialPhotoDraftRef = useRef(initialPhotoDraft);
  initialPhotoDraftRef.current = initialPhotoDraft;
  const onConsumeInitialDraftRef = useRef(onConsumeInitialDraft);
  onConsumeInitialDraftRef.current = onConsumeInitialDraft;
  const imageResizePresetRef = useRef(settings.imageResizePreset);
  imageResizePresetRef.current = settings.imageResizePreset;

  // Hydrate saved draft (if any) when modal opens so a mobile tab reload never loses photos or fields
  useEffect(() => {
    if (!open) {
      setDraftReady(false);
      setCameraOpen(false);
      setQrScannerOpen(false);
      return;
    }

    let cancelled = false;
    setSavedAddModalOpenState(true, defaultLocationId);

    const hydrate = async () => {
      const handoffDraft = initialPhotoDraftRef.current;
      if (handoffDraft) {
        await clearCreateItemDraft();
        if (cancelled) return;
        photosRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl));
        setSelectedEntityTypeId('');
        setName(handoffDraft.name?.trim() || '');
        setAssetId('');
        setManufacturer('');
        setModelNumber('');
        setSerialNumber('');
        setDescription(handoffDraft.description?.trim() || '');
        setQuantity(1);
        setLocationId(handoffDraft.locationId || defaultLocationId);
        setSelectedLabelIds([]);
        setAiHasPopulated(false);
        setAiRecommendedLabelIds([]);
        setAiSuggestedNewLabels([]);

        let readyFile = handoffDraft.photoFile;
        try {
          const resized = await resizeImageFile(
            handoffDraft.photoFile,
            imageResizePresetRef.current
          );
          readyFile = resized.file;
        } catch {
          // Keep original captured file if resize fails
        }
        if (cancelled) return;

        setPhotos([
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            file: readyFile,
            previewUrl: URL.createObjectURL(readyFile),
            sizeBytes: readyFile.size,
          },
        ]);
        onConsumeInitialDraftRef.current?.();
        setDraftReady(true);
        return;
      }

      const saved = await loadCreateItemDraft();
      if (cancelled) return;

      if (saved) {
        if (saved.entityTypeId) {
          setSelectedEntityTypeId(saved.entityTypeId);
        } else {
          setSelectedEntityTypeId('');
        }
        setName(saved.name || '');
        setAssetId(saved.assetId || '');
        setManufacturer(saved.manufacturer || '');
        setModelNumber(saved.modelNumber || '');
        setSerialNumber(saved.serialNumber || '');
        setDescription(saved.description || '');
        setQuantity(typeof saved.quantity === 'number' && saved.quantity >= 1 ? saved.quantity : 1);
        setLocationId(saved.locationId || defaultLocationId);
        setSelectedLabelIds(Array.isArray(saved.selectedLabelIds) ? saved.selectedLabelIds : []);
        setAiHasPopulated(Boolean(saved.aiHasPopulated));
        setAiRecommendedLabelIds(
          Array.isArray(saved.aiRecommendedLabelIds) ? saved.aiRecommendedLabelIds : []
        );
        setAiSuggestedNewLabels(
          Array.isArray(saved.aiSuggestedNewLabels) ? saved.aiSuggestedNewLabels : []
        );

        if (Array.isArray(saved.photos) && saved.photos.length > 0 && photosRef.current.length === 0) {
          const restored: PendingPhoto[] = saved.photos
            .filter((p) => p && p.blob instanceof Blob)
            .slice(0, MAX_ITEM_PHOTOS)
            .map((p) => {
              const file = new File([p.blob], p.name || 'photo.jpg', {
                type: p.type || p.blob.type || 'image/jpeg',
                lastModified: p.lastModified || Date.now(),
              });
              return {
                id: p.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                file,
                previewUrl: URL.createObjectURL(file),
                sizeBytes: p.sizeBytes || file.size,
              };
            });
          setPhotos(restored);
        }
      } else {
        setSelectedEntityTypeId('');
        setLocationId(defaultLocationId);
      }

      setDraftReady(true);
    };

    void hydrate();

    return () => {
      cancelled = true;
    };
  }, [open, defaultLocationId]);

  // Auto-save draft changes to IndexedDB while modal is open
  useEffect(() => {
    if (!open || !draftReady) return;
    const timer = window.setTimeout(() => {
      void saveCreateItemDraft(buildDraftRef.current());
    }, 120);
    return () => window.clearTimeout(timer);
  }, [
    open,
    draftReady,
    selectedEntityTypeId,
    name,
    assetId,
    manufacturer,
    modelNumber,
    serialNumber,
    description,
    quantity,
    locationId,
    selectedLabelIds,
    aiHasPopulated,
    aiRecommendedLabelIds,
    aiSuggestedNewLabels,
    photos,
  ]);

  // Flush draft immediately if browser backgrounds the tab (e.g., native gallery or app switch)
  useEffect(() => {
    if (!open || !draftReady) return;
    const flushDraft = () => {
      void saveCreateItemDraft(buildDraftRef.current());
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushDraft();
      }
    };
    window.addEventListener('pagehide', flushDraft);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', flushDraft);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [open, draftReady]);

  useEffect(() => {
    return () => {
      photosRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    };
  }, []);

  const clearAiState = () => {
    setIdentifying(false);
    setAiHasPopulated(false);
    setAiError(null);
    setAiRecommendedLabelIds([]);
    setAiSuggestedNewLabels([]);
    setCreatingSuggestedLabel(null);
  };

  const resetForm = () => {
    setSelectedEntityTypeId('');
    setName('');
    setAssetId('');
    setManufacturer('');
    setModelNumber('');
    setSerialNumber('');
    setDescription('');
    setQuantity(1);
    setLocationId(defaultLocationId);
    setSelectedLabelIds([]);
    setLocallyCreatedLabels([]);
    photosRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    setPhotos([]);
    setCameraOpen(false);
    setQrScannerOpen(false);
    clearAiState();
    setSubmitStatus(null);
    setError(null);
  };

  const handleClose = () => {
    if (submitting || identifying) return;
    resetForm();
    void clearCreateItemDraft();
    onClose();
  };

  // Register swipe-back handler on Create Item (nested CameraCaptureModal registers above this)
  useBackHandler(open, handleClose);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(e.target.files || []);
    e.target.value = '';
    if (selectedFiles.length === 0) return;

    const remainingSlots = MAX_ITEM_PHOTOS - photos.length;
    if (remainingSlots <= 0) {
      setError(`You can attach up to ${MAX_ITEM_PHOTOS} photos per item.`);
      return;
    }

    const filesToProcess = selectedFiles.slice(0, remainingSlots);
    const trimmedCount = selectedFiles.length - filesToProcess.length;

    setResizingPhoto(true);
    setError(null);
    setAiError(null);
    try {
      const processed: PendingPhoto[] = [];
      for (const rawFile of filesToProcess) {
        const resized = await resizeImageFile(rawFile, settings.imageResizePreset);
        processed.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file: resized.file,
          previewUrl: URL.createObjectURL(resized.file),
          sizeBytes: resized.resizedBytes,
        });
      }

      setPhotos((prev) => [...prev, ...processed]);
      if (trimmedCount > 0) {
        setError(
          `Attached ${filesToProcess.length} photo${filesToProcess.length === 1 ? '' : 's'}. Maximum is ${MAX_ITEM_PHOTOS} photos per item.`
        );
      }
    } catch {
      setError('Unable to process one or more selected photos.');
    } finally {
      setResizingPhoto(false);
    }
  };

  const handleTakePhotoClick = () => {
    if (identifying || submitting) return;
    if (typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function') {
      setCameraOpen(true);
    } else {
      void saveCreateItemDraft(buildDraftRef.current());
      cameraInputRef.current?.click();
    }
  };

  const handleUploadPhotosClick = () => {
    if (identifying || submitting) return;
    void saveCreateItemDraft(buildDraftRef.current());
    uploadInputRef.current?.click();
  };

  const handleCameraConfirm = (capturedFiles: File[]) => {
    setCameraOpen(false);
    if (capturedFiles.length === 0) return;

    const remainingSlots = MAX_ITEM_PHOTOS - photosRef.current.length;
    if (remainingSlots <= 0) return;

    const accepted = capturedFiles.slice(0, remainingSlots).map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      sizeBytes: file.size,
    }));

    const nextPhotos = [...photosRef.current, ...accepted];
    photosRef.current = nextPhotos;
    setError(null);
    setAiError(null);
    setPhotos(nextPhotos);
    void saveCreateItemDraft(buildDraftRef.current());
  };

  const handleRemovePhoto = (photoId: string) => {
    if (identifying || submitting) return;
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === photoId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      const next = prev.filter((p) => p.id !== photoId);
      if (next.length === 0) {
        clearAiState();
      }
      return next;
    });
  };

  const handleMakePrimary = (photoId: string) => {
    if (identifying || submitting) return;
    setPhotos((prev) => {
      const idx = prev.findIndex((p) => p.id === photoId);
      if (idx <= 0) return prev;
      const target = prev[idx];
      return [target, ...prev.slice(0, idx), ...prev.slice(idx + 1)];
    });
  };

  const handleIdentifyWithGemini = async () => {
    if (photos.length === 0 || identifying || submitting) return;

    setIdentifying(true);
    setAiError(null);
    setError(null);
    try {
      const result = await identifyItemFromPhoto(
        settings,
        photos.map((p) => p.file),
        flatLabels.map((l) => ({
          id: l.id,
          name: l.name,
        })),
        {
          entityTypeName: activeTypeLabel,
          isLocation: isLocationEntity,
        }
      );

      if (result.name) {
        setName(result.name);
      }
      if (result.description) {
        setDescription(result.description);
      }
      if (!isLocationEntity) {
        if (result.manufacturer) {
          setManufacturer(result.manufacturer);
        }
        if (result.modelNumber) {
          setModelNumber(result.modelNumber);
        }
        if (result.serialNumber) {
          setSerialNumber(result.serialNumber);
        }
      }
      setAiRecommendedLabelIds(result.recommendedLabelIds);
      if (result.recommendedLabelIds.length > 0) {
        setSelectedLabelIds((prev) =>
          Array.from(new Set([...prev, ...result.recommendedLabelIds]))
        );
      }
      setAiSuggestedNewLabels(result.recommendedNewLabels);
      setAiHasPopulated(true);
    } catch (err) {
      setAiError(
        err instanceof Error
          ? err.message
          : `Unable to identify ${activeTypeLabel.toLowerCase()} from photos.`
      );
    } finally {
      setIdentifying(false);
    }
  };

  const handleCreateSuggestedLabel = async (labelName: string) => {
    if (creatingSuggestedLabel) return;
    setCreatingSuggestedLabel(labelName);
    setAiError(null);
    try {
      const created = await createLabel(settings, { name: labelName });
      if (created?.id) {
        setLocallyCreatedLabels((prev) => [...prev, created]);
        setSelectedLabelIds((prev) =>
          prev.includes(created.id) ? prev : [...prev, created.id]
        );
        setAiRecommendedLabelIds((prev) =>
          prev.includes(created.id) ? prev : [...prev, created.id]
        );
        setAiSuggestedNewLabels((prev) =>
          prev.filter((l) => l.toLowerCase() !== labelName.toLowerCase())
        );
        onLabelsChanged?.();
      }
    } catch (err) {
      setAiError(
        err instanceof Error ? err.message : `Unable to create tag "${labelName}".`
      );
    } finally {
      setCreatingSuggestedLabel(null);
    }
  };

  const toggleLabel = (id: string) => {
    setSelectedLabelIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError(`Please enter a ${activeTypeLabel.toLowerCase()} name.`);
      return;
    }

    const payload = {
      name: name.trim(),
      assetId: assetId.trim() || undefined,
      ...(isLocationEntity
        ? {}
        : {
            manufacturer: manufacturer.trim() || undefined,
            modelNumber: modelNumber.trim() || undefined,
            serialNumber: serialNumber.trim() || undefined,
            quantity,
          }),
      description: description.trim(),
      locationId: locationId || undefined,
      labelIds: selectedLabelIds,
      entityTypeId: activeEntityType?.id || undefined,
      isLocation: isLocationEntity,
    };

    const queueCreateOffline = async () => {
      const photoBlobs = photos.map((p, idx) => ({
        name: p.file.name || `photo-${idx + 1}.jpg`,
        type: p.file.type || 'image/jpeg',
        lastModified: p.file.lastModified || Date.now(),
        blob: p.file,
        isPrimary: idx === 0,
      }));
      const photoSuffix =
        photoBlobs.length > 0
          ? ` (${photoBlobs.length} photo${photoBlobs.length === 1 ? '' : 's'})`
          : '';
      await enqueueOfflineOperation({
        kind: 'create_item',
        label: `Create ${activeTypeLabel} "${payload.name}"${photoSuffix}`,
        payload,
        photos: photoBlobs,
      });
      resetForm();
      void clearCreateItemDraft();
      onCreated('');
    };

    setSubmitting(true);
    setSubmitStatus(
      isCurrentlyOffline()
        ? 'Saving to offline queue...'
        : `Creating ${activeTypeLabel.toLowerCase()}...`
    );
    setError(null);
    try {
      if (isCurrentlyOffline()) {
        await queueCreateOffline();
        return;
      }

      const created = await createItem(settings, payload);

      if (photos.length > 0 && created?.id) {
        for (let idx = 0; idx < photos.length; idx++) {
          setSubmitStatus(
            photos.length === 1
              ? 'Uploading photo...'
              : `Uploading photo ${idx + 1} of ${photos.length}...`
          );
          try {
            await uploadItemAttachment(settings, created.id, photos[idx].file, idx === 0);
          } catch (photoErr) {
            if (isOfflineOrNetworkError(photoErr)) {
              await enqueueOfflineOperation({
                kind: 'upload_attachment',
                label: `Upload photo for "${payload.name}"`,
                itemId: created.id,
                photo: {
                  name: photos[idx].file.name || `photo-${idx + 1}.jpg`,
                  type: photos[idx].file.type || 'image/jpeg',
                  lastModified: photos[idx].file.lastModified || Date.now(),
                  blob: photos[idx].file,
                  isPrimary: idx === 0,
                },
              });
            } else {
              console.warn(`Photo ${idx + 1} upload failed after item creation:`, photoErr);
            }
          }
        }
      }

      const newId = created.id;
      resetForm();
      void clearCreateItemDraft();
      onCreated(newId);
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        await queueCreateOffline();
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to create item.');
    } finally {
      setSubmitting(false);
      setSubmitStatus(null);
    }
  };

  const hasCustomInstructions = Boolean(settings.itemCreationInstructions?.trim());
  const totalPhotoBytes = photos.reduce((sum, p) => sum + p.sizeBytes, 0);
  const canAddMorePhotos = photos.length < MAX_ITEM_PHOTOS;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
      <div className="w-full sm:max-w-lg max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] shadow-2xl overflow-hidden">
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-white/20" />
        </div>

        <div className="px-5 py-3.5 flex items-center justify-between border-b border-white/[0.07]">
          <h2 className="text-lg font-bold text-[#F3F5F8]">
            {isLocationEntity
              ? `Add ${activeTypeLabel}`
              : activeTypeLabel.toLowerCase() === 'item'
                ? 'Add Inventory Item'
                : `Add ${activeTypeLabel}`}
          </h2>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close create modal"
            className="min-w-[40px] min-h-[40px] -mr-2 rounded-xl flex items-center justify-center text-[#8E96A4] hover:text-white hover:bg-white/[0.06]"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4">
          {error && (
            <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 flex items-center gap-2 text-xs text-rose-200">
              <AlertCircle size={16} className="text-rose-400 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {entityTypes.length > 0 && (
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="create-entity-type-select"
                  className="block text-xs font-medium text-[#9AA2B1]"
                >
                  Entity Type
                </label>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                    isLocationEntity
                      ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                  }`}
                >
                  {isLocationEntity ? <FolderTree size={11} /> : <Package size={11} />}
                  <span>{isLocationEntity ? 'Location' : 'Item'}</span>
                </span>
              </div>
              <select
                id="create-entity-type-select"
                value={activeEntityType?.id || ''}
                disabled={submitting || identifying}
                onChange={(e) => setSelectedEntityTypeId(e.target.value)}
                className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm font-medium text-[#F3F5F8] focus:outline-none focus:border-amber-500/60 disabled:opacity-60"
              >
                {entityTypes.map((et) => (
                  <option key={et.id} value={et.id}>
                    {et.name} ({et.isLocation ? 'Location' : 'Item'})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Multi-Photo Camera Capture & Device Upload (with auto-resize + Gemini Identify) */}
          <div className="space-y-2.5">
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleFileChange}
              className="hidden"
            />
            <input
              ref={uploadInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={handleFileChange}
              className="hidden"
            />

            {photos.length > 0 && (
              <div className="space-y-2">
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {photos.map((photo, index) => {
                    const isPrimary = index === 0;
                    return (
                      <div
                        key={photo.id}
                        className={`relative aspect-square rounded-xl overflow-hidden border bg-[#0B0D10] ${
                          isPrimary ? 'border-amber-500/60' : 'border-white/[0.1]'
                        }`}
                      >
                        <img
                          src={photo.previewUrl}
                          alt={`Item photo ${index + 1}`}
                          decoding="async"
                          className="w-full h-full object-cover"
                        />

                        <button
                          type="button"
                          disabled={identifying || submitting}
                          onClick={() => handleRemovePhoto(photo.id)}
                          aria-label={`Remove photo ${index + 1}`}
                          className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-black/75 text-white flex items-center justify-center disabled:opacity-50"
                        >
                          <X size={13} />
                        </button>

                        {isPrimary ? (
                          <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-amber-500 text-[#0B0D10] text-[10px] font-bold leading-none">
                            Primary
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={identifying || submitting}
                            onClick={() => handleMakePrimary(photo.id)}
                            aria-label={`Set photo ${index + 1} as primary`}
                            title="Set as primary photo"
                            className="absolute bottom-1.5 left-1.5 w-6 h-6 rounded-md bg-black/70 hover:bg-amber-500 text-white/85 hover:text-[#0B0D10] flex items-center justify-center transition-colors disabled:opacity-50"
                          >
                            <Star size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                <p className="text-[11px] font-mono text-[#9AA2B1] px-1">
                  {photos.length} photo{photos.length === 1 ? '' : 's'} attached ·{' '}
                  {formatBytes(totalPhotoBytes)} total
                  {photos.length > 1 ? ' · Tap ★ to set primary' : ''}
                </p>
              </div>
            )}

            {resizingPhoto ? (
              <div className="w-full min-h-[50px] rounded-2xl border border-dashed border-white/[0.16] bg-[#0B0D10]/50 flex items-center justify-center gap-2.5 text-sm font-medium text-[#CBD2DF]">
                <Loader2 size={18} className="animate-spin text-amber-400" />
                <span>Resizing photos...</span>
              </div>
            ) : (
              canAddMorePhotos && (
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={identifying || submitting}
                    onClick={handleTakePhotoClick}
                    className="min-h-[50px] px-3 rounded-2xl border border-dashed border-white/[0.16] hover:border-amber-500/50 bg-[#0B0D10]/50 flex items-center justify-center gap-2 text-sm font-medium text-[#CBD2DF] disabled:opacity-50 transition-colors"
                  >
                    <Camera size={17} className="text-amber-400 shrink-0" />
                    <span className="whitespace-nowrap">
                      {photos.length > 0 ? 'Add Camera' : 'Take Photo'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={identifying || submitting}
                    onClick={handleUploadPhotosClick}
                    className="min-h-[50px] px-3 rounded-2xl border border-dashed border-white/[0.16] hover:border-amber-500/50 bg-[#0B0D10]/50 flex items-center justify-center gap-2 text-sm font-medium text-[#CBD2DF] disabled:opacity-50 transition-colors"
                  >
                    <ImagePlus size={17} className="text-amber-400 shrink-0" />
                    <span className="whitespace-nowrap">
                      {photos.length > 0 ? 'Add Photos' : 'Upload Photos'}
                    </span>
                  </button>
                </div>
              )
            )}

            {photos.length === 0 && (
              <p className="text-[11px] text-[#7D8596] px-1">
                {isLocationEntity
                  ? `Attach 1–${MAX_ITEM_PHOTOS} photos of this ${activeTypeLabel.toLowerCase()} (e.g., exterior, label, or shelf).`
                  : `Attach 1–${MAX_ITEM_PHOTOS} photos (e.g., item overview + serial/model label).`}{' '}
                Auto-resize: {IMAGE_RESIZE_PRESET_INFO[settings.imageResizePreset].label} (
                {IMAGE_RESIZE_PRESET_INFO[settings.imageResizePreset].detail})
              </p>
            )}

            {photos.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={identifying || submitting || resizingPhoto}
                  onClick={() => void handleIdentifyWithGemini()}
                  className="w-full min-h-[46px] px-4 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-amber-200 text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60 transition-colors"
                >
                  {identifying ? (
                    <Loader2 size={17} className="animate-spin text-amber-400" />
                  ) : (
                    <Sparkles size={17} className="text-amber-400" />
                  )}
                  <span>
                    {identifying
                      ? photos.length === 1
                        ? `Identifying ${activeTypeLabel.toLowerCase()} with Gemini...`
                        : `Analyzing ${photos.length} photos with Gemini...`
                      : aiHasPopulated
                        ? photos.length === 1
                          ? `Re-identify ${activeTypeLabel} with Gemini`
                          : `Re-identify from ${photos.length} Photos`
                        : photos.length === 1
                          ? 'Auto-fill Fields with Gemini'
                          : `Auto-fill from ${photos.length} Photos with Gemini`}
                  </span>
                </button>

                {hasCustomInstructions && !aiHasPopulated && !aiError && (
                  <p className="text-[11px] text-[#8E96A4] px-1">
                    Includes your custom item instructions from Settings.
                  </p>
                )}

                {aiHasPopulated && !identifying && (
                  <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 flex items-start gap-2 text-xs text-emerald-200">
                    <CheckCircle2 size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                    <span>
                      Fields populated by Gemini from {photos.length} photo
                      {photos.length === 1 ? '' : 's'}. Review and adjust any details before
                      creating the {activeTypeLabel.toLowerCase()}.
                    </span>
                  </div>
                )}

                {aiError && (
                  <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 flex items-start gap-2 text-xs text-rose-200">
                    <AlertCircle size={16} className="text-rose-400 shrink-0 mt-0.5" />
                    <span>{aiError}</span>
                  </div>
                )}
              </>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
              {isLocationEntity ? `${activeTypeLabel} Name *` : 'Item Name *'}
            </label>
            <input
              type="text"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                isLocationEntity
                  ? 'e.g., Garage Shelf A, Camping Tote'
                  : 'e.g., NOCO Boost Plus GB40'
              }
              className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                {isLocationEntity ? 'Parent Location' : 'Location / Tote'}
              </label>
              <LocationPickerField
                value={locationId}
                onChange={setLocationId}
                settings={settings}
                locations={locations}
                locationTree={locationTree}
                locationAncestorMap={locationAncestorMap}
                disabled={submitting || identifying}
                emptyLabel={isLocationEntity ? 'Top-level (No Parent)' : 'Unassigned'}
                pickerTitle={isLocationEntity ? 'Select Parent Location' : 'Select Location / Tote'}
                surfaceClassName="bg-[#0B0D10]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                Asset ID (optional)
              </label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={assetId}
                  onChange={(e) => setAssetId(e.target.value)}
                  placeholder="e.g., 000-142"
                  className="w-full min-h-[48px] pl-3.5 pr-12 rounded-xl bg-[#0B0D10] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                />
                <button
                  type="button"
                  disabled={submitting || identifying}
                  onClick={() => setQrScannerOpen(true)}
                  aria-label="Scan QR label to assign Asset ID"
                  title="Scan QR label"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[38px] min-h-[38px] rounded-lg bg-[#181C24] hover:bg-amber-500/20 border border-white/[0.08] hover:border-amber-500/45 text-amber-400 flex items-center justify-center disabled:opacity-45 transition-colors"
                >
                  <QrCode size={18} />
                </button>
              </div>
            </div>
          </div>

          {!isLocationEntity && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                    Manufacturer
                  </label>
                  <input
                    type="text"
                    value={manufacturer}
                    onChange={(e) => setManufacturer(e.target.value)}
                    placeholder="e.g., NOCO, DeWalt"
                    className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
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
                    className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                  />
                </div>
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
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">Quantity</label>
                <div className="flex items-center justify-between bg-[#0B0D10] border border-white/[0.08] rounded-xl p-1 min-h-[48px]">
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    aria-label="Decrease quantity"
                    className="min-w-[42px] min-h-[40px] rounded-lg bg-[#181C24] hover:bg-[#232935] text-[#F3F5F8] flex items-center justify-center"
                  >
                    <Minus size={16} />
                  </button>
                  <span className="font-mono tabular-nums text-base font-semibold text-amber-300">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => q + 1)}
                    aria-label="Increase quantity"
                    className="min-w-[42px] min-h-[40px] rounded-lg bg-[#181C24] hover:bg-[#232935] text-[#F3F5F8] flex items-center justify-center"
                  >
                    <Plus size={16} />
                  </button>
                </div>
              </div>
            </>
          )}

          <div>
            <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
              Description
            </label>
            <textarea
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                isLocationEntity
                  ? 'Container size, color, shelf location, or what is stored inside...'
                  : 'Model, color, visible details, or condition...'
              }
              className="w-full p-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60 resize-y"
            />
          </div>

          {(flatLabels.length > 0 || aiSuggestedNewLabels.length > 0) && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="block text-xs font-medium text-[#9AA2B1]">Tags</span>
                {aiRecommendedLabelIds.length > 0 && (
                  <span className="text-[11px] text-amber-300 inline-flex items-center gap-1">
                    <Sparkles size={12} />
                    {aiRecommendedLabelIds.length} recommended
                  </span>
                )}
              </div>

              {flatLabels.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {flatLabels.map((lbl) => {
                    const active = selectedLabelIds.includes(lbl.id);
                    const recommended = aiRecommendedLabelIds.includes(lbl.id);
                    return (
                      <button
                        key={lbl.id}
                        type="button"
                        onClick={() => toggleLabel(lbl.id)}
                        className={`min-h-[36px] px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                          active
                            ? 'bg-amber-500 text-[#0B0D10] font-semibold'
                            : recommended
                              ? 'bg-[#0B0D10] text-amber-200 border border-amber-500/45'
                              : 'bg-[#0B0D10] text-[#B8C0CE] border border-white/[0.08]'
                        }`}
                      >
                        {recommended && (
                          <Sparkles
                            size={12}
                            className={active ? 'text-[#0B0D10]' : 'text-amber-400'}
                          />
                        )}
                        <span>{lbl.name}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {aiSuggestedNewLabels.length > 0 && (
                <div className="rounded-xl bg-[#0B0D10] border border-white/[0.08] p-3 space-y-2">
                  <p className="text-[11px] font-medium text-[#9AA2B1]">
                    Suggested new tags (tap to create &amp; apply):
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {aiSuggestedNewLabels.map((suggestedName) => {
                      const isCreating = creatingSuggestedLabel === suggestedName;
                      return (
                        <button
                          key={suggestedName}
                          type="button"
                          disabled={Boolean(creatingSuggestedLabel)}
                          onClick={() => void handleCreateSuggestedLabel(suggestedName)}
                          className="min-h-[34px] px-2.5 rounded-lg bg-[#181C24] hover:bg-amber-500/20 border border-amber-500/35 text-xs font-medium text-amber-200 inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
                        >
                          {isCreating ? (
                            <Loader2 size={12} className="animate-spin text-amber-400" />
                          ) : (
                            <Plus size={12} className="text-amber-400" />
                          )}
                          <span>{suggestedName}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="pt-2 pb-safe flex gap-3">
            <button
              type="button"
              onClick={handleClose}
              disabled={submitting || identifying}
              className="flex-1 min-h-[48px] rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-sm font-medium text-[#E5E9F0] disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || resizingPhoto || identifying}
              className="flex-2 min-h-[48px] px-6 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {submitting ? <Loader2 size={17} className="animate-spin" /> : <Plus size={17} />}
              {submitting ? submitStatus || 'Creating...' : `Create ${activeTypeLabel}`}
            </button>
          </div>
        </form>
      </div>

      <CameraCaptureModal
        open={cameraOpen}
        existingCount={photos.length}
        maxPhotos={MAX_ITEM_PHOTOS}
        resizePreset={settings.imageResizePreset}
        onClose={() => setCameraOpen(false)}
        onConfirm={handleCameraConfirm}
        onUseSystemCamera={() => {
          void saveCreateItemDraft(buildDraftRef.current());
          cameraInputRef.current?.click();
        }}
      />

      <QRScannerModal
        open={qrScannerOpen}
        mode="capture-asset-id"
        onClose={() => setQrScannerOpen(false)}
        onAssetIdScanned={(scannedAssetId) => {
          setAssetId(scannedAssetId);
          setQrScannerOpen(false);
        }}
      />
    </div>
  );
}
