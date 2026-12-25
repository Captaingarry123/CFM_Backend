/** Planned maintenance: plans open jobs, closing opens the next one, and nobody eases or verifies their own work. */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { policy } from '../src/modules/maintenance/policy.js';
import { ago, as, evidenceFrom, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

// The stricter rules are tested switched on; the last block tests the PMS as it is without them.
Object.assign(policy, { secondPersonVerifies: true, deferralNeedsApproval: true, nameFromLogin: true });
let env: TestEnv;
let admin: string;
const tok: Record<string, string> = {};
const ids: Record<string, string> = {};
const vessel: Record<string, string> = {};
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function user(name: string, roleKey: string, aboard?: string) {
  const email = `${name}.${Math.random().toString(36).slice(2, 8)}@example.com`.toLowerCase();
  const res = await env.app.inject({ method: 'POST', url: '/api/v2/admin/users', headers: as(admin),
    payload: { email, fullName: name, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(1) } });
  expect(res.statusCode, res.body).toBe(201);
  ids[name] = res.json().id;
  tok[name] = (await login(env.app, email)).token!;
  if (aboard) await signOn(name, roleKey, aboard);
}
/** Contract, approvals and sign-on, as in crew-service.test.ts. */
async function signOn(name: string, rank: string, aboard: string) {
  const crew = await ok(await call('Manager', 'POST', '/api/v2/crew', { fullName: `${name} Crew`, rank, nationality: 'Indian', userId: ids[name] }), 201);
  const doc = await ok(await call('Crewing', 'POST', '/api/v2/contracts', {
    kind: 'contract', crewId: crew.id, vesselId: vessel[aboard], joiningPort: 'Singapore', startDate: '2027-01-15', durationMonths: 6, wage: 4000, currency: 'USD' }), 201);
  for (const [who, action] of [['Crewing', 'submit'], ['CrewSupt', 'supt_approve'], ['Manager', 'manager_approve'], [name, 'record_signed']]) {
    await ok(await call(who!, 'POST', `/api/v2/contracts/${doc.id}/actions`, { action }));
  }
  await ok(await call('Crewing', 'POST', `/api/v2/crew/${crew.id}/sign-on`, { vesselId: vessel[aboard], contractId: doc.id, signedOnAt: ago(0.5) }), 201);
}

const call = (who: string, method: 'GET' | 'POST' | 'PATCH', path: string, payload?: unknown) =>
  env.app.inject({ method, url: path.startsWith('/api') ? path : `/api/v2/maintenance${path}`, headers: as(tok[who]!), payload: payload as any });
async function ok(res: Awaited<ReturnType<typeof call>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
const openJobs = async (who = 'Chief', extra = '') => (await ok(await call(who, 'GET', `/jobs?vesselId=${vessel.A}${extra}`))).items as any[];
const jobOf = async (planId: string) => (await openJobs()).find((j) => j.planId === planId);
const inboxOf = async (who: string) => (await ok(await call(who, 'GET', '/api/v2/inbox'))).waitingForMe as any[];
const decide = (who: string, id: string, action: string, note?: string) => call(who, 'POST', `/api/v2/workflow-records/${id}/actions`, { action, note });

const plan = (over: Record<string, unknown> = {}) => ({
  vesselId: vessel.A, equipment: { code: '601.01', name: 'Main engine' }, task: 'Clean the lube oil filter', everyCount: 1, everyUnit: 'months',
  department: 'engine', roleKey: 'third-engineer', priority: 'C', lastDoneOn: day(-10), ...over,
});
const newPlan = async (over: Record<string, unknown> = {}, who = 'Chief') => ok(await call(who, 'POST', '/plans', plan(over)), 201);
const closing = (over: Record<string, unknown> = {}) => ({ doneOn: day(0), result: 'good', findings: 'Cleaned, no metal found', ...over });

beforeAll(async () => {
  env = await startTestApp();
  const c = await seedClient(env.owner, 'M');
  admin = (await login(env.app, c.adminEmail)).token!;
  for (const [k, name] of [['A', 'MV Alpha'], ['B', 'MV Bravo']]) {
    const v = await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessels', headers: as(admin), payload: { code: randomCode(), imo: randomImo(), name } });
    vessel[k!] = v.json().id;
  }
  await user('Crewing', 'crewing-officer');
  await user('CrewSupt', 'crew-supt');
  await user('Manager', 'crewing-manager');
  for (const [url, payload] of [
    ['/api/v2/admin/vessel-assignments/bulk', { userId: ids.Crewing, areaCode: 'CRW', vesselIds: [vessel.A, vessel.B], validFrom: ago(1) }],
    ['/api/v2/admin/teams', { name: 'Crewing', departmentCode: 'CRW', leadUserId: ids.CrewSupt, memberIds: [ids.Crewing] }],
  ] as const) expect((await env.app.inject({ method: 'POST', url, headers: as(admin), payload })).statusCode).toBe(201);
  await user('Master', 'master', 'A');
  await user('Chief', 'chief-engineer', 'A');
  await user('Second', 'second-engineer', 'A');
  await user('Third', 'third-engineer', 'A');
  await user('Mate', 'chief-officer', 'A');
  await user('Oiler', 'oiler-wiper', 'A');
  await user('OtherChief', 'chief-engineer', 'B');
  await user('Super', 'tech-superintendent');
  await user('Dpa', 'dpa');
  expect((await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessel-assignments/bulk', headers: as(admin),
    payload: { userId: ids.Super, areaCode: 'TEC', vesselIds: [vessel.A], validFrom: ago(1) } })).statusCode).toBe(201);
}, 60_000);
afterAll(async () => env.close());

