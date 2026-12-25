/**
 * The certificates of the ship: one record for each new, endorsed or extended certificate, and
 * the list of what the ship holds now.
 *
 * WHY the list is made from the records and not kept apart: the newest record of a certificate
 * is the certificate, and its scan is the proof. A list typed by hand is what goes out of date.
 *
 * A record that still waits for review is on the list, marked as not checked. Otherwise a ship
 * with a renewed certificate would show the old, expired one until the office reads its inbox.
 *
 * The Live Inbox reminds of a certificate that ends, or whose survey window closes, within 90 days.
 * The reminder goes away when the ship sends the renewed or endorsed certificate, not when somebody
 * clicks it away.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest } from '../../shared/errors.js';
import { parse, uuid } from '../../shared/validation.js';
import { loadViewer, visibleRecordsSql, type Viewer } from './access.js';
import { f, req, type StarterForm } from './starter-helpers.js';

export const SHIP_CERTIFICATE = 'ship-certificate';
const OTHER = 'Other';
const NO_EXPIRY = 'No expiry date';
const NO_LONGER_HELD = 'No longer held';

export const CERTIFICATE_FORMS: StarterForm[] = [{
  key: SHIP_CERTIFICATE, side: 'vessel', departmentCode: 'VSL', category: 'Certificates', code: 'SCT',
  title: 'Ship certificate', basis: 'sms', legalReference: 'FAL.2/Circ.133; IMO Resolution A.1207(34), survey guidelines',
  fields: [
    req('certificate', 'Certificate', 'select', {
      section: '1. Certificate',
      options: [
        'Certificate of Registry', 'International Tonnage Certificate', 'International Load Line Certificate', 'Minimum Safe Manning Document',
        'Cargo Ship Safety Certificate', 'Cargo Ship Safety Construction Certificate', 'Cargo Ship Safety Equipment Certificate', 'Cargo Ship Safety Radio Certificate',
        'Safety Management Certificate (SMC)', 'Document of Compliance, copy (DOC)', 'International Ship Security Certificate (ISSC)', 'Continuous Synopsis Record',
        'Maritime Labour Certificate', 'Declaration of Maritime Labour Compliance',
        'International Oil Pollution Prevention Certificate (IOPP)', 'International Sewage Pollution Prevention Certificate (ISPP)',
        'International Air Pollution Prevention Certificate (IAPP)', 'Engine International Air Pollution Prevention Certificate (EIAPP)',
        'International Energy Efficiency Certificate (IEEC)', 'International Ballast Water Management Certificate', 'International Anti-fouling System Certificate',
        'Certificate of Fitness (chemicals or gas)', 'International Pollution Prevention Certificate for Noxious Liquid Substances',
        'Document of Compliance for Dangerous Goods', 'International Maritime Solid Bulk Cargoes (IMSBC) document', 'Grain loading authorization',
        'Bunker Convention certificate (insurance)', 'Civil liability certificate, oil pollution (CLC)', 'Wreck removal certificate (insurance)', 'P&I certificate of entry',
        'Inventory of Hazardous Materials certificate', 'Ship Sanitation Certificate', 'Ship radio licence',
        'Class certificate, hull', 'Class certificate, machinery', 'Cargo gear certificate', 'Life-raft service certificate', 'Fire equipment service certificate', OTHER,
      ],
    }),
    f('item', 'Which one', 'text', { section: '1. Certificate', help: 'The name if you chose Other. Also when the ship has several, such as crane 2. Write it the same way every time.' }),
    req('reason', 'What happened', 'select', { section: '1. Certificate', options: ['New or renewed', 'Endorsed after a survey', 'Extended', NO_LONGER_HELD] }),
    req('kind', 'Kind', 'select', { section: '1. Certificate', options: ['Full term', 'Interim or short term', 'Conditional', NO_EXPIRY] }),
    req('number', 'Number', 'text', { section: '1. Certificate' }),
    req('issuedBy', 'Issued by', 'text', { section: '1. Certificate', help: 'Flag state, class or other body' }),
    req('issuedOn', 'Date of issue', 'date', { section: '2. Dates' }),
    f('expiresOn', 'Expiry date', 'date', { section: '2. Dates', help: `Leave empty only when the kind is "${NO_EXPIRY}"` }),
    f('lastSurvey', 'Last survey or endorsement', 'date', { section: '2. Dates' }),
    f('surveyFrom', 'Next survey, window opens', 'date', { section: '2. Dates' }),
    f('surveyUntil', 'Next survey, window closes', 'date', { section: '2. Dates', help: 'As the certificate or the class status report says' }),
    f('scan', 'Scan of the certificate', 'file', { section: '3. Proof', help: 'All pages, with the endorsements' }),
    f('remarks', 'Conditions and remarks', 'textarea', { section: '3. Proof' }),
  ],
  filledBy: ['master', 'chief-officer', 'chief-engineer'],
  reviewChain: ['master', 'tech-superintendent'],
}];

export function checkShipCertificate(starterKey: string | null, v: Record<string, any>): void {
  if (starterKey !== SHIP_CERTIFICATE) return;
  if (v.certificate === OTHER && !v.item) throw badRequest('Write the name of the certificate');
  if (v.reason === NO_LONGER_HELD) {
    if (!v.remarks) throw badRequest('Write why the ship no longer holds the certificate');
    return;
  }
  if (!v.scan?.length) throw badRequest('Add the scan of the certificate');
  if (!v.expiresOn && v.kind !== NO_EXPIRY) throw badRequest(`Give the expiry date, or choose "${NO_EXPIRY}"`);
  if (v.expiresOn && v.kind === NO_EXPIRY) throw badRequest(`The certificate has an expiry date, so its kind is not "${NO_EXPIRY}"`);
  if (v.expiresOn <= v.issuedOn) throw badRequest('The certificate must expire after it was issued');
  if (v.surveyFrom && !v.surveyUntil) throw badRequest('Write when the survey window closes');
  if (v.surveyUntil < v.surveyFrom) throw badRequest('The survey window must close after it opens');
}

/** The newest record of every certificate the viewer may read. Certificates no longer held are left out. */
async function certificatesHeld(tx: Tx, viewer: Viewer, vesselId: string | null) {
  const params: unknown[] = [];
  const visible = visibleRecordsSql(viewer, params);
  params.push(SHIP_CERTIFICATE, vesselId, NO_LONGER_HELD);
  const [key, vessel, gone] = [params.length - 2, params.length - 1, params.length].map((n) => `$${n}`);
  const { rows } = await tx.query(
    `select * from (
       select distinct on (r.vessel_id, r."values"->>'certificate', lower(btrim(coalesce(r."values"->>'item', ''))))
              r.id, r.reference, r.status, r.submitted_at, r."values" as v, r.vessel_id, t.title, ves.name as vessel_name,
              ro.name as waiting_role_name, cu.full_name as sent_by
         from form_records r
         join form_templates t on t.id = r.template_id
         join form_template_versions v on v.id = r.template_version_id
         join vessels ves on ves.id = r.vessel_id
         join users cu on cu.id = r.created_by
         left join roles ro on ro.key = r.waiting_role
        where t.starter_key = ${key} and (${vessel}::uuid is null or r.vessel_id = ${vessel}) and ${visible}
          and r.status in ('submitted', 'under_review', 'closed')
        order by r.vessel_id, r."values"->>'certificate', lower(btrim(coalesce(r."values"->>'item', ''))), r.submitted_at desc
     ) newest where v->>'reason' is distinct from ${gone}
     order by v->>'expiresOn' nulls last, v->>'certificate'`, params);
  return rows;
}

