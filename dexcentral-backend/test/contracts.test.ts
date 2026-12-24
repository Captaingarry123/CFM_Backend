/**
 * Contracts and job offer letters: the approval chain Ganesh chose on 8 Dec 2026,
 * enforced by the server, with who-sees-what and a full history.
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { ago, as, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

let env: TestEnv;
let admin: string;
const tok: Record<string, string> = {};
const ids: Record<string, string> = {};
let vesselId: string;

async function user(name: string, roleKey: string) {
  const email = `${name}.${Math.random().toString(36).slice(2, 8)}@example.com`;
  const res = await env.app.inject({ method: 'POST', url: '/api/v2/admin/users', headers: as(admin),
    payload: { email, fullName: name, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(1) } });
  expect(res.statusCode).toBe(201);
  ids[name] = res.json().id;
  tok[name] = (await login(env.app, email)).token!;
}

const call = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  env.app.inject({ method, url, headers: as(tok[who]!), payload: payload as any });
const act = (who: string, id: string, action: string, reason?: string) =>
  call(who, 'POST', `/api/v2/contracts/${id}/actions`, { action, ...(reason ? { reason } : {}) });

beforeAll(async () => {
  env = await startTestApp();
  const c = await seedClient(env.owner, 'K');
  admin = (await login(env.app, c.adminEmail)).token!;
  await user('Olivia', 'crewing-officer');
  await user('Omar', 'crewing-officer');
  await user('Sunil', 'crew-supt');
  await user('Maria', 'crewing-manager');
  await user('Tom', 'tech-superintendent');
  await user('Seafarer', 'master');
  const v = await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessels', headers: as(admin),
    payload: { code: randomCode(), imo: randomImo(), name: 'MV Contract Test' } });
  vesselId = v.json().id;
  expect((await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessel-assignments/bulk', headers: as(admin),
    payload: { userId: ids.Olivia, areaCode: 'CRW', vesselIds: [vesselId], validFrom: ago(1) } })).statusCode).toBe(201);
  expect((await env.app.inject({ method: 'POST', url: '/api/v2/admin/teams', headers: as(admin),
    payload: { name: 'Crewing Team K', departmentCode: 'CRW', leadUserId: ids.Sunil, memberIds: [ids.Olivia] } })).statusCode).toBe(201);
});
afterAll(async () => env.close());

describe('contracts and offer letters', () => {
  let crewId: string;
  let docId: string;

  it('a crewing officer drafts a contract for their vessel, with a CRW-SEA reference', async () => {
    const crew = await call('Olivia', 'POST', '/api/v2/crew', { fullName: 'Ravi Menon', rank: 'master', nationality: 'Indian', userId: ids.Seafarer });
    expect(crew.statusCode).toBe(201);
    crewId = crew.json().id;
    const res = await call('Olivia', 'POST', '/api/v2/contracts', {
      kind: 'contract', crewId, vesselId, joiningPort: 'Singapore', startDate: '2027-01-15', durationMonths: 6, wage: 9500, currency: 'usd', agreement: 'ITF IBF 2027',
    });
    expect(res.statusCode).toBe(201);
    const d = res.json();
    docId = d.id;
    expect(d.ref).toMatch(/^CRW-SEA-\d{2}-\d{6}$/);
    expect(d).toMatchObject({ stage: 'draft', crewName: 'Ravi Menon', rank: 'master', vesselName: 'MV Contract Test', currency: 'USD', startDate: '2027-01-15', wage: 9500 });
    expect(d.history).toHaveLength(1);
    expect(d.history[0]).toMatchObject({ action: 'create', label: 'Draft created', toStage: 'draft', by: { name: 'Olivia', role: 'crewing-officer' } });
    const offer = await call('Olivia', 'POST', '/api/v2/contracts', { kind: 'offer-letter', crewId, vesselId });
    expect(offer.json().ref).toMatch(/^CRW-OFR-/);
  });

  it('rejects contracts longer than 11 months and other roles creating them', async () => {
    const long = await call('Olivia', 'POST', '/api/v2/contracts', { kind: 'contract', crewId, vesselId, durationMonths: 12 });
    expect(long.statusCode).toBe(400);
    expect((await call('Maria', 'POST', '/api/v2/contracts', { kind: 'contract', crewId, vesselId })).statusCode).toBe(403);
  });

  it('only shows documents to the right people', async () => {
    // Another officer: not their vessel, so it doesn't exist for them.
    expect((await call('Omar', 'GET', `/api/v2/contracts/${docId}`)).statusCode).toBe(404);
    expect((await call('Omar', 'POST', '/api/v2/contracts', { kind: 'contract', crewId, vesselId })).statusCode).toBe(400);
    expect((await call('Omar', 'GET', '/api/v2/contracts')).json().total).toBe(0);
    // Technical staff never see wages.
    expect((await call('Tom', 'GET', `/api/v2/contracts/${docId}`)).statusCode).toBe(404);
    expect((await call('Tom', 'GET', '/api/v2/contracts')).json().total).toBe(0);
    // The superintendent sees the team's documents; the manager (fleet) sees all; the seafarer sees their own.
    expect((await call('Sunil', 'GET', `/api/v2/contracts/${docId}`)).statusCode).toBe(200);
    expect((await call('Maria', 'GET', '/api/v2/contracts?kind=contract')).json().total).toBe(1);
    expect((await call('Seafarer', 'GET', '/api/v2/contracts')).json().total).toBe(2);
    expect((await call('Olivia', 'GET', '/api/v2/contracts?q=Menon&stage=draft,supt_review')).json().total).toBe(2);
    expect((await call('Olivia', 'GET', '/api/v2/contracts?stage=nonsense')).statusCode).toBe(400);
  });

  it('follows the chain: officer -> superintendent -> manager -> crew, with reasons on returns', async () => {
    expect((await act('Maria', docId, 'manager_approve')).statusCode).toBe(409); // not at her stage yet
    expect((await act('Sunil', docId, 'submit')).statusCode).toBe(403);           // not his action
    expect((await act('Olivia', docId, 'submit')).json().stage).toBe('supt_review');
    expect((await call('Olivia', 'PUT', `/api/v2/contracts/${docId}`, { wage: 9800 })).statusCode).toBe(409); // not a draft
    expect((await act('Sunil', docId, 'return')).statusCode).toBe(400);          // reason required
    expect((await act('Sunil', docId, 'return', 'ok')).statusCode).toBe(400);    // too short
    expect((await act('Sunil', docId, 'return', 'Wage above the CBA scale')).json().stage).toBe('draft');
    const edited = await call('Olivia', 'PUT', `/api/v2/contracts/${docId}`, { wage: 9200, reason: 'Back to CBA scale' });
    expect(edited.json().wage).toBe(9200);
    expect((await act('Olivia', docId, 'submit')).json().stage).toBe('supt_review');
    expect((await act('Sunil', docId, 'supt_approve')).json().stage).toBe('manager_approval');
    expect((await act('Maria', docId, 'manager_approve')).json().stage).toBe('with_crew');
    expect((await act('Olivia', docId, 'crew_decline', 'Not me')).statusCode).toBe(403); // only the crew member declines
    const signed = await act('Seafarer', docId, 'record_signed');
    expect(signed.json().stage).toBe('signed');
    expect((await act('Maria', docId, 'cancel', 'Changed our mind')).statusCode).toBe(409); // final

    const h = signed.json().history;
    expect(h.map((x: { action: string }) => x.action)).toEqual(
      ['create', 'submit', 'return', 'edit', 'submit', 'supt_approve', 'manager_approve', 'record_signed']);
    expect(h[2]).toMatchObject({ label: 'Returned for changes', fromStage: 'supt_review', toStage: 'draft', reason: 'Wage above the CBA scale', by: { role: 'crew-supt' } });
    expect(h[7].by.role).toBe('master');
  });

  it('serves the same history through the audit endpoint, to the same people', async () => {
    const ok = await call('Olivia', 'GET', `/api/v2/audit?entityType=contract&entityId=${docId}`);
    expect(ok.json().items).toHaveLength(8);
    expect((await call('Omar', 'GET', `/api/v2/audit?entityType=contract&entityId=${docId}`)).statusCode).toBe(404);
  });
});
