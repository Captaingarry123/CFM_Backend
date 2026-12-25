/**
 * Forms hub: starter library, who may start which form, the review chain,
 * returns, forwarding, raising one record from another, versions, and that
 * every user sees only the records their role and vessels allow.
 * Runs against a real PostgreSQL as the restricted app role, like production.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ago, as, login, PASSWORD, randomCode, randomImo, seedClient, startTestApp, type TestEnv } from './helpers.js';
import { withContext } from '../src/db/context.js';
import { STARTER_LIBRARY } from '../src/modules/forms/starter-library.js';
import { reviewRefusal } from '../src/modules/forms/review.js';

let env: TestEnv;
let A: Awaited<ReturnType<typeof seedClient>>;
let adminA: string;
let adminB: string;
let vessel: { id: string; code: string };
const t: Record<string, string> = {};       // role -> token
const ids: Record<string, string> = {};     // role -> user id
const tpl: Record<string, string> = {};     // form code -> template id

async function api(token: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await env.app.inject({ method, url, headers: { ...as(token), ...headers }, payload: payload as any });
  return { status: res.statusCode, body: res.json() };
}

/**
 * Users who work on the vessel. Shipboard ranks will get their vessel from their
 * crew contract once the crew module lands; until then the test gives each one a
 * portfolio row in a different area, because only one owner per area is allowed.
 */
async function user(roleKey: string, area?: string) {
  const email = `${roleKey}.${Math.random().toString(36).slice(2, 8)}@example.com`;
  const res = await api(adminA, 'POST', '/api/v2/admin/users', {
    email, fullName: `Test ${roleKey}`, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(1),
  });
  expect(res.status).toBe(201);
  ids[roleKey] = res.body.id;
  if (area) {
    const c = await env.owner.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.client_id', $1, true)`, [A.clientId]);
      await c.query(
        `insert into vessel_assignments (client_id, vessel_id, area_code, user_id, kind, valid_from)
         values ($1, $2, $3, $4, 'primary', now() - interval '1 day')`, [A.clientId, vessel.id, area, res.body.id],
      );
      await c.query('commit');
    } finally { c.release(); }
  }
  t[roleKey] = (await login(env.app, email)).token!;
}

const GHR_COMPLETE = {
  port: 'Rotterdam', facility: 'Port reception facility', deliveryStart: '2026-12-01T08:00:00Z', deliveryEnd: '2026-12-01T09:30:00Z',
  garbage: [{ category: 'A Plastics', quantityM3: 1.2 }, { category: 'C Domestic wastes', quantityM3: 2.5 }],
  receiptNumber: 'PRF-4471', grbEntryMade: true,
};

beforeAll(async () => {
  env = await startTestApp();
  A = await seedClient(env.owner, 'F');
  const B = await seedClient(env.owner, 'G');
  adminA = (await login(env.app, A.adminEmail)).token!;
  adminB = (await login(env.app, B.adminEmail)).token!;
  const v = await api(adminA, 'POST', '/api/v2/admin/vessels', { code: randomCode(), imo: randomImo(), name: 'MV Forms Test' });
  vessel = v.body;
  await user('master', 'PUR');
  await user('chief-officer', 'FIN');
  await user('ab-os', 'WHS');
  await user('safety-supt', 'QHS');
  await user('crewing-officer', 'CRW');
  await user('env-compliance-officer');
  await user('dpa');
});
afterAll(async () => env.close());

