/**
 * Who may decide on a form record, and the forms part of the Live Inbox.
 *
 * Separation of duties, the same rule as /workflow-records: the role a record
 * waits on decides, but never the person who submitted it, and never the
 * person who took the previous step (a Master who is also acting as reviewer
 * cannot pass a form to themselves). Someone else in that role must act.
 */
import type { Tx } from '../../db/pool.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { loadViewer, visibleRecordsSql } from './access.js';

interface Decidable {
  id: string;
  createdBy: { id: string };
  waitingOn: { roleKey: string } | null;
}

/** Person who took the step before the current one: the last submit or accept. */
async function previousActor(tx: Tx, recordId: string): Promise<string | null> {
  const { rows } = await tx.query<{ actor_user_id: string }>(
    `select actor_user_id from form_record_events
      where record_id = $1 and action in ('submitted', 'accepted') order by id desc limit 1`, [recordId],
  );
  return rows[0]?.actor_user_id ?? null;
}

/** Why this user may not accept or return the record now, or null if they may. */
export async function reviewRefusal(tx: Tx, who: RequestIdentity, rec: Decidable): Promise<string | null> {
  if (!rec.waitingOn || rec.waitingOn.roleKey !== who.roleKey) return 'This form is not waiting on your role';
  if (rec.createdBy.id === who.userId) return 'You submitted this form, so someone else must review it';
  if ((await previousActor(tx, rec.id)) === who.userId) return 'You took the previous step, so someone else must take this one';
  return null;
}

export interface InboxFormItem {
  source: 'form';
  id: string;
  ref: string | null;
  title: string;
  step: string;
  dueAt: string | null;
  overdue: boolean;
}

/**
 * Form records waiting on this user, for GET /api/v2/inbox. Same visibility as
 * the forms hub, minus records the user may not decide (their own, or where
 * they took the previous step). Forms carry no due date yet, so none is overdue.
 */
export async function formsWaitingFor(tx: Tx, who: RequestIdentity): Promise<InboxFormItem[]> {
  const viewer = await loadViewer(tx, who);
  const params: unknown[] = [];
  const vis = visibleRecordsSql(viewer, params);
  params.push(who.roleKey);
  const role = `$${params.length}`;
  params.push(who.userId);
  const me = `$${params.length}`;
  const { rows } = await tx.query(
    `select r.id, r.reference, r.waiting_step, t.title, ro.name as role_name, cardinality(v.review_chain) as steps
       from form_records r
       join form_templates t on t.id = r.template_id
       join form_template_versions v on v.id = r.template_version_id
       left join roles ro on ro.key = r.waiting_role
      where ${vis} and r.waiting_role = ${role} and r.created_by <> ${me}
        and coalesce((select e.actor_user_id from form_record_events e
                       where e.record_id = r.id and e.action in ('submitted', 'accepted')
                       order by e.id desc limit 1), '00000000-0000-0000-0000-000000000000'::uuid) <> ${me}
      order by r.submitted_at nulls last limit 200`, params,
  );
  return rows.map((r) => ({
    source: 'form' as const,
    id: r.id,
    ref: r.reference,
    title: r.title,
    step: `${r.role_name} review, step ${r.waiting_step + 1} of ${r.steps}`,
    dueAt: null,
    overdue: false,
  }));
}
