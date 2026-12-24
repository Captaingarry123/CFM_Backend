/** The migration task sets the app role's password from the app's connection string. */
import { afterAll, expect, it } from 'vitest';
import pg from 'pg';
import { migrationUrlFromEnv, syncAppRolePassword } from '../src/db/migrate.js';
import { testUrls } from './urls.js';

const urls = testUrls();
const host = new URL(urls.app).host;

afterAll(async () => {
  // Put the test password back for the other test files.
  const c = new pg.Client({ connectionString: urls.owner });
  await c.connect();
  await c.query(`alter role dexcentral_app login password 'test_app'`);
  await c.end();
});

it('sets the password so the app can sign in with it, and quotes it safely', async () => {
  const pw = `long-pass'word"with;quotes-${Date.now()}`;
  await syncAppRolePassword(urls.owner, `postgres://dexcentral_app:${encodeURIComponent(pw)}@${host}/dexcentral_test`);
  const c = new pg.Client({ connectionString: `postgres://dexcentral_app:${encodeURIComponent(pw)}@${host}/dexcentral_test` });
  await c.connect();
  expect((await c.query('select current_user as u')).rows[0].u).toBe('dexcentral_app');
  await c.end();
});

it('refuses a short password or another user', async () => {
  await expect(syncAppRolePassword(urls.owner, `postgres://dexcentral_app:short@${host}/x`)).rejects.toThrow(/24 characters/);
  await expect(syncAppRolePassword(urls.owner, `postgres://postgres:${'x'.repeat(30)}@${host}/x`)).rejects.toThrow(/dexcentral_app/);
});

it('builds the owner URL from the RDS-managed password, escaping special characters', () => {
  expect(migrationUrlFromEnv({ MIGRATION_DB_HOST: 'db.example', MIGRATION_DB_USER: 'dexcentral_owner', MIGRATION_DB_PASSWORD: 'p@ss:/w#rd' }))
    .toBe('postgres://dexcentral_owner:p%40ss%3A%2Fw%23rd@db.example:5432/dexcentral?sslmode=require');
  expect(migrationUrlFromEnv({ MIGRATION_DATABASE_URL: 'postgres://x' })).toBe('postgres://x');
  expect(() => migrationUrlFromEnv({})).toThrow(/MIGRATION_DB_HOST/);
});
