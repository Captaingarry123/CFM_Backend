/**
 * Shared workflow engine and Live Inbox (Risk & Compliance brief, 24 Dec 2026):
 * owners in any department, nobody decides their own request or checks their own
 * work, limits come from the client, and Risk & Compliance can read but not edit.
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { ago, as, evidenceFrom, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

let env: TestEnv;
let admin: string;
const tok: Record<string, string> = {};
const ids: Record<string, string> = {};

async function user(name: string, roleKey: string) {
  const email = `${name}.${Math.random().toString(36).slice(2, 8)}@example.com`;
  const res = await env.app.inject({ method: 'POST', url: '/api/v2/admin/users', headers: as(admin),
    payload: { email, fullName: name, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(1) } });
  expect(res.statusCode).toBe(201);
  ids[name] = res.json().id;
  tok[name] = (await login(env.app, email)).token!;
}

const call = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  env.app.inject({ method, url, headers: as(who === 'admin' ? admin : tok[who]!), payload: payload as any });
const raise = (who: string, workflow: string, data: unknown, title = `${workflow} test record`) =>
  call(who, 'POST', '/api/v2/workflow-records', { workflow, title, data });
const act = (who: string, id: string, action: string, extra: Record<string, unknown> = {}) =>
  call(who, 'POST', `/api/v2/workflow-records/${id}/actions`, { action, ...extra });
const inboxIds = async (who: string) => (await call(who, 'GET', '/api/v2/inbox')).json().waitingForMe.map((r: any) => r.id);

/** The administrator asks for new gift limits and the Managing Director confirms. */
async function setGiftLimit(change: Record<string, unknown>) {
  const rec = await raise('admin', 'APL', { change: { ruleKey: 'gifts', currency: 'USD', ...change }, reason: 'Company gift policy 2027' });
  expect(rec.statusCode, rec.body).toBe(201);
  expect((await act('Mina', rec.json().id, 'approve')).json().status).toBe('done');
}

const note = 'Checked and recorded in the file';
const evidence = (who: string) => evidenceFrom(env.app, tok[who]!);

beforeAll(async () => {
  env = await startTestApp();
  const c = await seedClient(env.owner, 'W');
  admin = (await login(env.app, c.adminEmail)).token!;
  await user('Helena', 'risk-compliance-manager');
  await user('Kwame', 'risk-analyst');
  await user('Aylin', 'compliance-officer');
  await user('Ayse', 'compliance-officer');
  await user('Maria', 'crewing-manager');
  await user('Olivia', 'crewing-officer');
  await user('Theo', 'tech-director');
  await user('Otto', 'ops-manager');
  await user('Bob', 'buyer');
  await user('Mina', 'md-director');
  await user('Bella', 'buyer');
  await user('Sailor', 'master');
  expect((await call('Aylin', 'POST', '/api/v2/risk/register/load-starter')).statusCode).toBe(403);
  const loaded = await call('Helena', 'POST', '/api/v2/risk/register/load-starter');
  expect(loaded.json()).toEqual({ risks: 18, indicators: 44 });
});
afterAll(async () => { await env.close(); });

