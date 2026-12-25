/**
 * The ship's daily forms and the technical office's: who gets them, answers that
 * contradict each other, and records about a person that stay private on board.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ago, ahead, as, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

let env: TestEnv;
let admin: string;
let vessel: string;
const tok: Record<string, string> = {};
const tpl: Record<string, any> = {};
const SHIP = ['master', 'chief-officer', 'chief-engineer', 'second-engineer', 'third-engineer', 'cook-steward', 'welder'];

async function api(who: string, method: 'GET' | 'POST', url: string, payload?: unknown) {
  const res = await env.app.inject({ method, url, headers: as(who === 'admin' ? admin : tok[who]!), payload: payload as any });
  return { status: res.statusCode, body: res.json() };
}
async function send(who: string, key: string, values: unknown) {
  const made = await api(who, 'POST', '/api/v2/forms/records', { templateId: tpl[key].id, vesselId: vessel, values });
  if (made.status !== 201) return made;
  return api(who, 'POST', `/api/v2/forms/records/${made.body.id}/submit`, {});
}
const act = (who: string, id: string, action: string, body = {}) => api(who, 'POST', `/api/v2/forms/records/${id}/${action}`, body);
const open = (who: string, id: string) => api(who, 'GET', `/api/v2/forms/records/${id}`);
const inbox = async (who: string) => (await api(who, 'GET', '/api/v2/inbox')).body.waitingForms.map((f: any) => f.id);

const permit = (extra = {}) => ({
  workType: 'Working aloft', location: 'Foremast', work: 'Change a lamp', validFrom: ahead(1), validUntil: ahead(5), inCharge: 'Bosun', workers: 'Two ABs',
  checks: Object.fromEntries(tpl['permit-general'].version.fields.find((x: any) => x.key === 'checks').options.map((o: string) => [o, 'yes'])), ...extra,
});
const noon = (extra = {}) => ({
  reportedAt: ago(1), status: 'At sea', latitude: "25°12.3'N", longitude: "055°16.8'E", fuel: [{ type: 'VLSFO', used: 21.4, remaining: 640 }], ...extra,
});
const appraisal = (extra = {}) => ({
  crewMember: 'J. Park', rank: 'Third Engineer', periodFrom: '2026-06-01', periodTo: '2026-12-01', technical: 'Good', safety: 'Good', teamwork: 'Good',
  reliability: 'Good', overall: 'Good', reemploy: 'Yes', comments: 'Steady work', discussed: true, ...extra,
});
const jobOrder = { title: 'Overhaul purifier', equipment: 'Purifier 1', type: 'Repair', priority: 'High', description: 'Replace the bowl seal', doneBy: 'Ship staff' };

beforeAll(async () => {
  env = await startTestApp();
  const c = await seedClient(env.owner, 'S');
  admin = (await login(env.app, c.adminEmail)).token!;
  vessel = (await api('admin', 'POST', '/api/v2/admin/vessels', { code: randomCode(), imo: randomImo(), name: 'MV One' })).body.id;
  const ids: Record<string, string> = {};
  for (const r of [...SHIP, 'ops-manager', 'tech-director', 'port-engineer', 'crewing-officer', 'dpa']) {
    const email = `${r}.${Math.random().toString(36).slice(2, 8)}@example.com`;
    const res = await api('admin', 'POST', '/api/v2/admin/users', { email, fullName: `Test ${r}`, roleKey: r, temporaryPassword: PASSWORD, accessValidFrom: ago(1) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    ids[r] = res.body.id;
    tok[r] = (await login(env.app, email)).token!;
  }
  expect((await api('admin', 'POST', '/api/v2/forms/starter-library/install', {})).status).toBe(200);
  for (const t of (await api('admin', 'GET', '/api/v2/forms/templates')).body.items) tpl[t.starterKey] = t;
  // Any area gives a login the vessel; one person per area at a time, so each gets their own.
  const o = await env.owner.connect();
  try {
    await o.query('begin');
    await o.query(`select set_config('app.client_id', $1, true)`, [c.clientId]);
    const areas = ['CRW', 'TEC', 'MAR', 'QHS', 'VET', 'PUR', 'FIN', 'WHS'];
    for (const [i, who] of [...SHIP, 'port-engineer'].entries()) {
      await o.query(`insert into vessel_assignments (client_id, vessel_id, area_code, user_id, kind, valid_from)
        values ($1, $2, $3, $4, 'primary', now() - interval '1 day')`, [c.clientId, vessel, areas[i], ids[who]]);
    }
    await o.query('commit');
  } finally { o.release(); }
});
afterAll(async () => env.close());

describe('ship forms', () => {
  it('a permit is saved, waits on the Master, and must end after it starts', async () => {
    const res = await send('second-engineer', 'permit-general', permit());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.waitingOn.roleKey).toBe('master');
    expect(await inbox('master')).toContain(res.body.id);
    expect((await send('second-engineer', 'permit-general', permit({ validUntil: ahead(0.5) }))).status).toBe(400);
  });

  it('a noon report from the Master goes to the Operations Manager', async () => {
    const res = await send('master', 'noon-report', noon());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await inbox('ops-manager')).toContain(res.body.id);
    expect((await send('master', 'noon-report', noon({ distance: -4 }))).status).toBe(400);
    expect((await send('master', 'noon-report', noon({ steamingHours: 30 }))).status).toBe(400);
    expect((await send('master', 'noon-report', noon({ fuel: [{ type: 'VLSFO', used: -1, remaining: 2 }] }))).status).toBe(400);
  });

  it('an engine noon report passes over a Technical Superintendent nobody appointed', async () => {
    const res = await send('second-engineer', 'engine-noon-report', { reportedAt: ago(1), mainEngineHours: 24, slip: -1.2, fuel: noon().fuel });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await inbox('chief-engineer')).toContain(res.body.id);
    expect((await act('chief-engineer', res.body.id, 'accept')).status).toBe(200);
  });

  it('an oil record entry asks if the official book is written, and the Master sees it last', async () => {
    const entry = { date: '2026-12-20', code: tpl['oil-record-entry'].version.fields.find((x: any) => x.key === 'code').options[2], itemNumber: '11.1', details: 'Sludge tank sounded' };
    expect((await send('second-engineer', 'oil-record-entry', entry)).status).toBe(400);
    const res = await send('second-engineer', 'oil-record-entry', { ...entry, inOfficialBook: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await act('chief-engineer', res.body.id, 'accept')).body.waitingOn.roleKey).toBe('master');
  });

  it('an appraisal is not shown to the other heads of department', async () => {
    const res = await send('chief-engineer', 'crew-appraisal', appraisal());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    for (const who of ['second-engineer', 'chief-officer', 'third-engineer']) expect((await open(who, res.body.id)).status, who).toBe(404);
    for (const who of ['chief-engineer', 'master']) expect((await open(who, res.body.id)).status, who).toBe(200);
    expect((await send('chief-engineer', 'crew-appraisal', appraisal({ periodTo: '2026-01-01' }))).status).toBe(400);
  });

  it('a complaint is private to its author and the Master on board', async () => {
    const fields = tpl['onboard-complaint'].version.fields;
    const values = Object.fromEntries(fields.filter((x: any) => x.required).map((x: any) => [x.key,
      x.type === 'select' ? x.options[0] : x.type === 'yesno' ? true : x.type === 'date' ? '2026-12-20' : x.type === 'datetime' ? ago(1) : 'Text']));
    const res = await send('welder', 'onboard-complaint', values);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await open('chief-officer', res.body.id)).status).toBe(404);
    expect((await open('master', res.body.id)).status).toBe(200);
  });

  it('a risk assessment needs scores from 1 to 5, and a certificate dates in order', async () => {
    const risk = (score: number) => ({ activity: 'Mooring', location: 'Forecastle', date: '2026-12-20', acceptable: true, hazards: [{ hazard: 'Snap back', likelihood: 2, severity: score }] });
    expect((await send('chief-officer', 'risk-assessment-ship', risk(9))).status).toBe(400);
    expect((await send('chief-officer', 'risk-assessment-ship', risk(4))).status).toBe(200);
    const cert = { certificate: 'STCW basic safety', number: 'X1', issuedBy: 'Panama', issuedOn: '2026-12-01', expiresOn: '2025-12-01' };
    expect((await send('third-engineer', 'certificate-renewal', cert)).status).toBe(400);
    const res = await send('third-engineer', 'certificate-renewal', { ...cert, expiresOn: '2031-12-01' });
    await act('master', res.body.id, 'accept');
    expect((await open('crewing-officer', res.body.id)).status).toBe(404); // sees only the vessels in their portfolio
  });

  it('the galley log waits on the Master, and an engineer cannot fill it in', async () => {
    const log = { takenAt: ago(1), temperatures: [{ room: 'Fridge 1', type: 'Fridge', temperature: 3.5 }], withinLimits: true };
    expect((await send('cook-steward', 'temperature-log', log)).body.waitingOn.roleKey).toBe('master');
    expect((await send('second-engineer', 'temperature-log', log)).status).toBe(403);
  });
});

describe('technical office forms', () => {
  it('a job order goes to the first position that is held, and never to the ship', async () => {
    const res = await send('port-engineer', 'technical-job-order', jobOrder);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await inbox('tech-director')).toContain(res.body.id);
    expect((await open('master', res.body.id)).status).toBe(404);
  });

  it('a job order needs a vessel', async () => {
    expect((await api('port-engineer', 'POST', '/api/v2/forms/records', { templateId: tpl['technical-job-order'].id, values: jobOrder })).status).toBe(400);
  });
});