describe('who sees the maintenance of a ship', () => {
  it('its own crew, Technical and QHSE; not another ship or department', async () => {
    const read = async (who: string) => (await call(who, 'GET', `/summary?vesselId=${vessel.A}`)).statusCode;
    for (const who of ['Master', 'Oiler', 'Super', 'Dpa']) expect(await read(who), who).toBe(200);
    expect(await read('OtherChief')).toBe(404);
    expect(await read('Crewing')).toBe(403);
    const { id } = await newPlan({ task: 'Seen by the own ship only' });
    const job = await jobOf(id);
    expect((await call('OtherChief', 'GET', `/jobs/${job.id}`)).statusCode).toBe(404);
    expect((await call('OtherChief', 'PATCH', `/plans/${id}`, { task: 'Changed from outside', reason: 'Not my ship' })).statusCode).toBe(404);
    expect((await call('OtherChief', 'GET', `/api/v2/audit?entityType=maintenance_job&entityId=${job.id}`)).statusCode).toBe(404);
    expect((await ok(await call('Super', 'GET', `/api/v2/audit?entityType=maintenance_job&entityId=${job.id}`))).items).toHaveLength(1);
  });
});

describe('plans', () => {
  it('a plan opens one job, due one interval after it was last done', async () => {
    const { id } = await newPlan({ lastDoneOn: '2026-01-31' });
    const job = await jobOf(id);
    expect(job).toMatchObject({ dueOn: '2026-02-28', state: 'overdue', kind: 'planned', roleName: 'Third Engineer' });
    expect(job.ref).toMatch(/^[A-Z0-9]{4}-3E-PMS-\d\d-\d{4}$/);
  });

  it('are made by the head of that department, and must be complete', async () => {
    expect((await call('Third', 'POST', '/plans', plan())).statusCode).toBe(403);
    expect((await call('Mate', 'POST', '/plans', plan())).statusCode).toBe(403);
    expect((await call('Dpa', 'POST', '/plans', plan())).statusCode).toBe(403);
    expect((await call('Super', 'POST', '/plans', plan({ task: 'Added from the office' }))).statusCode).toBe(201);
    const refused = async (over: Record<string, unknown>) => {
      const res = await call('Chief', 'POST', '/plans', plan(over));
      expect(res.statusCode, res.body).toBe(400);
      return res.json().message as string;
    };
    expect(await refused({ everyCount: undefined, everyUnit: undefined })).toContain('interval');
    expect(await refused({ statutory: true })).toContain('rule');
    expect(await refused({ lastDoneOn: day(3) })).toContain('future');
    expect(await refused({ roleKey: 'tech-superintendent' })).toContain('rank on board');
    expect(await refused({ equipment: { code: '999', name: 'No counter yet' }, everyHours: 500, lastDoneHours: 0 })).toContain('running hours of this machine first');
  });

  it('a priority A or statutory plan is eased only ashore', async () => {
    const { id } = await newPlan({ task: 'Test the emergency fire pump', priority: 'A' });
    const change = (who: string, over: Record<string, unknown>) => call(who, 'PATCH', `/plans/${id}`, { reason: 'Trying to change', ...over });
    expect((await change('Chief', { everyCount: 2 })).statusCode).toBe(403);
    expect((await change('Chief', { priority: 'C' })).statusCode).toBe(403);
    expect((await change('Chief', { lastDoneOn: day(0) })).statusCode).toBe(403);
    expect((await change('Chief', { status: 'retired' })).statusCode).toBe(403);
    // Stricter, or only better described, is fine; what is not sent stays.
    const after = await ok(await change('Chief', { everyCount: 14, everyUnit: 'days', procedure: 'Run for ten minutes' }));
    expect(after).toMatchObject({ everyCount: 14, everyUnit: 'days', procedure: 'Run for ten minutes', task: 'Test the emergency fire pump', priority: 'A' });
    expect((await jobOf(id)).dueOn).toBe(day(4));
    await ok(await change('Chief', { task: 'Test run the emergency fire pump' }));
    expect((await jobOf(id)).instructions).toBe('Run for ten minutes');
    await ok(await change('Super', { status: 'retired' }));
    expect(await jobOf(id)).toBeUndefined();
  });
});

