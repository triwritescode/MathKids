import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, type NativeEventSubscription } from 'react-native';

import { refreshBankFromRemote } from '@/curriculum/bank';
import { supabase } from '@/lib/supabase';
import {
  LABS,
  setMutationListener,
  useProgress,
  type ProgressMutation,
} from '@/state/progress';

// ─────────────────────────────────────────────────────────────────────────────
// Offline-first progress sync engine — zero native modules (stable, JS-only:
// zustand, AsyncStorage, supabase-js, RN AppState). Nothing to link, no rebuild.
//
// Writes: every store mutation lands in a persisted OUTBOX (AsyncStorage) and is
// upserted to Supabase when a flush succeeds. Offline, the outbox simply grows;
// it survives restarts (and sign-out) and flushes after each mutation
// (debounced), on app foreground, and — when a flush fails offline — via an
// automatic backoff retry loop that keeps trying until the network returns (no
// connectivity listener needed). A row the server permanently rejects (4xx:
// constraint/RLS) is moved to a dead-letter list instead of blocking the queue.
//
// Reads: on login and on foreground the engine pulls the user's rows and merges
// them into the local store (mergeRemote — union/max/LWW, never lossy).
//
// Convergence: rows use DETERMINISTIC ids (same fact → same row on any device),
// so repeated upserts are idempotent and cross-device merge is row-level
// last-write-wins, with additive data (tiers, days) modeled as union rows.
// Tables + RLS: supabase/schema.sql §5.
// ─────────────────────────────────────────────────────────────────────────────

type TableName =
  | 'skill_mastery'
  | 'lab_meta'
  | 'levels_passed'
  | 'active_days'
  | 'user_stats'
  | 'owned_stickers';

type OutboxItem = { table: TableName; row: { id: string } & Record<string, unknown> };

const DEBOUNCE_MS = 800; // batch a practice session's rapid answers into one flush
const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 30000; // cap: worst-case reconnect flush latency while idle
const PULL_MIN_INTERVAL_MS = 60000; // throttle foreground re-pulls

const outboxKey = (u: string) => `lm-sync:outbox:${u}`;
const pulledKey = (u: string) => `lm-sync:pulled:${u}`;
const deadKey = (u: string) => `lm-sync:dead:${u}`;
const profileKey = (u: string) => `lm-sync:profile:${u}`;
const LAST_UID_KEY = 'lm-sync:lastUid';
const DEAD_LETTER_MAX = 50;

let uid: string | null = null;
let outbox: Record<string, OutboxItem> = {};
let appSub: NativeEventSubscription | null = null;
let flushing = false;
let pulled = false; // first successful pull done (gates the one-time full push)
let lastPullAt = 0;
let retryDelay = RETRY_MIN_MS;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
// In-flight start, so concurrent auth events for the same user can't both pass
// the `uid === userId` guard while the first start is still awaiting storage.
let starting: { userId: string; promise: Promise<void> } | null = null;

function persistOutbox() {
  if (uid) void AsyncStorage.setItem(outboxKey(uid), JSON.stringify(outbox));
}

// ── Row builders ──────────────────────────────────────────────────────────────
// Deterministic ids: `${uid}:${fact}` — the same fact converges to one row.
function mutationToItems(u: string, m: ProgressMutation): OutboxItem[] {
  switch (m.kind) {
    case 'answer':
      return [
        {
          table: 'skill_mastery',
          row: {
            id: `${u}:${m.skillId}`,
            user_id: u,
            lab: m.lab,
            skill_id: m.skillId,
            mastery: m.mastery,
            attempts: m.attempts,
            last_practiced_at: m.lastPracticedAt || null,
          },
        },
      ];
    case 'level':
      return [
        {
          table: 'levels_passed',
          row: { id: `${u}:${m.lab}:${m.level}`, user_id: u, lab: m.lab, level: m.level },
        },
        {
          table: 'lab_meta',
          row: { id: `${u}:${m.lab}`, user_id: u, lab: m.lab, rank: m.rank, placement_done: m.placementDone },
        },
      ];
    case 'day':
      return [{ table: 'active_days', row: { id: `${u}:${m.day}`, user_id: u, day: m.day } }];
    case 'diamonds':
      return [
        {
          table: 'user_stats',
          row: { id: u, user_id: u, diamonds: m.balance, diamonds_earned: m.earned },
        },
      ];
    case 'sticker':
      return [
        {
          table: 'owned_stickers',
          row: { id: `${u}:${m.stickerId}`, user_id: u, sticker_id: m.stickerId },
        },
      ];
  }
}