describe('starter library and catalogue', () => {
  it('installs once; a second install skips what is there', async () => {
    const first = await api(adminA, 'POST', '/api/v2/forms/starter-library/install', {});
    expect(first.status).toBe(200);
    expect(first.body.installed.length).toBe(STARTER_LIBRARY.length);
    const again = await api(adminA, 'POST', '/api/v2/forms/starter-library/install', {});
    expect(again.body.installed).toEqual([]);
    const all = await api(adminA, 'GET', '/api/v2/forms/templates');
    for (const x of all.body.items) tpl[x.code] = x.id;
    expect(Object.keys(tpl)).toEqual(expect.arrayContaining(['GHR', 'NMR', 'NCR', 'TBT']));
  });

  it('brings a form up to date, unless the company changed it', async () => {
    const all = (await api(adminA, 'GET', '/api/v2/forms/templates')).body.items;
    const [old, own] = ['log-entry', 'permit-general'].map((key) => all.find((x: any) => x.starterKey === key));
    const { clientId } = A;
    await withContext(env.owner, { clientId, userId: null }, async (tx) => { // as if installed before DexCentral improved them
      await tx.query(`update form_template_versions set fields = fields - 0 where template_id = any($1)`, [[old.id, own.id]]);
    });
    const { fields, filledBy, reviewChain } = (await api(adminA, 'GET', `/api/v2/forms/templates/${own.id}`)).body.version;
    expect((await api(adminA, 'POST', `/api/v2/forms/templates/${own.id}/versions`, { fields, filledBy, reviewChain, reason: 'Our own wording' })).status).toBe(201);
    const offered = (await api(adminA, 'GET', '/api/v2/forms/starter-library')).body.items.filter((x: any) => x.update).map((x: any) => x.key);
    expect(offered).toEqual(['log-entry']);
    expect((await api(adminA, 'POST', '/api/v2/forms/starter-library/install', {})).body).toMatchObject({ installed: [], updated: ['log-entry'] });
    const now = (await api(adminA, 'GET', `/api/v2/forms/templates/${old.id}`)).body.version;
    expect([now.number, now.fields.length]).toEqual([2, old.version.fields.length]);
    expect((await api(adminA, 'POST', '/api/v2/forms/starter-library/install', {})).body.updated).toEqual([]);
  });

  it('shows each role only the forms it may start', async () => {
    const co = await api(t['chief-officer']!, 'GET', '/api/v2/forms/templates?startable=true');
    const coCodes = co.body.items.map((x: any) => x.code);
    expect(coCodes).toContain('GHR');
    expect(coCodes).not.toContain('NCR');
    const supt = await api(t['safety-supt']!, 'GET', '/api/v2/forms/templates?startable=true');
    const suptCodes = supt.body.items.map((x: any) => x.code);
    expect(suptCodes).toContain('NCR');
    expect(suptCodes).not.toContain('NMR');
  });

  it('refuses a vessel form that office roles could fill', async () => {
    const res = await api(t['dpa']!, 'POST', '/api/v2/forms/templates', {
      side: 'vessel', departmentCode: 'VSL', category: 'Safety', code: 'XYZ', title: 'Mixed form', basis: 'sms',
      fields: [{ key: 'a', label: 'A', type: 'text' }], filledBy: ['safety-supt'], reviewChain: [],
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/filled on board/);
  });

  it('only the DPA, QHSE manager or an admin can change forms', async () => {
    const res = await api(t['crewing-officer']!, 'POST', `/api/v2/forms/templates/${tpl.TBT}/versions`, {
      fields: [{ key: 'a', label: 'A', type: 'text' }], filledBy: ['master'], reason: 'Trying to change it',
    });
    expect(res.status).toBe(403);
  });
});

describe('a garbage handover receipt from draft to closed', () => {
  let id: string;

  it('office staff cannot fill a vessel form', async () => {
    const res = await api(t['safety-supt']!, 'POST', '/api/v2/forms/records', { templateId: tpl.NMR, vesselId: vessel.id });
    expect(res.status).toBe(403);
  });

  it('saves a partial draft that nobody else sees', async () => {
    const res = await api(t['chief-officer']!, 'POST', '/api/v2/forms/records', {
      templateId: tpl.GHR, vesselId: vessel.id, values: { port: 'Rotterdam' },
    });
    expect(res.status).toBe(201);
    id = res.body.id;
    expect(res.body.status).toBe('draft');
    expect(res.body.reference).toBeNull();
    expect((await api(t['master']!, 'GET', `/api/v2/forms/records/${id}`)).status).toBe(404);
  });

  it('rejects an incomplete submit and lists what is missing', async () => {
    const res = await api(t['chief-officer']!, 'POST', `/api/v2/forms/records/${id}/submit`, {});
    expect(res.status).toBe(400);
    expect(res.body.details.map((d: any) => d.field)).toEqual(expect.arrayContaining(['facility', 'garbage', 'receiptNumber']));
  });

  it('gets a vessel reference on submit and waits on the Master', async () => {
    await api(t['chief-officer']!, 'PATCH', `/api/v2/forms/records/${id}`, { values: GHR_COMPLETE });
    const res = await api(t['chief-officer']!, 'POST', `/api/v2/forms/records/${id}/submit`, {});
    expect(res.status).toBe(200);
    expect(res.body.reference).toMatch(new RegExp(`^${vessel.code}-CO-GHR-\\d{2}-0001$`));
    expect(res.body.waitingOn.roleKey).toBe('master');
  });

  it('is hidden from roles outside its chain', async () => {
    expect((await api(t['crewing-officer']!, 'GET', `/api/v2/forms/records/${id}`)).status).toBe(404);
    expect((await api(t['ab-os']!, 'GET', `/api/v2/forms/records/${id}`)).status).toBe(404);
    expect((await api(adminB, 'GET', `/api/v2/forms/records/${id}`)).status).toBe(404);
  });

  it('only the role it waits on can act', async () => {
    expect((await api(t['env-compliance-officer']!, 'POST', `/api/v2/forms/records/${id}/accept`, {})).status).toBe(403);
    const ok = await api(t['master']!, 'POST', `/api/v2/forms/records/${id}/accept`, { comment: 'Checked against GRB' });
    expect(ok.body.status).toBe('under_review');
    expect(ok.body.waitingOn.roleKey).toBe('env-compliance-officer');
  });

  it('can be returned, corrected, resubmitted and closed', async () => {
    const ret = await api(t['env-compliance-officer']!, 'POST', `/api/v2/forms/records/${id}/return`, { comment: 'Add the berth' });
    expect(ret.body.status).toBe('returned');
    await api(t['chief-officer']!, 'PATCH', `/api/v2/forms/records/${id}`, { values: { ...GHR_COMPLETE, berth: 'Waalhaven 4' } });
    const again = await api(t['chief-officer']!, 'POST', `/api/v2/forms/records/${id}/submit`, {});
    expect(again.body.reference).toMatch(/-0001$/); // same number after a return
    await api(t['master']!, 'POST', `/api/v2/forms/records/${id}/accept`, {});
    const closed = await api(t['env-compliance-officer']!, 'POST', `/api/v2/forms/records/${id}/accept`, { comment: 'Closed' });
    expect(closed.body.status).toBe('closed');

    const detail = await api(t['master']!, 'GET', `/api/v2/forms/records/${id}`);
    expect(detail.body.history.map((h: any) => h.action)).toEqual(
      ['created', 'submitted', 'accepted', 'returned', 'submitted', 'accepted', 'closed'],
    );
    expect(detail.body.history[3].comment).toBe('Add the berth');
  });

  it('finds colleagues to forward to by name or role', async () => {
    const res = await api(t['env-compliance-officer']!, 'GET', '/api/v2/forms/colleagues?search=Crewing');
    expect(res.body.items.map((u: any) => u.id)).toContain(ids['crewing-officer']);
    expect(Object.keys(res.body.items[0]).sort()).toEqual(['id', 'name', 'roleName']);
  });

  it('forwarding lets a colleague read it, and is in the history', async () => {
    const fwd = await api(t['env-compliance-officer']!, 'POST', `/api/v2/forms/records/${id}/forward`, {
      userId: ids['crewing-officer'], note: 'For the owner query',
    });
    expect(fwd.status).toBe(200);
    expect(fwd.body.history.at(-1)).toMatchObject({ action: 'forwarded', comment: 'For the owner query' });
    expect((await api(t['crewing-officer']!, 'GET', `/api/v2/forms/records/${id}`)).status).toBe(200);
  });

  it('every step is in the audit trail', async () => {
    const audit = await api(adminA, 'GET', `/api/v2/audit?entityType=form_record&entityId=${id}`);
    expect(audit.status).toBe(200);
    const actions = (audit.body.items ?? audit.body).map((a: any) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['create', 'update', 'submit', 'accept', 'return', 'close', 'forward']));
  });
});