describe('running hours', () => {
  const machine = { code: '651.01', name: 'Generator engine 1' };
  const report = (over: Record<string, unknown>, who = 'Oiler') => call(who, 'POST', '/readings', { vesselId: vessel.A, equipment: machine, readOn: day(-20), counterHours: 1000, ...over });

  it('only go up, and never faster than the clock', async () => {
    await ok(await report({}), 201);
    expect((await report({ readOn: day(-19), counterHours: 900 })).statusCode).toBe(400);
    expect((await report({ readOn: day(-19), counterHours: 10240 })).statusCode).toBe(400);
    expect((await report({ readOn: day(-21), counterHours: 1001 })).statusCode).toBe(400);
    expect((await report({}, 'Super')).statusCode).toBe(403);
    await ok(await report({ readOn: day(-10), counterHours: 1200 }), 201);
  });

  it('go on counting when the counter is replaced, and a wrong reading can be taken back', async () => {
    expect((await report({ readOn: day(-9), counterHours: 5, counterReplaced: true })).statusCode).toBe(400);
    await ok(await report({ readOn: day(-9), counterHours: 5, counterReplaced: true, remarks: 'Old counter stuck at 1200' }), 201);
    const e = (await ok(await call('Oiler', 'GET', `/equipment?vesselId=${vessel.A}&search=651`))).items[0];
    expect(e.hours).toMatchObject({ counter: 5, total: 1205 });
    await ok(await report({ readOn: day(-8), counterHours: 25 }), 201);
    const readings = (await ok(await call('Oiler', 'GET', `/equipment/${e.id}/readings`))).items;
    const undo = (who: string, readingId: string) => call(who, 'POST', `/equipment/${e.id}/readings/${readingId}/void`, { reason: 'Read the wrong counter' });
    expect((await undo('Oiler', readings[0].id)).statusCode).toBe(403);
    expect((await undo('Chief', readings[1].id)).statusCode).toBe(409);
    await ok(await undo('Chief', readings[0].id));
    expect((await ok(await call('Oiler', 'GET', `/equipment?vesselId=${vessel.A}&search=651`))).items[0].hours.total).toBe(1205);
  });

  it('make a job due by hours, whichever comes first with the calendar', async () => {
    const byHours = await newPlan({ equipment: machine, task: 'Change the oil', everyCount: 5, everyUnit: 'years', everyHours: 500, lastDoneHours: 750 });
    expect(await jobOf(byHours.id)).toMatchObject({ dueHours: 1250, hoursLeft: 45, state: 'due' });
    await ok(await report({ readOn: day(-5), counterHours: 60 }), 201);
    expect((await jobOf(byHours.id)).state).toBe('overdue');
    const job = await jobOf(byHours.id);
    expect((await call('Third', 'POST', `/jobs/${job.id}/close-out`, closing())).json().message).toContain('running hours');
    await ok(await call('Third', 'POST', `/jobs/${job.id}/close-out`, closing({ counterHours: 70 })));
    const next = await jobOf(byHours.id);
    expect(next).toMatchObject({ dueHours: 1770, state: 'scheduled' });
    expect(next.expectedOn).toBeTruthy();
    expect((await ok(await call('Third', 'GET', `/jobs/${job.id}`))).done).toMatchObject({ hours: 1270, onTime: false });
  });

  it('written up late must fit the readings around that day', async () => {
    const p = await newPlan({ equipment: machine, task: 'Clean the air filter', everyCount: undefined, everyUnit: undefined, everyHours: 500, lastDoneHours: 1000, lastDoneOn: day(-15) });
    const job = await jobOf(p.id);
    expect((await call('Third', 'POST', `/jobs/${job.id}/close-out`, closing({ doneOn: day(-7), counterHours: 65 }))).statusCode).toBe(400);
    const done = await ok(await call('Third', 'POST', `/jobs/${job.id}/close-out`, closing({ doneOn: day(-7), counterHours: 40 })));
    expect(done.done.hours).toBe(1240);
  });
});

