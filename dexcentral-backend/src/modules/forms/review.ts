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
import { SIGNS_ON_BOARD } from './circulars.js';
import { loadViewer, visibleRecordsSql } from './access.js';
import { certificatesEnding, SHIP_CERTIFICATE } from './ship-certificates.js';
import { ORDER_TO_SIGN, ORDERS, signsOrders } from './orders.js';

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
  /** The author's own title of the event, when the form has one. */
  subject: string | null;
  vesselName: string | null;
  from: string;
  raisedAt: string | null;
  step: string;
  dueAt: string | null;
  overdue: boolean;
}

/**
 * Form records waiting on this user, for GET /api/v2/inbox: to review, or their own
 * that came back for a correction, the Master's newest orders to sign as read, or a
 * ship certificate that ends soon. Same visibility as the forms hub, minus records the user may not decide (their own, or where
 * they took the previous step). Only certificates carry a due date.
 */
export async function formsWaitingFor(tx: Tx, who: RequestIdentity): Promise<InboxFormItem[]> {
  const viewer = await loadViewer(tx, who);
  const params: unknown[] = [];
  const vis = visibleRecordsSql(viewer, params);
  params.push(who.roleKey);
  const role = `$${params.length}`;
  params.push(who.userId);
  const me = `$${params.length}`;
  params.push(ORDERS);
  const toSign = signsOrders(who.roleKey) ? ORDER_TO_SIGN(me, `$${params.length}`) : `$${params.length}::text[] is null`;
  const { rows } = await tx.query(
    `select r.id, r.reference, r.status, r.submitted_at, r.waiting_step, t.title,
            coalesce(r."values"->>'title', case when t.starter_key = '${SHIP_CERTIFICATE}' then concat_ws(', ', r."values"->>'certificate', r."values"->>'item') end) as subject,
            ves.name as vessel_name, cu.full_name as created_by_name, ro.name as role_name, cardinality(v.review_chain) as steps
       from form_records r
       join form_templates t on t.id = r.template_id
       join form_template_versions v on v.id = r.template_version_id
       join users cu on cu.id = r.created_by
       left join vessels ves on ves.id = r.vessel_id
       left join roles ro on ro.key = r.waiting_role
      where ${vis} and (${toSign} or (r.status = 'returned' and r.created_by = ${me}) or (r.waiting_role = ${role} and r.created_by <> ${me}
        and coalesce((select e.actor_user_id from form_record_events e
                       where e.record_id = r.id and e.action in ('submitted', 'accepted')
                       order by e.id desc limit 1), '00000000-0000-0000-0000-000000000000'::uuid) <> ${me}))
      order by r.submitted_at nulls last limit 200`, params,
  );
  // Circulars the Master still has to sign as read on board.
  const circulars = who.roleKey !== SIGNS_ON_BOARD ? [] : (await tx.query(
    `select r.id, r.reference, t.title, r."values"->>'title' as subject, ves.name as vessel_name, cu.full_name as created_by_name, c.sent_at
       from circular_receipts c
       join form_records r on r.id = c.record_id
       join form_templates t on t.id = r.template_id
       join vessels ves on ves.id = c.vessel_id
       join users cu on cu.id = r.created_by
      where c.acknowledged_at is null and r.status = 'closed' and c.vessel_id = any($1)
      order by c.sent_at limit 200`, [viewer.vessels ?? []])).rows;
  // A certificate that waits on this user's review is in the list already.
  const ending = (await certificatesEnding(tx, viewer)).filter((c) => !rows.some((r) => r.id === c.id));
  return [...ending.map((c) => ({ source: 'form' as const, ...c })), ...rows.map((r) => ({
    source: 'form' as const,
    id: r.id,
    ref: r.reference,
    title: r.title,
    subject: r.subject,
    vesselName: r.vessel_name,
    from: r.created_by_name,
    raisedAt: r.submitted_at?.toISOString() ?? null,
    step: r.status === 'closed' ? 'Read and sign' : r.status === 'returned' ? 'Returned to you' : `${r.role_name} review, step ${r.waiting_step + 1} of ${r.steps}`,
    dueAt: null,
    overdue: false,
  })), ...circulars.map((r) => ({
    source: 'form' as const, id: r.id, ref: r.reference, title: r.title, subject: r.subject, vesselName: r.vessel_name,
    from: r.created_by_name, raisedAt: r.sent_at.toISOString(), step: 'Read and sign on board', dueAt: null, overdue: false,
  }))];
}
