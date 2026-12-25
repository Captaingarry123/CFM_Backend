/**
 * Stability, ballast, dangerous goods, mooring, anchoring, bunkers, tank soundings and
 * condition readings of the ship.
 *
 * WHY the ballast water entry is a copy: the BWM Convention lets a ship keep the Ballast
 * Water Record Book electronically only with approval (MEPC.372(80)). Until then the book on
 * board is the record, and this asks if it is written. The bunker form is the ship's record of
 * the delivery; the supplier's bunker delivery note stays the document MARPOL asks for.
 *
 * Clients may change these forms, so each check runs only when its fields are there.
 */
import { badRequest } from '../../shared/errors.js';
import { f, req, type StarterForm } from './starter-helpers.js';

const STABILITY = 'stability-condition';
const BALLAST = 'ballast-water-entry';
const DANGEROUS_GOODS = 'dangerous-goods-list';
const MOORING = 'mooring-inspection';
const ANCHOR = 'anchor-log';
const BUNKER_CHECKS = 'bunker-checks';
const BUNKER = 'bunker-delivery';
const SOUNDINGS = 'tank-soundings';
const CONDITION = 'condition-readings';
/** Reviewed ashore: they do not wait on an office position that nobody holds. */
export const OPERATIONS_REVIEWED_ASHORE = [MOORING, BUNKER, CONDITION];

const base = { side: 'vessel', departmentCode: 'VSL' } as const;
const DECK = ['chief-officer', 'second-officer', 'third-officer'];
const ENGINE = ['chief-engineer', 'second-engineer', 'third-engineer'];
const FUELS = ['HFO', 'VLSFO', 'ULSFO', 'MDO / MGO', 'LNG', 'Biofuel blend', 'Other'];
const GOOD = 'Good';
const REPLACE = 'Take out of use';