describe('risk treatment actions reach the owner in any department', () => {
  it('goes to the owner, needs evidence, and only R1 verifies', async () => {
    for (const [ownerRole, person] of [['crewing-manager', 'Maria'], ['tech-director', 'Theo'], ['ops-manager', 'Otto']] as const) {
      const r = await raise('Helena', 'RTA', { ownerRole, riskId: 'R16', action: 'Re-check expiring certificates weekly', dueDate: '2027-02-01' });
      expect(r.statusCode).toBe(201);
      const rec = r.json();
      expect(rec.ref).toMatch(/^RSK-RTA-\d{2}-\d{6}$/);
      expect(rec.owner.role).toBe(ownerRole);
      expect(await inboxIds(person)).toContain(rec.id);
      expect(await inboxIds('Olivia')).not.toContain(rec.id);
    }
    const rec = (await raise('Helena', 'RTA', { ownerRole: 'crewing-manager', action: 'Weekly certificate review', dueDate: '2027-02-01' })).json();
    expect((await act('Maria', rec.id, 'implemented', { values: { result: 'implemented', workDone: 'Done it' } })).statusCode).toBe(400); // no evidence
    expect((await act('Olivia', rec.id, 'implemented', { evidence: await evidence('Olivia'), values: { result: 'implemented', workDone: 'Done it' } })).statusCode).toBe(404); // cannot even see it
    const implemented = { result: 'implemented', workDone: 'Weekly review added to the crewing checklist' };
    expect((await act('Maria', rec.id, 'implemented', { evidence: await evidence('Maria'), values: { result: 'maybe' } })).statusCode).toBe(400); // bad form value
    const done1 = await act('Maria', rec.id, 'implemented', { evidence: await evidence('Maria'), values: implemented });
    expect(done1.statusCode).toBe(200);
    expect(done1.json().step).toBe('verify');
    expect((await act('Maria', rec.id, 'verified')).statusCode).toBe(403);                       // not her step
    const ret = await act('Helena', rec.id, 'return', { note: 'Evidence is from last year' });
    expect(ret.json(), ret.body).toMatchObject({ step: 'implement' });
    await act('Maria', rec.id, 'implemented', { evidence: await evidence('Maria'), values: implemented });
    const final = await act('Helena', rec.id, 'verified', { values: { effective: 'K29 back to green for 4 weeks' } });
    expect(final.json()).toMatchObject({ status: 'done', outcome: 'verified', owner: null });
    expect(final.json().history.map((h: any) => h.action)).toEqual(['raise', 'implemented', 'return', 'implemented', 'verified']);
  });

  it('only R1 can raise one, and only to a shore role', async () => {
    expect((await raise('Maria', 'RTA', { ownerRole: 'crewing-manager', action: 'Something', dueDate: '2027-02-01' })).statusCode).toBe(403);
    expect((await raise('Helena', 'RTA', { ownerRole: 'master', action: 'Something', dueDate: '2027-02-01' })).statusCode).toBe(400);
  });
});

describe('gift declarations use the client\'s own limit', () => {
  const gift = (value: number) => ({ declarationType: 'gift', offeredBy: 'Example Agency Ltd', description: 'Dinner after crew change', value, currency: 'USD', accepted: true });

  it('with no limit set, every gift goes to the approver', async () => {
    const rec = (await raise('Olivia', 'GFT', gift(20))).json();
    expect(rec.owner.role).toBe('compliance-officer');
    expect((await act('Aylin', rec.id, 'no_conflict', { values: { comment: 'No business with this agency' } })).json().step).toBe('approve');
  });

  it('within the limit closes at review; above it goes to the approver', async () => {
    await setGiftLimit({ limitAmount: 250 });
    const small = (await raise('Olivia', 'GFT', gift(100))).json();
    expect((await act('Aylin', small.id, 'no_conflict', { values: { comment: 'No business with this agency' } })).json()).toMatchObject({ status: 'done', outcome: 'accepted' });
    const big = (await raise('Olivia', 'GFT', gift(300))).json();
    expect((await act('Aylin', big.id, 'no_conflict', { values: { comment: 'No business with this agency' } })).json().step).toBe('approve');
    expect((await act('Helena', big.id, 'approve')).json().status).toBe('done');
    const other = (await raise('Olivia', 'GFT', { ...gift(100), currency: 'EUR' })).json();
    expect((await act('Aylin', other.id, 'no_conflict', { values: { comment: 'No business with this agency' } })).json().step).toBe('approve'); // never compares currencies
  });

  it('nobody reviews their own declaration, and the reviewer does not approve their own review', async () => {
    const own = (await raise('Aylin', 'GFT', gift(10))).json();
    expect(own.owner.role).toBe('risk-compliance-manager'); // went one level up
    expect(await inboxIds('Ayse')).not.toContain(own.id);

    await setGiftLimit({ limitAmount: 0, approverRole: 'compliance-officer' });
    const rec = (await raise('Olivia', 'GFT', gift(50))).json();
    await act('Aylin', rec.id, 'no_conflict', { values: { comment: 'No business with this agency' } });
    const self = await act('Aylin', rec.id, 'approve');
    expect(self.statusCode).toBe(403);
    expect(self.json().message).toMatch(/previous step/);
    expect((await act('Ayse', rec.id, 'approve')).json().status).toBe('done');
  });
});

