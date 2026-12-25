/** Building blocks shared by the starter forms. The forms themselves are in starter-*.ts. */
import type { FieldDef } from './fields.js';

export interface StarterForm {
  key: string;
  side: 'vessel' | 'office';
  departmentCode: string;
  category: string;
  code: string;
  title: string;
  basis: 'format' | 'required' | 'sms';
  legalReference?: string;
  fields: FieldDef[];
  filledBy: string[];
  reviewChain: string[];
}

export const OFFICERS = ['master', 'chief-officer', 'second-officer', 'third-officer', 'chief-engineer', 'second-engineer', 'third-engineer', 'eto', 'vessel-safety-officer'];
export const ALL_RANKS = [...OFFICERS, 'bosun', 'ab-os', 'oiler-wiper', 'cook-steward', 'ships-medic', 'welder', 'fitter'];

export const f = (key: string, label: string, type: FieldDef['type'], extra: Partial<FieldDef> = {}): FieldDef =>
  ({ key, label, type, required: false, ...extra }) as FieldDef;
export const req = (key: string, label: string, type: FieldDef['type'], extra: Partial<FieldDef> = {}) => f(key, label, type, { ...extra, required: true });

/** MARPOL Annex V garbage categories, as listed in the Garbage Record Book. */
export const GARBAGE_CATEGORIES = [
  'A Plastics', 'B Food wastes', 'C Domestic wastes', 'D Cooking oil', 'E Incinerator ashes', 'F Operational wastes',
  'G Animal carcass(es)', 'H Fishing gear', 'I E-waste', 'J Cargo residues (not harmful to the marine environment)',
  'K Cargo residues (harmful to the marine environment)',
];
