/** All DexCentral portal roles for Product Preview uploads. Keep in sync with frontend constants. */

const PRODUCT_PREVIEW_TIERS = [
  {
    id: 'hr',
    ranks: [
      'MD Director',
      'Fleet Director',
      'HR Director',
      'Crewing Manager',
      'Crewing Superintendent',
      'Senior Crewing Officer',
      'Crewing Officer',
      'Crewing Coordinator',
    ],
  },
  {
    id: 'vessel',
    ranks: [
      'Master',
      'Chief Officer',
      'Chief Engineer',
      'Second Engineer',
      '2nd Officer',
      '3rd Engineer',
      '3rd Officer',
      'ETO',
      'Bosun',
      'Oiler / Wiper',
      'AB / OS',
      'Chief Cook',
    ],
  },
  {
    id: 'ops',
    ranks: [
      'Tech Director',
      'Ops Manager',
      'Tech Superintendent',
      'Port Captain',
      'Port Engineer',
      'Assist Technical Manager',
      'Marine Superintendent',
    ],
  },
  {
    id: 'finance',
    ranks: [
      'Finance Director',
      'Accounts Payable Manager',
      'DA Officer',
      'Payroll Manager',
      'Auditor (Read-Only)',
    ],
  },
  {
    id: 'qhse',
    ranks: [
      'DPA',
      'Fleet Safety Officer',
      'QHSE Manager',
      'PSC Coordinator',
      'Environmental Officer',
    ],
  },
  {
    id: 'warehouse',
    ranks: [
      'Warehouse Manager',
      'Store Keeper',
      'Inventory Controller',
      'Dispatch Coordinator',
    ],
  },
  {
    id: 'purchasing',
    ranks: [
      'Purchasing Manager',
      'Senior Buyer',
      'Buyer',
      'Approval Authority',
      'Vendor Manager',
    ],
  },
  {
    id: 'partners',
    ranks: ['Manning Agent', 'Port Agent', 'Seafarer'],
  },
];

const ALL_PRODUCT_PREVIEW_RANKS = PRODUCT_PREVIEW_TIERS.flatMap((tier) => tier.ranks);

/** Always open to the public — no preview password required. */
const PUBLIC_PRODUCT_PREVIEW_RANKS = [
  'Crewing Officer',
  'DPA',
  'Ops Manager',
  'Chief Engineer',
];

/** Legacy crew-rank labels from the first Product Preview release. */
const LEGACY_RANK_ALIASES = {
  '2nd Engineer': 'Second Engineer',
  'AB/OS': 'AB / OS',
  'Oiler/Wiper': 'Oiler / Wiper',
  'Cook/Steward': 'Chief Cook',
};

const isValidProductPreviewRank = (rank) => {
  const value = String(rank || '').trim();
  return ALL_PRODUCT_PREVIEW_RANKS.includes(value) || Object.prototype.hasOwnProperty.call(LEGACY_RANK_ALIASES, value);
};

const resolveProductPreviewRank = (rank) => {
  const value = String(rank || '').trim();
  if (ALL_PRODUCT_PREVIEW_RANKS.includes(value)) return value;
  if (LEGACY_RANK_ALIASES[value]) return LEGACY_RANK_ALIASES[value];
  return value;
};

const isPublicPreviewRank = (rank) =>
  PUBLIC_PRODUCT_PREVIEW_RANKS.includes(resolveProductPreviewRank(rank));

const rankLookupKeys = (rank) => {
  const canonical = resolveProductPreviewRank(rank);
  const keys = new Set([canonical]);
  Object.entries(LEGACY_RANK_ALIASES).forEach(([legacy, mapped]) => {
    if (mapped === canonical) keys.add(legacy);
  });
  if (String(rank || '').trim()) keys.add(String(rank).trim());
  return [...keys];
};

module.exports = {
  PRODUCT_PREVIEW_TIERS,
  ALL_PRODUCT_PREVIEW_RANKS,
  PUBLIC_PRODUCT_PREVIEW_RANKS,
  LEGACY_RANK_ALIASES,
  isValidProductPreviewRank,
  isPublicPreviewRank,
  resolveProductPreviewRank,
  rankLookupKeys,
};
