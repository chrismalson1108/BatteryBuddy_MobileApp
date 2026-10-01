/// <reference types="node" />
/**
 * An in-memory PostgREST look-alike, covering exactly the query chains the
 * app uses: sync.ts, firmwareUpdate.ts (including the storage signed URL),
 * account.ts's row counts, barcodeLookup.ts and the store's realtime attach.
 *
 * ⚠️ IT RESOLVES WITH `{ error }` AND NEVER THROWS, BECAUSE postgrest-js DOES
 * NOT. sync.ts's withRetry and every `if (error)` exist because of that shape;
 * a fake that threw would exercise catch blocks the real client never reaches
 * and skip the ones it does.
 *
 * ⚠️ THE SEMANTICS THAT HAVE ALREADY COST THIS PROJECT DATA ARE EMULATED, NOT
 * SIMPLIFIED AWAY:
 *  - `max_rows = 1000`. A select returns at most `maxRows` rows whatever
 *    `.limit()` or `.range()` asked for (src/lib/paged.ts has the incident).
 *  - `synced_at` is the column DEFAULT now(), so it is stamped on INSERT and
 *    left alone when an upsert merges into an existing row - there is no
 *    update trigger, and the pull watermarks rely on exactly that.
 *  - A bulk upsert's column list is the UNION of every row's keys
 *    (postgrest-js sets `?columns=` from it), so a row missing a key that
 *    another row in the same request has writes NULL into that column -
 *    including over an existing value on a merge. That is the hazard that
 *    makes sync.ts partition rows by key set; the fake must reproduce it or a
 *    test of the partitioning proves nothing.
 *  - An upsert merges only the columns it sends. Columns absent from the whole
 *    request survive on an existing row.
 *  - `select('a,b')` returns ONLY a and b, on reads and on a write's
 *    `.select()` alike, and the request log's `bytes` is the projected
 *    response. sync.ts:143 lists the vehicle columns it pulls; a fake that
 *    handed back the whole stored row would let a test read a column the real
 *    server never sends (archived_at was exactly that) and pass over the bug.
 *    A listed column the stored row lacks comes back NULL, since a Postgres
 *    row has every column. `'*'` is every column.
 *  - A NULL key never conflicts, as in SQL: two inserts whose key column is
 *    absent (battery_catalog, keyed on barcode, without a primaryKeys entry)
 *    are two rows, not a 23505.
 *  - `.range()` and `.limit()` both set the row count and the LAST call wins,
 *    as in postgrest-js; `.range()` alone sets the offset.
 *
 * NOT EMULATED (a test that depends on one of these is testing the fake):
 *  - RLS, column types, NOT NULL / CHECK / foreign keys, and column defaults
 *    other than synced_at. Unknown columns are accepted, not refused - schema
 *    drift is cloudSchemaDrift.test.ts's job.
 *  - Filters on JSON paths, `.or()`, `.not()`, `.match()`, `.textSearch()`.
 *    Calling an unsupported builder method is a TypeError, deliberately.
 *  - Embedded resources, aliases and casts in a select list (`(`, `:`,
 *    `::`). select() throws a TypeError on them rather than guess; the app
 *    uses none today.
 *  - An explicit `synced_at: null` in an insert is stamped with now. Postgres
 *    would refuse it (the column is NOT NULL and an explicit NULL beats the
 *    DEFAULT); this falls under "NOT NULL not emulated" above.
 *  - Realtime delivery. channel()/subscribe() exist so the store can attach;
 *    nothing is ever emitted.
 *  - Sign-up, password and OTP flows (account.ts). auth has getSession,
 *    getUser, onAuthStateChange, refreshSession and signOut - what sync and
 *    the store call - and `userId` is the whole session model.
 */

export type Row = Record<string, any>;
export type Op = 'select' | 'insert' | 'upsert' | 'update' | 'delete';

export interface PgError {
  message: string;
  code?: string;
  details?: string | null;
  hint?: string | null;
}