function enqueue(items: OutboxItem[]) {
  for (const item of items) outbox[`${item.table}:${item.row.id}`] = item;
  persistOutbox();
}

// Everything currently in the local store, as outbox items. Used once after the
// first successful pull, so progress made before sync existed (or offline before
// first login) reaches the server.
function fullPushItems(u: string): OutboxItem[] {
  const s = useProgress.getState();
  const items: OutboxItem[] = [];
  for (const lab of LABS) {
    const lp = s.labs[lab];
    if (lp.levelsPassed.length || lp.placementDone) {
      for (const t of lp.levelsPassed) {
        items.push(
          ...mutationToItems(u, {
            kind: 'level',
            lab,
            level: t,
            rank: lp.rank,
            placementDone: lp.placementDone,
          })
        );
      }
    }
    for (const lm of Object.values(lp.skills)) {
      items.push(
        ...mutationToItems(u, {
          kind: 'answer',
          lab,
          skillId: lm.skillId,
          mastery: lm.mastery,
          attempts: lm.attempts,
          lastPracticedAt: lm.lastPracticedAt,
        })
      );
    }
  }
  for (const day of s.activeDates) items.push(...mutationToItems(u, { kind: 'day', day }));
  if (s.diamondsEarned > 0)
    items.push(...mutationToItems(u, { kind: 'diamonds', earned: s.diamondsEarned, balance: s.diamonds }));
  for (const stickerId of s.ownedStickers) items.push(...mutationToItems(u, { kind: 'sticker', stickerId }));
  return items;
}

// ── Transport ─────────────────────────────────────────────────────────────────
async function pullAndMerge(u: string): Promise<boolean> {
  try {
    const [skills, labMeta, levels, days, stats, owned] = await Promise.all([
      supabase.from('skill_mastery').select('*').eq('user_id', u),
      supabase.from('lab_meta').select('*').eq('user_id', u),
      supabase.from('levels_passed').select('*').eq('user_id', u),
      supabase.from('active_days').select('*').eq('user_id', u),
      supabase.from('user_stats').select('*').eq('user_id', u).maybeSingle(),
      supabase.from('owned_stickers').select('*').eq('user_id', u),
    ]);
    if (skills.error || labMeta.error || levels.error || days.error || stats.error || owned.error)
      return false;
    useProgress.getState().mergeRemote({
      skills: skills.data ?? [],
      labMeta: labMeta.data ?? [],
      levels: levels.data ?? [],
      days: days.data ?? [],
      stats: stats.data ?? null,
      owned: owned.data ?? [],
    });
    return true;
  } catch {
    return false; // offline — merge next time
  }
}

export type UpsertOutcome = 'ok' | 'transient' | 'permanent';

/**
 * Classify an upsert response. Network failures (status 0), auth refresh races
 * (401), timeouts/throttling (408/429) and server errors (5xx) are worth
 * retrying; any other 4xx (constraint, RLS, bad column) will fail forever and
 * must not block the rest of the outbox.
 */
export function classifyUpsert(status: number, hasError: boolean): UpsertOutcome {
  if (!hasError && status >= 200 && status < 300) return 'ok';
  if (status === 0 || status === 401 || status === 408 || status === 429 || status >= 500)
    return 'transient';
  if (status >= 400) return 'permanent';
  return hasError ? 'transient' : 'ok';
}

