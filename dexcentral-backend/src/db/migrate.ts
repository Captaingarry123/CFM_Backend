/**
 * Minimal migration runner: applies src/db/migrations/*.sql in name order, each
 * in its own transaction, and records it in schema_migrations.
 * Why not a migration library: plain SQL files are easier for the next developer
 * to read and review, and the runner is 40 lines.
 * Run as the table owner (MIGRATION_DATABASE_URL), never as the app role.
 */
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export async function migrate(connectionString: string, log: (m: string) => void = console.log): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
    const done = new Set((await client.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(dir, file), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into schema_migrations (name) values ($1)', [file]);
        await client.query('commit');
        log(`applied ${file}`);
      } catch (err) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
}

/**
 * The owner connection for migrations. Locally: MIGRATION_DATABASE_URL.
 * In AWS: host, user and password come separately, the password straight from
 * the RDS-managed secret. AWS rotates that password, so a copied URL would
 * break within days; reading the managed secret on every run never goes stale.
 */
export function migrationUrlFromEnv(env: NodeJS.ProcessEnv): string {
  if (env.MIGRATION_DATABASE_URL) return env.MIGRATION_DATABASE_URL;
  const { MIGRATION_DB_HOST: host, MIGRATION_DB_USER: user, MIGRATION_DB_PASSWORD: password } = env;
  if (!host || !user || !password) throw new Error('Set MIGRATION_DATABASE_URL, or MIGRATION_DB_HOST + MIGRATION_DB_USER + MIGRATION_DB_PASSWORD');
  const name = env.MIGRATION_DB_NAME ?? 'dexcentral';
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:5432/${name}?sslmode=require`;
}

/**
 * Sets the restricted app role's password from the app's own connection string.
 * WHY: in AWS that string lives only in Secrets Manager. The migration task gets
 * the same secret, so the password is set from the one place it is stored and
 * no person has to type it into a database session.
 */
export async function syncAppRolePassword(ownerUrl: string, appUrl: string | undefined): Promise<void> {
  if (!appUrl) return;
  const u = new URL(appUrl);
  const password = decodeURIComponent(u.password);
  if (decodeURIComponent(u.username) !== 'dexcentral_app') throw new Error('APP_DATABASE_URL must use the dexcentral_app user');
  if (password.length < 24) throw new Error('The app database password must be at least 24 characters');
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    // DDL cannot take bind parameters; format(%L) quotes the value safely inside the database.
    const { rows } = await client.query<{ sql: string }>(`select format('alter role dexcentral_app login password %L', $1::text) as sql`, [password]);
    await client.query(rows[0]!.sql);
    console.log('app role password set');
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const url = migrationUrlFromEnv(process.env);
  migrate(url)
    .then(() => syncAppRolePassword(url, process.env.APP_DATABASE_URL))
    .catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
