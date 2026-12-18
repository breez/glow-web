import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { native, appListeners } = vi.hoisted(() => ({
  native: { value: false },
  appListeners: [] as Array<(state: { isActive: boolean }) => void>,
}));

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>();
  return {
    ...actual,
    Capacitor: { ...actual.Capacitor, isNativePlatform: () => native.value },
  };
});

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn((_event: string, cb: (state: { isActive: boolean }) => void) => {
      appListeners.push(cb);
      return Promise.resolve({ remove: vi.fn() });
    }),
  },
}));

import { logger } from './logger';
import { startLifecycleLogging, stopLifecycleLoggingForTests } from './lifecycleLogging';

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

const messages = () => logger.getLogs().map(e => e.message);

describe('lifecycleLogging', () => {
  beforeEach(() => {
    logger.clear();
    native.value = false;
    appListeners.length = 0;
    vi.useFakeTimers();
  });

  afterEach(() => {
    stopLifecycleLoggingForTests();
    vi.useRealTimers();
  });

  it('logs hidden and visible with how long the app was hidden', () => {
    startLifecycleLogging();
    setVisibility('hidden');
    vi.advanceTimersByTime(4000);
    setVisibility('visible');

    const visible = logger.getLogs().find(e => e.message === 'App visible');
    expect(messages()).toEqual(expect.arrayContaining(['App hidden', 'App visible']));
    expect(visible?.context).toEqual({ hiddenForMs: 4000 });
  });

  it('logs a back/forward cache restore but not a first load', () => {
    startLifecycleLogging();
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));

    expect(messages().filter(m => m === 'Page restored from cache')).toHaveLength(1);
  });

  it('logs browser connectivity on the web', () => {
    startLifecycleLogging();
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));

    expect(messages()).toEqual(expect.arrayContaining(['Browser offline', 'Browser online']));
    expect(appListeners).toHaveLength(0);
  });

  it('logs app state on native and leaves connectivity to the OS signal', () => {
    native.value = true;
    startLifecycleLogging();
    appListeners.forEach(cb => cb({ isActive: false }));
    appListeners.forEach(cb => cb({ isActive: true }));
    window.dispatchEvent(new Event('offline'));

    expect(messages()).toEqual(expect.arrayContaining(['App inactive', 'App active']));
    expect(messages()).not.toContain('Browser offline');
  });

  it('registers listeners once', () => {
    startLifecycleLogging();
    startLifecycleLogging();
    setVisibility('hidden');

    expect(messages().filter(m => m === 'App hidden')).toHaveLength(1);
  });
});
