import AsyncStorage from '@react-native-async-storage/async-storage';

import { supabase } from '@/lib/supabase';

import { BANK_QUESTIONS } from './bank.data';
import { BankQuestion, Difficulty } from './types';

// ─────────────────────────────────────────────────────────────────────────────
// Question bank runtime — offline-first, global (not per-user).
//
// Read order: AsyncStorage cache (remote updates) ?? bundled BANK_QUESTIONS
// (build-time, ships in the app so a fresh install works with no network). The
// bundle is always present synchronously, so questions are served immediately;
// the cache only ever *adds/overrides* by `code` once hydrated/refreshed.
//
// The `questions` Supabase table is shared read-only content, so this module is
// decoupled from the per-user progress outbox (state/sync.ts) — it can pull even
// when signed out.
// ─────────────────────────────────────────────────────────────────────────────

const CACHE_KEY = 'lm-bank:cache'; // JSON array of BankQuestion (remote rows)
const WATERMARK_KEY = 'lm-bank:pulledAt'; // ISO of the newest updated_at pulled

// Merged view by code (bundle first, remote overrides). Rebuilt on hydrate/refresh.
let merged = new Map<string, BankQuestion>();
let byLevel = new Map<string, BankQuestion[]>();

function rebuild(remote: BankQuestion[]): void {
  const next = new Map<string, BankQuestion>();
  for (const q of BANK_QUESTIONS) next.set(q.code, q);
  for (const q of remote) next.set(q.code, q); // remote wins
  merged = next;
  const grouped = new Map<string, BankQuestion[]>();
  for (const q of merged.values()) {
    const list = grouped.get(q.skillId) ?? [];
    list.push(q);
    grouped.set(q.skillId, list);
  }
  byLevel = grouped;
}

rebuild([]); // start from the bundle alone; cache layers in via hydrateBankCache()

async function readCache(): Promise<BankQuestion[]> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as BankQuestion[]) : [];
  } catch {
    return [];
  }
}

/** Layer the persisted remote cache over the bundle. Call once at app startup. */
export async function hydrateBankCache(): Promise<void> {
  rebuild(await readCache());
}

/** All bank questions for a skill, optionally filtered to one difficulty level. */
export function questionsForLevel(skillId: string, difficulty?: Difficulty): BankQuestion[] {
  const list = byLevel.get(skillId) ?? [];
  return difficulty ? list.filter((q) => q.difficulty === difficulty) : list;
}

// Supabase row → BankQuestion. The remote table also carries a `deleted`
// tombstone, handled by the caller.
export type RemoteRow = {
  code: string;
  skill_id: string;
  lab: BankQuestion['lab'];
  prompt: string;
  answer: number;
  difficulty: Difficulty;
  explanation: string;
  updated_at: string;
  deleted: boolean;
};

// PostgREST caps every response at `max_rows` (supabase/config.toml: 1000) and
// the bank is larger than that, so pulls must page. Must not exceed max_rows.
const PAGE_SIZE = 1000;

/**
 * Fold changed rows into the cached remote set. Pure (for tests): returns the
 * next cache, the next watermark, and whether anything actually advanced.
 */
export function mergeBankRows(
  cached: BankQuestion[],
  rows: RemoteRow[],
  watermark: string
): { list: BankQuestion[]; watermark: string; changed: boolean } {
  const cache = new Map<string, BankQuestion>();
  for (const q of cached) cache.set(q.code, q);
  let newest = watermark;
  let changed = false;
  for (const r of rows) {
    // Rows AT the watermark are re-fetched each time (gte) — skip them unless
    // something newer shows up, so an idle refresh doesn't rewrite the cache.
    if (r.updated_at > watermark) changed = true;
    if (r.updated_at > newest) newest = r.updated_at;
    if (r.deleted) cache.delete(r.code);
    else
      cache.set(r.code, {
        code: r.code,
        skillId: r.skill_id,
        lab: r.lab,
        prompt: r.prompt,
        answer: r.answer,
        difficulty: r.difficulty,
        explanation: r.explanation,
      });
  }
  return { list: [...cache.values()], watermark: newest, changed };
}

async function fetchChangedSince(watermark: string): Promise<RemoteRow[] | null> {
  // `gte` + a stable (updated_at, code) order: rows sharing the watermark
  // timestamp are never skipped, and pages don't shuffle between requests.
  const rows: RemoteRow[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('questions')
      .select('code, skill_id, lab, prompt, answer, difficulty, explanation, updated_at, deleted')
      .gte('updated_at', watermark)
      .order('updated_at', { ascending: true })
      .order('code', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error || !data) return null;
    rows.push(...(data as RemoteRow[]));
    if (data.length < PAGE_SIZE) return rows;
  }
}

let refreshing: Promise<void> | null = null;

/**
 * Pull questions changed since the last watermark, merge into the cache, and
 * rebuild the in-memory view. Idempotent and offline-safe (no-op on failure).
 * Concurrent callers (app start + first sync) share one in-flight pull.
 */
export function refreshBankFromRemote(): Promise<void> {
  refreshing ??= doRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function doRefresh(): Promise<void> {
  const watermark = (await AsyncStorage.getItem(WATERMARK_KEY)) ?? '1970-01-01T00:00:00Z';
  let rows: RemoteRow[] | null;
  try {
    rows = await fetchChangedSince(watermark);
  } catch {
    return; // offline — try again next foreground
  }
  if (!rows) return;

  const next = mergeBankRows(await readCache(), rows, watermark);
  if (!next.changed) return;
  await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(next.list));
  await AsyncStorage.setItem(WATERMARK_KEY, next.watermark);
  rebuild(next.list);
}
