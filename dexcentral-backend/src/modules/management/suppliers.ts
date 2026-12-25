/**
 * Supplier names on spending requests. There is no supplier register yet, so a
 * name is typed; the form offers the names the company already used, and names are
 * compared without capitals, accents, punctuation and the legal form, so that
 * "Wärtsilä B.V." and "WARTSILA BV" count as one supplier.
 */
import type { Tx } from '../../db/pool.js';

const LEGAL_FORMS = new Set(['ab', 'aps', 'as', 'bv', 'co', 'company', 'corp', 'corporation', 'dmcc', 'fzco', 'fze', 'gmbh', 'inc', 'incorporated', 'kg',
  'limited', 'llc', 'llp', 'ltd', 'nv', 'oy', 'plc', 'private', 'pte', 'pty', 'pvt', 'sa', 'spa', 'srl']);

/** The name to compare by, or null when no supplier is given. */
export function supplierKey(name: string | null | undefined): string | null {
  const words = (name ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[.'’]|(?<=\b\p{L})\/(?=\p{L}\b)/gu, '') // "B.V." and "A/S" are one word
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return null;
  const all = words.join(' ');
  while (words.length > 1 && LEGAL_FORMS.has(words.at(-1)!)) words.pop();
  return words.join(' ') || all;
}

const SHOWN = 8;
/** Supplier names used in this company's requests, the latest spelling of each, latest first. */
export async function knownSuppliers(tx: Tx, search: string): Promise<string[]> {
  const { rows } = await tx.query<{ name: string }>(
    `select data->>'supplier' as name from workflow_records
      where workflow = 'MAR' and data->>'supplier' is not null
      group by 1 order by max(created_at) desc`);
  const wanted = supplierKey(search);
  if (!wanted) return [];
  const found = new Map<string, string>();
  for (const { name } of rows) {
    const key = supplierKey(name);
    if (key?.includes(wanted) && !found.has(key)) found.set(key, name);
    if (found.size === SHOWN) break;
  }
  return [...found.values()];
}
