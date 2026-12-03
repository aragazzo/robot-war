// Server entry point. Runs the API, and serves the built client from packages/client/dist.
//
// Environment:
//   PORT            port to listen on (default 8787)
//   DATABASE_URL    PostgreSQL connection string; without it, PGlite stores data in ./data/pglite
//   DATA_DIR        where PGlite keeps its files (default ./data/pglite)
//   SECURE_COOKIES  "1" when served over HTTPS
//   TRUST_PROXY     "1" behind a reverse proxy that sets X-Forwarded-For
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app';
import { migrate, openPglite, openPostgres } from './db';
import { seedBots } from './game';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');

const url = process.env.DATABASE_URL;
const started = Date.now();
const secs = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
// Starting the database can take a while (the very first PGlite start creates about a thousand
// files), so say what is happening instead of sitting silent.
const waiting = setInterval(() => console.log(`Still starting the database (${secs()})...`), 15000);
let db;
if (url) {
  console.log('Connecting to PostgreSQL...');
  db = await openPostgres(url);
  console.log(`Database: PostgreSQL (${secs()})`);
} else {
  const dir = resolve(root, process.env.DATA_DIR ?? 'data/pglite');
  const fresh = !existsSync(resolve(dir, 'PG_VERSION'));
  console.log(
    fresh
      ? `Creating the database in ${dir}. This happens once and can take a minute (longer if antivirus scans each new file)...`
      : `Opening the database in ${dir}...`,
  );
  mkdirSync(dir, { recursive: true });
  db = await openPglite(dir);
  console.log(`Database: PGlite in ${dir} (${secs()})`);
}
await migrate(db);
await seedBots(db);
clearInterval(waiting);

const app = createApp(db, { secureCookies: process.env.SECURE_COOKIES === '1', trustProxy: process.env.TRUST_PROXY === '1' });

// The built client, when there is one (npm run build). In development Vite serves it instead.
const dist = resolve(root, 'packages/client/dist');
if (existsSync(dist)) {
  const rel = relative(process.cwd(), dist) || '.';
  app.use('/*', serveStatic({ root: rel }));
  app.get('*', serveStatic({ root: rel, path: 'index.html' }));
}

const port = Number(process.env.PORT ?? 8787);
const server = serve({ fetch: app.fetch, port }, (info) => console.log(`Robot Battle Maze server on http://localhost:${info.port}`));

const stop = async () => {
  server.close();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