async function upsertRows(table: TableName, rows: OutboxItem['row'][]) {
  try {
    const { error, status } = await supabase.from(table).upsert(rows as never);
    return { outcome: classifyUpsert(status, !!error), code: error?.code ?? '', status };
  } catch {
    return { outcome: 'transient' as const, code: '', status: 0 };
  }
}

// Drop flushed items — unless a newer write replaced them mid-flight.
function settle(entries: [string, OutboxItem][]) {
  for (const [key, item] of entries) if (outbox[key] === item) delete outbox[key];
  persistOutbox();
}

async function deadLetter(u: string, item: OutboxItem, status: number, code: string) {
  try {
    const list = JSON.parse((await AsyncStorage.getItem(deadKey(u))) ?? '[]') as unknown[];
    list.push({ ...item, status, code, at: new Date().toISOString() });
    await AsyncStorage.setItem(deadKey(u), JSON.stringify(list.slice(-DEAD_LETTER_MAX)));
  } catch {
    // Best effort — the row is unrecoverable either way.
  }
  if (__DEV__) console.warn(`[sync] dropped ${item.table}:${item.row.id} (${status} ${code})`);
}

async function flush(): Promise<void> {
  if (flushing || !uid) return;
  const u = uid;
  const entries = Object.entries(outbox);
  if (entries.length === 0) return;
  flushing = true;
  let retry = false;
  try {
    const byTable = new Map<TableName, [string, OutboxItem][]>();
    for (const [key, item] of entries) {
      const group = byTable.get(item.table) ?? [];
      group.push([key, item]);
      byTable.set(item.table, group);
    }
    // Tables are independent: one table failing never blocks the others.
    for (const [table, group] of byTable) {
      const batch = await upsertRows(table, group.map(([, i]) => i.row));
      if (batch.outcome === 'ok') {
        settle(group);
        continue;
      }
      if (batch.outcome === 'transient') {
        retry = true;
        continue;
      }
      // Permanent batch failure: isolate the bad row(s) so the rest still land.
      for (const entry of group) {
        const one = await upsertRows(table, [entry[1].row]);
        if (one.outcome === 'transient') {
          retry = true;
          continue;
        }
        if (one.outcome === 'permanent') await deadLetter(u, entry[1], one.status, one.code);
        settle([entry]);
      }
    }
  } finally {
    flushing = false;
  }
  if (retry) {
    scheduleRetry(); // offline or server hiccup — exponential backoff
  } else {
    retryDelay = RETRY_MIN_MS;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }
}

function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flush();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
}

// Pull (throttled) then push. The one-time full push only happens after the
// first successful pull, so a fresh install can't blind-overwrite newer server
// rows with its empty/stale local state.
async function syncNow(): Promise<void> {
  if (!uid) return;
  const u = uid;
  const now = Date.now();
  if (!pulled || now - lastPullAt > PULL_MIN_INTERVAL_MS) {
    // Refresh the shared question bank alongside the per-user pull (offline-safe,
    // no-op when unchanged). Decoupled from the outbox — global content.
    void refreshBankFromRemote();
    const ok = await pullAndMerge(u);
    if (ok) {
      lastPullAt = now;
      if (!pulled) {
        pulled = true;
        void AsyncStorage.setItem(pulledKey(u), '1');
        enqueue(fullPushItems(u));
      }
    }
  }
  await flush();
}

function scheduleDebouncedSync() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void syncNow();
  }, DEBOUNCE_MS);
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────
/**
 * Start syncing this user's progress. Idempotent per uid; call once signed in.
 *
 * `adoptLocal`: the local store holds a guest's progress that now belongs to
 * this account (guest → Google upgrade). Keep it instead of treating it as a
 * previous account's leftovers, and force the merge + full push so it reaches
 * the server.
 */
export function startProgressSync(
  userId: string,
  opts: { adoptLocal?: boolean } = {}
): Promise<void> {
  if (uid === userId) return Promise.resolve();
  if (starting?.userId === userId) return starting.promise;
  const promise = doStart(userId, opts.adoptLocal ?? false).finally(() => {
    if (starting?.promise === promise) starting = null;
  });
  starting = { userId, promise };
  return promise;
}

