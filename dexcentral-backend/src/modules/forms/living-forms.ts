/**
 * Life on board: the menu and meals, cabins, inspections of the accommodation, welfare, the
 * documents of the crew, and the work plan of the day.
 *
 * WHY the crew list is not here: Crewing signs people on and off, so who is on board is already
 * known (GET /api/v2/crew/on-board). A second list typed on the ship would differ from it.
 *
 * WHY menus, work plans and the welfare fund are open to everyone on board: they are posted for
 * the crew, and the fund is the crew's own money. A welfare request is private to its author
 * and the Master.
 *
 * Clients may change these forms, so each check runs only when its fields are there.
 */
import { badRequest } from '../../shared/errors.js';
import { ALL_RANKS, f, req, type StarterForm } from './starter-helpers.js';

const MENU = 'weekly-menu';
const MEALS = 'meal-log';
const CABINS = 'cabin-list';
const ACCOMMODATION = 'accommodation-inspection';
const WELFARE = 'welfare-record';
const FUND = 'welfare-fund';
export const WELFARE_REQUEST = 'welfare-request';
const CREW_DOCUMENTS = 'crew-documents';
const WORK_PLANS = ['work-plan-deck', 'work-plan-engine', 'work-plan-galley'];
/** Posted for the crew. */
export const LIVING_POSTED = [MENU, WELFARE, FUND, ...WORK_PLANS];
/** Whoever fills these in reads the ones before theirs. */
export const LIVING_SHARED = [MEALS, CABINS, ACCOMMODATION, CREW_DOCUMENTS];
export const LIVING_REVIEWED_ASHORE = [CREW_DOCUMENTS];

const MENU_DAYS = 7;
const MS_PER_DAY = 86_400_000;

const ship = { side: 'vessel', departmentCode: 'VSL', basis: 'sms' } as const;
const catering = { ...ship, category: 'Catering' } as const;
const crew = { ...ship, category: 'Crew' } as const;

const workPlan = (key: string, code: string, title: string, filledBy: string[]): StarterForm => ({
  ...crew, key, code, title, legalReference: 'ISM Code 7',
  fields: [
    // The same key as on the lists the ship posts, because the newest one is shown.
    req('validFrom', 'Day', 'date'),
    req('jobs', 'Jobs', 'table', {
      help: 'One row for each person or team. A job that needs a permit starts only after the Master approved the permit.',
      columns: [
        { key: 'who', label: 'Who', type: 'text' }, { key: 'job', label: 'Job', type: 'text' }, { key: 'place', label: 'Place', type: 'text' },
        { key: 'from', label: 'From', type: 'time' }, { key: 'to', label: 'To', type: 'time' },
        { key: 'permit', label: 'Permit needed', type: 'select', options: ['No', 'Yes'] },
        { key: 'protection', label: 'Protective equipment and precautions', type: 'text' },
      ],
    }),
    f('remarks', 'For everyone', 'textarea'),
  ],
  filledBy,
  reviewChain: [], // it is posted at once: the work does not wait for a click
});

