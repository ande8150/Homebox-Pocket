import { useEffect, useRef } from 'react';

interface HistoryGuardState {
  __hbPocket: true;
  sentinel?: boolean;
  guard?: boolean;
  seq?: number;
}

interface RegisteredBackHandler {
  id: number;
  handler: () => void;
}

const SENTINEL_STATE: HistoryGuardState = { __hbPocket: true, sentinel: true };

let nextHandlerId = 1;
let historySeq = 1;
let hasUserActivatedGuard = false;
const overlayHandlers: RegisteredBackHandler[] = [];

function isSentinelOrForeignState(state: unknown): boolean {
  if (!state || typeof state !== 'object') return true;
  const s = state as Partial<HistoryGuardState>;
  return !s.__hbPocket || Boolean(s.sentinel);
}

/**
 * Push a guard entry above the sentinel so browser/OS swipe-back always
 * fires popstate inside the app instead of exiting.
 */
export function pushNavigationHistoryEntry(): void {
  if (typeof window === 'undefined' || !window.history?.pushState) return;
  try {
    historySeq += 1;
    const state: HistoryGuardState = {
      __hbPocket: true,
      guard: true,
      seq: historySeq,
    };
    window.history.pushState(state, '', window.location.href);
  } catch {
    // Ignore history quota / sandbox restrictions
  }
}

/**
 * Initialize the root History API sentinel + popstate listener so swiping back
 * walks backwards through overlays/views to the main Inventory screen and never
 * exits the app.
 */
export function initBackNavigationGuard(onAppBack: () => void): () => void {
  if (typeof window === 'undefined' || !window.history?.replaceState) {
    return () => {};
  }

  // Seed [sentinel, guard] so even an immediate swipe-back lands on sentinel
  // rather than closing the PWA or leaving the page.
  try {
    window.history.replaceState(SENTINEL_STATE, '', window.location.href);
    pushNavigationHistoryEntry();
  } catch {
    // Ignore restricted history environments
  }

  // Ensure a user-activated guard entry is pushed on the first interaction so
  // mobile Chrome's History Manipulation Intervention never skips our guard.
  const ensureActivatedGuard = () => {
    if (!hasUserActivatedGuard) {
      hasUserActivatedGuard = true;
      pushNavigationHistoryEntry();
      return;
    }
    if (isSentinelOrForeignState(window.history.state)) {
      pushNavigationHistoryEntry();
    }
  };

  const handlePopState = (event: PopStateEvent) => {
    // Always keep at least one guard entry above the sentinel so subsequent
    // swipe-backs never exit the app.
    if (isSentinelOrForeignState(event.state)) {
      pushNavigationHistoryEntry();
    }

    // 1. Close the topmost open overlay / modal / lightbox / drawer first.
    if (overlayHandlers.length > 0) {
      const top = overlayHandlers[overlayHandlers.length - 1];
      top.handler();
      return;
    }

    // 2. Otherwise delegate to the app's main navigation stack (down to Inventory).
    onAppBack();
  };

  window.addEventListener('popstate', handlePopState);
  window.addEventListener('pointerdown', ensureActivatedGuard, {
    capture: true,
    passive: true,
  });
  window.addEventListener('keydown', ensureActivatedGuard, {
    capture: true,
    passive: true,
  });

  return () => {
    window.removeEventListener('popstate', handlePopState);
    window.removeEventListener('pointerdown', ensureActivatedGuard, true);
    window.removeEventListener('keydown', ensureActivatedGuard, true);
  };
}

/**
 * Register a LIFO swipe-back handler while an overlay, modal, drawer, or
 * selection mode is open.
 */
export function useBackHandler(active: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active) return;

    const id = nextHandlerId++;
    overlayHandlers.push({
      id,
      handler: () => onBackRef.current(),
    });
    pushNavigationHistoryEntry();

    return () => {
      const idx = overlayHandlers.findIndex((entry) => entry.id === id);
      if (idx !== -1) {
        overlayHandlers.splice(idx, 1);
      }
    };
  }, [active]);
}