describe('a Master files a near miss; the office raises an NCR from it', () => {
  let nm: string;

  it("skips the Master's own review step", async () => {
    const res = await api(t['master']!, 'POST', '/api/v2/forms/records', {
      templateId: tpl.NMR, vesselId: vessel.id,
      values: {
        occurredAt: '2026-12-02T14:00:00Z', location: 'Main deck', phase: 'Cargo operations',
        description: 'Hatch cover moved while crew nearby', couldHaveLedTo: 'Injury', immediateAction: 'Area cleared',
      },
    });
    nm = res.body.id;
    const sub = await api(t['master']!, 'POST', `/api/v2/forms/records/${nm}/submit`, {});
    expect(sub.body.waitingOn.roleKey).toBe('safety-supt');
  });

  it("shows in the superintendent's waiting list and Live Inbox", async () => {
    const list = await api(t['safety-supt']!, 'GET', '/api/v2/forms/records?waitingOnMe=true');
    expect(list.body.items.map((r: any) => r.id)).toContain(nm);
    const inbox = await api(t['safety-supt']!, 'GET', '/api/v2/inbox');
    expect(inbox.status).toBe(200);
    const item = inbox.body.waitingForms.find((f: any) => f.id === nm);
    expect(item).toMatchObject({ source: 'form', title: "Near-miss report", dueAt: null, overdue: false });
    expect(item.ref).toMatch(/-NMR-\d{2}-0001$/);
    expect(inbox.body.counts.waiting).toBeGreaterThanOrEqual(inbox.body.waitingForMe.length + 1);
    // The Master filed it, so it is not in the Master's inbox.
    const master = await api(t['master']!, 'GET', '/api/v2/inbox');
    expect(master.body.waitingForms.map((f: any) => f.id)).not.toContain(nm);
  });

  it('raises a linked NCR with an office reference', async () => {
    const ncr = await api(t['safety-supt']!, 'POST', '/api/v2/forms/records', {
      templateId: tpl.NCR, raisedFromRecordId: nm,
      values: {
        source: 'Incident investigation', ismClause: '7', severity: 'Non-conformity', finding: 'No hatch procedure',
        evidence: 'Near miss report', dueDate: '2027-01-15',
      },
    });
    expect(ncr.status).toBe(201);
    const sub = await api(t['safety-supt']!, 'POST', `/api/v2/forms/records/${ncr.body.id}/submit`, {});
    expect(sub.body.reference).toMatch(/^QHS-NCR-\d{2}-000001$/);
    const src = await api(t['safety-supt']!, 'GET', `/api/v2/forms/records/${nm}`);
    expect(src.body.history.at(-1).action).toBe('raised');
    expect(src.body.raisedRecords[0].id).toBe(ncr.body.id);
    // The ship does not see office records.
    expect((await api(t['master']!, 'GET', `/api/v2/forms/records/${ncr.body.id}`)).status).toBe(404);
  });
});

