import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  AudioLines,
  CheckCircle2,
  Cpu,
  Loader2,
  MessageSquare,
  Sparkles,
  Square,
  Volume2,
} from 'lucide-react';
import type { HomeboxSettings, LiveModelId, VoiceEngine } from '../types/homebox';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_LIVE_MODEL,
  DEFAULT_LIVE_VOICE,
  GEMINI_LIVE_MODEL_OPTIONS,
  GEMINI_LIVE_VOICE_OPTIONS,
  GEMINI_MODEL_OPTIONS,
} from '../lib/storage';
import { previewGeminiVoice } from '../lib/homeboxApi';
import { useBackHandler } from '../hooks/useBackNavigation';

interface AISettingsViewProps {
  open: boolean;
  settings: HomeboxSettings;
  onSaveSettings: (next: HomeboxSettings) => void;
  onClose: () => void;
}

export function AISettingsView({
  open,
  settings,
  onSaveSettings,
  onClose,
}: AISettingsViewProps) {
  const isPresetModel = GEMINI_MODEL_OPTIONS.some((m) => m.id === settings.geminiModel);
  const [usingCustomModel, setUsingCustomModel] = useState(!isPresetModel);
  const [customModelInput, setCustomModelInput] = useState(
    isPresetModel ? '' : settings.geminiModel
  );
  const [modelSavedNotice, setModelSavedNotice] = useState(false);

  const [itemInstructionsInput, setItemInstructionsInput] = useState(
    settings.itemCreationInstructions || ''
  );
  const [instructionsSavedNotice, setInstructionsSavedNotice] = useState(false);

  const [assistantInstructionsInput, setAssistantInstructionsInput] = useState(
    settings.assistantInstructions || ''
  );
  const [assistantInstructionsSavedNotice, setAssistantInstructionsSavedNotice] = useState(false);

  // Voice & Audio state
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [browserVoices, setBrowserVoices] = useState<SpeechSynthesisVoice[]>([]);

  // Sync local inputs whenever settings change externally (e.g. backup import)
  useEffect(() => {
    const nextIsPreset = GEMINI_MODEL_OPTIONS.some((m) => m.id === settings.geminiModel);
    setUsingCustomModel(!nextIsPreset);
    setCustomModelInput(nextIsPreset ? '' : settings.geminiModel);
  }, [settings.geminiModel]);

  useEffect(() => {
    setItemInstructionsInput(settings.itemCreationInstructions || '');
  }, [settings.itemCreationInstructions]);

  useEffect(() => {
    setAssistantInstructionsInput(settings.assistantInstructions || '');
  }, [settings.assistantInstructions]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const syncVoices = () => {
      const list = window.speechSynthesis.getVoices();
      if (list.length > 0) {
        const sorted = [...list].sort((a, b) => {
          const aEn = a.lang.toLowerCase().startsWith('en') ? 0 : 1;
          const bEn = b.lang.toLowerCase().startsWith('en') ? 0 : 1;
          if (aEn !== bEn) return aEn - bEn;
          return a.name.localeCompare(b.name);
        });
        setBrowserVoices(sorted);
      }
    };
    syncVoices();
    window.speechSynthesis.addEventListener('voiceschanged', syncVoices);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', syncVoices);
    };
  }, []);

  const stopVoicePreview = useCallback(() => {
    if (previewAudioRef.current) {
      try {
        previewAudioRef.current.pause();
        previewAudioRef.current.src = '';
      } catch {
        // Ignore
      }
      previewAudioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    setPreviewingVoice(false);
    setLoadingPreview(false);
  }, []);

  useEffect(() => {
    if (!open) {
      stopVoicePreview();
    }
  }, [open, stopVoicePreview]);

  useEffect(() => {
    return () => {
      stopVoicePreview();
    };
  }, [stopVoicePreview]);

  const handleClose = useCallback(() => {
    stopVoicePreview();
    const trimmedItem = itemInstructionsInput.trim();
    const trimmedAssistant = assistantInstructionsInput.trim();
    const itemChanged = trimmedItem !== (settings.itemCreationInstructions || '').trim();
    const assistantChanged =
      trimmedAssistant !== (settings.assistantInstructions || '').trim();

    if (itemChanged || assistantChanged) {
      onSaveSettings({
        ...settings,
        itemCreationInstructions: trimmedItem,
        assistantInstructions: trimmedAssistant,
      });
    }
    onClose();
  }, [
    stopVoicePreview,
    itemInstructionsInput,
    assistantInstructionsInput,
    settings,
    onSaveSettings,
    onClose,
  ]);

  useBackHandler(open, handleClose);

  const flashModelSaved = () => {
    setModelSavedNotice(true);
    window.setTimeout(() => setModelSavedNotice(false), 2200);
  };

  const handleModelSelectChange = (value: string) => {
    if (value === '__custom__') {
      setUsingCustomModel(true);
      setCustomModelInput(isPresetModel ? '' : settings.geminiModel);
      return;
    }
    setUsingCustomModel(false);
    onSaveSettings({
      ...settings,
      geminiModel: value,
    });
    flashModelSaved();
  };

  const handleSaveCustomModel = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customModelInput.trim().replace(/^models\//i, '');
    if (!cleaned) return;
    onSaveSettings({
      ...settings,
      geminiModel: cleaned,
    });
    flashModelSaved();
  };

  const handleSaveItemInstructions = (nextText = itemInstructionsInput) => {
    const trimmed = nextText.trim();
    if (trimmed === (settings.itemCreationInstructions || '').trim()) return;
    onSaveSettings({
      ...settings,
      itemCreationInstructions: trimmed,
    });
    setInstructionsSavedNotice(true);
    window.setTimeout(() => setInstructionsSavedNotice(false), 2200);
  };

  const handleSaveAssistantInstructions = (nextText = assistantInstructionsInput) => {
    const trimmed = nextText.trim();
    if (trimmed === (settings.assistantInstructions || '').trim()) return;
    onSaveSettings({
      ...settings,
      assistantInstructions: trimmed,
    });
    setAssistantInstructionsSavedNotice(true);
    window.setTimeout(() => setAssistantInstructionsSavedNotice(false), 2200);
  };

  const handleVoiceEngineChange = (engine: VoiceEngine) => {
    stopVoicePreview();
    setPreviewError(null);
    onSaveSettings({
      ...settings,
      voiceEngine: engine,
    });
  };

  const handleLiveModelChange = (liveModel: LiveModelId) => {
    onSaveSettings({
      ...settings,
      liveModel,
    });
  };

  const handleLiveVoiceChange = (voiceName: string) => {
    stopVoicePreview();
    setPreviewError(null);
    onSaveSettings({
      ...settings,
      liveVoiceName: voiceName || DEFAULT_LIVE_VOICE,
    });
  };

  const handleBrowserVoiceChange = (voiceURI: string) => {
    stopVoicePreview();
    setPreviewError(null);
    onSaveSettings({
      ...settings,
      browserVoiceURI: voiceURI,
    });
  };

  const handlePreviewVoice = async () => {
    if (previewingVoice || loadingPreview) {
      stopVoicePreview();
      return;
    }

    setPreviewError(null);

    if (settings.voiceEngine === 'standard') {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        setPreviewError('Browser speech synthesis is unavailable on this device.');
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(
          "Hi! I'm your Homebox Pocket assistant. Ask me where anything is stored."
        );
        utterance.rate = 1.02;
        if (settings.browserVoiceURI) {
          const match = window.speechSynthesis
            .getVoices()
            .find((v) => v.voiceURI === settings.browserVoiceURI);
          if (match) utterance.voice = match;
        }
        utterance.onstart = () => setPreviewingVoice(true);
        utterance.onend = () => setPreviewingVoice(false);
        utterance.onerror = () => setPreviewingVoice(false);
        setPreviewingVoice(true);
        window.speechSynthesis.speak(utterance);
      } catch {
        setPreviewingVoice(false);
        setPreviewError('Unable to play browser speech preview.');
      }
      return;
    }

    setLoadingPreview(true);
    try {
      const result = await previewGeminiVoice(
        settings.liveVoiceName || DEFAULT_LIVE_VOICE
      );
      const audio = new Audio(
        `data:${result.mimeType || 'audio/wav'};base64,${result.audioBase64}`
      );
      previewAudioRef.current = audio;
      audio.onended = () => {
        setPreviewingVoice(false);
        previewAudioRef.current = null;
      };
      audio.onerror = () => {
        setPreviewingVoice(false);
        previewAudioRef.current = null;
        setPreviewError('Unable to play voice preview audio.');
      };
      setLoadingPreview(false);
      setPreviewingVoice(true);
      await audio.play();
    } catch (err) {
      setLoadingPreview(false);
      setPreviewingVoice(false);
      setPreviewError(
        err instanceof Error ? err.message : 'Unable to generate voice preview.'
      );
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#0B0D10] overflow-y-auto">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-20 bg-[#0B0D10]/95 backdrop-blur-md border-b border-white/[0.08] pt-safe">
        <div className="max-w-xl mx-auto px-4 h-[54px] flex items-center gap-2.5">
          <button
            type="button"
            onClick={handleClose}
            aria-label="Back to Settings"
            className="min-w-[40px] min-h-[40px] -ml-2 rounded-xl flex items-center justify-center text-[#9AA2B1] hover:text-white hover:bg-white/[0.06] shrink-0 transition-colors"
          >
            <ArrowLeft size={20} />
          </button>
          <div className="min-w-0">
            <h1 className="text-base font-bold text-[#F3F5F8] truncate">
              AI &amp; Voice Settings
            </h1>
          </div>
        </div>
      </header>

      <main className="max-w-xl mx-auto px-4 pt-4 pb-24 space-y-5">
        {/* Voice & Audio Settings */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
              <AudioLines size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#F3F5F8]">Voice &amp; Audio</h3>
              <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                Choose how spoken voice chat responds. Typed prompts always return silent,
                text-only replies.
              </p>
            </div>
          </div>

          {/* Voice Engine Toggle */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => handleVoiceEngineChange('live')}
              className={`min-h-[64px] px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                settings.voiceEngine === 'live'
                  ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                  : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
              }`}
            >
              <div className="text-sm font-semibold">Gemini Live (Real-Time)</div>
              <div className="text-[11px] text-[#8E96A4] mt-0.5">
                Natural two-way voice chat with interruption
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleVoiceEngineChange('standard')}
              className={`min-h-[64px] px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                settings.voiceEngine === 'standard'
                  ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                  : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
              }`}
            >
              <div className="text-sm font-semibold">Browser Speech (Fallback)</div>
              <div className="text-[11px] text-[#8E96A4] mt-0.5">
                Turn-by-turn speech using built-in OS voice
              </div>
            </button>
          </div>

          {settings.voiceEngine === 'live' ? (
            <div className="space-y-4">
              <div>
                <div className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                  Gemini Live Model
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {GEMINI_LIVE_MODEL_OPTIONS.map((opt) => {
                    const active = (settings.liveModel || DEFAULT_LIVE_MODEL) === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleLiveModelChange(opt.id)}
                        className={`min-h-[64px] px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                          active
                            ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                            : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                        }`}
                      >
                        <div className="text-sm font-semibold">{opt.label}</div>
                        <div className="text-[11px] text-[#8E96A4] mt-0.5">
                          {opt.tagline}
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-[#7D8596] leading-relaxed">
                  {
                    GEMINI_LIVE_MODEL_OPTIONS.find(
                      (m) => m.id === (settings.liveModel || DEFAULT_LIVE_MODEL)
                    )?.note
                  }
                </p>
              </div>

              <div>
                <label
                  htmlFor="live-voice-select"
                  className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
                >
                  Gemini Live Voice
                </label>
                <div className="flex items-center gap-2">
                  <select
                    id="live-voice-select"
                    value={settings.liveVoiceName || DEFAULT_LIVE_VOICE}
                    onChange={(e) => handleLiveVoiceChange(e.target.value)}
                    className="flex-1 min-w-0 min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                  >
                    {GEMINI_LIVE_VOICE_OPTIONS.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label} — {v.tone}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => void handlePreviewVoice()}
                    disabled={loadingPreview}
                    className={`min-h-[48px] px-3.5 rounded-xl border text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                      previewingVoice
                        ? 'bg-amber-500 border-amber-400 text-[#0B0D10]'
                        : 'bg-[#1C2028] border-white/[0.1] text-[#F3F5F8] hover:border-amber-500/50'
                    }`}
                  >
                    {loadingPreview ? (
                      <Loader2 size={16} className="animate-spin text-amber-400" />
                    ) : previewingVoice ? (
                      <Square size={14} fill="currentColor" />
                    ) : (
                      <Volume2 size={16} className="text-amber-400" />
                    )}
                    {loadingPreview ? 'Loading' : previewingVoice ? 'Stop' : 'Preview'}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="browser-voice-select"
                  className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
                >
                  Device Voice
                </label>
                <div className="flex items-center gap-2">
                  <select
                    id="browser-voice-select"
                    value={settings.browserVoiceURI}
                    onChange={(e) => handleBrowserVoiceChange(e.target.value)}
                    className="flex-1 min-w-0 min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
                  >
                    <option value="">System Default Voice</option>
                    {browserVoices.map((v) => (
                      <option key={v.voiceURI} value={v.voiceURI}>
                        {v.name} ({v.lang})
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => void handlePreviewVoice()}
                    className={`min-h-[48px] px-3.5 rounded-xl border text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                      previewingVoice
                        ? 'bg-amber-500 border-amber-400 text-[#0B0D10]'
                        : 'bg-[#1C2028] border-white/[0.1] text-[#F3F5F8] hover:border-amber-500/50'
                    }`}
                  >
                    {previewingVoice ? (
                      <Square size={14} fill="currentColor" />
                    ) : (
                      <Volume2 size={16} className="text-amber-400" />
                    )}
                    {previewingVoice ? 'Stop' : 'Preview'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {previewError && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 flex items-start gap-2 text-xs text-rose-200">
              <AlertCircle size={15} className="text-rose-400 shrink-0 mt-0.5" />
              <span>{previewError}</span>
            </div>
          )}
        </section>

        {/* Text & Standard Assistant Gemini Model Selector */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
                <Cpu size={20} />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#F3F5F8]">Gemini Model</h3>
                <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                  Used for typed assistant prompts and Browser Speech fallback. Defaults to{' '}
                  <span className="font-mono text-[#CBD2DF]">{DEFAULT_GEMINI_MODEL}</span>.
                </p>
              </div>
            </div>

            {settings.geminiModel !== DEFAULT_GEMINI_MODEL && (
              <button
                type="button"
                onClick={() => handleModelSelectChange(DEFAULT_GEMINI_MODEL)}
                className="min-h-[36px] px-2 text-xs font-medium text-amber-400 hover:text-amber-300 whitespace-nowrap shrink-0"
              >
                Reset default
              </button>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <label
                htmlFor="gemini-model-select"
                className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
              >
                Active Model
              </label>
              <select
                id="gemini-model-select"
                value={usingCustomModel ? '__custom__' : settings.geminiModel}
                onChange={(e) => handleModelSelectChange(e.target.value)}
                className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] focus:outline-none focus:border-amber-500/60"
              >
                {GEMINI_MODEL_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label} ({opt.id})
                  </option>
                ))}
                <option value="__custom__">Custom model ID...</option>
              </select>
            </div>

            {!usingCustomModel && (
              <p className="text-xs text-[#7D8596]">
                {GEMINI_MODEL_OPTIONS.find((m) => m.id === settings.geminiModel)?.note}
              </p>
            )}

            {usingCustomModel && (
              <form onSubmit={handleSaveCustomModel} className="flex items-center gap-2">
                <input
                  type="text"
                  value={customModelInput}
                  onChange={(e) => setCustomModelInput(e.target.value)}
                  placeholder="e.g., gemini-4-hydrogen"
                  aria-label="Custom Gemini model ID"
                  className="flex-1 min-w-0 min-h-[46px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                />
                <button
                  type="submit"
                  disabled={!customModelInput.trim()}
                  className="min-h-[46px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold disabled:opacity-50 whitespace-nowrap"
                >
                  Apply
                </button>
              </form>
            )}

            {modelSavedNotice && (
              <p className="text-xs text-emerald-400 flex items-center gap-1.5">
                <CheckCircle2 size={14} />
                Saved model: <span className="font-mono">{settings.geminiModel}</span>
              </p>
            )}
          </div>
        </section>

        {/* AI Item Creation Custom Instructions */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
                <Sparkles size={20} />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#F3F5F8]">
                  AI Item Creation Instructions
                </h3>
                <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                  Optional guidance passed to Gemini when auto-populating Item Name, Description,
                  and Tags from a photo.
                </p>
              </div>
            </div>

            {itemInstructionsInput.trim().length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setItemInstructionsInput('');
                  handleSaveItemInstructions('');
                }}
                className="min-h-[36px] px-2 text-xs font-medium text-[#9AA2B1] hover:text-amber-300 whitespace-nowrap shrink-0"
              >
                Clear
              </button>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <label
                htmlFor="item-creation-instructions"
                className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
              >
                Custom Instructions
              </label>
              <textarea
                id="item-creation-instructions"
                rows={3}
                maxLength={2000}
                value={itemInstructionsInput}
                onChange={(e) => setItemInstructionsInput(e.target.value)}
                onBlur={() => handleSaveItemInstructions()}
                placeholder="e.g., Always include brand and model in the name, mention color and visible condition in the description, and prefer Canadian/metric units."
                className="w-full p-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60 resize-y"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                {instructionsSavedNotice ? (
                  <p className="text-xs text-emerald-400 flex items-center gap-1.5">
                    <CheckCircle2 size={14} />
                    Custom instructions saved
                  </p>
                ) : (
                  <p className="text-xs text-[#7D8596]">
                    {itemInstructionsInput.trim()
                      ? 'Sent automatically when identifying item photos.'
                      : 'Leave blank to use default identification style.'}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleSaveItemInstructions()}
                disabled={
                  itemInstructionsInput.trim() ===
                  (settings.itemCreationInstructions || '').trim()
                }
                className="min-h-[40px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-xs font-semibold disabled:opacity-45 whitespace-nowrap shrink-0 transition-colors"
              >
                Save
              </button>
            </div>
          </div>
        </section>

        {/* AI Assistant Custom Instructions */}
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
                <MessageSquare size={20} />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#F3F5F8]">
                  AI Assistant Instructions
                </h3>
                <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                  Optional guidance passed to Gemini to shape how the Voice &amp; Text Assistant
                  responds to your prompts.
                </p>
              </div>
            </div>

            {assistantInstructionsInput.trim().length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setAssistantInstructionsInput('');
                  handleSaveAssistantInstructions('');
                }}
                className="min-h-[36px] px-2 text-xs font-medium text-[#9AA2B1] hover:text-amber-300 whitespace-nowrap shrink-0"
              >
                Clear
              </button>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <label
                htmlFor="assistant-instructions"
                className="block text-xs font-medium text-[#9AA2B1] mb-1.5"
              >
                Custom Instructions
              </label>
              <textarea
                id="assistant-instructions"
                rows={3}
                maxLength={2000}
                value={assistantInstructionsInput}
                onChange={(e) => setAssistantInstructionsInput(e.target.value)}
                onBlur={() => handleSaveAssistantInstructions()}
                placeholder="e.g., Always mention the full tote/shelf path and item quantity, keep answers extra brief and casual, or answer in French."
                className="w-full p-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60 resize-y"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                {assistantInstructionsSavedNotice ? (
                  <p className="text-xs text-emerald-400 flex items-center gap-1.5">
                    <CheckCircle2 size={14} />
                    Assistant instructions saved
                  </p>
                ) : (
                  <p className="text-xs text-[#7D8596]">
                    {assistantInstructionsInput.trim()
                      ? 'Sent automatically to both Gemini Live and Text Assistant.'
                      : 'Leave blank to use default assistant response style.'}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleSaveAssistantInstructions()}
                disabled={
                  assistantInstructionsInput.trim() ===
                  (settings.assistantInstructions || '').trim()
                }
                className="min-h-[40px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-xs font-semibold disabled:opacity-45 whitespace-nowrap shrink-0 transition-colors"
              >
                Save
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
