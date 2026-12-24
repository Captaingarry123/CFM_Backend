/**
 * Incident reports: one register, and each incident in it once.
 *
 * The ship files "Accident / incident report"; shore QHSE staff file the office
 * version for what they hear about first. Before either is accepted, reports on
 * the same vessel within a day of it are looked up, whatever their type: two
 * people seldom class or time an event the same way.
 *   - Any such report: the author must say it is a different incident, and why.
 *   - Same form, same type and same minute: refused. It is the same incident.
 * A ship is never refused because the office was first, since the Master has to
 * be able to file the ship's own report (ISM Code 9). It is asked like anyone else.
 *
 * Near misses reported on board count as reports to compare with, but reporting
 * one is never questioned: that would cost near-miss reports.
 */
import { z } from 'zod';
import type { Tx } from '../../db/pool.js';
import { badRequest, HttpError } from '../../shared/errors.js';
import { reason, uuid } from '../../shared/validation.js';
import { visibleRecordsSql, type Viewer } from './access.js';

export const INCIDENT_FORMS = ['incident-report', 'incident-report-office'];
const COMPARED_FORMS = [...INCIDENT_FORMS, 'near-miss'];
const HOURS_APART = 24;
const MINUTE = 60_000;
const CLOCK_TOLERANCE = 5 * MINUTE;

export const isIncidentForm = (starterKey: string | null) => !!starterKey && INCIDENT_FORMS.includes(starterKey);

/** The author's answer: these reports are about other incidents, because... */
export const differentFromSchema = z.object({ recordIds: z.array(uuid).min(1).max(100), reason });
export type DifferentFrom = z.infer<typeof differentFromSchema>;

export interface IncidentMatch {
  id: string; reference: string; form: string; type: string | null; occurredAt: string;
  reportedBy: string; status: string;
  /** What happened, and whether the record can be opened: only for people who may read it. */
  summary: string | null; canOpen: boolean;
}

interface Incident { id: string; vesselId: string; starterKey: string; values: Record<string, any> }

/**
 * Two people can send the same incident at the same moment. Reports for one vessel
 * are therefore checked and saved one after the other; the lock ends with the transaction.
 */
export async function lockIncidents(tx: Tx, vesselId: string): Promise<void> {
  await tx.query(`select pg_advisory_xact_lock(hashtextextended('incident:' || $1, 0))`, [vesselId]);
}

/** Throws 409 when this incident is, or may be, in the register already. Returns the history line for a confirmed different one. */
export async function checkNotRepeated(tx: Tx, viewer: Viewer, mine: Incident, answer?: DifferentFrom): Promise<string | null> {
  const at = Date.parse(mine.values.occurredAt);
  if (Number.isNaN(at)) return null; // the client's own version of the form may not ask for the time
  // A ship's clock may be wrong and must not stop its report; the office fills in online.
  if (mine.starterKey === 'incident-report-office' && at > Date.now() + CLOCK_TOLERANCE) {
    throw badRequest('The incident cannot be in the future');
  }

  const params: unknown[] = [mine.vesselId, COMPARED_FORMS, mine.id];
  const visible = visibleRecordsSql(viewer, params);
  const { rows } = await tx.query(
    `select r.id, r.reference, r.status, r."values", r.different_from, t.title, t.starter_key, ro.name as role_name, ${visible} as visible,
            r.id = any((select m.different_from from form_records m where m.id = $3)::uuid[]) or $3 = any(r.different_from) as settled
       from form_records r
       join form_templates t on t.id = r.template_id
       join form_template_versions v on v.id = r.template_version_id
       join roles ro on ro.key = r.created_role
      where r.vessel_id = $1 and t.starter_key = any($2) and r.id <> $3 and r.submitted_at is not null and r.status <> 'void'
      order by r.submitted_at`, params);

  const near = rows.filter((r) => Math.abs(Date.parse(r.values.occurredAt) - at) <= HOURS_APART * 60 * MINUTE);
  const toMatch = (r: any): IncidentMatch => ({
    id: r.id, reference: r.reference, form: r.title, type: r.values.type ?? null, occurredAt: r.values.occurredAt,
    reportedBy: r.role_name, status: r.status,
    summary: r.visible ? (r.values.title ?? r.values.description ?? null) : null, canOpen: r.visible,
  });

  const minute = (t: number) => Math.floor(t / MINUTE);
  const repeats = near.filter((r) => r.starter_key === mine.starterKey && r.values.type === mine.values.type
    && minute(Date.parse(r.values.occurredAt)) === minute(at));
  if (repeats.length) {
    throw new HttpError(409, `This incident is already reported as ${repeats.map((r) => r.reference).join(', ')}`,
      'incident_already_reported', { matches: repeats.map(toMatch) });
  }
  const open = near.filter((r) => !r.settled);
  const unanswered = open.filter((r) => !answer?.recordIds.includes(r.id));
  if (unanswered.length) {
    // All of them, so that one answer covers everything on the screen.
    throw new HttpError(409, 'This may be an incident that is already reported', 'possible_duplicate', { matches: open.map(toMatch) });
  }
  if (!open.length) return null;
  await tx.query('update form_records set different_from = different_from || $2::uuid[] where id = $1', [mine.id, open.map((r) => r.id)]);
  return `Not the same incident as ${open.map((r) => r.reference).join(', ')}: ${answer!.reason}`;
}

/**
 * An incident never waits on an empty chair: when nobody holds a shore position in
 * the review chain, the next one that somebody holds gets the report. Returns the
 * step to use and the positions passed over.
 */
export async function firstHeldStep(tx: Tx, chain: string[], step: number, authorRole: string) {
  const { rows } = await tx.query<{ key: string; name: string; held: boolean }>(
    `select r.key, r.name, r.department_code = 'VSL' or exists (
              select 1 from users u where u.role_key = r.key and u.status = 'active' and now() >= u.access_valid_from
                and (u.access_valid_until is null or now() < u.access_valid_until)) as held
       from roles r where r.key = any($1)`, [chain]);
  const role = new Map(rows.map((r) => [r.key, r]));
  const skipped: string[] = [];
  for (let i = step; i < chain.length; i++) {
    if (chain[i] === authorRole) continue;
    if (role.get(chain[i]!)?.held) return { step: i, skipped };
    skipped.push(role.get(chain[i]!)?.name ?? chain[i]!);
  }
  return { step, skipped: [] }; // nobody at all: it waits for the first position to be filled
}