/** One request as the server saw it. */
export interface RequestLogEntry {
  table: string;
  op: Op;
  /** Rows sent (insert/upsert/update) or returned (select/delete). */
  rows: number;
  /** JSON.stringify(payload).length - the request body for writes, the response for reads. */
  bytes: number;
  /** Human-readable filters, e.g. `device_id=eq.abc`, `synced_at=gt.2026-...`. */
  filters: string[];
  onConflict?: string;
  /** Writes: the declared column list (union of keys). Selects: the projected
   *  columns as listed, comma-joined without spaces, or '*'. */
  columns?: string;
  range?: [number, number];
  limit?: number;
  error?: PgError;
}

export interface Injection {
  table: string;
  op: Op;
  error: PgError;
  /** How many matching requests fail; Infinity until cleared. Default 1. */
  times?: number;
  /** Narrow to requests this predicate accepts (it sees the log entry so far). */
  when?: (req: RequestLogEntry) => boolean;
}

export interface FakeSupabaseOptions {
  /** PostgREST max_rows. 1000 on this project; null disables the cap. */
  maxRows?: number | null;
  /** The signed-in user's id, or null for "no session". */
  userId?: string | null;
  /** ms epoch used for synced_at stamps. Default Date.now. */
  clock?: () => number;
  /** Primary key per table, for upserts without onConflict. Default 'id'. */
  primaryKeys?: Record<string, string>;
}

type Filter = { col: string; op: string; val: any; test: (row: Row) => boolean };

/* ------------------------------------------------------------------ */
/* comparison                                                          */
/* ------------------------------------------------------------------ */

const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

/**
 * Postgres compares a timestamptz with a timestamptz, not text with text, so
 * two ISO strings with different offsets or precision must compare by
 * instant. Numbers compare numerically. Anything else falls back to string
 * order, which is Postgres's text order closely enough for ids.
 */
function cmp(a: any, b: any): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string' && ISO.test(a) && ISO.test(b)) {
    return Date.parse(a) - Date.parse(b);
  }
  if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && !Number.isNaN(Number(b))) return a - Number(b);
  if (typeof b === 'number' && typeof a === 'string' && a.trim() !== '' && !Number.isNaN(Number(a))) return Number(a) - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/** SQL equality: NULL equals nothing, not even NULL (`.is()` is for that). */
function sqlEq(a: any, b: any): boolean {
  if (a == null || b == null) return false;
  return cmp(a, b) === 0;
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/**
 * A select list as PostgREST reads it: `'*'` (null here, every column) or
 * plain comma-separated names, whitespace ignored. Anything richer - an
 * embedded resource `x(...)`, an alias `a:b`, a cast `a::text` - is a
 * TypeError, by the same rule as an unsupported builder method: a fake that
 * guessed would hand a test a shape the real server might not.
 */
function parseColumns(cols: string): string[] | null {
  const list = cols.split(',').map((c) => c.trim()).filter((c) => c !== '');
  if (list.length === 0 || (list.length === 1 && list[0] === '*')) return null;
  for (const c of list) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(c)) {
      throw new TypeError(`fakeSupabase: select list entry ${JSON.stringify(c)} is not a plain column name `
        + '(embedded resources, aliases, casts and mixed * are not emulated)');
    }
  }
  return list;
}

/* ------------------------------------------------------------------ */
/* the query builder                                                   */
/* ------------------------------------------------------------------ */

class Query implements PromiseLike<any> {
  private op: Op = 'select';
  private filters: Filter[] = [];
  private orders: { col: string; asc: boolean; nullsFirst: boolean }[] = [];
  private rangeFrom: number | null = null;
  private rangeTo: number | null = null;
  private limitN: number | null = null;
  /** The row count postgrest-js would send: set by range() and limit(), last call wins. */
  private takeN: number | null = null;
  /** null = '*'. */
  private projection: string[] | null = null;
  private singleMode: 'maybe' | 'one' | null = null;
  private payload: Row | Row[] | null = null;
  private onConflict: string | undefined;
  private ignoreDuplicates = false;
  private returning = false;
  private countMode: 'exact' | null = null;
  private head = false;

