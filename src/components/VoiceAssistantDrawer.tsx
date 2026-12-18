import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  AudioLines,
  Camera,
  CameraOff,
  Check,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Send,
  ShieldAlert,
  Tag,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  HomeboxItemSummary,
  HomeboxLocationSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
  PendingVoiceAction,
  VoiceEngine,
  VoiceQrMatchInfo,
  VoiceSuggestedNewItem,
} from '../types/homebox';
import { confirmVoiceAction, sendVoiceTranscript } from '../lib/homeboxApi';
import { LiveVoiceClient, type LiveVoicePhase } from '../lib/liveVoiceClient';
import {
  decodeQrFromCanvas,
  decodeQrFromImageFile,
  encodeImageFileForAssistant,
  parseHomeboxQrCode,
} from '../lib/qrDecoder';
import { DEFAULT_LIVE_MODEL, DEFAULT_LIVE_VOICE } from '../lib/storage';
import { ItemCard } from './ItemCard';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export interface AddItemPhotoDraft {
  photoFile: File;
  name?: string;
  description?: string;
  locationId?: string;
}

interface PendingChatPhoto {
  file: File;
  previewUrl: string;
  base64: string;
  mimeType: string;
  detectedQrCode: string | null;
}

interface VoiceAssistantDrawerProps {
  open: boolean;
  settings: HomeboxSettings;
  locations: HomeboxLocationSummary[];
  locationAncestorMap: Map<string, HomeboxLocationTreeNode[]>;
  onClose: () => void;
  onSelectItem: (itemId: string) => void;
  onInventoryMutated: () => void;
  onChangeVoiceEngine: (engine: VoiceEngine) => void;
  onAddItemWithPhoto?: (draft: AddItemPhotoDraft) => void;
}

const SAMPLE_PROMPTS = [
  'Where is my NOCO charger?',
  'What is in Tote 4?',
  'Add 2 rolls of gaffer tape to Tote 4',
];

function getPendingActionKey(action: PendingVoiceAction): string {
  const addTagsKey = (action.addTagNames || []).join(',').toLowerCase();
  const removeTagsKey = (action.removeTagNames || []).join(',').toLowerCase();
  if (action.type === 'create_item') {
    return `${action.type}:${action.itemName.trim().toLowerCase()}:${action.newLocationId || ''}:${addTagsKey}`;
  }
  return `${action.type}:${action.itemId || action.itemName.trim().toLowerCase()}:${addTagsKey}:${removeTagsKey}`;
}

function hasActionTagChanges(action: PendingVoiceAction): boolean {
  return (
    (action.addTagNames?.length ?? 0) > 0 ||
    (action.removeTagNames?.length ?? 0) > 0
  );
}

function hasActionLocationChange(action: PendingVoiceAction): boolean {
  if (action.type === 'move_location') return true;
  if (action.type !== 'move_or_update_item') return false;
  return (
    action.newLocationId !== action.oldLocationId ||
    (action.newLocationName || '') !== (action.oldLocationName || '')
  );
}

function isActionTagOnly(action: PendingVoiceAction): boolean {
  if (action.type !== 'move_or_update_item') return false;
  if (!hasActionTagChanges(action)) return false;
  const locChanged = hasActionLocationChange(action);
  const qtyChanged =
    action.newQuantity !== undefined &&
    action.oldQuantity !== undefined &&
    action.newQuantity !== action.oldQuantity;
  const descChanged =
    action.newDescription !== undefined &&
    action.newDescription !== action.oldDescription;
  const notesChanged =
    action.newNotes !== undefined &&
    action.newNotes !== action.oldNotes;
  return !locChanged && !qtyChanged && !descChanged && !notesChanged;
}

function mergePendingActions(
  prev: PendingVoiceAction[],
  incoming: PendingVoiceAction[]
): PendingVoiceAction[] {
  const next = [...prev];
  for (const action of incoming) {
    const key = getPendingActionKey(action);
    const existingIdx = next.findIndex((a) => getPendingActionKey(a) === key);
    if (existingIdx >= 0) {
      next[existingIdx] = action;
    } else {
      next.push(action);
    }
  }
  return next;
}

