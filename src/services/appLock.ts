/**
 * App-level lock (native only), the Misty Breez model: an opt-in 6-digit
 * PIN gates the UI, with biometrics as the preferred gate on top
 * (PIN stays the fallback). Deliberately app-level, not crypto binding:
 * the seed lives in the vault's device-only tier because a
 * biometric-bound seed could never be released by a PIN entry. Only a
 * salted PBKDF2 hash of the PIN is persisted; web is always unlocked.
 *
 * Storage: Preferences is the durable truth (survives WebView storage
 * eviction); localStorage mirrors the non-secret lock settings so the
 * lock decision can be made synchronously at first render and on
 * foreground-return, with no unlocked frame while a bridge read is in
 * flight. A lost mirror degrades to the async lock path, never to a
 * wrongly-accepted PIN.
 */

import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { bytesToHex, hexToBytes } from '../utils/hex';
import { logger, LogCategory } from './logger';
import i18n from 'i18next';

/** Salt + hash in ONE record: a two-key layout could be torn by a
 *  process kill between writes, leaving a PIN no input could match. */
const PIN_RECORD_KEY = 'glow.appLock.pin';
const AUTO_LOCK_KEY = 'glow.appLock.autoLockSeconds';
const BIOMETRIC_KEY = 'glow.appLock.biometricEnabled';
const PIN_ATTEMPTS_KEY = 'glow.appLock.pinAttempts';
/** localStorage mirrors for synchronous reads (booleans/numbers only,
 *  never the PIN record). */
const PIN_MIRROR_KEY = 'glow.appLock.pinEnabledMirror';
const AUTO_LOCK_MIRROR_KEY = 'glow.appLock.autoLockSecondsMirror';
const BIOMETRIC_MIRROR_KEY = 'glow.appLock.biometricEnabledMirror';

export const PIN_LENGTH = 6;

/** Misty parity: {0 = immediately, 30s, 2m (default), 5m, 10m, 30m, 1h}. */
export const AUTO_LOCK_OPTIONS_SECONDS = [0, 30, 120, 300, 600, 1800, 3600];
export const DEFAULT_AUTO_LOCK_SECONDS = 120;

/**
 * OWASP's current floor for PBKDF2-SHA256. The PIN keyspace is small
 * enough that this derivation cost is the only thing between a copied
 * record and the PIN, so it is sized for offline search, not for the
 * on-device backoff below. Measured well under a second on the oldest
 * supported devices; the pad is already busy-blocked while it runs.
 */
const PBKDF2_ITERATIONS = 600_000;
/** What records written before the raise used. Kept so an existing PIN
 *  still verifies; those records are re-derived on next success. */
const LEGACY_PBKDF2_ITERATIONS = 100_000;

/**
 * Consecutive failures to seconds of enforced wait, clamped to the last
 * entry. Five free tries, because a mistyped digit is the common case
 * and should cost nothing. From there the wait climbs to an hour, which
 * bounds entry to a couple of dozen tries a day.
 */
const PIN_BACKOFF_SECONDS = [0, 0, 0, 0, 0, 0, 30, 60, 300, 900, 3600];
const MAX_PIN_BACKOFF_MS = Math.max(...PIN_BACKOFF_SECONDS) * 1000;

export function isAppLockSupported(): boolean {
  return Capacitor.isNativePlatform();
}

function mirrorSet(key: string, value: string | null): void {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* mirror only; Preferences stays authoritative */ }
}

function mirrorGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// ============================================
// PIN hashing
// ============================================

async function derivePinHash(
  pin: string,
  salt: Uint8Array,
  iterations: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt as BufferSource,
      iterations,
    },
    key,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

// ============================================
// PIN management
// ============================================

interface PinRecord {
  v: 1;
  salt: string;
  hash: string;
  /** Absent on records written before the iteration raise. */
  iterations?: number;
}

/**
 * The cost a stored record was derived at. Absent means the pre-raise
 * default. A nonsensical one is treated the same way rather than passed
 * through: the record is editable by anyone who can reach the store,
 * and an out-of-range count makes deriveBits throw instead of simply
 * not matching.
 */
function recordIterations(record: PinRecord): number {
  const n = record.iterations;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : LEGACY_PBKDF2_ITERATIONS;
}

async function readPinRecord(): Promise<PinRecord | null> {
  const { value } = await Preferences.get({ key: PIN_RECORD_KEY });
  if (value == null) return null;
  try {
    const parsed = JSON.parse(value) as PinRecord;
    return parsed.salt && parsed.hash ? parsed : null;
  } catch {
    return null;
  }
}

export async function isPinEnabled(): Promise<boolean> {
  if (!isAppLockSupported()) return false;
  return (await readPinRecord()) != null;
}