it('daily readings keep temperature, pressure and consumption, and come from the ship', async () => {
  const reading = { vesselId: vessel.A, equipment: { code: '613.01', name: 'Generator engine' }, readOn: day(0), kind: 'temperature', value: 320, unit: '°C', remarks: 'Exhaust gas' };
  const send = (who: string, over = {}) => call(who, 'POST', '/daily-readings', { ...reading, ...over });
  await ok(await send('Oiler'), 201);
  await ok(await send('Oiler', { kind: 'oil', value: 5, unit: 'L/day' }), 201);
  expect((await send('Super')).statusCode).toBe(403);
  expect((await send('OtherChief')).statusCode).toBe(404);
  expect((await send('Oiler', { readOn: day(3) })).statusCode).toBe(400);
  const [machine] = (await ok(await call('Chief', 'GET', `/equipment?vesselId=${vessel.A}&code=613.01`))).items;
  const list = await ok(await call('Chief', 'GET', `/equipment/${machine.id}/daily-readings`));
  expect(list.items.map((r: any) => [r.kind, r.value, r.unit])).toEqual([['oil', 5, 'L/day'], ['temperature', 320, '°C']]);
  expect((await call('OtherChief', 'GET', `/equipment/${machine.id}/daily-readings`)).statusCode).toBe(404);
});

