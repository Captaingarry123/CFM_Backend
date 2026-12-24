/**
 * The cross-department workflows from the Risk & Compliance brief (24 Dec 2026).
 *
 * Each workflow is a list of steps. A step is owned by a role (in any department),
 * has a due time, and offers actions that move the record to another step or end it.
 * This file is pure rules, no database, so the rules can be read and tested on their own.
 *
 *   RTA  Risk treatment action   R1 assigns -> department owner implements (evidence) -> R1 verifies
 *   GFT  Gift / interest         R3 reviews -> R1 approves above the client's limit, or any conflict
 *   SCR  Sanctions / KYC check   R3 screens -> R1 decides a possible match
 *   DPR  Data protection         R3 handles a request (30 days) or a breach -> R1 decides (72 hours)
 *   BNK  Bank-detail change      R3 verifies by call-back before anything is paid to the new account
 *
 * Who may never decide (enforced in workflow.routes.ts, whatever the roles say):
 *   - the person who raised the record (their own declaration or request), except in
 *     RTA, where raising is R1's instruction to someone else;
 *   - the person who took the previous step (so nobody checks their own work);
 *   - anyone named in excluded_deciders, e.g. the buyer who manages the vendor.
 */
import { z } from 'zod';

export const R1 = 'risk-compliance-manager';
export const R2 = 'risk-analyst';
export const R3 = 'compliance-officer';

export interface ApprovalRule { limitAmount: number | null; currency: string; approverRole: string | null }

export interface Ctx {
  data: Record<string, any>;
  /** The client's approval rule for this workflow, if it has set one. */
  rule: ApprovalRule | null;
}

export type End = 'done' | 'rejected';

export interface ActionDef {
  label: string;
  to: string | ((c: Ctx) => string);
  /** Outcome stored on the record when this action ends it. */
  outcome?: string;
  needsNote?: boolean;
  needsEvidence?: boolean;
  /** Fields merged into the record's data. */
  sets?: Record<string, unknown>;
  /** Only offered when this holds (e.g. "escalate" only for a breach). */
  when?: (c: Ctx) => boolean;
}

export interface StepDef {
  label: string;
  owner: (c: Ctx) => string;
  /** Due time when the record enters the step. keep = leave the record's current due time. */
  due?: { hours?: number; days?: number; fromData?: string; keep?: boolean };
  actions: Record<string, ActionDef>;
}

export interface WorkflowDef {
  code: string;
  name: string;
  /** null = anyone signed in may raise it (department modules also raise it automatically). */
  raisers: string[] | null;
  /** Key in approval_rules that sets this workflow's limit and approver. */
  ruleKey?: string;
  data: z.ZodTypeAny;
  first: (c: Ctx) => string;
  firstDue?: (c: Ctx) => StepDef['due'];
  steps: Record<string, StepDef>;
  /**
   * true when raising is an instruction, not a request for oneself: R1 assigns a risk
   * action and later verifies someone else's work on it. Default false: the raiser
   * never decides, and a step owned by the raiser's own role goes one level up.
   */
  raiserMayDecide?: boolean;
  /** data field holding a user id that must never decide (e.g. who manages the vendor). */
  excludeFromData?: string[];
}

const text = (max: number) => z.string().trim().min(2).max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const money = z.number().nonnegative().max(100_000_000);
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Currency is a 3-letter code, e.g. USD');

/** A gift needs R1 (or the client's approver) unless the client has a limit and the value is within it. */
export function giftNeedsApproval(c: Ctx): boolean {
  if (c.data.conflict) return true;
  const r = c.rule;
  if (!r || r.limitAmount === null) return true;           // no limit set by the client: strictest path
  if (c.data.currency !== r.currency) return true;         // never compare different currencies
  return Number(c.data.value) > r.limitAmount;
}