export function VoiceAssistantDrawer({
  open,
  settings,
  locations,
  locationAncestorMap,
  onClose,
  onSelectItem,
  onInventoryMutated,
  onChangeVoiceEngine,
  onAddItemWithPhoto,
}: VoiceAssistantDrawerProps) {
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const latestTranscriptRef = useRef('');
  const liveClientRef = useRef<LiveVoiceClient | null>(null);
  const lastInputSourceRef = useRef<'voice' | 'text'>('voice');
  const nextLiveUserTurnRef = useRef(true);
  const nextLiveModelTurnRef = useRef(true);
  const speechMutedRef = useRef(false);

  // Live Camera refs (strictly ref-backed inside 1 FPS interval)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraIntervalRef = useRef<number | null>(null);
  const cameraCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraActiveRef = useRef(false);
  const qrDecodingRef = useRef(false);
  const lastQrEmitRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const serverUrlRef = useRef(settings.serverUrl);

  // Chat photo file input refs
  const cameraPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const galleryPhotoInputRef = useRef<HTMLInputElement | null>(null);

  const [speechSupported] = useState(() => Boolean(getSpeechRecognitionCtor()));
  const [livePhase, setLivePhase] = useState<LiveVoicePhase>('idle');
  const [audioLevel, setAudioLevel] = useState(0);
  const [isStandardListening, setIsStandardListening] = useState(false);
  const [speechMuted, setSpeechMuted] = useState(false);

  // Live Camera state (always OFF by default)
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Photo Lookup state
  const [pendingPhoto, setPendingPhoto] = useState<PendingChatPhoto | null>(null);
  const [preparingPhoto, setPreparingPhoto] = useState(false);
  const [submittedPhoto, setSubmittedPhoto] = useState<{
    file: File;
    previewUrl: string;
  } | null>(null);
  const [qrMatch, setQrMatch] = useState<VoiceQrMatchInfo | null>(null);
  const [comparedPhotoCount, setComparedPhotoCount] = useState(0);
  const [suggestedNewItem, setSuggestedNewItem] = useState<VoiceSuggestedNewItem | null>(null);

  const [transcript, setTranscript] = useState('');
  const [manualInput, setManualInput] = useState('');
  const [processingText, setProcessingText] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [replyText, setReplyText] = useState<string | null>(null);
  const [matchedItems, setMatchedItems] = useState<HomeboxItemSummary[]>([]);
  const [pendingActions, setPendingActions] = useState<PendingVoiceAction[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [confirmProgress, setConfirmProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [completedMessage, setCompletedMessage] = useState<string | null>(null);
  const [lastInputSource, setLastInputSource] = useState<'voice' | 'text'>('voice');

  const isLiveMode = settings.voiceEngine === 'live';
  const liveModel = settings.liveModel || DEFAULT_LIVE_MODEL;
  const isDuplexModel = liveModel === 'gemini-live-duplex-1';
  const liveModelLabel = isDuplexModel ? 'Gemini Live Duplex 1' : 'Gemini Live 1';
  const liveVoiceName = settings.liveVoiceName || DEFAULT_LIVE_VOICE;

  useEffect(() => {
    serverUrlRef.current = settings.serverUrl;
  }, [settings.serverUrl]);

  useEffect(() => {
    speechMutedRef.current = speechMuted;
    liveClientRef.current?.setSpeakerMuted(speechMuted);
  }, [speechMuted]);

  const cancelBrowserSpeech = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }, []);

  const speakBrowserFallback = useCallback(
    (text: string) => {
      // Never speak aloud if muted or if the user typed their prompt
      if (
        speechMutedRef.current ||
        lastInputSourceRef.current === 'text' ||
        typeof window === 'undefined' ||
        !('speechSynthesis' in window)
      ) {
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 1.03;
        utterance.pitch = 1.0;
        if (settings.browserVoiceURI) {
          const match = window.speechSynthesis
            .getVoices()
            .find((v) => v.voiceURI === settings.browserVoiceURI);
          if (match) utterance.voice = match;
        }
        window.speechSynthesis.speak(utterance);
      } catch {
        // Ignore synthesis errors on restricted browsers
      }
    },
    [settings.browserVoiceURI]
  );

  const stopStandardListening = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try {
        rec.onresult = null;
        rec.onend = null;
        rec.onerror = null;
        if (typeof rec.abort === 'function') {
          rec.abort();
        } else {
          rec.stop();
        }
      } catch {
        // Ignore
      }
    }
    setIsStandardListening(false);
  }, []);

  const stopLiveCamera = useCallback(() => {
    cameraActiveRef.current = false;
    qrDecodingRef.current = false;
    if (cameraIntervalRef.current !== null) {
      window.clearInterval(cameraIntervalRef.current);
      cameraIntervalRef.current = null;
    }
    const stream = cameraStreamRef.current;
    cameraStreamRef.current = null;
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
    setCameraActive(false);
    setCameraStarting(false);
  }, []);

  const stopLiveSession = useCallback(() => {
    stopLiveCamera();
    const client = liveClientRef.current;
    liveClientRef.current = null;
    if (client) {
      client.disconnect();
    }
    setLivePhase('idle');
    setAudioLevel(0);
  }, [stopLiveCamera]);

  const stopAllVoiceActivity = useCallback(() => {
    stopLiveSession();
    stopStandardListening();
    cancelBrowserSpeech();
  }, [stopLiveSession, stopStandardListening, cancelBrowserSpeech]);

  // Attach MediaStream to <video> element once the viewfinder mounts
  useEffect(() => {
    if (cameraActive && videoRef.current && cameraStreamRef.current) {
      videoRef.current.srcObject = cameraStreamRef.current;
      void videoRef.current.play().catch(() => {
        // Autoplay promise can reject silently on some mobile browsers until interacted
      });
    }
  }, [cameraActive]);

  // Revoke object URLs cleanly on unmount
  const pendingPhotoUrlRef = useRef<string | null>(null);
  const submittedPhotoUrlRef = useRef<string | null>(null);
  useEffect(() => {
    pendingPhotoUrlRef.current = pendingPhoto?.previewUrl ?? null;
  }, [pendingPhoto]);
  useEffect(() => {
    submittedPhotoUrlRef.current = submittedPhoto?.previewUrl ?? null;
  }, [submittedPhoto]);
  useEffect(() => {
    return () => {
      if (pendingPhotoUrlRef.current) URL.revokeObjectURL(pendingPhotoUrlRef.current);
      if (submittedPhotoUrlRef.current) URL.revokeObjectURL(submittedPhotoUrlRef.current);
    };
  }, []);

  const clearPendingPhoto = useCallback(() => {
    setPendingPhoto((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  }, []);

  const setNextSubmittedPhoto = useCallback(
    (next: { file: File; previewUrl: string } | null) => {
      setSubmittedPhoto((prev) => {
        if (prev?.previewUrl && prev.previewUrl !== next?.previewUrl) {
          URL.revokeObjectURL(prev.previewUrl);
        }
        return next;
      });
    },
    []
  );

  const startLiveCamera = useCallback(
    async (facingOverride?: 'environment' | 'user') => {
      const targetFacing = facingOverride ?? cameraFacing;
      setCameraError(null);
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError('Live camera access is not supported in this browser.');
        return;
      }

      stopLiveCamera();
      setCameraStarting(true);

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: targetFacing },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        cameraStreamRef.current = stream;
        cameraActiveRef.current = true;
        setCameraFacing(targetFacing);
        setCameraActive(true);
        setCameraStarting(false);

        if (!cameraCanvasRef.current) {
          cameraCanvasRef.current = document.createElement('canvas');
        }

        // Stream JPEG video frames at 1 FPS (1000ms) + decode Homebox QR codes on each frame
        cameraIntervalRef.current = window.setInterval(() => {
          if (!cameraActiveRef.current) return;
          const video = videoRef.current;
          const canvas = cameraCanvasRef.current;
          if (!video || !canvas || video.readyState < 2) return;

          const vw = video.videoWidth;
          const vh = video.videoHeight;
          if (!vw || !vh) return;

          const maxEdge = 640;
          const scale = Math.min(1, maxEdge / Math.max(vw, vh));
          const targetW = Math.max(1, Math.round(vw * scale));
          const targetH = Math.max(1, Math.round(vh * scale));
          if (canvas.width !== targetW) canvas.width = targetW;
          if (canvas.height !== targetH) canvas.height = targetH;

          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) return;
          ctx.drawImage(video, 0, 0, targetW, targetH);

          const client = liveClientRef.current;
          if (client?.isConnected()) {
            const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
            const commaIdx = dataUrl.indexOf(',');
            const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
            if (base64) {
              client.sendVideoFrame(base64);
            }
          }

          if (!qrDecodingRef.current) {
            qrDecodingRef.current = true;
            void decodeQrFromCanvas(canvas)
              .then((rawCode) => {
                if (!rawCode || !cameraActiveRef.current) return;
                const parsed = parseHomeboxQrCode(rawCode, serverUrlRef.current);
                if (!parsed.isHomeboxLike) return;
                const now = Date.now();
                const last = lastQrEmitRef.current;
                if (last.code === rawCode && now - last.at < 8000) return;
                lastQrEmitRef.current = { code: rawCode, at: now };
                liveClientRef.current?.sendQrDetected(rawCode);
              })
              .catch(() => {
                // Ignore frame decode errors
              })
              .finally(() => {
                qrDecodingRef.current = false;
              });
          }
        }, 1000);
      } catch (err) {
        setCameraStarting(false);
        const msg =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Camera permission denied. Allow camera access in your browser to stream live video.'
            : 'Unable to open camera. Check browser permissions and try again.';
        setCameraError(msg);
      }
    },
    [cameraFacing, stopLiveCamera]
  );

  // Immediately end any active voice session and release the microphone/camera as soon as
  // the user taps or focuses the text prompt input.
  const endVoiceForTextInput = useCallback(() => {
    stopAllVoiceActivity();
    lastInputSourceRef.current = 'text';
    setLastInputSource('text');
  }, [stopAllVoiceActivity]);

  const handleSelectPhotoFile = async (file: File | null | undefined) => {
    if (!file) return;
    endVoiceForTextInput();
    setError(null);
    setPreparingPhoto(true);
    try {
      const [encoded, decodedQr] = await Promise.all([
        encodeImageFileForAssistant(file, 1024, 0.84),
        decodeQrFromImageFile(file),
      ]);
      const parsedQr = decodedQr
        ? parseHomeboxQrCode(decodedQr, settings.serverUrl)
        : null;
      const previewUrl = URL.createObjectURL(file);
      setPendingPhoto((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return {
          file,
          previewUrl,
          base64: encoded.base64,
          mimeType: encoded.mimeType,
          detectedQrCode: parsedQr?.isHomeboxLike ? decodedQr : null,
        };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read photo.';
      setError(msg);
    } finally {
      setPreparingPhoto(false);
    }
  };

  // Strictly silent text + optional photo lookup command handler
  const submitTypedCommand = async (
    rawText: string,
    photoOverride?: PendingChatPhoto | null
  ) => {
    const cleaned = rawText.trim();
    const activePhoto = photoOverride !== undefined ? photoOverride : pendingPhoto;
    if (!cleaned && !activePhoto) return;
    if (!settings.apiToken.trim()) {
      setError('Sign in to your Homebox account in Settings first.');
      return;
    }

    // Typed / photo prompts must NEVER use Gemini Live or play voice audio
    stopAllVoiceActivity();
    lastInputSourceRef.current = 'text';
    setLastInputSource('text');

    const displayPrompt =
      cleaned ||
      (activePhoto?.detectedQrCode
        ? 'Identify this Homebox QR code'
        : 'Identify this item in Homebox');
    setTranscript(displayPrompt);
    setManualInput('');
    setProcessingText(true);
    setError(null);
    setCompletedMessage(null);
    setPendingActions([]);
    setQrMatch(null);
    setComparedPhotoCount(0);
    setSuggestedNewItem(null);

    if (activePhoto) {
      // Transfer ownership of the preview URL to submittedPhoto before clearing pendingPhoto
      const keptUrl = activePhoto.previewUrl;
      const keptFile = activePhoto.file;
      setPendingPhoto(null);
      setNextSubmittedPhoto({ file: keptFile, previewUrl: keptUrl });
    } else {
      setNextSubmittedPhoto(null);
    }

    try {
      const res = await sendVoiceTranscript(
        settings,
        cleaned,
        locations,
        locationAncestorMap,
        activePhoto
          ? {
              imageBase64: activePhoto.base64,
              imageMimeType: activePhoto.mimeType,
              detectedQrCode: activePhoto.detectedQrCode ?? undefined,
            }
          : undefined
      );
      setReplyText(res.reply);
      setMatchedItems(Array.isArray(res.items) ? res.items : []);
      setQrMatch(res.qrMatch ?? null);
      setComparedPhotoCount(typeof res.comparedPhotoCount === 'number' ? res.comparedPhotoCount : 0);
      setSuggestedNewItem(res.suggestedNewItem ?? null);
      const nextPending =
        Array.isArray(res.pendingActions) && res.pendingActions.length > 0
          ? res.pendingActions
          : res.pendingAction
          ? [res.pendingAction]
          : [];
      setPendingActions(nextPending);
      // Intentionally NO speech synthesis / NO voice audio for typed/photo prompts
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Assistant request failed.';
      setError(msg);
    } finally {
      setProcessingText(false);
    }
  };

  // Capture a high-res frame from the Live Camera viewfinder and run deep visual + photo comparison
  const handleSnapAndCompareFromLive = async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      setCameraError('Camera frame is not ready yet. Try again in a moment.');
      return;
    }

    const snapCanvas = document.createElement('canvas');
    const maxEdge = 1024;
    const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
    snapCanvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    snapCanvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = snapCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, snapCanvas.width, snapCanvas.height);

    const decodedQr = await decodeQrFromCanvas(snapCanvas);
    const parsedQr = decodedQr ? parseHomeboxQrCode(decodedQr, settings.serverUrl) : null;

    const blob = await new Promise<Blob | null>((resolve) =>
      snapCanvas.toBlob((b) => resolve(b), 'image/jpeg', 0.86)
    );
    if (!blob) return;

    const file = new File([blob], `camera-snap-${Date.now()}.jpg`, {
      type: 'image/jpeg',
    });
    const dataUrl = snapCanvas.toDataURL('image/jpeg', 0.86);
    const commaIdx = dataUrl.indexOf(',');
    const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    const previewUrl = URL.createObjectURL(file);

    await submitTypedCommand(manualInput, {
      file,
      previewUrl,
      base64,
      mimeType: 'image/jpeg',
      detectedQrCode: parsedQr?.isHomeboxLike ? decodedQr : null,
    });
  };

  // Standard (Browser Speech fallback) voice command handler
  const submitStandardSpokenCommand = useCallback(
    async (rawText: string) => {
      const cleaned = rawText.trim();
      if (!cleaned) return;
      if (!settings.apiToken.trim()) {
        setError('Sign in to your Homebox account in Settings first.');
        return;
      }

      stopStandardListening();
      lastInputSourceRef.current = 'voice';
      setLastInputSource('voice');
      setTranscript(cleaned);
      setProcessingText(true);
      setError(null);
      setCompletedMessage(null);
      setPendingActions([]);

      try {
        const res = await sendVoiceTranscript(
          settings,
          cleaned,
          locations,
          locationAncestorMap
        );
        setReplyText(res.reply);
        setMatchedItems(Array.isArray(res.items) ? res.items : []);
        const nextPending =
          Array.isArray(res.pendingActions) && res.pendingActions.length > 0
            ? res.pendingActions
            : res.pendingAction
            ? [res.pendingAction]
            : [];
        setPendingActions(nextPending);
        if (res.spokenText || res.reply) {
          speakBrowserFallback(res.spokenText || res.reply);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Voice assistant request failed.';
        setError(msg);
      } finally {
        setProcessingText(false);
      }
    },
    [locationAncestorMap, locations, settings, speakBrowserFallback, stopStandardListening]
  );

  const startStandardListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError('Browser speech capture is unavailable here. Type your prompt below.');
      return;
    }

    stopAllVoiceActivity();
    lastInputSourceRef.current = 'voice';
    setLastInputSource('voice');
    setError(null);
    setCompletedMessage(null);
    setTranscript('');
    latestTranscriptRef.current = '';

    const rec = new Ctor();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = 'en-US';
    recognitionRef.current = rec;

    let finalSent = false;

    rec.onstart = () => {
      setIsStandardListening(true);
    };

    rec.onresult = (event) => {
      let interim = '';
      let finalChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result[0]?.transcript || '';
        if (result.isFinal) {
          finalChunk += text;
        } else {
          interim += text;
        }
      }
      const combined = (finalChunk || interim).trim();
      latestTranscriptRef.current = combined;
      setTranscript(combined);

      if (finalChunk.trim() && !finalSent) {
        finalSent = true;
        void submitStandardSpokenCommand(finalChunk.trim());
      }
    };

    rec.onerror = (event) => {
      setIsStandardListening(false);
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Microphone permission denied. Allow mic access or type your prompt below.');
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        setError(`Speech recognition error: ${event.error}`);
      }
    };

    rec.onend = () => {
      setIsStandardListening(false);
      if (!finalSent && latestTranscriptRef.current.trim()) {
        finalSent = true;
        void submitStandardSpokenCommand(latestTranscriptRef.current.trim());
      }
    };

    try {
      rec.start();
    } catch {
      setIsStandardListening(false);
      setError('Unable to start microphone capture. Tap the mic button to retry.');
    }
  }, [stopAllVoiceActivity, submitStandardSpokenCommand]);

  const startLiveSession = useCallback(async () => {
    if (!settings.apiToken.trim()) {
      setError('Sign in to your Homebox account in Settings first.');
      return;
    }

    stopAllVoiceActivity();
    lastInputSourceRef.current = 'voice';
    setLastInputSource('voice');
    setError(null);
    setCameraError(null);
    setCompletedMessage(null);
    setQrMatch(null);
    setComparedPhotoCount(0);
    setSuggestedNewItem(null);
    setNextSubmittedPhoto(null);
    nextLiveUserTurnRef.current = true;
    nextLiveModelTurnRef.current = true;

    const client = new LiveVoiceClient({
      onPhaseChange: (phase) => {
        setLivePhase(phase);
      },
      onInputTranscript: (chunk) => {
        if (!chunk) return;
        if (nextLiveUserTurnRef.current) {
          nextLiveUserTurnRef.current = false;
          nextLiveModelTurnRef.current = true;
          setTranscript(chunk.trimStart());
          setCompletedMessage(null);
        } else {
          setTranscript((prev) => `${prev}${chunk}`);
        }
      },
      onOutputTranscript: (chunk) => {
        if (!chunk) return;
        if (nextLiveModelTurnRef.current) {
          nextLiveModelTurnRef.current = false;
          nextLiveUserTurnRef.current = true;
          setReplyText(chunk.trimStart());
        } else {
          setReplyText((prev) => `${prev || ''}${chunk}`);
        }
      },
      onTurnComplete: () => {
        nextLiveUserTurnRef.current = true;
        nextLiveModelTurnRef.current = true;
      },
      onInterrupted: () => {
        nextLiveModelTurnRef.current = true;
      },
      onItems: (items) => {
        setMatchedItems(items);
      },
      onQrMatch: (match) => {
        setQrMatch(match);
      },
      onPendingAction: (action) => {
        setPendingActions((prev) => mergePendingActions(prev, [action]));
        setCompletedMessage(null);
      },
      onPendingActions: (actions) => {
        if (!actions.length) return;
        setPendingActions((prev) => mergePendingActions(prev, actions));
        setCompletedMessage(null);
      },
      onLevel: (level) => {
        setAudioLevel(level);
      },
      onError: (msg) => {
        setError(msg);
      },
    });

    client.setSpeakerMuted(speechMutedRef.current);
    liveClientRef.current = client;
    await client.connect(settings, locations, locationAncestorMap);
  }, [locationAncestorMap, locations, settings, stopAllVoiceActivity]);

  // Lifecycle: auto-start voice chat when drawer opens (when signed in), clean up on close
  useEffect(() => {
    if (open) {
      setError(null);
      setCompletedMessage(null);
      if (settings.apiToken.trim()) {
        if (settings.voiceEngine === 'live') {
          void startLiveSession();
        } else if (speechSupported) {
          startStandardListening();
        }
      }
    } else {
      stopAllVoiceActivity();
    }
    return () => {
      stopAllVoiceActivity();
    };
  }, [open, settings.voiceEngine, settings.liveModel]);

  const handleToggleOrb = () => {
    if (isLiveMode) {
      const active =
        livePhase === 'connecting' ||
        livePhase === 'listening' ||
        livePhase === 'speaking' ||
        livePhase === 'thinking';
      if (active) {
        stopLiveSession();
      } else {
        void startLiveSession();
      }
    } else if (isStandardListening) {
      stopStandardListening();
    } else {
      startStandardListening();
    }
  };

  const handleRemovePendingAction = (actionId: string) => {
    if (confirming) return;
    setPendingActions((prev) => prev.filter((a) => a.id !== actionId));
  };

  const handleConfirmPending = async () => {
    if (pendingActions.length === 0 || confirming) return;
    const queue = [...pendingActions];
    setConfirming(true);
    setConfirmProgress({ done: 0, total: queue.length });
    setError(null);

    const succeededMessages: string[] = [];
    const failedActions: PendingVoiceAction[] = [];
    const failedErrors: string[] = [];

    try {
      for (let i = 0; i < queue.length; i++) {
        const action = queue[i];
        try {
          const res = await confirmVoiceAction(settings, action);
          succeededMessages.push(res.message);
        } catch (err) {
          failedActions.push(action);
          failedErrors.push(
            `${action.itemName}: ${
              err instanceof Error ? err.message : 'Failed to apply change.'
            }`
          );
        } finally {
          setConfirmProgress({ done: i + 1, total: queue.length });
        }
      }

      setPendingActions(failedActions);

      if (succeededMessages.length > 0) {
        onInventoryMutated();
      }

      if (failedActions.length === 0) {
        const summary =
          succeededMessages.length === 1
            ? succeededMessages[0]
            : `Completed ${succeededMessages.length} changes successfully.`;
        setCompletedMessage(summary);
        setReplyText(summary);

        // Only speak/notify voice if the session is in voice mode (never after typed input)
        if (lastInputSourceRef.current === 'voice') {
          if (liveClientRef.current?.isConnected()) {
            liveClientRef.current.sendActionResult(
              succeededMessages.length === 1
                ? `The user confirmed the change on screen. Result: ${succeededMessages[0]}`
                : `The user confirmed all ${succeededMessages.length} changes on screen. Results: ${succeededMessages.join(' | ')}`
            );
          } else if (!isLiveMode) {
            speakBrowserFallback(summary);
          }
        }
      } else {
        const partialMsg =
          succeededMessages.length > 0
            ? `Applied ${succeededMessages.length} of ${queue.length} changes. ${failedActions.length} failed: ${failedErrors[0]}`
            : failedErrors[0] || 'Failed to apply changes.';
        setError(partialMsg);
        if (succeededMessages.length > 0) {
          setCompletedMessage(
            `Applied ${succeededMessages.length} of ${queue.length} changes.`
          );
        }
      }
    } finally {
      setConfirming(false);
      setConfirmProgress(null);
    }
  };

  const handleCancelPending = () => {
    const count = pendingActions.length;
    setPendingActions([]);
    const msg =
      count > 1
        ? `Cancelled ${count} pending changes. Nothing was modified.`
        : 'Action cancelled. Nothing was modified.';
    setReplyText(msg);
    if (lastInputSourceRef.current === 'voice') {
      if (liveClientRef.current?.isConnected()) {
        liveClientRef.current.sendActionResult(
          count > 1
            ? `The user cancelled all ${count} proposed changes on screen. Nothing was modified.`
            : 'The user cancelled the proposed change on screen. Nothing was modified.'
        );
      } else if (!isLiveMode) {
        speakBrowserFallback('Cancelled.');
      }
    }
  };

  if (!open) return null;

  const hasPendingActions = pendingActions.length > 0;
  const singlePendingAction = pendingActions.length === 1 ? pendingActions[0] : null;
  const isBatchPending = pendingActions.length > 1;
  const hasDeleteAction = pendingActions.some((a) => a.type === 'delete_item');
  const allTagOnly =
    hasPendingActions && pendingActions.every((a) => isActionTagOnly(a));
  const allMoveLocation =
    hasPendingActions && pendingActions.every((a) => a.type === 'move_location');
  const allMoves =
    hasPendingActions &&
    !allTagOnly &&
    pendingActions.every(
      (a) =>
        a.type === 'move_location' ||
        (a.type === 'move_or_update_item' && hasActionLocationChange(a))
    );
  const isLiveActive =
    isLiveMode &&
    (livePhase === 'connecting' ||
      livePhase === 'listening' ||
      livePhase === 'speaking' ||
      livePhase === 'thinking');

  const orbStatusLabel = (() => {
    if (processingText) return 'Checking Homebox inventory...';
    if (isLiveMode) {
      if (livePhase === 'connecting') return `Connecting ${liveModelLabel} (${liveVoiceName})...`;
      if (livePhase === 'thinking') return 'Checking Homebox inventory...';
      if (livePhase === 'speaking') return `${liveVoiceName} is speaking — talk anytime to interrupt`;
      if (livePhase === 'listening') {
        return isDuplexModel
          ? `Duplex with ${liveVoiceName} — talk anytime`
          : `Live with ${liveVoiceName} — speak naturally`;
      }
      if (lastInputSource === 'text' && replyText) {
        return 'Text reply mode — tap mic to start voice chat';
      }
      return `Tap microphone to start ${liveModelLabel} (${liveVoiceName})`;
    }
    if (isStandardListening) return 'Listening... speak naturally';
    if (lastInputSource === 'text' && replyText) {
      return 'Text reply mode — tap mic to speak';
    }
    return 'Tap microphone to speak or type below';
  })();

  const levelScale = isLiveActive && livePhase === 'listening' ? 1 + audioLevel * 0.28 : 1;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end justify-center sm:p-4">
      <div className="w-full sm:max-w-xl max-h-[88vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] shadow-2xl overflow-hidden">
        {/* Grab handle */}
        <div className="pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-white/20" />
        </div>

        {/* Drawer Header */}
        <div className="px-5 py-2.5 flex items-center justify-between gap-2 border-b border-white/[0.07]">
          <div className="flex items-center gap-2.5 min-w-0">
            {isLiveMode ? (
              <AudioLines size={18} className="text-amber-400 shrink-0" />
            ) : (
              <Mic size={18} className="text-amber-400 shrink-0" />
            )}
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[#F3F5F8] truncate">
                {isLiveMode ? 'Voice Assistant' : 'Assistant'}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                stopAllVoiceActivity();
                onChangeVoiceEngine(isLiveMode ? 'standard' : 'live');
              }}
              className="min-h-[36px] px-2.5 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.08] text-[11px] font-medium text-[#CBD2DF] whitespace-nowrap transition-colors"
              title="Switch voice chat mode"
            >
              {isLiveMode ? `${isDuplexModel ? 'Duplex 1' : 'Live 1'} · ${liveVoiceName}` : 'Browser Voice'}
            </button>

            <button
              type="button"
              onClick={() => {
                setSpeechMuted((m) => {
                  const next = !m;
                  if (next) {
                    cancelBrowserSpeech();
                    liveClientRef.current?.setSpeakerMuted(true);
                  } else {
                    liveClientRef.current?.setSpeakerMuted(false);
                  }
                  return next;
                });
              }}
              aria-label={speechMuted ? 'Unmute voice responses' : 'Mute voice responses'}
              className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-[#9AA2B1] hover:text-white hover:bg-white/[0.06]"
            >
              {speechMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>

            <button
              type="button"
              onClick={() => {
                stopAllVoiceActivity();
                onClose();
              }}
              aria-label="Close voice assistant"
              className="min-w-[40px] min-h-[40px] -mr-2 rounded-xl flex items-center justify-center text-[#9AA2B1] hover:text-white hover:bg-white/[0.06]"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {/* Live Camera Viewfinder (Off by default — toggled on in Live Voice mode) */}
          {cameraActive && (
            <div className="relative w-full aspect-[16/10] sm:aspect-video max-h-[248px] rounded-2xl overflow-hidden bg-black border border-white/[0.12] shadow-lg">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover"
              />

              {/* Top Scrim Controls */}
              <div className="absolute inset-x-0 top-0 p-2.5 bg-gradient-to-b from-black/80 via-black/35 to-transparent flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 pl-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  <span className="text-xs font-medium text-white/95">
                    Live Camera · 1 fps
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void startLiveCamera(
                        cameraFacing === 'environment' ? 'user' : 'environment'
                      )
                    }
                    aria-label="Flip camera"
                    className="min-w-[44px] min-h-[44px] rounded-xl bg-black/55 hover:bg-black/75 border border-white/15 text-white flex items-center justify-center transition-colors"
                  >
                    <RefreshCw size={17} />
                  </button>
                  <button
                    type="button"
                    onClick={stopLiveCamera}
                    aria-label="Turn off live camera"
                    className="min-w-[44px] min-h-[44px] rounded-xl bg-black/55 hover:bg-rose-600/80 border border-white/15 text-white flex items-center justify-center transition-colors"
                  >
                    <CameraOff size={17} />
                  </button>
                </div>
              </div>

              {/* Bottom Scrim: QR Detection Feedback & Deep Snap Compare */}
              <div className="absolute inset-x-0 bottom-0 p-2.5 bg-gradient-to-t from-black/85 via-black/40 to-transparent flex items-end justify-between gap-2">
                <div className="min-w-0">
                  {qrMatch ? (
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300 truncate">
                      <QrCode size={14} className="shrink-0" />
                      <span className="truncate">
                        {qrMatch.kind === 'location' ? 'Location' : 'Item'}: {qrMatch.name}
                      </span>
                    </div>
                  ) : (
                    <p className="text-[11px] text-white/80">
                      Point at an item or Homebox QR label
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleSnapAndCompareFromLive()}
                  disabled={processingText}
                  className="min-h-[40px] px-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors disabled:opacity-60"
                >
                  <ScanSearch size={14} />
                  Snap &amp; Compare
                </button>
              </div>
            </div>
          )}

          {cameraError && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-rose-200">
              <span>{cameraError}</span>
              <button
                type="button"
                onClick={() => setCameraError(null)}
                aria-label="Dismiss camera error"
                className="min-w-[32px] min-h-[32px] rounded-lg flex items-center justify-center text-rose-300 hover:bg-white/10"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Central Voice Orb + Transcript Area */}
          <div className="flex flex-col items-center text-center py-2">
            <div className="relative flex items-center justify-center">
              {/* Reactive audio-level ring during Gemini Live */}
              {isLiveActive && (
                <span
                  aria-hidden="true"
                  style={{ transform: `scale(${levelScale})` }}
                  className={`absolute w-20 h-20 rounded-full transition-transform duration-75 pointer-events-none ${
                    livePhase === 'speaking'
                      ? 'bg-emerald-400/25 ring-2 ring-emerald-400/50 animate-pulse'
                      : 'bg-amber-400/20 ring-2 ring-amber-400/40'
                  }`}
                />
              )}

              <button
                type="button"
                onClick={handleToggleOrb}
                disabled={processingText}
                aria-label={
                  isLiveActive
                    ? 'End live voice chat'
                    : isStandardListening
                    ? 'Stop listening'
                    : 'Start voice chat'
                }
                className={`relative w-20 h-20 rounded-full flex items-center justify-center transition-all duration-150 ${
                  isLiveMode && livePhase === 'speaking'
                    ? 'bg-emerald-500 text-[#0B0D10] shadow-lg shadow-emerald-500/35 scale-105'
                    : isLiveActive || isStandardListening
                    ? 'bg-amber-500 text-[#0B0D10] shadow-lg shadow-amber-500/35 scale-105'
                    : 'bg-[#1C2028] border border-white/[0.12] text-amber-400 hover:border-amber-500/60'
                }`}
              >
                {isStandardListening && (
                  <span className="absolute inset-0 rounded-full border-2 border-amber-400 animate-ping opacity-40" />
                )}
                {processingText ||
                (isLiveMode &&
                  (livePhase === 'connecting' || livePhase === 'thinking')) ? (
                  <Loader2
                    size={28}
                    className={`animate-spin ${
                      isLiveActive ? 'text-[#0B0D10]' : 'text-amber-400'
                    }`}
                  />
                ) : isLiveMode && livePhase === 'speaking' ? (
                  <AudioLines size={30} />
                ) : isLiveActive || isStandardListening ? (
                  <Mic size={30} />
                ) : (
                  <MicOff size={26} />
                )}
              </button>
            </div>

            <p className="mt-3 text-xs font-medium text-[#8E96A4]">{orbStatusLabel}</p>

            {isLiveActive && (
              <div className="mt-2.5 flex items-center justify-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    if (cameraActive) {
                      stopLiveCamera();
                    } else {
                      void startLiveCamera();
                    }
                  }}
                  disabled={cameraStarting}
                  className={`min-h-[44px] px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                    cameraActive
                      ? 'bg-emerald-500/20 hover:bg-emerald-500/30 border-emerald-500/40 text-emerald-200'
                      : 'bg-[#1C2028] hover:bg-[#252B36] border-white/[0.12] text-[#E5E9F0]'
                  }`}
                >
                  {cameraStarting ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : cameraActive ? (
                    <CameraOff size={14} />
                  ) : (
                    <Camera size={14} />
                  )}
                  {cameraActive ? 'Camera Off' : 'Live Camera'}
                </button>

                <button
                  type="button"
                  onClick={stopLiveSession}
                  className="min-h-[44px] px-3.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-semibold text-rose-200 inline-flex items-center gap-1.5 transition-colors"
                >
                  <PhoneOff size={14} />
                  End Voice Chat
                </button>
              </div>
            )}

            {submittedPhoto && (
              <div className="mt-3 flex items-center gap-3 rounded-2xl bg-[#0B0D10] border border-white/[0.08] p-2 pr-3.5 max-w-md text-left">
                <img
                  src={submittedPhoto.previewUrl}
                  alt="Photo sent for item lookup"
                  className="w-14 h-14 rounded-xl object-cover shrink-0 border border-white/[0.08]"
                />
                <div className="min-w-0">
                  <p className="text-[11px] font-mono text-[#7D8596]">Photo lookup</p>
                  {transcript && (
                    <p className="text-sm font-medium text-[#F3F5F8] line-clamp-2">
                      “{transcript}”
                    </p>
                  )}
                </div>
              </div>
            )}

            {!submittedPhoto && transcript && (
              <p className="mt-3 text-base font-medium text-[#F3F5F8] max-w-md">
                “{transcript}”
              </p>
            )}
          </div>

          {/* Error Banner with Fallback Actions */}
          {error && (
            <div className="rounded-2xl bg-rose-500/15 border border-rose-500/30 p-3.5 space-y-2.5 text-xs text-rose-200">
              <div className="flex items-start gap-2.5">
                <AlertCircle size={17} className="text-rose-400 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              {isLiveMode && (
                <div className="flex flex-wrap gap-2 pl-6">
                  <button
                    type="button"
                    onClick={() => void startLiveSession()}
                    className="min-h-[36px] px-3 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.1] text-xs font-semibold text-[#F3F5F8] inline-flex items-center gap-1.5"
                  >
                    <RotateCcw size={13} />
                    Retry Live
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      stopAllVoiceActivity();
                      setError(null);
                      onChangeVoiceEngine('standard');
                    }}
                    className="min-h-[36px] px-3 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-xs font-semibold text-amber-200"
                  >
                    Switch to Browser Voice
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Completed Action Banner */}
          {completedMessage && (
            <div className="rounded-2xl bg-emerald-500/15 border border-emerald-500/35 p-3.5 flex items-center gap-2.5 text-sm text-emerald-300 font-medium">
              <Check size={18} className="shrink-0" />
              <span>{completedMessage}</span>
            </div>
          )}

          {/* Confirmation Card for Single or Batch Write / Delete Actions */}
          {hasPendingActions && (
            <div
              className={`rounded-2xl border p-4 space-y-3.5 ${
                hasDeleteAction
                  ? 'bg-rose-500/10 border-rose-500/35'
                  : allMoveLocation
                  ? 'bg-sky-500/10 border-sky-500/35'
                  : 'bg-amber-500/10 border-amber-500/35'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {hasDeleteAction ? (
                  <Trash2 size={19} className="text-rose-400 shrink-0 mt-0.5" />
                ) : (
                  <ShieldAlert
                    size={19}
                    className={`${
                      allMoveLocation ? 'text-sky-400' : 'text-amber-400'
                    } shrink-0 mt-0.5`}
                  />
                )}
                <div className="min-w-0">
                  <h3
                    className={`text-sm font-bold ${
                      hasDeleteAction
                        ? 'text-rose-200'
                        : allMoveLocation
                        ? 'text-sky-200'
                        : 'text-amber-200'
                    }`}
                  >
                    {singlePendingAction
                      ? singlePendingAction.type === 'create_item'
                        ? 'Confirm New Item'
                        : singlePendingAction.type === 'move_location'
                        ? 'Confirm Location Move'
                        : singlePendingAction.type === 'delete_item'
                        ? 'Confirm Permanent Delete'
                        : isActionTagOnly(singlePendingAction)
                        ? 'Confirm Tag Update'
                        : 'Confirm Inventory Update'
                      : hasDeleteAction
                      ? `Confirm ${pendingActions.length} Changes`
                      : allTagOnly
                      ? `Confirm ${pendingActions.length} Tag Updates`
                      : allMoveLocation
                      ? `Confirm ${pendingActions.length} Location Moves`
                      : allMoves
                      ? `Confirm ${pendingActions.length} Moves`
                      : `Confirm ${pendingActions.length} Changes`}
                  </h3>
                  <p className="mt-0.5 text-xs text-[#CBD2DF]">
                    {isBatchPending
                      ? `Review all ${pendingActions.length} proposed changes before saving to Homebox.`
                      : 'Review the exact changes before saving to Homebox.'}
                  </p>
                </div>
              </div>

              {/* Assistant note alongside batch (e.g. if any requested item wasn't found) */}
              {isBatchPending && replyText && !completedMessage && (
                <p className="text-xs text-[#CBD2DF] leading-relaxed bg-[#0B0D10]/55 border border-white/[0.06] rounded-xl px-3 py-2">
                  {replyText}
                </p>
              )}

              {/* Single Action Detail Card */}
              {singlePendingAction && (
                <div className="rounded-xl bg-[#0B0D10]/80 border border-white/[0.08] p-3.5 space-y-2.5 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-[#8E96A4]">
                      {singlePendingAction.type === 'move_location' ||
                      singlePendingAction.isLocation
                        ? 'Location'
                        : 'Item'}
                    </span>
                    <span className="font-semibold text-[#F3F5F8] text-right">
                      {singlePendingAction.itemName}
                    </span>
                  </div>

                  {/* Location Diff */}
                  {singlePendingAction.type === 'create_item' && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs text-[#8E96A4]">Location</span>
                      <span className="font-medium text-amber-300 text-right">
                        {singlePendingAction.newLocationName || 'Unassigned'}
                      </span>
                    </div>
                  )}

                  {(singlePendingAction.type === 'move_location' ||
                    singlePendingAction.type === 'move_or_update_item') &&
                    (hasActionLocationChange(singlePendingAction) ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-[#8E96A4]">
                          {singlePendingAction.type === 'move_location' ||
                          singlePendingAction.isLocation
                            ? 'Parent Location'
                            : 'Location'}
                        </span>
                        <div className="flex items-center gap-1.5 text-right flex-wrap justify-end">
                          <span className="text-[#9AA2B1]">
                            {singlePendingAction.oldLocationName ||
                              (singlePendingAction.type === 'move_location' ||
                              singlePendingAction.isLocation
                                ? 'Top Level (No Parent)'
                                : 'Unassigned')}
                          </span>
                          <ArrowRight
                            size={14}
                            className={
                              singlePendingAction.type === 'move_location'
                                ? 'text-sky-400 shrink-0'
                                : 'text-amber-400 shrink-0'
                            }
                          />
                          <span
                            className={`font-semibold ${
                              singlePendingAction.type === 'move_location'
                                ? 'text-sky-300'
                                : 'text-amber-300'
                            }`}
                          >
                            {singlePendingAction.newLocationName ||
                              (singlePendingAction.type === 'move_location' ||
                              singlePendingAction.isLocation
                                ? 'Top Level (No Parent)'
                                : 'Unassigned')}
                          </span>
                        </div>
                      </div>
                    ) : singlePendingAction.oldLocationName ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-[#8E96A4]">
                          {singlePendingAction.isLocation ? 'Parent Location' : 'Location'}
                        </span>
                        <span className="text-[#CBD2DF] text-right">
                          {singlePendingAction.oldLocationName}
                        </span>
                      </div>
                    ) : null)}

                  {singlePendingAction.type === 'delete_item' && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs text-[#8E96A4]">Current Location</span>
                      <span className="text-[#CBD2DF]">
                        {singlePendingAction.oldLocationName || 'Unassigned'}
                      </span>
                    </div>
                  )}

                  {/* Quantity Diff */}
                  {singlePendingAction.type === 'create_item' && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs text-[#8E96A4]">Quantity</span>
                      <span className="font-mono tabular-nums font-semibold text-amber-300">
                        {singlePendingAction.newQuantity ?? 1}
                      </span>
                    </div>
                  )}

                  {singlePendingAction.type === 'move_or_update_item' &&
                    singlePendingAction.newQuantity !== undefined &&
                    singlePendingAction.oldQuantity !== undefined &&
                    singlePendingAction.newQuantity !== singlePendingAction.oldQuantity && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-[#8E96A4]">Quantity</span>
                        <div className="flex items-center gap-1.5 font-mono tabular-nums">
                          <span className="text-[#9AA2B1]">
                            {singlePendingAction.oldQuantity}
                          </span>
                          <ArrowRight size={14} className="text-amber-400 shrink-0" />
                          <span className="font-semibold text-amber-300">
                            {singlePendingAction.newQuantity}
                          </span>
                        </div>
                      </div>
                    )}

                  {singlePendingAction.type === 'delete_item' &&
                    singlePendingAction.oldQuantity !== undefined && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-[#8E96A4]">Quantity</span>
                        <span className="font-mono tabular-nums text-[#CBD2DF]">
                          {singlePendingAction.oldQuantity}
                        </span>
                      </div>
                    )}

                  {/* Tag Additions */}
                  {singlePendingAction.addTagNames &&
                    singlePendingAction.addTagNames.length > 0 && (
                      <div className="flex items-start justify-between gap-3 pt-2 border-t border-white/[0.06]">
                        <span className="text-xs text-[#8E96A4] inline-flex items-center gap-1.5 shrink-0 pt-0.5">
                          <Tag size={12} className="text-emerald-400" />
                          Add Tags
                        </span>
                        <div className="flex flex-wrap justify-end gap-x-2.5 gap-y-1 text-right">
                          {singlePendingAction.addTagNames.map((tagName) => {
                            const isNewTag = (
                              singlePendingAction.createTagNames || []
                            ).some(
                              (n) => n.toLowerCase() === tagName.toLowerCase()
                            );
                            return (
                              <span
                                key={`add-${tagName}`}
                                className="text-xs font-semibold text-emerald-300"
                              >
                                + {tagName}
                                {isNewTag && (
                                  <span className="text-[11px] font-normal text-amber-300 ml-1">
                                    (new)
                                  </span>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}

                  {/* Tag Removals */}
                  {singlePendingAction.removeTagNames &&
                    singlePendingAction.removeTagNames.length > 0 && (
                      <div className="flex items-start justify-between gap-3 pt-2 border-t border-white/[0.06]">
                        <span className="text-xs text-[#8E96A4] inline-flex items-center gap-1.5 shrink-0 pt-0.5">
                          <Tag size={12} className="text-rose-400" />
                          Remove Tags
                        </span>
                        <div className="flex flex-wrap justify-end gap-x-2.5 gap-y-1 text-right">
                          {singlePendingAction.removeTagNames.map((tagName) => (
                            <span
                              key={`rem-${tagName}`}
                              className="text-xs font-semibold text-rose-300"
                            >
                              − {tagName}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                  {singlePendingAction.newDescription &&
                    singlePendingAction.newDescription !==
                      singlePendingAction.oldDescription && (
                      <div className="pt-2 border-t border-white/[0.06]">
                        <span className="block text-xs text-[#8E96A4] mb-0.5">
                          Description
                        </span>
                        <p className="text-xs text-[#E5E9F0]">
                          {singlePendingAction.newDescription}
                        </p>
                      </div>
                    )}

                  {singlePendingAction.newNotes &&
                    singlePendingAction.newNotes !== singlePendingAction.oldNotes && (
                      <div className="pt-2 border-t border-white/[0.06]">
                        <span className="block text-xs text-[#8E96A4] mb-0.5">Notes</span>
                        <p className="text-xs text-[#E5E9F0]">
                          {singlePendingAction.newNotes}
                        </p>
                      </div>
                    )}
                </div>
              )}

              {/* Batch Action List */}
              {isBatchPending && (
                <div className="max-h-[38vh] overflow-y-auto space-y-2 pr-0.5">
                  {pendingActions.map((action) => {
                    const isLoc =
                      action.type === 'move_location' || Boolean(action.isLocation);
                    const isDel = action.type === 'delete_item';
                    const isCreate = action.type === 'create_item';
                    const locChanged = hasActionLocationChange(action);
                    const qtyChanged =
                      action.type === 'move_or_update_item' &&
                      action.newQuantity !== undefined &&
                      action.oldQuantity !== undefined &&
                      action.newQuantity !== action.oldQuantity;
                    return (
                      <div
                        key={action.id}
                        className="rounded-xl bg-[#0B0D10]/85 border border-white/[0.08] px-3 py-2.5 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex items-baseline gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-[#F3F5F8] break-words">
                              {action.itemName}
                            </span>
                            <span
                              className={`text-[11px] font-medium ${
                                isDel
                                  ? 'text-rose-400'
                                  : isLoc
                                  ? 'text-sky-400'
                                  : isCreate
                                  ? 'text-emerald-400'
                                  : 'text-amber-400/90'
                              }`}
                            >
                              {isDel
                                ? 'Delete'
                                : isLoc
                                ? 'Location'
                                : isCreate
                                ? 'New Item'
                                : 'Item'}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemovePendingAction(action.id)}
                            disabled={confirming}
                            aria-label={`Remove ${action.itemName} from batch`}
                            className="w-7 h-7 -mr-1 -mt-0.5 rounded-lg flex items-center justify-center text-[#7D8596] hover:text-white hover:bg-white/[0.08] disabled:opacity-40 shrink-0 transition-colors"
                          >
                            <X size={15} />
                          </button>
                        </div>

                        {(action.type === 'move_or_update_item' ||
                          action.type === 'move_location') &&
                          (locChanged || qtyChanged) && (
                            <div className="flex items-center gap-1.5 text-xs flex-wrap">
                              {locChanged && (
                                <>
                                  <span className="text-[#9AA2B1]">
                                    {action.oldLocationName ||
                                      (isLoc ? 'Top Level (No Parent)' : 'Unassigned')}
                                  </span>
                                  <ArrowRight
                                    size={12}
                                    className={
                                      isLoc
                                        ? 'text-sky-400 shrink-0'
                                        : 'text-amber-400 shrink-0'
                                    }
                                  />
                                  <span
                                    className={`font-semibold ${
                                      isLoc ? 'text-sky-300' : 'text-amber-300'
                                    }`}
                                  >
                                    {action.newLocationName ||
                                      (isLoc ? 'Top Level (No Parent)' : 'Unassigned')}
                                  </span>
                                </>
                              )}
                              {qtyChanged && (
                                <span className="text-[#9AA2B1] font-mono tabular-nums">
                                  {locChanged ? '· ' : ''}Qty {action.oldQuantity} →{' '}
                                  {action.newQuantity}
                                </span>
                              )}
                            </div>
                          )}

                        {action.type === 'create_item' && (
                          <div className="text-xs text-[#9AA2B1]">
                            Add to{' '}
                            <span className="text-amber-300 font-medium">
                              {action.newLocationName || 'Unassigned'}
                            </span>
                            {' · '}
                            <span className="font-mono tabular-nums">
                              Qty {action.newQuantity ?? 1}
                            </span>
                          </div>
                        )}

                        {hasActionTagChanges(action) && (
                          <div className="flex items-center gap-x-2.5 gap-y-1 text-xs flex-wrap">
                            {action.addTagNames && action.addTagNames.length > 0 && (
                              <span className="text-emerald-300 font-medium inline-flex items-center gap-1 flex-wrap">
                                <Tag size={11} className="shrink-0" />
                                {action.addTagNames
                                  .map((t) => {
                                    const isNewTag = (
                                      action.createTagNames || []
                                    ).some(
                                      (n) => n.toLowerCase() === t.toLowerCase()
                                    );
                                    return isNewTag ? `+ ${t} (new)` : `+ ${t}`;
                                  })
                                  .join(', ')}
                              </span>
                            )}
                            {action.removeTagNames &&
                              action.removeTagNames.length > 0 && (
                                <span className="text-rose-300 font-medium">
                                  {action.removeTagNames
                                    .map((t) => `− ${t}`)
                                    .join(', ')}
                                </span>
                              )}
                          </div>
                        )}

                        {action.type === 'delete_item' && (
                          <div className="text-xs text-rose-300/90">
                            Remove from {action.oldLocationName || 'Unassigned'}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleCancelPending}
                  disabled={confirming}
                  className="min-h-[48px] rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-sm font-medium text-[#E5E9F0] disabled:opacity-50"
                >
                  {isBatchPending ? 'Cancel All' : 'Cancel'}
                </button>
                <button
                  type="button"
                  onClick={handleConfirmPending}
                  disabled={confirming}
                  className={`min-h-[48px] rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-70 ${
                    hasDeleteAction
                      ? 'bg-rose-600 hover:bg-rose-500 text-white'
                      : allMoveLocation
                      ? 'bg-sky-500 hover:bg-sky-400 text-[#0B0D10]'
                      : 'bg-amber-500 hover:bg-amber-400 text-[#0B0D10]'
                  }`}
                >
                  {confirming ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <Check size={17} />
                  )}
                  {confirming
                    ? confirmProgress && confirmProgress.total > 1
                      ? `Applying ${confirmProgress.done}/${confirmProgress.total}...`
                      : 'Applying...'
                    : isBatchPending
                    ? `Confirm All (${pendingActions.length})`
                    : 'Confirm'}
                </button>
              </div>
            </div>
          )}

          {/* Assistant Reply / Live Caption */}
          {replyText && !hasPendingActions && !completedMessage && (
            <div className="rounded-2xl bg-[#0B0D10] border border-white/[0.08] p-4 space-y-2">
              {(lastInputSource === 'text' || qrMatch || comparedPhotoCount > 0) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-[#7D8596]">
                  {lastInputSource === 'text' && (
                    <span>{submittedPhoto ? 'Visual lookup' : 'Text reply'}</span>
                  )}
                  {qrMatch && (
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <QrCode size={12} />
                      Matched via Homebox QR ({qrMatch.name})
                    </span>
                  )}
                  {comparedPhotoCount > 0 && (
                    <span>
                      Compared {comparedPhotoCount} stored photo
                      {comparedPhotoCount === 1 ? '' : 's'}
                    </span>
                  )}
                </div>
              )}
              <p className="text-sm text-[#F3F5F8] leading-relaxed">{replyText}</p>
            </div>
          )}

          {/* One-Tap Add Item with Photo Handoff (when photo was checked & item is missing or suggested) */}
          {submittedPhoto &&
            !processingText &&
            onAddItemWithPhoto &&
            (matchedItems.length === 0 || Boolean(suggestedNewItem)) && (
              <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-amber-200 truncate">
                    {suggestedNewItem?.name
                      ? `Add “${suggestedNewItem.name}”`
                      : 'Not in Homebox yet?'}
                  </p>
                  <p className="text-xs text-[#CBD2DF] line-clamp-2">
                    Open Add Item with this photo pre-attached.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    stopAllVoiceActivity();
                    onAddItemWithPhoto({
                      photoFile: submittedPhoto.file,
                      name: suggestedNewItem?.name,
                      description: suggestedNewItem?.description,
                      locationId: suggestedNewItem?.locationId,
                    });
                  }}
                  className="min-h-[44px] px-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors"
                >
                  <Plus size={15} />
                  Add Item with Photo
                </button>
              </div>
            )}

          {/* Matching Item Cards */}
          {matchedItems.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-[#8E96A4] font-mono tabular-nums">
                {matchedItems.length} matching item{matchedItems.length === 1 ? '' : 's'}
              </p>
              <div className="space-y-2">
                {matchedItems.map((item) => (
                  <ItemCard
                    key={item.id}
                    item={item}
                    settings={settings}
                    locationAncestorMap={locationAncestorMap}
                    compact
                    onSelect={(id) => {
                      stopAllVoiceActivity();
                      onClose();
                      onSelectItem(id);
                    }}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Sample Prompts (tapping submits silently as text-only) */}
          {!replyText && !hasPendingActions && !processingText && !transcript && !cameraActive && (
            <div className="space-y-2 pt-1">
              <p className="text-xs text-[#7D8596] text-center">Try asking:</p>
              <div className="flex flex-wrap justify-center gap-2">
                {SAMPLE_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void submitTypedCommand(prompt)}
                    className="min-h-[38px] px-3 rounded-xl bg-[#0B0D10] border border-white/[0.08] hover:border-amber-500/40 text-xs text-[#CBD2DF] transition-colors"
                  >
                    “{prompt}”
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Attached Photo Preview Strip (before sending) */}
        {(pendingPhoto || preparingPhoto) && (
          <div className="px-3.5 pt-2.5 pb-1 border-t border-white/[0.07] bg-[#0F1217]">
            {preparingPhoto ? (
              <div className="flex items-center gap-2 text-xs text-[#9AA2B1] py-1.5">
                <Loader2 size={14} className="animate-spin text-amber-400" />
                <span>Preparing photo &amp; scanning for Homebox QR...</span>
              </div>
            ) : pendingPhoto ? (
              <div className="flex items-center justify-between gap-3 rounded-xl bg-[#181C24] border border-white/[0.08] p-2 pr-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <img
                    src={pendingPhoto.previewUrl}
                    alt="Attached photo preview"
                    className="w-11 h-11 rounded-lg object-cover shrink-0 border border-white/[0.1]"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#F3F5F8] truncate">
                      Photo attached
                    </p>
                    {pendingPhoto.detectedQrCode ? (
                      <p className="text-[11px] text-emerald-400 inline-flex items-center gap-1 truncate">
                        <QrCode size={12} className="shrink-0" />
                        Homebox QR detected
                      </p>
                    ) : (
                      <p className="text-[11px] text-[#8E96A4] truncate">
                        Tap send to identify &amp; compare in Homebox
                      </p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={clearPendingPhoto}
                  aria-label="Remove attached photo"
                  className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center text-[#9AA2B1] hover:text-white hover:bg-white/[0.08] shrink-0"
                >
                  <X size={16} />
                </button>
              </div>
            ) : null}
          </div>
        )}

        {/* Hidden Photo File Inputs */}
        <input
          ref={cameraPhotoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            void handleSelectPhotoFile(file);
          }}
        />
        <input
          ref={galleryPhotoInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            void handleSelectPhotoFile(file);
          }}
        />

        {/* Bottom Text & Photo Command Bar (Strictly Silent — Never Uses Gemini Live) */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitTypedCommand(manualInput);
          }}
          className="p-3.5 pb-safe border-t border-white/[0.07] bg-[#0F1217] flex items-center gap-2"
        >
          <button
            type="button"
            onClick={() => cameraPhotoInputRef.current?.click()}
            disabled={processingText || preparingPhoto}
            aria-label="Take photo to identify item"
            title="Take photo"
            className="min-w-[44px] min-h-[44px] rounded-xl bg-[#181C24] hover:bg-[#232936] border border-white/[0.08] text-[#CBD2DF] hover:text-amber-400 flex items-center justify-center disabled:opacity-40 transition-colors shrink-0"
          >
            <Camera size={18} />
          </button>

          <button
            type="button"
            onClick={() => galleryPhotoInputRef.current?.click()}
            disabled={processingText || preparingPhoto}
            aria-label="Upload photo to identify item"
            title="Upload photo"
            className="min-w-[44px] min-h-[44px] rounded-xl bg-[#181C24] hover:bg-[#232936] border border-white/[0.08] text-[#CBD2DF] hover:text-amber-400 flex items-center justify-center disabled:opacity-40 transition-colors shrink-0"
          >
            <ImagePlus size={18} />
          </button>

          <input
            type="text"
            value={manualInput}
            onPointerDown={endVoiceForTextInput}
            onFocus={endVoiceForTextInput}
            onChange={(e) => setManualInput(e.target.value)}
            placeholder={
              pendingPhoto
                ? 'Optional question about this photo...'
                : 'Type a prompt or attach a photo...'
            }
            className="flex-1 min-w-0 min-h-[44px] px-3.5 rounded-xl bg-[#181C24] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#6B7280] focus:outline-none focus:border-amber-500/60"
          />
          <button
            type="submit"
            disabled={processingText || preparingPhoto || (!manualInput.trim() && !pendingPhoto)}
            aria-label="Send prompt or photo"
            className="min-w-[44px] min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] flex items-center justify-center disabled:opacity-40 transition-colors shrink-0"
          >
            <Send size={17} />
          </button>
        </form>
      </div>
    </div>
  );
}
