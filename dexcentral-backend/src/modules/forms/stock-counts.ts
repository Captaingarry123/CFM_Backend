/**
 * What is in the stores of the ship: one list for each store, sent when it was counted.
 *
 * WHY a count and not a stock ledger: nobody books out a tin of paint at two in the night, so
 * a ledger is wrong within a week. The last count is a fact with a name and a date. A new count
 * starts from the last one, so only what changed is typed.
 *
 * The list is a table of at most 200 lines (fields.ts), enough for critical and main spares but
 * not for a full spare parts system.
 */
import { badRequest } from '../../shared/errors.js';
import { f, req, type StarterForm } from './starter-helpers.js';

interface Store { key: string; code: string; title: string; help: string; bestBefore?: boolean; ofEquipment?: boolean; filledBy: string[]; reviewChain: string[] }

const STORES: Store[] = [
  { key: 'stock-deck', code: 'STD', title: 'Stock count, deck stores', help: 'Paint, ropes, tools, cleaning and safety stores', filledBy: ['chief-officer', 'bosun'], reviewChain: ['chief-officer'] },
  { key: 'stock-engine', code: 'STE', title: 'Stock count, engine stores', help: 'Consumables, chemicals, gases and tools', filledBy: ['second-engineer', 'third-engineer', 'fitter'], reviewChain: ['chief-engineer'] },
  { key: 'stock-spares', code: 'STS', title: 'Stock count, engine spare parts', ofEquipment: true, help: 'Critical spares first. Up to 200 lines.', filledBy: ['second-engineer', 'third-engineer'], reviewChain: ['chief-engineer'] },
  { key: 'stock-electrical', code: 'STL', title: 'Stock count, electrical spare parts', ofEquipment: true, help: 'Critical spares first. Up to 200 lines.', filledBy: ['eto', 'second-engineer'], reviewChain: ['chief-engineer'] },
  { key: 'stock-provisions', code: 'STP', title: 'Stock count, provisions', help: 'Food and drinking water', bestBefore: true, filledBy: ['cook-steward'], reviewChain: ['master'] },
  { key: 'stock-medicines', code: 'STM', title: 'Stock count, medicines and medical equipment', help: 'Controlled drugs also stay in their own register, signed by the Master', bestBefore: true, filledBy: ['second-officer', 'chief-officer', 'ships-medic'], reviewChain: ['master'] },
];
export const STOCK = STORES.map((s) => s.key);

export const STOCK_FORMS: StarterForm[] = STORES.map(({ help, bestBefore, ofEquipment, ...s }) => ({
  ...s, side: 'vessel', departmentCode: 'VSL', category: 'Stores', basis: 'sms',
  fields: [
    // The same key as on the lists the ship posts, because the newest count is the one that counts.
    req('validFrom', 'Counted on', 'date'),
    req('items', 'Items', 'table', {
      help,
      columns: [
        { key: 'item', label: 'Item', type: 'text' }, ...(ofEquipment ? [{ key: 'equipment', label: 'For equipment (SFI code or name)', type: 'text' as const }] : []),
        ...(s.key === 'stock-medicines' ? [{ key: 'kind', label: 'Kind', type: 'select' as const, options: ['Medicine', 'Consumable'] }] : []),
        { key: 'partNumber', label: 'Part or code no.', type: 'text' }, { key: 'place', label: 'Place', type: 'text' },
        { key: 'onBoard', label: 'On board', type: 'number' }, { key: 'unit', label: 'Unit', type: 'select', options: ['pcs', 'set', 'kg', 'l', 'm', 'box', 'pack', 'bottle'] },
        { key: 'minimum', label: 'Minimum', type: 'number' },
        ...(bestBefore ? [{ key: 'bestBefore', label: 'Use before', type: 'date' as const }] : []),
      ],
    }),
    f('remarks', 'Remarks, losses and damage', 'textarea'),
  ],
}));

type Row = Record<string, any>;

export function checkStockCount(starterKey: string | null, values: Record<string, any>): void {
  if (!STOCK.includes(starterKey ?? '') || !Array.isArray(values.items)) return;
  const seen = new Set<string>();
  values.items.forEach((r: Row, i: number) => {
    if (!r.item || !(r.onBoard >= 0) || !r.unit) throw badRequest(`Line ${i + 1}: give the item, the quantity on board and the unit`);
    if (r.minimum < 0) throw badRequest(`${r.item}: the minimum cannot be below zero`);
    // The same medicine with two dates, or the same part in two places, is two lines.
    const line = [r.item, r.partNumber, r.place, r.bestBefore].map((x) => String(x ?? '').trim().toLowerCase()).join('|');
    if (seen.has(line)) throw badRequest(`${r.item} is on the list twice`);
    seen.add(line);
  });
}