export const WORKFLOWS: Record<string, WorkflowDef> = {
  RTA: {
    code: 'RTA', name: 'Risk treatment action', raisers: [R1], raiserMayDecide: true,
    data: z.object({
      ownerRole: z.string().min(2).max(60),
      riskId: z.string().trim().max(20).optional(),
      action: text(2000),
      dueDate: day,
    }),
    first: () => 'implement',
    steps: {
      implement: {
        label: 'Implement risk action', owner: (c) => c.data.ownerRole, due: { fromData: 'dueDate' },
        actions: { implemented: { label: 'Mark implemented', to: 'verify', needsNote: true, needsEvidence: true } },
      },
      verify: {
        label: 'Verify risk action', owner: () => R1, due: { days: 7 },
        actions: {
          verified: { label: 'Verified', to: 'done', outcome: 'verified' },
          return: { label: 'Return to owner', to: 'implement', needsNote: true },
        },
      },
    },
  },

  GFT: {
    code: 'GFT', name: 'Gift, hospitality or interest declaration', raisers: null, ruleKey: 'gifts',
    data: z.object({
      offeredBy: text(200),
      description: text(2000),
      value: money,
      currency,
      accepted: z.boolean(),
      relationship: z.string().trim().max(500).optional(),
    }),
    first: () => 'review',
    steps: {
      review: {
        label: 'Review declaration', owner: () => R3, due: { days: 5 },
        actions: {
          no_conflict: { label: 'No conflict', to: (c) => (giftNeedsApproval(c) ? 'approve' : 'done'), outcome: 'accepted' },
          conflict: { label: 'Conflict: remove from related purchases', to: 'approve', needsNote: true, sets: { conflict: true } },
        },
      },
      approve: {
        label: 'Approve declaration', owner: (c) => c.rule?.approverRole ?? R1, due: { days: 5 },
        actions: {
          approve: { label: 'Approve', to: 'done', outcome: 'approved' },
          reject: { label: 'Reject', to: 'rejected', outcome: 'rejected', needsNote: true },
        },
      },
    },
  },

  SCR: {
    code: 'SCR', name: 'Sanctions and KYC screening', raisers: null,
    data: z.object({
      partyType: z.enum(['vendor', 'manning-agent', 'port-agent', 'charterer', 'sts-counterparty', 'bunker-supplier',
        'cargo-receiver', 'shipyard', 'service-company', 'other']),
      partyName: text(200),
      country: z.string().trim().max(60).optional(),
      partyRef: z.string().trim().max(100).optional(),
    }),
    first: () => 'screen',
    steps: {
      screen: {
        label: 'Screen party', owner: () => R3, due: { days: 2 },
        actions: {
          clear: { label: 'Clear', to: 'done', outcome: 'clear', needsNote: true },
          possible_match: { label: 'Possible match', to: 'decide', needsNote: true },
        },
      },
      decide: {
        label: 'Decide possible match', owner: () => R1, due: { days: 2 },
        actions: {
          false_positive: { label: 'False positive', to: 'done', outcome: 'clear', needsNote: true },
          confirmed_match: { label: 'Confirmed match: block party', to: 'done', outcome: 'blocked', needsNote: true },
        },
      },
    },
  },

  DPR: {
    code: 'DPR', name: 'Data protection request or breach', raisers: null,
    data: z.object({
      kind: z.enum(['request', 'breach']),
      description: text(4000),
      subjectName: z.string().trim().max(200).optional(),
    }),
    first: () => 'handle',
    // A breach must reach a decision within 72 hours of being reported; a request within 30 days.
    firstDue: (c) => (c.data.kind === 'breach' ? { hours: 72 } : { days: 30 }),
    steps: {
      handle: {
        label: 'Handle data protection case', owner: () => R3,
        actions: {
          complete: { label: 'Request completed', to: 'done', outcome: 'completed', needsNote: true, when: (c) => c.data.kind === 'request' },
          refuse: { label: 'Refuse request', to: 'rejected', outcome: 'refused', needsNote: true, when: (c) => c.data.kind === 'request' },
          escalate: { label: 'Send breach to Risk & Compliance Manager', to: 'decide', needsNote: true, when: (c) => c.data.kind === 'breach' },
        },
      },
      decide: {
        label: 'Decide on breach notification', owner: () => R1, due: { keep: true },
        actions: {
          notified: { label: 'Authority notified', to: 'done', outcome: 'authority-notified', needsNote: true },
          not_notifiable: { label: 'Not notifiable', to: 'done', outcome: 'not-notifiable', needsNote: true },
        },
      },
    },
  },

  BNK: {
    code: 'BNK', name: 'Bank-detail change', raisers: null,
    excludeFromData: ['managedBy'],
    data: z.object({
      partyType: z.enum(['vendor', 'crew']),
      partyName: text(200),
      partyRef: z.string().trim().max(100).optional(),
      // Only a masked account (e.g. ****4821) is ever stored in a workflow.
      newAccountMasked: z.string().trim().min(4).max(40)
        .refine((s) => (s.match(/\d/g) ?? []).length <= 4, 'Store only the last 4 digits, e.g. ****4821'),
      managedBy: z.string().uuid().optional(),
    }),
    first: () => 'verify',
    steps: {
      verify: {
        label: 'Verify by call-back', owner: () => R3, due: { days: 2 },
        actions: {
          verified: { label: 'Verified by call-back', to: 'done', outcome: 'verified', needsNote: true },
          reject: { label: 'Reject change', to: 'rejected', outcome: 'rejected', needsNote: true },
        },
      },
    },
  },
};

