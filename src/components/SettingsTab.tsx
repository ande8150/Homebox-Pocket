import { useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Info,
  Layers,
  Loader2,
  LogIn,
  LogOut,
  Mic,
  PlugZap,
  Printer,
  Smartphone,
  Sparkles,
  Upload,
} from 'lucide-react';
import type {
  HomeboxSettings,
  HomeboxUserSelf,
  ImageResizePreset,
} from '../types/homebox';
import {
  buildSettingsBackup,
  DEFAULT_LIVE_VOICE,
  DEFAULT_SERVER_URL,
  GEMINI_MODEL_OPTIONS,
  NIIMBOT_MODEL_OPTIONS,
  parseAndRestoreSettingsBackup,
  resolveLabelDimensionsMm,
} from '../lib/storage';
import {
  clearImageCache,
  loginHomebox,
  testHomeboxConnection,
} from '../lib/homeboxApi';
import { IMAGE_RESIZE_PRESET_INFO } from '../lib/imageResize';
import { APP_RELEASES, APP_VERSION, LATEST_RELEASE } from '../lib/appVersion';
import { usePWAInstall } from '../hooks/usePWA';
import { usePrinterState } from '../lib/niimbotPrinter';

interface SettingsTabProps {
  settings: HomeboxSettings;
  entityTypeCount: number;
  onSaveSettings: (next: HomeboxSettings) => void;
  onOpenEntityTypes: () => void;
  onOpenAISettings: () => void;
  onOpenPrinterSettings: () => void;
  onOpenInventoryReport: () => void;
  onOpenVoice: () => void;
}

const RESIZE_ORDER: ImageResizePreset[] = ['small', 'medium', 'large', 'original'];

