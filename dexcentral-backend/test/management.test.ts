/**
 * Reporting to management: department reports with their copies and gaps, spending
 * requests against the company's own limit, and off-hire from start to cause.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finishedPeriods, periodOf, periodRange, reportDueAt } from '../src/modules/management/periods.js';
import { isSimilar } from '../src/modules/management/split-check.js';
import { supplierKey } from '../src/modules/management/suppliers.js';
import { ago, as, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';

describe('reporting periods', () => {
  it('weeks follow ISO 8601 around New Year', () => {
    expect(periodOf('weekly', new Date('2026-12-31T12:00:00Z'))).toBe('2026-W53');
    expect(periodOf('weekly', new Date('2027-01-03T23:59:59Z'))).toBe('2026-W53');
    expect(periodOf('weekly', new Date('2027-01-04T00:00:00Z'))).toBe('2027-W01');
    expect(periodOf('weekly', new Date('2025-12-29T00:00:00Z'))).toBe('2026-W01');
  });
  it('knows finished periods and due dates', () => {
    const now = new Date('2027-01-05T09:00:00Z');
    expect(finishedPeriods('monthly', now, 3)).toEqual(['2026-12', '2026-11', '2026-10']);
    expect(finishedPeriods('quarterly', now, 2)).toEqual(['2026-Q4', '2026-Q3']);
    expect(finishedPeriods('weekly', now, 2)).toEqual(['2026-W53', '2026-W52']);
    expect(reportDueAt('monthly', '2026-12').toISOString()).toBe('2027-01-05T23:59:59.999Z');
  });
  it('refuses periods that do not exist', () => {
    for (const p of ['2026-13', '2026-00', '26-01', '2026-Q4']) expect(periodRange('monthly', p)).toBeNull();
    expect(periodRange('weekly', '2025-W53')).toBeNull();
  });
});

describe('similar purchases', () => {
  it('compares supplier names without spelling details and legal form', () => {
    for (const same of ['Wärtsilä B.V.', 'WARTSILA BV', ' wartsila  b.v ', 'Wartsila']) expect(supplierKey(same)).toBe('wartsila');
    expect(supplierKey('Alfa Shipping Co., Ltd.')).toBe('alfa shipping');
    expect(supplierKey('Hansen A/S')).toBe('hansen');
    expect(supplierKey('Sea Spares Asia')).not.toBe(supplierKey('Sea Spares Europe'));
    expect(supplierKey('Limited')).toBe('limited');
    expect(supplierKey('Ναυτιλία ΑΕ')).toBe(supplierKey('ναυτιλια αε'));
    for (const none of [null, undefined, '', ' - ']) expect(supplierKey(none)).toBeNull();
  });
  it('the same supplier counts more, a different one less', () => {
    const one = { vesselId: 'v1', raisedById: 'a', kind: 'repair', supplier: 'Alfa Ltd' };
    const similar = (over: object, mine = one) => isSimilar(mine, { ...one, ...over });
    expect(similar({ raisedById: 'b', kind: 'other', supplier: 'ALFA' })).toBe(true);   // same supplier and vessel
    expect(similar({ vesselId: 'v2' })).toBe(true);                                     // same person, spread over vessels
    expect(similar({ vesselId: 'v2', raisedById: 'b' })).toBe(false);
    expect(similar({ supplier: 'Beta' })).toBe(true);                                   // labour and material bought apart
    expect(similar({ supplier: 'Beta', kind: 'other' })).toBe(false);
    expect(similar({ supplier: 'Beta', raisedById: 'b' })).toBe(false);
    expect(similar({ supplier: null, raisedById: 'b' })).toBe(true);                    // not known yet: the wider rule
    expect(similar({ supplier: null, vesselId: 'v2' })).toBe(false);
  });
});

describe('management workflows', () => {
  let env: TestEnv;
  let admin: string;
  const tok: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const vessels: string[] = [];
  const month = finishedPeriods('monthly', new Date(), 1)[0]!;
  const week = finishedPeriods('weekly', new Date(), 1)[0]!;

  const call = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    env.app.inject({ method, url, headers: as(who === 'admin' ? admin : tok[who]!), payload: payload as any });
  async function user(name: string, roleKey: string) {
    const email = `${name}.${Math.random().toString(36).slice(2, 8)}@example.com`;
    const res = await call('admin', 'POST', '/api/v2/admin/users', { email, fullName: name, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(200) });
    expect(res.statusCode, res.body).toBe(201);
    ids[name] = res.json().id;
    tok[name] = (await login(env.app, email)).token!;
  }
  const raise = (who: string, workflow: string, data: unknown, vesselId?: string) =>
    call(who, 'POST', '/api/v2/workflow-records', { workflow, title: `${workflow} test record`, data, ...(vesselId ? { vesselId } : {}) });
  const act = (who: string, id: string, action: string, extra: Record<string, unknown> = {}) =>
    call(who, 'POST', `/api/v2/workflow-records/${id}/actions`, { action, ...extra });
  const open = async (who: string, id: string) => (await call(who, 'GET', `/api/v2/workflow-records/${id}`)).statusCode;
  const inbox = async (who: string) => (await call(who, 'GET', '/api/v2/inbox')).json().waitingForMe.map((r: any) => r.id);
  const board = async (who: string) => (await call(who, 'GET', '/api/v2/department-reports')).json();
  const line = async (who: string, id: string) => (await board(who)).items.find((i: any) => i.id === id);
  const report = (reportKey: string, period: string, extra = {}) => ({ reportKey, period, rating: 'on-track', headline: 'All vessels running', ...extra });

  beforeAll(async () => {
    env = await startTestApp();
    const c = await seedClient(env.owner, 'M');
    admin = (await login(env.app, c.adminEmail)).token!;
    await user('Mina', 'md-director');
    await user('Finn', 'fleet-director');
    await user('Theo', 'tech-director');
    await user('Otto', 'ops-manager');
    await user('Tara', 'tech-superintendent');
    await user('Tom', 'tech-superintendent');
    await user('Pete', 'port-engineer');
    await user('Cora', 'port-captain');
    await user('Rita', 'risk-compliance-manager');
    await user('Ana', 'risk-analyst');
    await user('Olga', 'crewing-officer');
    for (const name of ['MV One', 'MV Two']) {
      vessels.push((await call('admin', 'POST', '/api/v2/admin/vessels', { code: randomCode(), imo: randomImo(), name })).json().id);
    }
    const assign = (who: string, areaCode: string, vesselIds: string[]) =>
      call('admin', 'POST', '/api/v2/admin/vessel-assignments/bulk', { userId: ids[who], areaCode, vesselIds, validFrom: ago(1) });
    expect((await assign('Tara', 'TEC', [vessels[0]!])).statusCode).toBeLessThan(300);
    expect((await assign('Tom', 'TEC', [vessels[1]!])).statusCode).toBeLessThan(300);
    expect((await call('admin', 'POST', '/api/v2/admin/teams', { name: 'Team Tara', departmentCode: 'TEC', leadUserId: ids.Tara, memberIds: [ids.Pete] })).statusCode).toBe(201);
  });
  afterAll(async () => { await env.close(); });

  describe('department reports', () => {
    it('reach the manager, then the people who get a copy, and are missed when they do not come', async () => {
      expect(await line('Finn', 'technical-monthly:tech-director')).toMatchObject({ relation: 'copy', record: null, to: { role: 'md-director' } });
      const sent = await raise('Theo', 'DRP', report('technical-monthly', month, { figures: { criticalDefects: 2 } }));
      expect(sent.statusCode, sent.body).toBe(201);
      const rec = sent.json();
      expect(rec).toMatchObject({ owner: { role: 'md-director' }, ref: expect.stringMatching(/^TEC-DRP-/) });
      expect(rec.data.figures[0]).toEqual({ key: 'criticalDefects', label: 'Critical defects open', value: 2 });
      expect(rec.data.figures[1].value).toBeNull(); // not known, not zero

      expect(await inbox('Mina')).toContain(rec.id);
      expect(await open('Finn', rec.id)).toBe(404); // a copy is read once accepted
      expect(await line('Finn', 'technical-monthly:tech-director')).toMatchObject({ status: 'in-review', record: { id: null, headline: null } });
      expect((await act('Mina', rec.id, 'accept')).json()).toMatchObject({ status: 'done', outcome: 'accepted' });
      expect(await open('Finn', rec.id)).toBe(200);
      expect(await line('Finn', 'technical-monthly:tech-director')).toMatchObject({ status: 'received', record: { id: rec.id, headline: 'All vessels running' } });
      expect(await open('Otto', rec.id)).toBe(404);
      expect(await line('Otto', 'technical-monthly:tech-director')).toBeUndefined();
    });

    it('one per position and period; a withdrawn one can be sent again', async () => {
      const first = (await raise('Otto', 'DRP', report('operations-weekly', week))).json();
      expect(first.owner.role).toBe('tech-director');
      const again = await raise('Otto', 'DRP', report('operations-weekly', week));
      expect(again.statusCode).toBe(409);
      expect(again.json().message).toMatch(/already been sent/);
      await act('Theo', first.id, 'return', { note: 'Bunker figures are missing' });
      expect(await line('Otto', 'operations-weekly:ops-manager')).toMatchObject({ status: 'returned', relation: 'send' });
      await act('Otto', first.id, 'withdraw', { note: 'Sent by mistake' });
      expect((await raise('Otto', 'DRP', report('operations-weekly', week))).statusCode).toBe(201);
    });

    it('people with their own vessels each send one, and it goes to their team lead by name', async () => {
      expect((await board('Theo')).items.filter((i: any) => i.reportKey === 'superintendent-monthly').map((i: any) => i.from.names[0]).sort()).toEqual(['Tara', 'Tom']);
      const rec = (await raise('Pete', 'DRP', report('port-engineer-weekly', week))).json();
      expect(rec.owner).toMatchObject({ role: 'tech-superintendent', userId: ids.Tara });
      expect(await inbox('Tara')).toContain(rec.id);
      expect(await inbox('Tom')).not.toContain(rec.id);
      expect((await board('Tom')).items.some((i: any) => i.reportKey === 'port-engineer-weekly')).toBe(false);
    });

    it('refuses other people\'s reports, unfinished periods and unknown figures', async () => {
      expect((await raise('Otto', 'DRP', report('technical-monthly', month))).statusCode).toBe(400);
      expect((await raise('Olga', 'DRP', report('technical-monthly', month))).statusCode).toBe(403);
      expect((await raise('Finn', 'DRP', report('fleet-monthly', periodOf('monthly', new Date())))).statusCode).toBe(400);
      expect((await raise('Finn', 'DRP', report('fleet-monthly', month, { figures: { made: 1 } }))).statusCode).toBe(400);
      expect((await raise('Finn', 'DRP', report('fleet-monthly', month, { rating: 'critical' }))).statusCode).toBe(400); // no problem named
    });

    it('shows the Managing Director every gap, also positions nobody holds, and a crewing officer nothing', async () => {
      const { items } = await board('Mina');
      expect(items.find((i: any) => i.reportKey === 'finance-monthly')).toMatchObject({ status: 'nobody', from: { names: [] } });
      expect(items.find((i: any) => i.reportKey === 'superintendent-monthly')).toMatchObject({ relation: 'overview' });
      expect((await board('Olga')).items).toEqual([]);
    });

    it('a published risk report now reaches the Managing Director', async () => {
      const rec = (await raise('Ana', 'RRP', { period: month, summary: 'Quiet month' })).json();
      expect(await open('Mina', rec.id)).toBe(404);
      await act('Rita', rec.id, 'publish', { values: {} });
      expect(await open('Mina', rec.id)).toBe(200);
      expect(await line('Mina', 'risk-monthly:risk-analyst')).toMatchObject({ status: 'received', record: { id: rec.id } });
    });
  });

  describe('spending requests', () => {
    const request = (amount: number, extra = {}) =>
      ({ kind: 'repair', supplier: null, amount, currency: 'USD', inBudget: false, reason: 'Main engine turbocharger', ifNotApproved: 'Reduced speed', ...extra });

    it('go to the final approver when the company has set no limit', async () => {
      const rec = (await raise('Tara', 'MAR', request(500), vessels[0])).json();
      expect(rec.owner.role).toBe('tech-director');
      expect((await act('Theo', rec.id, 'approve')).json()).toMatchObject({ step: 'final', owner: { role: 'md-director' } });
      expect((await act('Theo', rec.id, 'approve')).statusCode).toBe(403);
      expect((await act('Mina', rec.id, 'approve')).json()).toMatchObject({ status: 'done', outcome: 'approved' });
      expect(await open('Finn', rec.id)).toBe(200);
    });

    const change = (who: string, extra: Record<string, unknown>) =>
      raise(who, 'APL', { change: { ruleKey: 'spending-unbudgeted', currency: 'USD', ...extra }, reason: 'Company approval policy' });
    const rules = async (who: string) => (await call(who, 'GET', '/api/v2/admin/approval-rules')).json();
    const unbudgeted = async () => (await rules('admin')).items.find((r: any) => r.key === 'spending-unbudgeted');

    it('a new limit works only after the Managing Director confirms it', async () => {
      expect((await change('Mina', { roleLimits: { 'tech-director': 10000 } })).statusCode).toBe(403);
      expect((await call('Finn', 'GET', '/api/v2/admin/approval-rules')).statusCode).toBe(403);
      expect((await rules('admin')).positions.map((p: any) => p.key).sort()).toEqual(['fleet-director', 'ops-manager', 'tech-director', 'tech-superintendent']);
      const asked = await change('admin', { roleLimits: { 'tech-superintendent': 1000, 'tech-director': 10000 }, approverRole: 'fleet-director' });
      expect(asked.statusCode, asked.body).toBe(201);
      const rec = asked.json();
      expect(rec).toMatchObject({ owner: { role: 'md-director' } });
      expect(rec.data.figures).toContainEqual(expect.objectContaining({ label: 'Technical Director', value: 'USD 10,000 (now: No limit set)' }));
      expect(await unbudgeted()).toMatchObject({ roleLimits: {}, waiting: { ref: rec.ref } });
      expect((await change('admin', { roleLimits: {} })).statusCode).toBe(409);
      expect((await act('admin', rec.id, 'approve')).statusCode).toBe(403);
      expect((await act('Mina', rec.id, 'approve')).json().status).toBe('done');
      expect(await unbudgeted()).toMatchObject({ roleLimits: { 'tech-director': 10000 }, approverRole: 'fleet-director', waiting: null });
    });

    it('stop at the manager within that manager\'s limit, and never compare currencies', async () => {
      const small = (await raise('Tara', 'MAR', request(9000), vessels[0])).json();
      expect((await act('Theo', small.id, 'approve')).json().status).toBe('done');
      const big = (await raise('Tara', 'MAR', request(10001), vessels[0])).json();
      expect((await act('Theo', big.id, 'approve')).json().owner.role).toBe('fleet-director');
      const euro = (await raise('Tara', 'MAR', request(9000, { currency: 'EUR' }), vessels[0])).json();
      expect((await act('Theo', euro.id, 'approve')).json().step).toBe('final');
      const budgeted = (await raise('Tara', 'MAR', request(9000, { inBudget: true }), vessels[0])).json();
      expect((await act('Theo', budgeted.id, 'approve')).json().step).toBe('final'); // no limit set in the budget yet
      const own = (await raise('Theo', 'MAR', request(50000))).json();
      expect((await act('Mina', own.id, 'approve')).json().status).toBe('done'); // no step after the Managing Director
    });

    it('go to the next manager up whose own limit covers the amount, not to the top', async () => {
      const rec = (await raise('Pete', 'MAR', request(5000))).json();
      expect(rec.owner.role).toBe('tech-superintendent');
      const up = (await act('Tara', rec.id, 'approve')).json();
      expect(up).toMatchObject({ step: 'final', owner: { role: 'tech-director' } });
      expect((await act('Theo', rec.id, 'approve')).json().status).toBe('done');
    });

    it('refuses limits that cannot work', async () => {
      for (const bad of [{ roleLimits: { 'port-captain': 5 } }, { limitAmount: 5 }, { approverRole: 'finance-director' }, { approverRole: 'client-admin' },
        { roleLimits: { 'tech-director': -1 } }, { ruleKey: 'nothing' }, { roleLimits: { 'tech-superintendent': 1000, 'tech-director': 10000 }, approverRole: 'fleet-director' }]) {
        expect((await change('admin', bad)).statusCode, JSON.stringify(bad)).toBe(400);
      }
      const rec = (await change('admin', { roleLimits: { 'tech-director': 99999 } })).json();
      expect((await act('Mina', rec.id, 'reject', { note: 'Too high for one person' })).json().status).toBe('rejected');
      expect(await unbudgeted()).toMatchObject({ roleLimits: { 'tech-director': 10000 }, waiting: null });
      const again = (await change('admin', { roleLimits: {} })).json(); // a finished change does not block the next
      expect((await act('Mina', again.id, 'approve')).json().status).toBe('done');
      const history = (await call('admin', 'GET', '/api/v2/audit?entityType=approval_rule&entityId=spending-unbudgeted')).json().items;
      expect(history).toHaveLength(2);
      expect(history[1].after['Technical Director']).toBe('No limit set');
    });

    it('questions a purchase split into small requests, and shows it to the approver and the one above', async () => {
      const limits = (await change('admin', { roleLimits: { 'tech-superintendent': 1000, 'tech-director': 10000 }, approverRole: 'fleet-director' })).json();
      await act('Mina', limits.id, 'approve');
      const other = vessels[1]!; // nothing was asked for this vessel yet
      const first = (await raise('Tom', 'MAR', request(6000), other)).json();
      expect(first.data.split).toBeUndefined();
      expect((await raise('Tom', 'MAR', request(9000, { currency: 'EUR' }), other)).statusCode).toBe(201); // never adds up currencies
      expect((await raise('Tom', 'MAR', request(20000), other)).statusCode).toBe(201); // above the limit by itself
      expect((await raise('Tom', 'MAR', request(4000, { separateReason: 'Not needed here' }), other)).json().data).not.toHaveProperty('separateReason'); // exactly the limit

      const asked = await raise('Tom', 'MAR', request(5000, { kind: 'other' }), other);
      expect(asked.statusCode, asked.body).toBe(409);
      expect(asked.json()).toMatchObject({ error: 'possible_split', details: { total: 15000, currency: 'USD', days: 30 } });
      expect(asked.json().details.similar.map((s: any) => s.amount)).toEqual([6000, 4000]);

      const sent = await raise('Tom', 'MAR', request(5000, { separateReason: 'Crane repair, not the engine' }), other);
      expect(sent.statusCode, sent.body).toBe(201);
      const rec = sent.json();
      const shown = (await call('Theo', 'GET', `/api/v2/workflow-records/${rec.id}`)).json().data.figures;
      expect(shown[0].value).toContain(first.ref);
      expect(shown[1].value).toBe('USD 15,000. One request of this amount would go to: Fleet Director');
      expect(shown[2].value).toBe('Crane repair, not the engine');
      expect((await act('Theo', rec.id, 'approve')).json().status).toBe('done'); // a warning, the limit itself is not changed
      expect(await open('Finn', rec.id)).toBe(200);
    });

    it('sees one supplier across vessels, and offers the names already used', async () => {
      const { supplier: _left, ...without } = request(100) as any;
      expect((await raise('Otto', 'MAR', without)).statusCode).toBe(400); // the sender has to say it is not chosen yet
      const contract = (amount: number, supplier: string) => request(amount, { kind: 'service-contract', supplier });
      expect((await raise('Otto', 'MAR', contract(7000, 'Nordic Service A/S'), vessels[0])).statusCode).toBe(201);
      expect((await raise('Otto', 'MAR', contract(7000, 'Other Service'), vessels[1])).statusCode).toBe(201);
      const asked = await raise('Otto', 'MAR', contract(7000, 'NORDIC SERVICE'), vessels[1]);
      expect(asked.statusCode, asked.body).toBe(409);
      expect(asked.json().details).toMatchObject({ total: 21000, similar: [{ supplier: 'Nordic Service A/S', vesselName: 'MV One' }, { supplier: 'Other Service' }] });
      expect(asked.json().details.similar[0]).not.toHaveProperty('raisedById');

      const names = async (who: string, search: string) => call(who, 'GET', `/api/v2/spending-suppliers?search=${encodeURIComponent(search)}`);
      expect((await names('Tara', 'nordic')).json().items).toEqual(['Nordic Service A/S']);
      expect((await names('Olga', 'nordic')).statusCode).toBe(403);
    });

    it('does not count rejected requests, or another person\'s without a vessel', async () => {
      const one = (await raise('Tom', 'MAR', request(800))).json();
      expect((await raise('Tara', 'MAR', request(9500))).statusCode).toBe(201);
      expect((await raise('Tom', 'MAR', request(9500))).statusCode).toBe(409);
      await act('Theo', one.id, 'reject', { note: 'Not needed now' });
      expect((await raise('Tom', 'MAR', request(9500))).statusCode).toBe(201);
    });

    it('only for vessels the requester is responsible for', async () => {
      expect((await raise('Tara', 'MAR', request(500), vessels[1])).statusCode).toBe(400);
    });
  });

  it('a report on a month before the sender started is shown when it was sent', async () => {
    const c = await seedClient(env.owner, 'N');
    const boss = (await login(env.app, c.adminEmail)).token!;
    const email = `new.${Math.random().toString(36).slice(2, 8)}@example.com`;
    await env.app.inject({ method: 'POST', url: '/api/v2/admin/users', headers: as(boss), payload: { email, fullName: 'New Director', roleKey: 'tech-director', temporaryPassword: PASSWORD, accessValidFrom: ago(0) } });
    await env.app.inject({ method: 'POST', url: '/api/v2/admin/users', headers: as(boss), payload: { email: `md.${email}`, fullName: 'New Managing Director', roleKey: 'md-director', temporaryPassword: PASSWORD, accessValidFrom: ago(0) } });
    const me = as((await login(env.app, email)).token!);
    const row = async () => (await env.app.inject({ method: 'GET', url: '/api/v2/department-reports', headers: me })).json().items.find((i: any) => i.reportKey === 'technical-monthly');
    expect(await row()).toMatchObject({ status: 'due', record: null });
    const sent = await env.app.inject({ method: 'POST', url: '/api/v2/workflow-records', headers: me, payload: { workflow: 'DRP', title: 'Technical report', data: report('technical-monthly', month) } });
    expect(sent.statusCode, sent.body).toBe(201);
    expect(await row()).toMatchObject({ status: 'in-review', period: month });
  });

  describe('off-hire and delays', () => {
    const stop = (extra = {}) => ({ eventType: 'off-hire', cause: 'machinery-breakdown', startedAt: ago(2), place: 'Off Durban', description: 'Main engine stopped', charterersInformed: true, ...extra });

    it('is seen by the directors at once, confirmed by Operations and closed out by Technical', async () => {
      const rec = (await raise('Tara', 'OFH', stop(), vessels[0])).json();
      expect(await open('Finn', rec.id)).toBe(200);
      expect(await open('Mina', rec.id)).toBe(200);
      expect(await open('Tom', rec.id)).toBe(404);
      const back = (endedAt: string) => act('Tara', rec.id, 'back_in_service', { values: { endedAt, workDone: 'Fuel pump replaced' } });
      expect((await back(ago(3))).statusCode).toBe(400);
      expect((await back(new Date(Date.now() + 3600_000).toISOString())).statusCode).toBe(400);
      expect((await back(ago(1))).json()).toMatchObject({ step: 'confirm', owner: { role: 'ops-manager' } });
      expect((await act('Otto', rec.id, 'confirm')).json()).toMatchObject({ step: 'prevent', owner: { role: 'tech-director' } });
      expect((await act('Theo', rec.id, 'close', { values: { resolution: 'Pump overhaul interval shortened' } })).json().status).toBe('done');
    });

    it('nobody confirms their own, and an empty position is skipped', async () => {
      const rec = (await raise('Otto', 'OFH', stop({ cause: 'weather', eventType: 'delay' }), vessels[1])).json();
      expect(rec.owner.userId).toBe(ids.Otto);
      const next = (await act('Otto', rec.id, 'back_in_service', { values: { endedAt: ago(1), workDone: 'Weather cleared' } })).json();
      expect(next.owner.role).toBe('tech-director');
      expect((await act('Theo', rec.id, 'confirm')).json().status).toBe('done');

      const second = (await raise('Tara', 'OFH', stop(), vessels[0])).json();
      const res = await env.app.inject({ method: 'PATCH', url: `/api/v2/admin/users/${ids.Otto}`, headers: as(admin), payload: { status: 'suspended', reason: 'Left the company' } });
      expect(res.statusCode, res.body).toBe(200);
      const confirm = (await act('Tara', second.id, 'back_in_service', { values: { endedAt: ago(1), workDone: 'Repaired' } })).json();
      expect(confirm.owner.role).toBe('tech-director');
      expect((await act('Theo', second.id, 'confirm')).json().step).toBe('prevent');
      expect((await act('Theo', second.id, 'close', { values: { resolution: 'Spare carried on board' } })).json().status).toBe('done');
    });

    it('needs a vessel and a start in the past', async () => {
      expect((await raise('Tara', 'OFH', stop())).statusCode).toBe(400);
      expect((await raise('Tara', 'OFH', stop({ startedAt: new Date(Date.now() + 86400_000).toISOString() }), vessels[0])).statusCode).toBe(400);
    });
  });
});
