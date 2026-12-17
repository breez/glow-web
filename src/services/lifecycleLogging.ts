import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { logger, LogCategory } from './logger';

/**
 * Logs when the app goes to the background and comes back, so a shared log
 * shows whether a failed request overlapped with the app being hidden or
 * suspended. On iOS, `appStateChange` also fires when the app only loses
 * focus (Control Center, a system sheet), which `visibilitychange` misses.
 */

let started = false;
let hiddenAt: number | null = null;

function onVisibilityChange(): void {
  const state = document.visibilityState;
  if (state === 'hidden') {
    hiddenAt = Date.now();
    logger.info(LogCategory.SESSION, 'App hidden');
    return;
  }
  const hiddenForMs = hiddenAt === null ? undefined : Date.now() - hiddenAt;
  hiddenAt = null;
  logger.info(LogCategory.SESSION, 'App visible', { hiddenForMs });
}

function onPageHide(event: PageTransitionEvent): void {
  logger.info(LogCategory.SESSION, 'Page hidden', { persisted: event.persisted });
}

function onPageShow(event: PageTransitionEvent): void {
  // Only a restore from the back/forward cache is news; the first load
  // is already covered by the session header.
  if (!event.persisted) return;
  logger.info(LogCategory.SESSION, 'Page restored from cache');
}

function onOnline(): void {
  logger.info(LogCategory.NETWORK, 'Browser online');
}

function onOffline(): void {
  logger.info(LogCategory.NETWORK, 'Browser offline');
}

/** Start logging app lifecycle changes. Safe to call more than once. */
export function startLifecycleLogging(): void {
  if (started || typeof document === 'undefined') return;
  started = true;

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);

  if (Capacitor.isNativePlatform()) {
    // Native connectivity is logged by useNetworkStatus from the OS signal.
    void App.addListener('appStateChange', ({ isActive }) => {
      logger.info(LogCategory.SESSION, isActive ? 'App active' : 'App inactive');
    }).catch(() => {
      /* listener unsupported on this host, ignore */
    });
  } else {
    // In a browser, these are the only connectivity signal we have.
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
  }
}

/** Test helper: remove listeners and reset state. */
export function stopLifecycleLoggingForTests(): void {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener('pagehide', onPageHide);
  window.removeEventListener('pageshow', onPageShow);
  window.removeEventListener('online', onOnline);
  window.removeEventListener('offline', onOffline);
  started = false;
  hiddenAt = null;
}
