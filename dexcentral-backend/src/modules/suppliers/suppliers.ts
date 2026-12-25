/**
 * What other modules need from the supplier list: the entry behind an id, whether
 * it may be used, and the effect of a finished screening. Routes: suppliers.routes.ts.
 */
import type { Tx } from '../../db/pool.js';
import { badRequest, HttpError } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { recordAudit } from '../audit/audit.service.js';
import { countryName, nameKey } from './names.js';

export interface Supplier {
  id: string; name: string; name_key: string; country: string; supplies: string | null; registration_no: string | null;
  contact_name: string | null; email: string | null; phone: string | null;
  status: 'new' | 'clear' | 'suspended' | 'blacklisted'; next_screening: string | null; merged_into: string | null;
}
export const COLUMNS = `s.id, s.name, s.name_key, s.country, s.supplies, s.registration_no, s.contact_name, s.email, s.phone, s.status,
  to_char(s.next_screening, 'YYYY-MM-DD') as next_screening, s.merged_into`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The entry that counts for an id: a merged one leads to the one that stayed. */
export async function supplierOf(tx: Tx, id: unknown, lock = false): Promise<Supplier | null> {
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  const { rows } = await tx.query<Supplier>(
    `select ${COLUMNS} from suppliers s where s.id = (select coalesce(merged_into, id) from suppliers where id = $1)${lock ? ' for update' : ''}`, [id]);
  return rows[0] ?? null;
}

export const isBlocked = (s: Supplier) => s.status === 'suspended' || s.status === 'blacklisted';
const today = () => new Date().toISOString().slice(0, 10);
/** The status in words, for people who decide on something with this supplier. */
export function statusText(s: Supplier): string {
  if (s.status === 'new') return 'Not screened yet';
  if (isBlocked(s)) return s.status === 'suspended' ? 'Suspended' : 'Blacklisted';
  return s.next_screening && s.next_screening < today() ? 'Screening overdue' : 'Screened';
}

/** For a new request: the supplier's current name is kept with it. A blocked supplier cannot be used. */
export async function withSupplier(tx: Tx, data: Record<string, any>): Promise<Record<string, any>> {
  if (data.supplierId === null) return data;
  const s = await supplierOf(tx, data.supplierId);
  if (!s) throw badRequest('Choose a supplier from the list');
  if (isBlocked(s)) throw badRequest(`${s.name} is ${s.status} by Risk & Compliance and cannot be used`);
  return { ...data, supplierId: s.id, supplier: s.name };
}
/** Before an approval: the supplier may have been blocked since the request was sent. */
export async function assertUsable(tx: Tx, supplierId: unknown): Promise<void> {
  const s = await supplierOf(tx, supplierId);
  if (s && isBlocked(s)) throw new HttpError(409, `${s.name} is now ${s.status} by Risk & Compliance, so this cannot be approved`, 'supplier_blocked');
}

export async function openScreening(tx: Tx, supplierId: string): Promise<{ id: string; ref: string; step: string } | null> {
  const { rows } = await tx.query(
    `select id, ref, step from workflow_records where workflow = 'SCR' and status = 'open' and data->>'partyRef' = $1 limit 1`, [supplierId]);
  return rows[0] ?? null;
}

/**
 * A screening of a supplier on the list always carries the list's own name and
 * country. Otherwise a harmless name could be screened on behalf of another entry.
 */
export async function linkScreening(tx: Tx, data: Record<string, any>): Promise<Record<string, any>> {
  let s = await supplierOf(tx, data.partyRef, true);
  if (!s && !data.partyRef) {
    const { rows } = await tx.query<{ id: string; country: string }>(
      'select id, country from suppliers where name_key = $1 and merged_into is null', [nameKey(data.partyName)]);
    const typed = String(data.country ?? '').trim().toLowerCase();
    const same = typed ? rows.filter((r) => r.country.toLowerCase() === typed || countryName(r.country)?.toLowerCase() === typed) : rows;
    if (same.length === 1) s = await supplierOf(tx, same[0]!.id, true);
  }
  if (!s) return data;
  const open = await openScreening(tx, s.id);
  if (open) throw new HttpError(409, `${s.name} is already being screened: ${open.ref}`, 'conflict');
  return { ...data, partyRef: s.id, partyName: s.name, country: countryName(s.country) ?? s.country };
}

const YEAR = 365 * 86_400_000;
/** Called after each step of a screening. The decision counts at once, not only when the record is closed. */
export async function applyScreening(tx: Tx, who: RequestIdentity, ref: string, action: string, data: Record<string, any>): Promise<void> {
  const s = await supplierOf(tx, data.partyRef, true);
  if (!s) return;
  if (action === 'clear' && isBlocked(s)) {
    throw badRequest(`${s.name} is ${s.status}. Only the Risk & Compliance Manager can lift that: send it on as a possible match`);
  }
  const status: string | undefined = action === 'clear' ? 'clear' : data.decision;
  if (!status || !['clear', 'false_positive', 'suspend', 'blacklist', 'updated'].includes(action)) return;
  const next = status === 'clear' ? data.nextScreening ?? new Date(Date.now() + YEAR).toISOString().slice(0, 10) : null;
  if (s.status === status && s.next_screening === next) return;
  await tx.query('update suppliers set status = $2, next_screening = $3, updated_by = $4, updated_at = now() where id = $1', [s.id, status, next, who.userId]);
  await recordAudit(tx, who, {
    entityType: 'supplier', entityId: s.id, entityRef: s.name, action: 'screened', reason: data.decisionReason ? `${ref}: ${data.decisionReason}` : ref,
    before: { status: s.status, nextScreening: s.next_screening }, after: { status, nextScreening: next },
  });
}
