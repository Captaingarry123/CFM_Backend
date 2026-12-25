/**
 * Split purchases: one large purchase asked for as several small requests, so that
 * each stays under a limit. Checked when a spending request is raised.
 *
 * A request is questioned only when all of this holds:
 *   - somebody could approve it alone, within their own limit;
 *   - similar requests of the last 30 days could each be approved by them alone too;
 *   - together they are above that limit.
 * What similar means is in isSimilar. The same supplier is the clearest sign.
 *
 * It is a question and not a refusal, because two real repairs in one month are
 * normal. The sender says why they are separate, the approver sees that answer with
 * the other requests, and the position that would decide on the total can read the
 * request once it is approved. Without that reader, a manager and a sender who
 * agree on a split would be the only two people to know.
 */
import type { Tx } from '../../db/pool.js';
import { HttpError } from '../../shared/errors.js';
import type { Ctx } from '../workflow/definitions.js';
import { loadReportingLine, type Destination, type ReportingLine } from './reporting-line.js';
import { approver, limitCovers, limitOf, needsFinalApproval } from './workflows.js';

/** Audit guides say "a brief period" without a number; a month also catches one request a week. */
export const SPLIT_DAYS = 30;

interface Purchase { vesselId: string | null; raisedById: string; kind: string; supplierId?: string | null }
/**
 * Same supplier: for the same vessel, or from the same person for the same kind of
 * work on any vessel. Two different suppliers: only the same person, vessel and kind
 * (labour and material bought apart). A supplier not known yet hides nothing: then
 * the same person or the same kind of work on the vessel is enough.
 */
export function isSimilar(a: Purchase, b: Purchase): boolean {
  const sameVessel = a.vesselId === b.vesselId; // or both for no vessel
  const samePerson = a.raisedById === b.raisedById;
  const sameKind = a.kind === b.kind;
  const [one, two] = [a.supplierId, b.supplierId];
  if (one && one === two) return sameVessel || (samePerson && sameKind);
  if (!sameVessel) return false;
  if (one && two) return samePerson && sameKind;
  return samePerson || (a.vesselId !== null && sameKind);
}

/** Who decides above the current owner: the next manager up whose own limit covers the amount, else the company's approver. */
export function nextApprover(line: ReportingLine, c: Ctx, raiserId: string): Destination | null {
  for (let up = line.managerOf(c.ownerRole!); up; up = line.managerOf(up.role)) {
    if (limitCovers(c, up.role)) return up;
  }
  return line.filled(approver(c), raiserId);
}

const money = (currency: string, amount: number) => `${currency} ${amount.toLocaleString('en-US')}`;

/** Returns the request's data, with the similar requests and the sender's answer when there are any. 409 while the answer is missing. */
export async function checkSplit(tx: Tx, c: Ctx, raiser: { id: string; role: string }, vesselId: string | null): Promise<Record<string, any>> {
  const { separateReason, ...data } = c.data;
  const line = await loadReportingLine(tx, vesselId);
  const manager = line.managerOf(raiser.role, raiser.id);
  if (!manager) return data;

  const first: Ctx = { ...c, data, ownerRole: manager.role };
  const decider = needsFinalApproval(first) ? nextApprover(line, first, raiser.id) : manager;
  if (!decider || !limitCovers(first, decider.role)) return data; // goes to the top already
  const limit = limitOf(c, decider.role)!;

  const { rows: recent } = await tx.query(
    `select w.ref, w.title, (w.data->>'amount')::float8 as amount, w.status, w.created_at as "raisedAt", u.full_name as "raisedBy",
            w.raised_by as "raisedById", w.vessel_id as "vesselId", v.name as "vesselName", w.data->>'kind' as kind, 
            coalesce(s.merged_into, s.id) as "supplierId", s.name as supplier
       from workflow_records w join users u on u.id = w.raised_by left join vessels v on v.id = w.vessel_id
            left join suppliers s on s.id::text = w.data->>'supplierId'
      where w.workflow = 'MAR' and w.status in ('open', 'done') and w.created_at > now() - make_interval(days => $1)
        and (w.vessel_id is not distinct from $2::uuid or w.raised_by = $4) and w.data->>'currency' = $3
        and (w.data->>'amount')::numeric <= $5
      order by w.created_at`,
    [SPLIT_DAYS, vesselId, data.currency, raiser.id, limit]);
  const mine: Purchase = { vesselId, raisedById: raiser.id, kind: data.kind, supplierId: data.supplierId };
  const rows = recent.filter((r) => isSimilar(mine, r as Purchase));
  const total = Math.round(rows.reduce((sum, r) => sum + r.amount, data.amount) * 100) / 100;
  const together: Ctx = { ...first, data: { ...data, amount: total }, ownerRole: decider.role };
  if (!rows.length || total <= limit || !needsFinalApproval(together)) return data;

  if (!separateReason) {
    throw new HttpError(409, 'Similar requests were found. Say why this is a separate purchase', 'possible_split',
      { days: SPLIT_DAYS, currency: data.currency, total,
        similar: rows.map((r) => ({ ref: r.ref, title: r.title, amount: r.amount, status: r.status, raisedAt: r.raisedAt, raisedBy: r.raisedBy, vesselName: r.vesselName, supplier: r.supplier })) });
  }
  const next = nextApprover(line, together, raiser.id)?.role ?? null;
  const nextName = next && line.roles.get(next)?.name;
  const list = rows.map((r) => 
    [`${r.ref}: ${money(data.currency, r.amount)}`, r.supplier, r.vesselId !== vesselId && r.vesselName, r.raisedBy, r.status === 'done' ? 'approved' : 'waiting'].filter(Boolean).join(', '));
  return {
    ...data,
    split: { refs: rows.map((r) => r.ref), total, reader: next },
    figures: [
      { key: 'similar', label: `Possible split: similar requests in ${SPLIT_DAYS} days`, value: list.join('\n') },
      { key: 'total', label: 'Together with this request', value: `${money(data.currency, total)}${nextName ? `. One request of this amount would go to: ${nextName}` : ''}` },
      { key: 'separate', label: 'Why it is a separate purchase', value: separateReason },
    ],
  };
}
