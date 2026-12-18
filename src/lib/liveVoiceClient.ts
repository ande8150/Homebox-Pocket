import type {
  HomeboxItemSummary,
  HomeboxLocationSummary,
  HomeboxLocationTreeNode,
  HomeboxSettings,
  PendingVoiceAction,
  VoiceQrMatchInfo,
} from '../types/homebox';
import { buildVoiceLocationPayload } from './homeboxApi';

export type LiveVoicePhase =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'thinking'
  | 'error';

export interface LiveVoiceCallbacks {
  onPhaseChange: (phase: LiveVoicePhase) => void;
  onInputTranscript: (chunk: string) => void;
  onOutputTranscript: (chunk: string) => void;
  onTurnComplete: () => void;
  onInterrupted: () => void;
  onItems: (items: HomeboxItemSummary[]) => void;
  onPendingAction: (action: PendingVoiceAction) => void;
  onPendingActions?: (actions: PendingVoiceAction[]) => void;
  onQrMatch?: (match: VoiceQrMatchInfo) => void;
  onLevel: (level: number) => void;
  onError: (message: string) => void;
}

const TARGET_INPUT_RATE = 16000;
const MODEL_OUTPUT_RATE = 24000;

function downsampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === TARGET_INPUT_RATE) return input;
  const ratio = sourceRate / TARGET_INPUT_RATE;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const result = new Float32Array(outLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.min(
      input.length,
      Math.round((offsetResult + 1) * ratio)
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count += 1;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function float32ToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(i * 2, Math.round(int16), true);
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function pcm16Base64ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const byteLen = binary.length;
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const sampleCount = Math.floor(byteLen / 2);
  const float32 = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 0x8000;
  }
  return float32;
}

function createAudioContext(sampleRate: number): AudioContext {
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) {
    throw new Error('Web Audio API is not supported in this browser.');
  }
  try {
    return new Ctor({ sampleRate });
  } catch {
    return new Ctor();
  }
}

export class LiveVoiceClient {
  private ws: WebSocket | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private silentGainNode: GainNode | null = null;

  private activeSources: Set<AudioBufferSourceNode> = new Set();
  private nextStartTime = 0;

  private ready = false;
  private closed = false;
  private micMuted = false;
  private speakerMuted = false;
  private toolActive = false;

  private callbacks: LiveVoiceCallbacks;

  constructor(callbacks: LiveVoiceCallbacks) {
    this.callbacks = callbacks;
  }

  public isConnected(): boolean {
    return !this.closed && this.ready && this.ws?.readyState === WebSocket.OPEN;
  }

  public setMicMuted(muted: boolean) {
    this.micMuted = muted;
  }

  public setSpeakerMuted(muted: boolean) {
    this.speakerMuted = muted;
    if (muted) {
      this.clearPlaybackQueue();
    }
  }

  public async connect(
    settings: HomeboxSettings,
    locations: HomeboxLocationSummary[],
    locationAncestorMap?: Map<string, HomeboxLocationTreeNode[]>
  ): Promise<void> {
    this.closed = false;
    this.ready = false;
    this.toolActive = false;
    this.callbacks.onPhaseChange('connecting');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.fail('Microphone capture is not supported in this browser.');
      return;
    }

