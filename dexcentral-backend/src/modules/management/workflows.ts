/**
 * Three workflows that carry work from Operations and Technical up to the Fleet
 * Director and the Managing Director. Pure rules, like workflow/definitions.ts.
 *
 *   DRP  Department report    sender -> the position they report to accepts it -> copies can read it
 *   MAR  Spending request     requester -> their manager -> above that manager's limit, the next one up whose limit covers it
 *   OFH  Off-hire or delay    raised at once -> back in service -> Operations confirms -> cause closed out
 */
import { z } from 'zod';
import type { Ctx, WorkflowDef } from '../workflow/definitions.js';
import { currency, day, money, RAISER, REJECT, RETURN, reviseStep, text } from '../workflow/parts.js';
import { REPORTS, reportByKey } from './catalogue.js';
import { finishedPeriods, periodRange } from './periods.js';

const MD = 'md-director';
const FLEET = 'fleet-director';
const TECH = 'tech-director';
const OPS = 'ops-manager';
const MANAGER = () => ({ managerOfRaiser: true as const });
/** How far back a missed report can still be sent. */
export const PERIODS_OPEN = 3;

// --- Spending requests -------------------------------------------------------
export const approver = (c: Ctx) => c.rule?.approverRole ?? MD;
export const limitOf = (c: Ctx, role: string): number | null => c.rule?.roleLimits[role] ?? c.rule?.limitAmount ?? null;
/** Whether this position may approve the amount alone, by the company's own limits. No limit set: no. */
export function limitCovers(c: Ctx, role: string): boolean {
  const limit = limitOf(c, role);
  if (limit === null || c.data.currency !== c.rule!.currency) return false;
  return Number(c.data.amount) <= limit;
}
export function needsFinalApproval(c: Ctx): boolean {
  return c.ownerRole !== MD && c.ownerRole !== approver(c) && !limitCovers(c, c.ownerRole ?? '');
}

// --- Off-hire and delays -----------------------------------------------------
/** Off-hire causes as time charters list them (NYPE clause 15 and 17), plus the usual delays. */
export const TECHNICAL_CAUSES = ['machinery-breakdown', 'hull-damage', 'dry-docking'];
const CAUSES = [...TECHNICAL_CAUSES, 'crew-shortage', 'psc-detention', 'arrest', 'accident', 'weather', 'port-congestion', 'cargo', 'other'] as const;
const moment = z.string().datetime({ offset: true });
const CLOCK_TOLERANCE = 5 * 60_000;
const inFuture = (iso: string) => new Date(iso).getTime() > Date.now() + CLOCK_TOLERANCE;
const endProblem = ({ data }: Ctx) => {
  if (new Date(data.endedAt) <= new Date(data.startedAt)) return 'The vessel must be back in service after the stoppage started';
  return inFuture(data.endedAt) ? 'The time back in service cannot be in the future' : null;
};