/** Mirror-backed synchronous check for first-render lock gating. A lost
 *  mirror only delays the lock until the async read lands. */
export function isPinEnabledSync(): boolean {
  return isAppLockSupported() && mirrorGet(PIN_MIRROR_KEY) === 'true';
}

async function writePinRecord(pin: string, salt: Uint8Array): Promise<void> {
  const record: PinRecord = {
    v: 1,
    salt: bytesToHex(salt),
    hash: await derivePinHash(pin, salt, PBKDF2_ITERATIONS),
    iterations: PBKDF2_ITERATIONS,
  };
  await Preferences.set({ key: PIN_RECORD_KEY, value: JSON.stringify(record) });
}

/** Create or replace the PIN. Caller is responsible for the verify step. */
export async function setPin(pin: string): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  await writePinRecord(pin, salt);
  await Preferences.remove({ key: PIN_ATTEMPTS_KEY });
  mirrorSet(PIN_MIRROR_KEY, 'true');
  logger.info(LogCategory.AUTH, 'appLock: PIN set');
}

/** Deactivate PIN protection. Also disables the biometric gate: it is
 *  only offered on top of a PIN, matching Misty. */
export async function clearPin(): Promise<void> {
  await Preferences.remove({ key: PIN_RECORD_KEY });
  await Preferences.remove({ key: BIOMETRIC_KEY });
  await Preferences.remove({ key: PIN_ATTEMPTS_KEY });
  mirrorSet(PIN_MIRROR_KEY, null);
  mirrorSet(BIOMETRIC_MIRROR_KEY, null);
  logger.info(LogCategory.AUTH, 'appLock: PIN cleared');
}

// ============================================
// Failed-attempt backoff
// ============================================

interface AttemptRecord {
  failed: number;
  /** Epoch ms before which no attempt is accepted. */
  until: number;
}

const NO_ATTEMPTS: AttemptRecord = { failed: 0, until: 0 };

async function readAttempts(): Promise<AttemptRecord> {
  const { value } = await Preferences.get({ key: PIN_ATTEMPTS_KEY });
  if (value == null) return NO_ATTEMPTS;
  try {
    const parsed = JSON.parse(value) as AttemptRecord;
    return Number.isFinite(parsed.failed) && Number.isFinite(parsed.until) ? parsed : NO_ATTEMPTS;
  } catch {
    return NO_ATTEMPTS;
  }
}

/** Remaining wait, 0 when an attempt is allowed now. A clock pushed
 *  backwards would otherwise freeze the pad indefinitely, so the wait
 *  is capped at the longest the schedule can produce. */
function lockoutMs(record: AttemptRecord): number {
  return Math.min(Math.max(record.until - Date.now(), 0), MAX_PIN_BACKOFF_MS);
}

export interface PinVerifyResult {
  ok: boolean;
  /** ms until the next attempt is accepted; 0 when one is allowed now. */
  lockedForMs: number;
}

/**
 * Rate-limited PIN check. An attempt made during a wait is rejected
 * before the hash is touched and leaves the deadline alone, so repeated
 * entries neither shorten nor extend it.
 */
export async function verifyPin(pin: string): Promise<PinVerifyResult> {
  const attempts = await readAttempts();
  const waiting = lockoutMs(attempts);
  if (waiting > 0) return { ok: false, lockedForMs: waiting };

  const record = await readPinRecord();
  const iterations = record == null ? PBKDF2_ITERATIONS : recordIterations(record);
  const ok =
    record != null &&
    (await derivePinHash(pin, hexToBytes(record.salt), iterations)) === record.hash;
  if (ok) {
    await Preferences.remove({ key: PIN_ATTEMPTS_KEY });
    // Re-derive a record left at the old cost, with a fresh salt. Done
    // after clearing attempts so a failure here cannot lock the user
    // out: the old record still verifies on the next entry.
    if (iterations !== PBKDF2_ITERATIONS) {
      await writePinRecord(pin, crypto.getRandomValues(new Uint8Array(16)));
      logger.info(LogCategory.AUTH, 'appLock: PIN record re-derived');
    }
    return { ok: true, lockedForMs: 0 };
  }

  const failed = attempts.failed + 1;
  const backoffMs =
    PIN_BACKOFF_SECONDS[Math.min(failed, PIN_BACKOFF_SECONDS.length - 1)] * 1000;
  await Preferences.set({
    key: PIN_ATTEMPTS_KEY,
    value: JSON.stringify({ failed, until: Date.now() + backoffMs } satisfies AttemptRecord),
  });
  logger.warn(LogCategory.AUTH, 'appLock: PIN attempt failed', { failed, backoffMs });
  return { ok: false, lockedForMs: backoffMs };
}

