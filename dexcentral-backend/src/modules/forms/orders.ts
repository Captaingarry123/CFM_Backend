/**
 * The Master's standing orders and night orders, signed as read by every officer of the watch.
 *
 * WHY a signature for each person and not for the ship: an order nobody proved to have read
 * is the first question after a grounding. The signature is a line in the history of the
 * record ("acknowledged"), which is append-only.
 *
 * Only the newest orders of a ship wait in the Live Inbox. Last night's orders are history.
 */
import type { Tx } from '../../db/pool.js';
import { f, req, type StarterForm } from './starter-helpers.js';

const STANDING = 'standing-orders';
const NIGHT = 'night-orders';
export const ORDERS = [STANDING, NIGHT];
const SIGNERS = ['chief-officer', 'second-officer', 'third-officer'];

export const isOrder = (starterKey: string | null) => ORDERS.includes(starterKey ?? '');
export const signsOrders = (roleKey: string) => SIGNERS.includes(roleKey);

const base = { side: 'vessel', departmentCode: 'VSL', category: 'Voyage', basis: 'sms', legalReference: 'STCW Code A-VIII/2; ISM Code 5', filledBy: ['master'], reviewChain: [] } satisfies Partial<StarterForm>;

export const ORDER_FORMS: StarterForm[] = [
  {
    ...base, key: STANDING, code: 'STO', title: "Master's standing orders",
    fields: [
      req('validFrom', 'Valid from', 'date'),
      req('callMaster', 'Call me at once when', 'textarea'),
      req('watch', 'Keeping the watch: lookout, position fixing, handing over', 'textarea'),
      req('traffic', 'Traffic: closest distance allowed, and when to act', 'textarea'),
      req('visibility', 'Restricted visibility', 'textarea'),
      f('weather', 'Heavy weather', 'textarea'),
      f('pilotage', 'Coastal waters, pilotage and anchoring', 'textarea'),
      f('port', 'Watch in port and cargo work', 'textarea'),
      f('other', 'Other orders', 'textarea'),
    ],
  },
  {
    ...base, key: NIGHT, code: 'NOR', title: 'Night orders',
    fields: [
      req('validFrom', 'Night of', 'date'),
      f('voyageNumber', 'Voyage number', 'text'),
      f('course', 'Course', 'number', { unit: '°' }),
      f('speed', 'Speed', 'number', { unit: 'kn' }),
      f('minUkc', 'Smallest under-keel clearance', 'number', { unit: 'm' }),
      f('minCpa', 'Closest distance to other ships', 'number', { unit: 'nm' }),
      req('orders', 'Orders for tonight', 'textarea', { help: 'What is expected on the way, and what to do' }),
      req('callMaster', 'Call me at', 'textarea', { help: 'Time, position or event, besides what the standing orders say' }),
      f('weather', 'Weather expected', 'textarea'),
    ],
  },
];

export interface Signature { userId: string; name: string; roleName: string; at: string | null }

/** Officers of the watch now on the ship, signed or not, and those who signed and left. */
export async function loadSignatures(tx: Tx, recordId: string, vesselId: string): Promise<Signature[]> {
  const { rows } = await tx.query(
    `select u.id, u.full_name, r.name as role_name, s.at
       from users u join roles r on r.key = u.role_key
       left join lateral (select min(e.occurred_at) as at from form_record_events e
                           where e.record_id = $1 and e.actor_user_id = u.id and e.action = 'acknowledged') s on true
      where s.at is not null or (u.role_key = any($2) and u.status = 'active' and $3::uuid in (select app_active_vessel_ids(u.id)))
      order by r.level, r.key, u.full_name`, [recordId, SIGNERS, vesselId]);
  return rows.map((r) => ({ userId: r.id, name: r.full_name, roleName: r.role_name, at: r.at?.toISOString() ?? null }));
}

/** SQL: record r is the newest of its kind on its ship and this user has not signed it. */
export const ORDER_TO_SIGN = (user: string, orders: string) => `(r.status = 'closed' and t.starter_key = any(${orders}::text[])
  and not exists (select 1 from form_record_events e where e.record_id = r.id and e.actor_user_id = ${user} and e.action = 'acknowledged')
  and not exists (select 1 from form_records n where n.template_id = r.template_id and n.vessel_id = r.vessel_id
                    and n.status = 'closed' and n.closed_at > r.closed_at))`;
