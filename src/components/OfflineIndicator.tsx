import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  Loader2,
  RefreshCw,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import type { HomeboxSettings } from '../types/homebox';
import { useOnlineStatus } from '../hooks/usePWA';
import { useBackHandler } from '../hooks/useBackNavigation';
import {
  removeOfflineOperation,
  subscribeOfflineQueue,
  syncOfflineQueue,
  type OfflineQueueStateSnapshot,
} from '../lib/offlineQueue';

interface OfflineIndicatorProps {
  settings: HomeboxSettings;
  onSynced: () => void;
}

export function OfflineIndicator({ settings, onSynced }: OfflineIndicatorProps) {
  const isOnline = useOnlineStatus();
  const [snapshot, setSnapshot] = useState<OfflineQueueStateSnapshot>({
    operations: [],
    syncing: false,
    lastSyncedCount: 0,
    lastSyncedAt: null,
  });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [syncedBannerText, setSyncedBannerText] = useState<string | null>(null);
  const onSyncedRef = useRef(onSynced);
  onSyncedRef.current = onSynced;
  const bannerTimerRef = useRef<number | null>(null);

  useBackHandler(drawerOpen, () => setDrawerOpen(false));

  useEffect(() => {
    return subscribeOfflineQueue((next) => {
      setSnapshot(next);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
      }
    };
  }, []);

  const runSync = useCallback(async () => {
    if (!settings.serverUrl.trim() || !settings.apiToken.trim()) return;
    const res = await syncOfflineQueue(settings);
    if (res.syncedCount > 0) {
      onSyncedRef.current();
      setSyncedBannerText(
        `Synced ${res.syncedCount} offline change${res.syncedCount === 1 ? '' : 's'}`
      );
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
      }
      bannerTimerRef.current = window.setTimeout(() => {
        setSyncedBannerText(null);
      }, 3200);
    }
  }, [settings]);

  // Auto-sync when connectivity returns, on mount while online, and when returning to the app
  useEffect(() => {
    if (!isOnline) return;
    if (!settings.serverUrl.trim() || !settings.apiToken.trim()) return;

    void runSync();

    const handleVisible = () => {
      if (document.visibilityState === 'visible') {
        void runSync();
      }
    };
    const handleOnline = () => {
      void runSync();
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisible);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, [isOnline, settings.serverUrl, settings.apiToken, runSync]);

  const pendingCount = snapshot.operations.length;
  const hasErrors = snapshot.operations.some((op) => Boolean(op.lastError));

  if (isOnline && pendingCount === 0 && !snapshot.syncing && !syncedBannerText && !drawerOpen) {
    return null;
  }

  return (
    <>
      {(!isOnline || pendingCount > 0 || snapshot.syncing || syncedBannerText) && (
        <div
          role="status"
          className="fixed top-14 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-24px)]"
        >
          {snapshot.syncing ? (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="px-3.5 py-2 rounded-xl bg-amber-500 text-[#0B0D10] text-xs font-semibold shadow-lg flex items-center gap-2 whitespace-nowrap"
            >
              <Loader2 size={14} className="animate-spin shrink-0" />
              <span>
                Syncing {pendingCount} change{pendingCount === 1 ? '' : 's'}...
              </span>
            </button>
          ) : !isOnline ? (
            <button
              type="button"
              onClick={() => {
                if (pendingCount > 0) setDrawerOpen(true);
              }}
              className="px-3.5 py-2 rounded-xl bg-amber-500 text-[#0B0D10] text-xs font-semibold shadow-lg flex items-center gap-2 whitespace-nowrap"
            >
              <WifiOff size={14} className="shrink-0" />
              <span>
                {pendingCount > 0
                  ? `Offline · ${pendingCount} queued`
                  : 'Offline — changes will queue for sync'}
              </span>
            </button>
          ) : pendingCount > 0 ? (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold shadow-lg flex items-center gap-2 whitespace-nowrap border ${
                hasErrors
                  ? 'bg-rose-500/95 border-rose-400/50 text-white'
                  : 'bg-[#181C24] border-amber-500/45 text-amber-200'
              }`}
            >
              {hasErrors ? (
                <AlertCircle size={14} className="shrink-0" />
              ) : (
                <CloudUpload size={14} className="text-amber-400 shrink-0" />
              )}
              <span>
                {pendingCount} pending change{pendingCount === 1 ? '' : 's'}
                {hasErrors ? ' (needs attention)' : ''}
              </span>
            </button>
          ) : syncedBannerText ? (
            <div className="px-3.5 py-2 rounded-xl bg-emerald-500/95 text-[#0B0D10] text-xs font-semibold shadow-lg flex items-center gap-2 whitespace-nowrap">
              <CheckCircle2 size={14} className="shrink-0" />
              <span>{syncedBannerText}</span>
            </div>
          ) : null}
        </div>
      )}

      {/* Pending Offline Queue Sheet */}
      {drawerOpen && (
        <div className="fixed inset-0 z-[55] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4">
          <div className="w-full sm:max-w-md max-h-[82vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[#14171D] border-t sm:border border-white/[0.1] shadow-2xl overflow-hidden">
            <div className="sm:hidden pt-3 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1.5 rounded-full bg-white/20" />
            </div>

            <div className="px-5 py-3.5 flex items-center justify-between border-b border-white/[0.07] shrink-0">
              <div className="flex items-center gap-2">
                <CloudUpload size={18} className="text-amber-400" />
                <h2 className="text-base font-bold text-[#F3F5F8]">
                  Offline Queue ({pendingCount})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close offline queue"
                className="min-w-[40px] min-h-[40px] -mr-2 rounded-xl flex items-center justify-center text-[#8E96A4] hover:text-white"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1 space-y-2.5">
              {snapshot.operations.length === 0 ? (
                <p className="py-8 text-center text-sm text-[#8E96A4]">
                  All changes have been synced to Homebox.
                </p>
              ) : (
                snapshot.operations.map((op) => (
                  <div
                    key={op.id}
                    className="rounded-xl bg-[#0B0D10] border border-white/[0.08] p-3 flex items-start justify-between gap-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-sm font-medium text-[#F3F5F8] break-words">
                        {op.label}
                      </p>
                      <p className="text-[11px] font-mono text-[#7D8596]">
                        Queued {new Date(op.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                      </p>
                      {op.lastError && (
                        <p className="text-xs text-rose-300 break-words">
                          {op.lastError}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={snapshot.syncing}
                      onClick={() => void removeOfflineOperation(op.id)}
                      aria-label={`Discard queued action ${op.label}`}
                      title="Discard queued change"
                      className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center text-[#7D8596] hover:text-rose-400 hover:bg-rose-500/10 shrink-0 disabled:opacity-40"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="p-4 pb-safe border-t border-white/[0.07] bg-[#0F1217] flex gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="flex-1 min-h-[46px] rounded-xl bg-[#1C2028] hover:bg-[#252B36] text-sm font-medium text-[#E5E9F0]"
              >
                Close
              </button>
              <button
                type="button"
                disabled={!isOnline || snapshot.syncing || pendingCount === 0}
                onClick={() => void runSync()}
                className="flex-2 min-h-[46px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#0B0D10] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {snapshot.syncing ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <RefreshCw size={15} />
                )}
                <span>
                  {!isOnline
                    ? 'Waiting for connection'
                    : snapshot.syncing
                      ? 'Syncing...'
                      : 'Sync Now'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