describe('versions', () => {
  it('a new version leaves earlier records on the version they were filled on', async () => {
    const draft = await api(t['chief-officer']!, 'POST', '/api/v2/forms/records', { templateId: tpl.TBT, vesselId: vessel.id });
    const before = await api(adminA, 'GET', `/api/v2/forms/templates/${tpl.TBT}`);
    const v2 = await api(t['dpa']!, 'POST', `/api/v2/forms/templates/${tpl.TBT}/versions`, {
      fields: [...before.body.version.fields, { key: 'weather', label: 'Weather', type: 'text' }],
      filledBy: before.body.version.filledBy, reviewChain: before.body.version.reviewChain,
      reason: 'Add weather, per SMS revision 12',
    });
    expect(v2.status).toBe(201);
    expect(v2.body.version.number).toBe(2);
    const rec = await api(t['chief-officer']!, 'GET', `/api/v2/forms/records/${draft.body.id}`);
    expect(rec.body.templateVersion.number).toBe(1);
    expect(rec.body.fields.map((f: any) => f.key)).not.toContain('weather');
  });

  it('a draft can be voided by its author with a reason', async () => {
    const draft = await api(t['chief-officer']!, 'POST', '/api/v2/forms/records', { templateId: tpl.TBT, vesselId: vessel.id });
    const v = await api(t['chief-officer']!, 'POST', `/api/v2/forms/records/${draft.body.id}/void`, { reason: 'Started by mistake' });
    expect(v.body.status).toBe('void');
    expect(v.body.voidReason).toBe('Started by mistake');
    // Never submitted, so it stays private to its author.
    expect((await api(t['master']!, 'GET', `/api/v2/forms/records/${draft.body.id}`)).status).toBe(404);
  });
});