export const LIVING_FORMS: StarterForm[] = [
  {
    ...catering, key: MENU, code: 'MNU', title: 'Weekly menu', legalReference: 'MLC 2006, Standard A3.2',
    fields: [
      req('validFrom', 'First day', 'date'),
      req('persons', 'People to feed', 'number'),
      f('diets', 'Religious, cultural and medical diets, and allergies', 'textarea', { help: 'How many people and what they need. No names, because everyone on board reads the menu.' }),
      req('days', 'Menu', 'table', {
        help: 'One row for each day, 7 at most',
        columns: [
          { key: 'date', label: 'Date', type: 'date' }, { key: 'breakfast', label: 'Breakfast', type: 'text' }, { key: 'lunch', label: 'Lunch', type: 'text' },
          { key: 'dinner', label: 'Dinner', type: 'text' }, { key: 'night', label: 'Night snack', type: 'text' }, { key: 'allergens', label: 'Allergens', type: 'text' },
        ],
      }),
      f('remarks', 'Remarks', 'textarea'),
    ],
    filledBy: ['cook-steward'],
    reviewChain: ['master'],
  },
  {
    ...catering, key: MEALS, code: 'MLL', title: 'Meals served', legalReference: 'MLC 2006, Standard A3.2',
    fields: [
      req('date', 'Date', 'date'),
      req('meals', 'Meals', 'table', {
        columns: [
          { key: 'meal', label: 'Meal', type: 'select', options: ['Breakfast', 'Lunch', 'Dinner', 'Night snack'] },
          { key: 'served', label: 'People served', type: 'number' }, { key: 'menu', label: 'What was served', type: 'text' },
          { key: 'leftover', label: 'Left over (kg)', type: 'number' }, { key: 'remarks', label: 'Remarks', type: 'text' },
        ],
      }),
      f('remarks', 'Comments from the crew, and changes to the menu', 'textarea'),
    ],
    filledBy: ['cook-steward'],
    reviewChain: [],
  },
  {
    ...crew, key: CABINS, code: 'CAB', title: 'Cabin list', legalReference: 'MLC 2006, Standard A3.1',
    fields: [
      req('validFrom', 'Valid from', 'date'),
      req('cabins', 'Cabins', 'table', {
        help: 'One row for each berth. Leave the name empty when it is free.',
        columns: [
          { key: 'cabin', label: 'Cabin', type: 'text' }, { key: 'deck', label: 'Deck', type: 'text' }, { key: 'name', label: 'Name', type: 'text' },
          { key: 'rank', label: 'Rank', type: 'text' },
          { key: 'state', label: 'State', type: 'select', options: ['In order', 'Needs repair', 'Out of use'] },
          { key: 'remarks', label: 'Remarks', type: 'text' },
        ],
      }),
      f('changes', 'What changed, and why', 'textarea'),
    ],
    filledBy: ['chief-officer', 'second-officer', 'master'],
    reviewChain: ['master'],
  },
  {
    ...crew, key: ACCOMMODATION, code: 'ACI', title: 'Inspection of the accommodation, food and water', basis: 'required',
    legalReference: 'MLC 2006, Standard A3.1, paragraph 18, and Standard A3.2, paragraph 7',
    fields: [
      req('date', 'Date', 'date'),
      req('inspectors', 'Who made the inspection', 'text', { help: 'The Master, or officers the Master has sent' }),
      req('checks', 'Clean, habitable and in good repair', 'checklist', {
        options: [
          'Cabins and bedding', 'Mess rooms and recreation rooms', 'Toilets, showers and laundry', 'Hospital', 'Lighting, heating and ventilation',
          'Hot and cold water', 'Alleyways, stairs and escape routes', 'Supplies of food and drinking water', 'Store rooms and refrigerated rooms', 'Galley and its equipment',
        ],
      }),
      f('findings', 'Findings, and what is done about them', 'textarea'),
    ],
    filledBy: ['master', 'chief-officer', 'second-officer', 'chief-engineer'],
    reviewChain: ['master'],
  },
  {
    ...crew, key: WELFARE, code: 'WEL', title: 'Welfare and recreation', legalReference: 'MLC 2006, Standard A3.1, paragraph 17',
    fields: [
      req('date', 'Date', 'date'),
      req('activity', 'Activity, or facility on board', 'text', { help: 'Such as a barbecue, a visit to a seafarers’ centre, the gym or the internet' }),
      req('description', 'What was done, or the state of the facility', 'textarea'),
      f('participants', 'How many took part', 'number'),
      f('needed', 'What is needed', 'textarea'),
    ],
    filledBy: ['master', 'chief-officer', 'cook-steward', 'ships-medic', 'vessel-safety-officer'],
    reviewChain: ['master'],
  },
  {
    ...crew, key: FUND, code: 'WFD', title: 'Statement of the welfare fund',
    fields: [
      req('validFrom', 'Date of the statement', 'date'),
      req('currency', 'Currency', 'text', { help: 'Three letters, such as USD' }),
      req('opening', 'Balance of the last statement', 'number'),
      f('movements', 'Money in and out since then', 'table', {
        columns: [
          { key: 'date', label: 'Date', type: 'date' }, { key: 'what', label: 'What for', type: 'text' },
          { key: 'in', label: 'In', type: 'number' }, { key: 'out', label: 'Out', type: 'number' }, { key: 'receipt', label: 'Receipt', type: 'text' },
        ],
      }),
      req('closing', 'Balance now, as counted', 'number'),
      f('receipts', 'Receipts', 'file'),
    ],
    filledBy: ['chief-officer', 'second-officer', 'master'],
    reviewChain: ['master'],
  },
  {
    ...crew, key: WELFARE_REQUEST, code: 'WRQ', title: 'Welfare request',
    fields: [
      req('subject', 'What do you ask for', 'text'),
      req('details', 'Why, and when it is needed', 'textarea', { help: 'Only you and the Master read this. For a complaint, use the complaint form.' }),
    ],
    filledBy: ALL_RANKS,
    reviewChain: ['master'],
  },
  {
    ...crew, key: CREW_DOCUMENTS, code: 'CDO', title: 'Crew certificates and documents', basis: 'required', legalReference: 'STCW Regulation I/2 and I/9; MLC 2006, Standard A1.2',
    fields: [
      req('validFrom', 'Checked on', 'date'),
      req('documents', 'Documents', 'table', {
        help: 'One row for each document, as the original on board says. No medical details.',
        columns: [
          { key: 'name', label: 'Name', type: 'text' }, { key: 'rank', label: 'Rank', type: 'text' },
          { key: 'document', label: 'Document', type: 'select', options: [
            'Certificate of competency', 'Flag state endorsement', 'GMDSS certificate', 'Rating certificate', 'Safety training (STCW)', 'Tanker training',
            'Ship security training', 'Medical certificate', 'Passport', "Seafarer's identity document or book", 'Visa', 'Vaccination certificate', 'Other',
          ] },
          { key: 'expiresOn', label: 'Expires', type: 'date' }, { key: 'remarks', label: 'Remarks and action', type: 'text' },
        ],
      }),
    ],
    filledBy: ['master', 'chief-officer', 'second-officer'],
    reviewChain: ['master', 'crewing-officer'],
  },
  workPlan(WORK_PLANS[0]!, 'WPD', 'Work plan of the day, deck', ['chief-officer', 'bosun']),
  workPlan(WORK_PLANS[1]!, 'WPE', 'Work plan of the day, engine room', ['chief-engineer', 'second-engineer']),
  workPlan(WORK_PLANS[2]!, 'WPG', 'Work plan of the day, galley', ['cook-steward', 'chief-officer']),
];

