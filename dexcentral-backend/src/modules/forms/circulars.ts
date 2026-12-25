/**
 * Safety circulars: approved ashore, read and signed on board.
 *
 * A circular is an ordinary office form until its last approver closes it. Then it
 * goes to the vessel it names, or to every active vessel when it names none. From
 * that moment the people on board can read it, and it waits in the Master's Live
 * Inbox until the Master signs that it was read.
 *
 * Ship staff see the circular itself, not what the office said while approving it.
 */
import type { Tx } from '../../db/pool.js';
import type { RequestIdentity } from '../../shared/identity.js';
import type { Viewer } from './access.js';

export const CIRCULAR = 'safety-circular';
export const SIGNS_ON_BOARD = 'master';

/** True when the viewer is on board and reads the ship's copy of a circular. */
export const isShipCopy = (viewer: Viewer, starterKey: string | null) => starterKey === CIRCULAR && viewer.who.scope === 'own_vessel';

/** Returns how many ships it went to. */
export async function sendToShips(tx: Tx, who: RequestIdentity, recordId: string, vesselId: string | null): Promise<number> {
  const { rowCount } = await tx.query(
    `insert into circular_receipts (client_id, record_id, vessel_id)
     select $1, $2, v.id from vessels v where case when $3::uuid is null then v.status = 'active' else v.id = $3 end
     on conflict do nothing`, [who.clientId, recordId, vesselId]);
  return rowCount ?? 0;
}

export interface Receipt { vesselId: string; vesselName: string; sentAt: string; acknowledgedAt: string | null; acknowledgedBy: string | null }

/** Who has read it: every ship for the office, only the own ship on board. */
export async function loadReceipts(tx: Tx, viewer: Viewer, recordId: string): Promise<Receipt[]> {
  const { rows } = await tx.query(
    `select c.vessel_id, v.name, c.sent_at, c.acknowledged_at, u.full_name
       from circular_receipts c join vessels v on v.id = c.vessel_id left join users u on u.id = c.acknowledged_by
      where c.record_id = $1 and ($2::uuid[] is null or c.vessel_id = any($2))
      order by c.acknowledged_at nulls first, v.name`, [recordId, viewer.who.scope === 'own_vessel' ? viewer.vessels : null]);
  return rows.map((r) => ({
    vesselId: r.vessel_id, vesselName: r.name, sentAt: r.sent_at.toISOString(),
    acknowledgedAt: r.acknowledged_at?.toISOString() ?? null, acknowledgedBy: r.full_name,
  }));
}

/** Only the Master signs, for the ship they are on now, and only a circular that was not withdrawn. */
export const canSign = (viewer: Viewer, status: string, receipts: Receipt[]) =>
  viewer.who.roleKey === SIGNS_ON_BOARD && status === 'closed' && receipts.some((r) => !r.acknowledgedAt);

/** Signs for the Master's ship. Returns the ships signed for; empty when somebody did it just before. */
export async function signOnBoard(tx: Tx, viewer: Viewer, recordId: string): Promise<string[]> {
  const { rows } = await tx.query<{ name: string }>(
    `update circular_receipts c set acknowledged_at = now(), acknowledged_by = $2 from vessels v
      where v.id = c.vessel_id and c.record_id = $1 and c.vessel_id = any($3) and c.acknowledged_at is null returning v.name`,
    [recordId, viewer.who.userId, viewer.vessels ?? []]);
  return rows.map((r) => r.name);
}
