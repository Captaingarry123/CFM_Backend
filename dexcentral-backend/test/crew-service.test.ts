/**
 * Crew linked to their ship (sign-on / sign-off), the new login roles, and the
 * vessel filter on role-owned workflow steps: a Master gets only their own ship's items.
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { ago, as, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

let env: TestEnv;
let admin: string;
const tok: Record<string, string> = {};
const ids: Record<string, string> = {};
const vessel: Record<string, string> = {};

async function user(name: string, roleKey: string) {
  const email = `${name}.${Math.random().toString(36).slice(2, 8)}@example.com`;
  const res = await env.app.inject({ method: 'POST', url: '/api/v2/admin/users', headers: as(admin),
    payload: { email, fullName: name, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(1) } });
  expect(res.statusCode, res.body).toBe(201);
  ids[name] = res.json().id;
  tok[name] = (await login(env.app, email)).token!;
}
const call = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  env.app.inject({ method, url, headers: as(tok[who]!), payload: payload as any });

/** A crew member with a signed contract for the vessel, ready to sign on. */
async function signedContract(crewUser: string, vesselKey: string) {
  const crew = await call('Maria', 'POST', '/api/v2/crew', { fullName: `${crewUser} Crew`, rank: 'master', nationality: 'Indian', userId: ids[crewUser] });
  expect(crew.statusCode, crew.body).toBe(201);
  const crewId = crew.json().id;
  const doc = await call('Olivia', 'POST', '/api/v2/contracts', {
    kind: 'contract', crewId, vesselId: vessel[vesselKey], joiningPort: 'Singapore', startDate: '2027-01-15', durationMonths: 6, wage: 9000, currency: 'USD',
  });
  const docId = doc.json().id;
  const act = (who: string, action: string) => call(who, 'POST', `/api/v2/contracts/${docId}/actions`, { action });
  expect((await act('Olivia', 'submit')).statusCode).toBe(200);
  expect((await act('Sunil', 'supt_approve')).statusCode).toBe(200);
  expect((await act('Maria', 'manager_approve')).statusCode).toBe(200);
  return { crewId, docId, act };
}

beforeAll(async () => {
  env = await startTestApp();
  const c = await seedClient(env.owner, 'S');
  admin = (await login(env.app, c.adminEmail)).token!;
  for (const [k, name] of [['A', 'MV Alpha'], ['B', 'MV Bravo']]) {
    const v = await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessels', headers: as(admin), payload: { code: randomCode(), imo: randomImo(), name } });
    vessel[k!] = v.json().id;
  }
  await user('Olivia', 'crewing-officer');
  await user('Sunil', 'crew-supt');
  await user('Maria', 'crewing-manager');
  await user('Rita', 'risk-compliance-manager');
  await user('MasterA', 'master');
  await user('MasterB', 'master');
  expect((await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessel-assignments/bulk', headers: as(admin),
    payload: { userId: ids.Olivia, areaCode: 'CRW', vesselIds: [vessel.A, vessel.B], validFrom: ago(1) } })).statusCode).toBe(201);
  expect((await env.app.inject({ method: 'POST', url: '/api/v2/admin/teams', headers: as(admin),
    payload: { name: 'Crewing S', departmentCode: 'CRW', leadUserId: ids.Sunil, memberIds: [ids.Olivia] } })).statusCode).toBe(201);
});
afterAll(async () => env.close());

describe('new login roles', () => {
  it('finance and shipboard portals have roles users can be given', async () => {
    for (const role of ['financial-controller', 'vessel-accountant', 'treasury-manager', 'owners-accounts', 'budget-analyst',
      'accounts-assistant', 'ships-medic', 'vessel-safety-officer', 'welder', 'fitter']) {
      await user(`u-${role}`, role);
    }
    const me = await call('u-welder', 'GET', '/api/v2/reference-data');
    expect(me.statusCode).toBe(200);
  });
});