async function doStart(userId: string, adoptLocal: boolean): Promise<void> {
  if (uid) await stopProgressSync(); // account switch without an explicit sign-out

  // If a different account used this device last, drop its leftover local
  // progress so accounts never bleed into each other — unless the local
  // progress is a guest's being adopted by this account.
  const lastUid = await AsyncStorage.getItem(LAST_UID_KEY);
  if (!adoptLocal && lastUid && lastUid !== userId) useProgress.getState().resetProgress();
  void AsyncStorage.setItem(LAST_UID_KEY, userId);

  let stored: Record<string, OutboxItem> = {};
  try {
    stored = JSON.parse((await AsyncStorage.getItem(outboxKey(userId))) ?? '{}');
  } catch {
    stored = {};
  }
  // Adopting guest progress always re-runs the first-pull path, so the merged
  // state gets its one-time full push.
  const wasPulled = !adoptLocal && (await AsyncStorage.getItem(pulledKey(userId))) === '1';

  uid = userId;
  outbox = stored;
  pulled = wasPulled;

  setMutationListener((m) => {
    if (!uid) return;
    enqueue(mutationToItems(uid, m));
    scheduleDebouncedSync();
  });

  // Foreground is the cheap, native-free reconnect signal: coming back to the
  // app is when a fresh pull + queued push matters most. Between foregrounds,
  // the backoff retry loop recovers a dropped connection on its own.
  appSub = AppState.addEventListener('change', (state) => {
    if (state === 'active') void syncNow();
  });

  void syncNow();
}

/**
 * Stop syncing + clear this user's local progress. Call BEFORE Supabase
 * signOut so the final best-effort flush still has a valid session.
 *
 * Writes that couldn't be flushed (offline sign-out) stay in this user's
 * persisted outbox and are pushed on their next sign-in — never dropped. Pass
 * `discard` only when the account itself is gone (deletion).
 */
export async function stopProgressSync(opts: { discard?: boolean } = {}): Promise<void> {
  if (starting) await starting.promise.catch(() => {});
  if (!uid) return;
  setMutationListener(null);
  appSub?.remove();
  appSub = null;
  if (retryTimer) clearTimeout(retryTimer);
  if (debounceTimer) clearTimeout(debounceTimer);
  retryTimer = debounceTimer = null;

  if (!opts.discard) await flush(); // best-effort: don't lose a just-finished session

  const u = uid;
  const unsent = !opts.discard && Object.keys(outbox).length > 0;
  uid = null;
  outbox = {};
  pulled = false;
  retryDelay = RETRY_MIN_MS;
  lastPullAt = 0;
  if (!unsent) void AsyncStorage.removeItem(outboxKey(u));
  void AsyncStorage.removeItem(pulledKey(u));
  if (opts.discard) {
    void AsyncStorage.multiRemove([deadKey(u), profileKey(u), LAST_UID_KEY]);
  }
  useProgress.getState().resetProgress();
}

// ── Cached profile snapshot ───────────────────────────────────────────────────
// Lets auth resolve a returning, already-onboarded user to `ready` while
// offline (the profiles fetch needs the network).
export type ProfileSnapshot = {
  firstName: string;
  lastName: string;
  // ISO YYYY-MM-DD birth date; age is derived on demand (see lib/age).
  birthDate: string;
  onboarded: boolean;
};

export function saveProfileSnapshot(userId: string, snap: ProfileSnapshot): Promise<void> {
  return AsyncStorage.setItem(profileKey(userId), JSON.stringify(snap));
}

/** Remove the cached profile (child's name + birth date) from the device. */
export function clearProfileSnapshot(userId: string): Promise<void> {
  return AsyncStorage.removeItem(profileKey(userId));
}

export async function loadProfileSnapshot(userId: string): Promise<ProfileSnapshot | null> {
  try {
    const raw = await AsyncStorage.getItem(profileKey(userId));
    return raw ? (JSON.parse(raw) as ProfileSnapshot) : null;
  } catch {
    return null;
  }
}