const rows = (table: unknown): Record<string, any>[] => (Array.isArray(table) ? table : []);
const same = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');
const cents = (amount: unknown) => Math.round((typeof amount === 'number' ? amount : 0) * 100);

/** The first value that is there twice. */
function twice(found: string[]): string | undefined {
  return found.find((x, i) => found.findIndex((y) => same(y) === same(x)) < i);
}

export function checkLivingForm(starterKey: string | null, v: Record<string, any>): void {
  const key = starterKey ?? '';
  if (WORK_PLANS.includes(key)) {
    rows(v.jobs).forEach((r, i) => { if (!r.who || !r.job) throw badRequest(`Line ${i + 1}: write who does it, and the job`); });
    return;
  }
  switch (key) {
    case MENU: {
      if (v.persons < 1 || !Number.isInteger(v.persons)) throw badRequest('The number of people must be a whole number above zero');
      const days = rows(v.days);
      for (const r of days) {
        if (!r.date || !r.breakfast || !r.lunch || !r.dinner) throw badRequest('Give every day a date, a breakfast, a lunch and a dinner');
        const after = (Date.parse(r.date) - Date.parse(v.validFrom)) / MS_PER_DAY;
        if (after < 0 || after >= MENU_DAYS) throw badRequest(`${r.date} is not in the ${MENU_DAYS} days from ${v.validFrom}`);
      }
      const again = twice(days.map((r) => r.date));
      if (again) throw badRequest(`${again} is on the menu twice`);
      return;
    }
    case MEALS: {
      for (const r of rows(v.meals)) {
        if (!r.meal || typeof r.served !== 'number') throw badRequest('Give every line the meal and how many people were served');
        if (r.served < 0 || !Number.isInteger(r.served) || r.leftover < 0) throw badRequest(`${r.meal}: the numbers are not right`);
      }
      const again = twice(rows(v.meals).map((r) => r.meal));
      if (again) throw badRequest(`${again} is there twice`);
      return;
    }
    case CABINS: {
      for (const r of rows(v.cabins)) {
        if (!r.cabin) throw badRequest('Give every line a cabin');
        if (r.name && r.state === 'Out of use') throw badRequest(`Cabin ${r.cabin} is out of use, so ${r.name} needs another one`);
      }
      const again = twice(rows(v.cabins).flatMap((r) => (r.name ? [r.name] : [])));
      if (again) throw badRequest(`${again} has two cabins. When two people have the same name, add the rank to it.`);
      return;
    }
    case ACCOMMODATION:
      if (Object.values(v.checks ?? {}).includes('no') && !v.findings) throw badRequest('Write what was found, and what is done about it');
      return;
    case WELFARE:
      if (v.participants < 0) throw badRequest('The number of people cannot be below zero');
      return;
    case FUND: {
      if (v.currency && !/^[A-Z]{3}$/.test(v.currency)) throw badRequest('Write the currency in three capital letters, such as USD');
      let balance = cents(v.opening);
      for (const r of rows(v.movements)) {
        if (!r.date || !r.what || (typeof r.in !== 'number' && typeof r.out !== 'number')) throw badRequest('Give every line a date, what it is for, and the amount');
        if (r.in < 0 || r.out < 0) throw badRequest(`${r.what}: write the amount without a minus, under In or Out`);
        balance += cents(r.in) - cents(r.out);
      }
      if (typeof v.opening === 'number' && typeof v.closing === 'number' && balance !== cents(v.closing)) {
        throw badRequest(`The lines give a balance of ${(balance / 100).toFixed(2)}, and ${v.closing.toFixed(2)} was counted. Add the line that is missing.`);
      }
      return;
    }
    case CREW_DOCUMENTS:
      for (const r of rows(v.documents)) {
        if (!r.name || !r.document) throw badRequest('Give every line a name and a document');
        if (r.expiresOn < v.validFrom && !r.remarks) throw badRequest(`${r.name}, ${r.document}: it has expired, so write what is done about it`);
      }
  }
}