describe('bank-detail changes and screening', () => {
  const callback = { calledNumber: '+31 10 000 0000', contactName: 'Accounts desk', calledAt: new Date().toISOString() };

  it('stores only a masked account, and the person managing the party never verifies', async () => {
    expect((await raise('Bob', 'BNK', { partyType: 'vendor', partyName: 'Example Marine Supply', newAccountMasked: 'NL91ABNA0417164300' })).statusCode).toBe(400);
    const rec = (await raise('Bob', 'BNK', { partyType: 'vendor', partyName: 'Example Marine Supply', newAccountMasked: '****4300', managedBy: ids.Aylin })).json();
    expect(rec.owner.role).toBe('compliance-officer');
    expect(await inboxIds('Aylin')).not.toContain(rec.id);
    expect((await act('Aylin', rec.id, 'verified', { values: callback })).statusCode).toBe(403);
    expect((await act('Ayse', rec.id, 'verified', { values: callback })).json().outcome).toBe('verified');
  });

  it('a possible match goes to R1, who suspends or blacklists, then R3 updates the record', async () => {
    const rec = (await raise('Bella', 'SCR', { partyType: 'charterer', partyName: 'Example Chartering SA', country: 'PA' })).json();
    const lists = ['OFAC SDN', 'EU consolidated', 'UN', 'UK OFSI'];
    const matched = (await act('Aylin', rec.id, 'possible_match', { evidence: await evidence('Aylin'), values: { listsChecked: lists, matchDetails: 'Name similar to a listed entity' } })).json();
    expect(matched.owner.role).toBe('risk-compliance-manager');
    expect(matched.myActions).toEqual([]);
    const decided = (await act('Helena', rec.id, 'suspend', { values: { decisionReason: 'Same registration number' } })).json();
    expect(decided).toMatchObject({ step: 'update', status: 'open', owner: { role: 'compliance-officer' } });
    expect((await act('Ayse', rec.id, 'updated', { values: { nextScreening: '2027-06-30' } })).json()).toMatchObject({ status: 'done', outcome: 'suspended' });
    const clear = (await raise('Bella', 'SCR', { partyType: 'vendor', partyName: 'Example Supplies BV' })).json();
    expect((await act('Aylin', clear.id, 'clear', { evidence: await evidence('Aylin'), values: { listsChecked: lists, nextScreening: '2027-12-01' } })).json())
      .toMatchObject({ status: 'done', outcome: 'clear', data: { nextScreening: '2027-12-01' } });
  });

  it('a breach has a 72-hour clock and goes to R1; a request cannot be escalated', async () => {
    const breach = (await raise('Olivia', 'DPR', { kind: 'breach', description: 'Passport scans sent to the wrong agent' })).json();
    const hours = (new Date(breach.dueAt).getTime() - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(71);
    expect(hours).toBeLessThanOrEqual(72);
    const escalated = (await act('Aylin', breach.id, 'escalate', { values: { breachRisk: 'high', containment: 'Agent deleted the files, confirmed in writing', recordsAffected: 14 } })).json();
    expect(escalated.owner.role).toBe('risk-compliance-manager');
    expect(escalated.dueAt).toBe(breach.dueAt); // the clock does not restart
    await act('Helena', breach.id, 'notify', { note: 'Reported to the authority, reference pending' });
    expect((await act('Aylin', breach.id, 'close', { values: { outcome: 'Crew informed, agent retrained' } })).json())
      .toMatchObject({ status: 'done', outcome: 'authority-notified' });
    const request = (await raise('Olivia', 'DPR', { kind: 'request', description: 'Crew member asks for his appraisals' })).json();
    expect((await act('Aylin', request.id, 'escalate', { values: { breachRisk: 'low', containment: 'n/a here' } })).statusCode).toBe(409);
  });
});

describe('returns, tasks and escalations', () => {
  const gift = { declarationType: 'hospitality', offeredBy: 'Example Agency Ltd', description: 'Football tickets', value: 400, currency: 'USD', accepted: false };

  it('a declaration can go back to the person who made it, and come back', async () => {
    const rec = (await raise('Olivia', 'GFT', gift)).json();
    const back = (await act('Aylin', rec.id, 'return', { note: 'Which match and who else attended?' })).json();
    expect(back.owner).toMatchObject({ userId: ids.Olivia });
    expect(await inboxIds('Olivia')).toContain(rec.id);
    expect((await act('Olivia', rec.id, 'resubmit', { note: 'Home match, two buyers from the agency' })).json().step).toBe('review');
    expect((await act('Ayse', rec.id, 'reject', { note: 'Value above the limit and declined anyway' })).json()).toMatchObject({ status: 'rejected', outcome: 'rejected' });
  });

  it('a task goes to a named person, who acknowledges and does it; the assigner verifies', async () => {
    expect((await raise('Olivia', 'TSK', { task: 'Chase missing medicals', assigneeId: ids.Maria, dueDate: '2027-01-15' })).statusCode).toBe(400); // not upwards
    const rec = (await raise('Maria', 'TSK', { task: 'Chase missing medicals for MV Example', assigneeId: ids.Olivia, dueDate: '2027-01-15' })).json();
    expect(rec.owner).toMatchObject({ userId: ids.Olivia, name: 'Olivia' });
    await act('Olivia', rec.id, 'acknowledge', { values: {} });
    expect((await act('Olivia', rec.id, 'close_out', { values: { workDone: 'All 4 medicals received and uploaded' } })).json().owner.userId).toBe(ids.Maria);
    expect((await act('Maria', rec.id, 'verified')).json().status).toBe('done');
  });

  it('an escalation must go to someone more senior', async () => {
    expect((await raise('Maria', 'ESC', { subject: 'Agent not responding', why: 'Three reminders without answer', escalateToId: ids.Olivia })).statusCode).toBe(400);
    const rec = (await raise('Olivia', 'ESC', { subject: 'Agent not responding', why: 'Three reminders without answer', escalateToId: ids.Maria })).json();
    await act('Maria', rec.id, 'acknowledge', { values: {} });
    await act('Maria', rec.id, 'resolve', { values: { decision: 'Change agent', resolution: 'Moved the crew change to the backup agent' } });
    expect((await act('Olivia', rec.id, 'confirmed')).json()).toMatchObject({ status: 'done', outcome: 'resolved' });
  });
});

describe('register, people and strict forms', () => {
  it('the starter register loads once; brief additions wait for R1 sign-off', async () => {
    expect((await call('Helena', 'POST', '/api/v2/risk/register/load-starter')).statusCode).toBe(409);
    const inds = (await call('Kwame', 'GET', '/api/v2/risk/indicators')).json().items;
    expect(inds.find((i: any) => i.code === 'K41')).toMatchObject({ riskCode: 'R17', amber: null, red: 1, status: 'proposed', value: null });
    expect((await call('Olivia', 'GET', '/api/v2/risk/risks')).statusCode).toBe(403);
    expect((await call('Kwame', 'PUT', '/api/v2/risk/risks/R17', { status: 'approved', reason: 'Signed off' })).statusCode).toBe(403);
    expect((await call('Helena', 'PUT', '/api/v2/risk/risks/R17', { status: 'approved', reason: 'Signed off at risk committee' })).json().status).toBe('approved');
  });

  it('limits change only through an approved limit change', async () => {
    expect((await call('Helena', 'PUT', '/api/v2/risk/indicators/K31', { amber: 1, reason: 'Trying to edit directly' })).statusCode).toBe(400);
    expect((await raise('Kwame', 'KCH', { indicatorId: 'K99', amber: 1, red: 2, rationale: 'No such indicator' })).statusCode).toBe(400);
    const rec = (await raise('Kwame', 'KCH', { indicatorId: 'K31', amber: 2, red: 4, rationale: 'Fleet average is lower than expected' })).json();
    await act('Helena', rec.id, 'approve');
    const k31 = (await call('Kwame', 'GET', '/api/v2/risk/indicators')).json().items.find((i: any) => i.code === 'K31');
    expect(k31).toMatchObject({ amber: 2, red: 4, status: 'approved' });
  });

  it('R3 screens a party she raised herself', async () => {
    const rec = (await raise('Aylin', 'SCR', { partyType: 'manning-agent', partyName: 'Example Manning Agency', trigger: 'annual-rescreen' })).json();
    expect(rec.owner.role).toBe('compliance-officer');
    expect(rec.myActions.map((a: any) => a.id)).toEqual(['clear', 'possible_match']);
  });

  it('unknown fields are refused, and the breach clock runs from when it was received', async () => {
    const bad = await raise('Olivia', 'DPR', { kind: 'breach', description: 'Lost laptop with crew files', ownerKey: 'CRM' });
    expect(bad.statusCode).toBe(400);
    const received = new Date(Date.now() - 24 * 3600_000).toISOString();
    const rec = (await raise('Olivia', 'DPR', { kind: 'breach', description: 'Lost laptop with crew files', receivedOn: received, peopleAffected: 30 })).json();
    expect(new Date(rec.dueAt).getTime()).toBe(new Date(received).getTime() + 72 * 3600_000);
  });

  it('shore staff can look up people to assign or escalate to; crew cannot', async () => {
    const list = (await call('Helena', 'GET', '/api/v2/people?departmentCode=CRW')).json().items;
    expect(list.map((p: any) => p.fullName)).toEqual(expect.arrayContaining(['Maria', 'Olivia']));
    expect(Object.keys(list[0]).sort()).toEqual(['departmentCode', 'fullName', 'id', 'level', 'roleKey', 'roleName']);
    expect((await call('Sailor', 'GET', '/api/v2/people')).statusCode).toBe(403);
  });
});

describe('Risk & Compliance read every department but cannot edit', () => {
  it('can list contracts and crew, cannot create or edit them', async () => {
    const v = await call('admin', 'POST', '/api/v2/admin/vessels', { code: randomCode(), imo: randomImo(), name: 'MV Risk Test' });
    const crew = await call('Olivia', 'POST', '/api/v2/crew', { fullName: 'Test Seafarer', rank: '2O' });
    expect((await call('Aylin', 'GET', '/api/v2/contracts')).statusCode).toBe(200);
    expect((await call('Kwame', 'GET', '/api/v2/crew')).statusCode).toBe(200);
    expect((await call('Aylin', 'POST', '/api/v2/crew', { fullName: 'Someone Else', rank: '3O' })).statusCode).toBe(403);
    expect((await call('Helena', 'POST', '/api/v2/contracts', { kind: 'contract', crewId: crew.json().id, vesselId: v.json().id })).statusCode).toBe(403);
    expect((await call('Maria', 'GET', '/api/v2/workflow-records')).json().items.every((r: any) => r.workflow !== 'BNK')).toBe(true);
    expect((await call('Kwame', 'GET', '/api/v2/workflow-records?workflow=BNK')).json().total).toBeGreaterThan(0);
  });

  it('every step is in the audit trail', async () => {
    const list = (await call('Kwame', 'GET', '/api/v2/workflow-records?workflow=SCR&status=done')).json();
    const audit = await call('Kwame', 'GET', `/api/v2/audit?entityType=workflow_record&entityId=${list.items[0].id}`);
    expect(audit.json().items.map((a: any) => a.action)).toEqual(['raise', 'clear']);
    expect((await call('Olivia', 'GET', `/api/v2/audit?entityType=workflow_record&entityId=${list.items[0].id}`)).statusCode).toBe(404);
  });
});
