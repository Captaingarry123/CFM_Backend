/**
 * The ship's daily forms and the technical office's: who gets them, answers that
 * contradict each other, and records about a person that stay private on board.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ago, ahead, as, evidenceFrom, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

let env: TestEnv;
let admin: string;
let vessel: string;
let clientId: string;
const ids: Record<string, string> = {};
const tok: Record<string, string> = {};
const tpl: Record<string, any> = {};
const SHIP = ['master', 'chief-officer', 'chief-engineer', 'second-engineer', 'third-engineer', 'cook-steward', 'welder', 'third-officer', 'second-officer', 'bosun', 'eto'];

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
  clientId = c.clientId;
  admin = (await login(env.app, c.adminEmail)).token!;
  vessel = (await api('admin', 'POST', '/api/v2/admin/vessels', { code: randomCode(), imo: randomImo(), name: 'MV One' })).body.id;
  for (const r of [...SHIP, 'qhse-manager', 'ops-manager', 'tech-director', 'port-engineer', 'crewing-officer', 'dpa']) {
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
      await o.query(`insert into vessel_assignments (client_id, vessel_id, area_code, user_id, valid_from, kind, covering_for_user_id, reason)
        values ($1, $2, $3, $4, now() - interval '1 day', $5, $6, $7)`,
      [c.clientId, vessel, areas[i % areas.length], ids[who], ...(i < areas.length ? ['primary', null, null] : ['cover', ids.dpa, 'On leave'])]);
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
    const [{ fileId }] = await evidenceFrom(env.app, tok['third-engineer']!, 'stcw.pdf') as [{ fileId: string }];
    const cert = { certificate: 'STCW basic safety', number: 'X1', issuedBy: 'Panama', issuedOn: '2026-12-01', expiresOn: '2025-12-01', scan: [{ fileId, name: 'any' }] };
    expect((await send('third-engineer', 'certificate-renewal', cert)).status).toBe(400);
    const res = await send('third-engineer', 'certificate-renewal', { ...cert, expiresOn: '2031-12-01' });
    // The scan is private until it is sent, then opens for whoever reads the record, under its real name.
    expect(res.body.values.scan).toEqual([{ fileId, name: 'stcw.pdf', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    const file = async (who: string) => (await env.app.inject({ method: 'GET', url: `/api/v2/files/${fileId}`, headers: as(tok[who]!) })).statusCode;
    expect([await file('master'), await file('cook-steward')]).toEqual([200, 404]);
    // A returned form is sent again with the same file, and nobody can use the file of somebody else.
    await act('master', res.body.id, 'return', { comment: 'Unclear number' });
    expect((await act('third-engineer', res.body.id, 'submit')).status).toBe(200);
    expect((await send('welder', 'certificate-renewal', { ...cert, expiresOn: '2031-12-01' })).status).toBe(400);
    expect((await send('third-engineer', 'certificate-renewal', { ...cert, expiresOn: '2031-12-01', scan: [] })).status).toBe(400);
    await act('master', res.body.id, 'accept');
    expect((await open('crewing-officer', res.body.id)).status).toBe(404); // sees only the vessels in their portfolio
  });

  it('the galley log waits on the Master, and an engineer cannot fill it in', async () => {
    const log = { takenAt: ago(1), temperatures: [{ room: 'Fridge 1', type: 'Fridge', temperature: 3.5 }], withinLimits: true };
    expect((await send('cook-steward', 'temperature-log', log)).body.waitingOn.roleKey).toBe('master');
    expect((await send('second-engineer', 'temperature-log', log)).status).toBe(403);
  });
});

describe('safety and compliance forms', () => {
  const history = async (id: string) => (await open('master', id)).body.history.map((h: any) => h.comment).join(' ');
  const monday = (weeksAgo: number) => {
    const d = new Date(Date.now() - weeksAgo * 7 * 86_400_000);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const after = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

  it('a week of rest hours is checked, sent once, and a short rest needs a reason', async () => {
    const week = { weekStarting: monday(3), work: [{ date: monday(3), from: '08:00', to: '17:00' }], correct: true };
    const res = await send('welder', 'rest-hours', week);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.waitingOn.roleKey).toBe('master');
    expect(await history(res.body.id)).toMatch(/Meets the minimum.*not checked/);
    expect((await send('welder', 'rest-hours', week)).status).toBe(409);
    expect((await send('welder', 'rest-hours', { ...week, weekStarting: after(monday(3), 1) })).status).toBe(400);
    expect((await send('welder', 'rest-hours', { weekStarting: monday(0), correct: true })).status).toBe(new Date().getUTCDay() === 0 || new Date().getUTCDay() === 6 ? 200 : 400);
  });

  it('rest is also checked across two weeks', async () => {
    const [first, second] = [monday(3), monday(2)];
    expect((await send('cook-steward', 'rest-hours', { weekStarting: first, correct: true, work: [{ date: after(first, 6), from: '10:00', to: '00:00' }] })).status).toBe(200);
    const next = { weekStarting: second, correct: true, work: [{ date: second, from: '03:00', to: '09:00' }] };
    const refused = await send('cook-steward', 'rest-hours', next);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/less than 10 hours/);
    const res = await send('cook-steward', 'rest-hours', { ...next, reason: 'Stores loaded at night' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await history(res.body.id)).toMatch(/Below the minimum hours of rest/);
  });

  it('a hygiene checklist with a No needs an explanation', async () => {
    const items = tpl['galley-hygiene'].version.fields.find((x: any) => x.key === 'checks').options as string[];
    const values = { date: '2026-12-20', checks: Object.fromEntries(items.map((o, i) => [o, i ? 'yes' : 'no'])) };
    expect((await send('cook-steward', 'galley-hygiene', values)).status).toBe(400);
    expect((await send('cook-steward', 'galley-hygiene', { ...values, action: 'Cleaned again' })).status).toBe(200);
  });

  it('equipment that is not in order needs an action', async () => {
    const values = { date: '2026-12-20', group: 'Fire-fighting equipment', interval: 'Weekly', items: [{ item: 'Extinguisher 4', location: 'Galley', condition: 'Missing' }] };
    expect((await send('chief-officer', 'safety-equipment-inspection', values)).status).toBe(400);
    expect((await send('chief-officer', 'safety-equipment-inspection', { ...values, action: 'Spare put in place' })).status).toBe(200);
  });

  it('a security log is closed to the other heads of department', async () => {
    const res = await send('chief-officer', 'security-log', { at: ago(1), type: 'Security round', level: '1', entry: 'Gangway checked' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await open('chief-engineer', res.body.id)).status).toBe(404);
    expect((await open('master', res.body.id)).status).toBe(200);
  });

  it('garbage needs a quantity, and a list shows only the forms asked for, without drafts', async () => {
    const entry = (quantityM3: number) => ({
      at: ago(1), operation: 'Incinerated', position: 'At sea', inOfficialBook: true, garbage: [{ category: 'A Plastics', quantityM3 }],
    });
    expect((await send('cook-steward', 'garbage-record-entry', entry(0))).status).toBe(400); // leaves a draft
    expect((await send('cook-steward', 'garbage-record-entry', entry(0.2))).body.waitingOn.roleKey).toBe('chief-officer');
    const list = await api('cook-steward', 'GET', '/api/v2/forms/records?starterKeys=garbage-record-entry,garbage-handover-receipt&sent=true');
    expect(list.body.items.map((r: any) => r.template.starterKey)).toEqual(['garbage-record-entry']);
    expect((await api('welder', 'GET', '/api/v2/forms/records?starterKeys=garbage-record-entry&sent=true')).body.total).toBe(0);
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

describe('lists the ship posts', () => {
  const person = { name: 'A. Rao', rank: 'Cook', station: 'Boat deck, port', craft: 'Lifeboat 1', abandon: 'Food and water', fire: 'Boundary cooling' };
  const muster = (people: unknown[] = [person], first = 'yes') => ({
    validFrom: '2026-12-20', alarm: 'Seven short blasts and one long', people, maintenance: 'Third Officer',
    covered: Object.fromEntries((tpl['muster-list'].version.fields.find((x: any) => x.key === 'covered').options as string[]).map((o, i) => [o, i ? 'yes' : first])),
  });
  const schedule = (row: object) => ({ validFrom: '2026-12-20', people: [{ name: 'B. Lee', rank: 'Second Officer', ...row }] });

  it('everyone on board reads a muster list, but only once the Master accepted it', async () => {
    const res = await send('chief-officer', 'muster-list', muster());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await open('cook-steward', res.body.id)).status).toBe(404);
    expect((await act('master', res.body.id, 'accept')).body.status).toBe('closed');
    expect((await open('cook-steward', res.body.id)).status).toBe(200);
    expect((await open('crewing-officer', res.body.id)).status).toBe(404);
  });

  it('a muster list needs a place and duties for everyone, and no duty left open', async () => {
    expect((await send('chief-officer', 'muster-list', muster([{ ...person, craft: '' }]))).status).toBe(400);
    expect((await send('chief-officer', 'muster-list', muster([person], 'no'))).body.message).toMatch(/watertight doors/);
    expect((await send('welder', 'muster-list', muster())).status).toBe(403);
  });

  it('a watch may pass midnight, and a schedule without enough rest is refused', async () => {
    const good = await send('chief-engineer', 'watch-schedule-engine', schedule({ watch1From: '20:00', watch1To: '04:00', portFrom: '08:00', portTo: '17:00' }));
    expect(good.status, JSON.stringify(good.body)).toBe(200);
    const short = await send('chief-officer', 'watch-schedule-deck', schedule({ watch1From: '06:00', watch1To: '12:00', watch2From: '14:00', watch2To: '23:00' }));
    expect(short.status).toBe(400);
    expect(short.body.message).toMatch(/B. Lee, at sea: less than 10 hours of rest/);
    expect((await send('chief-officer', 'watch-schedule-deck', schedule({ watch1From: '06:00' }))).status).toBe(400);
    expect((await send('chief-officer', 'watch-schedule-deck', schedule({}))).status).toBe(400);
  });
});

describe('voyage and cargo', () => {
  const all = (key: string, field: string, first = 'yes') => Object.fromEntries(
    (tpl[key].version.fields.find((x: any) => x.key === field).options as string[]).map((o, i) => [o, i ? 'yes' : first]));
  const leg = { waypoint: 'Pilot station', position: "25°10'N 056°22'E", course: 90, distance: 40, speed: 12, ukc: 8, fixing: 'GNSS and radar, 15 min' };
  const plan = (extra = {}) => ({
    voyageNumber: '26-114', fromPort: 'Fujairah', toPort: 'Mumbai', departure: ahead(5), eta: ahead(100), distance: 1150, draftForward: 9.1, draftAft: 9.6,
    minUkc: 2, legs: [leg], contingency: 'Anchorage B', appraisal: all('voyage-plan', 'appraisal'), ...extra,
  });
  const step = { space: 'Hold 1', quantity: 4000, ballast: 'Tank 1 out', draftForward: 7, draftAft: 7.5, bending: 62, shear: 48 };
  const cargo = (extra = {}) => ({
    port: 'Mumbai', berth: 'BPT 4', operation: 'Loading', stowage: [{ space: 'Hold 1', cargo: 'Wheat', quantity: 8000 }], steps: [step],
    gm: 2.1, gmRequired: 0.15, maxDraft: 10, stopSignal: 'VHF 14', terminalPerson: 'R. Shah', agreed: true, ...extra,
  });
  const log = (extra = {}) => ({
    port: 'Mumbai, BPT 4', operation: 'Loading', from: ago(6), to: ago(2), quantities: [{ space: 'Hold 1', cargo: 'Wheat', moved: 900, total: 2100 }],
    draftForward: 6, draftAft: 6.8, checks: all('cargo-log', 'checks'), ...extra,
  });
  const arrival = (extra = {}) => ({ port: 'Mumbai', endOfPassage: ago(5), draftForward: 9, draftAft: 9.4, fuel: [{ type: 'VLSFO', remaining: 410 }], ...extra });
  const facts = (events: unknown[]) => ({ port: 'Mumbai', berth: 'BPT 4', operation: 'Loading', events, signedByAgent: true });

  it('officers of the watch read a voyage plan once the Master accepted it, the cook never', async () => {
    const res = await send('chief-officer', 'voyage-plan', plan());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await open('third-officer', res.body.id)).status).toBe(404);
    expect((await act('master', res.body.id, 'accept')).body.status).toBe('closed');
    expect((await open('third-officer', res.body.id)).status).toBe(200);
    expect((await open('cook-steward', res.body.id)).status).toBe(404);
  });

  it('a voyage plan below its own under-keel clearance, or with something unsettled, is refused', async () => {
    const refused = async (extra: object) => (await send('chief-officer', 'voyage-plan', plan(extra))).body.message;
    expect(await refused({ legs: [leg, { ...leg, ukc: 1.4 }] })).toMatch(/Leg 2, Pilot station: the under-keel clearance of 1.4 m/);
    expect(await refused({ legs: [{ ...leg, fixing: '' }] })).toMatch(/Leg 1/);
    expect(await refused({ eta: ahead(1) })).toMatch(/arrive after/);
    expect(await refused({ appraisal: all('voyage-plan', 'appraisal', 'no') })).toMatch(/Settle this/);
    expect((await send('third-officer', 'voyage-plan', plan())).status).toBe(403);
  });

  it('a cargo plan over a limit, or not agreed with the terminal, is refused', async () => {
    const refused = async (extra: object) => (await send('chief-officer', 'cargo-plan', cargo(extra))).body.message;
    expect((await send('chief-officer', 'cargo-plan', cargo())).body.waitingOn.roleKey).toBe('master');
    expect(await refused({ agreed: false })).toMatch(/terminal representative/);
    expect(await refused({ gm: 0.1 })).toMatch(/GM of 0.1 m/);
    expect(await refused({ steps: [step, { ...step, bending: -104 }] })).toMatch(/Step 2: the bending moment/);
    expect(await refused({ steps: [{ ...step, draftAft: 10.2 }] })).toMatch(/deeper than the 10 m/);
  });

  it('the next watch reads a cargo log as soon as it is sent, and its totals must add up', async () => {
    const res = await send('chief-officer', 'cargo-log', log());
    expect(res.body.status, JSON.stringify(res.body)).toBe('closed');
    const mine = await send('third-officer', 'cargo-log', log());
    expect(mine.body.waitingOn.roleKey).toBe('chief-officer');
    expect((await open('third-officer', res.body.id)).status).toBe(200);
    expect((await open('welder', res.body.id)).status).toBe(404);
    expect((await send('third-officer', 'cargo-log', log({ quantities: [{ space: 'Hold 1', moved: 900, total: 200 }] }))).body.message).toMatch(/total so far/);
    expect((await send('third-officer', 'cargo-log', log({ checks: all('cargo-log', 'checks', 'no') }))).body.message).toMatch(/remarks/);
  });

  it('an arrival report goes on to operations, and its times must be possible', async () => {
    const res = await send('chief-officer', 'arrival-report', arrival({ pilotOn: ago(4), firstLine: ago(3), allFast: ago(2) }));
    expect((await act('master', res.body.id, 'accept')).body.waitingOn.roleKey).toBe('ops-manager');
    expect((await send('chief-officer', 'arrival-report', arrival({ firstLine: ago(2), allFast: ago(3) }))).body.message).toMatch(/all fast/);
    expect((await send('chief-officer', 'arrival-report', arrival({ draftAft: -1 }))).status).toBe(400);
  });

  it('a statement of facts lists its events in order', async () => {
    const [first, second] = [{ date: '2026-12-20', time: '08:00', event: 'Cargo started' }, { date: '2026-12-20', time: '11:30', event: 'Rain stop' }];
    expect((await send('chief-officer', 'statement-of-facts', facts([first, second]))).status).toBe(200);
    expect((await send('chief-officer', 'statement-of-facts', facts([second, first]))).body.message).toMatch(/"Cargo started" is earlier/);
  });

  it('checks before departure that were not in order need an explanation', async () => {
    const checks = { port: 'Mumbai', checkedAt: ago(1), checks: all('departure-checks', 'checks', 'no') };
    expect((await send('third-officer', 'departure-checks', checks)).status).toBe(400);
    expect((await send('third-officer', 'departure-checks', { ...checks, action: 'Plan accepted at 10:00' })).status).toBe(200);
  });
});

describe("the Master's orders", () => {
  const night = (extra = {}) => ({ validFrom: '2026-12-25', orders: 'Keep to the track', callMaster: 'At the pilot station', ...extra });
  it('wait for every officer of the watch until each signed, and only the newest', async () => {
    const old = await send('master', 'night-orders', night());
    expect(old.body.status, JSON.stringify(old.body)).toBe('closed');
    expect(await inbox('third-officer')).toContain(old.body.id);
    const { body: { id } } = await send('master', 'night-orders', night({ orders: 'Slow down at 02:00' }));
    expect(await inbox('third-officer')).not.toContain(old.body.id);
    expect(await inbox('chief-engineer')).not.toContain(id);
    expect((await open('third-officer', id)).body.canAcknowledge).toBe(true);
    expect((await open('cook-steward', id)).status).toBe(404);
    expect((await act('master', id, 'acknowledge')).status).toBe(403);

    const twice = await Promise.all([act('third-officer', id, 'acknowledge'), act('third-officer', id, 'acknowledge')]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await inbox('third-officer')).not.toContain(id);
    expect(await inbox('chief-officer')).toContain(id);
    const seen = (await open('master', id)).body;
    expect(seen.signatures).toMatchObject([{ name: 'Test chief-officer', at: null }, { name: 'Test second-officer', at: null }, { name: 'Test third-officer', at: expect.any(String) }]);
    expect(seen.canAcknowledge).toBe(false);
    expect((await send('chief-officer', 'night-orders', night())).status).toBe(403);
  });
});

describe('stability, dangerous goods, mooring and bunkers', () => {
  const all = (key: string, answer = 'yes') => Object.fromEntries(
    (tpl[key].version.fields.find((x: any) => x.key === 'checks').options as string[]).map((o, i) => [o, i ? 'yes' : answer]));
  const refused = async (who: string, key: string, values: object) => { const r = await send(who, key, values); expect(r.status).toBe(400); return r.body.message; };

  it('a stability condition outside a limit is refused', async () => {
    const good = { condition: 'Departure', port: 'Mumbai', calculatedAt: ago(1), displacement: 41000, draftForward: 9, draftAft: 9.4, draftAllowed: 10, gm: 1.8, gmRequired: 0.15, bending: 70, shear: 55, otherCriteria: true };
    expect((await send('chief-officer', 'stability-condition', good)).body.waitingOn.roleKey).toBe('master');
    expect(await refused('chief-officer', 'stability-condition', { ...good, gm: 0.1 })).toMatch(/GM of 0.1/);
    expect(await refused('chief-officer', 'stability-condition', { ...good, shear: -101 })).toMatch(/shear force/);
    expect(await refused('chief-officer', 'stability-condition', { ...good, draftAft: 11.2 })).toMatch(/load line/);
    expect(await refused('chief-officer', 'stability-condition', { ...good, otherCriteria: false })).toMatch(/criteria/);
  });

  it('ballast, dangerous goods, mooring and anchor records need what an inspector asks for', async () => {
    const ballast = { operation: 'Discharge to the sea', startedAt: ago(2), endedAt: ago(1), position: 'Mumbai', tanks: [{ tank: 'WBT 1', quantity: 300 }], treated: true, bookWritten: true };
    expect((await send('third-officer', 'ballast-water-entry', ballast)).status).toBe(200);
    expect(await refused('third-officer', 'ballast-water-entry', { ...ballast, treated: false })).toMatch(/why/);
    const item = { un: 'UN 1263', name: 'PAINT', hazard: '3', group: 'II', quantity: 400, stowage: 'Bay 02' };
    const goods = { port: 'Mumbai', goods: [item], checks: all('dangerous-goods-list'), emergencyContact: '+91 22 0000' };
    expect((await send('chief-officer', 'dangerous-goods-list', goods)).status).toBe(200);
    expect(await refused('chief-officer', 'dangerous-goods-list', { ...goods, goods: [{ ...item, un: '126' }] })).toMatch(/four digits/);
    const mooring = (condition: string, extra = {}) => ({ inspectedOn: '2026-12-20', items: [{ item: 'Line 3', condition, finding: 'Two strands cut' }], ...extra });
    expect(await refused('chief-officer', 'mooring-inspection', mooring('Take out of use'))).toMatch(/taken out of use/);
    // The Chief Officer wrote it, so it goes to the Master.
    expect((await send('chief-officer', 'mooring-inspection', mooring('Take out of use', { action: 'Replaced' }))).body.waitingOn.roleKey).toBe('master');
    const anchor = { port: 'Fujairah', anchor: 'Port', letGo: ago(3), position: "25°10'N 056°25'E", shackles: 6, depth: 80, aweigh: ago(4) };
    expect(await refused('third-officer', 'anchor-log', anchor)).toMatch(/end after/);
  });

  it('bunkers: no start with an open check or a tank too full, and the delivery note is kept', async () => {
    const line = { product: 'VLSFO', quantity: 300, tank: 'FO 2 P', filled: 84 };
    const checks = { port: 'Fujairah', supplier: 'Barge One', fuel: [line], maxFill: 85, rate: 200, stopSignal: 'VHF 17, STOP', checks: all('bunker-checks') };
    expect((await send('second-engineer', 'bunker-checks', checks)).body.waitingOn.roleKey).toBe('chief-engineer');
    expect(await refused('second-engineer', 'bunker-checks', { ...checks, fuel: [{ ...line, filled: 92 }] })).toMatch(/92 % full/);
    expect(await refused('second-engineer', 'bunker-checks', { ...checks, checks: all('bunker-checks', 'no') })).toMatch(/every check/);
    const note = (await evidenceFrom(env.app, tok['second-engineer']!, 'bdn.pdf')).map((x) => ({ ...x, name: 'bdn.pdf' }));
    const got = { port: 'Fujairah', startedAt: ago(2), endedAt: ago(1), supplier: 'Gulf Fuel, Fujairah, +971 9', noteNumber: 'B-77', product: 'VLSFO', quantity: 300, shipFigure: 298,
      density: 940, sulphur: 0.47, tanks: 'FO 2 P', declaration: true, sampleSeal: 'S-1', note };
    expect(await refused('second-engineer', 'bunker-delivery', { ...got, note: [] })).toBeTruthy();
    expect(await refused('second-engineer', 'bunker-delivery', { ...got, sulphur: 2.8 })).toMatch(/sulphur above 0.5/);
    expect((await send('second-engineer', 'bunker-delivery', got)).status).toBe(200);
  });

  it('soundings and condition readings are checked against capacity and limit', async () => {
    const tank = { tank: 'FO 1', content: 'VLSFO', quantity: 120, unit: 't', capacity: 400 };
    expect((await send('third-engineer', 'tank-soundings', { takenAt: ago(1), tanks: [tank] })).status).toBe(200);
    expect(await refused('third-engineer', 'tank-soundings', { takenAt: ago(1), tanks: [{ ...tank, quantity: 420 }] })).toMatch(/more than the tank holds/);
    const reading = { takenOn: '2026-12-20', kind: 'Vibration', readings: [{ equipment: 'Turbocharger', value: 9, limit: 7 }] };
    expect(await refused('second-engineer', 'condition-readings', reading)).toMatch(/over its limit/);
    expect((await send('second-engineer', 'condition-readings', { ...reading, action: 'Bearing ordered' })).status).toBe(200);
  });
});

describe('ship certificates', () => {
  const refused = async (values: object) => { const r = await send('chief-officer', 'ship-certificate', values); expect(r.status).toBe(400); return r.body.message; };
  const held = async (who: string) => (await api(who, 'GET', `/api/v2/forms/ship-certificates?vesselId=${vessel}`)).body.items;
  it('the newest record of each certificate is on the list, checked or not', async () => {
    const scan = async () => (await evidenceFrom(env.app, tok['chief-officer']!, 'c.pdf')).map((x) => ({ ...x, name: 'c.pdf' }));
    const cert = { certificate: 'International Load Line Certificate', reason: 'New or renewed', kind: 'Full term', number: 'LL-1', issuedBy: 'Class', issuedOn: '2022-01-10', expiresOn: '2027-01-09' };
    const first = await send('chief-officer', 'ship-certificate', { ...cert, scan: await scan() });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // Not accepted yet: on the list, but marked.
    expect(await held('master')).toMatchObject([{ number: 'LL-1', checked: false, waitingOn: 'Master' }]);
    await act('master', first.body.id, 'accept');
    expect(await held('chief-engineer')).toMatchObject([{ number: 'LL-1', checked: false, waitingOn: 'Technical Superintendent' }]);
    // Nobody is Technical Superintendent here, so this appoints one.
    const email = `ts.${Math.random().toString(36).slice(2, 8)}@example.com`;
    const ts = await api('admin', 'POST', '/api/v2/admin/users', { email, fullName: 'Test TS', roleKey: 'tech-superintendent', temporaryPassword: PASSWORD, accessValidFrom: ago(1) });
    tok.ts = (await login(env.app, email)).token!;
    const o = await env.owner.connect();
    try {
      await o.query('begin');
      await o.query(`select set_config('app.client_id', $1, true)`, [clientId]);
      await o.query(`insert into vessel_assignments (client_id, vessel_id, area_code, user_id, valid_from, kind, covering_for_user_id, reason)
        values ($1, $2, 'WHS', $3, now() - interval '1 day', 'cover', $4, 'On leave')`, [clientId, vessel, ts.body.id, ids.dpa]);
      await o.query('commit');
    } finally { o.release(); }
    expect((await act('ts', first.body.id, 'accept')).body.status).toBe('closed');
    expect(await held('ts')).toMatchObject([{ number: 'LL-1', checked: true, waitingOn: null }]);

    // Ends within 90 days: a reminder that only the renewed certificate takes away.
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const waiting = async (who: string) => (await api(who, 'GET', '/api/v2/inbox')).body.waitingForms.filter((x: any) => x.title === 'Ship certificate');
    const radio = { ...cert, certificate: 'Ship radio licence', number: 'R-1', expiresOn: day(80), surveyUntil: day(20) };
    const old = (await send('chief-officer', 'ship-certificate', { ...radio, scan: await scan() })).body;
    // The Master has it once: to review. The reminder follows when that is done.
    expect((await waiting('master')).filter((x: any) => x.id === old.id)).toMatchObject([{ step: expect.stringMatching(/review/), subject: 'Ship radio licence' }]);
    await act('master', old.id, 'accept');
    const reminder = [expect.objectContaining({ id: old.id, subject: 'Ship radio licence', step: 'Survey window closes: renew', dueAt: `${day(20)}T12:00:00.000Z`, overdue: false })];
    for (const who of ['master', 'chief-officer']) expect(await waiting(who)).toEqual(expect.arrayContaining(reminder));
    expect(await waiting('chief-engineer')).toEqual([]);
    const passed = (await send('chief-officer', 'ship-certificate', { ...radio, expiresOn: day(-1), surveyUntil: undefined, scan: await scan() })).body;
    expect((await waiting('chief-officer')).filter((x: any) => x.subject === 'Ship radio licence')).toMatchObject([{ id: passed.id, step: 'Date passed: renew', overdue: true }]);
    await send('chief-officer', 'ship-certificate', { ...radio, expiresOn: day(900), surveyUntil: day(400), scan: await scan() });
    expect((await waiting('chief-officer')).filter((x: any) => x.subject === 'Ship radio licence')).toEqual([]);
    await send('chief-officer', 'ship-certificate', { ...radio, reason: 'No longer held', remarks: 'Test over' });
    await send('chief-officer', 'ship-certificate', { ...cert, number: 'LL-2', issuedOn: '2026-12-01', expiresOn: '2031-11-30', scan: await scan() });
    const gear = { ...cert, certificate: 'Cargo gear certificate', number: 'CG', expiresOn: '2027-05-01' };
    await send('chief-officer', 'ship-certificate', { ...gear, item: 'Crane 1', scan: await scan() });
    await send('chief-officer', 'ship-certificate', { ...gear, item: 'Crane 2', scan: await scan() });
    expect((await held('master')).map((c: any) => [c.number, c.item])).toEqual([['CG', 'Crane 1'], ['CG', 'Crane 2'], ['LL-2', null]].map((x) => expect.arrayContaining(x)));
    expect((await send('chief-officer', 'ship-certificate', { ...gear, item: ' crane 2', reason: 'No longer held', remarks: 'Crane removed' })).status).toBe(200);
    expect((await held('master')).map((c: any) => c.number)).toEqual(['CG', 'LL-2']);
    expect(await held('cook-steward')).toEqual([]);

    expect(await refused(cert)).toMatch(/scan/);
    expect(await refused({ ...cert, scan: await scan(), expiresOn: undefined })).toMatch(/expiry date/);
    expect(await refused({ ...cert, scan: await scan(), expiresOn: '2021-01-01' })).toMatch(/expire after/);
    expect(await refused({ ...cert, certificate: 'Other', scan: await scan() })).toMatch(/name of the certificate/);
  });
});

describe('stock counts', () => {
  const line = { item: 'Fuel injector', partNumber: 'F-1', onBoard: 2, unit: 'pcs', minimum: 4 };
  it('the next person who counts a store reads the last count, others do not', async () => {
    const paint = await send('bosun', 'stock-deck', { validFrom: '2026-12-20', items: [{ item: 'Paint', onBoard: 40, unit: 'l', minimum: 20 }] });
    expect(paint.body.waitingOn.roleKey).toBe('chief-officer');
    const count = await send('master', 'stock-medicines', { validFrom: '2026-12-20', items: [line] });
    expect(count.status).toBe(403);
    // The Chief Officer counted, the Master accepts, the Second Officer reads it and the cook does not.
    const meds = (await send('chief-officer', 'stock-medicines', { validFrom: '2026-12-20', items: [{ item: 'Paracetamol 500 mg', onBoard: 90, unit: 'pcs', bestBefore: '2027-04-01' }] })).body;
    expect((await open('second-officer', meds.id)).status).toBe(404);
    expect((await act('master', meds.id, 'accept')).body.status).toBe('closed');
    expect((await open('second-officer', meds.id)).status).toBe(200);
    expect((await open('cook-steward', meds.id)).status).toBe(404);
  });
  it('a line needs a quantity and a unit, and is not on the list twice', async () => {
    const spares = (items: object[]) => send('second-engineer', 'stock-spares', { validFrom: '2026-12-20', items });
    expect((await spares([line])).status).toBe(200);
    expect((await spares([{ item: 'Gasket' }])).body.message).toMatch(/Line 1/);
    expect((await spares([line, { ...line, item: ' fuel injector' }])).body.message).toMatch(/twice/);
    expect((await spares([line, { ...line, place: 'Bridge deck locker' }])).status).toBe(200);
  });
});

describe('inspections', () => {
  it('every check answered No needs an open point with a person', async () => {
    const lists = tpl['psc-readiness'].version.fields.filter((x: any) => x.type === 'checklist');
    const answers = Object.fromEntries(lists.map((l: any) => [l.key, Object.fromEntries(l.options.map((o: string) => [o, 'yes']))]));
    const check = { checkedOn: '2026-12-20', port: 'Rotterdam', ...answers };
    expect((await send('second-engineer', 'psc-readiness', check)).body.waitingOn.roleKey).toBe('master');
    answers.engine[Object.keys(answers.engine)[0]!] = 'no';
    expect((await send('second-engineer', 'psc-readiness', { ...check, ...answers })).body.message).toMatch(/1 check is/);
    expect((await send('second-engineer', 'psc-readiness', { ...check, open: [{ point: 'Leak at purifier', action: 'New seal', who: '3E' }] })).status).toBe(200);
  });
  it('one visit is recorded once, and its result must fit the list', async () => {
    const visit = { regime: 'Paris MoU', inspectedAt: ago(5), port: 'Rotterdam', outcome: 'Deficiencies or observations', deficiencyList: [{ code: '01101', finding: 'Certificate missing', action: 'Rectify before departure' }] };
    expect((await send('master', 'inspection-on-board', { ...visit, deficiencyList: [] })).body.message).toMatch(/List the/);
    expect((await send('master', 'inspection-on-board', { ...visit, outcome: 'No deficiencies' })).body.message).toMatch(/some are listed/);
    expect((await send('master', 'inspection-on-board', { ...visit, outcome: 'Detained' })).body.message).toMatch(/company at once/);
    const sent = await send('master', 'inspection-on-board', visit);
    expect(sent.body.waitingOn.roleKey, JSON.stringify(sent.body)).toBe('qhse-manager');
    expect((await send('chief-officer', 'inspection-on-board', visit)).status).toBe(409);
    const office = { regime: 'Paris MoU', inspectedAt: visit.inspectedAt, port: 'Rotterdam', outcome: 'Deficiencies, not detained', deficiencies: 1, remarks: 'As told by the agent' };
    const twice = await send('qhse-manager', 'inspection-record', office);
    expect(twice.status).toBe(409);
    expect(twice.body.message).toContain(sent.body.reference);
    expect((await send('qhse-manager', 'inspection-record', { ...office, regime: 'CDI' })).status).toBe(200);
  });
});

describe('bridge', () => {
  const refused = async (who: string, key: string, values: object) => { const r = await send(who, key, values); expect(r.status, JSON.stringify(r.body)).toBe(400); return r.body.message; };
  it('the next officer reads the last equipment check, and a defect needs a finding', async () => {
    const check = { validFrom: '2026-12-20', items: [{ equipment: 'EPIRB', place: 'Bridge wing', state: 'In order', validUntil: '2028-01-01' }] };
    const sent = (await send('second-officer', 'equipment-radio', check)).body;
    expect(sent.waitingOn.roleKey).toBe('master');
    expect((await open('third-officer', sent.id)).status).toBe(404);
    await act('master', sent.id, 'accept');
    expect((await open('third-officer', sent.id)).status).toBe(200);
    expect((await open('bosun', sent.id)).status).toBe(404);
    expect(await refused('third-officer', 'equipment-radio', { ...check, items: [{ equipment: 'EPIRB', state: 'Out of order' }] })).toMatch(/EPIRB: write/);
  });
  it('compass errors must follow from the bearings, also across north', async () => {
    const seen = { observedAt: ago(1), position: "33°N 127°E", method: 'Sun or star azimuth', trueBearing: 0.5, gyroBearing: 359.8, gyroError: 0.7 };
    expect((await send('third-officer', 'compass-error', seen)).body.status).toBe('closed');
    expect(await refused('third-officer', 'compass-error', { ...seen, gyroError: -0.7 })).toMatch(/is 0.7° by the bearings/);
    expect((await send('third-officer', 'compass-error', { ...seen, compassBearing: 6, variation: -5.5, deviation: 0 })).status).toBe(200);
    expect(await refused('third-officer', 'compass-error', { ...seen, compassBearing: 6, variation: 5.5, deviation: 0 })).toMatch(/deviation is -11.0/);
  });
  it('charts that are not corrected need an explanation', async () => {
    const charts = { validFrom: '2026-12-20', noticeWeek: '2026/51', everyEcdis: true, voyageCovered: true, permitUntil: '2027-06-30' };
    expect((await send('second-officer', 'chart-status', charts)).status).toBe(200);
    expect(await refused('second-officer', 'chart-status', { ...charts, noticeWeek: 'week 51' })).toMatch(/year and week/);
    expect(await refused('second-officer', 'chart-status', { ...charts, voyageCovered: false })).toMatch(/missing or expired/);
    expect(await refused('second-officer', 'chart-status', { ...charts, permitUntil: '2026-12-01' })).toMatch(/missing or expired/);
  });
  it('everyone on board reads the weather, and a storm without a warning asks for the danger message', async () => {
    const weather = { observedAt: ago(1), position: 'At sea', windFrom: 'NE', windSpeed: 18, waves: 1.8, pressure: 1012, visibility: 12 };
    const { body: { id } } = await send('third-officer', 'weather-observation', weather);
    expect((await open('bosun', id)).status).toBe(200);
    expect(await refused('third-officer', 'weather-observation', { ...weather, pressure: 29.9 })).toMatch(/hPa/);
    const storm = { startedAt: ago(9), endedAt: ago(2), position: 'At sea', windFrom: 'NE', windSpeed: 50, waves: 9, warned: false, actions: 'Hove to', damage: false, inspection: 'Deck and holds, nothing found' };
    expect(await refused('second-officer', 'heavy-weather', storm)).toMatch(/danger message/);
    expect((await send('second-officer', 'heavy-weather', { ...storm, dangerMessage: true })).body.waitingOn.roleKey).toBe('master');
  });
});

describe('machinery and electrical', () => {
  const refused = async (who: string, key: string, values: object) => { const r = await send(who, key, values); expect(r.status, JSON.stringify(r.body)).toBe(400); return r.body.message; };
  const reading = { equipment: 'Main engine', reading: 'Lubricating oil pressure', value: 3.2, unit: 'bar', lowest: 2.5, highest: 4 };
  const taken = { validFrom: '2026-12-20', time: '08:00', mode: 'Running' };
  it('readings outside their limits need a remark, and the next engineer reads the last ones', async () => {
    const sent = (await send('second-engineer', 'engine-readings', { ...taken, items: [reading] })).body;
    expect(sent.status).toBe('closed');
    expect((await open('third-engineer', sent.id)).status).toBe(200);
    expect((await open('bosun', sent.id)).status).toBe(404);
    const low = { ...reading, value: 2.1 };
    expect(await refused('third-engineer', 'engine-readings', { ...taken, items: [low] })).toMatch(/pressure is outside its limits/);
    expect((await send('third-engineer', 'engine-readings', { ...taken, items: [{ ...low, remarks: 'Filter changed over' }] })).status).toBe(200);
    expect(await refused('third-engineer', 'engine-readings', { ...taken, items: [{ equipment: 'Boiler' }] })).toMatch(/Line 1/);
    expect(await refused('eto', 'insulation-tests', { validFrom: '2026-12-20', items: [{ equipment: 'Fan 2', value: 0.4, unit: 'MΩ', lowest: 1 }] })).toMatch(/Fan 2 is outside/);
  });
  it('main engine performance and crankshaft deflection are compared with the limits of the maker', async () => {
    const cylinders = [1, 2, 3].map((n) => ({ cylinder: String(n), exhaust: 340 + n, compression: 120, maximum: 150 }));
    const engine = { validFrom: '2026-12-20', hours: 41000, rpm: 98, load: 75, spread: 30, cylinders };
    expect((await send('second-engineer', 'main-engine-performance', engine)).body.waitingOn.roleKey).toBe('chief-engineer');
    expect(await refused('second-engineer', 'main-engine-performance', { ...engine, cylinders: [...cylinders, { cylinder: '4', exhaust: 420 }] })).toMatch(/Cylinder 4 is more than 30/);
    expect(await refused('second-engineer', 'main-engine-performance', { ...engine, cylinders: [{ ...cylinders[0], maximum: 90 }] })).toMatch(/below the compression/);
    const web = { cylinder: '1', bottomPort: 0, port: -0.02, top: -0.05, starboard: 0.01, bottomStarboard: 0.02 };
    const shaft = { validFrom: '2026-12-20', hours: 41000, state: 'Warm', limit: 0.1, cylinders: [web] };
    expect((await send('chief-engineer', 'crankshaft-deflection', shaft)).status).toBe(200);
    expect(await refused('chief-engineer', 'crankshaft-deflection', { ...shaft, limit: 0.05 })).toMatch(/0.060 mm, and 0.05 mm/);
    expect(await refused('chief-engineer', 'crankshaft-deflection', { ...shaft, cylinders: [{ cylinder: '1', top: 0 }] })).toMatch(/all five/);
  });
  it('emergency generator, shore power and blackout', async () => {
    const test = { validFrom: '2026-12-20', test: 'Automatic start on loss of main power', started: true, seconds: 18, minutes: 30, fuel: 90 };
    expect((await send('eto', 'emergency-power-test', test)).body.waitingOn.roleKey).toBe('chief-engineer');
    expect(await refused('eto', 'emergency-power-test', { ...test, seconds: 52 })).toMatch(/within 45 s/);
    expect(await refused('eto', 'emergency-power-test', { ...test, seconds: undefined })).toMatch(/Give the seconds/);
    const checks = Object.fromEntries(tpl['shore-power-connection'].version.fields.find((x: any) => x.key === 'checks').options.map((o: string) => [o, 'yes']));
    const shore = { port: 'Rotterdam', inCharge: 'ETO and terminal', voltage: 440, frequency: 60, checks, connectedAt: ago(5), disconnectedAt: ago(1) };
    expect((await send('eto', 'shore-power-connection', shore)).status).toBe(200);
    expect(await refused('eto', 'shore-power-connection', { ...shore, checks: { ...checks, [Object.keys(checks)[1]!]: 'no' } })).toMatch(/every check/);
    const blackout = { startedAt: ago(4), restoredAt: ago(3.9), situation: 'At sea', emergencySupply: true, recovery: 'Second generator started', cause: 'Fuel filter clogged', action: 'Filters changed' };
    expect((await send('eto', 'blackout-report', blackout)).status).toBe(200);
    expect(await refused('eto', 'blackout-report', { ...blackout, restoredAt: ago(6) })).toMatch(/come back after/);
  });
  it('a calibration that ended needs an action, and a daily report goes to the officer above', async () => {
    const register = (line: object) => ({ validFrom: '2026-12-20', items: [{ equipment: 'Torque wrench', certificate: 'TW-1', state: 'In order', ...line }] });
    expect((await send('eto', 'calibration-register', register({ validUntil: '2027-05-01' }))).status).toBe(200);
    expect(await refused('eto', 'calibration-register', register({ validUntil: '2026-11-01' }))).toMatch(/date has passed/);
    const day = { reportDate: '2026-12-20', work: 'Purifier 1 cleaned', abnormal: false };
    expect(await refused('third-engineer', 'daily-report-engine', { ...day, abnormal: true })).toMatch(/abnormal/);
    for (const [who, form, next] of [['third-engineer', 'engine', 'second-engineer'], ['eto', 'electrical', 'chief-engineer'], ['third-officer', 'deck', 'master']] as const) {
      const sent = await send(who, `daily-report-${form}`, day);
      expect(sent.body.waitingOn?.roleKey, JSON.stringify(sent.body)).toBe(next);
      expect(await inbox(next)).toContain(sent.body.id);
    }
  });
});

describe('life on board and monthly reports', () => {
  const refused = async (who: string, key: string, values: object, status = 400) => { const r = await send(who, key, values); expect(r.status, JSON.stringify(r.body)).toBe(status); return r.body.message; };
  const day = { date: '2026-12-21', breakfast: 'Eggs', lunch: 'Fish and rice', dinner: 'Chicken curry' };
  it('everyone reads the menu after the Master accepted it, and it covers one week', async () => {
    const menu = { validFrom: '2026-12-21', persons: 22, days: [day, { ...day, date: '2026-12-27' }] };
    const sent = (await send('cook-steward', 'weekly-menu', menu)).body;
    expect(sent.waitingOn.roleKey).toBe('master');
    expect((await open('welder', sent.id)).status).toBe(404);
    expect((await act('master', sent.id, 'accept')).status).toBe(200);
    expect((await open('welder', sent.id)).status).toBe(200);
    expect(await refused('cook-steward', 'weekly-menu', { ...menu, days: [{ ...day, date: '2026-12-28' }] })).toMatch(/not in the 7 days/);
    expect(await refused('cook-steward', 'weekly-menu', { ...menu, days: [day, day] })).toMatch(/twice/);
    const lunch = { meal: 'Lunch', served: 21 };
    expect((await send('cook-steward', 'meal-log', { date: '2026-12-21', meals: [lunch] })).body.status).toBe('closed');
    expect(await refused('cook-steward', 'meal-log', { date: '2026-12-21', meals: [lunch, lunch] })).toMatch(/Lunch is there twice/);
  });
  it('a work plan is posted at once, and nobody has two cabins', async () => {
    const plan = (await send('bosun', 'work-plan-deck', { validFrom: '2026-12-21', jobs: [{ who: 'AB 1', job: 'Chip hatch 2' }] })).body;
    expect(plan.status).toBe('closed');
    expect((await open('welder', plan.id)).status).toBe(200);
    expect(await refused('second-engineer', 'work-plan-engine', { validFrom: '2026-12-21', jobs: [{ who: 'Oiler' }] })).toMatch(/Line 1/);
    const cabin = { cabin: '301', name: 'J. Park', state: 'In order' };
    const sent = (await send('chief-officer', 'cabin-list', { validFrom: '2026-12-21', cabins: [cabin, { cabin: '302' }] })).body;
    expect((await act('master', sent.id, 'accept')).status).toBe(200);
    expect((await open('second-officer', sent.id)).status).toBe(200);
    expect((await open('bosun', sent.id)).status).toBe(404);
    expect(await refused('chief-officer', 'cabin-list', { validFrom: '2026-12-21', cabins: [cabin, { cabin: '303', name: 'j.  park' }] })).toMatch(/two cabins/);
  });
  it('the welfare fund must add up, and a welfare request stays between its author and the Master', async () => {
    const fund = { validFrom: '2026-12-21', currency: 'USD', opening: 100.1, movements: [{ date: '2026-12-20', what: 'Barbecue', out: 40.3 }], closing: 59.8 };
    expect((await send('chief-officer', 'welfare-fund', fund)).status).toBe(200);
    expect(await refused('chief-officer', 'welfare-fund', { ...fund, closing: 60 })).toMatch(/balance of 59.80/);
    const asked = (await send('welder', 'welfare-request', { subject: 'Call home', details: 'Family matter' })).body;
    expect((await open('master', asked.id)).status).toBe(200);
    for (const who of ['chief-officer', 'chief-engineer', 'bosun']) expect((await open(who, asked.id)).status, who).toBe(404);
  });
  it('an expired document and a poor inspection need an action, and Crewing reads the documents', async () => {
    const list = (line: object) => ({ validFrom: '2026-12-21', documents: [{ name: 'J. Park', document: 'Medical certificate', ...line }] });
    expect(await refused('chief-officer', 'crew-documents', list({ expiresOn: '2026-12-01' }))).toMatch(/has expired/);
    const sent = (await send('chief-officer', 'crew-documents', list({ expiresOn: '2027-12-01' }))).body;
    expect((await act('master', sent.id, 'accept')).body.waitingOn.roleKey).toBe('crewing-officer');
    const checks = Object.fromEntries(tpl['accommodation-inspection'].version.fields.find((x: any) => x.key === 'checks').options.map((o: string) => [o, 'no']));
    expect(await refused('chief-officer', 'accommodation-inspection', { date: '2026-12-21', inspectors: 'Chief Officer', checks })).toMatch(/what was found/);
  });
  it('a monthly report is sent once, after the month, and counts the records of the ship', async () => {
    const report = { voyages: 'Rotterdam to Santos', seaDays: 20, portDays: 10, safety: 'No accidents', technical: 'Good', people: 'Two joined' };
    const now = new Date();
    const end = (back: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1 - back, 0)).toISOString().slice(0, 10);
    const old = (await send('second-engineer', 'permit-general', permit())).body;
    const o = await env.owner.connect();
    try {
      await o.query('begin');
      await o.query(`select set_config('app.client_id', $1, true)`, [clientId]);
      expect((await o.query('update form_records set submitted_at = $2 where id = $1', [old.id, `${end(1)}T12:00:00Z`])).rowCount).toBe(1);
      await o.query('commit');
    } finally { o.release(); }
    const sent = (await send('master', 'monthly-report-master', { ...report, periodTo: end(1) })).body;
    expect(sent.waitingOn.roleKey).toBe('ops-manager');
    expect(JSON.stringify((await open('master', sent.id)).body.history)).toMatch(new RegExp(`in this month: ${tpl['permit-general'].title}.*: 1`));
    expect(await refused('master', 'monthly-report-master', { ...report, periodTo: end(1) }, 409)).toMatch(/already reported/);
    expect(await refused('master', 'monthly-report-master', { ...report, periodTo: '2026-10-30' })).toMatch(/last day/);
    expect(await refused('master', 'monthly-report-master', { ...report, periodTo: end(0) })).toMatch(/not over/);
    expect(await refused('master', 'monthly-report-master', { ...report, periodTo: end(2), seaDays: 25 })).toMatch(/more than/);
    const fuel = { kind: 'VLSFO', unit: 't', before: 500, received: 200, used: 300, left: 400 };
    const engine = { periodTo: end(1), consumed: [fuel], work: 'Purifier overhauled', condition: 'Good' };
    expect(await refused('second-engineer', 'monthly-report-engine', { ...engine, consumed: [{ ...fuel, left: 350 }] })).toMatch(/leave 400.0 t/);
    expect((await send('second-engineer', 'monthly-report-engine', engine)).body.waitingOn.roleKey).toBe('chief-engineer');
  });
});
