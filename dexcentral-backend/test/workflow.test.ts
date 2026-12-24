/**
 * Shared workflow engine and Live Inbox (Risk & Compliance brief, 24 Dec 2026):
 * owners in any department, nobody decides their own request or checks their own
 * work, limits come from the client, and Risk & Compliance can read but not edit.
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { ago, as, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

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

const note = 'Checked and recorded in the file';
const evidence = [{ name: 'photo-of-new-procedure.pdf' }];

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
  await user('Bella', 'buyer');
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
    expect((await act('Maria', rec.id, 'implemented', { note })).statusCode).toBe(400);           // no evidence
    expect((await act('Olivia', rec.id, 'implemented', { note, evidence })).statusCode).toBe(404); // cannot even see it
    const done1 = await act('Maria', rec.id, 'implemented', { note, evidence });
    expect(done1.statusCode).toBe(200);
    expect(done1.json().step).toBe('verify');
    expect((await act('Maria', rec.id, 'verified')).statusCode).toBe(403);                       // not her step
    const ret = await act('Helena', rec.id, 'return', { note: 'Evidence is from last year' });
    expect(ret.json(), ret.body).toMatchObject({ step: 'implement' });
    await act('Maria', rec.id, 'implemented', { note, evidence });
    const final = await act('Helena', rec.id, 'verified');
    expect(final.json()).toMatchObject({ status: 'done', outcome: 'verified', owner: null });
    expect(final.json().history.map((h: any) => h.action)).toEqual(['raise', 'implemented', 'return', 'implemented', 'verified']);
  });

  it('only R1 can raise one, and only to a shore role', async () => {
    expect((await raise('Maria', 'RTA', { ownerRole: 'crewing-manager', action: 'Something', dueDate: '2027-02-01' })).statusCode).toBe(403);
    expect((await raise('Helena', 'RTA', { ownerRole: 'master', action: 'Something', dueDate: '2027-02-01' })).statusCode).toBe(400);
  });
});

describe('gift declarations use the client\'s own limit', () => {
  const gift = (value: number) => ({ offeredBy: 'Example Agency Ltd', description: 'Dinner after crew change', value, currency: 'USD', accepted: true });

  it('with no limit set, every gift goes to the approver', async () => {
    const rec = (await raise('Olivia', 'GFT', gift(20))).json();
    expect(rec.owner.role).toBe('compliance-officer');
    expect((await act('Aylin', rec.id, 'no_conflict')).json().step).toBe('approve');
  });

  it('within the limit closes at review; above it goes to the approver', async () => {
    expect((await call('Helena', 'PUT', '/api/v2/admin/approval-rules/gifts', { limitAmount: 250, reason: 'Company gift policy' })).statusCode).toBe(403);
    const set = await call('admin', 'PUT', '/api/v2/admin/approval-rules/gifts', { limitAmount: 250, currency: 'USD', reason: 'Company gift policy 2027' });
    expect(set.statusCode).toBe(200);
    const small = (await raise('Olivia', 'GFT', gift(100))).json();
    expect((await act('Aylin', small.id, 'no_conflict')).json()).toMatchObject({ status: 'done', outcome: 'accepted' });
    const big = (await raise('Olivia', 'GFT', gift(300))).json();
    expect((await act('Aylin', big.id, 'no_conflict')).json().step).toBe('approve');
    expect((await act('Helena', big.id, 'approve')).json().status).toBe('done');
    const other = (await raise('Olivia', 'GFT', { ...gift(100), currency: 'EUR' })).json();
    expect((await act('Aylin', other.id, 'no_conflict')).json().step).toBe('approve'); // never compares currencies
  });

  it('nobody reviews their own declaration, and the reviewer does not approve their own review', async () => {
    const own = (await raise('Aylin', 'GFT', gift(10))).json();
    expect(own.owner.role).toBe('risk-compliance-manager'); // went one level up
    expect(await inboxIds('Ayse')).not.toContain(own.id);

    await call('admin', 'PUT', '/api/v2/admin/approval-rules/gifts', { limitAmount: 0, approverRole: 'compliance-officer', reason: 'Testing approver role' });
    const rec = (await raise('Olivia', 'GFT', gift(50))).json();
    await act('Aylin', rec.id, 'no_conflict');
    const self = await act('Aylin', rec.id, 'approve');
    expect(self.statusCode).toBe(403);
    expect(self.json().message).toMatch(/previous step/);
    expect((await act('Ayse', rec.id, 'approve')).json().status).toBe('done');
  });
});

describe('bank-detail changes and screening', () => {
  it('stores only a masked account, and the person managing the party never verifies', async () => {
    expect((await raise('Bob', 'BNK', { partyType: 'vendor', partyName: 'Example Marine Supply', newAccountMasked: 'NL91ABNA0417164300' })).statusCode).toBe(400);
    const rec = (await raise('Bob', 'BNK', { partyType: 'vendor', partyName: 'Example Marine Supply', newAccountMasked: '****4300', managedBy: ids.Aylin })).json();
    expect(rec.owner.role).toBe('compliance-officer');
    expect(await inboxIds('Aylin')).not.toContain(rec.id);
    expect((await act('Aylin', rec.id, 'verified', { note: 'Called the number on file' })).statusCode).toBe(403);
    expect((await act('Ayse', rec.id, 'verified', { note: 'Called the number on file' })).json().outcome).toBe('verified');
  });

  it('a possible match goes to R1, who decides', async () => {
    const rec = (await raise('Bella', 'SCR', { partyType: 'charterer', partyName: 'Example Chartering SA', country: 'PA' })).json();
    expect((await act('Aylin', rec.id, 'possible_match', { note: 'Name similar to a listed entity' })).json().owner.role).toBe('risk-compliance-manager');
    expect((await act('Helena', rec.id, 'confirmed_match', { note: 'Same registration number' })).json()).toMatchObject({ status: 'done', outcome: 'blocked' });
  });

  it('a breach has a 72-hour clock and goes to R1; a request cannot be escalated', async () => {
    const breach = (await raise('Olivia', 'DPR', { kind: 'breach', description: 'Passport scans sent to the wrong agent' })).json();
    const hours = (new Date(breach.dueAt).getTime() - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(71);
    expect(hours).toBeLessThanOrEqual(72);
    const escalated = (await act('Aylin', breach.id, 'escalate', { note: 'Confirmed, 14 passports' })).json();
    expect(escalated.owner.role).toBe('risk-compliance-manager');
    expect(escalated.dueAt).toBe(breach.dueAt); // the clock does not restart
    const request = (await raise('Olivia', 'DPR', { kind: 'request', description: 'Crew member asks for his appraisals' })).json();
    expect((await act('Aylin', request.id, 'escalate', { note: 'Trying to escalate' })).statusCode).toBe(409);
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
    const list = (await call('Kwame', 'GET', '/api/v2/workflow-records?workflow=SCR')).json();
    const audit = await call('Kwame', 'GET', `/api/v2/audit?entityType=workflow_record&entityId=${list.items[0].id}`);
    expect(audit.json().items.map((a: any) => a.action)).toEqual(['raise', 'possible_match', 'confirmed_match']);
    expect((await call('Olivia', 'GET', `/api/v2/audit?entityType=workflow_record&entityId=${list.items[0].id}`)).statusCode).toBe(404);
  });
});