describe('closing a job', () => {
  it('is for the rank it is given to or a rank above it, on board', async () => {
    const { id } = await newPlan({ task: 'Drain the settling tank' });
    const job = await jobOf(id);
    const close = (who: string, over = {}) => call(who, 'POST', `/jobs/${job.id}/close-out`, closing(over));
    for (const who of ['Oiler', 'Mate', 'Super', 'Dpa']) expect((await close(who)).statusCode, who).toBe(403);
    expect((await close('Third', { doneOn: day(2) })).statusCode).toBe(400);
    expect((await close('Third', { doneOn: day(-11) })).statusCode).toBe(400);
    expect((await close('Third', { result: 'defect' })).statusCode).toBe(400);
    expect((await close('Third', { requisitionRef: 'NOPE-1' })).json().message).toContain('No requisition');
    const done = await ok(await close('Second'));
    expect(done).toMatchObject({ state: 'done', done: { by: 'Second', onTime: true, verifiedBy: null } });
    expect((await close('Second')).statusCode).toBe(409);
    expect(await jobOf(id)).toMatchObject({ dueOn: expect.any(String), state: 'scheduled' });
  });

  it('a statutory job needs proof and the head of department, who can send it back', async () => {
    const { id } = await newPlan({ task: 'Test the oily water separator', statutory: true, regulation: 'MARPOL Annex I reg 14' });
    const job = await jobOf(id);
    const close = async (who: string, evidence?: unknown) => call(who, 'POST', `/jobs/${job.id}/close-out`, closing({ evidence }));
    expect((await close('Third')).json().message).toContain('proof');
    const sent = await ok(await close('Third', await evidenceFrom(env.app, tok.Third!, 'ows.pdf')));
    expect(sent).toMatchObject({ state: 'awaiting_verification', files: [{ name: 'ows.pdf' }] });
    expect(await jobOf(id)).toMatchObject({ id: job.id });  // the next job waits for the decision

    // The proof is opened by whoever reads the ship's maintenance, and nobody else.
    const file = `/api/v2/files/${sent.files[0].fileId}`;
    expect((await call('Super', 'GET', file)).statusCode).not.toBe(404);
    expect((await call('OtherChief', 'GET', file)).statusCode).toBe(404);

    const [item] = (await inboxOf('Chief')).filter((r) => r.data.jobId === job.id);
    expect(item).toMatchObject({ workflow: 'PMV', vesselName: 'MV Alpha' });
    const shown = await ok(await call('Chief', 'GET', `/api/v2/workflow-records/${item.id}`));
    expect(shown.history[0].evidence).toEqual([{ fileId: sent.files[0].fileId, name: 'ows.pdf' }]);
    expect((await decide('Third', item.id, 'verify')).statusCode).toBe(403);
    await ok(await decide('Chief', item.id, 'return', 'The 15 ppm alarm was not tested'));
    expect(await jobOf(id)).toMatchObject({ state: 'scheduled', returnedNote: 'The 15 ppm alarm was not tested' });

    await ok(await close('Third', await evidenceFrom(env.app, tok.Third!)));
    const [again] = (await inboxOf('Chief')).filter((r) => r.data.jobId === job.id);
    await ok(await decide('Chief', again.id, 'verify'));
    expect((await ok(await call('Chief', 'GET', `/jobs/${job.id}`))).done.verifiedBy).toBe('Chief');
    expect((await jobOf(id)).id).not.toBe(job.id);
  });

  it('done by the head of department, it is verified by the Master; with nobody else on board, ashore', async () => {
    const { id } = await newPlan({ task: 'Test the emergency generator', priority: 'A', roleKey: 'chief-engineer' });
    await ok(await call('Chief', 'POST', `/jobs/${(await jobOf(id)).id}/close-out`, closing()));
    expect((await inboxOf('Chief')).filter((r) => r.data.jobId)).toHaveLength(0);
    expect((await inboxOf('Master')).some((r) => r.title.startsWith('Test the emergency generator'))).toBe(true);

    await user('SuperB', 'assist-technical-manager');
    const b = await ok(await call('OtherChief', 'POST', '/plans', plan({ vesselId: vessel.B, task: 'Alone on board', priority: 'A', roleKey: 'chief-engineer' })), 201);
    const jobB = (await ok(await call('OtherChief', 'GET', `/jobs?vesselId=${vessel.B}`))).items.find((j: any) => j.planId === b.id);
    // Nobody ashore looks after ship B yet: say so instead of leaving the job in nobody's inbox.
    expect((await call('OtherChief', 'POST', `/jobs/${jobB.id}/close-out`, closing())).statusCode).toBe(400);
    await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessel-assignments/bulk', headers: as(admin),
      payload: { userId: ids.Super, areaCode: 'TEC', vesselIds: [vessel.B], validFrom: ago(1) } });
    await ok(await call('OtherChief', 'POST', `/jobs/${jobB.id}/close-out`, closing()));
    expect((await inboxOf('Super')).some((r) => r.data.jobId === jobB.id)).toBe(true);
  });

  it('two people closing at the same time leave one next job', async () => {
    const { id } = await newPlan({ task: 'Closed twice at once' });
    const job = await jobOf(id);
    const res = await Promise.all(['Second', 'Third'].map((who) => call(who, 'POST', `/jobs/${job.id}/close-out`, closing())));
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await openJobs()).filter((j) => j.planId === id)).toHaveLength(1);
  });
});

