/**
 * Creates a fresh test database once per test run, with the same two roles as
 * production (owner for migrations, restricted app role for the API), and runs
 * all migrations. Needs a PostgreSQL superuser URL in TEST_ADMIN_DATABASE_URL
 * (default: local postgres/postgres). CI provides one with a postgres service.
 */
import pg from 'pg';
import { migrate } from '../src/db/migrate.js';
import { testUrls } from './urls.js';

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'dexcentral_test';

export default async function setup() {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${DB}' and pid <> pg_backend_pid()`);
  await admin.query(`drop database if exists ${DB}`);
  await admin.query(`do $$ begin
    if not exists (select 1 from pg_roles where rolname='dexcentral_owner') then create role dexcentral_owner login password 'test_owner' createrole; end if;
    if not exists (select 1 from pg_roles where rolname='dexcentral_app') then create role dexcentral_app login password 'test_app'; end if;
  end $$`);
  await admin.query(`alter role dexcentral_owner login password 'test_owner'`);
  await admin.query(`alter role dexcentral_app login password 'test_app'`);
  // In AWS the owner creates dexcentral_app (migration 002), which on PostgreSQL 16 gives it
  // admin rights over that role. Mirror that, so the password-setting step can be tested.
  await admin.query(`grant dexcentral_app to dexcentral_owner with admin option, inherit false, set false`);
  await admin.query(`create database ${DB} owner dexcentral_owner`);
  await admin.end();

  const u = new URL(ADMIN_URL);
  const host = `${u.hostname}:${u.port || 5432}`;
  const dbAdmin = new pg.Client({ connectionString: `postgres://${u.username}:${u.password}@${host}/${DB}` });
  await dbAdmin.connect();
  await dbAdmin.query('create extension if not exists pgcrypto; create extension if not exists btree_gist;');
  await dbAdmin.end();

  await migrate(testUrls().owner, () => {});
}
