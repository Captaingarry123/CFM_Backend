/**
 * Permits, unsafe conditions, injury notices and consultations: reading, starting and
 * moving them on. What each step asks is in permits.ts, safety.ts and medical.ts.
 *
 * A step belongs to a duty, not to a person, so a permit does not get stuck when the
 * Master changes in port. Only what goes back to the person who asked stays with them.
 */
import type { Tx } from '../../db/pool.js';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { recordAudit } from '../audit/audit.service.js';
import { attachFiles } from '../files/files.service.js';
import { nextReference } from '../references/reference.service.js';
import { STEP } from './rules.js';
import { type CrewMember, DUTIES, type Duty, DUTY_NAMES, dutiesOf, holdersOf, loadCrew, type Ship, vesselOf } from './ship.js';

export type Kind = 'PTW' | 'HAZ' | 'INJ' | 'MED';
const ENTITY = 'onboard_record';

/** Closed records are sent for this long. Older ones stay in the database. */
const CLOSED_DAYS = 90;

type StepOwner = Duty | 'RAISER' | 'SIGNER';
const STEPS: Record<Kind, { owner: StepOwner; label: string }[]> = {
  PTW: [
    { owner: 'RAISER', label: 'Request permit' }, { owner: 'SO', label: 'Safety checks' }, { owner: 'SIGNER', label: 'Sign & issue' },
    { owner: 'RAISER', label: 'Work done, hand back' }, { owner: 'SO', label: 'Inspect & close' },
  ],
  HAZ: [{ owner: 'RAISER', label: 'Report unsafe condition' }, { owner: 'SO', label: 'Order the action' }, { owner: 'SO', label: 'Verify & close' }],
  INJ: [{ owner: 'MED', label: 'Notify fitness for duty' }, { owner: 'SO', label: 'Acknowledge & follow up' }],
  MED: [{ owner: 'MED', label: 'Consultation' }, { owner: 'MED', label: 'Follow-up' }],
};
const STATUS = { open: 'In Progress', returned: 'Returned', closed: 'Closed', rejected: 'Rejected' } as const;

export interface OnboardRecord {
  uuid: string;
  ref: string;
  kind: Kind;
  step: number;
  status: keyof typeof STATUS;
  title: string;
  data: Record<string, any>;
  returnReason: string | null;
  dueAt: Date | null;
  raisedBy: { id: string; role: Duty; name: string };
  createdAt: Date;
  updatedAt: Date;
}

const fromRow = (r: Record<string, any>): OnboardRecord => ({
  uuid: r.id, ref: r.ref, kind: r.kind, step: r.step, status: r.status, title: r.title, data: r.data, returnReason: r.return_reason,
  dueAt: r.due_at, raisedBy: { id: r.raised_by_crew, role: r.raised_role, name: r.raised_by_name }, createdAt: r.created_at, updatedAt: r.updated_at,
});
const SELECT = 'select r.*, c.full_name as raised_by_name from onboard_records r join crew_members c on c.id = r.raised_by_crew';

/**
 * Which records a duty may read, as a condition on alias r. $1 is the ship, $2 the crew member.
 * Medical records are for the medic alone: no other rank, no office and no administrator.
 */
const READS: Record<Duty, string> = {
  FTR: `r.kind in ('PTW', 'HAZ') and r.raised_by_crew = $2`,
  WLD: `r.kind in ('PTW', 'HAZ') and r.raised_by_crew = $2`,
  SO: `r.kind in ('PTW', 'HAZ', 'INJ')`,
  MED: `(r.kind in ('MED', 'INJ') or (r.kind = 'HAZ' and r.raised_by_crew = $2))`,
  CE: `r.kind = 'PTW' and r.data->>'signBy' = 'CE'`,
  MASTER: `r.kind = 'PTW' and r.data->>'signBy' = 'MASTER'`,
};
const readable = (duty: Duty) => `r.vessel_id = $1 and $2::uuid is not null and ${READS[duty]}`;

export const ownerDuty = (r: Pick<OnboardRecord, 'kind' | 'step' | 'data' | 'raisedBy'>): Duty => {
  const { owner } = STEPS[r.kind][r.step]!;
  if (owner === 'RAISER') return r.raisedBy.role;
  return owner === 'SIGNER' ? r.data.signBy : owner;
};

const isOpen = (r: OnboardRecord) => r.status === 'open' || r.status === 'returned';
const isForRaiser = (r: OnboardRecord) => STEPS[r.kind][r.step]!.owner === 'RAISER';