  constructor(private sb: FakeSupabase, private table: string) {}

  /* ---- verbs ---------------------------------------------------------- */

  select(cols = '*', opts: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean } = {}): this {
    this.projection = parseColumns(cols);
    // After a write, .select() asks for the written rows back.
    if (this.op !== 'select') { this.returning = true; return this; }
    if (opts.count) this.countMode = 'exact';
    if (opts.head) this.head = true;
    return this;
  }

  insert(rows: Row | Row[]): this { this.op = 'insert'; this.payload = rows; return this; }

  upsert(rows: Row | Row[], opts: { onConflict?: string; ignoreDuplicates?: boolean; count?: 'exact' } = {}): this {
    this.op = 'upsert';
    this.payload = rows;
    this.onConflict = opts.onConflict;
    this.ignoreDuplicates = !!opts.ignoreDuplicates;
    if (opts.count) this.countMode = 'exact';
    return this;
  }

  update(patch: Row): this { this.op = 'update'; this.payload = patch; return this; }
  delete(): this { this.op = 'delete'; return this; }

  /* ---- filters -------------------------------------------------------- */

  private add(col: string, op: string, val: any, test: (v: any) => boolean): this {
    this.filters.push({ col, op, val, test: (row) => test(row[col]) });
    return this;
  }
  eq(col: string, v: any) { return this.add(col, 'eq', v, (x) => sqlEq(x, v)); }
  neq(col: string, v: any) { return this.add(col, 'neq', v, (x) => x != null && v != null && !sqlEq(x, v)); }
  gt(col: string, v: any) { return this.add(col, 'gt', v, (x) => x != null && cmp(x, v) > 0); }
  gte(col: string, v: any) { return this.add(col, 'gte', v, (x) => x != null && cmp(x, v) >= 0); }
  lt(col: string, v: any) { return this.add(col, 'lt', v, (x) => x != null && cmp(x, v) < 0); }
  lte(col: string, v: any) { return this.add(col, 'lte', v, (x) => x != null && cmp(x, v) <= 0); }
  in(col: string, vs: readonly any[]) {
    return this.add(col, 'in', `(${vs.join(',')})`, (x) => vs.some((v) => sqlEq(x, v)));
  }
  is(col: string, v: null | boolean) {
    return this.add(col, 'is', v, (x) => (v === null ? x == null : x === v));
  }

  /* ---- shaping -------------------------------------------------------- */

  order(col: string, opts: { ascending?: boolean; nullsFirst?: boolean } = {}): this {
    const asc = opts.ascending ?? true;
    // Postgres default: NULLS LAST ascending, NULLS FIRST descending.
    this.orders.push({ col, asc, nullsFirst: opts.nullsFirst ?? !asc });
    return this;
  }
  range(from: number, to: number): this {
    this.rangeFrom = from; this.rangeTo = to; this.takeN = to - from + 1; return this;
  }
  limit(n: number): this { this.limitN = n; this.takeN = n; return this; }
  maybeSingle(): this { this.singleMode = 'maybe'; return this; }
  single(): this { this.singleMode = 'one'; return this; }

  /* ---- execution ------------------------------------------------------ */

  then<A = any, B = never>(
    onFulfilled?: ((v: any) => A | PromiseLike<A>) | null,
    onRejected?: ((e: any) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    // A microtask, like a network round trip: nothing resolves synchronously.
    return Promise.resolve().then(() => this.execute()).then(onFulfilled, onRejected);
  }

  private describe(): RequestLogEntry {
    const body = this.op === 'select' || this.op === 'delete' ? null : this.payload;
    const rows = Array.isArray(body) ? body.length : body ? 1 : 0;
    return {
      table: this.table,
      op: this.op,
      rows,
      bytes: body ? JSON.stringify(body).length : 0,
      filters: this.filters.map((f) => `${f.col}=${f.op}.${f.val}`),
      onConflict: this.onConflict,
      columns: this.op === 'select' ? (this.projection ? this.projection.join(',') : '*') : undefined,
      range: this.rangeFrom != null ? [this.rangeFrom, this.rangeTo!] : undefined,
      limit: this.limitN ?? undefined,
    };
  }

  private execute(): { data: any; error: PgError | null; count?: number | null; status: number } {
    const req = this.describe();
    const injected = this.sb.takeInjection(req);
    if (injected) {
      req.error = injected;
      this.sb.requests.push(req);
      return { data: null, error: injected, count: null, status: 400 };
    }

    const res = this.op === 'select' ? this.runSelect(req)
      : this.op === 'insert' || this.op === 'upsert' ? this.runWrite(req)
      : this.op === 'update' ? this.runUpdate(req)
      : this.runDelete(req);

    if (res.error) req.error = res.error;
    this.sb.requests.push(req);
    return res;
  }

  /** Deep-copied rows, cut down to the select list. */
  private project(rows: Row[]): Row[] {
    const cols = this.projection;
    if (!cols) return clone(rows);
    return rows.map((r) => {
      const out: Row = {};
      for (const c of cols) out[c] = r[c] === undefined ? null : clone(r[c]);
      return out;
    });
  }

  private matching(): Row[] {
    return this.sb.tableRows(this.table).filter((r) => this.filters.every((f) => f.test(r)));
  }

  private runSelect(req: RequestLogEntry) {
    let rows = this.matching();
    if (this.orders.length) {
      rows = [...rows].sort((a, b) => {
        for (const o of this.orders) {
          const x = a[o.col], y = b[o.col];
          if (x == null || y == null) {
            if (x == null && y == null) continue;
            return (x == null) === o.nullsFirst ? -1 : 1;
          }
          const c = cmp(x, y);
          if (c !== 0) return o.asc ? c : -c;
        }
        return 0;
      });
    }
    const total = rows.length;
    const from = this.rangeFrom ?? 0;
    rows = rows.slice(from, this.takeN != null ? from + this.takeN : undefined);
    // ⚠️ THE SERVER CAP, applied after the client's own limit/range.
    if (this.sb.maxRows != null) rows = rows.slice(0, this.sb.maxRows);

    const count = this.countMode ? total : null;
    if (this.head) { req.rows = 0; return { data: null, error: null, count, status: 200 }; }

    const data = this.project(rows);
    req.rows = data.length;
    req.bytes = JSON.stringify(data).length;
    if (this.singleMode) {
      if (data.length > 1 || (this.singleMode === 'one' && data.length === 0)) {
        return {
          data: null,
          error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' },
          count, status: 406,
        };
      }
      return { data: data[0] ?? null, error: null, count, status: 200 };
    }
    return { data, error: null, count, status: 200 };
  }

  private runWrite(req: RequestLogEntry) {
    const input = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}];
    // postgrest-js: an ARRAY body declares the union of its keys as the column
    // list, and a key a row lacks is written as NULL (defaultToNull). A single
    // object declares only its own keys.
    const columns = Array.isArray(this.payload)
      ? [...new Set(input.flatMap((r) => Object.keys(r)))]
      : Object.keys(input[0] ?? {});
    req.columns = columns.join(',');
    const rows = input.map((r) => {
      const full: Row = {};
      for (const c of columns) full[c] = r[c] === undefined ? null : clone(r[c]);
      return full;
    });

    const key = (this.onConflict ?? this.sb.primaryKey(this.table)).split(',').map((s) => s.trim());
    const table = this.sb.tableRows(this.table);
    // ⚠️ A NULL KEY COMPONENT NEVER CONFLICTS, AS IN SQL (NULL = NULL is not
    // true). Without this, a table whose key is not in primaryKeys keys every
    // row as [null] and the second insert is a false 23505.
    const keyOf = (r: Row): string | null =>
      key.some((k) => r[k] == null) ? null : JSON.stringify(key.map((k) => r[k]));

    // ⚠️ ONE REQUEST IS ONE STATEMENT, SO IT FAILS WHOLE. Every refusal is
    // decided before the first row is written, as Postgres would roll back.
    if (this.op === 'insert') {
      const held = new Set(table.map(keyOf));
      held.delete(null);
      for (const r of rows) {
        const k = keyOf(r);
        if (k == null) continue;
        if (held.has(k)) {
          return {
            data: null, status: 409, count: null,
            error: { message: `duplicate key value violates unique constraint "${this.table}_pkey"`, code: '23505' },
          };
        }
        held.add(k);
      }
    }
    // Postgres refuses one upsert that touches the same conflict key twice.
    if (this.op === 'upsert' && !this.ignoreDuplicates) {
      const seen = new Set<string>();
      for (const r of rows) {
        const k = keyOf(r);
        if (k == null) continue;
        if (seen.has(k)) {
          return {
            data: null, status: 500, count: null,
            error: { message: 'ON CONFLICT DO UPDATE command cannot affect row a second time', code: '21000' },
          };
        }
        seen.add(k);
      }
    }

    const written: Row[] = [];
    const stamp = new Date(this.sb.clock()).toISOString();
    for (const r of rows) {
      const k = keyOf(r);
      const existing = k == null ? undefined : table.find((t) => keyOf(t) === k);
      if (existing) {
        if (this.ignoreDuplicates) continue;
        // ⚠️ MERGE ONLY THE DECLARED COLUMNS; synced_at keeps its INSERT value
        // unless the payload itself names it.
        Object.assign(existing, r);
        written.push(existing);
      } else {
        const fresh: Row = { synced_at: stamp, ...r };
        if (r.synced_at == null) fresh.synced_at = stamp;
        table.push(fresh);
        written.push(fresh);
      }
    }
    return {
      data: this.returning ? this.project(written) : null,
      error: null,
      count: this.countMode ? written.length : null,
      status: 201,
    };
  }

  private runUpdate(req: RequestLogEntry) {
    const patch = (this.payload ?? {}) as Row;
    const hit = this.matching();
    for (const r of hit) Object.assign(r, clone(patch));
    req.rows = hit.length;
    return { data: this.returning ? this.project(hit) : null, error: null, count: null, status: 200 };
  }

  private runDelete(req: RequestLogEntry) {
    const hit = new Set(this.matching());
    const table = this.sb.tableRows(this.table);
    const kept = table.filter((r) => !hit.has(r));
    table.length = 0;
    table.push(...kept);
    req.rows = hit.size;
    return { data: this.returning ? this.project([...hit]) : null, error: null, count: null, status: 200 };
  }
}

