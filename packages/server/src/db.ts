// Database access. One small interface over two drivers:
//   - PGlite: PostgreSQL compiled to WebAssembly, running inside Node. Used for local development
//     (data in ./data/pglite) and for tests (in memory). Nothing to install.
//   - pg: a real PostgreSQL server, used when DATABASE_URL is set (deployment).
// Both speak the same SQL, so the schema and queries are shared.
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  /** Run `fn` in a transaction: committed if it resolves, rolled back if it throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openPglite(dataDir?: string): Promise<Db> {
  const lite = dataDir ? new PGlite(dataDir) : new PGlite();
  await lite.waitReady;
  // PGlite is a single connection, so transactions are serialized through this queue.
  let chain: Promise<unknown> = Promise.resolve();
  const query = async <T>(sql: string, params: unknown[] = []) => (await lite.query<T>(sql, params)).rows;
  return {
    query,
    tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
      const run = chain.then(() => lite.transaction(async (t) => fn({ query: async <R>(s: string, p: unknown[] = []) => (await t.query<R>(s, p)).rows })));
      chain = run.catch(() => undefined);
      return run;
    },
    close: () => lite.close(),
  };
}

export async function openPostgres(url: string): Promise<Db> {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  await pool.query('select 1');
  return {
    query: async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const out = await fn({ query: async <R>(s: string, p: unknown[] = []) => (await client.query(s, p)).rows as R[] });
        await client.query('commit');
        return out;
      } catch (e) {
        await client.query('rollback');
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

// ---------- Schema ----------

const MIGRATIONS: string[] = [
  `create table users (
     id uuid primary key,
     username text not null,
     username_lower text not null unique,
     pass_hash text,                       -- null for house bots, which cannot log in
     is_bot boolean not null default false,
     rating integer not null default 1000,
     games integer not null default 0,
     last_daily_win text,                  -- UTC date of the last first-win-of-the-day bonus
     created_at timestamptz not null default now()
   );
   create table sessions (
     token_hash text primary key,
     user_id uuid not null references users(id) on delete cascade,
     expires_at timestamptz not null
   );
   create table profiles (
     user_id uuid primary key references users(id) on delete cascade,
     data jsonb not null,
     updated_at timestamptz not null default now()
   );
   create table builds (
     id uuid primary key,
     user_id uuid not null references users(id) on delete cascade,
     name text not null,
     graph jsonb not null,
     updated_at timestamptz not null default now()
   );
   create index builds_user on builds(user_id);
   -- The build a player defends with in ranked: a snapshot locked when they last queued.
   create table defenses (
     user_id uuid primary key references users(id) on delete cascade,
     level integer not null,
     snapshot jsonb not null,
     updated_at timestamptz not null default now()
   );
   create table matches (
     id uuid primary key,
     kind text not null,                   -- 'ranked' or 'challenge'
     created_at timestamptz not null default now(),
     record jsonb not null,                -- everything needed to replay: sim version, seed, both snapshots
     a_user uuid references users(id) on delete set null,
     b_user uuid references users(id) on delete set null,
     winner integer not null,              -- 0, 1, or -1 for a draw
     reason text not null,
     end_tick integer not null,
     state_hash text not null,
     a_rating integer, a_delta integer,
     b_rating integer, b_delta integer,
     reward jsonb                          -- what robot A's owner earned
   );
   create index matches_a on matches(a_user, created_at desc);
   create index matches_b on matches(b_user, created_at desc);`,
];

export async function migrate(db: Db): Promise<void> {
  await db.query('create table if not exists schema_version (version integer not null)');
  const rows = await db.query<{ version: number }>('select version from schema_version');
  let version = rows[0]?.version ?? 0;
  if (rows.length === 0) await db.query('insert into schema_version (version) values (0)');
  for (; version < MIGRATIONS.length; version++) {
    const sql = MIGRATIONS[version];
    await db.tx(async (q) => {
      for (const stmt of sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) await q.query(stmt);
      await q.query('update schema_version set version = $1', [version + 1]);
    });
  }
}
