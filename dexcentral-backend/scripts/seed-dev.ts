/**
 * Local development seed: one demo ship-management client with the HR & Crewing
 * chain (admin, crewing officer, crew superintendent, crewing manager), the
 * management and technical chain (md, fleet, tech, ops, techsupt), three vessels
 * and a team. Lets frontend portals sign in to v2.
 *
 * LOCAL ONLY. Refuses to run unless DEV_SEED=1, and takes the password from
 * DEV_SEED_PASSWORD (12+ characters): no password is written in code.
 *
 *   DEV_SEED=1 DEV_SEED_PASSWORD='...' \
 *   MIGRATION_DATABASE_URL=postgres://dexcentral_owner:...@localhost/dexcentral \
 *   DATABASE_URL=postgres://dexcentral_app:...@localhost/dexcentral \
 *   npx tsx scripts/seed-dev.ts
 *
 * Everything after the first admin goes through the real API (in-process), so
 * the seed obeys the same rules and audit trail as a person using the admin panel.
 */
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db/pool.js';
import { hashPassword } from '../src/modules/auth/auth.service.js';

if (process.env.DEV_SEED !== '1') throw new Error('Set DEV_SEED=1 to confirm this is a local development database');
const password = process.env.DEV_SEED_PASSWORD ?? '';
if (password.length < 12) throw new Error('Set DEV_SEED_PASSWORD (at least 12 characters)');
const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
if (!ownerUrl || !appUrl) throw new Error('Set MIGRATION_DATABASE_URL and DATABASE_URL');

const owner = new pg.Pool({ connectionString: ownerUrl });
const db = createPool(appUrl);
const app = await buildApp({ db, logLevel: 'warn', auth: { jwtSecret: 'seed-only-'.padEnd(40, 'x'), accessTokenMinutes: 15, sessionHours: 1 } });

const domain = 'demo-ship-management.example';
const since = new Date(Date.now() - 86400_000).toISOString();

const existing = await owner.query(`select id from clients where code = 'DEMOSM'`);
if (existing.rowCount) {
  console.log('Demo client already exists; nothing to do.');
} else {
  const c = await owner.query<{ id: string }>(`insert into clients (code, name) values ('DEMOSM', 'Demo Ship Management') returning id`);
  await owner.query(
    `insert into users (client_id, email, full_name, role_key, password_hash, access_valid_from)
     values ($1, $2, 'Demo Admin', 'client-admin', $3, $4)`,
    [c.rows[0]!.id, `admin@${domain}`, await hashPassword(password), since]);

  const call = async (token: string | null, method: 'POST', url: string, payload: unknown) => {
    const res = await app.inject({ method, url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
    if (res.statusCode >= 300) throw new Error(`${url}: ${res.statusCode} ${res.body}`);
    return res.json();
  };
  const admin = (await call(null, 'POST', '/api/v2/auth/login', { email: `admin@${domain}`, password })).token as string;

  const people: Record<string, string> = {};
  for (const [key, name, role] of [
    ['officer', 'Demo Crewing Officer', 'crewing-officer'],
    ['supt', 'Demo Crew Superintendent', 'crew-supt'],
    ['manager', 'Demo Crewing Manager', 'crewing-manager'],
    ['md', 'Demo Managing Director', 'md-director'],
    ['fleet', 'Demo Fleet Director', 'fleet-director'],
    ['tech', 'Demo Technical Director', 'tech-director'],
    ['ops', 'Demo Operations Manager', 'ops-manager'],
    ['techsupt', 'Demo Technical Superintendent', 'tech-superintendent'],
    ['vendor', 'Demo Vendor Manager', 'vendor-manager'],
    ['compliance', 'Demo Compliance Officer', 'compliance-officer'],
    ['risk', 'Demo Risk & Compliance Manager', 'risk-compliance-manager'],
  ] as const) {
    const u = await call(admin, 'POST', '/api/v2/admin/users', {
      email: `${key}@${domain}`, fullName: name, roleKey: role, temporaryPassword: password, accessValidFrom: since,
    });
    people[key] = u.id;
  }

  const vessels: string[] = [];
  for (const [code, imo, name] of [['DMAU', '9900001', 'MV Demo Aurora'], ['DMBO', '9900002', 'MV Demo Borealis'], ['DMCY', '9900003', 'MV Demo Cygnus']]) {
    vessels.push((await call(admin, 'POST', '/api/v2/admin/vessels', { code, imo, name })).id);
  }
  await call(admin, 'POST', '/api/v2/admin/vessel-assignments/bulk', { userId: people.officer, areaCode: 'CRW', vesselIds: vessels, validFrom: since });
  await call(admin, 'POST', '/api/v2/admin/vessel-assignments/bulk', { userId: people.techsupt, areaCode: 'TEC', vesselIds: vessels, validFrom: since });
  await call(admin, 'POST', '/api/v2/admin/teams', { name: 'Demo Crewing Team', departmentCode: 'CRW', leadUserId: people.supt, memberIds: [people.officer] });

  console.log(`Seeded. Sign in with admin@, officer@, supt@, manager@, md@, fleet@, tech@, ops@, techsupt@, vendor@, compliance@ or risk@${domain} and DEV_SEED_PASSWORD.`);
}

await app.close();
await db.end();
await owner.end();