export function SettingsTab({
  settings,
  entityTypeCount,
  onSaveSettings,
  onOpenEntityTypes,
  onOpenAISettings,
  onOpenPrinterSettings,
  onOpenInventoryReport,
  onOpenVoice,
}: SettingsTabProps) {
  const [serverUrl, setServerUrl] = useState(settings.serverUrl || DEFAULT_SERVER_URL);
  const [username, setUsername] = useState(settings.user?.email || '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [showReauthForm, setShowReauthForm] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<
    | { status: 'success'; user: HomeboxUserSelf }
    | { status: 'error'; message: string }
    | null
  >(null);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [showPreviousVersions, setShowPreviousVersions] = useState(false);

  // Settings backup & restore state
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const [includeSessionInExport, setIncludeSessionInExport] = useState(false);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [importingBackup, setImportingBackup] = useState(false);

  const isSignedIn = Boolean(settings.apiToken.trim());
  const printerState = usePrinterState();
  const activeModelLabel =
    GEMINI_MODEL_OPTIONS.find((m) => m.id === settings.geminiModel)?.label ||
    settings.geminiModel;
  const voiceSummaryLabel =
    settings.voiceEngine === 'live'
      ? `${
          settings.liveModel === 'gemini-live-duplex-1'
            ? 'Gemini Live Duplex 1'
            : 'Gemini Live 1'
        } (${settings.liveVoiceName || DEFAULT_LIVE_VOICE})`
      : 'Browser Speech';
  const printerModelLabel =
    NIIMBOT_MODEL_OPTIONS.find((m) => m.id === settings.printer.model)?.label.replace(
      /\s*\([^)]*\)\s*$/,
      ''
    ) || 'Niimbot B1';
  const labelDims = resolveLabelDimensionsMm(settings.printer);
  const printerConnectionLabel =
    printerState.connectionState === 'connected'
      ? `Connected (${printerState.deviceName || 'BLE'})`
      : 'Not connected';

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverUrl.trim() || !username.trim() || !password) {
      setAuthError('Enter your Server URL, username/email, and password.');
      return;
    }

    setSigningIn(true);
    setAuthError(null);
    setTestResult(null);

    try {
      const cleanedUrl = serverUrl
        .trim()
        .replace(/\/api\/v1\/?$/i, '')
        .replace(/\/+$/, '');
      const result = await loginHomebox(cleanedUrl, username.trim(), password);
      clearImageCache();
      setPassword('');
      setShowReauthForm(false);
      onSaveSettings({
        ...settings,
        serverUrl: cleanedUrl,
        apiToken: result.token,
        tokenExpiresAt: result.expiresAt,
        user: result.user,
      });
      if (result.user) {
        setTestResult({ status: 'success', user: result.user });
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = () => {
    clearImageCache();
    setPassword('');
    setTestResult(null);
    setAuthError(null);
    setShowReauthForm(false);
    onSaveSettings({
      ...settings,
      apiToken: '',
      tokenExpiresAt: undefined,
      user: null,
    });
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const user = await testHomeboxConnection(settings);
      onSaveSettings({ ...settings, user });
      setTestResult({ status: 'success', user });
    } catch (err) {
      setTestResult({
        status: 'error',
        message: err instanceof Error ? err.message : 'Connection failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleResizePresetChange = (preset: ImageResizePreset) => {
    onSaveSettings({
      ...settings,
      imageResizePreset: preset,
    });
  };

  const handleExportSettings = () => {
    setBackupError(null);
    setBackupNotice(null);
    try {
      const payload = buildSettingsBackup(settings, {
        includeSession: includeSessionInExport,
        appVersion: APP_VERSION,
      });
      const json = JSON.stringify(payload, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
      const a = document.createElement('a');
      a.href = url;
      a.download = `homebox-pocket-settings-${timestamp}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBackupNotice(
        payload.includesSession
          ? 'Settings backup downloaded (includes active sign-in session).'
          : 'Settings backup downloaded.'
      );
    } catch (err) {
      setBackupError(
        err instanceof Error ? err.message : 'Unable to export settings backup.'
      );
    }
  };

  const handleImportSettingsFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportingBackup(true);
    setBackupError(null);
    setBackupNotice(null);
    try {
      const text = await file.text();
      const restored = parseAndRestoreSettingsBackup(text, settings);
      if (
        restored.settings.serverUrl !== settings.serverUrl ||
        restored.settings.apiToken !== settings.apiToken
      ) {
        clearImageCache();
      }
      onSaveSettings(restored.settings);

      // Keep local editable fields in sync immediately
      setServerUrl(restored.settings.serverUrl || DEFAULT_SERVER_URL);
      if (restored.settings.user?.email) {
        setUsername(restored.settings.user.email);
      }
      setShowReauthForm(false);
      setTestResult(null);
      setAuthError(null);

      const restoredParts: string[] = [...restored.restoredSections];
      if (restored.restoredSession) {
        restoredParts.push('active sign-in session');
      }
      if (restored.restoredPreferences.length > 0) {
        restoredParts.push(...restored.restoredPreferences);
      }
      const summary =
        restoredParts.length > 0 ? restoredParts.join(', ') : 'settings';
      setBackupNotice(
        `Restored ${summary}.${
          !restored.settings.apiToken ? ' Sign in above to connect to Homebox.' : ''
        }`
      );
    } catch (err) {
      setBackupError(
        err instanceof Error ? err.message : 'Unable to import settings backup.'
      );
    } finally {
      setImportingBackup(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto space-y-5">
      {/* Authentication Card */}
      <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="text-lg font-bold text-[#F3F5F8]">Homebox Account</h2>
          <p className="mt-1 text-sm text-[#8E96A4]">
            Sign in with your Homebox username and password. Your password is never stored—only
            Homebox&apos;s session token is kept to keep you logged in.
          </p>
        </div>

        {isSignedIn && !showReauthForm ? (
          <div className="space-y-4">
            <div className="rounded-2xl bg-[#0B0D10] border border-white/[0.08] p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-emerald-400 flex items-center gap-1.5">
                  <CheckCircle2 size={14} />
                  Signed In
                </span>
                <span className="text-xs font-mono text-[#7D8596] truncate">
                  {settings.serverUrl}
                </span>
              </div>
              <p className="text-base font-semibold text-[#F3F5F8] truncate">
                {settings.user?.name || settings.user?.email || 'Authenticated Session'}
              </p>
              {(settings.user?.email || settings.user?.groupName) && (
                <p className="text-xs text-[#8E96A4] truncate">
                  {[settings.user?.email, settings.user?.groupName].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={handleTestConnection}
                disabled={testing}
                className="min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60 transition-colors"
              >
                {testing ? <Loader2 size={17} className="animate-spin" /> : <PlugZap size={17} />}
                {testing ? 'Testing...' : 'Test Connection'}
              </button>

              <button
                type="button"
                onClick={handleSignOut}
                className="min-h-[48px] rounded-xl bg-[#1C2028] hover:bg-rose-500/15 border border-white/[0.09] hover:border-rose-500/40 text-[#E5E9F0] hover:text-rose-200 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <LogOut size={17} />
                Sign Out
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowReauthForm(true)}
              className="text-xs font-medium text-[#9AA2B1] hover:text-amber-300 underline underline-offset-2"
            >
              Change server URL or switch account
            </button>
          </div>
        ) : (
          <form onSubmit={handleSignIn} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                Homebox Server URL
              </label>
              <input
                type="url"
                required
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder={DEFAULT_SERVER_URL}
                className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] font-mono text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">
                Username or Email
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="you@example.com"
                className="w-full min-h-[48px] px-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9AA2B1] mb-1.5">Password</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your Homebox password"
                  className="w-full min-h-[48px] pl-3.5 pr-12 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-sm text-[#F3F5F8] placeholder:text-[#5E6676] focus:outline-none focus:border-amber-500/60"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] flex items-center justify-center text-[#8E96A4] hover:text-white"
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            {authError && (
              <div className="rounded-2xl bg-rose-500/15 border border-rose-500/35 p-3.5 flex items-start gap-2.5 text-xs text-rose-200">
                <AlertCircle size={17} className="text-rose-400 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}

            <div className="flex gap-3 pt-1">
              {isSignedIn && (
                <button
                  type="button"
                  onClick={() => {
                    setShowReauthForm(false);
                    setAuthError(null);
                  }}
                  className="min-h-[48px] px-4 rounded-xl bg-[#1C2028] text-sm font-medium text-[#E5E9F0]"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={signingIn}
                className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60 transition-colors"
              >
                {signingIn ? <Loader2 size={17} className="animate-spin" /> : <LogIn size={17} />}
                {signingIn ? 'Signing In...' : 'Sign In'}
              </button>
            </div>
          </form>
        )}

        {testResult?.status === 'success' && (
          <div className="rounded-2xl bg-emerald-500/15 border border-emerald-500/35 p-4 flex items-start gap-3">
            <CheckCircle2 size={20} className="text-emerald-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-emerald-300">Connected to Homebox</p>
              <p className="mt-0.5 text-xs text-emerald-200/85 truncate">
                {[testResult.user.name, testResult.user.email, testResult.user.groupName]
                  .filter(Boolean)
                  .join(' · ') || 'Session verified'}
              </p>
            </div>
          </div>
        )}

        {testResult?.status === 'error' && (
          <div className="rounded-2xl bg-rose-500/15 border border-rose-500/35 p-4 flex items-start gap-3">
            <AlertCircle size={20} className="text-rose-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-rose-300">Connection failed</p>
              <p className="mt-0.5 text-xs text-rose-200/90 break-words">{testResult.message}</p>
            </div>
          </div>
        )}
      </section>

      {/* Entity Types Management */}
      {isSignedIn && (
        <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
              <Layers size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#F3F5F8]">Entity Types</h3>
              <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
                View, create, edit, and delete item and location entity types on your Homebox
                server.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenEntityTypes}
            className="w-full min-h-[54px] px-4 py-3 rounded-2xl bg-[#0B0D10] hover:bg-[#191D26] border border-white/[0.08] hover:border-amber-500/40 flex items-center justify-between gap-3 text-left transition-colors"
          >
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[#F3F5F8]">Manage Entity Types</div>
              <div className="text-xs text-[#8E96A4] mt-0.5">
                {entityTypeCount > 0
                  ? `${entityTypeCount} ${entityTypeCount === 1 ? 'type' : 'types'} configured`
                  : 'Open entity types manager'}
              </div>
            </div>
            <ChevronRight size={18} className="text-[#8E96A4] shrink-0" />
          </button>
        </section>
      )}

      {/* Image Upload Resize Preference */}
      <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
            <ImageIcon size={20} />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-[#F3F5F8]">Image Upload Size</h3>
            <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
              Automatically resize photos attached to new or existing items before uploading to
              Homebox.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {RESIZE_ORDER.map((preset) => {
            const info = IMAGE_RESIZE_PRESET_INFO[preset];
            const active = settings.imageResizePreset === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => handleResizePresetChange(preset)}
                className={`min-h-[58px] px-3 py-2 rounded-xl border text-left transition-colors ${
                  active
                    ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                    : 'bg-[#0B0D10] border-white/[0.08] text-[#CBD2DF] hover:border-white/20'
                }`}
              >
                <div className="text-sm font-semibold whitespace-nowrap">{info.label}</div>
                <div className="text-[11px] font-mono text-[#8E96A4] whitespace-nowrap mt-0.5">
                  {info.detail}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* AI & Voice Settings Sub-Page Entry */}
      <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
            <Sparkles size={20} />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-[#F3F5F8]">AI &amp; Voice</h3>
            <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
              Configure Voice &amp; Audio, Gemini model selection, and custom AI instructions for
              item creation and the assistant.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenAISettings}
          className="w-full min-h-[54px] px-4 py-3 rounded-2xl bg-[#0B0D10] hover:bg-[#191D26] border border-white/[0.08] hover:border-amber-500/40 flex items-center justify-between gap-3 text-left transition-colors"
        >
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#F3F5F8]">AI &amp; Voice Settings</div>
            <div className="text-xs text-[#8E96A4] mt-0.5 truncate">
              {voiceSummaryLabel} · {activeModelLabel}
            </div>
          </div>
          <ChevronRight size={18} className="text-[#8E96A4] shrink-0" />
        </button>
      </section>

      {/* Printer & Label Settings Sub-Page Entry */}
      <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
            <Printer size={20} />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-[#F3F5F8]">Printer &amp; Labels</h3>
            <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
              Pair a Bluetooth LE label maker, choose label size and layout, customize fields,
              and set default copy counts.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenPrinterSettings}
          className="w-full min-h-[54px] px-4 py-3 rounded-2xl bg-[#0B0D10] hover:bg-[#191D26] border border-white/[0.08] hover:border-amber-500/40 flex items-center justify-between gap-3 text-left transition-colors"
        >
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#F3F5F8]">
              Printer &amp; Label Settings
            </div>
            <div className="text-xs text-[#8E96A4] mt-0.5 truncate">
              {printerModelLabel} · {labelDims.widthMm} × {labelDims.heightMm} mm ·{' '}
              <span
                className={
                  printerState.connectionState === 'connected'
                    ? 'text-emerald-400 font-medium'
                    : ''
                }
              >
                {printerConnectionLabel}
              </span>
            </div>
          </div>
          <ChevronRight size={18} className="text-[#8E96A4] shrink-0" />
        </button>
      </section>

      {/* Inventory Report Generator */}
      <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-3">
        <button
          type="button"
          onClick={onOpenInventoryReport}
          className="w-full min-h-[56px] flex items-center gap-3.5 text-left group"
        >
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
            <FileText size={20} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-base font-bold text-[#F3F5F8] group-hover:text-amber-300 transition-colors">
              Inventory Report Generator
            </div>
            <div className="text-xs text-[#8E96A4] mt-0.5 truncate">
              {isSignedIn
                ? 'Export full CSV spreadsheets or card-based PDF catalogs with photos'
                : 'Sign in to Homebox to filter and export inventory reports'}
            </div>
          </div>
          <ChevronRight size={18} className="text-[#8E96A4] shrink-0" />
        </button>
      </section>

      {/* Backup & Restore Settings */}
      <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
            <Archive size={20} />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-[#F3F5F8]">Backup &amp; Restore Settings</h3>
            <p className="mt-0.5 text-xs text-[#8E96A4] leading-relaxed">
              Export your server URL, image upload size, AI &amp; voice settings, printer &amp;
              label settings, and app preferences to a JSON file to restore after an app reset or
              on a new device.
            </p>
          </div>
        </div>

        {isSignedIn && (
          <label className="flex items-start gap-3 rounded-2xl bg-[#0B0D10] border border-white/[0.07] p-3.5 cursor-pointer">
            <input
              type="checkbox"
              checked={includeSessionInExport}
              onChange={(e) => setIncludeSessionInExport(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded accent-amber-500 shrink-0"
            />
            <span className="min-w-0">
              <span className="block text-xs font-medium text-[#E5E9F0]">
                Include active Homebox sign-in session in export
              </span>
              <span className="block mt-0.5 text-[11px] text-[#7D8596] leading-relaxed">
                Off by default so the backup file is safer to store. Enable only if you want to
                transfer your active login token directly to another device.
              </span>
            </span>
          </label>
        )}

        <input
          ref={importFileInputRef}
          type="file"
          accept=".json,application/json"
          onChange={handleImportSettingsFile}
          className="hidden"
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={handleExportSettings}
            className="min-h-[46px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
          >
            <Download size={16} />
            <span>Export Settings</span>
          </button>

          <button
            type="button"
            onClick={() => importFileInputRef.current?.click()}
            disabled={importingBackup}
            className="min-h-[46px] px-4 rounded-xl bg-[#1C2028] hover:bg-[#252B36] border border-white/[0.09] text-[#F3F5F8] text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-60 transition-colors"
          >
            {importingBackup ? (
              <Loader2 size={16} className="animate-spin text-amber-400" />
            ) : (
              <Upload size={16} className="text-amber-400" />
            )}
            <span>{importingBackup ? 'Importing...' : 'Import Settings'}</span>
          </button>
        </div>

        {backupNotice && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 flex items-start gap-2 text-xs text-emerald-300">
            <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
            <span>{backupNotice}</span>
          </div>
        )}

        {backupError && (
          <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 p-3 flex items-start gap-2 text-xs text-rose-200">
            <AlertCircle size={15} className="text-rose-400 shrink-0 mt-0.5" />
            <span>{backupError}</span>
          </div>
        )}
      </section>

      {/* PWA Install Card */}
      <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
            <Smartphone size={20} />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-base font-bold text-[#F3F5F8]">Install Mobile App</h3>
            <p className="mt-1 text-xs text-[#8E96A4] leading-relaxed">
              {isInstalled
                ? 'Homebox Pocket is running in standalone app mode on this device.'
                : 'Install Homebox Pocket to your home screen for full-screen standalone access.'}
            </p>

            {!isInstalled && isInstallable && (
              <button
                type="button"
                onClick={install}
                className="mt-3.5 min-h-[44px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold inline-flex items-center gap-2 transition-colors"
              >
                <Download size={16} />
                Install App
              </button>
            )}

            {!isInstalled && !isInstallable && isIOS && (
              <button
                type="button"
                onClick={() => setShowIOSGuide((v) => !v)}
                className="mt-3.5 min-h-[44px] px-4 rounded-xl bg-[#1C2028] border border-white/[0.09] text-sm font-medium text-[#F3F5F8]"
              >
                {showIOSGuide ? 'Hide iOS instructions' : 'Install on iPhone / iPad'}
              </button>
            )}

            {!isInstalled && !isInstallable && !isIOS && (
              <p className="mt-2.5 text-xs text-[#9AA2B1]">
                Open your browser menu and select <strong>Install app</strong> or{' '}
                <strong>Add to Home screen</strong>.
              </p>
            )}

            {showIOSGuide && (
              <div className="mt-3 rounded-xl bg-[#0B0D10] border border-white/[0.08] p-3.5 text-xs text-[#CBD2DF] space-y-1.5">
                <p>1. Tap the Share button in Safari.</p>
                <p>2. Scroll down and tap Add to Home Screen.</p>
                <p>3. Tap Add to launch Homebox Pocket full-screen.</p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* App Version & Release Notes */}
      <section className="rounded-3xl bg-[#14171D] border border-white/[0.08] p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-400 shrink-0">
              <Info size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#F3F5F8]">App Version</h3>
              <p className="mt-0.5 text-xs text-[#8E96A4]">
                Homebox Pocket{' '}
                <span className="font-mono text-[#E5E9F0]">v{APP_VERSION}</span>
                {LATEST_RELEASE.date ? ` · ${LATEST_RELEASE.date}` : ''}
              </p>
            </div>
          </div>
          <span className="font-mono text-xs font-semibold text-amber-400 shrink-0 pt-0.5">
            v{APP_VERSION}
          </span>
        </div>

        <div className="rounded-2xl bg-[#0B0D10] border border-white/[0.08] p-4 space-y-2.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#9AA2B1]">
            What&apos;s new in v{LATEST_RELEASE.version}
          </p>
          <ul className="space-y-1.5 text-xs text-[#CBD2DF] leading-relaxed">
            {LATEST_RELEASE.changes.map((item, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span className="text-amber-400 mt-0.5 shrink-0">•</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        {APP_RELEASES.length > 1 && (
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setShowPreviousVersions((v) => !v)}
              className="min-h-[36px] text-xs font-medium text-[#9AA2B1] hover:text-amber-300 inline-flex items-center gap-1.5 transition-colors"
            >
              {showPreviousVersions ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              {showPreviousVersions ? 'Hide previous versions' : 'View previous versions'}
            </button>

            {showPreviousVersions && (
              <div className="space-y-2.5">
                {APP_RELEASES.slice(1).map((release) => (
                  <div
                    key={release.version}
                    className="rounded-2xl bg-[#0B0D10]/70 border border-white/[0.06] p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-[#E5E9F0]">
                        v{release.version}
                      </span>
                      <span className="text-[11px] text-[#7D8596]">{release.date}</span>
                    </div>
                    <ul className="space-y-1 text-xs text-[#9AA2B1] leading-relaxed">
                      {release.changes.map((change, idx) => (
                        <li key={idx} className="flex items-start gap-2">
                          <span className="text-[#6E7787] mt-0.5 shrink-0">•</span>
                          <span>{change}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Bottom Voice Shortcut on Settings when signed in */}
      {isSignedIn && (
        <div className="fixed bottom-[calc(72px+env(safe-area-inset-bottom))] right-4 z-30">
          <button
            type="button"
            onClick={onOpenVoice}
            aria-label="Open Voice Assistant"
            className="w-13 h-13 rounded-2xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] shadow-xl shadow-amber-500/25 flex items-center justify-center transition-transform active:scale-95"
          >
            <Mic size={22} />
          </button>
        </div>
      )}
    </div>
  );
}
