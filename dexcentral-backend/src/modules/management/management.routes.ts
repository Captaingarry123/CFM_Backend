/**
 * GET /api/v2/department-reports   which reports are due, received or missing, for me
 * GET /api/v2/spending-suppliers   ?search=  supplier names already used in spending requests
 *
 * Sending, accepting and returning a report go through the workflow engine
 * (workflow DRP). This route answers the question no inbox can: what did NOT arrive.
 *
 * Who sees a row: its sender, the position it goes to, the positions that get a
 * copy, and everything for the Managing Director, Risk & Compliance and client
 * administrators. A row only says whether the report came. Its content is included
 * for people who may open the record, by the same rule as the workflow engine.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db } from '../../db/pool.js';
import { forbidden } from '../../shared/errors.js';
import { parse } from '../../shared/validation.js';
import { VISIBLE_SQL } from '../workflow/workflow.routes.js';
import { REPORTS, type ReportDef } from './catalogue.js';
import { finishedPeriods, periodOf, periodRange, reportDueAt } from './periods.js';
import { loadReportingLine } from './reporting-line.js';
import { knownSuppliers } from './suppliers.js';
import { MANAGEMENT_WORKFLOWS, PERIODS_OPEN } from './workflows.js';

interface Holder { id: string; name: string; role: string; scope: string; since: Date }
interface Sent { id: string; ref: string; status: string; step: string; sentAt: Date; sentBy: string; visible: boolean; key: string; data: Record<string, any> }

export type ReportStatus = 'received' | 'in-review' | 'returned' | 'due' | 'missing' | 'nobody';

export function registerManagementRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/spending-suppliers', async (req) => {
    const who = req.identity();
    if (!MANAGEMENT_WORKFLOWS.MAR!.raisers!.includes(who.roleKey)) throw forbidden();
    const { search } = parse(z.object({ search: z.string().trim().min(2).max(200) }), req.query);
    return withContext(db, who, async (tx) => ({ items: await knownSuppliers(tx, search) }));
  });

  app.get('/api/v2/department-reports', async (req) => {
    const who = req.identity();
    const seesAll = who.isClientAdmin || who.readsAllDepartments || who.roleKey === 'md-director';
    const now = new Date();
    return withContext(db, who, async (tx) => {
      const line = await loadReportingLine(tx);
      const roleName = (key: string) => line.roles.get(key)?.name ?? key;

      const { rows: holders } = await tx.query<Holder>(
        `select u.id, u.full_name as name, u.role_key as role, r.scope, u.access_valid_from as since
           from users u join roles r on r.key = u.role_key
          where u.role_key = any($1) and u.status = 'active' and now() >= u.access_valid_from
            and (u.access_valid_until is null or now() < u.access_valid_until)
          order by u.full_name`, [REPORTS.map((r) => r.from)]);

      // Only the periods shown, so this stays small however many years of reports there are.
      const periods = [...new Set(REPORTS.flatMap((r) => [periodOf(r.frequency, now), ...finishedPeriods(r.frequency, now, PERIODS_OPEN)]))];
      const { rows: sent } = await tx.query<Sent>(
        `select w.id, w.ref, w.status, w.step, w.created_at as "sentAt", u.full_name as "sentBy", w.data, ($4::boolean or ${VISIBLE_SQL}) as visible,
                coalesce(w.dedupe_key, 'risk-monthly:' || (w.data->>'period')) as key
           from workflow_records w join users u on u.id = w.raised_by
          where w.workflow in ('DRP', 'RRP') and w.status in ('open', 'done') and w.data->>'period' = any($3)
          order by w.created_at`, [who.userId, who.roleKey, periods, who.isClientAdmin || who.readsAllDepartments]);
      const byKey = new Map(sent.map((s) => [s.key, s]));

      const keyOf = (report: ReportDef, period: string, sender: string) =>
        report.workflow ? `${report.key}:${period}` : `${report.key}:${period}:${sender}`;

      const row = (report: ReportDef, people: Holder[]) => {
        // A person with their own vessels reports for themselves; a fleet-wide position sends one report together.
        const own = people[0]?.scope === 'fleet' ? null : (people[0] ?? null);
        const to = report.workflow ? { role: 'risk-compliance-manager', userId: null } : line.managerOf(report.from, own?.id);
        const isSender = people.some((p) => p.id === who.userId);
        const isReviewer = !!to && (to.userId ? to.userId === who.userId : to.role === who.roleKey);
        const isCopy = report.copies.includes(who.roleKey);
        if (!isSender && !isReviewer && !isCopy && !seesAll) return null;

        const last = finishedPeriods(report.frequency, now, 1)[0]!;
        const started = Math.min(...people.map((p) => p.since.getTime()));
        const recordFor = (p: string) => byKey.get(keyOf(report, p, own?.id ?? report.from));
        // Nobody owes a report on a period that ended before they started. If they sent it all the same, it is shown.
        const owed = !people.length || started < periodRange(report.frequency, last)!.end.getTime();
        const period = owed || recordFor(last) ? last : periodOf(report.frequency, now);
        const dueAt = reportDueAt(report.frequency, period);
        const record = recordFor(period);

        let status: ReportStatus;
        if (record) status = record.status === 'done' ? 'received' : record.step === 'revise' ? 'returned' : 'in-review';
        else if (!people.length) status = 'nobody';
        else status = dueAt.getTime() < now.getTime() ? 'missing' : 'due';

        return {
          id: `${report.key}:${own?.id ?? report.from}`,
          reportKey: report.key, title: report.title, frequency: report.frequency, period, dueAt: dueAt.toISOString(), status,
          from: { role: report.from, roleName: roleName(report.from), names: people.map((p) => p.name) },
          to: to ? { role: to.role, roleName: roleName(to.role) } : null,
          copies: report.copies.map(roleName),
          relation: isSender ? 'send' : isReviewer ? 'review' : isCopy ? 'copy' : 'overview',
          record: record ? {
            id: record.visible ? record.id : null, ref: record.ref, sentAt: record.sentAt.toISOString(), sentBy: record.sentBy,
            rating: record.visible ? (record.data.rating ?? null) : null, headline: record.visible ? (record.data.headline ?? null) : null,
          } : null,
        };
      };

      const items = REPORTS.flatMap((report) => {
        const people = holders.filter((h) => h.role === report.from);
        const senders = people.length && people[0]!.scope !== 'fleet' ? people.map((p) => [p]) : [people];
        return senders.map((s) => row(report, s)).filter((r) => r !== null);
      });

      const mine = REPORTS.filter((r) => !r.workflow && r.from === who.roleKey).map((r) => ({
        reportKey: r.key, title: r.title, frequency: r.frequency, figures: r.figures,
        periods: finishedPeriods(r.frequency, now, PERIODS_OPEN)
          .filter((p) => !byKey.has(keyOf(r, p, who.scope === 'fleet' ? r.from : who.userId))),
      }));
      return { items, mine, asOf: now.toISOString() };
    });
  });
}
