/**
 * QHSE office forms: drill and inspection records that cannot contradict
 * themselves, and circulars that reach the ships only after approval and are
 * signed there by the Master.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ago, ahead, as, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

let env: TestEnv;
let admin: string;
const vessels: string[] = [];
const tok: Record<string, string> = {};
const ids: Record<string, string> = {};
const tpl: Record<string, string> = {};

async function api(who: string, method: 'GET' | 'POST', url: string, payload?: unknown) {
  const res = await env.app.inject({ method, url, headers: as(who === 'admin' ? admin : tok[who]!), payload: payload as any });
  return { status: res.statusCode, body: res.json() };
}
async function user(name: string, roleKey = name) {
  const email = `${name}.${Math.random().toString(36).slice(2, 8)}@example.com`;
  const res = await api('admin', 'POST', '/api/v2/admin/users', { email, fullName: `Test ${name}`, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(1) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  ids[name] = res.body.id;
  tok[name] = (await login(env.app, email)).token!;
}
async function send(who: string, key: string, values: unknown, vesselId?: string) {
  const made = await api(who, 'POST', '/api/v2/forms/records', { templateId: tpl[key], values, ...(vesselId ? { vesselId } : {}) });
  if (made.status !== 201) return made;
  return api(who, 'POST', `/api/v2/forms/records/${made.body.id}/submit`, {});
}
const act = (who: string, id: string, action: string, body = {}) => api(who, 'POST', `/api/v2/forms/records/${id}/${action}`, body);
const open = (who: string, id: string) => api(who, 'GET', `/api/v2/forms/records/${id}`);
const inbox = async (who: string) => (await api(who, 'GET', '/api/v2/inbox')).body.waitingForms.map((f: any) => f.id);

const drill = (extra = {}) => ({
  source: 'Attended on board', drillType: 'Fire', heldAt: ago(2), title: 'Fire in the purifier room', crewOnBoard: 21, crewAttended: 20,
  equipmentUsed: 'Fire pump', lessons: 'Hose rack stiff', ...extra,
});
const inspection = (extra = {}) => ({
  regime: 'Paris MoU', inspectedAt: ago(2), port: 'Rotterdam', outcome: 'Deficiencies, not detained', deficiencies: 2, remarks: 'Two findings', ...extra,
});
const circular = { title: 'Test gas meters', priority: 'Urgent', instructions: 'Bump test every meter and log it.' };

beforeAll(async () => {
  env = await startTestApp();
  const c = await seedClient(env.owner, 'O');
  admin = (await login(env.app, c.adminEmail)).token!;
  for (const name of ['MV One', 'MV Two']) {
    vessels.push((await api('admin', 'POST', '/api/v2/admin/vessels', { code: randomCode(), imo: randomImo(), name })).body.id);
  }
  for (const r of ['qhse-manager', 'env-compliance-officer', 'dpa', 'safety-manager', 'crewing-officer', 'ab-os']) await user(r);
  await user('master1', 'master');
  await user('master2', 'master');
  await api('admin', 'POST', '/api/v2/forms/starter-library/install', {});
  for (const t of (await api('admin', 'GET', '/api/v2/forms/templates')).body.items) tpl[t.starterKey] = t.id;
  const o = await env.owner.connect();
  try {
    await o.query('begin');
    await o.query(`select set_config('app.client_id', $1, true)`, [c.clientId]);
    for (const [who, vessel, area] of [['master1', 0, 'PUR'], ['master2', 1, 'PUR'], ['ab-os', 0, 'WHS']] as const) {
      await o.query(`insert into vessel_assignments (client_id, vessel_id, area_code, user_id, kind, valid_from)
        values ($1, $2, $3, $4, 'primary', now() - interval '1 day')`, [c.clientId, vessels[vessel], area, ids[who]]);
    }
    await o.query('commit');
  } finally { o.release(); }
});
afterAll(async () => env.close());

describe('drill and inspection records', () => {
  it('a drill is saved and waits on the Safety Manager', async () => {
    const res = await send('env-compliance-officer', 'drill-observed-office', drill(), vessels[0]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.reference).toMatch(/^QHS-DRO-/);
    expect(await inbox('safety-manager')).toContain(res.body.id);
    expect((await act('safety-manager', res.body.id, 'accept')).body.status).toBe('closed');
  });

  it('refuses a drill without a vessel, in the future, or with impossible numbers', async () => {
    expect((await send('qhse-manager', 'drill-observed-office', drill())).body.message).toBe('Choose the vessel');
    expect((await send('qhse-manager', 'drill-observed-office', drill({ heldAt: ahead(1) }), vessels[0])).body.message).toMatch(/future/);
    expect((await send('qhse-manager', 'drill-observed-office', drill({ crewAttended: 22 }), vessels[0])).body.message).toMatch(/More people/);
  });

  it('an inspection goes to the QHSE Manager and the DPA', async () => {
    const res = await send('env-compliance-officer', 'inspection-record', inspection(), vessels[0]);
    expect(res.body.waitingOn.roleKey).toBe('qhse-manager');
    expect((await act('qhse-manager', res.body.id, 'accept')).body.waitingOn.roleKey).toBe('dpa');
  });

  it('refuses an outcome that contradicts the number of deficiencies', async () => {
    const wrong = [{ outcome: 'No deficiencies' }, { deficiencies: 0 }, { outcome: 'Detained', deficiencies: 0 }, { deficiencies: 1.5 }];
    for (const extra of wrong) expect((await send('qhse-manager', 'inspection-record', inspection(extra), vessels[0])).status).toBe(400);
    expect((await send('qhse-manager', 'inspection-record', inspection({ regime: 'Flag state', outcome: 'No deficiencies', deficiencies: 0 }), vessels[0])).status).toBe(200);
  });
});

describe('a safety circular', () => {
  let id: string;

  it('is seen by no ship before it is approved', async () => {
    const res = await send('qhse-manager', 'safety-circular', circular);
    id = res.body.id;
    expect(res.body.waitingOn.roleKey).toBe('dpa');
    expect((await open('master1', id)).status).toBe(404);
    expect(await inbox('master1')).not.toContain(id);
  });

  it('goes to every ship when the DPA approves it, without the comments of the office', async () => {
    expect((await act('dpa', id, 'accept', { comment: 'Internal remark' })).body.status).toBe('closed');
    const office = (await open('qhse-manager', id)).body;
    expect(office.history.at(-1)).toMatchObject({ action: 'sent', comment: 'Sent to 2 ships' });
    expect(office.receipts.map((r: any) => r.acknowledgedAt)).toEqual([null, null]);

    const ship = await open('master1', id);
    expect(ship.body).toMatchObject({ values: circular, history: [], canAcknowledge: true, receipts: [{ vesselName: 'MV One' }] });
    expect(ship.body.receipts).toHaveLength(1);
    expect(JSON.stringify(ship.body)).not.toContain('Internal remark');
    expect((await api('master1', 'GET', `/api/v2/audit?entityType=form_record&entityId=${id}`)).status).toBe(404);
    expect((await act('master1', id, 'comments', { comment: 'Hello' })).status).toBe(403);
    expect((await act('master1', id, 'forward', { userId: ids['ab-os'], note: 'Read this' })).status).toBe(403);
  });

  it('is read by the crew and signed by the Master, once, for their own ship', async () => {
    expect((await open('ab-os', id)).body.canAcknowledge).toBe(false);
    expect((await act('ab-os', id, 'acknowledge')).status).toBe(403);
    expect((await act('dpa', id, 'acknowledge')).status).toBe(403);
    expect(await inbox('master1')).toContain(id);

    const both = await Promise.all([act('master1', id, 'acknowledge'), act('master1', id, 'acknowledge')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await inbox('master1')).not.toContain(id);
    expect(await inbox('master2')).toContain(id);
    const receipts = (await open('dpa', id)).body.receipts;
    expect(receipts).toMatchObject([{ vesselName: 'MV Two', acknowledgedAt: null }, { vesselName: 'MV One', acknowledgedBy: 'Test master1' }]);
    expect((await open('crewing-officer', id)).status).toBe(404);
  });

  it('is no longer to be signed when it is withdrawn', async () => {
    expect((await act('dpa', id, 'void', { reason: 'Replaced by a new one' })).status).toBe(200);
    expect(await inbox('master2')).not.toContain(id);
    expect((await act('master2', id, 'acknowledge')).status).toBe(409);
  });

  it('for one vessel reaches only that vessel', async () => {
    const one = (await send('qhse-manager', 'safety-circular', circular, vessels[1])).body.id;
    await act('dpa', one, 'accept');
    expect(await inbox('master2')).toContain(one);
    expect((await open('master1', one)).status).toBe(404);
  });

  it('only a circular can be signed as read', async () => {
    const res = await send('qhse-manager', 'drill-observed-office', drill(), vessels[0]);
    expect((await act('dpa', res.body.id, 'acknowledge')).status).toBe(400);
  });
});