describe('postponing', () => {
  const ask = (who: string, id: string, over: Record<string, unknown> = {}) => call(who, 'POST', `/jobs/${id}/postponement`,
    { newDate: day(60), reason: 'The spare part comes at the next port', precautions: 'Checked every watch', ...over });

  it('is asked by the head of department and decided by the Technical Superintendent', async () => {
    const { id } = await newPlan({ task: 'Overhaul the feed pump' });
    const job = await jobOf(id);
    expect((await ask('Third', job.id)).statusCode).toBe(403);
    expect((await ask('Chief', job.id, { newDate: day(-1) })).statusCode).toBe(400);
    expect((await ok(await ask('Chief', job.id, { dryDock: true }))).postponementAsked).toMatch(/PMP/);
    expect((await ask('Chief', job.id)).statusCode).toBe(409);
    expect((await jobOf(id)).dueOn).toBe(job.dueOn);   // nothing moves before the decision
    const [item] = (await inboxOf('Super')).filter((r) => r.data.jobId === job.id);
    await ok(await decide('Super', item.id, 'approve'));
    expect(await jobOf(id)).toMatchObject({ dueOn: day(60), state: 'postponed', dryDock: true, postponed: true });
    expect((await openJobs('Super', '&dryDock=true')).map((j) => j.id)).toEqual([job.id]);
    // Changing the plan does not undo what was approved.
    await ok(await call('Chief', 'PATCH', `/plans/${id}`, { everyCount: 20, everyUnit: 'days', reason: 'Maker bulletin' }));
    expect((await jobOf(id)).dueOn).toBe(day(60));
  });

  it('a statutory one needs a note on class or flag, and a refusal changes nothing', async () => {
    const { id } = await newPlan({ task: 'Test the high level alarms', statutory: true, regulation: 'SOLAS II-1' });
    const job = await jobOf(id);
    await ok(await ask('Chief', job.id));
    const [item] = (await inboxOf('Super')).filter((r) => r.data.jobId === job.id);
    expect((await decide('Super', item.id, 'approve')).statusCode).toBe(409);
    expect((await decide('Super', item.id, 'approve_statutory')).statusCode).toBe(400);
    await ok(await decide('Super', item.id, 'reject', 'Class does not accept this'));
    expect(await jobOf(id)).toMatchObject({ dueOn: job.dueOn, postponementAsked: null });
  });

  it('is not possible without the PMS', async () => {
    const res = await call('Chief', 'POST', '/api/v2/workflow-records', { workflow: 'PMP', title: 'Around the checks', vesselId: vessel.A, data: {} });
    expect(res.statusCode).toBe(403);
  });
});

describe('corrective jobs', () => {
  it('are raised by anyone on board and cancelled by the head of department', async () => {
    const body = { vesselId: vessel.A, equipment: { code: '803.02', name: 'Bilge pump 2' }, title: 'Renew the leaking seal', department: 'engine', roleKey: 'third-engineer', priority: 'B', dueOn: day(3) };
    expect((await call('Crewing', 'POST', '/jobs', body)).statusCode).toBe(403);
    expect((await call('Oiler', 'POST', '/jobs', { ...body, defectRef: 'X-1' })).statusCode).toBe(400);
    const job = await ok(await call('Oiler', 'POST', '/jobs', body), 201);
    expect(job).toMatchObject({ kind: 'corrective', state: 'due', raisedBy: 'Oiler', may: { closeOut: false, cancel: false } });
    await ok(await call('Third', 'POST', `/jobs/${job.id}/progress`, { note: 'Seal is ordered' }));
    expect((await call('Third', 'POST', `/jobs/${job.id}/cancel`, { reason: 'Not needed any more' })).statusCode).toBe(403);
    expect((await ok(await call('Chief', 'POST', `/jobs/${job.id}/cancel`, { reason: 'Pump is renewed instead' }))).state).toBe('cancelled');
    const planned = (await openJobs()).find((j) => j.kind === 'planned');
    expect((await call('Chief', 'POST', `/jobs/${planned.id}/cancel`, { reason: 'We are too busy' })).statusCode).toBe(400);
  });
});

it('the summary counts what the lists show', async () => {
  const s = await ok(await call('Third', 'GET', `/summary?vesselId=${vessel.A}`));
  const all = await ok(await call('Third', 'GET', `/jobs?vesselId=${vessel.A}&state=all`));
  const closed = s.departments.reduce((n: number, d: any) => n + d.done90, 0);
  expect(all.counts).toMatchObject({ overdue: s.open.overdue, open: s.open.overdue + s.open.due, closed });
  expect(s.regulations.reduce((n: number, r: any) => n + r.jobs, 0)).toBe(all.total - closed);
  const jobs = await openJobs('Third');
  for (const state of ['overdue', 'due', 'scheduled', 'postponed', 'awaiting_verification']) {
    expect(s.open[state], state).toBe(jobs.filter((j) => j.state === state).length);
    expect((await openJobs('Third', `&due=${state}`)).length, state).toBe(s.open[state]);
  }
  const under601 = await openJobs('Third', '&code=601');
  expect(under601.map((j) => j.id).sort()).toEqual(jobs.filter((j) => j.equipment.code.startsWith('601')).map((j) => j.id).sort());
  expect((await openJobs('Third', `&to=${day(30)}`)).filter((j) => j.expectedOn > day(30))).toEqual([]);
  expect((await openJobs('Third', '&mine=true')).every((j) => j.roleKey === 'third-engineer')).toBe(true);
  expect(s.rights).toMatchObject({ aboard: true, planDepartments: [] });
  expect((await ok(await call('Third', 'GET', `/jobs?vesselId=${vessel.A}&state=closed`))).total).toBeGreaterThan(3);
});