describe('sign-on links crew to their ship', () => {
  let a: Awaited<ReturnType<typeof signedContract>>;

  it('refuses sign-on before the contract is signed, and for non-crewing staff', async () => {
    a = await signedContract('MasterA', 'A');
    const body = { vesselId: vessel.A, contractId: a.docId, signedOnAt: ago(0.5), port: 'Singapore' };
    expect((await call('Olivia', 'POST', `/api/v2/crew/${a.crewId}/sign-on`, body)).statusCode).toBe(400);
    expect((await a.act('MasterA', 'record_signed')).json().stage).toBe('signed');
    expect((await call('Rita', 'POST', `/api/v2/crew/${a.crewId}/sign-on`, body)).statusCode).toBe(403);
    expect((await call('Olivia', 'POST', `/api/v2/crew/${a.crewId}/sign-on`, { ...body, vesselId: vessel.B })).statusCode).toBe(400);
  });

  it('signs on, one vessel at a time, and the master then sees only their ship', async () => {
    const on = await call('Olivia', 'POST', `/api/v2/crew/${a.crewId}/sign-on`, { vesselId: vessel.A, contractId: a.docId, signedOnAt: ago(0.5), port: 'Singapore' });
    expect(on.statusCode, on.body).toBe(201);
    expect(on.json()).toMatchObject({ vesselName: 'MV Alpha', signOnPort: 'Singapore', signedOffAt: null });
    const again = await call('Olivia', 'POST', `/api/v2/crew/${a.crewId}/sign-on`, { vesselId: vessel.A, contractId: a.docId, signedOnAt: ago(0.2) });
    expect(again.statusCode).toBe(409);

    const b = await signedContract('MasterB', 'B');
    await b.act('MasterB', 'record_signed');
    expect((await call('Olivia', 'POST', `/api/v2/crew/${b.crewId}/sign-on`, { vesselId: vessel.B, contractId: b.docId, signedOnAt: ago(0.5) })).statusCode).toBe(201);
  });

  it('signed-on crew see their own vessel only', async () => {
    const mine = (await call('MasterA', 'GET', '/api/v2/vessels')).json();
    const names = JSON.stringify(mine);
    expect(names).toContain('MV Alpha');
    expect(names).not.toContain('MV Bravo');
  });

  it('the crew list shows who is on board, for heads of department and Crewing, without wages', async () => {
    const list = await call('MasterA', 'GET', '/api/v2/crew/on-board');
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().items).toHaveLength(1);
    expect(list.json().items[0]).toMatchObject({ fullName: 'MasterA Crew', rank: 'master', rankName: 'Master', vesselName: 'MV Alpha', signOnPort: 'Singapore' });
    expect(list.json().items[0].contractEndsOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(list.body).not.toMatch(/wage|9000/);
    expect((await call('Maria', 'GET', '/api/v2/crew/on-board')).json().items).toHaveLength(2);
    expect((await call('u-welder', 'GET', '/api/v2/crew/on-board')).statusCode).toBe(403);
  });

  it('role-owned steps on a vessel reach only the people responsible for that vessel', async () => {
    await user('SuptA', 'tech-superintendent');
    await user('SuptB', 'tech-superintendent');
    for (const [u, k] of [['SuptA', 'A'], ['SuptB', 'B']]) {
      expect((await env.app.inject({ method: 'POST', url: '/api/v2/admin/vessel-assignments/bulk', headers: as(admin),
        payload: { userId: ids[u!], areaCode: 'TEC', vesselIds: [vessel[k!]], validFrom: ago(1) } })).statusCode).toBe(201);
    }
    const raise = (vesselKey: string | null, title: string) => call('Rita', 'POST', '/api/v2/workflow-records', {
      workflow: 'RTA', title, ...(vesselKey ? { vesselId: vessel[vesselKey] } : {}),
      data: { ownerRole: 'tech-superintendent', action: 'Check the lifeboat davits', dueDate: '2027-02-01' },
    });
    const ra = await raise('A', 'Davits on Alpha');
    expect(ra.statusCode, ra.body).toBe(201);
    const rb = await raise('B', 'Davits on Bravo');
    await raise(null, 'Fleet davit circular');
    const titles = async (u: string) => (await call(u, 'GET', '/api/v2/inbox')).json().waitingForMe.map((r: any) => r.title).sort();
    expect(await titles('SuptA')).toEqual(['Davits on Alpha', 'Fleet davit circular']);
    expect(await titles('SuptB')).toEqual(['Davits on Bravo', 'Fleet davit circular']);
    expect((await call('SuptA', 'GET', `/api/v2/workflow-records/${rb.json().id}`)).statusCode).toBe(404);
    const act = await call('SuptA', 'POST', `/api/v2/workflow-records/${rb.json().id}/actions`, {
      action: 'implemented', values: { result: 'implemented', workDone: 'Done' } });
    expect([403, 404]).toContain(act.statusCode);
  });

  it('after sign-off the vessel and its inbox items are gone for that person', async () => {
    expect((await call('Olivia', 'POST', `/api/v2/crew/${a.crewId}/sign-off`, { signedOffAt: ago(0.1) })).statusCode).toBe(400); // reason needed
    const off = await call('Olivia', 'POST', `/api/v2/crew/${a.crewId}/sign-off`, { signedOffAt: new Date().toISOString(), port: 'Rotterdam', reason: 'End of contract' });
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json()).toMatchObject({ signOffPort: 'Rotterdam', signOffReason: 'End of contract' });
    expect(JSON.stringify((await call('MasterA', 'GET', '/api/v2/vessels')).json())).not.toContain('MV Alpha');
    expect((await call('Olivia', 'POST', `/api/v2/crew/${a.crewId}/sign-off`, { signedOffAt: new Date().toISOString(), reason: 'Again' })).statusCode).toBe(409);
    const hist = await call('Maria', 'GET', `/api/v2/crew/${a.crewId}/service`);
    expect(hist.json().items).toHaveLength(1);
    expect((await call('MasterB', 'GET', `/api/v2/crew/${a.crewId}/service`)).statusCode).toBe(403);
  });
});
