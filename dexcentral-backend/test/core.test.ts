/**
 * Phase 1 core: sign-in with access dates, client isolation, vessels,
 * portfolios with leave cover, audit trail, reference numbers.
 * Runs against a real PostgreSQL as the restricted app role, like production.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ago, ahead, as, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';
import { withContext } from '../src/db/context.js';
import { createPool } from '../src/db/pool.js';
import { nextReference } from '../src/modules/references/reference.service.js';
import { testUrls } from './urls.js';

let env: TestEnv;
let A: Awaited<ReturnType<typeof seedClient>>;
let B: Awaited<ReturnType<typeof seedClient>>;
let tokenA: string;
let tokenB: string;

beforeAll(async () => {
  env = await startTestApp();
  A = await seedClient(env.owner, 'A');
  B = await seedClient(env.owner, 'B');
  tokenA = (await login(env.app, A.adminEmail)).token!;
  tokenB = (await login(env.app, B.adminEmail)).token!;
});
afterAll(async () => env.close());

async function createUser(token: string, over: Record<string, unknown> = {}) {
  const email = `u${Math.random().toString(36).slice(2, 10)}@example.com`;
  const res = await env.app.inject({
    method: 'POST', url: '/api/v2/admin/users', headers: as(token),
    payload: { email, fullName: 'Test Person', roleKey: 'crewing-officer', temporaryPassword: PASSWORD, accessValidFrom: ago(1), ...over },
  });
  return { res, email, id: res.json().id as string };
}

async function createVessel(token: string) {
  const res = await env.app.inject({
    method: 'POST', url: '/api/v2/admin/vessels', headers: as(token),
    payload: { code: randomCode(), imo: randomImo(), name: `MV Test ${Math.random().toString(36).slice(2, 6)}` },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; code: string; imo: string };
}

describe('sign-in and access dates', () => {
  it('rejects a wrong password with a generic message', async () => {
    const r = await login(env.app, A.adminEmail, 'wrong-password');
    expect(r.status).toBe(401);
    expect(r.body.message).toMatch(/incorrect, or this account has no access/);
  });

  it('refuses login before access starts and after it ends', async () => {
    const future = await createUser(tokenA, { accessValidFrom: ahead(3) });
    expect(future.res.statusCode).toBe(201);
    expect((await login(env.app, future.email)).status).toBe(401);

    const past = await createUser(tokenA, { accessValidFrom: ago(10), accessValidUntil: ago(1) });
    expect((await login(env.app, past.email)).status).toBe(401);

    const ok = await createUser(tokenA, { accessValidFrom: ago(1), accessValidUntil: ahead(30) });
    expect((await login(env.app, ok.email)).status).toBe(200);
  });

  it('ends a session immediately when access is ended, and requires a reason', async () => {
    const u = await createUser(tokenA);
    const t = (await login(env.app, u.email)).token!;
    expect((await env.app.inject({ method: 'GET', url: '/api/v2/me', headers: as(t) })).statusCode).toBe(200);

    const noReason = await env.app.inject({ method: 'PATCH', url: `/api/v2/admin/users/${u.id}`, headers: as(tokenA), payload: { status: 'suspended' } });
    expect(noReason.statusCode).toBe(400);

    const suspend = await env.app.inject({
      method: 'PATCH', url: `/api/v2/admin/users/${u.id}`, headers: as(tokenA), payload: { status: 'suspended', reason: 'Left the company' },
    });
    expect(suspend.statusCode).toBe(200);
    expect((await env.app.inject({ method: 'GET', url: '/api/v2/me', headers: as(t) })).statusCode).toBe(401);
  });

  it('logout ends the session', async () => {
    const u = await createUser(tokenA);
    const t = (await login(env.app, u.email)).token!;
    expect((await env.app.inject({ method: 'POST', url: '/api/v2/auth/logout', headers: as(t) })).statusCode).toBe(204);
    expect((await env.app.inject({ method: 'GET', url: '/api/v2/me', headers: as(t) })).statusCode).toBe(401);
  });

  it('locks an account for 15 minutes after 10 failed logins in a row', async () => {
    const u = await createUser(tokenA);
    for (let i = 0; i < 10; i++) expect((await login(env.app, u.email, 'wrong-password')).status).toBe(401);
    const locked = await login(env.app, u.email);
    expect(locked.status).toBe(429);
    expect(locked.body.error).toBe('locked');
  });

  it('rejects requests without a token or with a forged one', async () => {
    expect((await env.app.inject({ method: 'GET', url: '/api/v2/me' })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'GET', url: '/api/v2/me', headers: as('abc.def.ghi') })).statusCode).toBe(401);
  });

  it('does not let a non-admin use the admin panel', async () => {
    const u = await createUser(tokenA);
    const t = (await login(env.app, u.email)).token!;
    expect((await env.app.inject({ method: 'GET', url: '/api/v2/admin/users', headers: as(t) })).statusCode).toBe(403);
  });

  it('keeps emails unique across all clients', async () => {
    const u = await createUser(tokenA);
    const again = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/users', headers: as(tokenB),
      payload: { email: u.email, fullName: 'Copy', roleKey: 'crewing-officer', temporaryPassword: PASSWORD, accessValidFrom: ago(1) },
    });
    expect(again.statusCode).toBe(409);
  });
});

describe('client isolation', () => {
  it('a client admin cannot see or change another client\'s users or vessels', async () => {
    const userB = await createUser(tokenB);
    const vesselB = await createVessel(tokenB);

    expect((await env.app.inject({ method: 'GET', url: `/api/v2/admin/users/${userB.id}`, headers: as(tokenA) })).statusCode).toBe(404);
    expect((await env.app.inject({ method: 'GET', url: `/api/v2/vessels/${vesselB.id}`, headers: as(tokenA) })).statusCode).toBe(404);
    const patch = await env.app.inject({
      method: 'PATCH', url: `/api/v2/admin/users/${userB.id}`, headers: as(tokenA), payload: { status: 'suspended', reason: 'Attempted takeover' },
    });
    expect(patch.statusCode).toBe(404);

    const listA = (await env.app.inject({ method: 'GET', url: '/api/v2/admin/users?pageSize=200', headers: as(tokenA) })).json();
    expect(listA.items.map((u: { id: string }) => u.id)).not.toContain(userB.id);
    const vesselsA = (await env.app.inject({ method: 'GET', url: '/api/v2/vessels?pageSize=200', headers: as(tokenA) })).json();
    expect(vesselsA.items.map((v: { id: string }) => v.id)).not.toContain(vesselB.id);

    const histB = await env.app.inject({ method: 'GET', url: `/api/v2/audit?entityType=vessel&entityId=${vesselB.id}`, headers: as(tokenA) });
    expect(histB.statusCode).toBe(404);
  });

  it('the database itself hides other clients\' rows even without a WHERE clause', async () => {
    const pool = createPool(testUrls().app);
    try {
      const rows = await withContext(pool, { clientId: A.clientId, userId: A.adminId }, async (tx) => (await tx.query('select client_id from users')).rows);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.client_id === A.clientId)).toBe(true);
      const none = await withContext(pool, { clientId: null, userId: null }, async (tx) => (await tx.query('select count(*)::int as n from vessels')).rows[0].n);
      expect(none).toBe(0);
    } finally {
      await pool.end();
    }
  });

  it('cannot assign a vessel or user from another client', async () => {
    const vesselB = await createVessel(tokenB);
    const userA = await createUser(tokenA);
    const res = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/vessel-assignments', headers: as(tokenA),
      payload: { vesselId: vesselB.id, userId: userA.id, areaCode: 'CRW', validFrom: ago(1) },
    });
    expect([400, 404]).toContain(res.statusCode);
  });
});

describe('vessels', () => {
  it('rejects duplicate IMO numbers, bad codes, and identity changes without a reason', async () => {
    const v = await createVessel(tokenA);
    const dup = await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessels', headers: as(tokenB), payload: { code: 'ZZZZ', imo: v.imo, name: 'Copy' } });
    expect(dup.statusCode).toBe(409);
    const bad = await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessels', headers: as(tokenA), payload: { code: 'TOOLONG', imo: '123', name: 'X' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().details.map((d: { field: string }) => d.field)).toEqual(['code', 'imo', 'name']);
    const noReason = await env.app.inject({ method: 'PATCH', url: `/api/v2/admin/vessels/${v.id}`, headers: as(tokenA), payload: { code: 'NEWC' } });
    expect(noReason.statusCode).toBe(400);
  });
});

describe('vessel portfolios and leave cover', () => {
  it('one owner per vessel and department; officers see only their vessels; cover switches by date', async () => {
    const v1 = await createVessel(tokenA);
    const v2 = await createVessel(tokenA);
    const v3 = await createVessel(tokenA);
    const alice = await createUser(tokenA);
    const bob = await createUser(tokenA);

    const assign = (vesselId: string, userId: string, validFrom = ago(5)) => env.app.inject({
      method: 'POST', url: '/api/v2/admin/vessel-assignments', headers: as(tokenA),
      payload: { vesselId, userId, areaCode: 'CRW', validFrom },
    });
    expect((await assign(v1.id, alice.id)).statusCode).toBe(201);
    expect((await assign(v2.id, alice.id)).statusCode).toBe(201);
    expect((await assign(v3.id, bob.id)).statusCode).toBe(201);
    // A second owner for the same vessel and department at the same time is refused.
    expect((await assign(v1.id, bob.id)).statusCode).toBe(409);
    // A crewing officer cannot own a vessel in the technical area.
    const wrongDept = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/vessel-assignments', headers: as(tokenA),
      payload: { vesselId: v3.id, userId: alice.id, areaCode: 'TEC', validFrom: ago(1) },
    });
    expect(wrongDept.statusCode).toBe(400);

    const ta = (await login(env.app, alice.email)).token!;
    const tb = (await login(env.app, bob.email)).token!;
    const ids = async (t: string) => ((await env.app.inject({ method: 'GET', url: '/api/v2/me/vessels', headers: as(t) })).json().items as { id: string }[]).map((x) => x.id).sort();

    expect(await ids(ta)).toEqual([v1.id, v2.id].sort());
    expect(await ids(tb)).toEqual([v3.id]);
    // Bob cannot open Alice's vessel.
    expect((await env.app.inject({ method: 'GET', url: `/api/v2/vessels/${v1.id}`, headers: as(tb) })).statusCode).toBe(404);

    // Cover that starts in the future changes nothing today.
    const later = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/leave-cover', headers: as(tokenA),
      payload: { userId: alice.id, coverUserId: bob.id, validFrom: ahead(10), validUntil: ahead(20), reason: 'Annual leave in two weeks' },
    });
    expect(later.statusCode).toBe(201);
    expect(await ids(tb)).toEqual([v3.id]);

    // Cover active now: Bob sees Alice's vessels, Alice sees none of them.
    const now = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/leave-cover', headers: as(tokenA),
      payload: { userId: alice.id, coverUserId: bob.id, validFrom: ago(1), validUntil: ahead(5), reason: 'Sick leave this week' },
    });
    expect(now.statusCode).toBe(201);
    expect(now.json().items).toHaveLength(2);
    expect(await ids(tb)).toEqual([v1.id, v2.id, v3.id].sort());
    expect(await ids(ta)).toEqual([]);
    const bobView = (await env.app.inject({ method: 'GET', url: '/api/v2/me/vessels', headers: as(tb) })).json().items;
    expect(bobView.find((x: { id: string }) => x.id === v1.id).coveringForUserId).toBe(alice.id);

    // Cover without a real reason is refused.
    const noReason = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/leave-cover', headers: as(tokenA),
      payload: { userId: bob.id, coverUserId: alice.id, validFrom: ahead(40), validUntil: ahead(45), reason: 'ok' },
    });
    expect(noReason.statusCode).toBe(400);

    // Cover that already ended: everything is back with Alice.
    const v4 = await createVessel(tokenA);
    const carol = await createUser(tokenA);
    const dave = await createUser(tokenA);
    expect((await assign(v4.id, carol.id, ago(30))).statusCode).toBe(201);
    const ended = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/leave-cover', headers: as(tokenA),
      payload: { userId: carol.id, coverUserId: dave.id, validFrom: ago(20), validUntil: ago(10), reason: 'Leave earlier this month' },
    });
    expect(ended.statusCode).toBe(201);
    expect(await ids((await login(env.app, carol.email)).token!)).toEqual([v4.id]);
    expect(await ids((await login(env.app, dave.email)).token!)).toEqual([]);
  });
});

describe('audit trail', () => {
  it('records who, what, why with before/after, and never stores passwords', async () => {
    const u = await createUser(tokenA);
    await env.app.inject({ method: 'PATCH', url: `/api/v2/admin/users/${u.id}`, headers: { ...as(tokenA), 'x-request-id': 'req-test-12345' }, payload: { roleKey: 'crew-supt', reason: 'Promoted to superintendent' } });
    const h = (await env.app.inject({ method: 'GET', url: `/api/v2/audit?entityType=user&entityId=${u.id}`, headers: as(tokenA) })).json().items;
    expect(h.map((x: { action: string }) => x.action)).toEqual(['create', 'access_change']);
    const change = h[1];
    expect(change.actorUserId).toBe(A.adminId);
    expect(change.actorName).toBe('Client Admin');
    expect(change.reason).toBe('Promoted to superintendent');
    expect(change.before.roleKey).toBe('crewing-officer');
    expect(change.after.roleKey).toBe('crew-supt');
    expect(change.requestId).toBe('req-test-12345');
    expect(JSON.stringify(h)).not.toContain('password_hash');
  });

  it('cannot be edited or deleted, and its hash chain verifies', async () => {
    const pool = createPool(testUrls().app);
    try {
      await withContext(pool, { clientId: A.clientId, userId: A.adminId }, async (tx) => {
        const broken = await tx.query('select audit_verify_chain($1) as bad', [A.clientId]);
        expect(broken.rows[0].bad).toBeNull();
      });
      await expect(withContext(pool, { clientId: A.clientId, userId: A.adminId }, (tx) => tx.query(`update audit_log set reason = 'edited'`))).rejects.toThrow();
      await expect(withContext(pool, { clientId: A.clientId, userId: A.adminId }, (tx) => tx.query('delete from audit_log'))).rejects.toThrow();
    } finally {
      await pool.end();
    }
    // Not even the table owner can change history.
    await expect(env.owner.query(`update audit_log set reason = 'edited'`)).rejects.toThrow(/append-only/);
  });
});

describe('reference numbers', () => {
  it('formats shore and vessel references and counts up per scope', async () => {
    const pool = createPool(testUrls().app);
    try {
      const refs = await withContext(pool, { clientId: A.clientId, userId: A.adminId }, async (tx) => {
        const at = new Date('2027-03-01T00:00:00Z');
        return [
          await nextReference(tx, A.clientId, { kind: 'shore', department: 'CRW', type: 'SON' }, at),
          await nextReference(tx, A.clientId, { kind: 'shore', department: 'CRW', type: 'SON' }, at),
          await nextReference(tx, A.clientId, { kind: 'vessel', vesselCode: 'NORD', rank: 'CE', type: 'PMS' }, at),
        ];
      });
      expect(refs).toEqual(['CRW-SON-27-000001', 'CRW-SON-27-000002', 'NORD-CE-PMS-27-0001']);
      // Another client's counter is separate.
      const other = await withContext(pool, { clientId: B.clientId, userId: B.adminId }, (tx) =>
        nextReference(tx, B.clientId, { kind: 'shore', department: 'CRW', type: 'SON' }, new Date('2027-03-01T00:00:00Z')));
      expect(other).toBe('CRW-SON-27-000001');
    } finally {
      await pool.end();
    }
  });
});

describe('vessel hub: splitting the fleet by the org chart', () => {
  it('splits vessels across officers and areas, shows gaps, transfers with history, and team leads see their team', async () => {
    const vessels = [];
    for (let i = 0; i < 6; i++) vessels.push(await createVessel(tokenA));
    const [o1, o2] = [await createUser(tokenA), await createUser(tokenA)];
    const tech = await createUser(tokenA, { roleKey: 'tech-superintendent' });
    const marine = await createUser(tokenA, { roleKey: 'marine-superintendent' });
    const supt = await createUser(tokenA, { roleKey: 'crew-supt' });
    const ids6 = vessels.map((v) => v.id);

    const bulk = (userId: string, areaCode: string, vesselIds: string[]) => env.app.inject({
      method: 'POST', url: '/api/v2/admin/vessel-assignments/bulk', headers: as(tokenA),
      payload: { userId, areaCode, vesselIds, validFrom: ago(3) },
    });
    // Crewing: 3 vessels each to two officers. Technical and marine owners on the same vessels: no clash.
    expect((await bulk(o1.id, 'CRW', ids6.slice(0, 3))).statusCode).toBe(201);
    expect((await bulk(o2.id, 'CRW', ids6.slice(3, 5))).statusCode).toBe(201);
    expect((await bulk(tech.id, 'TEC', ids6)).statusCode).toBe(201);
    expect((await bulk(marine.id, 'MAR', ids6.slice(0, 2))).statusCode).toBe(201);
    // All or nothing: one already-owned vessel makes the whole bulk fail.
    expect((await bulk(o2.id, 'CRW', [ids6[5]!, ids6[0]!])).statusCode).toBe(409);

    // Hub shows owners per area and the vessel with no crewing owner.
    const hub = (await env.app.inject({ method: 'GET', url: '/api/v2/admin/vessel-hub?areaCode=CRW&unassignedOnly=true&pageSize=200', headers: as(tokenA) })).json();
    expect(hub.items.map((v: { id: string }) => v.id)).toContain(ids6[5]);
    expect(hub.items.map((v: { id: string }) => v.id)).not.toContain(ids6[0]);
    const fullRes = await env.app.inject({ method: 'GET', url: '/api/v2/admin/vessel-hub?pageSize=200', headers: as(tokenA) }); if (fullRes.statusCode !== 200) throw new Error(fullRes.body); const full = fullRes.json();
    const first = full.items.find((v: { id: string }) => v.id === ids6[0]);
    expect(first.owners.CRW.owner.userId).toBe(o1.id);
    expect(first.owners.TEC.owner.userId).toBe(tech.id);
    expect(first.owners.MAR.owner.userId).toBe(marine.id);
    expect(full.workload.find((w: { userId: string }) => w.userId === o1.id).vessels).toBe(3);

    // Transfer vessel 0 from o1 to o2 today, with a reason. History keeps both.
    const tr = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/vessel-assignments/transfer', headers: as(tokenA),
      payload: { areaCode: 'CRW', vesselIds: [ids6[0]], toUserId: o2.id, effectiveFrom: new Date().toISOString(), reason: 'Rebalancing workload' },
    });
    expect(tr.statusCode).toBe(200);
    const myIds = async (email: string) => ((await env.app.inject({ method: 'GET', url: '/api/v2/me/vessels', headers: as((await login(env.app, email)).token!) })).json().items as { id: string }[]).map((x) => x.id).sort();
    expect(await myIds(o1.email)).toEqual(ids6.slice(1, 3).sort());
    expect(await myIds(o2.email)).toEqual([ids6[0]!, ...ids6.slice(3, 5)].sort());
    const hist = (await env.app.inject({ method: 'GET', url: `/api/v2/audit?entityType=vessel&entityId=${ids6[0]}`, headers: as(tokenA) })).json().items;
    expect(hist.filter((h: { action: string }) => h.action === 'owner_assigned')).toHaveLength(4); // CRW o1, TEC, MAR, CRW o2
    expect(hist.at(-1).reason).toBe('Rebalancing workload');

    // A crew superintendent leading a team of both officers sees all their vessels; officers do not see each other's.
    const team = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/teams', headers: as(tokenA),
      payload: { name: `Crewing Team ${Math.random().toString(36).slice(2, 6)}`, departmentCode: 'CRW', leadUserId: supt.id, memberIds: [o1.id, o2.id] },
    });
    expect(team.statusCode).toBe(201);
    expect(await myIds(supt.email)).toEqual(ids6.slice(0, 5).sort());
    expect(await myIds(o1.email)).not.toContain(ids6[3]);
    // A technical user cannot join a crewing team.
    const badTeam = await env.app.inject({
      method: 'POST', url: '/api/v2/admin/teams', headers: as(tokenA),
      payload: { name: 'Mixed', departmentCode: 'CRW', leadUserId: supt.id, memberIds: [tech.id] },
    });
    expect(badTeam.statusCode).toBe(400);

    // A director (fleet scope) sees every vessel.
    const md = await createUser(tokenA, { roleKey: 'md-director' });
    const mdIds = await myIds(md.email);
    for (const id of ids6) expect(mdIds).toContain(id);
  });
});

describe('admin panel support', () => {
  it('lists departments, areas and roles for the forms', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/v2/reference-data', headers: as(tokenA) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.areas.map((a: { code: string }) => a.code)).toContain('CRW');
    const co = body.roles.find((r: { key: string }) => r.key === 'crewing-officer');
    expect(co.assignmentArea).toBe('CRW');
    expect((await env.app.inject({ method: 'GET', url: '/api/v2/reference-data' })).statusCode).toBe(401);
  });

  it('filters users by the area they own vessels in', async () => {
    const officer = await createUser(tokenA);
    const tech = await createUser(tokenA, { roleKey: 'tech-superintendent' });
    expect([officer.res.statusCode, tech.res.statusCode]).toEqual([201, 201]);
    const res = await env.app.inject({ method: 'GET', url: '/api/v2/admin/users?assignmentArea=CRW&pageSize=200', headers: as(tokenA) });
    const ids = res.json().items.map((u: { id: string }) => u.id);
    expect(ids).toContain(officer.id);
    expect(ids).not.toContain(tech.id);
    expect(res.json().total).toBe(res.json().items.length);
  });

  it('moves a vessel on the same date it was assigned (a same-day correction)', async () => {
    const a = await createUser(tokenA);
    const b = await createUser(tokenA);
    const v = await createVessel(tokenA);
    const day = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())).toISOString();
    const assign = await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessel-assignments/bulk', headers: as(tokenA),
      payload: { userId: a.id, areaCode: 'CRW', vesselIds: [v.id], validFrom: day } });
    expect(assign.statusCode).toBe(201);
    const tr = await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessel-assignments/transfer', headers: as(tokenA),
      payload: { areaCode: 'CRW', vesselIds: [v.id], toUserId: b.id, effectiveFrom: day, reason: 'Assigned to the wrong officer' } });
    expect(tr.statusCode).toBe(200);
    const hub = (await env.app.inject({ method: 'GET', url: '/api/v2/admin/vessel-hub?areaCode=CRW&pageSize=200', headers: as(tokenA) })).json();
    expect(hub.items.find((x: { id: string }) => x.id === v.id).owners.CRW.owner.userId).toBe(b.id);
    // The first, cancelled ownership stays in the history.
    const pf = (await env.app.inject({ method: 'GET', url: `/api/v2/admin/users/${a.id}/portfolio`, headers: as(tokenA) })).json().items;
    expect(pf[0].endedAt).not.toBeNull();
    expect(pf[0].endReason).toBe('Assigned to the wrong officer');
  });

  it('answers browsers only from allowed origins', async () => {
    const ok = await env.app.inject({ method: 'OPTIONS', url: '/api/v2/auth/login', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'POST' } });
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    const bad = await env.app.inject({ method: 'OPTIONS', url: '/api/v2/auth/login', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});
