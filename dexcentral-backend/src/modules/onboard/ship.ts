/**
 * Who is on board and who does which duty: the start of every request of this module.
 *
 * People are crew members, not users, because a fire watch or a patient often has no
 * login. Only a crew member with an active login can hold a duty.
 *
 * WHY duties and not ranks: most cargo ships carry no Safety Officer and no medic.
 * There the Chief Officer is the Safety Officer and the 2nd Officer gives medical care.
 * The first position of the list that is on board has the duty, and nobody else: with a
 * medic on board the medical records are closed to the 2nd Officer.
 */
import type { Tx } from '../../db/pool.js';
import { conflict, forbidden } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';

export const DUTIES = {
  FTR: ['fitter'],
  WLD: ['welder'],
  SO: ['vessel-safety-officer', 'chief-officer'],
  MED: ['ships-medic', 'second-officer', 'chief-officer'],
  CE: ['chief-engineer'],
  MASTER: ['master'],
} as const satisfies Record<string, readonly string[]>;
export type Duty = keyof typeof DUTIES;
export type SignerDuty = 'CE' | 'MASTER';

export const DUTY_NAMES: Record<Duty, string> = {
  FTR: 'Fitter', WLD: 'Welder', SO: 'Safety Officer', MED: "Ship's Medic", CE: 'Chief Engineer', MASTER: 'Master',
};

export interface CrewMember {
  id: string;
  name: string;
  rank: string;
  /** Only with an active login. */
  userId: string | null;
  roleKey: string | null;
}

export interface Ship {
  who: RequestIdentity;
  me: CrewMember & { duty: Duty };
  vessel: { id: string; name: string; code: string };
  crew: CrewMember[];
}

/** Everyone who has this duty now: nobody, one person, or two while they hand over to each other. */
export function holdersOf(crew: CrewMember[], duty: Duty): CrewMember[] {
  for (const role of DUTIES[duty]) {
    const holders = crew.filter((c) => c.roleKey === role);
    if (holders.length) return holders;
  }
  return [];
}

export const dutiesOf = (crew: CrewMember[], userId: string): Duty[] =>
  (Object.keys(DUTIES) as Duty[]).filter((duty) => holdersOf(crew, duty).some((c) => c.userId === userId));

export async function loadCrew(tx: Tx, vesselId: string): Promise<CrewMember[]> {
  const { rows } = await tx.query(
    `select c.id, c.full_name, coalesce(ur.name, cr.name, c.rank_code) as rank, u.id as user_id, u.role_key
       from crew_service s
       join crew_members c on c.id = s.crew_id
       left join users u on u.id = c.user_id and u.status = 'active' and now() >= u.access_valid_from
                        and (u.access_valid_until is null or now() < u.access_valid_until)
       left join roles ur on ur.key = u.role_key
       left join roles cr on cr.key = c.rank_code
      where s.vessel_id = $1 and now() >= s.signed_on_at and (s.signed_off_at is null or now() < s.signed_off_at)
      order by coalesce(ur.level, cr.level, 9), c.full_name`, [vesselId]);
  return rows.map((r) => ({ id: r.id, name: r.full_name, rank: r.rank, userId: r.user_id, roleKey: r.role_key }));
}

/** The ship the person is signed on to now, or null. */
export async function vesselOf(tx: Tx, userId: string): Promise<Ship['vessel'] | null> {
  const { rows } = await tx.query(
    `select v.id, v.name, v.code from crew_service s join crew_members c on c.id = s.crew_id join vessels v on v.id = s.vessel_id
      where c.user_id = $1 and now() >= s.signed_on_at and (s.signed_off_at is null or now() < s.signed_off_at)`, [userId]);
  return rows[0] ?? null;
}

/** `asked`: which duty the screen is for, because one person can have more than one. */
export async function loadShip(tx: Tx, who: RequestIdentity, asked?: Duty): Promise<Ship> {
  const vessel = await vesselOf(tx, who.userId);
  if (!vessel) throw conflict('You are not signed on to a ship. The crewing office signs you on');
  const crew = await loadCrew(tx, vessel.id);
  const mine = dutiesOf(crew, who.userId);
  const duty = asked ?? mine[0];
  if (!duty || !mine.includes(duty)) {
    const holder = duty && holdersOf(crew, duty)[0];
    throw forbidden(holder ? `${holder.name} (${holder.rank}) has this duty on board` : 'This belongs to another position on board');
  }
  return { who, vessel, crew, me: { ...crew.find((c) => c.userId === who.userId)!, duty } };
}

/** For a step that needs somebody: a record must never wait on a position nobody holds. */
export function requireHolder(ship: Ship, duty: Duty, instead: string): CrewMember[] {
  const holders = holdersOf(ship.crew, duty);
  if (!holders.length) throw conflict(`Nobody on board can act as ${DUTY_NAMES[duty]} in DexCentral. ${instead}`);
  return holders;
}

export function crewMember(ship: Ship, id: string): CrewMember {
  const person = ship.crew.find((c) => c.id === id);
  if (!person) throw conflict('This person is not on board any more. Choose somebody else');
  return person;
}