export const MANAGEMENT_WORKFLOWS: Record<string, WorkflowDef> = {
  DRP: {
    code: 'DRP', name: 'Department report', raisers: [...new Set(REPORTS.filter((r) => !r.workflow).map((r) => r.from))],
    ownRequest: true, skipVacant: true, refDepartment: 'raiser',
    data: z.object({
      reportKey: z.string().max(60),
      period: z.string().max(10),
      rating: z.enum(['on-track', 'needs-attention', 'critical']),
      headline: text(300),
      highlights: z.string().trim().max(4000).optional(),
      problems: z.string().trim().max(4000).optional(),
      decisionsNeeded: z.string().trim().max(4000).optional(),
      // null = the sender does not have this figure yet, which is shown as such.
      figures: z.record(z.string().max(40), z.number().min(-1_000_000).max(100_000_000).nullable()).default({}),
    }).strict().refine((d) => d.rating === 'on-track' || !!d.problems, { path: ['problems'], message: 'Say what the problem is' }),
    prepare: (data, raiser) => {
      const report = reportByKey(data.reportKey);
      if (!report || report.from !== raiser.role) return { error: 'Your position does not send this report' };
      if (!periodRange(report.frequency, data.period)) return { error: `Choose a valid period for a ${report.frequency} report` };
      if (!finishedPeriods(report.frequency, new Date(), PERIODS_OPEN).includes(data.period)) {
        return { error: `You can report on the last ${PERIODS_OPEN} finished periods` };
      }
      const unknown = Object.keys(data.figures).filter((k) => !report.figures.some((x) => x.key === k));
      if (unknown.length) return { error: `Unknown figure: ${unknown[0]}` };
      // Labels are kept with the numbers, so an old report still reads the same after the catalogue changes.
      const figures = report.figures.map((x) => ({ ...x, value: data.figures[x.key] ?? null }));
      const sender = raiser.scope === 'fleet' ? raiser.role : raiser.id; // one per position, or one per person with their own vessels
      return { data: { ...data, figures }, dedupeKey: `${report.key}:${data.period}:${sender}` };
    },
    readers: { when: 'done', roles: (c) => [...(reportByKey(c.data.reportKey)?.copies ?? []), ...(c.ownerRole ? [c.ownerRole] : [])] },
    first: () => 'review',
    steps: {
      review: {
        label: 'Read and accept report', owner: MANAGER, due: { days: 3 },
        actions: { accept: { label: 'Accept report', to: 'done', outcome: 'accepted' }, return: RETURN() },
      },
      revise: reviseStep('review'),
    },
  },

  MAR: {
    code: 'MAR', name: 'Spending request',
    raisers: [TECH, OPS, FLEET, 'assist-technical-manager', 'tech-superintendent', 'marine-superintendent', 'port-captain', 'port-engineer', 'crewing-manager', 'hr-director'],
    ruleKey: (data) => (data.inBudget ? 'spending-requests' : 'spending-unbudgeted'), ownRequest: true, skipVacant: true, refDepartment: 'raiser', vessel: 'optional',
    data: z.object({
      kind: z.enum(['capex', 'dry-docking', 'repair', 'over-budget', 'service-contract', 'other']),
      /** From the supplier list. null = not chosen yet, which the sender has to say. */
      supplierId: z.string().uuid().nullable(),
      amount: money.positive(),
      currency,
      inBudget: z.boolean(),
      reason: text(4000),
      ifNotApproved: text(2000),
      neededBy: day.optional(),
      /** Asked for only when similar requests exist, see split-check.ts. */
      separateReason: z.string().trim().min(5).max(2000).optional(),
    }).strict(),
    readers: { when: 'done', roles: (c) => [...new Set(['finance-director', FLEET, ...(c.data.split?.reader ? [c.data.split.reader] : [])])] },
    first: () => 'manager',
    steps: {
      manager: {
        label: 'Approve as manager', owner: MANAGER, due: { days: 2 },
        actions: {
          approve: { label: 'Approve', to: (c) => (needsFinalApproval(c) ? 'final' : 'done'), outcome: 'approved' },
          return: RETURN(), reject: REJECT,
        },
      },
      final: {
        label: 'Approve above the limit', owner: () => ({ aboveLimit: true }), due: { days: 3 },
        actions: { approve: { label: 'Approve', to: 'done', outcome: 'approved' }, return: RETURN(), reject: REJECT },
      },
      revise: reviseStep('manager'),
    },
  },

  OFH: {
    code: 'OFH', name: 'Off-hire or delay',
    raisers: [OPS, TECH, 'assist-technical-manager', 'tech-superintendent', 'marine-superintendent', 'port-captain', 'port-engineer'],
    ownRequest: true, skipVacant: true, refDepartment: 'raiser', vessel: 'required',
    data: z.object({
      eventType: z.enum(['off-hire', 'delay']),
      cause: z.enum(CAUSES),
      startedAt: moment.refine((s) => !inFuture(s), 'The start cannot be in the future'),
      place: text(200),
      description: text(4000),
      charterersInformed: z.boolean(),
    }).strict(),
    readers: { when: 'raised', roles: () => [FLEET, MD, OPS, TECH] },
    first: () => 'stopped',
    steps: {
      stopped: {
        label: 'Vessel not in service', owner: RAISER, due: { days: 1 },
        actions: {
          back_in_service: { label: 'Back in service', to: 'confirm', values: z.object({ endedAt: moment, workDone: text(4000) }), check: endProblem },
        },
      },
      confirm: {
        label: 'Confirm times and cause', owner: () => OPS, due: { days: 2 },
        actions: {
          confirm: { label: 'Confirm', to: (c) => (TECHNICAL_CAUSES.includes(c.data.cause) ? 'prevent' : 'done'), outcome: 'confirmed' },
          return: { label: 'Return to correct the times', to: 'stopped', needsNote: true },
        },
      },
      prevent: {
        // The Technical Director may also have confirmed the times when Operations raised it.
        label: 'Stop it happening again', owner: () => TECH, due: { days: 14 }, continuesPrevious: true,
        actions: { close: { label: 'Close', to: 'done', outcome: 'closed', values: z.object({ resolution: text(4000) }) } },
      },
    },
  },
};
