// Minimal chainable stand-in for the supabase-js client, for unit tests that
// exercise sync.ts / bank.ts without a network. Every query-builder method
// returns the builder; awaiting it resolves via the per-table handlers.

type Result = { data?: unknown; error?: { code?: string; message?: string } | null; status?: number };

export type Handlers = {
  // Read queries (select …). `calls` records each chained method + args.
  select?: (table: string, calls: [string, unknown[]][]) => Result;
  // Writes (upsert). Receives the rows sent in this request.
  upsert?: (table: string, rows: Record<string, unknown>[]) => Result;
};

export function createSupabaseMock(handlers: Handlers) {
  const upserts: { table: string; rows: Record<string, unknown>[] }[] = [];
  const selects: { table: string; calls: [string, unknown[]][] }[] = [];

  function from(table: string) {
    const calls: [string, unknown[]][] = [];
    const resolveSelect = (single: boolean): Result => {
      selects.push({ table, calls: [...calls] });
      const res = handlers.select?.(table, calls) ?? { data: single ? null : [] };
      return { data: res.data ?? (single ? null : []), error: res.error ?? null, status: res.status ?? 200 };
    };
    const builder: any = {
      upsert(rows: Record<string, unknown>[]) {
        upserts.push({ table, rows });
        const res = handlers.upsert?.(table, rows) ?? { status: 201 };
        return Promise.resolve({ data: null, error: res.error ?? null, status: res.status ?? 201 });
      },
      maybeSingle: () => Promise.resolve(resolveSelect(true)),
      then: (ok: (r: Result) => unknown, fail?: (e: unknown) => unknown) =>
        Promise.resolve(resolveSelect(false)).then(ok, fail),
    };
    for (const m of ['select', 'eq', 'gt', 'gte', 'order', 'range']) {
      builder[m] = (...args: unknown[]) => {
        calls.push([m, args]);
        return builder;
      };
    }
    return builder;
  }

  return { client: { from }, upserts, selects };
}

export type SupabaseMock = ReturnType<typeof createSupabaseMock>;

/** Let queued promises/microtasks settle. */
export async function flushPromises(times = 20) {
  for (let i = 0; i < times; i++) await new Promise<void>((r) => setImmediate(() => r()));
}