describe('separation of duties', () => {
  it('nobody decides on a form they submitted, even after moving into a reviewing role', async () => {
    const who = { userId: 'u-1', roleKey: 'dpa' } as any;
    const rec = { id: 'r-1', createdBy: { id: 'u-1' }, waitingOn: { roleKey: 'dpa' } };
    expect(await reviewRefusal({} as any, who, rec)).toMatch(/You submitted this form/);
    expect(await reviewRefusal({} as any, { ...who, roleKey: 'master' }, rec)).toMatch(/not waiting on your role/);
  });

  it('the person who took the previous step cannot take the next one', async () => {
    const dpa1 = t['dpa']!;
    await user('dpa');
    const dpa2 = t['dpa']!;
    const made = await api(dpa1, 'POST', '/api/v2/forms/templates', {
      side: 'office', departmentCode: 'QHS', category: 'Audit', code: 'DRV', title: 'Document review', basis: 'sms',
      fields: [{ key: 'note', label: 'Note', type: 'text', required: true }], filledBy: ['safety-supt'], reviewChain: ['dpa', 'dpa'],
    });
    expect(made.status).toBe(201);
    const rec = await api(t['safety-supt']!, 'POST', '/api/v2/forms/records', { templateId: made.body.id, values: { note: 'Checked' } });
    await api(t['safety-supt']!, 'POST', `/api/v2/forms/records/${rec.body.id}/submit`, {});
    expect((await api(dpa1, 'POST', `/api/v2/forms/records/${rec.body.id}/accept`, {})).status).toBe(200);

    const again = await api(dpa1, 'POST', `/api/v2/forms/records/${rec.body.id}/accept`, {});
    expect(again.status).toBe(403);
    expect(again.body.message).toMatch(/previous step/);
    expect((await api(dpa1, 'POST', `/api/v2/forms/records/${rec.body.id}/return`, { comment: 'Back to you' })).status).toBe(403);
    expect((await api(dpa1, 'GET', `/api/v2/forms/records/${rec.body.id}`)).body.canReview).toBe(false);
    expect((await api(dpa1, 'GET', '/api/v2/inbox')).body.waitingForms.map((f: any) => f.id)).not.toContain(rec.body.id);

    expect((await api(dpa2, 'GET', '/api/v2/inbox')).body.waitingForms.map((f: any) => f.id)).toContain(rec.body.id);
    const done = await api(dpa2, 'POST', `/api/v2/forms/records/${rec.body.id}/accept`, {});
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('closed');
  });
});

