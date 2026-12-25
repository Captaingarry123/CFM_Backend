/**
 * Lists that hang on the wall of a ship: the muster list (SOLAS III/37) and the table
 * of working hours (MLC 2006, Standard A2.3, paragraph 10).
 *
 * WHY everyone on board reads them once the Master accepted one: that is what a posted
 * list is for. Before that they are a proposal, open to the heads of department only.
 */
import { badRequest } from '../../shared/errors.js';
import { restBreaches, workPeriods } from './rest-hours.js';
import { f, req, type StarterForm } from './starter-helpers.js';

const MUSTER = 'muster-list';
const WATCH_DECK = 'watch-schedule-deck';
const WATCH_ENGINE = 'watch-schedule-engine';
export const POSTED = [MUSTER, WATCH_DECK, WATCH_ENGINE];

const base = { side: 'vessel', departmentCode: 'VSL', basis: 'required' } as const;

const PERIODS = [
  { from: 'watch1From', to: 'watch1To', name: 'Sea 1' },
  { from: 'watch2From', to: 'watch2To', name: 'Sea 2' },
  { from: 'portFrom', to: 'portTo', name: 'Port 1' },
  { from: 'port2From', to: 'port2To', name: 'Port 2' },
];
const watchSchedule = (key: string, code: string, title: string, filledBy: string[]): StarterForm => ({
  ...base, key, code, category: 'Crew', title, legalReference: 'MLC 2006, Standard A2.3; STCW A-VIII/1',
  fields: [
    req('validFrom', 'Valid from', 'date', { section: '1. Schedule' }),
    req('people', 'Daily working hours', 'table', {
      section: '1. Schedule',
      help: 'One row for each person, in ship time, with all their regular work. Work may pass midnight. Leave a period empty when it is not used.',
      columns: [
        { key: 'name', label: 'Name', type: 'text' }, { key: 'rank', label: 'Rank', type: 'text' },
        ...PERIODS.flatMap((p) => [
          { key: p.from, label: `${p.name} from`, type: 'time' as const }, { key: p.to, label: `${p.name} to`, type: 'time' as const },
        ]),
      ],
    }),
    f('remarks', 'Remarks', 'textarea', { section: '1. Schedule' }),
  ],
  filledBy,
  reviewChain: ['master'],
});

export const POSTED_FORMS: StarterForm[] = [
  {
    ...base, key: MUSTER, category: 'Safety', code: 'MUS', title: 'Muster list', legalReference: 'SOLAS III/8, III/10 and III/37',
    fields: [
      req('validFrom', 'Valid from', 'date', { section: '1. List', help: 'Make a new list before the ship sails when the crew has changed' }),
      req('alarm', 'General emergency alarm and other signals', 'textarea', { section: '1. List', help: 'Also how the order to abandon ship is given' }),
      req('people', 'Duties of each person', 'table', {
        section: '1. List',
        columns: [
          { key: 'name', label: 'Name', type: 'text' }, { key: 'rank', label: 'Rank', type: 'text' },
          { key: 'station', label: 'Muster station', type: 'text' }, { key: 'craft', label: 'Lifeboat or raft', type: 'text' },
          { key: 'abandon', label: 'Duty, abandon ship', type: 'text' }, { key: 'fire', label: 'Duty, fire', type: 'text' },
          { key: 'substitute', label: 'Substitute', type: 'text' },
        ],
      }),
      req('covered', 'The list gives these duties to somebody', 'checklist', {
        section: '2. Check',
        options: [
          'Closing watertight doors, fire doors, valves, scuppers, side scuttles, skylights and portholes',
          'Equipping the survival craft and other life-saving appliances',
          'Preparing and launching the survival craft',
          'A person in charge of each survival craft, and a second-in-command for each lifeboat',
          'A person who can run the engine of each motor lifeboat, and one for its radio',
          'General preparation of other life-saving appliances',
          'Mustering passengers',
          'Using the communication equipment',
          'Manning the fire parties',
          'Special duties for the fire-fighting equipment and installations',
          'Substitutes for key persons who may become disabled',
        ],
      }),
      req('maintenance', 'Officers who keep life-saving and fire appliances ready for use', 'text', { section: '2. Check' }),
    ],
    filledBy: ['chief-officer', 'second-officer', 'third-officer', 'vessel-safety-officer'],
    reviewChain: ['master'],
  },
  watchSchedule(WATCH_DECK, 'WSD', 'Watch schedule, deck and catering', ['chief-officer', 'second-officer']),
  watchSchedule(WATCH_ENGINE, 'WSE', 'Watch schedule, engine room', ['chief-engineer', 'second-engineer']),
];

/** Any Monday: the schedule is the same every day, so one week shows every 24 hours and the 7 days. */
const WEEK_START = '2024-01-01';
const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 7].map((d) => `2024-01-0${d}`);
const MIDNIGHT = '00:00';

/** The work of one day, cut at midnight. */
function dailyWork(row: Record<string, string>, periods: typeof PERIODS): { from: string; to: string }[] {
  return periods.flatMap((p) => {
    const [from, to] = [row[p.from], row[p.to]];
    if (!from && !to) return [];
    if (!from || !to || from === to) throw badRequest(`${row.name}: give ${p.name.toLowerCase()} a start and an end`);
    if (to > from || to === MIDNIGHT) return [{ from, to }];
    return [{ from, to: MIDNIGHT }, { from: MIDNIGHT, to }];
  });
}

function checkSchedule(people: Record<string, string>[]): void {
  for (const row of people) {
    if (!row.name || !row.rank) throw badRequest('Give every line a name and a rank');
    const [sea, port] = [PERIODS.slice(0, 2), PERIODS.slice(2)].map((periods) => dailyWork(row, periods));
    if (!sea!.length && !port!.length) throw badRequest(`${row.name}: write the working hours`);
    for (const [where, day] of [['at sea', sea!], ['in port', port!]] as const) {
      const found = restBreaches(workPeriods(WEEK_START, WEEK_DAYS.flatMap((date) => day.map((w) => ({ date, ...w })))), 0, WEEK_DAYS.length * 24);
      if (found.length) throw badRequest(`${row.name}, ${where}: ${found.join('; ')}. A schedule must leave the minimum hours of rest.`);
    }
  }
}

export function checkPostedList(starterKey: string | null, values: Record<string, any>): void {
  if (!starterKey || !POSTED.includes(starterKey) || !Array.isArray(values.people)) return;
  if (starterKey !== MUSTER) return checkSchedule(values.people);
  if (values.people.some((row) => !row.name || !row.rank || !row.station || !row.craft || !row.abandon || !row.fire)) {
    throw badRequest('Give everyone a name, a rank, a muster station, a lifeboat or raft, and a duty for abandon ship and for fire');
  }
  const left = Object.entries(values.covered ?? {}).filter(([, answer]) => answer === 'no').map(([duty]) => duty);
  if (left.length) throw badRequest(`Give these duties to somebody first: ${left.join('; ')}`);
}