    // 1. Capture microphone first while still inside the user interaction gesture
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        this.fail(
          'Microphone permission denied. Allow mic access, switch to Browser Voice, or type below.'
        );
      } else {
        this.fail('Unable to access microphone on this device.');
      }
      return;
    }

    if (this.closed) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    this.mediaStream = stream;

    try {
      this.inputCtx = createAudioContext(TARGET_INPUT_RATE);
      this.outputCtx = createAudioContext(MODEL_OUTPUT_RATE);
      if (this.inputCtx.state === 'suspended') {
        await this.inputCtx.resume();
      }
      if (this.outputCtx.state === 'suspended') {
        await this.outputCtx.resume();
      }
    } catch (err) {
      this.fail(
        err instanceof Error ? err.message : 'Unable to initialize audio engine.'
      );
      return;
    }

    // 2. Open server-bridged Gemini Live WebSocket
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/api/voice/live`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      if (this.closed) {
        ws.close();
        return;
      }
      ws.send(
        JSON.stringify({
          type: 'init',
          serverUrl: settings.serverUrl,
          apiToken: settings.apiToken,
          liveModel: settings.liveModel || 'gemini-live-1',
          voiceName: settings.liveVoiceName || 'Kore',
          customInstructions: settings.assistantInstructions.trim() || undefined,
          locations: buildVoiceLocationPayload(locations, locationAncestorMap),
        })
      );
    };

    ws.onmessage = (event) => {
      if (this.closed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type || '');
      if (type === 'ready') {
        this.ready = true;
        this.startMicPipeline();
        this.callbacks.onPhaseChange('listening');
        return;
      }

      if (type === 'audio' && typeof msg.data === 'string') {
        if (!this.speakerMuted) {
          this.enqueueOutputPcm(msg.data);
        }
        return;
      }

      if (type === 'input_transcript' && typeof msg.text === 'string') {
        this.callbacks.onInputTranscript(msg.text);
        return;
      }

      if (type === 'output_transcript' && typeof msg.text === 'string') {
        this.callbacks.onOutputTranscript(msg.text);
        return;
      }

      if (type === 'tool_status') {
        this.toolActive = Boolean(msg.active);
        if (this.toolActive) {
          this.callbacks.onPhaseChange('thinking');
        } else if (this.activeSources.size === 0 && !this.closed) {
          this.callbacks.onPhaseChange('listening');
        }
        return;
      }

      if (type === 'items' && Array.isArray(msg.items)) {
        this.callbacks.onItems(msg.items as HomeboxItemSummary[]);
        return;
      }

      if (type === 'pending_actions' && Array.isArray(msg.pendingActions)) {
        const list = msg.pendingActions as PendingVoiceAction[];
        if (this.callbacks.onPendingActions) {
          this.callbacks.onPendingActions(list);
        } else {
          for (const action of list) {
            this.callbacks.onPendingAction(action);
          }
        }
        return;
      }

      if (type === 'pending_action' && msg.pendingAction) {
        this.callbacks.onPendingAction(msg.pendingAction as PendingVoiceAction);
        return;
      }

      if (type === 'qr_match' && msg.qrMatch) {
        this.callbacks.onQrMatch?.(msg.qrMatch as VoiceQrMatchInfo);
        return;
      }

      if (type === 'interrupted') {
        this.clearPlaybackQueue();
        this.callbacks.onInterrupted();
        if (!this.closed) {
          this.callbacks.onPhaseChange('listening');
        }
        return;
      }

      if (type === 'turn_complete') {
        this.callbacks.onTurnComplete();
        return;
      }

      if (type === 'error') {
        const errMsg =
          typeof msg.message === 'string' && msg.message.trim()
            ? msg.message
            : 'Gemini Live voice session error.';
        this.fail(errMsg);
        return;
      }

      if (type === 'closed') {
        if (!this.closed) {
          this.disconnect();
          this.callbacks.onPhaseChange('idle');
        }
      }
    };

    ws.onerror = () => {
      if (!this.closed) {
        this.fail('Unable to connect to live voice stream.');
      }
    };

    ws.onclose = () => {
      if (!this.closed) {
        this.disconnect();
        this.callbacks.onPhaseChange('idle');
      }
    };
  }

  public sendActionResult(message: string) {
    if (!this.isConnected() || !this.ws) return;
    try {
      this.ws.send(JSON.stringify({ type: 'action_result', message }));
    } catch {
      // Ignore
    }
  }

  public sendVideoFrame(base64Jpeg: string): boolean {
    if (!this.isConnected() || !this.ws || !base64Jpeg) return false;
    try {
      this.ws.send(JSON.stringify({ type: 'video', data: base64Jpeg }));
      return true;
    } catch {
      return false;
    }
  }

  public sendQrDetected(rawCode: string): boolean {
    if (!this.isConnected() || !this.ws || !rawCode.trim()) return false;
    try {
      this.ws.send(JSON.stringify({ type: 'qr_detected', rawCode: rawCode.trim() }));
      return true;
    } catch {
      return false;
    }
  }

  public clearPlaybackQueue() {
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
      } catch {
        // Ignore already stopped sources
      }
    }
    this.activeSources.clear();
    if (this.outputCtx) {
      this.nextStartTime = this.outputCtx.currentTime;
    } else {
      this.nextStartTime = 0;
    }
  }

  public disconnect() {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    this.clearPlaybackQueue();

    if (this.processorNode) {
      try {
        this.processorNode.onaudioprocess = null;
        this.processorNode.disconnect();
      } catch {
        // Ignore
      }
      this.processorNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.sourceNode = null;
    }
    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {
        // Ignore
      }
      this.silentGainNode = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      this.mediaStream = null;
    }
    if (this.inputCtx) {
      void this.inputCtx.close().catch(() => undefined);
      this.inputCtx = null;
    }
    if (this.outputCtx) {
      void this.outputCtx.close().catch(() => undefined);
      this.outputCtx = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'stop' }));
        }
        ws.close();
      } catch {
        // Ignore
      }
    }
    this.callbacks.onLevel(0);
  }

  private fail(message: string) {
    this.disconnect();
    this.callbacks.onError(message);
    this.callbacks.onPhaseChange('error');
  }

  private startMicPipeline() {
    if (this.closed || !this.inputCtx || !this.mediaStream) return;

    const source = this.inputCtx.createMediaStreamSource(this.mediaStream);
    const processor = this.inputCtx.createScriptProcessor(4096, 1, 1);
    const silentGain = this.inputCtx.createGain();
    silentGain.gain.value = 0;

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(this.inputCtx.destination);

    this.sourceNode = source;
    this.processorNode = processor;
    this.silentGainNode = silentGain;

    const actualRate = this.inputCtx.sampleRate || TARGET_INPUT_RATE;

    processor.onaudioprocess = (event) => {
      if (this.closed || !this.ready || this.micMuted) {
        this.callbacks.onLevel(0);
        return;
      }
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

      const rawSamples = event.inputBuffer.getChannelData(0);

      // Compute RMS amplitude for smooth voice orb visual feedback
      let sumSquares = 0;
      for (let i = 0; i < rawSamples.length; i += 4) {
        sumSquares += rawSamples[i] * rawSamples[i];
      }
      const rms = Math.sqrt(sumSquares / (rawSamples.length / 4));
      this.callbacks.onLevel(Math.min(1, rms * 6));

      const downsampled = downsampleTo16k(rawSamples, actualRate);
      const base64Pcm = float32ToPcm16Base64(downsampled);
      try {
        this.ws.send(JSON.stringify({ type: 'audio', data: base64Pcm }));
      } catch {
        // Ignore transient write errors
      }
    };
  }

  private enqueueOutputPcm(base64Pcm: string) {
    if (this.closed || !this.outputCtx) return;

    if (this.outputCtx.state === 'suspended') {
      void this.outputCtx.resume().catch(() => undefined);
    }

    const float32 = pcm16Base64ToFloat32(base64Pcm);
    if (float32.length === 0) return;

    const buffer = this.outputCtx.createBuffer(1, float32.length, MODEL_OUTPUT_RATE);
    buffer.getChannelData(0).set(float32);

    const src = this.outputCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.outputCtx.destination);

    const now = this.outputCtx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextStartTime);
    this.nextStartTime = startAt + buffer.duration;

    this.activeSources.add(src);
    this.callbacks.onPhaseChange('speaking');

    src.onended = () => {
      this.activeSources.delete(src);
      if (!this.closed && this.activeSources.size === 0) {
        this.callbacks.onPhaseChange(this.toolActive ? 'thinking' : 'listening');
      }
    };

    try {
      src.start(startAt);
    } catch {
      this.activeSources.delete(src);
    }
  }
}