export const OPERATIONS_FORMS: StarterForm[] = [
  {
    ...base, key: STABILITY, category: 'Cargo', code: 'STB', title: 'Stability condition', basis: 'sms', legalReference: '2008 IS Code; SOLAS II-1',
    fields: [
      req('condition', 'Condition', 'select', { section: '1. Condition', options: ['Departure', 'Arrival', 'During the voyage', 'Ballast exchange', 'In port'] }),
      req('port', 'Port or voyage', 'text', { section: '1. Condition' }),
      req('calculatedAt', 'Calculated on', 'datetime', { section: '1. Condition' }),
      req('displacement', 'Displacement', 'number', { section: '1. Condition', unit: 't' }),
      req('draftForward', 'Draft forward', 'number', { section: '1. Condition', unit: 'm' }),
      req('draftAft', 'Draft aft', 'number', { section: '1. Condition', unit: 'm' }),
      f('draftAllowed', 'Deepest mean draft allowed by the load line', 'number', { section: '1. Condition', unit: 'm' }),
      req('gm', 'GM, corrected for free surface', 'number', { section: '2. Limits', unit: 'm' }),
      req('gmRequired', 'Smallest GM allowed', 'number', { section: '2. Limits', unit: 'm' }),
      req('bending', 'Largest bending moment', 'number', { section: '2. Limits', unit: '% of limit' }),
      req('shear', 'Largest shear force', 'number', { section: '2. Limits', unit: '% of limit' }),
      req('otherCriteria', 'All other stability criteria of the loading instrument are met', 'yesno', { section: '2. Limits' }),
      f('tanks', 'Ballast tanks', 'table', {
        section: '3. Tanks',
        columns: [
          { key: 'tank', label: 'Tank', type: 'text' }, { key: 'quantity', label: 'Quantity (t)', type: 'number' },
          { key: 'filled', label: 'Filled (%)', type: 'number' }, { key: 'remarks', label: 'Remarks', type: 'text' },
        ],
      }),
      f('printout', 'Printout of the loading instrument', 'file', { section: '3. Tanks' }),
      f('remarks', 'Remarks', 'textarea', { section: '3. Tanks' }),
    ],
    filledBy: ['chief-officer', 'master'],
    reviewChain: ['master'],
  },
  {
    ...base, key: BALLAST, category: 'Environment', code: 'BWE', title: 'Ballast water entry (copy, not the official book)',
    basis: 'format', legalReference: 'BWM Convention, regulation B-2 and Appendix II; MEPC.369(80)',
    fields: [
      req('operation', 'Operation', 'select', {
        section: '1. Operation',
        options: ['Uptake from the sea', 'Circulation or treatment on board', 'Discharge to the sea', 'Discharge to a reception facility', 'Accidental or other exceptional uptake or discharge', 'Additional operations and remarks'],
      }),
      f('codeInBook', 'Code and item number in the book', 'text', { section: '1. Operation' }),
      req('startedAt', 'Started (UTC)', 'datetime', { section: '1. Operation' }),
      req('endedAt', 'Completed (UTC)', 'datetime', { section: '1. Operation' }),
      req('position', 'Port, or latitude and longitude', 'text', { section: '1. Operation' }),
      f('depth', 'Depth of water', 'number', { section: '1. Operation', unit: 'm' }),
      req('tanks', 'Tanks', 'table', {
        section: '2. Water',
        columns: [
          { key: 'tank', label: 'Tank', type: 'text' }, { key: 'quantity', label: 'Quantity (m3)', type: 'number' },
          { key: 'remaining', label: 'Remaining on board (m3)', type: 'number' },
        ],
      }),
      req('treated', 'Done with the ballast water management plan and system', 'yesno', { section: '2. Water' }),
      f('explanation', 'If not: why, and what was done', 'textarea', { section: '2. Water' }),
      req('bookWritten', 'Written and signed in the Ballast Water Record Book', 'yesno', { section: '3. Book', help: 'This entry does not replace the book on board.' }),
    ],
    filledBy: ['chief-officer', 'second-officer', 'third-officer', 'chief-engineer', 'second-engineer'],
    reviewChain: ['master'],
  },
  {
    ...base, key: DANGEROUS_GOODS, category: 'Cargo', code: 'DGL', title: 'Dangerous goods on board', basis: 'sms', legalReference: 'SOLAS VII/4 and VII/7-2; IMDG Code 5.4',
    fields: [
      req('port', 'Loaded at', 'text', { section: '1. Voyage' }),
      f('voyageNumber', 'Voyage number', 'text', { section: '1. Voyage' }),
      req('goods', 'Goods', 'table', {
        section: '2. Goods',
        columns: [
          { key: 'un', label: 'UN number', type: 'text' }, { key: 'name', label: 'Proper shipping name', type: 'text' },
          { key: 'hazard', label: 'Class', type: 'text' }, { key: 'group', label: 'Packing group', type: 'select', options: ['I', 'II', 'III', 'None'] },
          { key: 'quantity', label: 'Quantity (kg)', type: 'number' }, { key: 'stowage', label: 'Place on board', type: 'text' },
          { key: 'container', label: 'Container or packages', type: 'text' },
        ],
      }),
      req('checks', 'Checks', 'checklist', {
        section: '3. Checks',
        options: [
          'Dangerous goods declaration received for every item',
          'Container packing certificates received',
          'Goods allowed by the ship\'s document of compliance',
          'Stowage and segregation checked with the IMDG Code',
          'Labels, marks and placards seen, no damage or leak',
          'Emergency and medical first aid instructions at hand',
          'Fire plan and crew informed of the place on board',
        ],
      }),
      f('action', 'What was not in order, and what was done', 'textarea', { section: '3. Checks' }),
      req('emergencyContact', 'Emergency contact of the shipper', 'text', { section: '3. Checks' }),
      f('papers', 'Manifest, declarations and stowage plan', 'file', { section: '3. Checks' }),
    ],
    filledBy: ['chief-officer', 'master'],
    reviewChain: ['master'],
  },
  {
    ...base, key: MOORING, category: 'Deck', code: 'MOI', title: 'Mooring equipment inspection', basis: 'required', legalReference: 'SOLAS II-1/3-8; MSC.1/Circ.1620',
    fields: [
      req('inspectedOn', 'Date', 'date', { section: '1. Inspection' }),
      req('items', 'Lines and equipment', 'table', {
        section: '1. Inspection',
        columns: [
          { key: 'item', label: 'Line, tail, wire or winch', type: 'text' }, { key: 'certificate', label: 'Certificate number', type: 'text' },
          { key: 'place', label: 'Place', type: 'text' }, { key: 'inUseSince', label: 'In use since', type: 'date' },
          { key: 'condition', label: 'Condition', type: 'select', options: [GOOD, 'Watch', REPLACE] }, { key: 'finding', label: 'Finding', type: 'text' },
        ],
      }),
      f('action', 'What was done with items to be taken out of use', 'textarea', { section: '2. Follow-up' }),
      f('photos', 'Photos and certificates', 'file', { section: '2. Follow-up' }),
    ],
    filledBy: ['chief-officer', 'second-officer', 'bosun'],
    reviewChain: ['chief-officer', 'master', 'tech-superintendent'],
  },
  {
    ...base, key: ANCHOR, category: 'Deck', code: 'ANC', title: 'Anchoring log', basis: 'sms',
    fields: [
      req('port', 'Port or anchorage', 'text', { section: '1. Anchoring' }),
      req('anchor', 'Anchor', 'select', { section: '1. Anchoring', options: ['Port', 'Starboard', 'Both'] }),
      req('letGo', 'Let go (UTC)', 'datetime', { section: '1. Anchoring' }),
      req('position', 'Position of the anchor', 'text', { section: '1. Anchoring' }),
      req('shackles', 'Shackles', 'number', { section: '1. Anchoring', help: 'In the water or on deck, as the ship counts them' }),
      req('depth', 'Depth of water', 'number', { section: '1. Anchoring', unit: 'm' }),
      f('bottom', 'Bottom', 'text', { section: '1. Anchoring' }),
      f('swinging', 'Anchor watch circle', 'number', { section: '1. Anchoring', unit: 'nm' }),
      f('weather', 'Wind and current', 'text', { section: '1. Anchoring' }),
      f('aweigh', 'Anchor aweigh (UTC)', 'datetime', { section: '2. Heaving up', help: 'Send the log when the anchor is up' }),
      f('remarks', 'Dragging, fouling or damage', 'textarea', { section: '2. Heaving up' }),
    ],
    filledBy: DECK,
    reviewChain: ['master'],
  },
  {
    ...base, key: BUNKER_CHECKS, category: 'Engine', code: 'BKC', title: 'Checks before bunkering', basis: 'sms', legalReference: 'MARPOL Annex I, regulation 37 (SOPEP); ISM Code 7',
    fields: [
      req('port', 'Port and place', 'text', { section: '1. Plan' }),
      req('supplier', 'Supplier and barge', 'text', { section: '1. Plan' }),
      req('fuel', 'Fuel to be received', 'table', {
        section: '1. Plan',
        columns: [
          { key: 'product', label: 'Product', type: 'select', options: FUELS }, { key: 'quantity', label: 'Quantity (t)', type: 'number' },
          { key: 'tank', label: 'Tank', type: 'text' }, { key: 'filled', label: 'Filled when finished (%)', type: 'number' },
        ],
      }),
      req('maxFill', 'Highest filling allowed by the company', 'number', { section: '1. Plan', unit: '%' }),
      req('rate', 'Pumping rate agreed', 'number', { section: '1. Plan', unit: 't/h' }),
      req('stopSignal', 'Emergency stop signal agreed', 'text', { section: '1. Plan' }),
      req('checks', 'Checks', 'checklist', {
        section: '2. Checks',
        options: [
          'Bunker plan discussed with everyone who takes part',
          'Tanks sounded, valves set and checked by a second person',
          'Deck scuppers plugged and save-alls empty',
          'Oil spill equipment ready at the manifold',
          'Hose, coupling and unused connections checked',
          'Communication with the barge tested',
          'Fire equipment ready, no smoking and no hot work',
          'Mooring of the barge and safe access checked',
          'Sampling point agreed and sampler sealed',
          'Safety data sheet received',
          'Master, bridge and port informed',
        ],
      }),
    ],
    filledBy: ENGINE,
    reviewChain: ['chief-engineer', 'master'],
  },
  {
    ...base, key: BUNKER, category: 'Engine', code: 'BNK', title: 'Bunkers received', basis: 'required', legalReference: 'MARPOL Annex VI, regulations 14 and 18, and Appendix V',
    fields: [
      req('port', 'Port', 'text', { section: '1. Delivery' }),
      req('startedAt', 'Delivery started (UTC)', 'datetime', { section: '1. Delivery' }),
      req('endedAt', 'Delivery completed (UTC)', 'datetime', { section: '1. Delivery' }),
      req('supplier', 'Supplier, address and telephone', 'textarea', { section: '1. Delivery' }),
      req('noteNumber', 'Number of the bunker delivery note', 'text', { section: '2. Fuel' }),
      req('product', 'Product', 'select', { section: '2. Fuel', options: FUELS }),
      req('quantity', 'Quantity on the delivery note', 'number', { section: '2. Fuel', unit: 't' }),
      req('shipFigure', 'Quantity by the ship\'s soundings', 'number', { section: '2. Fuel', unit: 't' }),
      req('density', 'Density at 15 °C', 'number', { section: '2. Fuel', unit: 'kg/m3' }),
      req('sulphur', 'Sulphur', 'number', { section: '2. Fuel', unit: '% m/m' }),
      f('flashpoint', 'Flashpoint', 'number', { section: '2. Fuel', unit: '°C' }),
      req('tanks', 'Tanks filled', 'text', { section: '2. Fuel' }),
      req('declaration', 'The note has the signed declaration of the supplier', 'yesno', { section: '3. Papers and sample' }),
      req('sampleSeal', 'Seal number of the MARPOL sample', 'text', { section: '3. Papers and sample' }),
      req('note', 'Scan of the bunker delivery note', 'file', { section: '3. Papers and sample' }),
      f('remarks', 'Remarks, difference in quantity, letter of protest', 'textarea', { section: '3. Papers and sample' }),
    ],
    filledBy: ENGINE,
    reviewChain: ['chief-engineer', 'master', 'tech-superintendent'],
  },
  {
    ...base, key: SOUNDINGS, category: 'Engine', code: 'SND', title: 'Tank soundings and quantities on board', basis: 'sms',
    fields: [
      req('takenAt', 'Date and time', 'datetime'),
      req('tanks', 'Tanks and stocks', 'table', {
        columns: [
          { key: 'tank', label: 'Tank or stock', type: 'text' },
          { key: 'content', label: 'Content', type: 'select', options: [...FUELS.slice(0, -1), 'Lubricating oil', 'Cylinder oil', 'Fresh water', 'Sludge', 'Bilge water', 'Chemical', 'Gas', 'Other'] },
          { key: 'sounding', label: 'Sounding (m)', type: 'number' }, { key: 'quantity', label: 'Quantity', type: 'number' },
          { key: 'unit', label: 'Unit', type: 'select', options: ['t', 'm3', 'l', 'kg', 'bottles'] }, { key: 'capacity', label: 'Capacity', type: 'number' },
        ],
      }),
      f('remarks', 'Remarks', 'textarea'),
    ],
    filledBy: [...ENGINE, 'oiler-wiper'],
    reviewChain: ['chief-engineer'],
  },
  {
    ...base, key: CONDITION, category: 'Engine', code: 'CMR', title: 'Condition readings of machinery', basis: 'sms', legalReference: 'ISM Code 10',
    fields: [
      req('takenOn', 'Date', 'date'),
      req('kind', 'Kind of reading', 'select', { options: ['Vibration', 'Oil analysis', 'Temperature', 'Thermography', 'Pressure', 'Other'] }),
      req('readings', 'Readings', 'table', {
        columns: [
          { key: 'equipment', label: 'Equipment', type: 'text' }, { key: 'point', label: 'Point or property', type: 'text' },
          { key: 'value', label: 'Value', type: 'number' }, { key: 'unit', label: 'Unit', type: 'text' },
          { key: 'limit', label: 'Highest allowed', type: 'number' }, { key: 'remarks', label: 'Remarks', type: 'text' },
        ],
      }),
      f('instrument', 'Instrument or laboratory', 'text'),
      f('action', 'What is done about readings over the limit', 'textarea'),
      f('report', 'Report or pictures', 'file'),
    ],
    filledBy: [...ENGINE, 'eto'],
    reviewChain: ['chief-engineer', 'tech-superintendent'],
  },
];