const REMINDED = ['master', 'chief-officer', 'tech-superintendent'];
/** Time to plan a survey or a visit of class. The list on the screen uses the same. */
const REMIND_DAYS = 90;
const MS_PER_DAY = 86_400_000;

/** Certificates of the user's ships that end soon, the first to end first. For the Live Inbox. */
export async function certificatesEnding(tx: Tx, viewer: Viewer) {
  if (!REMINDED.includes(viewer.who.roleKey)) return [];
  const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
  const today = isoDay(Date.now());
  const limit = isoDay(Date.now() + REMIND_DAYS * MS_PER_DAY);
  return (await certificatesHeld(tx, viewer, null)).flatMap((r) => {
    const dates = [{ on: r.v.expiresOn, what: 'Expires' }, { on: r.v.surveyUntil, what: 'Survey window closes' }]
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.on ?? '') && d.on <= limit).sort((a, b) => a.on.localeCompare(b.on));
    if (!dates[0]) return [];
    const { on, what } = dates[0];
    return [{
      id: r.id as string, ref: r.reference as string, title: r.title as string,
      subject: [r.v.certificate, r.v.item].filter(Boolean).join(', '), vesselName: r.vessel_name as string, from: r.sent_by as string,
      raisedAt: r.submitted_at.toISOString() as string, step: on < today ? 'Date passed: renew' : `${what}: renew`,
      // Noon UTC is the same date on nearly every clock; midnight would show the next day in Asia.
      dueAt: `${on}T12:00:00.000Z`, overdue: on < today,
    }];
  }).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

export function registerShipCertificateRoutes(app: FastifyInstance, db: Db): void {
  /** What each ship the caller may read holds now. */
  app.get('/api/v2/forms/ship-certificates', async (request) => {
    const who = request.identity();
    const q = parse(z.object({ vesselId: uuid.optional() }), request.query);
    return withContext(db, who, async (tx) => ({
      items: (await certificatesHeld(tx, await loadViewer(tx, who), q.vesselId ?? null)).map((r) => ({
        id: r.id, reference: r.reference, vessel: { id: r.vessel_id, name: r.vessel_name },
        certificate: r.v.certificate, item: r.v.item ?? null, kind: r.v.kind ?? null, number: r.v.number ?? null, issuedBy: r.v.issuedBy ?? null,
        issuedOn: r.v.issuedOn ?? null, expiresOn: r.v.expiresOn ?? null, surveyFrom: r.v.surveyFrom ?? null, surveyUntil: r.v.surveyUntil ?? null,
        checked: r.status === 'closed', waitingOn: r.waiting_role_name ?? null,
      })),
    }));
  });
}
