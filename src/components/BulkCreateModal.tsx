import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Crop,
  FolderTree,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Loader2,
  Minus,
  Package,
  Plus,
  QrCode,
  RefreshCw,
  Sparkles,
  Tag,
  X,
  XCircle,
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
  identifyItemsFromBulkPhoto,
  resolveDefaultItemEntityType,
  uploadItemAttachment,
} from '../lib/homeboxApi';
import {
  cropImageByBox2d,
  formatBytes,
  IMAGE_RESIZE_PRESET_INFO,
  inferImageMimeType,
  prepareImageForAiAnalysis,
  resizeImageFile,
} from '../lib/imageResize';
import {
  clearBulkCreateSession,
  saveBulkCreateSession,
  type BulkCreateSession,
  type StoredBulkReviewItem,
  type StoredBulkSourcePhoto,
} from '../lib/bulkCreateStorage';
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

const MAX_BULK_PHOTOS = 30;
const ANALYSIS_CONCURRENCY = 2;

interface BulkCreateModalProps {
  open: boolean;
  settings: HomeboxSettings;
  locations: HomeboxLocationSummary[];
  locationTree?: HomeboxLocationTreeNode[];
  locationAncestorMap?: Map<string, HomeboxLocationTreeNode[]>;
  labelTree: HomeboxLabelTreeNode[];
  entityTypes: HomeboxEntityType[];
  initialLocationId: string;
  initialLocationName: string;
  initialLocationPath: string;
  initialSession: BulkCreateSession | null;
  hasOverlayAbove?: boolean;
  onClose: () => void;
  onItemsMutated: () => void;
  onSelectCreatedItem: (itemId: string) => void;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createFreshSession(
  locationId: string,
  locationName: string,
  locationPath: string,
  defaultEntityTypeId = ''
): BulkCreateSession {
  return {
    sessionId: makeId('bulk'),
    locationId,
    locationName,
    locationPath,
    defaultEntityTypeId,
    phase: 'setup',
    detectMultiplePerPhoto: false,
    batchLabelIds: [],
    sourcePhotos: [],
    reviewItems: [],
    currentReviewIndex: 0,
    updatedAt: Date.now(),
  };
}

function normalizeResumedSession(saved: BulkCreateSession): BulkCreateSession {
  // Reset any in-flight 'analyzing' photos back to 'pending' so they automatically resume
  const sourcePhotos = (saved.sourcePhotos || []).map((photo) =>
    photo.status === 'analyzing' ? { ...photo, status: 'pending' as const } : photo
  );
  const reviewItems = Array.isArray(saved.reviewItems) ? saved.reviewItems : [];
  const nextIdx = findNextPendingIndex(reviewItems, saved.currentReviewIndex || 0);
  return {
    ...saved,
    sourcePhotos,
    reviewItems,
    currentReviewIndex: nextIdx,
    updatedAt: Date.now(),
  };
}

function findNextPendingIndex(items: StoredBulkReviewItem[], startAt: number): number {
  const safeStart = Math.max(0, startAt);
  for (let i = safeStart; i < items.length; i += 1) {
    if (items[i].status === 'pending') return i;
  }
  for (let i = 0; i < Math.min(safeStart, items.length); i += 1) {
    if (items[i].status === 'pending') return i;
  }
  return items.length;
}

export function BulkCreateModal({
  open,
  settings,
  locations,
  locationTree = [],
  locationAncestorMap,
  labelTree,
  entityTypes,
  initialLocationId,
  initialLocationName,
  initialLocationPath,
  initialSession,
  hasOverlayAbove = false,
  onClose,
  onItemsMutated,
  onSelectCreatedItem,
}: BulkCreateModalProps) {
  const [session, setSession] = useState<BulkCreateSession>(() =>
    initialSession
      ? normalizeResumedSession(initialSession)
      : createFreshSession(initialLocationId, initialLocationName, initialLocationPath)
  );
  const [resizingPhotos, setResizingPhotos] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [approveStatus, setApproveStatus] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [locallyCreatedLabels, setLocallyCreatedLabels] = useState<HomeboxLabel[]>([]);
  const [creatingSuggestedLabel, setCreatingSuggestedLabel] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const reviewScrollRef = useRef<HTMLDivElement>(null);

  // Refs for stable async persistence & concurrency pool
  const sessionRef = useRef<BulkCreateSession>(session);
  sessionRef.current = session;
  const openRef = useRef(open);
  openRef.current = open;
  const inFlightPhotoIdsRef = useRef<Set<string>>(new Set());
  const urlCacheRef = useRef<Map<string, string>>(new Map());
  const hydratedSessionIdRef = useRef<string | null>(null);

  const flatLabels = useMemo(() => {
    const base = flattenLabelTree(labelTree);
    if (locallyCreatedLabels.length === 0) return base;
    const seenIds = new Set(base.map((l) => l.id));
    const extras = locallyCreatedLabels
      .filter((l) => !seenIds.has(l.id))
      .map((l) => ({ ...l, depth: 0 }));
    return [...base, ...extras];
  }, [labelTree, locallyCreatedLabels]);

  const flatLabelsRef = useRef(flatLabels);
  flatLabelsRef.current = flatLabels;

  const defaultItemEntityType = useMemo(
    () => resolveDefaultItemEntityType(entityTypes),
    [entityTypes]
  );
  const entityTypesRef = useRef(entityTypes);
  entityTypesRef.current = entityTypes;

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const revokeAllCachedUrls = useCallback(() => {
    for (const url of urlCacheRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    urlCacheRef.current.clear();
  }, []);

  const getPreviewUrl = useCallback((cacheKey: string, blob?: Blob | null): string | null => {
    if (!blob) return null;
    const existing = urlCacheRef.current.get(cacheKey);
    if (existing) return existing;
    const nextUrl = URL.createObjectURL(blob);
    urlCacheRef.current.set(cacheKey, nextUrl);
    return nextUrl;
  }, []);

  // Initialize / re-hydrate session whenever modal opens
  useEffect(() => {
    if (!open) {
      inFlightPhotoIdsRef.current.clear();
      hydratedSessionIdRef.current = null;
      setCameraOpen(false);
      setQrScannerOpen(false);
      setConfirmDiscardOpen(false);
      setSetupError(null);
      setReviewError(null);
      setApproving(false);
      setApproveStatus(null);
      revokeAllCachedUrls();
      return;
    }

    if (!initialSession && hydratedSessionIdRef.current) {
      return;
    }

    const next = initialSession
      ? normalizeResumedSession(initialSession)
      : createFreshSession(initialLocationId, initialLocationName, initialLocationPath);

    if (hydratedSessionIdRef.current !== next.sessionId) {
      revokeAllCachedUrls();
      inFlightPhotoIdsRef.current.clear();
      hydratedSessionIdRef.current = next.sessionId;
      sessionRef.current = next;
      setSession(next);
      setSetupError(null);
      setReviewError(null);
      setConfirmDiscardOpen(false);
      if (next.sourcePhotos.length > 0 || next.phase !== 'setup') {
        void saveBulkCreateSession(next);
      }
    }
  }, [
    open,
    initialSession,
    initialLocationId,
    initialLocationName,
    initialLocationPath,
    revokeAllCachedUrls,
  ]);

  // Revoke object URLs on unmount
  useEffect(() => {
    return () => {
      revokeAllCachedUrls();
    };
  }, [revokeAllCachedUrls]);

  // Helper to update session state and persist immediately (or let debounced effect flush edits)
  const commitSession = useCallback(
    (updater: (prev: BulkCreateSession) => BulkCreateSession, persistNow = true) => {
      setSession((prev) => {
        const next = { ...updater(prev), updatedAt: Date.now() };
        sessionRef.current = next;
        if (persistNow && (next.sourcePhotos.length > 0 || next.phase !== 'setup')) {
          void saveBulkCreateSession(next);
        }
        return next;
      });
    },
    []
  );

  // Debounced IndexedDB persistence for form field typing
  useEffect(() => {
    if (!open) return;
    if (session.sourcePhotos.length === 0 && session.phase === 'setup') return;
    const timer = window.setTimeout(() => {
      void saveBulkCreateSession(sessionRef.current);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, session]);

  // Flush progress immediately if mobile tab backgrounds or reloads
  useEffect(() => {
    if (!open) return;
    const flushNow = () => {
      const cur = sessionRef.current;
      if (cur.sourcePhotos.length > 0 || cur.phase !== 'setup') {
        void saveBulkCreateSession(cur);
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [open]);

  // Background Gemini analysis worker for a single source photo
  const analyzeSinglePhoto = useCallback(
    async (sessionId: string, photo: StoredBulkSourcePhoto, detectMultiple: boolean) => {
      const curSettings = settingsRef.current;
      const labelPayload = flatLabelsRef.current.map((l) => ({
        id: l.id,
        name: l.name,
      }));

      const resolvedDefaultType = (() => {
        const list = entityTypesRef.current;
        const chosenId = sessionRef.current.defaultEntityTypeId;
        return (
          (chosenId ? list.find((et) => et.id === chosenId) : undefined) ||
          resolveDefaultItemEntityType(list)
        );
      })();
      const batchIsLocation = Boolean(resolvedDefaultType?.isLocation);
      const batchEntityTypeId =
        resolvedDefaultType?.id || sessionRef.current.defaultEntityTypeId || '';

      try {
        const analysisFile = await prepareImageForAiAnalysis(
          photo.blob,
          photo.name || 'photo.jpg'
        );

        const result = await identifyItemsFromBulkPhoto(
          curSettings,
          analysisFile,
          labelPayload,
          detectMultiple,
          {
            entityTypeName: resolvedDefaultType?.name,
            isLocation: batchIsLocation,
          }
        );

        // Abort if user discarded or switched sessions while request was in-flight
        if (!openRef.current || sessionRef.current.sessionId !== sessionId) return;

        const detectedList = Array.isArray(result.items) ? result.items : [];
        const newReviewItems: StoredBulkReviewItem[] = [];

        if (detectedList.length === 0) {
          // Ensure every analyzed photo yields at least one reviewable entry rather than vanishing silently
          newReviewItems.push({
            id: makeId('item'),
            sourcePhotoId: photo.id,
            croppedPhotoBlob: null,
            useCroppedPhoto: false,
            entityTypeId: batchEntityTypeId || undefined,
            name: '',
            locationId: sessionRef.current.locationId,
            assetId: '',
            manufacturer: '',
            modelNumber: '',
            serialNumber: '',
            quantity: 1,
            description: '',
            selectedLabelIds: [...sessionRef.current.batchLabelIds],
            aiRecommendedLabelIds: [],
            aiSuggestedNewLabels: [],
            status: 'pending',
            error: `Gemini did not automatically detect a ${(resolvedDefaultType?.name || 'item').toLowerCase()} in this photo. Fill in the details manually or reject to skip.`,
          });
        } else {
          for (const identified of detectedList) {
            let croppedBlob: Blob | null = null;
            if (detectMultiple && identified.box2d) {
              croppedBlob = await cropImageByBox2d(
                photo.blob,
                identified.box2d,
                curSettings.imageResizePreset
              );
            }

            if (!openRef.current || sessionRef.current.sessionId !== sessionId) return;

            const mergedLabels = Array.from(
              new Set([
                ...sessionRef.current.batchLabelIds,
                ...(identified.recommendedLabelIds || []),
              ])
            );

            newReviewItems.push({
              id: makeId('item'),
              sourcePhotoId: photo.id,
              croppedPhotoBlob: croppedBlob,
              useCroppedPhoto: Boolean(croppedBlob),
              entityTypeId: batchEntityTypeId || undefined,
              name: identified.name || '',
              locationId: sessionRef.current.locationId,
              assetId: '',
              manufacturer: batchIsLocation ? '' : identified.manufacturer || '',
              modelNumber: batchIsLocation ? '' : identified.modelNumber || '',
              serialNumber: batchIsLocation ? '' : identified.serialNumber || '',
              quantity: 1,
              description: identified.description || '',
              selectedLabelIds: mergedLabels,
              aiRecommendedLabelIds: identified.recommendedLabelIds || [],
              aiSuggestedNewLabels: identified.recommendedNewLabels || [],
              status: 'pending',
            });
          }
        }

        commitSession((prev) => {
          if (prev.sessionId !== sessionId) return prev;
          const nextPhotos = prev.sourcePhotos.map((p) =>
            p.id === photo.id ? { ...p, status: 'done' as const, error: undefined } : p
          );
          const nextItems = [...prev.reviewItems, ...newReviewItems];
          // If the user was waiting at the end of the list, point right at the first newly arrived item
          const currentItem = prev.reviewItems[prev.currentReviewIndex];
          const nextIndex =
            currentItem && currentItem.status === 'pending'
              ? prev.currentReviewIndex
              : findNextPendingIndex(nextItems, prev.currentReviewIndex);

          return {
            ...prev,
            sourcePhotos: nextPhotos,
            reviewItems: nextItems,
            currentReviewIndex: nextIndex,
          };
        }, true);
      } catch (err) {
        if (!openRef.current || sessionRef.current.sessionId !== sessionId) return;
        const message =
          err instanceof Error ? err.message : 'Unable to analyze this photo with Gemini.';
        commitSession((prev) => {
          if (prev.sessionId !== sessionId) return prev;
          return {
            ...prev,
            sourcePhotos: prev.sourcePhotos.map((p) =>
              p.id === photo.id ? { ...p, status: 'error' as const, error: message } : p
            ),
          };
        }, true);
      } finally {
        inFlightPhotoIdsRef.current.delete(photo.id);
      }
    },
    [commitSession]
  );

  // Concurrency-2 queue dispatcher while in 'review' phase
  useEffect(() => {
    if (!open || session.phase !== 'review') return;

    const pendingPhotos = session.sourcePhotos.filter(
      (p) => p.status === 'pending' && !inFlightPhotoIdsRef.current.has(p.id)
    );
    const availableSlots = ANALYSIS_CONCURRENCY - inFlightPhotoIdsRef.current.size;
    if (pendingPhotos.length === 0 || availableSlots <= 0) return;

    const toStart = pendingPhotos.slice(0, availableSlots);
    const startIds = new Set(toStart.map((p) => p.id));
    toStart.forEach((p) => inFlightPhotoIdsRef.current.add(p.id));

    commitSession((prev) => ({
      ...prev,
      sourcePhotos: prev.sourcePhotos.map((p) =>
        startIds.has(p.id) ? { ...p, status: 'analyzing' as const, error: undefined } : p
      ),
    }), true);

    for (const photo of toStart) {
      void analyzeSinglePhoto(session.sessionId, photo, session.detectMultiplePerPhoto);
    }
  }, [
    open,
    session.phase,
    session.sessionId,
    session.detectMultiplePerPhoto,
    session.sourcePhotos,
    commitSession,
    analyzeSinglePhoto,
  ]);

  // Derived progress stats
  const totalPhotos = session.sourcePhotos.length;
  const donePhotosCount = useMemo(
    () => session.sourcePhotos.filter((p) => p.status === 'done').length,
    [session.sourcePhotos]
  );
  const errorPhotos = useMemo(
    () => session.sourcePhotos.filter((p) => p.status === 'error'),
    [session.sourcePhotos]
  );
  const completedOrErroredPhotos = donePhotosCount + errorPhotos.length;
  const allPhotosSettled =
    totalPhotos > 0 &&
    session.sourcePhotos.every((p) => p.status === 'done' || p.status === 'error');
  const pendingReviewCount = useMemo(
    () => session.reviewItems.filter((it) => it.status === 'pending').length,
    [session.reviewItems]
  );
  const actionedReviewCount = useMemo(
    () => session.reviewItems.filter((it) => it.status !== 'pending').length,
    [session.reviewItems]
  );

  // Auto-transition to Summary once all photos are settled and every item has been actioned
  useEffect(() => {
    if (!open || session.phase !== 'review') return;
    if (allPhotosSettled && pendingReviewCount === 0 && totalPhotos > 0) {
      commitSession((prev) => ({
        ...prev,
        phase: 'summary',
      }), true);
    }
  }, [open, session.phase, allPhotosSettled, pendingReviewCount, totalPhotos, commitSession]);

  const activeItem =
    session.phase === 'review' &&
    session.currentReviewIndex >= 0 &&
    session.currentReviewIndex < session.reviewItems.length &&
    session.reviewItems[session.currentReviewIndex].status === 'pending'
      ? session.reviewItems[session.currentReviewIndex]
      : null;

  // Scroll review form to top whenever we advance to a new item
  useEffect(() => {
    if (activeItem?.id && reviewScrollRef.current) {
      reviewScrollRef.current.scrollTop = 0;
    }
    setReviewError(null);
  }, [activeItem?.id]);

  const sourcePhotoMap = useMemo(() => {
    const map = new Map<string, StoredBulkSourcePhoto>();
    for (const p of session.sourcePhotos) {
      map.set(p.id, p);
    }
    return map;
  }, [session.sourcePhotos]);

  const handleRequestClose = useCallback(() => {
    if (approving) return;
    if (session.phase === 'summary') {
      void clearBulkCreateSession();
      onClose();
      return;
    }
    if (session.phase === 'setup' && session.sourcePhotos.length === 0) {
      void clearBulkCreateSession();
      onClose();
      return;
    }
    setConfirmDiscardOpen(true);
  }, [approving, session.phase, session.sourcePhotos.length, onClose]);

  const handleConfirmDiscard = () => {
    setConfirmDiscardOpen(false);
    inFlightPhotoIdsRef.current.clear();
    void clearBulkCreateSession();
    onClose();
  };

  // Register swipe-back handlers (LIFO: discard confirm -> camera -> bulk modal)
  useBackHandler(open && !hasOverlayAbove, handleRequestClose);
  useBackHandler(confirmDiscardOpen && !hasOverlayAbove, () => setConfirmDiscardOpen(false));

  if (!open) return null;

  // -------------------------------------------------------------------------
  // Setup Phase Handlers
  // -------------------------------------------------------------------------

  const handleUploadFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(e.target.files || []);
    e.target.value = '';
    if (selectedFiles.length === 0) return;

    const remaining = MAX_BULK_PHOTOS - sessionRef.current.sourcePhotos.length;
    if (remaining <= 0) {
      setSetupError(`You can add up to ${MAX_BULK_PHOTOS} photos per batch.`);
      return;
    }

    const toProcess = selectedFiles.slice(0, remaining);
    const trimmed = selectedFiles.length - toProcess.length;

    setResizingPhotos(true);
    setSetupError(null);
    try {
      const processed: StoredBulkSourcePhoto[] = [];
      for (const rawFile of toProcess) {
        const resized = await resizeImageFile(rawFile, settings.imageResizePreset);
        const normalizedMime = inferImageMimeType(resized.file, resized.file.name);
        processed.push({
          id: makeId('photo'),
          name: resized.file.name || 'photo.jpg',
          type: normalizedMime,
          lastModified: resized.file.lastModified || Date.now(),
          sizeBytes: resized.resizedBytes,
          blob: resized.file,
          status: 'pending',
        });
      }

      commitSession((prev) => ({
        ...prev,
        sourcePhotos: [...prev.sourcePhotos, ...processed],
      }), true);

      if (trimmed > 0) {
        setSetupError(
          `Added ${toProcess.length} photo${toProcess.length === 1 ? '' : 's'}. Maximum is ${MAX_BULK_PHOTOS} photos per batch.`
        );
      }
    } catch {
      setSetupError('Unable to process one or more selected photos.');
    } finally {
      setResizingPhotos(false);
    }
  };

  const handleTakePhotosClick = () => {
    if (resizingPhotos) return;
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function'
    ) {
      setCameraOpen(true);
    } else {
      if (sessionRef.current.sourcePhotos.length > 0) {
        void saveBulkCreateSession(sessionRef.current);
      }
      cameraInputRef.current?.click();
    }
  };

  const handleCameraConfirm = (capturedFiles: File[]) => {
    setCameraOpen(false);
    if (capturedFiles.length === 0) return;
    const remaining = MAX_BULK_PHOTOS - sessionRef.current.sourcePhotos.length;
    if (remaining <= 0) return;

    const accepted: StoredBulkSourcePhoto[] = capturedFiles.slice(0, remaining).map((file) => ({
      id: makeId('photo'),
      name: file.name || 'photo.jpg',
      type: file.type || 'image/jpeg',
      lastModified: file.lastModified || Date.now(),
      sizeBytes: file.size,
      blob: file,
      status: 'pending',
    }));

    setSetupError(null);
    commitSession((prev) => ({
      ...prev,
      sourcePhotos: [...prev.sourcePhotos, ...accepted],
    }), true);
  };

  const handleRemoveSourcePhoto = (photoId: string) => {
    const cacheKey = `photo:${photoId}`;
    const existingUrl = urlCacheRef.current.get(cacheKey);
    if (existingUrl) {
      URL.revokeObjectURL(existingUrl);
      urlCacheRef.current.delete(cacheKey);
    }
    commitSession((prev) => ({
      ...prev,
      sourcePhotos: prev.sourcePhotos.filter((p) => p.id !== photoId),
    }), true);
  };

  const toggleBatchLabel = (labelId: string) => {
    commitSession((prev) => ({
      ...prev,
      batchLabelIds: prev.batchLabelIds.includes(labelId)
        ? prev.batchLabelIds.filter((id) => id !== labelId)
        : [...prev.batchLabelIds, labelId],
    }), true);
  };

  const handleStartAnalysis = () => {
    if (session.sourcePhotos.length === 0 || resizingPhotos) return;
    setSetupError(null);
    commitSession((prev) => ({
      ...prev,
      phase: 'review',
      currentReviewIndex: 0,
    }), true);
  };

  // -------------------------------------------------------------------------
  // Review Phase Handlers
  // -------------------------------------------------------------------------

  const updateActiveItemField = (patch: Partial<StoredBulkReviewItem>) => {
    if (!activeItem) return;
    const targetId = activeItem.id;
    commitSession(
      (prev) => ({
        ...prev,
        reviewItems: prev.reviewItems.map((it) =>
          it.id === targetId ? { ...it, ...patch } : it
        ),
      }),
      false // debounced effect saves rapid keystrokes cleanly
    );
  };

  const toggleActiveItemLabel = (labelId: string) => {
    if (!activeItem) return;
    const nextLabels = activeItem.selectedLabelIds.includes(labelId)
      ? activeItem.selectedLabelIds.filter((id) => id !== labelId)
      : [...activeItem.selectedLabelIds, labelId];
    updateActiveItemField({ selectedLabelIds: nextLabels });
  };

  const handleCreateSuggestedLabel = async (labelName: string) => {
    if (!activeItem || creatingSuggestedLabel) return;
    setCreatingSuggestedLabel(labelName);
    setReviewError(null);
    try {
      const created = await createLabel(settings, { name: labelName });
      if (created?.id) {
        setLocallyCreatedLabels((prev) => [...prev, created]);
        const targetId = activeItem.id;
        commitSession((prev) => ({
          ...prev,
          reviewItems: prev.reviewItems.map((it) =>
            it.id === targetId
              ? {
                  ...it,
                  selectedLabelIds: it.selectedLabelIds.includes(created.id)
                    ? it.selectedLabelIds
                    : [...it.selectedLabelIds, created.id],
                  aiRecommendedLabelIds: it.aiRecommendedLabelIds.includes(created.id)
                    ? it.aiRecommendedLabelIds
                    : [...it.aiRecommendedLabelIds, created.id],
                  aiSuggestedNewLabels: it.aiSuggestedNewLabels.filter(
                    (s) => s.toLowerCase() !== labelName.toLowerCase()
                  ),
                }
              : it
          ),
        }), true);
        onItemsMutated();
      }
    } catch (err) {
      setReviewError(
        err instanceof Error ? err.message : `Unable to create tag "${labelName}".`
      );
    } finally {
      setCreatingSuggestedLabel(null);
    }
  };

  const handleRejectActiveItem = () => {
    if (!activeItem || approving) return;
    const targetId = activeItem.id;
    setReviewError(null);
    commitSession((prev) => {
      const nextItems = prev.reviewItems.map((it) =>
        it.id === targetId
          ? { ...it, status: 'rejected' as const, error: undefined }
          : it
      );
      const nextIdx = findNextPendingIndex(nextItems, prev.currentReviewIndex + 1);
      return {
        ...prev,
        reviewItems: nextItems,
        currentReviewIndex: nextIdx,
      };
    }, true);
  };

  const resolveEntityType = (typeId?: string): HomeboxEntityType | undefined => {
    if (typeId) {
      const found = entityTypes.find((et) => et.id === typeId);
      if (found) return found;
    }
    return defaultItemEntityType;
  };

  const sessionDefaultEntityType = resolveEntityType(session.defaultEntityTypeId);
  const sessionDefaultIsLocation = Boolean(sessionDefaultEntityType?.isLocation);
  const sessionDefaultTypeLabel =
    sessionDefaultEntityType?.name?.trim() || (sessionDefaultIsLocation ? 'Location' : 'Item');

  const activeItemEntityType = resolveEntityType(
    activeItem?.entityTypeId || session.defaultEntityTypeId
  );
  const activeItemIsLocation = Boolean(activeItemEntityType?.isLocation);
  const activeItemTypeLabel =
    activeItemEntityType?.name?.trim() || (activeItemIsLocation ? 'Location' : 'Item');

  const handleApproveActiveItem = async () => {
    if (!activeItem || approving) return;
    if (!activeItem.name.trim()) {
      setReviewError(`Please enter a ${activeItemTypeLabel.toLowerCase()} name before approving.`);
      return;
    }

    const targetId = activeItem.id;
    const sourcePhoto = sourcePhotoMap.get(activeItem.sourcePhotoId);
    const chosenBlob =
      activeItem.useCroppedPhoto && activeItem.croppedPhotoBlob
        ? activeItem.croppedPhotoBlob
        : sourcePhoto?.blob || null;
    const safeFileName = `${activeItem.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'item'}.jpg`;

    const payload = {
      name: activeItem.name.trim(),
      assetId: activeItem.assetId.trim() || undefined,
      ...(activeItemIsLocation
        ? {}
        : {
            manufacturer: activeItem.manufacturer.trim() || undefined,
            modelNumber: activeItem.modelNumber.trim() || undefined,
            serialNumber: activeItem.serialNumber.trim() || undefined,
            quantity: Math.max(1, Math.round(activeItem.quantity || 1)),
          }),
      description: activeItem.description.trim(),
      locationId: activeItem.locationId || undefined,
      labelIds: activeItem.selectedLabelIds,
      entityTypeId: activeItemEntityType?.id || undefined,
      isLocation: activeItemIsLocation,
    };

    const queueItemOffline = async () => {
      await enqueueOfflineOperation({
        kind: 'create_item',
        label: `Create ${activeItemTypeLabel} "${payload.name}"${chosenBlob ? ' (1 photo)' : ''}`,
        payload,
        photos: chosenBlob
          ? [
              {
                name: safeFileName,
                type: chosenBlob.type || 'image/jpeg',
                lastModified: Date.now(),
                blob: chosenBlob,
                isPrimary: true,
              },
            ]
          : [],
      });

      commitSession((prev) => {
        const nextItems = prev.reviewItems.map((it) =>
          it.id === targetId
            ? { ...it, status: 'queued' as const, error: undefined }
            : it
        );
        const nextIdx = findNextPendingIndex(nextItems, prev.currentReviewIndex + 1);
        return {
          ...prev,
          reviewItems: nextItems,
          currentReviewIndex: nextIdx,
        };
      }, true);
    };

    setApproving(true);
    setApproveStatus(
      isCurrentlyOffline()
        ? 'Queueing offline...'
        : `Creating ${activeItemTypeLabel.toLowerCase()}...`
    );
    setReviewError(null);

    try {
      if (isCurrentlyOffline()) {
        await queueItemOffline();
        return;
      }

      const created = await createItem(settings, payload);

      if (chosenBlob && created?.id) {
        setApproveStatus('Uploading photo...');
        const photoFile = new File([chosenBlob], safeFileName, {
          type: chosenBlob.type || 'image/jpeg',
          lastModified: Date.now(),
        });
        try {
          await uploadItemAttachment(settings, created.id, photoFile, true);
        } catch (photoErr) {
          if (isOfflineOrNetworkError(photoErr)) {
            await enqueueOfflineOperation({
              kind: 'upload_attachment',
              label: `Upload photo for "${payload.name}"`,
              itemId: created.id,
              photo: {
                name: safeFileName,
                type: chosenBlob.type || 'image/jpeg',
                lastModified: Date.now(),
                blob: chosenBlob,
                isPrimary: true,
              },
            });
          } else {
            console.warn('Bulk create photo upload failed after item creation:', photoErr);
          }
        }
      }

      commitSession((prev) => {
        const nextItems = prev.reviewItems.map((it) =>
          it.id === targetId
            ? {
                ...it,
                status: 'created' as const,
                createdItemId: created.id,
                error: undefined,
              }
            : it
        );
        const nextIdx = findNextPendingIndex(nextItems, prev.currentReviewIndex + 1);
        return {
          ...prev,
          reviewItems: nextItems,
          currentReviewIndex: nextIdx,
        };
      }, true);

      onItemsMutated();
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        await queueItemOffline();
        return;
      }
      setReviewError(err instanceof Error ? err.message : 'Failed to create item.');
    } finally {
      setApproving(false);
      setApproveStatus(null);
    }
  };

  const handleRetryFailedPhotos = () => {
    if (errorPhotos.length === 0) return;
    commitSession((prev) => ({
      ...prev,
      phase: 'review',
      sourcePhotos: prev.sourcePhotos.map((p) =>
        p.status === 'error' ? { ...p, status: 'pending' as const, error: undefined } : p
      ),
    }), true);
  };

  const handleFinishSummary = () => {
    void clearBulkCreateSession();
    onItemsMutated();
    onClose();
  };

  // Computed metrics for UI
  const totalSetupBytes = session.sourcePhotos.reduce((sum, p) => sum + p.sizeBytes, 0);
  const progressPercent =
    totalPhotos > 0 ? Math.round((completedOrErroredPhotos / totalPhotos) * 100) : 0;

  const createdItems = session.reviewItems.filter((it) => it.status === 'created');
  const queuedItems = session.reviewItems.filter((it) => it.status === 'queued');
  const rejectedItems = session.reviewItems.filter((it) => it.status === 'rejected');

  const activeSourcePhoto = activeItem
    ? sourcePhotoMap.get(activeItem.sourcePhotoId) || null
    : null;
  const activeCroppedUrl =
    activeItem?.croppedPhotoBlob
      ? getPreviewUrl(`crop:${activeItem.id}`, activeItem.croppedPhotoBlob)
      : null;
  const activeFullUrl = activeSourcePhoto
    ? getPreviewUrl(`photo:${activeSourcePhoto.id}`, activeSourcePhoto.blob)
    : null;
  const activeDisplayUrl =
    activeItem?.useCroppedPhoto && activeCroppedUrl ? activeCroppedUrl : activeFullUrl;

  const hasCustomInstructions = Boolean(settings.itemCreationInstructions?.trim());

  return (
    <div className="fixed inset-0 z-50 bg-[#0B0D10] flex flex-col">
      {/* Sticky Top Header */}
      <header className="shrink-0 bg-[#101318] border-b border-white/[0.08] pt-safe">
        <div className="max-w-3xl mx-auto px-4 h-[54px] flex items-center justify-between gap-3">
          <div className="min-w-0 flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-400 flex items-center justify-center shrink-0">
              <Layers size={16} />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[#F3F5F8] truncate">
                {session.phase === 'setup'
                  ? 'Bulk Create Items'
                  : session.phase === 'review'
                    ? 'Review Detected Items'
                    : 'Bulk Create Summary'}
              </h2>
              <p className="text-[11px] text-[#8E96A4] truncate">
                {session.locationPath || session.locationName}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleRequestClose}
            disabled={approving}
            aria-label="Close bulk create"
            className="min-w-[44px] min-h-[44px] -mr-2 rounded-xl flex items-center justify-center text-[#9AA2B1] hover:text-white hover:bg-white/[0.06] disabled:opacity-40 shrink-0"
          >
            <X size={20} />
          </button>
        </div>

        {/* Live Gemini Analysis Progress Bar (Visible during Review) */}
        {session.phase === 'review' && (
          <div className="border-t border-white/[0.06] bg-[#14171D]">
            <div className="max-w-3xl mx-auto px-4 py-2.5 space-y-2">
              <div className="flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  {!allPhotosSettled ? (
                    <Loader2 size={14} className="animate-spin text-amber-400 shrink-0" />
                  ) : errorPhotos.length > 0 ? (
                    <AlertCircle size={14} className="text-rose-400 shrink-0" />
                  ) : (
                    <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
                  )}
                  <span className="font-mono tabular-nums text-[#E5E9F0] truncate">
                    {!allPhotosSettled
                      ? `Analyzed ${donePhotosCount} of ${totalPhotos} photo${totalPhotos === 1 ? '' : 's'}`
                      : `All ${totalPhotos} photo${totalPhotos === 1 ? '' : 's'} analyzed`}
                  </span>
                  {session.reviewItems.length > 0 && (
                    <>
                      <span aria-hidden="true" className="text-[#5E6676]">
                        ·
                      </span>
                      <span className="font-mono tabular-nums text-[#9AA2B1] shrink-0">
                        {actionedReviewCount}/{session.reviewItems.length} reviewed
                      </span>
                    </>
                  )}
                </div>

                {errorPhotos.length > 0 && (
                  <button
                    type="button"
                    onClick={handleRetryFailedPhotos}
                    className="min-h-[30px] px-2.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-200 hover:bg-rose-500/25 text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw size={11} />
                    <span>Retry {errorPhotos.length} failed</span>
                  </button>
                )}
              </div>

              <div
                className="h-1.5 w-full rounded-full bg-[#0B0D10] overflow-hidden"
                role="progressbar"
                aria-valuenow={progressPercent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full bg-amber-500 transition-[width] duration-300 ease-out"
                  style={{ width: `${Math.max(allPhotosSettled ? 100 : 6, progressPercent)}%` }}
                />
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Hidden File Inputs for Setup */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleUploadFilesChange}
        className="hidden"
      />
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleUploadFilesChange}
        className="hidden"
      />

      {/* =================================================================== */}
      {/* PHASE 1: SETUP                                                      */}
      {/* =================================================================== */}
      {session.phase === 'setup' && (
        <>
          <div className="flex-1 overflow-y-auto">
            <div className="max-w-3xl mx-auto px-4 py-5 space-y-6">
              {setupError && (
                <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 flex items-center gap-2 text-xs text-rose-200">
                  <AlertCircle size={16} className="text-rose-400 shrink-0" />
                  <span>{setupError}</span>
                </div>
              )}

              {/* Destination Location Context */}
              <div className="rounded-2xl bg-[#14171D] border border-white/[0.08] p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs text-[#8E96A4]">
                    {sessionDefaultIsLocation ? 'Parent location' : 'Target location'}
                  </p>
                  <p className="text-base font-bold text-[#F3F5F8] truncate mt-0.5">
                    {session.locationName}
                  </p>
                  {session.locationPath && session.locationPath !== session.locationName && (
                    <p className="text-xs text-[#7D8596] truncate mt-0.5">{session.locationPath}</p>
                  )}
                </div>
                <span className="text-xs text-[#9AA2B1] shrink-0">
                  {sessionDefaultIsLocation
                    ? `All ${sessionDefaultTypeLabel.toLowerCase()}s nested here`
                    : 'All items added here'}
                </span>
              </div>

              {/* Default Entity Type Selector */}
              {entityTypes.length > 0 && (
                <section className="rounded-2xl bg-[#14171D] border border-white/[0.08] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="bulk-default-entity-type"
                      className="text-sm font-semibold text-[#F3F5F8]"
                    >
                      Entity Type
                    </label>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                        sessionDefaultIsLocation
                          ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                          : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                      }`}
                    >
                      {sessionDefaultIsLocation ? (
                        <FolderTree size={11} />
                      ) : (
                        <Package size={11} />
                      )}
                      <span>{sessionDefaultIsLocation ? 'Location' : 'Item'}</span>
                    </span>
                  </div>
                  <select
                    id="bulk-default-entity-type"
                    value={sessionDefaultEntityType?.id || ''}
                    onChange={(e) =>
                      commitSession(
                        (prev) => ({ ...prev, defaultEntityTypeId: e.target.value }),
                        false
                      )
                    }
                    className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm font-medium text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                  >
                    {entityTypes.map((et) => (
                      <option key={et.id} value={et.id}>
                        {et.name} ({et.isLocation ? 'Location' : 'Item'})
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-[#7D8596]">
                    Applies to all photos in this batch. You can still change the entity type on any individual card during review.
                  </p>
                </section>
              )}

              {/* Photo Capture & Multi-Upload */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#F3F5F8]">
                    1. Add {sessionDefaultIsLocation ? `${sessionDefaultTypeLabel}` : 'Item'} Photos
                  </h3>
                  <span className="text-xs font-mono tabular-nums text-[#8E96A4]">
                    {session.sourcePhotos.length} / {MAX_BULK_PHOTOS}
                    {session.sourcePhotos.length > 0 ? ` · ${formatBytes(totalSetupBytes)}` : ''}
                  </span>
                </div>

                {resizingPhotos ? (
                  <div className="min-h-[56px] rounded-2xl border border-dashed border-white/[0.16] bg-[#14171D] flex items-center justify-center gap-2.5 text-sm text-[#CBD2DF]">
                    <Loader2 size={18} className="animate-spin text-amber-400" />
                    <span>Preparing photos...</span>
                  </div>
                ) : (
                  session.sourcePhotos.length < MAX_BULK_PHOTOS && (
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={handleTakePhotosClick}
                        className="min-h-[56px] px-4 rounded-2xl border border-dashed border-white/[0.18] hover:border-amber-500/55 bg-[#14171D] flex items-center justify-center gap-2.5 text-sm font-semibold text-[#F3F5F8] transition-colors"
                      >
                        <Camera size={19} className="text-amber-400 shrink-0" />
                        <span className="whitespace-nowrap">Take Photos</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => uploadInputRef.current?.click()}
                        className="min-h-[56px] px-4 rounded-2xl border border-dashed border-white/[0.18] hover:border-amber-500/55 bg-[#14171D] flex items-center justify-center gap-2.5 text-sm font-semibold text-[#F3F5F8] transition-colors"
                      >
                        <ImagePlus size={19} className="text-amber-400 shrink-0" />
                        <span className="whitespace-nowrap">Upload Photos</span>
                      </button>
                    </div>
                  )
                )}

                {session.sourcePhotos.length === 0 ? (
                  <p className="text-xs text-[#7D8596]">
                    Snap multiple photos in a row or pick several from your library. Auto-resize:{' '}
                    {IMAGE_RESIZE_PRESET_INFO[settings.imageResizePreset].label} (
                    {IMAGE_RESIZE_PRESET_INFO[settings.imageResizePreset].detail}).
                  </p>
                ) : (
                  <div className="grid grid-cols-3 sm:grid-cols-5 gap-2.5">
                    {session.sourcePhotos.map((photo, idx) => {
                      const previewUrl = getPreviewUrl(`photo:${photo.id}`, photo.blob);
                      return (
                        <div
                          key={photo.id}
                          className="relative aspect-square rounded-xl overflow-hidden bg-[#14171D] border border-white/[0.1]"
                        >
                          {previewUrl ? (
                            <img
                              src={previewUrl}
                              alt={`Batch photo ${idx + 1}`}
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-[#5E6676]">
                              <ImageIcon size={20} />
                            </div>
                          )}
                          <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 font-mono tabular-nums text-[10px] font-semibold text-white">
                            #{idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveSourcePhoto(photo.id)}
                            aria-label={`Remove photo ${idx + 1}`}
                            className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-black/75 hover:bg-rose-600 text-white flex items-center justify-center transition-colors"
                          >
                            <X size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Multi-Item Detection Toggle */}
              <section className="rounded-2xl bg-[#14171D] border border-white/[0.08] p-4">
                <button
                  type="button"
                  role="switch"
                  aria-checked={session.detectMultiplePerPhoto}
                  onClick={() =>
                    commitSession((prev) => ({
                      ...prev,
                      detectMultiplePerPhoto: !prev.detectMultiplePerPhoto,
                    }), true)
                  }
                  className="w-full flex items-start justify-between gap-4 text-left"
                >
                  <div className="space-y-1 min-w-0">
                    <p className="text-sm font-semibold text-[#F3F5F8]">
                      Treat multiple items in one photo as separate items
                    </p>
                    <p className="text-xs text-[#8E96A4] leading-relaxed">
                      Off by default (1 photo creates 1 item). Turn on to detect and auto-crop each
                      distinct item shown in a single picture, with a full-photo toggle during
                      review.
                    </p>
                  </div>
                  <span
                    className={`mt-0.5 w-12 h-7 rounded-full p-1 transition-colors shrink-0 flex items-center ${
                      session.detectMultiplePerPhoto
                        ? 'bg-amber-500 justify-end'
                        : 'bg-[#262B36] justify-start'
                    }`}
                  >
                    <span className="w-5 h-5 rounded-full bg-white shadow-sm block" />
                  </span>
                </button>
              </section>

              {/* Batch Tags Selection */}
              {flatLabels.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Tag size={14} className="text-amber-400 shrink-0" />
                      <h3 className="text-sm font-semibold text-[#F3F5F8]">
                        2. Apply Tags to All Items
                      </h3>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-[#8E96A4]">
                      {session.batchLabelIds.length} selected
                    </span>
                  </div>
                  <p className="text-xs text-[#7D8596]">
                    Optional. Selected batch tags will be combined with Gemini&apos;s per-item
                    tag recommendations.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {flatLabels.map((lbl) => {
                      const active = session.batchLabelIds.includes(lbl.id);
                      return (
                        <button
                          key={lbl.id}
                          type="button"
                          onClick={() => toggleBatchLabel(lbl.id)}
                          className={`min-h-[38px] px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                            active
                              ? 'bg-amber-500 text-[#0B0D10] font-semibold'
                              : 'bg-[#14171D] text-[#B8C0CE] border border-white/[0.08] hover:border-white/[0.2]'
                          }`}
                        >
                          {active && <Check size={13} strokeWidth={2.6} />}
                          <span>{lbl.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {hasCustomInstructions && (
                <p className="text-xs text-[#8E96A4]">
                  Gemini analysis will also follow your custom item instructions from Settings.
                </p>
              )}
            </div>
          </div>

          {/* Sticky Setup Footer */}
          <footer className="shrink-0 bg-[#101318] border-t border-white/[0.08] px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="max-w-3xl mx-auto flex items-center gap-3">
              <button
                type="button"
                onClick={handleRequestClose}
                className="min-h-[48px] px-5 rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-sm font-medium text-[#E5E9F0] whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={session.sourcePhotos.length === 0 || resizingPhotos}
                onClick={handleStartAnalysis}
                className="flex-1 min-h-[48px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-45 transition-colors whitespace-nowrap"
              >
                <Sparkles size={17} />
                <span>
                  {session.sourcePhotos.length === 0
                    ? 'Add Photos to Start'
                    : `Start Analysis (${session.sourcePhotos.length} photo${
                        session.sourcePhotos.length === 1 ? '' : 's'
                      })`}
                </span>
              </button>
            </div>
          </footer>
        </>
      )}

      {/* =================================================================== */}
      {/* PHASE 2: STREAMING ONE-BY-ONE REVIEW                                */}
      {/* =================================================================== */}
      {session.phase === 'review' && (
        <>
          <div ref={reviewScrollRef} className="flex-1 overflow-y-auto">
            <div className="max-w-3xl mx-auto px-4 py-4 space-y-4">
              {!activeItem ? (
                /* Focused Waiting State while Gemini analyzes the first or next photo */
                <div className="rounded-2xl bg-[#14171D] border border-white/[0.08] p-10 text-center space-y-3 mt-4">
                  <Loader2 size={30} className="animate-spin text-amber-400 mx-auto" />
                  <h3 className="text-base font-semibold text-[#F3F5F8]">
                    {session.reviewItems.length === 0
                      ? 'Analyzing your first photo with Gemini...'
                      : 'Waiting for the next photo to finish...'}
                  </h3>
                  <p className="text-xs text-[#8E96A4] max-w-sm mx-auto leading-relaxed">
                    Items appear here immediately as each photo completes—you don&apos;t have to
                    wait for the entire batch.
                  </p>
                </div>
              ) : (
                <>
                  {/* Item Counter Row (Unboxed Typographic Metadata) */}
                  <div className="flex items-center justify-between gap-2 text-xs text-[#9AA2B1]">
                    <span className="font-mono tabular-nums font-semibold text-[#F3F5F8]">
                      Item {session.currentReviewIndex + 1} of {session.reviewItems.length}
                      {!allPhotosSettled ? '+' : ''}
                    </span>
                    <span className="font-mono tabular-nums text-[#8E96A4]">
                      {createdItems.length} created
                      {queuedItems.length > 0 ? ` · ${queuedItems.length} queued` : ''}
                      {rejectedItems.length > 0 ? ` · ${rejectedItems.length} skipped` : ''}
                    </span>
                  </div>

                  {activeItem.error && (
                    <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 flex items-start gap-2 text-xs text-amber-200">
                      <AlertCircle size={15} className="text-amber-400 shrink-0 mt-0.5" />
                      <span>{activeItem.error}</span>
                    </div>
                  )}

                  {reviewError && (
                    <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 flex items-start gap-2 text-xs text-rose-200">
                      <AlertCircle size={15} className="text-rose-400 shrink-0 mt-0.5" />
                      <span>{reviewError}</span>
                    </div>
                  )}

                  {/* Photo Preview + Optional Cropped / Full Photo Toggle */}
                  {activeDisplayUrl && (
                    <div className="rounded-2xl bg-[#14171D] border border-white/[0.08] overflow-hidden">
                      <div className="relative bg-[#0B0D10] flex items-center justify-center max-h-[260px] overflow-hidden">
                        <img
                          src={activeDisplayUrl}
                          alt={activeItem.name || 'Detected item photo'}
                          decoding="async"
                          className="max-h-[260px] w-full object-contain"
                        />
                      </div>

                      {activeCroppedUrl && activeFullUrl && (
                        <div className="px-3.5 py-2.5 border-t border-white/[0.07] flex items-center justify-between gap-3">
                          <span className="text-xs text-[#9AA2B1]">Photo to attach</span>
                          <div className="inline-flex items-center p-1 rounded-lg bg-[#0B0D10] border border-white/[0.08]">
                            <button
                              type="button"
                              onClick={() => updateActiveItemField({ useCroppedPhoto: true })}
                              className={`min-h-[34px] px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                                activeItem.useCroppedPhoto
                                  ? 'bg-amber-500 text-[#0B0D10]'
                                  : 'text-[#9AA2B1] hover:text-white'
                              }`}
                            >
                              <Crop size={13} />
                              <span>Cropped</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => updateActiveItemField({ useCroppedPhoto: false })}
                              className={`min-h-[34px] px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                                !activeItem.useCroppedPhoto
                                  ? 'bg-amber-500 text-[#0B0D10]'
                                  : 'text-[#9AA2B1] hover:text-white'
                              }`}
                            >
                              <ImageIcon size={13} />
                              <span>Full Photo</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Full Create Entity Fields */}
                  <div className="space-y-4">
                    {entityTypes.length > 0 && (
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <label
                            htmlFor="bulk-review-entity-type"
                            className="block text-xs font-medium text-[#9AA2B1]"
                          >
                            Entity Type
                          </label>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                              activeItemIsLocation
                                ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                                : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                            }`}
                          >
                            {activeItemIsLocation ? (
                              <FolderTree size={11} />
                            ) : (
                              <Package size={11} />
                            )}
                            <span>{activeItemIsLocation ? 'Location' : 'Item'}</span>
                          </span>
                        </div>
                        <select
                          id="bulk-review-entity-type"
                          value={activeItemEntityType?.id || ''}
                          disabled={approving}
                          onChange={(e) =>
                            updateActiveItemField({ entityTypeId: e.target.value })
                          }
                          className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] text-sm font-medium text-[#F3F5F8] focus:outline-none focus:border-amber-500/60 disabled:opacity-60"
                        >
                          {entityTypes.map((et) => (
                            <option key={et.id} value={et.id}>
                              {et.name} ({et.isLocation ? 'Location' : 'Item'})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                        {activeItemIsLocation ? `${activeItemTypeLabel} Name *` : 'Item Name *'}
                      </label>
                      <input
                        type="text"
                        required
                        value={activeItem.name}
                        onChange={(e) => updateActiveItemField({ name: e.target.value })}
                        placeholder={
                          activeItemIsLocation
                            ? 'e.g., Garage Shelf A, Camping Tote'
                            : 'e.g., DeWalt 20V Cordless Drill'
                        }
                        className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                          {activeItemIsLocation ? 'Parent Location' : 'Location / Tote'}
                        </label>
                        <LocationPickerField
                          value={activeItem.locationId}
                          onChange={(nextLocId) =>
                            updateActiveItemField({ locationId: nextLocId })
                          }
                          settings={settings}
                          locations={locations}
                          locationTree={locationTree}
                          locationAncestorMap={locationAncestorMap}
                          disabled={approving}
                          emptyLabel={
                            activeItemIsLocation ? 'Top-level (No Parent)' : 'Unassigned'
                          }
                          pickerTitle={
                            activeItemIsLocation
                              ? 'Select Parent Location'
                              : 'Select Location / Tote'
                          }
                          surfaceClassName="bg-[#14171D]"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                          Asset ID (optional)
                        </label>
                        <div className="relative flex items-center">
                          <input
                            type="text"
                            value={activeItem.assetId}
                            onChange={(e) => updateActiveItemField({ assetId: e.target.value })}
                            placeholder="e.g., 000-142"
                            className="w-full min-h-[48px] pl-3.5 pr-12 rounded-xl bg-[#14171D] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                          />
                          <button
                            type="button"
                            disabled={approving}
                            onClick={() => setQrScannerOpen(true)}
                            aria-label="Scan QR label to assign Asset ID"
                            title="Scan QR label"
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[38px] min-h-[38px] rounded-lg bg-[#1C2028] hover:bg-amber-500/20 border border-white/[0.08] hover:border-amber-500/45 text-amber-400 flex items-center justify-center disabled:opacity-45 transition-colors"
                          >
                            <QrCode size={18} />
                          </button>
                        </div>
                      </div>
                    </div>

                    {!activeItemIsLocation && (
                      <>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                              Manufacturer
                            </label>
                            <input
                              type="text"
                              value={activeItem.manufacturer}
                              onChange={(e) =>
                                updateActiveItemField({ manufacturer: e.target.value })
                              }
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
                              value={activeItem.modelNumber}
                              onChange={(e) =>
                                updateActiveItemField({ modelNumber: e.target.value })
                              }
                              placeholder="e.g., GB40"
                              className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                              Serial Number
                            </label>
                            <input
                              type="text"
                              value={activeItem.serialNumber}
                              onChange={(e) =>
                                updateActiveItemField({ serialNumber: e.target.value })
                              }
                              placeholder="e.g., SN-12345678"
                              className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                              Quantity
                            </label>
                            <div className="flex items-center justify-between bg-[#14171D] border border-white/[0.08] rounded-xl p-1 min-h-[48px]">
                              <button
                                type="button"
                                onClick={() =>
                                  updateActiveItemField({
                                    quantity: Math.max(1, (activeItem.quantity || 1) - 1),
                                  })
                                }
                                aria-label="Decrease quantity"
                                className="min-w-[42px] min-h-[40px] rounded-lg bg-[#1C2028] hover:bg-[#252B36] text-[#F3F5F8] flex items-center justify-center"
                              >
                                <Minus size={16} />
                              </button>
                              <span className="font-mono tabular-nums text-base font-semibold text-amber-300">
                                {activeItem.quantity}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateActiveItemField({
                                    quantity: (activeItem.quantity || 1) + 1,
                                  })
                                }
                                aria-label="Increase quantity"
                                className="min-w-[42px] min-h-[40px] rounded-lg bg-[#1C2028] hover:bg-[#252B36] text-[#F3F5F8] flex items-center justify-center"
                              >
                                <Plus size={16} />
                              </button>
                            </div>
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
                        value={activeItem.description}
                        onChange={(e) => updateActiveItemField({ description: e.target.value })}
                        placeholder="Model, color, visible details, or condition..."
                        className="w-full p-3.5 rounded-xl bg-[#14171D] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60 resize-y"
                      />
                    </div>

                    {(flatLabels.length > 0 || activeItem.aiSuggestedNewLabels.length > 0) && (
                      <div className="space-y-2.5 pb-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="block text-xs font-medium text-[#9AA2B1]">Tags</span>
                          {activeItem.aiRecommendedLabelIds.length > 0 && (
                            <span className="text-[11px] text-amber-300 inline-flex items-center gap-1">
                              <Sparkles size={12} />
                              {activeItem.aiRecommendedLabelIds.length} recommended by Gemini
                            </span>
                          )}
                        </div>

                        {flatLabels.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {flatLabels.map((lbl) => {
                              const active = activeItem.selectedLabelIds.includes(lbl.id);
                              const recommended = activeItem.aiRecommendedLabelIds.includes(lbl.id);
                              return (
                                <button
                                  key={lbl.id}
                                  type="button"
                                  onClick={() => toggleActiveItemLabel(lbl.id)}
                                  className={`min-h-[36px] px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                                    active
                                      ? 'bg-amber-500 text-[#0B0D10] font-semibold'
                                      : recommended
                                        ? 'bg-[#14171D] text-amber-200 border border-amber-500/45'
                                        : 'bg-[#14171D] text-[#B8C0CE] border border-white/[0.08]'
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

                        {activeItem.aiSuggestedNewLabels.length > 0 && (
                          <div className="rounded-xl bg-[#14171D] border border-white/[0.08] p-3 space-y-2">
                            <p className="text-[11px] font-medium text-[#9AA2B1]">
                              Suggested new tags (tap to create &amp; apply):
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {activeItem.aiSuggestedNewLabels.map((suggestedName) => {
                                const isCreating = creatingSuggestedLabel === suggestedName;
                                return (
                                  <button
                                    key={suggestedName}
                                    type="button"
                                    disabled={Boolean(creatingSuggestedLabel)}
                                    onClick={() => void handleCreateSuggestedLabel(suggestedName)}
                                    className="min-h-[34px] px-2.5 rounded-lg bg-[#1C2028] hover:bg-amber-500/20 border border-amber-500/35 text-xs font-medium text-amber-200 inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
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
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Sticky Review Thumb-Zone Footer */}
          <footer className="shrink-0 bg-[#101318] border-t border-white/[0.08] px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="max-w-3xl mx-auto flex items-center gap-3">
              <button
                type="button"
                disabled={!activeItem || approving}
                onClick={handleRejectActiveItem}
                className="flex-1 min-h-[48px] px-4 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.08] text-sm font-semibold text-[#E5E9F0] flex items-center justify-center gap-2 disabled:opacity-40 whitespace-nowrap"
              >
                <XCircle size={17} className="text-rose-400 shrink-0" />
                <span>Reject</span>
              </button>
              <button
                type="button"
                disabled={!activeItem || approving}
                onClick={() => void handleApproveActiveItem()}
                className="flex-[1.6] min-h-[48px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-45 transition-colors whitespace-nowrap"
              >
                {approving ? (
                  <Loader2 size={17} className="animate-spin shrink-0" />
                ) : (
                  <Check size={17} strokeWidth={2.5} className="shrink-0" />
                )}
                <span>
                  {approving
                    ? approveStatus || 'Saving...'
                    : `Approve & Create ${activeItemTypeLabel}`}
                </span>
              </button>
            </div>
          </footer>
        </>
      )}

      {/* =================================================================== */}
      {/* PHASE 3: COMPLETION SUMMARY                                         */}
      {/* =================================================================== */}
      {session.phase === 'summary' && (
        <>
          <div className="flex-1 overflow-y-auto">
            <div className="max-w-3xl mx-auto px-4 py-5 space-y-5">
              {/* Summary Header & Quiet Tabular Metrics */}
              <div className="rounded-2xl bg-[#14171D] border border-white/[0.08] p-5 space-y-4">
                <div className="flex items-center gap-3">
                  <CheckCircle2 size={24} className="text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-[#F3F5F8]">Batch Complete</h3>
                    <p className="text-xs text-[#8E96A4] truncate">
                      {session.locationPath || session.locationName}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-3 pt-3 border-t border-white/[0.07]">
                  <div>
                    <p className="text-xl font-bold font-mono tabular-nums text-emerald-400">
                      {createdItems.length}
                    </p>
                    <p className="text-[11px] text-[#8E96A4] mt-0.5">Created</p>
                  </div>
                  <div>
                    <p className="text-xl font-bold font-mono tabular-nums text-amber-400">
                      {queuedItems.length}
                    </p>
                    <p className="text-[11px] text-[#8E96A4] mt-0.5">Queued</p>
                  </div>
                  <div>
                    <p className="text-xl font-bold font-mono tabular-nums text-[#9AA2B1]">
                      {rejectedItems.length}
                    </p>
                    <p className="text-[11px] text-[#8E96A4] mt-0.5">Skipped</p>
                  </div>
                  <div>
                    <p className="text-xl font-bold font-mono tabular-nums text-rose-400">
                      {errorPhotos.length}
                    </p>
                    <p className="text-[11px] text-[#8E96A4] mt-0.5">Errors</p>
                  </div>
                </div>
              </div>

              {/* Failed Photos Retry Section (if any) */}
              {errorPhotos.length > 0 && (
                <div className="rounded-2xl bg-rose-500/10 border border-rose-500/30 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-sm font-semibold text-rose-200">
                      <AlertCircle size={17} className="text-rose-400 shrink-0" />
                      <span>
                        {errorPhotos.length} photo{errorPhotos.length === 1 ? '' : 's'} failed
                        analysis
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleRetryFailedPhotos}
                      className="min-h-[38px] px-3.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-xs font-semibold text-rose-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <RefreshCw size={13} />
                      <span>Retry Failed</span>
                    </button>
                  </div>
                  <div className="space-y-2">
                    {errorPhotos.map((photo) => {
                      const thumbUrl = getPreviewUrl(`photo:${photo.id}`, photo.blob);
                      return (
                        <div
                          key={photo.id}
                          className="flex items-center gap-3 text-xs text-rose-200/90"
                        >
                          {thumbUrl && (
                            <img
                              src={thumbUrl}
                              alt={photo.name}
                              className="w-10 h-10 rounded-lg object-cover shrink-0 bg-[#0B0D10]"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="font-medium truncate">{photo.name}</p>
                            <p className="text-[11px] text-rose-300/90 break-words leading-relaxed mt-0.5">
                              {photo.error || 'Analysis failed'}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* All Reviewed Items List */}
              {session.reviewItems.length > 0 && (
                <section className="space-y-2">
                  <h4 className="text-xs font-semibold text-[#9AA2B1] px-1">
                    Item Results ({session.reviewItems.length})
                  </h4>
                  <div className="rounded-2xl bg-[#14171D] border border-white/[0.08] divide-y divide-white/[0.06] overflow-hidden">
                    {session.reviewItems.map((item) => {
                      const src = sourcePhotoMap.get(item.sourcePhotoId);
                      const thumbBlob =
                        item.useCroppedPhoto && item.croppedPhotoBlob
                          ? item.croppedPhotoBlob
                          : src?.blob || null;
                      const thumbKey =
                        item.useCroppedPhoto && item.croppedPhotoBlob
                          ? `crop:${item.id}`
                          : src
                            ? `photo:${src.id}`
                            : '';
                      const thumbUrl = thumbKey ? getPreviewUrl(thumbKey, thumbBlob) : null;
                      const isOpenable = item.status === 'created' && Boolean(item.createdItemId);
                      const rowEntityType = resolveEntityType(
                        item.entityTypeId || session.defaultEntityTypeId
                      );
                      const rowIsLocation = Boolean(rowEntityType?.isLocation);

                      const rowContent = (
                        <div className="p-3.5 flex items-center gap-3.5">
                          <div className="w-12 h-12 rounded-xl overflow-hidden bg-[#0B0D10] border border-white/[0.08] shrink-0 flex items-center justify-center">
                            {thumbUrl ? (
                              <img
                                src={thumbUrl}
                                alt={item.name || 'Item thumbnail'}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <ImageIcon size={18} className="text-[#5E6676]" />
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <p className="text-sm font-semibold text-[#F3F5F8] truncate">
                                {item.name || 'Untitled entry'}
                              </p>
                              {rowEntityType && (rowIsLocation || rowEntityType.name.toLowerCase() !== 'item') && (
                                <span
                                  className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                    rowIsLocation
                                      ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                                      : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                  }`}
                                >
                                  {rowEntityType.name}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 text-xs">
                              {item.status === 'created' && (
                                <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                                  <CheckCircle2 size={13} />
                                  <span>Created</span>
                                </span>
                              )}
                              {item.status === 'queued' && (
                                <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
                                  <Clock size={13} />
                                  <span>Queued Offline</span>
                                </span>
                              )}
                              {item.status === 'rejected' && (
                                <span className="inline-flex items-center gap-1 text-[#8E96A4] font-medium">
                                  <XCircle size={13} />
                                  <span>Skipped</span>
                                </span>
                              )}
                              {item.assetId && (
                                <>
                                  <span aria-hidden="true" className="text-[#5E6676]">
                                    ·
                                  </span>
                                  <span className="font-mono text-[#9AA2B1]">{item.assetId}</span>
                                </>
                              )}
                              {!rowIsLocation && item.quantity > 1 && (
                                <>
                                  <span aria-hidden="true" className="text-[#5E6676]">
                                    ·
                                  </span>
                                  <span className="font-mono tabular-nums text-[#9AA2B1]">
                                    Qty {item.quantity}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          {isOpenable && (
                            <ChevronRight size={17} className="text-[#6B7280] shrink-0" />
                          )}
                        </div>
                      );

                      if (isOpenable && item.createdItemId) {
                        const createdId = item.createdItemId;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => onSelectCreatedItem(createdId)}
                            className="w-full text-left hover:bg-white/[0.03] transition-colors"
                          >
                            {rowContent}
                          </button>
                        );
                      }

                      return <div key={item.id}>{rowContent}</div>;
                    })}
                  </div>
                </section>
              )}
            </div>
          </div>

          {/* Sticky Summary Footer */}
          <footer className="shrink-0 bg-[#101318] border-t border-white/[0.08] px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="max-w-3xl mx-auto">
              <button
                type="button"
                onClick={handleFinishSummary}
                className="w-full min-h-[48px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <Check size={17} strokeWidth={2.5} />
                <span>Done</span>
              </button>
            </div>
          </footer>
        </>
      )}

      {/* In-App Multi-Photo Camera */}
      <CameraCaptureModal
        open={cameraOpen}
        existingCount={session.sourcePhotos.length}
        maxPhotos={MAX_BULK_PHOTOS}
        resizePreset={settings.imageResizePreset}
        onClose={() => setCameraOpen(false)}
        onConfirm={handleCameraConfirm}
        onUseSystemCamera={() => {
          if (sessionRef.current.sourcePhotos.length > 0) {
            void saveBulkCreateSession(sessionRef.current);
          }
          cameraInputRef.current?.click();
        }}
      />

      {/* QR Code Scanner for Assigning Pre-Printed Asset ID Labels */}
      <QRScannerModal
        open={qrScannerOpen}
        mode="capture-asset-id"
        onClose={() => setQrScannerOpen(false)}
        onAssetIdScanned={(scannedAssetId) => {
          if (activeItem) {
            const targetId = activeItem.id;
            commitSession(
              (prev) => ({
                ...prev,
                reviewItems: prev.reviewItems.map((it) =>
                  it.id === targetId ? { ...it, assetId: scannedAssetId } : it
                ),
              }),
              true
            );
          }
          setQrScannerOpen(false);
        }}
      />

      {/* Safe-Exit Discard Confirmation Sheet */}
      {confirmDiscardOpen && (
        <div className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
          <div className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4">
            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-[#F3F5F8]">Discard bulk create session?</h3>
              <p className="text-xs text-[#9AA2B1] leading-relaxed">
                {createdItems.length > 0
                  ? `${createdItems.length} already-created item${
                      createdItems.length === 1 ? '' : 's'
                    } will remain saved in Homebox, but remaining unreviewed photos and drafts will be cleared.`
                  : 'Your attached photos and batch progress will be cleared.'}
              </p>
            </div>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmDiscardOpen(false)}
                className="flex-1 min-h-[46px] rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-sm font-semibold text-[#F3F5F8]"
              >
                Keep Working
              </button>
              <button
                type="button"
                onClick={handleConfirmDiscard}
                className="flex-1 min-h-[46px] rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-sm font-semibold text-rose-200"
              >
                Discard Batch
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