type Values = Record<string, any>;
const rows = (v: unknown): Values[] => (Array.isArray(v) ? v : []);
const hasNo = (checks: unknown) => Object.values(checks ?? {}).includes('no');
const endsAfterStart = (from: string, to: string, what: string) => {
  if (Date.parse(to) <= Date.parse(from)) throw badRequest(`${what} must end after it starts`);
};
/** MARPOL Annex VI, regulation 14: above this only with an exhaust gas cleaning system. */
const SULPHUR_LIMIT = 0.5;

export function checkOperationsForm(starterKey: string | null, v: Values): void {
  switch (starterKey) {
    case STABILITY:
      if (v.gm < v.gmRequired) throw badRequest(`The GM of ${v.gm} m is less than the ${v.gmRequired} m allowed`);
      if (Math.abs(v.bending) > 100 || Math.abs(v.shear) > 100) throw badRequest('The bending moment or shear force is over the limit');
      if (v.otherCriteria === false) throw badRequest('Correct the condition first: not all stability criteria are met');
      if ((v.draftForward + v.draftAft) / 2 > v.draftAllowed) throw badRequest('The mean draft is deeper than the load line allows');
      if (rows(v.tanks).some((r) => r.filled < 0 || r.filled > 100)) throw badRequest('A tank is filled between 0 and 100 %');
      return;
    case BALLAST:
      endsAfterStart(v.startedAt, v.endedAt, 'The operation');
      if (rows(v.tanks).some((r) => !r.tank || !(r.quantity >= 0))) throw badRequest('Give every tank a name and a quantity');
      if (v.treated === false && !v.explanation) throw badRequest('Write why the plan or the system was not used, and what was done');
      return;
    case DANGEROUS_GOODS:
      rows(v.goods).forEach((r, i) => {
        if (!/^(UN\s?)?\d{4}$/i.test(r.un ?? '')) throw badRequest(`Item ${i + 1}: a UN number has four digits`);
        if (!r.name || !r.hazard || !(r.quantity > 0) || !r.stowage) throw badRequest(`Item ${i + 1}: give the proper shipping name, the class, the quantity and the place on board`);
      });
      if (hasNo(v.checks) && !v.action) throw badRequest('Write what was not in order and what was done');
      return;
    case MOORING:
      if (rows(v.items).some((r) => !r.item || !r.condition)) throw badRequest('Give every line or piece of equipment a name and a condition');
      if (rows(v.items).some((r) => r.condition !== GOOD && !r.finding)) throw badRequest('Write the finding for everything that is not good');
      if (rows(v.items).some((r) => r.condition === REPLACE) && !v.action) throw badRequest('Write what was done with the items to be taken out of use');
      return;
    case ANCHOR:
      if (v.shackles <= 0 || v.depth <= 0) throw badRequest('Shackles and depth must be above zero');
      if (v.aweigh) endsAfterStart(v.letGo, v.aweigh, 'Anchoring');
      return;
    case BUNKER_CHECKS:
      if (hasNo(v.checks)) throw badRequest('Bunkering cannot start before every check is in order');
      for (const r of rows(v.fuel)) {
        if (!r.product || !(r.quantity > 0) || !r.tank || !(r.filled > 0)) throw badRequest('Give every line a product, a quantity, a tank and how full the tank will be');
        if (r.filled > v.maxFill) throw badRequest(`${r.tank} would be ${r.filled} % full, and ${v.maxFill} % is allowed`);
      }
      return;
    case BUNKER:
      endsAfterStart(v.startedAt, v.endedAt, 'The delivery');
      if (v.quantity <= 0 || v.shipFigure < 0 || v.sulphur < 0 || v.density <= 0) throw badRequest('Quantities, density and sulphur cannot be below zero');
      if ((v.sulphur > SULPHUR_LIMIT || v.declaration === false) && !v.remarks) {
        throw badRequest(`Explain in the remarks sulphur above ${SULPHUR_LIMIT} % or a missing declaration of the supplier`);
      }
      return;
    case SOUNDINGS:
      for (const r of rows(v.tanks)) {
        if (!r.tank || !r.content || !(r.quantity >= 0) || !r.unit) throw badRequest('Give every tank or stock a name, a content, a quantity and a unit');
        if (r.quantity > r.capacity) throw badRequest(`${r.tank}: the quantity is more than the tank holds`);
      }
      return;
    case CONDITION:
      if (rows(v.readings).some((r) => !r.equipment || typeof r.value !== 'number')) throw badRequest('Give every reading an equipment and a value');
      if (rows(v.readings).some((r) => r.value > r.limit) && !v.action) throw badRequest('A reading is over its limit: write what is done about it');
  }
}
