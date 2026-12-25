/**
 * Lists of equipment that is checked from time to time: bridge, radio, sick bay, engine room,
 * electrical, workshop, and the instruments that must be calibrated.
 *
 * WHY one form for each group: every check starts from the last one, so the whole list is looked
 * at and the newest check says what works now. A defect that needs a repair is still sent as a
 * defect report; this list does not order spare parts.
 *
 * Clients may change these forms, so each check runs only when its fields are there.
 */
import { badRequest } from '../../shared/errors.js';
import { f, req, type StarterForm } from './starter-helpers.js';

const DECK = ['chief-officer', 'second-officer', 'third-officer'];
const ENGINE = ['chief-engineer', 'second-engineer', 'third-engineer'];
const ELECTRICAL = ['eto', 'chief-engineer', 'second-engineer'];
const IN_ORDER = 'In order';

const bridge = { category: 'Bridge', reviewChain: ['master'] };
const engine = { category: 'Engine', reviewChain: ['chief-engineer'] };
const electrical = { category: 'Electrical', reviewChain: ['chief-engineer'], filledBy: ELECTRICAL };

interface Group { key: string; code: string; title: string; legalReference?: string; help: string; category: string; filledBy: string[]; reviewChain: string[]; numbered?: boolean }
const GROUPS: Group[] = [
  { ...bridge, key: 'equipment-navigation', code: 'EQN', title: 'Equipment check, navigation', legalReference: 'SOLAS V/16 and V/19', help: 'ECDIS, radars, positioning receivers, compasses, echo sounder, speed log, AIS, VDR', filledBy: [...DECK, 'eto'] },
  { ...bridge, key: 'equipment-bridge', code: 'EQB', title: 'Equipment check, bridge and signals', legalReference: 'SOLAS V/16, V/19 and V/26; COLREG', help: 'Steering, autopilot, bridge alarm, lights, whistle, searchlight, flags, distress signals', filledBy: DECK },
  { ...bridge, key: 'equipment-radio', code: 'EQR', title: 'Equipment check, radio', legalReference: 'SOLAS IV/15 and IV/17', help: 'VHF, MF/HF, satellite, NAVTEX, EPIRB, SART, portable radios, batteries. The radio log on board stays the official record.', filledBy: [...DECK, 'eto'] },
  { ...bridge, key: 'equipment-medical', code: 'EQM', title: 'Equipment check, medical', legalReference: 'MLC 2006, Standard A4.1', help: 'Defibrillator, oxygen, stretchers, resuscitator, instruments', filledBy: [...DECK, 'ships-medic'] },
  { ...engine, key: 'equipment-auxiliary', code: 'EQA', title: 'Equipment check, auxiliary machinery', legalReference: 'ISM Code 10', help: 'Generators, boilers, purifiers, compressors, pumps, fresh water generator, steering gear, oily water separator', filledBy: ENGINE },
  { ...engine, key: 'equipment-workshop', code: 'EQW', title: 'Equipment check, workshops and tools', legalReference: 'ISM Code 10', help: 'Lathe, drill, grinder, welding and gas sets, press, lifting gear, insulated tools and gloves', filledBy: [...ENGINE, 'eto', 'fitter', 'welder'] },
  { ...electrical, key: 'equipment-switchboards', code: 'EQS', title: 'Equipment check, switchboards', legalReference: 'ISM Code 10', help: 'Breakers, protection settings, trips tried, earth fault monitoring, main and emergency switchboard' },
  { ...electrical, key: 'equipment-batteries', code: 'EQU', title: 'Equipment check, batteries and UPS', legalReference: 'ISM Code 10', help: 'Voltage, electrolyte or capacity in the finding. Give the date when the battery must be replaced.' },
  { ...electrical, key: 'equipment-lighting', code: 'EQL', title: 'Equipment check, lighting', legalReference: 'COLREG; SOLAS II-1/43', help: 'Navigation lights with their alarm and spare lamps, emergency, embarkation and general lighting' },
  { ...electrical, key: 'equipment-automation', code: 'EQC', title: 'Equipment check, alarms and automation', legalReference: 'SOLAS II-1/51; ISM Code 10', help: 'Alarm system, sensors, controllers and their backups. List every alarm that is switched off or bypassed as not in order.' },
  { ...electrical, key: 'equipment-it', code: 'EQI', title: 'Equipment check, IT, cameras and cyber security', legalReference: 'MSC.428(98); ISM Code 1.2', help: 'Network, firewall, antivirus, updates, backups, cameras, access control, crew internet. Do not write passwords or network addresses here.' },
  { ...engine, key: 'calibration-register', code: 'CAL', title: 'Calibration of instruments', legalReference: 'ISM Code 10', help: 'Every instrument that needs a calibration, with the date until which it is valid', filledBy: [...ENGINE, 'eto', 'chief-officer'], numbered: true },
];
/** Whoever fills these in reads the ones before, also those of the person they relieved. */
export const EQUIPMENT_CHECKS = GROUPS.map((g) => g.key);

export const EQUIPMENT_FORMS: StarterForm[] = GROUPS.map(({ help, numbered, ...g }) => ({
  ...g, side: 'vessel', departmentCode: 'VSL', basis: 'sms',
  fields: [
    // The same key as on the lists the ship posts, because the newest check is the one that counts.
    req('validFrom', 'Checked on', 'date'),
    req('items', numbered ? 'Instruments' : 'Equipment', 'table', {
      help,
      columns: [
        { key: 'equipment', label: numbered ? 'Instrument' : 'Equipment', type: 'text' },
        ...(numbered ? [{ key: 'certificate', label: 'Serial and certificate number', type: 'text' as const }] : []),
        { key: 'place', label: 'Place', type: 'text' },
        { key: 'state', label: 'State', type: 'select', options: [IN_ORDER, 'Works with a defect', 'Out of order'] },
        { key: 'validUntil', label: numbered ? 'Calibration valid until' : 'Battery, service or expiry date', type: 'date' }, { key: 'finding', label: 'Finding and action', type: 'text' },
      ],
    }),
    f('remarks', 'Remarks', 'textarea'),
  ],
}));

export function checkEquipment(starterKey: string | null, v: Record<string, any>): void {
  if (!EQUIPMENT_CHECKS.includes(starterKey ?? '') || !Array.isArray(v.items)) return;
  v.items.forEach((r: Record<string, any>, i: number) => {
    if (!r.equipment || !r.state) throw badRequest(`Line ${i + 1}: give the equipment and its state`);
    if (r.state !== IN_ORDER && !r.finding) throw badRequest(`${r.equipment}: write the finding and what is done`);
    if (r.validUntil < v.validFrom && !r.finding) throw badRequest(`${r.equipment}: the date has passed, write what is done`);
  });
}
