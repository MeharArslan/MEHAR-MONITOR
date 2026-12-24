import { loadConfig } from './config.js';
import { makeDb, migrate } from './db.js';
import { buildApp } from './app.js';
const cfg = loadConfig(), db = makeDb(cfg.databaseUrl);
await migrate(db);
const app = await buildApp({ db, cfg });
await app.hub.boot(); await app.listen({ host: cfg.host, port: cfg.port });
const clean = () => app.cleanup().catch((e) => app.log.error(e)); clean(); setInterval(clean, 6 * 3600e3);
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, async () => { await app.close(); await db.close(); process.exit(0); });