export interface Verdict {
  ok: true; to: string; ended: End | null; outcome: string | null; sets: Record<string, unknown> | null;
}
export interface Refusal { ok: false; status: 400 | 403 | 409; message: string }

/** Pure check of one action against the record's step. Who may act is checked by the caller. */
export function decideStep(def: WorkflowDef, step: string, action: string, c: Ctx,
  input: { note?: string; evidence?: unknown[] }): Verdict | Refusal {
  const s = def.steps[step];
  if (!s) return { ok: false, status: 409, message: 'This record is closed' };
  const a = s.actions[action];
  if (!a || (a.when && !a.when(c))) return { ok: false, status: 409, message: `"${action}" is not possible at step "${s.label}"` };
  if (a.needsNote && !(input.note && input.note.trim().length >= 5)) return { ok: false, status: 400, message: 'Please add a note (at least 5 characters)' };
  if (a.needsEvidence && !(input.evidence && input.evidence.length > 0)) return { ok: false, status: 400, message: 'Evidence is required for this step' };
  const merged: Ctx = { ...c, data: { ...c.data, ...(a.sets ?? {}) } };
  const to = typeof a.to === 'function' ? a.to(merged) : a.to;
  const ended: End | null = to === 'done' || to === 'rejected' ? to : null;
  return { ok: true, to, ended, outcome: ended ? (a.outcome ?? null) : null, sets: a.sets ?? null };
}

/** Actions open at a step, for the screen to offer. */
export function actionsAt(def: WorkflowDef, step: string, c: Ctx) {
  const s = def.steps[step];
  if (!s) return [];
  return Object.entries(s.actions).filter(([, a]) => !a.when || a.when(c))
    .map(([id, a]) => ({ id, label: a.label, needsNote: !!a.needsNote, needsEvidence: !!a.needsEvidence }));
}

export function dueAt(due: StepDef['due'] | undefined, data: Record<string, any>, current: Date | null, now = new Date()): Date | null {
  if (!due) return null;
  if (due.keep) return current;
  if (due.fromData) {
    const v = data[due.fromData];
    return v ? new Date(`${v}T23:59:59Z`) : null;
  }
  const ms = (due.hours ?? 0) * 3600_000 + (due.days ?? 0) * 86400_000;
  return new Date(now.getTime() + ms);
}