/** Who the record waits on, as the screens show it. `anyone`: two people have the duty while they hand over. */
function ownerOf(ship: Ship, r: OnboardRecord) {
  if (!isOpen(r)) return null;
  if (isForRaiser(r)) return r.raisedBy;
  const role = ownerDuty(r);
  const holders = holdersOf(ship.crew, role);
  if (holders.length === 1) return { id: holders[0]!.id, role, name: holders[0]!.name };
  return { id: null, role, name: holders.map((h) => h.name).join(', ') || `Nobody on board (${DUTY_NAMES[role]})`, anyone: true };
}

function isMine(ship: Ship, r: OnboardRecord): boolean {
  if (!isOpen(r)) return false;
  return isForRaiser(r) ? r.raisedBy.id === ship.me.id : ownerDuty(r) === ship.me.duty;
}

export async function listRecords(tx: Tx, ship: Ship) {
  const { rows } = await tx.query(
    `${SELECT} where ${readable(ship.me.duty)}
        and (r.status in ('open', 'returned') or r.updated_at > now() - make_interval(days => ${CLOSED_DAYS}))
      order by r.created_at desc`, [ship.vessel.id, ship.me.id]);
  const records = rows.map(fromRow);
  const events = await tx.query(
    `select e.record_id, e.at, e.by_role, e.step, e.text, e.files, c.full_name from onboard_events e join crew_members c on c.id = e.by_crew
      where e.record_id = any($1::uuid[]) order by e.id`, [records.map((r) => r.uuid)]);
  const eventsOf = new Map<string, Record<string, any>[]>();
  for (const e of events.rows) eventsOf.set(e.record_id, [...(eventsOf.get(e.record_id) ?? []), e]);

  return records.map((r) => {
    const history = eventsOf.get(r.uuid) ?? [];
    return {
      id: r.ref, workflow: `WF-${r.kind}`, step: r.step, status: STATUS[r.status], title: r.title, vessel: ship.vessel.name,
      raisedBy: r.raisedBy, owner: ownerOf(ship, r), data: r.data, returnReason: r.returnReason,
      dueAt: isOpen(r) ? r.dueAt?.toISOString() ?? null : null, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
      history: history.map((e) => ({ role: e.by_role, name: e.full_name, text: e.text, at: e.at.toISOString() })),
      documents: history.filter((e) => e.files.length).map((e) => ({
        links: e.files, files: e.files.map((f: { name: string }) => f.name), step: STEPS[r.kind][e.step]!.label, by: e.full_name, role: e.by_role, at: e.at.toISOString(),
      })),
    };
  });
}

/** Loads and locks a record this duty may read. */
export async function openRecord(tx: Tx, ship: Ship, ref: string | undefined, kind: Kind): Promise<OnboardRecord> {
  if (!ref) throw badRequest('Choose the record');
  const { rows } = await tx.query(`${SELECT} where ${readable(ship.me.duty)} and r.ref = $3 and r.kind = $4 for update of r`,
    [ship.vessel.id, ship.me.id, ref, kind]);
  if (!rows[0]) throw notFound('Record not found');
  return fromRow(rows[0]);
}

/** The same, and the step must wait on this person. */
export async function openStep(tx: Tx, ship: Ship, ref: string | undefined, kind: Kind, step: number): Promise<OnboardRecord> {
  const record = await openRecord(tx, ship, ref, kind);
  if (record.step !== step || !isMine(ship, record)) throw conflict('This record was changed in another portal. Please reopen it');
  return record;
}

/** The person who does it is normally the one signed in; a signer may stand at the Safety Officer's computer. */
export interface Actor { id: string; name: string; duty: Duty }

interface Told { text: string; action: string; reason?: string; by?: Actor; files?: { fileId: string }[]; step?: number }

/** What was written about a patient stays out of the audit trail, which more people can read. */
const auditable = (r: OnboardRecord) =>
  (r.kind === 'MED' ? { step: r.step, status: r.status } : { step: r.step, status: r.status, data: r.data });

