import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { buildApp } from './app.js';

const config = loadConfig();
const db = createPool(config.DATABASE_URL);
const app = await buildApp({
  db,
  logLevel: config.LOG_LEVEL,
  corsOrigins: config.CORS_ORIGINS,
  trustProxyHops: config.TRUST_PROXY_HOPS,
  auth: { jwtSecret: config.JWT_SECRET, accessTokenMinutes: config.ACCESS_TOKEN_MINUTES, sessionHours: config.SESSION_HOURS },
});

const shutdown = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: config.PORT, host: '0.0.0.0' });