describe('filled in offline on board', () => {
  const offline = (at: string) => ({ 'x-device-time': at, 'idempotency-key': crypto.randomUUID() });

  it('a repeated create with the same device id returns the same record, once', async () => {
    const id = crypto.randomUUID();
    const at = new Date(Date.now() - 3 * 86400_000).toISOString().replace('Z', '+00:00');
    const body = { id, templateId: tpl.TBT, vesselId: vessel.id, values: {} };
    const first = await api(t['chief-officer']!, 'POST', '/api/v2/forms/records', body, offline(at));
    expect(first.status).toBe(201);
    expect(first.body.id).toBe(id);
    expect(first.body.filledAt).toBe(new Date(at).toISOString());
    const again = await api(t['chief-officer']!, 'POST', '/api/v2/forms/records', body, offline(at));
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(id);
    const rec = await api(t['chief-officer']!, 'GET', `/api/v2/forms/records/${id}`);
    expect(rec.body.history.filter((e: any) => e.action === 'created')).toHaveLength(1);
    expect(rec.body.history[0].deviceAt).toBe(new Date(at).toISOString());
    expect(Date.parse(rec.body.history[0].at)).toBeGreaterThan(Date.parse(at));
  });

  it('refuses an id that belongs to someone else, in this client or another', async () => {
    const id = crypto.randomUUID();
    await api(t['chief-officer']!, 'POST', '/api/v2/forms/records', { id, templateId: tpl.TBT, vesselId: vessel.id, values: {} });
    const other = await api(t['master']!, 'POST', '/api/v2/forms/records', { id, templateId: tpl.TBT, vesselId: vessel.id, values: {} });
    expect(other.status).toBe(409);
    // Client B cannot see the row, but still cannot take the id.
    await api(adminB, 'POST', '/api/v2/forms/starter-library/install', {});
    const ncrB = (await api(adminB, 'GET', '/api/v2/forms/templates?search=Non-conformity')).body.items[0];
    const email = `supt.b.${Math.random().toString(36).slice(2, 8)}@example.com`;
    await api(adminB, 'POST', '/api/v2/admin/users', {
      email, fullName: 'Supt B', roleKey: 'safety-supt', temporaryPassword: PASSWORD, accessValidFrom: ago(1),
    });
    const suptB = (await login(env.app, email)).token!;
    const cross = await api(suptB, 'POST', '/api/v2/forms/records', { id, templateId: ncrB.id, values: {} });
    expect(cross.status).toBe(409);
  });

  it('keeps a write from a fast device clock, and marks the clock as suspect', async () => {
    const future = new Date(Date.now() + 3600_000).toISOString();
    const res = await api(t['chief-officer']!, 'POST', '/api/v2/forms/records', { templateId: tpl.TBT, vesselId: vessel.id, values: {} }, { 'x-device-time': future });
    expect(res.status).toBe(201);
    expect(res.body.clockSuspect).toBe(true);
    expect(res.body.filledAt).toBe(future);
    const rec = await api(t['chief-officer']!, 'GET', `/api/v2/forms/records/${res.body.id}`);
    expect(rec.body.history[0].deviceAheadSeconds).toBeGreaterThan(3500);
    // A small drift is within tolerance.
    const near = await api(t['chief-officer']!, 'POST', '/api/v2/forms/records', { templateId: tpl.TBT, vesselId: vessel.id, values: {} },
      { 'x-device-time': new Date(Date.now() + 60_000).toISOString() });
    expect(near.body.clockSuspect).toBe(false);
  });

  it('refuses a device time without an offset', async () => {
    const bare = await api(t['chief-officer']!, 'POST', '/api/v2/forms/records', { templateId: tpl.TBT, vesselId: vessel.id, values: {} }, { 'x-device-time': '2026-12-20T10:00:00' });
    expect(bare.status).toBe(400);
  });
});