/* ------------------------------------------------------------------ */
/* the client                                                          */
/* ------------------------------------------------------------------ */

export class FakeSupabase {
  /** Server-side rows, per table. Seed directly or with `seed()`. */
  readonly tables = new Map<string, Row[]>();
  /** Every request, in order. */
  readonly requests: RequestLogEntry[] = [];
  maxRows: number | null;
  clock: () => number;
  userId: string | null;
  private injections: Injection[] = [];
  private pks: Record<string, string>;
  private channels: { topic: string; subscribed: boolean }[] = [];

  constructor(opts: FakeSupabaseOptions = {}) {
    this.maxRows = opts.maxRows === undefined ? 1000 : opts.maxRows;
    this.clock = opts.clock ?? (() => Date.now());
    this.userId = opts.userId === undefined ? 'owner-1' : opts.userId;
    this.pks = opts.primaryKeys ?? {};
  }

  from(table: string): Query { return new Query(this, table); }

  /* ---- test-side helpers --------------------------------------------- */

  tableRows(table: string): Row[] {
    let t = this.tables.get(table);
    if (!t) { t = []; this.tables.set(table, t); }
    return t;
  }

  /** A deep copy of a table, for assertions that must not alias server state. */
  rows(table: string): Row[] { return clone(this.tableRows(table)); }