/** Lock-screen copy for a rejected attempt. */
export function pinAttemptMessage(result: PinVerifyResult): string {
  if (result.lockedForMs <= 0) return i18n.t('lock.incorrectPin');
  const seconds = Math.ceil(result.lockedForMs / 1000);
  if (seconds < 60) return i18n.t('lock.tooManySeconds', { count: seconds });
  return i18n.t('lock.tooManyMinutes', { count: Math.ceil(seconds / 60) });
}

// ============================================
// Auto-lock timeout
// ============================================

export async function getAutoLockSeconds(): Promise<number> {
  const { value } = await Preferences.get({ key: AUTO_LOCK_KEY });
  const parsed = value == null ? NaN : parseInt(value, 10);
  const seconds = Number.isFinite(parsed) ? parsed : DEFAULT_AUTO_LOCK_SECONDS;
  // Backfill the mirror for installs that chose a timeout before the
  // mirror existed (and self-heal an evicted one). Every lock decision
  // reads the mirror, so a missing one silently means 2 minutes.
  mirrorSet(AUTO_LOCK_MIRROR_KEY, String(seconds));
  return seconds;
}

/** Mirror-backed synchronous read for the foreground-return decision. */
export function getAutoLockSecondsSync(): number {
  const parsed = parseInt(mirrorGet(AUTO_LOCK_MIRROR_KEY) ?? '', 10);
  return Number.isFinite(parsed) ? parsed : DEFAULT_AUTO_LOCK_SECONDS;
}

export async function setAutoLockSeconds(seconds: number): Promise<void> {
  await Preferences.set({ key: AUTO_LOCK_KEY, value: String(seconds) });
  mirrorSet(AUTO_LOCK_MIRROR_KEY, String(seconds));
}

/** Label for a timeout option ("Immediately", "30 seconds", "2 minutes"...). */
export function formatAutoLockOption(seconds: number): string {
  if (seconds === 0) return i18n.t('common:security.autoLockImmediately');
  if (seconds < 60) return i18n.t('common:security.autoLockSeconds', { count: seconds });
  const minutes = seconds / 60;
  if (minutes < 60) return i18n.t('common:security.autoLockMinutes', { count: minutes });
  return i18n.t('common:security.autoLockHours', { count: minutes / 60 });
}

// ============================================
// Idle-lock suppression
// ============================================

/**
 * Held on by screens meant to be looked at rather than touched: a
 * receive QR waiting to be scanned, a camera being aimed at someone
 * else's code. Only the foreground idle timer honours it, so
 * backgrounding and cold start still lock as usual. Module-level rather
 * than context so the lock hook reads it without a re-render coupling,
 * the same shape as `features/send/sendSheetVisibility.ts`.
 *
 * A counter, not a flag: the scanner opens over the send sheet, so
 * holders overlap, and the inner one's release would otherwise cancel
 * the outer one's hold.
 */
let idleLockHolds = 0;

/** Suppress the foreground idle lock until the returned release runs.
 *  Releasing twice is a no-op, so a double cleanup cannot drop another
 *  holder's suppression. */
export function holdIdleLock(): () => void {
  idleLockHolds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    idleLockHolds -= 1;
  };
}

export function isIdleLockSuppressed(): boolean {
  return idleLockHolds > 0;
}

// ============================================
// Biometric gate flag
// ============================================

export async function isBiometricGateEnabled(): Promise<boolean> {
  if (!isAppLockSupported()) return false;
  const { value } = await Preferences.get({ key: BIOMETRIC_KEY });
  const enabled = value === 'true';
  // Backfill the mirror for installs that enabled the gate before the
  // mirror existed (and self-heal an evicted one).
  mirrorSet(BIOMETRIC_MIRROR_KEY, enabled ? 'true' : null);
  return enabled;
}

/** Mirror-backed synchronous read so lock UIs can decide "pad or
 *  biometric first" at first render, with no pad flash while the
 *  Preferences read is in flight. A lost mirror degrades to showing
 *  the pad; the async read reconciles. */
export function isBiometricGateEnabledSync(): boolean {
  return isAppLockSupported() && mirrorGet(BIOMETRIC_MIRROR_KEY) === 'true';
}

export async function setBiometricGateEnabled(enabled: boolean): Promise<void> {
  if (enabled) {
    await Preferences.set({ key: BIOMETRIC_KEY, value: 'true' });
  } else {
    await Preferences.remove({ key: BIOMETRIC_KEY });
  }
  mirrorSet(BIOMETRIC_MIRROR_KEY, enabled ? 'true' : null);
  logger.info(LogCategory.AUTH, `appLock: biometric gate ${enabled ? 'enabled' : 'disabled'}`);
}
