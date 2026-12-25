/** The supplier list: one entry for each company, screened by Risk & Compliance, never blocked or cleared by Purchasing. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countryName, isLike, nameKey } from '../src/modules/suppliers/names.js';
import { ago, as, evidenceFrom, login, PASSWORD, seedClient, startTestApp, type TestEnv } from './helpers.js';

describe('supplier names', () => {
  it('capitals, accents, punctuation and the legal form do not count', () => {
    for (const same of ['Wärtsilä B.V.', 'WARTSILA BV', ' wartsila  b.v ', 'Wartsila']) expect(nameKey(same)).toBe('wartsila');
    expect(nameKey('Alfa Shipping Co., Ltd.')).toBe('alfa shipping');
    expect(nameKey('Hansen A/S')).toBe('hansen');
    expect(nameKey('Limited')).toBe('limited');
    expect(nameKey('Ναυτιλία')).toBe(nameKey('ναυτιλια'));
    expect(nameKey(' - ')).toBe('');
  });
  it('finds typing mistakes and longer names, not every other company', () => {
    const like = (a: string, b: string) => isLike(nameKey(a), nameKey(b));
    expect(like('Nordic Service A/S', 'Nordic Servise')).toBe(true);
    expect(like('Wartsila', 'Wartsila Norway')).toBe(true);
    expect(like('Nordic Service', 'Pump Repairs')).toBe(false);
    expect(like('Hempel', 'Jotun')).toBe(false);
  });
  it('knows countries', () => {
    expect([countryName('NO'), countryName('XX'), countryName('ZZ'), countryName('no')]).toEqual(['Norway', null, null, null]);
  });
});

describe('supplier list', () => {
  let env: TestEnv;
  let admin: string;
  const tok: Record<string, string> = {};
  const call = (who: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
    env.app.inject({ method, url: `/api/v2${url}`, headers: as(who === 'admin' ? admin : tok[who]!), payload: payload as any });
  const add = (who: string, name: string, extra = {}) => call(who, 'POST', '/suppliers', { name, country: 'NO', ...extra });
  const added = async (name: string, extra = {}) => { const r = await add('Vera', name, extra); expect(r.statusCode, r.body).toBe(201); return r.json(); };
  const act = async (who: string, id: string, action: string, values?: object, note?: string) =>
    call(who, 'POST', `/workflow-records/${id}/actions`, { action, values, note, evidence: values && 'listsChecked' in values ? await evidenceFrom(env.app, tok[who]!) : [] });
  const find = async (search: string) => (await call('Vera', 'GET', `/suppliers?search=${encodeURIComponent(search)}`)).json().items;
  const screening = async (ref: string) => (await call('Cody', 'GET', '/workflow-records?workflow=SCR&pageSize=200')).json().items.find((r: any) => r.ref === ref);
  const checked = { listsChecked: ['OFAC', 'EU'] };
  async function clear(s: any) {
    expect((await act('Cody', (await screening(s.screening)).id, 'clear', { ...checked, nextScreening: '2099-01-01' })).statusCode).toBe(200);
  }
  async function block(s: any, how: 'suspend' | 'blacklist' = 'suspend') {
    const { id } = await screening(s.screening);
    await act('Cody', id, 'possible_match', { ...checked, matchDetails: 'Owner is on a list' });
    expect((await act('Rita', id, how, { decisionReason: 'Owner confirmed' })).statusCode).toBe(200);
    return id;
  }

  beforeAll(async () => {
    env = await startTestApp();
    const c = await seedClient(env.owner, 'S');
    admin = (await login(env.app, c.adminEmail)).token!;
    for (const [name, roleKey] of [['Vera', 'vendor-manager'], ['Bo', 'buyer'], ['Theo', 'tech-director'], ['Mina', 'md-director'], ['Cody', 'compliance-officer'],
      ['Rita', 'risk-compliance-manager'], ['Olga', 'crewing-officer'], ['Max', 'master']] as const) {
      const email = `${name}.${Math.random().toString(36).slice(2, 8)}@example.com`;
      const r = await call('admin', 'POST', '/admin/users', { email, fullName: name, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(1) });
      expect(r.statusCode, r.body).toBe(201);
      tok[name] = (await login(env.app, email)).token!;
    }
  });
  afterAll(async () => { await env.close(); });

  it('a new entry is unscreened and starts its own check', async () => {
    const s = await added('Fjord Pumps AS', { supplies: 'Pumps', email: '', phone: '+47 1234' });
    expect(s).toMatchObject({ status: 'new', statusText: 'Not screened yet', usable: true, countryName: 'Norway', email: null });
    expect(await screening(s.screening)).toMatchObject({ owner: { role: 'compliance-officer' }, data: { partyName: 'Fjord Pumps AS', partyRef: s.id, country: 'Norway' } });
    expect((await call('Vera', 'POST', `/suppliers/${s.id}/screen`)).statusCode).toBe(409); // already being checked
    await clear(s);
    expect((await find('fjord'))[0]).toMatchObject({ status: 'clear', statusText: 'Screened', nextScreening: '2099-01-01', screening: null });
    expect((await call('Cody', 'POST', `/suppliers/${s.id}/screen`)).json()).toMatchObject({ status: 'clear', screening: expect.stringMatching(/SCR/) });
  });

  it('the same company cannot be entered twice, and a like name is asked about', async () => {
    const s = await added('Baltic Spares Ltd');
    const twice = await add('Theo', 'BALTIC SPARES');
    expect(twice.json()).toMatchObject({ error: 'supplier_exists', details: { matches: [{ id: s.id }] } });
    expect((await add('Theo', 'BALTIC SPARES', { confirmedNew: true })).statusCode).toBe(409);
    expect((await add('Theo', 'Baltic Spare')).json()).toMatchObject({ error: 'supplier_similar', details: { matches: [{ name: 'Baltic Spares Ltd' }] } });
    expect((await add('Theo', 'Baltic Spares', { country: 'EE' })).json().error).toBe('supplier_similar');
    expect((await add('Theo', 'Baltic Spares', { country: 'EE', confirmedNew: true })).statusCode).toBe(201);
  });

  it('who may do what', async () => {
    expect((await call('Olga', 'GET', '/suppliers')).json().may).toEqual({ add: false, edit: false, screen: false });
    expect((await call('Max', 'GET', '/suppliers')).statusCode).toBe(403);
    expect((await add('Olga', 'Some Company')).statusCode).toBe(403);
    const s = await added('Harbour Paint');
    expect((await call('Theo', 'PATCH', `/suppliers/${s.id}`, { phone: '1', reason: 'New number' })).statusCode).toBe(403);
    expect((await call('Bo', 'POST', `/suppliers/${s.id}/screen`)).statusCode).toBe(403);
    expect((await call('Vera', 'PATCH', `/suppliers/${s.id}`, { status: 'clear', reason: 'Looks fine to me' })).statusCode).toBe(400);
    expect((await add('Vera', 'Nowhere Ltd', { country: 'XX' })).statusCode).toBe(400);
    expect((await call('Olga', 'GET', `/audit?entityType=supplier&entityId=${s.id}`)).statusCode).toBe(403);
  });

  it('a changed name or country is another company until it is screened again', async () => {
    const s = await added('Kestrel Tools');
    await clear(s);
    const phone = await call('Vera', 'PATCH', `/suppliers/${s.id}`, { phone: '+47 99', reason: 'New number' });
    expect(phone.json()).toMatchObject({ status: 'clear', phone: '+47 99' });
    const renamed = await call('Vera', 'PATCH', `/suppliers/${s.id}`, { name: 'Osprey Trading', reason: 'New owner' });
    expect(renamed.json()).toMatchObject({ name: 'Osprey Trading', status: 'new', nextScreening: null, screening: expect.stringMatching(/SCR/) });
    const again = await call('Vera', 'PATCH', `/suppliers/${s.id}`, { country: 'SE', reason: 'Moved to Sweden' });
    expect(again.json().country).toBe('SE');
    const runs = (await call('Cody', 'GET', '/workflow-records?workflow=SCR&pageSize=200')).json().items.filter((r: any) => r.data.partyRef === s.id).map((r: any) => [r.data.partyName, r.data.country, r.status]);
    expect(runs).toEqual(expect.arrayContaining([['Osprey Trading', 'Norway', 'cancelled'], ['Osprey Trading', 'Sweden', 'open'], ['Kestrel Tools', 'Norway', 'done']]));
    const history = (await call('Vera', 'GET', `/audit?entityType=supplier&entityId=${s.id}`)).json().items.map((h: any) => h.action);
    expect(history).toEqual(['add', 'screened', 'change', 'change', 'change']);
  });

  const spend = (supplierId: string) => call('Theo', 'POST', '/workflow-records', { workflow: 'MAR', title: 'Spare pump', data: { kind: 'repair', supplierId, amount: 900, currency: 'USD', inBudget: true, reason: 'Broken', ifNotApproved: 'No pump' } });

  it('a blocked supplier cannot be asked for, nor approved when it was blocked later', async () => {
    const s = await added('Shady Bunkers');
    const sent = (await spend(s.id)).json();
    expect((await call('Mina', 'GET', `/workflow-records/${sent.id}`)).json().data).toMatchObject({ supplier: 'Shady Bunkers', supplierStatus: 'Not screened yet' });
    const id = await block(s); // counts at once, before the record is closed
    expect((await call('Mina', 'GET', `/workflow-records/${sent.id}`)).json().data.supplierStatus).toBe('Suspended');
    const refused = await act('Mina', sent.id, 'approve');
    expect(refused.json()).toMatchObject({ error: 'supplier_blocked' });
    expect((await act('Mina', sent.id, 'reject', undefined, 'Supplier is suspended')).json().status).toBe('rejected');
    expect((await spend(s.id)).statusCode).toBe(400);
    expect((await spend('00000000-0000-4000-8000-000000000000')).statusCode).toBe(400);
    expect((await call('Vera', 'PATCH', `/suppliers/${s.id}`, { name: 'Clean Bunkers', reason: 'New name' })).statusCode).toBe(400);

    // Only the Risk & Compliance Manager lifts it, also when somebody else asks under a harmless name.
    expect((await act('Cody', id, 'updated', {})).json().status).toBe('done');
    const again = (await call('Vera', 'POST', '/workflow-records', { workflow: 'SCR', title: 'Screen again', data: { partyType: 'vendor', partyName: 'Harmless Ltd', partyRef: s.id } })).json();
    expect(again.data.partyName).toBe('Shady Bunkers');
    expect((await act('Cody', again.id, 'clear', { ...checked, nextScreening: '2099-01-01' })).statusCode).toBe(400);
    await act('Cody', again.id, 'possible_match', { ...checked, matchDetails: 'New owner' });
    await act('Rita', again.id, 'false_positive', { decisionReason: 'Sold to a listed company' });
    expect((await find('shady'))[0]).toMatchObject({ status: 'clear', usable: true });
  });

  it('a double entry is merged, and older requests follow', async () => {
    const stays = await added('Orion Marine');
    const double = await added('Orion Marin', { confirmedNew: true });
    const sent = (await spend(double.id)).json();
    expect((await call('Bo', 'POST', `/suppliers/${double.id}/merge`, { intoId: stays.id, reason: 'Typing mistake' })).statusCode).toBe(403);
    expect((await call('Vera', 'POST', `/suppliers/${double.id}/merge`, { intoId: double.id, reason: 'Typing mistake' })).statusCode).toBe(400);
    expect((await call('Vera', 'POST', `/suppliers/${double.id}/merge`, { intoId: stays.id, reason: 'Typing mistake' })).json().id).toBe(stays.id);
    expect((await find('orion')).map((s: any) => s.name)).toEqual(['Orion Marine']);
    expect((await screening(double.screening)).status).toBe('cancelled');
    expect((await call('Mina', 'GET', `/workflow-records/${sent.id}`)).json().data.supplier).toBe('Orion Marine');
    expect((await call('Vera', 'PATCH', `/suppliers/${double.id}`, { phone: '1', reason: 'New number' })).statusCode).toBe(409);
    await block(stays, 'blacklist');
    expect((await act('Mina', sent.id, 'approve')).statusCode).toBe(409); // blocked through the entry that stayed
    const clean = await added('Quiet Waters');
    expect((await call('Vera', 'POST', `/suppliers/${stays.id}/merge`, { intoId: clean.id, reason: 'Hide it' })).statusCode).toBe(400);
  });

  it('a screening typed by name finds the entry, and an unknown party changes nothing', async () => {
    const s = await added('Typed By Hand');
    await clear(s);
    const byName = await call('Cody', 'POST', '/workflow-records', { workflow: 'SCR', title: 'Yearly check', data: { partyType: 'vendor', partyName: 'TYPED BY HAND LTD', country: 'Norway' } });
    expect(byName.json().data.partyRef).toBe(s.id);
    const unknown = await call('Cody', 'POST', '/workflow-records', { workflow: 'SCR', title: 'Agent check', data: { partyType: 'port-agent', partyName: 'Unlisted Agents' } });
    expect(unknown.json().data).not.toHaveProperty('partyRef');
  });

  it('another company sees none of it', async () => {
    const c = await seedClient(env.owner, 'T');
    const boss = (await login(env.app, c.adminEmail)).token!;
    expect((await env.app.inject({ method: 'GET', url: '/api/v2/suppliers', headers: as(boss) })).json().items).toEqual([]);
  });
});
