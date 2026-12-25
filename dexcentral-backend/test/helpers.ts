/**
 * Test helpers: start the app against the test database as the restricted app
 * role (exactly like production), and seed data as the owner.
 */
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { folderStore, type FileStore } from '../src/modules/files/store.js';
import { createPool } from '../src/db/pool.js';
import { hashPassword } from '../src/modules/auth/auth.service.js';
import { testUrls } from './urls.js';

export const PASSWORD = 'correct-horse-battery';

export interface TestEnv {
  app: FastifyInstance;
  owner: pg.Pool;
  close: () => Promise<void>;
}

export async function startTestApp(files?: FileStore): Promise<TestEnv> {
  const folder = await mkdtemp(path.join(tmpdir(), 'dx-files-'));
  const urls = testUrls();
  const db = createPool(urls.app);
  const owner = new pg.Pool({ connectionString: urls.owner });
  const app = await buildApp({
    db, files: files ?? folderStore(folder), logLevel: 'silent', loginLimitPerIp: 10_000, corsOrigins: ['http://localhost:3000'],
    auth: { jwtSecret: 'test-secret-that-is-at-least-32-characters', accessTokenMinutes: 15, sessionHours: 12 },
  });
  return { app, owner, close: async () => { await app.close(); await db.end(); await owner.end(); await rm(folder, { recursive: true }); } };
}

const uniq = () => randomBytes(4).toString('hex');

/** A client with one client admin. Seeded as owner because no admin exists yet to do it via the API. */
export async function seedClient(owner: pg.Pool, label = 'T') {
  const code = `${label}${uniq()}`.toUpperCase().slice(0, 10);
  const c = await owner.query<{ id: string }>(`insert into clients (code, name) values ($1, $2) returning id`, [code, `Client ${code}`]);
  const clientId = c.rows[0]!.id;
  const email = `admin.${code.toLowerCase()}@example.com`;
  const u = await owner.query<{ id: string }>(
    `insert into users (client_id, email, full_name, role_key, password_hash, access_valid_from)
     values ($1, $2, 'Client Admin', 'client-admin', $3, now() - interval '1 day') returning id`,
    [clientId, email, await hashPassword(PASSWORD)],
  );
  return { clientId, adminId: u.rows[0]!.id, adminEmail: email };
}

export async function login(app: FastifyInstance, email: string, password = PASSWORD) {
  const res = await app.inject({ method: 'POST', url: '/api/v2/auth/login', payload: { email, password } });
  return { status: res.statusCode, token: res.json().token as string | undefined, body: res.json() };
}

export function as(token: string) {
  return { authorization: `Bearer ${token}` };
}

export const PDF = Buffer.from('%PDF-1.4\n% a test document\n%%EOF\n');

export const upload = (app: FastifyInstance, token: string, name = 'report.pdf', content: Buffer = PDF) =>
  app.inject({
    method: 'POST', url: '/api/v2/files', payload: content,
    headers: { ...as(token), 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) },
  });

/** Uploads a document and returns it as the evidence of a step. */
export const evidenceFrom = async (app: FastifyInstance, token: string, name?: string) =>
  [{ fileId: (await upload(app, token, name)).json().id as string }];

export const ago = (days: number) => new Date(Date.now() - days * 86400_000).toISOString();
export const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toISOString();
export const randomImo = () => String(1000000 + Math.floor(Math.random() * 8999999));
export const randomCode = () => randomBytes(3).toString('hex').toUpperCase().slice(0, 4).replace(/[^A-Z0-9]/g, 'X');
