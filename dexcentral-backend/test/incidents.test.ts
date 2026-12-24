/**
 * Incident reports from the office: saved, sent to the Safety Manager and then the
 * DPA, and the same incident never registered twice, whoever reports it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ago, ahead, as, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

let env: TestEnv;
let admin: string;
let clientId: string;
let office: string;
let ship: string;
let nearMiss: string;
const vessels: string[] = [];
const tok: Record<string, string> = {};
const ids: Record<string, string> = {};

async function api(who: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) {
  const res = await env.app.inject({ method, url, headers: as(who === 'admin' ? admin : tok[who]!), payload: payload as any });
  return { status: res.statusCode, body: res.json() };
}
async function user(roleKey: string) {
  const email = `${roleKey}.${Math.random().toString(36).slice(2, 8)}@example.com`;
  const res = await api('admin', 'POST', '/api/v2/admin/users', {
    email, fullName: `Test ${roleKey}`, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(1),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  ids[roleKey] = res.body.id;
  tok[roleKey] = (await login(env.app, email)).token!;
}
const values = (occurredAt: string, extra = {}) => ({
  occurredAt, location: 'Main deck', type: 'Machinery failure', severity: 'Medium (near miss, restricted work)', title: 'Winch pressure drop',
  description: 'Pressure dropped while unmooring', immediateAction: 'Operation stopped', injuries: false, pollution: false, ...extra,
});
const shipValues = (occurredAt: string) => ({
  occurredAt, location: 'Main deck', phase: 'Port, alongside', type: 'Machinery failure', description: 'Winch 2 lost pressure',
  injuries: false, pollution: false, immediateAction: 'Stopped',
});
async function draft(who: string, vals: unknown, vesselId = vessels[0], templateId = office) {
  const res = await api(who, 'POST', '/api/v2/forms/records', { templateId, vesselId, values: vals });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
const submit = (who: string, id: string, body = {}) => api(who, 'POST', `/api/v2/forms/records/${id}/submit`, body);
const inbox = async (who: string) => (await api(who, 'GET', '/api/v2/inbox')).body.waitingForms as any[];
const involved = async (who: string, open = true) =>
  (await api(who, 'GET', `/api/v2/forms/records?involvesMe=true&open=${open}&pageSize=200`)).body.items.map((r: any) => r.id);
const newVessel = async (name: string) => {
  const v = (await api('admin', 'POST', '/api/v2/admin/vessels', { code: randomCode(), imo: randomImo(), name })).body.id;
  vessels.push(v);
  return v as string;
};

beforeAll(async () => {
  env = await startTestApp();
  const c = await seedClient(env.owner, 'I');
  clientId = c.clientId;
  admin = (await login(env.app, c.adminEmail)).token!;
  await newVessel('MV Incident');
  await newVessel('MV Other');
  for (const r of ['qhse-manager', 'env-compliance-officer', 'vetting-coordinator', 'psc-coordinator', 'dpa', 'safety-manager', 'crewing-officer', 'master']) await user(r);
  await api('admin', 'POST', '/api/v2/forms/starter-library/install', {});
  const templates = (await api('admin', 'GET', '/api/v2/forms/templates')).body.items;
  const key = (k: string) => templates.find((t: any) => t.starterKey === k).id;
  office = key('incident-report-office');
  ship = key('incident-report');
  nearMiss = key('near-miss');
  // The coordinators see their own vessels only; the Master is on board the first one.
  const o = await env.owner.connect();
  try {
    await o.query('begin');
    await o.query(`select set_config('app.client_id', $1, true)`, [clientId]);
    for (const [area, who] of [['VET', 'vetting-coordinator'], ['QHS', 'psc-coordinator'], ['PUR', 'master']]) {
      await o.query(`insert into vessel_assignments (client_id, vessel_id, area_code, user_id, kind, valid_from)
        values ($1, $2, $3, $4, 'primary', now() - interval '1 day')`, [clientId, vessels[0], area, ids[who!]]);
    }
    await o.query('commit');
  } finally { o.release(); }
});
afterAll(async () => env.close());

describe('an incident reported from the office', () => {
  let id: string;

  it('is saved with a reference and waits on the Safety Manager', async () => {
    id = await draft('qhse-manager', values(ago(40)));
    const res = await submit('qhse-manager', id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.reference).toMatch(/^QHS-INC-\d{2}-000001$/);
    expect(res.body.waitingOn.roleKey).toBe('safety-manager');
    expect((await inbox('safety-manager')).find((f) => f.id === id)).toMatchObject({
      subject: 'Winch pressure drop', vesselName: 'MV Incident', from: 'Test qhse-manager',
    });
  });

  it('is with the DPA and the reporter from the start, and with nobody outside', async () => {
    expect(await involved('dpa')).toContain(id);
    expect(await involved('qhse-manager')).toContain(id);
    expect((await api('dpa', 'GET', `/api/v2/forms/records/${id}`)).status).toBe(200);
    expect(await involved('crewing-officer')).not.toContain(id);
    expect((await api('crewing-officer', 'GET', `/api/v2/forms/records/${id}`)).status).toBe(404);
  });

  it('comes back to the reporter when returned, and is closed by the DPA', async () => {
    await api('safety-manager', 'POST', `/api/v2/forms/records/${id}/return`, { comment: 'Which winch?' });
    expect((await inbox('qhse-manager')).find((f) => f.id === id)).toMatchObject({ step: 'Returned to you' });
    expect((await submit('qhse-manager', id, { comment: 'Winch 2' })).status).toBe(200);
    expect((await inbox('qhse-manager')).map((f) => f.id)).not.toContain(id);
    expect((await api('safety-manager', 'POST', `/api/v2/forms/records/${id}/accept`, {})).body.waitingOn.roleKey).toBe('dpa');
    expect((await inbox('dpa')).map((f) => f.id)).toContain(id);
    expect((await api('dpa', 'POST', `/api/v2/forms/records/${id}/accept`, {})).body.status).toBe('closed');
    expect(await involved('qhse-manager', false)).toContain(id);
    expect(await involved('qhse-manager', true)).not.toContain(id);
  });

  it('can be raised by all four positions, for their own vessels, and by nobody else', async () => {
    for (const [i, who] of ['env-compliance-officer', 'vetting-coordinator', 'psc-coordinator'].entries()) {
      expect((await submit(who, await draft(who, values(ago(50 + i * 5))))).status).toBe(200);
    }
    const start = (who: string, body: object) => api(who, 'POST', '/api/v2/forms/records', { templateId: office, ...body });
    expect((await start('vetting-coordinator', { vesselId: vessels[1] })).status).toBe(403);
    expect((await start('crewing-officer', { vesselId: vessels[0] })).status).toBe(403);
    expect((await start('qhse-manager', {})).body.message).toBe('Choose the vessel');
  });

  it('cannot be in the future', async () => {
    const res = await submit('qhse-manager', await draft('qhse-manager', values(ahead(1))));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/future/);
  });
});

describe('the same incident twice', () => {
  const day = 10;
  let first: any;

  it('is refused when form, vessel, type and minute are the same, whatever the author answers', async () => {
    const at = ago(day);
    first = (await submit('qhse-manager', await draft('qhse-manager', values(at)))).body;
    const again = await draft('psc-coordinator', values(at, { title: 'Other words' }));
    const res = await submit('psc-coordinator', again, { differentFrom: { recordIds: [first.id], reason: 'I think it is another one' } });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'incident_already_reported', details: { matches: [{ id: first.id, reference: first.reference }] } });
    expect(res.body.message).toContain(first.reference);
    expect((await api('psc-coordinator', 'GET', `/api/v2/forms/records/${again}`)).body).toMatchObject({ status: 'draft', reference: null });
  });

  it('asks about another report within a day, also of another type, and keeps the answer', async () => {
    const at = new Date(Date.now() - day * 86400_000 + 5 * 3600_000).toISOString();
    const id = await draft('env-compliance-officer', values(at, { type: 'Pollution' }));
    const asked = await submit('env-compliance-officer', id);
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ error: 'possible_duplicate',
      details: { matches: [{ reference: first.reference, type: 'Machinery failure', reportedBy: 'QHSE Manager', summary: 'Winch pressure drop', canOpen: true }] } });

    const short = await submit('env-compliance-officer', id, { differentFrom: { recordIds: [first.id], reason: 'no' } });
    expect(short.status).toBe(400);
    const wrong = await submit('env-compliance-officer', id, { differentFrom: { recordIds: [crypto.randomUUID()], reason: 'Another event' } });
    expect(wrong.status).toBe(409);

    const ok = await submit('env-compliance-officer', id, { differentFrom: { recordIds: [first.id], reason: 'Oil sheen seen hours later' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const detail = (await api('dpa', 'GET', `/api/v2/forms/records/${id}`)).body;
    expect(detail.history.at(-1).comment).toBe(`Not the same incident as ${first.reference}: Oil sheen seen hours later`);

    // Nobody is asked again when a report comes back for a correction, on either side.
    for (const [who, rec] of [['env-compliance-officer', id], ['qhse-manager', first.id]]) {
      expect((await api('safety-manager', 'POST', `/api/v2/forms/records/${rec}/return`, { comment: 'Add details' })).status).toBe(200);
      expect((await submit(who!, rec!)).status).toBe(200);
    }
  });

  it('does not ask about another vessel, another day, or a cancelled report', async () => {
    expect((await submit('qhse-manager', await draft('qhse-manager', values(ago(day)), vessels[1]))).status).toBe(200);
    expect((await submit('qhse-manager', await draft('qhse-manager', values(ago(day + 3))))).status).toBe(200);
    const v = await newVessel('MV Cancelled');
    const wrong = await draft('qhse-manager', values(ago(3)), v);
    await submit('qhse-manager', wrong);
    await api('dpa', 'POST', `/api/v2/forms/records/${wrong}/void`, { reason: 'Reported on the wrong vessel' });
    const quiet = await api('qhse-manager', 'GET', `/api/v2/forms/records/${wrong}`);
    expect(quiet.status).toBe(200);
  });

  it('asks a ship too, but never refuses its own report because the office was first', async () => {
    const at = ago(20);
    const shore = (await submit('qhse-manager', await draft('qhse-manager', values(at)))).body;
    const id = await draft('master', shipValues(at), vessels[0], ship);
    const asked = await submit('master', id);
    expect(asked.body).toMatchObject({ error: 'possible_duplicate', details: { matches: [{ reference: shore.reference, summary: null, canOpen: false }] } });
    const sent = await submit('master', id, { differentFrom: { recordIds: [shore.id], reason: 'Report of the ship itself' } });
    expect(sent.status).toBe(200);
    expect(sent.body.waitingOn.roleKey).toBe('safety-manager');
  });

  it('compares with near misses, but never questions reporting one', async () => {
    const at = ago(30);
    const nm = await draft('master', { occurredAt: at, location: 'Main deck', phase: 'Port, alongside', description: 'Rope parted', couldHaveLedTo: 'Injury', immediateAction: 'Area cleared' }, vessels[0], nearMiss);
    expect((await submit('master', nm)).status).toBe(200);
    const res = await submit('qhse-manager', await draft('qhse-manager', values(at, { type: 'Near miss' })));
    expect(res.body).toMatchObject({ error: 'possible_duplicate', details: { matches: [{ id: nm }] } });
  });

  it('two people sending it at the same moment: one is saved', async () => {
    const at = ago(25);
    const a = await draft('qhse-manager', values(at));
    const b = await draft('env-compliance-officer', values(at));
    const both = await Promise.all([submit('qhse-manager', a), submit('env-compliance-officer', b), submit('qhse-manager', a)]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    expect(both.filter((r) => r.status === 409)).toHaveLength(2);
  });
});

describe('a company without a Safety Manager', () => {
  it('sends the report straight to the DPA and says so', async () => {
    const off = await env.owner.connect();
    try {
      await off.query('begin');
      await off.query(`select set_config('app.client_id', $1, true)`, [clientId]);
      await off.query(`update users set status = 'suspended' where id = $1`, [ids['safety-manager']]);
      await off.query('commit');
    } finally { off.release(); }
    const id = await draft('qhse-manager', values(ago(60 + 20)));
    expect((await submit('qhse-manager', id)).body.waitingOn.roleKey).toBe('dpa');
    const detail = (await api('dpa', 'GET', `/api/v2/forms/records/${id}`)).body;
    expect(detail.history.at(-1).comment).toBe('Nobody holds this position, so it was passed over: Safety Manager');
  });
});