  /**
   * Put rows on the server as if another client had inserted them. synced_at
   * is stamped from the clock unless the row carries its own.
   */
  seed(table: string, rows: Row[]): void {
    const stamp = new Date(this.clock()).toISOString();
    for (const r of rows) this.tableRows(table).push({ synced_at: stamp, ...clone(r) });
  }

  primaryKey(table: string): string { return this.pks[table] ?? 'id'; }

  /** Fail the next matching request(s) with `error`, resolved, never thrown. */
  inject(i: Injection): void { this.injections.push({ times: 1, ...i }); }

  /** Shorthand: fail `times` (default 1) requests of `op` on `table`. */
  fail(table: string, op: Op, error: PgError | string, times = 1): void {
    this.inject({ table, op, times, error: typeof error === 'string' ? { message: error } : error });
  }

  clearInjections(): void { this.injections = []; }

  /** @internal - the builder asks whether this request should fail. */
  takeInjection(req: RequestLogEntry): PgError | null {
    const i = this.injections.find((x) => x.table === req.table && x.op === req.op
      && (x.times ?? 1) > 0 && (!x.when || x.when(req)));
    if (!i) return null;
    i.times = (i.times ?? 1) - 1;
    return i.error;
  }

  /** Requests filtered by table and/or op. */
  log(table?: string, op?: Op): RequestLogEntry[] {
    return this.requests.filter((r) => (!table || r.table === table) && (!op || r.op === op));
  }