it('equipment with open work is not taken out of use, and critical equipment only by Technical', async () => {
  const e = await ok(await call('Chief', 'POST', '/equipment', { vesselId: vessel.A, code: '865.01', name: 'Emergency generator', maker: 'Volvo', critical: true }), 201);
  expect(e).toMatchObject({ maker: 'Volvo', critical: true, plans: 0 });
  expect((await call('Chief', 'POST', '/equipment', { vesselId: vessel.A, code: '865.01', name: 'emergency generator' })).statusCode).toBe(409);
  expect((await call('Third', 'POST', '/equipment', { vesselId: vessel.A, code: '1', name: 'Pump' })).statusCode).toBe(403);
  expect((await call('Chief', 'PATCH', `/equipment/${e.id}`, { status: 'retired', reason: 'Not in use' })).statusCode).toBe(403);
  const p = await newPlan({ equipment: { id: e.id }, task: 'Start it once a week', everyCount: 7, everyUnit: 'days' });
  expect((await call('Super', 'PATCH', `/equipment/${e.id}`, { status: 'retired', reason: 'Removed in dry dock' })).statusCode).toBe(409);
  await ok(await call('Super', 'PATCH', `/plans/${p.id}`, { status: 'retired', reason: 'Removed in dry dock' }));
  expect(await ok(await call('Super', 'PATCH', `/equipment/${e.id}`, { status: 'retired', reason: 'Removed in dry dock' }))).toMatchObject({ status: 'retired', maker: 'Volvo' });
});

describe('the dry dock, the ship and its orders', () => {
  it('jobs in the pool get a lane, and overlaps are moved apart', async () => {
    const dock = (who: string, body: unknown) => call(who, 'PATCH', `/ship?vesselId=${vessel.A}`, body);
    const project = { project: 'DD 2028', startOn: day(700), days: 18, currency: 'EUR' };
    expect((await dock('Oiler', { dock: project })).statusCode).toBe(403);
    expect((await dock('OtherChief', { dock: project })).statusCode).toBe(404);
    await ok(await dock('Chief', { dock: project }));
    expect(await ok(await dock('Master', { particulars: { callSign: 'LNXA7' } }))).toMatchObject({ dock: { project: 'DD 2028', startOn: day(700) }, currency: 'EUR', particulars: { callSign: 'LNXA7' } });

    const raise = async (title: string) => ok(await call('Chief', 'POST', '/jobs', { vesselId: vessel.A, equipment: { code: '603.01', name: 'Tailshaft' }, title, department: 'engine',
      roleKey: 'second-engineer', priority: 'B', dueOn: day(700), dryDock: true }), 201);
    const [a, b] = [await raise('Tailshaft survey'), await raise('Propeller polish')];
    const scope = (who: string, id: string, start: number) => call(who, 'PATCH', `/dry-dock/${id}`, { lane: 'Dock floor', start, days: 5, cost: 95000, status: 'Quoted' });
    expect((await scope('Third', a.id, 2)).statusCode).toBe(403);
    await ok(await scope('Chief', a.id, 2));
    await ok(await scope('Chief', b.id, 4));
    const { items } = await ok(await call('Chief', 'POST', '/dry-dock/sequence', { vesselId: vessel.A }));
    const start = (id: string) => items.find((i: any) => i.id === id);
    expect(start(a.id)).toMatchObject({ kind: 'dwo', start: 2, cost: 95000, status: 'Quoted' });
    expect(start(b.id).start).toBe(7);
    expect((await call('OtherChief', 'GET', `/dry-dock?vesselId=${vessel.A}`)).statusCode).toBe(404);
  });

  it('orders are for requisitions only, and for Technical', async () => {
    expect(await ok(await call('Chief', 'GET', `/purchases?vesselId=${vessel.A}`))).toEqual({ items: [] });
    const body = { amount: 10, poNumber: null, vendor: null, eta: null, status: null };
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await call('Chief', 'PUT', `/purchases/${unknown}`, body)).statusCode).toBe(403);
    expect((await call('Super', 'PUT', `/purchases/${unknown}`, body)).statusCode).toBe(404);
  });
});

