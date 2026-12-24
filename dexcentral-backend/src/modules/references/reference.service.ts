/**
 * Human-readable reference numbers, e.g.
 *   shore:  CRW-SON-27-000877   (department, type, year, number)
 *   vessel: NORD-CE-PMS-27-0153 (vessel code, rank, type, year, number)
 * See the plan, "Transaction reference numbers". The internal id of a record is
 * always its UUID; the reference is for people, printouts and search.
 *
 * The counter row is locked by the UPDATE until the transaction ends, so two
 * requests can never get the same number, and a rolled-back transaction gives
 * its number back.
 */
import type { Tx } from '../../db/pool.js';
import { badRequest } from '../../shared/errors.js';

const CODE = /^[A-Z0-9]{2,4}$/;

export interface ShoreRef { kind: 'shore'; department: string; type: string }
export interface VesselRef { kind: 'vessel'; vesselCode: string; rank: string; type: string }

export async function nextReference(tx: Tx, clientId: string, ref: ShoreRef | VesselRef, at: Date = new Date()): Promise<string> {
  const parts = ref.kind === 'shore' ? [ref.department, ref.type] : [ref.vesselCode, ref.rank, ref.type];
  for (const p of parts) if (!CODE.test(p)) throw badRequest(`Invalid reference part: ${p}`);
  const scope = ref.kind === 'shore' ? ref.department : `${ref.vesselCode}-${ref.rank}`;
  const year = at.getUTCFullYear();
  const { rows } = await tx.query<{ last_value: string }>(
    `insert into reference_counters (client_id, scope, type_code, year, last_value)
     values ($1, $2, $3, $4, 1)
     on conflict (client_id, scope, type_code, year)
     do update set last_value = reference_counters.last_value + 1
     returning last_value`,
    [clientId, scope, ref.type, year],
  );
  const n = Number(rows[0]!.last_value);
  const yy = String(year % 100).padStart(2, '0');
  const width = ref.kind === 'shore' ? 6 : 4;
  return [...parts, yy, String(n).padStart(width, '0')].join('-');
}