  /** Total rows SENT to `table` across every write request. */
  sentRows(table: string): number {
    return this.log(table).filter((r) => r.op !== 'select' && r.op !== 'delete' && !r.error)
      .reduce((n, r) => n + r.rows, 0);
  }

  /* ---- the auth / storage / realtime surface the app touches ---------- */

  readonly auth = {
    getSession: async () => ({
      data: { session: this.userId ? { user: { id: this.userId }, access_token: 'fake' } : null },
      error: null,
    }),
    getUser: async () => ({
      data: { user: this.userId ? { id: this.userId } : null },
      error: this.userId ? null : { message: 'Auth session missing!' },
    }),
    onAuthStateChange: (_cb: (event: string, session: unknown) => void) => ({
      data: { subscription: { unsubscribe: () => {} } },
    }),
    refreshSession: async () => ({ data: {}, error: null }),
    signOut: async () => { this.userId = null; return { error: null }; },
  };

  /** Signed URLs are `fake://<bucket>/<path>?ttl=<s>`; inject failures with fail('storage:<bucket>', 'select'). */
  readonly storage = {
    from: (bucket: string) => ({
      createSignedUrl: async (path: string, ttl: number) => {
        const req: RequestLogEntry = { table: `storage:${bucket}`, op: 'select', rows: 1, bytes: path.length, filters: [path] };
        const err = this.takeInjection(req);
        if (err) req.error = err;
        this.requests.push(req);
        return err
          ? { data: null, error: err }
          : { data: { signedUrl: `fake://${bucket}/${path}?ttl=${ttl}` }, error: null };
      },
    }),
  };

  channel(name: string) {
    const ch = {
      topic: `realtime:${name}`,
      subscribed: false,
      on: (..._a: unknown[]) => ch,
      subscribe: () => { ch.subscribed = true; return ch; },
      unsubscribe: async () => { ch.subscribed = false; return 'ok'; },
    };
    this.channels.push(ch);
    return ch;
  }
  getChannels() { return [...this.channels]; }
  async removeChannel(ch: { topic: string }) {
    this.channels = this.channels.filter((c) => c !== ch);
    return 'ok';
  }
}

/**
 * The shape of src/lib/supabase.ts, backed by `fake` - for
 * `jest.doMock('../src/lib/supabase', () => supabaseModule(fake))`.
 * Pass null for an unconfigured cloud (the app's offline default).
 */
export function supabaseModule(fake: FakeSupabase | null) {
  return {
    supabase: () => fake,
    isCloudConfigured: () => fake != null,
    ensureSession: async () => fake?.userId ?? null,
    signOutCloud: async () => { await fake?.auth.signOut(); },
  };
}