describe('as the screens always worked, before the stricter rules are chosen', () => {
  beforeAll(() => Object.assign(policy, { secondPersonVerifies: false, deferralNeedsApproval: false, nameFromLogin: false }));
  const crew = { crewName: 'J. Halvorsen', crewNo: 'SEA-4471', confirmed: true };
  const start = async (task: string) => jobOf((await newPlan({ task, priority: 'A' })).id);
  const close = (id: string, over = {}) => call('Third', 'POST', `/jobs/${id}/close-out`, closing({ ...crew, ...over }));

  it('the typed name and the tick box close the job, and the login is kept with it', async () => {
    const job = await start('Closed with a typed name');
    expect((await close(job.id, { crewName: '' })).statusCode).toBe(400);
    expect((await close(job.id, { confirmed: false })).statusCode).toBe(400);
    expect(await ok(await close(job.id))).toMatchObject({ state: 'done', done: { crewName: 'J. Halvorsen', crewNo: 'SEA-4471', by: 'Third', verifiedBy: null } });
  });

  it('a partial close needs a requisition, which Technical orders, and a deferral moves the job to the dry dock', async () => {
    const api = (who: string, url: string, body: unknown = {}) => call(who, 'POST', `/api/v2/forms${url}`, body);
    await env.app.inject({ method: 'POST', url: '/api/v2/forms/starter-library/install', headers: as(admin), payload: { keys: ['stores-requisition'] } });
    const { items } = await ok(await call('Second', 'GET', '/api/v2/forms/templates?startable=true'));
    const draft = await ok(await api('Second', '/records', { templateId: items.find((t: any) => t.starterKey === 'stores-requisition').id, vesselId: vessel.A, values: {
      title: 'Pump seals', category: 'Critical spares', priority: 'Low', items: [{ description: 'Seal', quantity: 2, unit: 'pcs' }], reason: 'Worn' } }), 201);
    const req = await ok(await api('Second', `/records/${draft.id}/submit`));
    const job = await start('Partly done');
    const partial = { disposition: 'partial', findings: 'Waiting for the seal' };
    expect((await close(job.id, partial)).statusCode).toBe(400);
    await ok(await close(job.id, { ...partial, requisitionRef: req.reference }));
    const [listed] = (await ok(await call('Chief', 'GET', `/purchases?vesselId=${vessel.A}`))).items;
    expect(listed).toMatchObject({ ref: req.reference, title: 'Pump seals', status: 'submitted', amount: null, jobs: [{ ref: job.ref }] });
    const order = (over = {}) => call('Super', 'PUT', `/purchases/${req.id}`, { amount: 1250.5, poNumber: null, vendor: null, eta: null, status: null, ...over });
    await ok(await order());
    expect((await order({ poNumber: 'PO-1', vendor: 'Seals Ltd', status: 'confirmed' })).json().message).toContain('not approved');
    expect((await ok(await call('Chief', 'GET', `/purchases?vesselId=${vessel.A}`))).items[0].amount).toBe(1250.5);
    expect(await openJobs('Chief', '&due=partial')).toEqual(expect.arrayContaining([expect.objectContaining({ id: job.id, progressNote: 'Waiting for the seal' })]));
    expect(await ok(await close(job.id, { disposition: 'defer' }))).toMatchObject({ state: 'postponed', dueOn: day(700), dryDock: true });
  });

  it('a corrective job with a severity gets a defect number', async () => {
    const job = await ok(await call('Oiler', 'POST', '/jobs', { vesselId: vessel.A, equipment: { code: '803.02', name: 'Bilge pump 2' }, title: 'Seal leaks again', department: 'engine',
      roleKey: 'third-engineer', priority: 'C', severity: 'low', dueOn: day(0) }), 201);
    expect(job).toMatchObject({ severity: 'low', defectNo: expect.stringMatching(/-PDF-/) });
  });
});
