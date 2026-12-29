import { registerSW } from 'virtual:pwa-register';

export const SW_RELOAD_GUARD_KEY = 'lumina.swReloadGuard';

let updateSW: ((reloadPage?: boolean) => Promise<void>) | null = null;
let needRefresh = false;
const listeners = new Set<(value: boolean) => void>();

export function initServiceWorker() {
  updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      needRefresh = true;
      listeners.forEach((listener) => listener(true));
    },
    onOfflineReady() {},
  });
}

export function subscribeToUpdate(listener: (value: boolean) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isUpdateReady() {
  return needRefresh;
}

export function clearReloadGuard() {
  try {
    sessionStorage.removeItem(SW_RELOAD_GUARD_KEY);
  } catch {
    // sessionStorage was unavailable
  }
}

/**
 * Sends SKIP_WAITING to the waiting Service Worker and reloads the page once.
 * A sessionStorage flag blocks a second reload, so a stuck update cannot loop.
 */
export async function applyUpdateOnce() {
  if (!updateSW) return false;
  try {
    if (sessionStorage.getItem(SW_RELOAD_GUARD_KEY) === '1') {
      return false;
    }
    sessionStorage.setItem(SW_RELOAD_GUARD_KEY, '1');
  } catch {
    // sessionStorage was unavailable: still reload, but only from this click
  }
  await updateSW(true);
  return true;
}