async function tell(tx: Tx, ship: Ship, before: OnboardRecord | null, r: OnboardRecord, told: Told) {
  const by = told.by ?? ship.me;
  const files = await attachFiles(tx, ship.who, (told.files ?? []).map((f) => f.fileId), ENTITY, r.uuid);
  await tx.query(
    `insert into onboard_events (client_id, record_id, by_crew, by_role, by_user, step, text, files) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [ship.who.clientId, r.uuid, by.id, by.duty, ship.who.userId, told.step ?? before?.step ?? 0, told.text,
      JSON.stringify(files.map(({ fileId, name }) => ({ fileId, name })))]);
  await recordAudit(tx, ship.who, {
    entityType: ENTITY, entityId: r.uuid, entityRef: r.ref, action: told.action, reason: r.kind === 'MED' ? null : told.reason ?? null,
    before: before ? auditable(before) : undefined,
    after: { ...auditable(r), by: { crewId: by.id, duty: by.duty }, ...(files.length ? { files } : {}) },
  });
}

export async function startRecord(tx: Tx, ship: Ship, kind: Kind, start: { title: string; data: Record<string, any>; dueAt?: Date | null; step?: number }, told: Told) {
  const rank = await tx.query<{ rank_code: string }>('select rank_code from roles where key = $1', [ship.who.roleKey]);
  const ref = await nextReference(tx, ship.who.clientId, { kind: 'vessel', vesselCode: ship.vessel.code, rank: rank.rows[0]!.rank_code, type: kind });
  const { rows } = await tx.query(
    `insert into onboard_records (client_id, vessel_id, ref, kind, step, title, data, due_at, raised_by_crew, raised_role)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *, $11::text as raised_by_name`,
    [ship.who.clientId, ship.vessel.id, ref, kind, start.step ?? 1, start.title.slice(0, 300), start.data, start.dueAt ?? null, ship.me.id, ship.me.duty, ship.me.name]);
  const record = fromRow(rows[0]);
  await tell(tx, ship, null, record, told);
  return record;
}

type Change = Partial<Pick<OnboardRecord, 'step' | 'status' | 'title' | 'data' | 'returnReason' | 'dueAt'>>;

/** Saves the change, writes the history and the audit trail, and returns the record as it is now. */
export async function changeRecord(tx: Tx, ship: Ship, r: OnboardRecord, change: Change, told: Told): Promise<OnboardRecord> {
  const status = change.status ?? 'open';
  const next: OnboardRecord = { ...r, returnReason: null, ...change, status };
  await tx.query(
    `update onboard_records set step = $2, status = $3, title = $4, data = $5, return_reason = $6, due_at = $7, updated_at = now() where id = $1`,
    [r.uuid, next.step, status, next.title.slice(0, 300), next.data, next.returnReason, next.dueAt]);
  await tell(tx, ship, r, next, told);
  return next;
}

/** "NORD-FTR-PTW-27-0001 is now with Asha Rao (Safety Officer)". */
export function whereNow(ship: Ship, r: OnboardRecord): string {
  const owner = ownerOf(ship, r);
  return owner ? `${r.ref} is now with ${owner.name} (${DUTY_NAMES[owner.role]})` : `${r.ref} is ${r.status}`;
}

/** Work with these on board is due at the end of the working day. */
export const endOfDay = (day: string | undefined) => (day ? new Date(`${day}T18:00:00Z`) : null);

/* ---------- for other modules ---------- */

/** For files and the History panel: not found unless one of the person's duties may read the record. */
export async function assertOnboardReadable(tx: Tx, who: RequestIdentity, id: string): Promise<void> {
  if (/^[0-9a-f-]{36}$/i.test(id)) {
    const vessel = who.scope === 'own_vessel' ? await vesselOf(tx, who.userId) : null;
    const crew = vessel ? await loadCrew(tx, vessel.id) : [];
    for (const duty of dutiesOf(crew, who.userId)) {
      const me = crew.find((c) => c.userId === who.userId)!;
      const { rowCount } = await tx.query(`select 1 from onboard_records r where ${readable(duty)} and r.id = $3`, [vessel!.id, me.id, id]);
      if (rowCount) return;
    }
  }
  throw notFound('Record not found');
}

/** For the Live Inbox: permits that wait for the signature of the Chief Engineer or the Master. */
export async function permitsToSign(tx: Tx, who: RequestIdentity) {
  const duty = (['CE', 'MASTER'] as const).find((d) => (DUTIES[d] as readonly string[]).includes(who.roleKey));
  const vessel = duty ? await vesselOf(tx, who.userId) : null;
  if (!vessel) return [];
  const { rows } = await tx.query(
    `${SELECT} where r.vessel_id = $1 and r.kind = 'PTW' and r.step = ${STEP.sign} and r.status = 'open' and r.data->>'signBy' = $2 order by r.due_at`, [vessel.id, duty]);
  return rows.map(fromRow).map((r) => ({
    source: 'onboard' as const, id: r.ref, ref: r.ref, title: 'Permit to work', subject: r.title, vesselName: vessel.name, from: r.raisedBy.name,
    raisedAt: r.createdAt.toISOString(), step: 'Sign & issue', dueAt: r.dueAt?.toISOString() ?? null, overdue: !!r.dueAt && r.dueAt < new Date(),
  }));
}

export type { CrewMember };
