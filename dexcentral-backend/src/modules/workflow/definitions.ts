/**
 * The cross-department workflows from the Risk & Compliance brief (24 Dec 2026),
 * matched to the R1–R3 screens' workflow catalogue (CFM_Frontend PR 6).
 *
 * Each workflow is a list of steps. A step is owned by a role in any department, by
 * the person who raised the record, or by one named person (tasks, escalations). It
 * has a due time and offers actions. An action may carry a form (`values`, validated
 * here) whose answers are merged into the record's data and kept in its history.
 * This file is pure rules, no database, so the rules can be read and tested on their own.
 *
 *   RTA  Risk treatment action   R1 assigns -> owner implements (evidence) -> R1 verifies
 *   GFT  Gift / interest         R3 reviews -> R1 approves above the client's limit, or any conflict
 *   SCR  Sanctions / KYC check   R3 screens -> R1 decides a match (suspend / blacklist) -> R3 updates the record
 *   DPR  Data protection         R3 records -> R1 reviews a breach (72 h clock) -> R3 responds and closes
 *   BNK  Bank-detail change      R3 verifies by call-back before anything is paid to the new account
 *   KCH  Indicator limit change  R2 proposes -> R1 approves
 *   RRP  Monthly risk report     R2 drafts -> R1 reviews and publishes
 *   RRC  Recommendation          R2 or R3 recommends -> R1 decides
 *   TSK  Task                    assigner -> assignee acknowledges, does it -> assigner verifies
 *   ESC  Escalation              raiser -> senior person acknowledges, resolves -> raiser confirms
 *   DRP, MAR, OFH                reporting to management, see management/workflows.ts
 *   PMV, PMP                     planned maintenance, see maintenance/workflows.ts
 *   APL  Approval limit change   client administrator asks -> Managing Director confirms, see approval-rules/
 *
 * Who may never decide (enforced in workflow.routes.ts, whatever the roles say):
 *   - the person who raised the record, when it is their own declaration or request
 *     (GFT, BNK), on any step not given back to them;
 *   - the person who took the previous step, unless the step continues their own work
 *     (acknowledge then do);
 *   - anyone named in excluded_deciders, e.g. the buyer who manages the vendor.
 */
import { z } from 'zod';
import { LIMIT_WORKFLOW } from '../approval-rules/workflow.js';
import { MAINTENANCE_WORKFLOWS } from '../maintenance/workflows.js';
import { MANAGEMENT_WORKFLOWS } from '../management/workflows.js';
import { currency, day, money, RAISER, REJECT, RETURN, reviseStep, text } from './parts.js';

export const R1 = 'risk-compliance-manager';
export const R2 = 'risk-analyst';
export const R3 = 'compliance-officer';

export interface ApprovalRule { limitAmount: number | null; currency: string; approverRole: string | null; /** Limit of each approving position. */ roleLimits: Record<string, number> }

export interface Ctx {
  data: Record<string, any>;
  /** The client's approval rule for this workflow, if it has set one. */
  rule: ApprovalRule | null;
  /** The position that owns the current step, when there is one. */
  ownerRole?: string | null;
}

/**
 * Who owns a step: a role key, the raiser, the raiser's manager, the next position up whose
 * own limit covers the amount, or the user id held in a data field.
 */
export type Owner = string | { raiser: true } | { managerOfRaiser: true } | { aboveLimit: true } | { userFromData: string };

export interface ActionDef {
  label: string;
  to: string | ((c: Ctx) => string);
  /** Outcome stored on the record when this action ends it. */
  outcome?: string | ((c: Ctx) => string);
  needsNote?: boolean;
  needsEvidence?: boolean;
  /** The step's form. Its answers are validated, merged into data and kept in history. */
  values?: z.ZodObject<any>;
  /** Fixed fields merged into the record's data. */
  sets?: Record<string, unknown>;
  /** Only offered when this holds (e.g. "escalate" only for a breach). */
  when?: (c: Ctx) => boolean;
  /** What is wrong with the answers together with the record's data, or null. */
  check?: (c: Ctx) => string | null;
}

export interface StepDef {
  label: string;
  owner: (c: Ctx) => Owner;
  /** Due time when the record enters the step. keep = leave the record's current due time. */
  due?: { hours?: number; days?: number; fromData?: string; keep?: boolean; from?: string };
  /** The same person may take this step right after the previous one (acknowledge, then do). */
  continuesPrevious?: boolean;
  actions: Record<string, ActionDef>;
}

export interface WorkflowDef {
  code: string;
  name: string;
  /** null = anyone signed in may raise it (department modules also raise it automatically). */
  raisers: string[] | null;
  /** Started only by its own module, never directly by a person. */
  internal?: boolean;
  /** Key in approval_rules that sets this workflow's limit and approver. */
  ruleKey?: string | ((data: Record<string, any>) => string);
  data: z.ZodTypeAny;
  first: (c: Ctx) => string;
  firstDue?: (c: Ctx) => StepDef['due'];
  steps: Record<string, StepDef>;
  /**
   * true when the record is the raiser's own declaration or request (a gift they
   * received, a bank change they asked for): the raiser never decides it, and a step
   * owned by the raiser's own role goes one level up. Default false: raising is
   * starting work (R3 screening a party, R1 assigning an action), and the raiser
   * may take later steps, subject to the previous-step rule.
   */
  ownRequest?: boolean;
  /** data fields holding a user id that must never decide (e.g. who manages the vendor). */
  excludeFromData?: string[];
  /** A step owned by a position nobody holds goes to the next position up (management/reporting-line.ts). */
  skipVacant?: boolean;
  /** Reference numbers start with the raiser's department. Default: RSK. */
  refDepartment?: 'raiser';
  /** The record is about a vessel the raiser must be responsible for. */
  vessel?: 'required' | 'optional';
  /** Positions that may read the record without owning a step, from the start or once it is done. */
  readers?: { when: 'raised' | 'done'; roles: (c: Ctx) => string[] };
  /** Rules that need to know who raises it. May complete the data; dedupeKey allows one open or done record. */
  prepare?: (data: Record<string, any>, raiser: { id: string; role: string; scope: string }) =>
    { data: Record<string, any>; dedupeKey?: string } | { error: string };
}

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
    code: 'RTA', name: 'Risk treatment action', raisers: [R1],
    data: z.object({
      ownerRole: z.string().min(2).max(60),
      riskId: z.string().trim().max(20).optional(),
      indicatorId: z.string().trim().max(20).optional(),
      priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
      action: text(2000),
      measure: z.string().trim().max(1000).optional(),
      dueDate: day,
    }).strict(),
    first: () => 'implement',
    steps: {
      implement: {
        label: 'Implement risk action', owner: (c) => c.data.ownerRole, due: { fromData: 'dueDate' },
        actions: {
          implemented: {
            label: 'Mark implemented', to: 'verify', needsEvidence: true,
            values: z.object({
              result: z.enum(['implemented', 'partly-implemented']),
              workDone: text(4000),
              newDueDate: day.optional(),
            }),
          },
          return: { label: 'Return to Risk & Compliance', to: 'reassign', needsNote: true },
        },
      },
      reassign: {
        label: 'Action returned by owner', owner: RAISER, due: { days: 3 },
        actions: {
          resend: {
            label: 'Send again', to: 'implement', needsNote: true,
            values: z.object({ ownerRole: z.string().min(2).max(60), action: text(2000), dueDate: day }).partial(),
          },
          cancel: { label: 'Cancel action', to: 'rejected', outcome: 'cancelled', needsNote: true },
        },
      },
      verify: {
        label: 'Verify effectiveness', owner: RAISER, due: { days: 5 },
        actions: {
          verified: { label: 'Verified', to: 'done', outcome: 'verified', values: z.object({ effective: text(2000) }) },
          return: { label: 'Return to owner', to: 'implement', needsNote: true },
        },
      },
    },
  },

  GFT: {
    code: 'GFT', name: 'Gift, hospitality or interest declaration', raisers: null, ruleKey: 'gifts', ownRequest: true,
    data: z.object({
      declarationType: z.enum(['gift', 'hospitality', 'conflict-of-interest']),
      offeredBy: text(200),
      description: text(2000),
      value: money,
      currency,
      accepted: z.boolean(),
      relationship: z.string().trim().max(500).optional(),
      date: day.optional(),
      openBusiness: z.boolean().optional(),
    }).strict().transform((d) => ({ ...d, conflict: d.declarationType === 'conflict-of-interest' })),
    first: () => 'review',
    steps: {
      review: {
        label: 'Review declaration', owner: () => R3, due: { days: 3 },
        actions: {
          no_conflict: {
            label: 'No conflict', to: (c) => (giftNeedsApproval(c) ? 'approve' : 'done'), outcome: 'accepted',
            values: z.object({ comment: text(2000) }),
          },
          conflict: {
            label: 'Conflict: remove from related purchases', to: 'approve', sets: { conflict: true },
            values: z.object({ comment: text(2000), vendorRef: z.string().trim().max(100).optional() }),
          },
          return: RETURN(),
          reject: REJECT,
        },
      },
      revise: reviseStep('review'),
      approve: {
        label: 'Approve declaration', owner: (c) => c.rule?.approverRole ?? R1, due: { days: 3 },
        actions: { approve: { label: 'Approve', to: 'done', outcome: 'approved' }, return: RETURN(), reject: REJECT },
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
      trigger: z.enum(['new-party', 'annual-rescreen', 'ownership-change', 'sanctions-update']).default('new-party'),
    }).strict(),
    first: () => 'screen',
    steps: {
      screen: {
        label: 'Screen party', owner: () => R3, due: { days: 2 },
        actions: {
          clear: {
            label: 'Clear', to: 'done', outcome: 'clear', needsEvidence: true,
            values: z.object({ listsChecked: z.array(z.string().max(60)).min(1).max(20), nextScreening: day }),
          },
          possible_match: {
            label: 'Possible or true match', to: 'decide', needsEvidence: true,
            values: z.object({ listsChecked: z.array(z.string().max(60)).min(1).max(20), matchDetails: text(4000) }),
          },
        },
      },
      decide: {
        label: 'Decide on the match', owner: () => R1, due: { days: 1 },
        actions: {
          false_positive: { label: 'False positive: clear', to: 'update', sets: { decision: 'clear' }, values: z.object({ decisionReason: text(2000) }) },
          suspend: { label: 'Suspend party', to: 'update', sets: { decision: 'suspended' }, values: z.object({ decisionReason: text(2000) }) },
          blacklist: { label: 'Blacklist party', to: 'update', sets: { decision: 'blacklisted' }, values: z.object({ decisionReason: text(2000) }) },
          return: { label: 'Return to Compliance Officer', to: 'screen', needsNote: true },
        },
      },
      update: {
        label: 'Update party record', owner: () => R3, due: { days: 1 },
        actions: {
          updated: {
            label: 'Party record updated', to: 'done', outcome: (c) => c.data.decision,
            values: z.object({ nextScreening: day.optional() }),
          },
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
      receivedOn: z.string().datetime({ offset: true }).optional(),
      peopleAffected: z.number().int().min(0).max(1_000_000).optional(),
    }).strict(),
    first: () => 'assess',
    // A breach must be assessed with R1 within 72 hours, a request answered within 30 days,
    // counted from when it was received (not when it was typed in).
    firstDue: (c) => (c.data.kind === 'breach' ? { hours: 72, from: 'receivedOn' } : { days: 30, from: 'receivedOn' }),
    steps: {
      assess: {
        label: 'Record and assess', owner: () => R3,
        actions: {
          escalate: {
            label: 'Send breach to Risk & Compliance Manager', to: 'review', when: (c) => c.data.kind === 'breach',
            values: z.object({ breachRisk: z.enum(['low', 'medium', 'high']), containment: text(4000), recordsAffected: z.number().int().min(0).optional() }),
          },
          respond: { label: 'Respond and close', to: 'done', outcome: 'completed', when: (c) => c.data.kind === 'request', values: z.object({ outcome: text(2000) }) },
          refuse: { label: 'Refuse request', to: 'rejected', outcome: 'refused', needsNote: true, when: (c) => c.data.kind === 'request' },
        },
      },
      review: {
        label: 'Review breach', owner: () => R1, due: { keep: true },
        actions: {
          notify: { label: 'Notify the authority', to: 'respond', sets: { notification: 'authority-notified' }, needsNote: true },
          no_notification: { label: 'Not notifiable', to: 'respond', sets: { notification: 'not-notifiable' }, needsNote: true },
          return: { label: 'Return to Compliance Officer', to: 'assess', needsNote: true },
        },
      },
      respond: {
        label: 'Respond and close', owner: () => R3, due: { days: 3 },
        actions: { close: { label: 'Close', to: 'done', outcome: (c) => c.data.notification, values: z.object({ outcome: text(2000) }) } },
      },
    },
  },

  BNK: {
    code: 'BNK', name: 'Bank-detail change', raisers: null, ownRequest: true,
    excludeFromData: ['managedBy'],
    data: z.object({
      partyType: z.enum(['vendor', 'crew']),
      partyName: text(200),
      partyRef: z.string().trim().max(100).optional(),
      // Only a masked account (e.g. ****4821) is ever stored in a workflow.
      newAccountMasked: z.string().trim().min(4).max(40)
        .refine((s) => (s.match(/\d/g) ?? []).length <= 4, 'Store only the last 4 digits, e.g. ****4821'),
      managedBy: z.string().uuid().optional(),
    }).strict(),
    first: () => 'verify',
    steps: {
      verify: {
        label: 'Verify by call-back', owner: () => R3, due: { days: 2 },
        actions: {
          verified: {
            label: 'Verified by call-back', to: 'done', outcome: 'verified',
            values: z.object({ calledNumber: z.string().trim().min(5).max(40), contactName: text(200), calledAt: z.string().datetime({ offset: true }) }),
          },
          reject: REJECT,
        },
      },
    },
  },

  KCH: {
    code: 'KCH', name: 'Indicator limit change', raisers: [R2],
    data: z.object({ indicatorId: z.string().trim().min(2).max(20), amber: z.number().nullable(), red: z.number(), rationale: text(2000) }).strict(),
    first: () => 'approve',
    steps: {
      approve: { label: 'Approve change', owner: () => R1, due: { days: 3 }, actions: { approve: { label: 'Approve', to: 'done', outcome: 'approved' }, return: RETURN(), reject: REJECT } },
      revise: reviseStep('approve'),
    },
  },

  RRP: {
    code: 'RRP', name: 'Monthly risk report', raisers: [R2],
    readers: { when: 'done', roles: () => ['md-director'] },
    data: z.object({
      period: z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM'),
      summary: z.string().trim().max(8000).optional(),
      keyMessages: z.string().trim().max(8000).optional(),
      changes: z.string().trim().max(8000).optional(),
      overdueActions: z.string().trim().max(8000).optional(),
    }).strict(),
    first: () => 'publish',
    steps: {
      publish: { label: 'Review and publish', owner: () => R1, due: { days: 3 }, actions: { publish: { label: 'Publish to the Managing Director', to: 'done', outcome: 'published', values: z.object({ finalMessages: z.string().trim().max(8000).optional() }) }, return: RETURN() } },
      revise: reviseStep('publish'),
    },
  },

  RRC: {
    code: 'RRC', name: 'Recommendation to the Risk & Compliance Manager', raisers: [R2, R3],
    data: z.object({
      about: text(300), recommendation: text(4000), urgency: z.enum(['routine', 'soon', 'urgent']),
      riskId: z.string().trim().max(20).optional(),
      evidenceText: z.string().trim().max(8000).optional(),
      ownerRole: z.string().min(2).max(60).optional(),
    }).strict(),
    first: () => 'decide',
    steps: {
      decide: {
        label: 'Decide', owner: () => R1, due: { days: 2 },
        actions: {
          agree: { label: 'Agree', to: 'done', outcome: 'agreed', values: z.object({ comment: text(2000) }) },
          decline: { label: 'Decline', to: 'done', outcome: 'declined', values: z.object({ comment: text(2000) }) },
          return: RETURN(),
        },
      },
      revise: reviseStep('decide'),
    },
  },

  TSK: {
    code: 'TSK', name: 'Task', raisers: null,
    data: z.object({
      task: text(2000), assigneeId: z.string().uuid(), dueDate: day,
      priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
      instructions: z.string().trim().max(8000).optional(),
      relatedRef: z.string().trim().max(40).optional(),
    }).strict(),
    first: () => 'acknowledge',
    steps: {
      acknowledge: {
        label: 'Acknowledge', owner: () => ({ userFromData: 'assigneeId' }), due: { hours: 4 },
        actions: {
          acknowledge: { label: 'Acknowledge', to: 'do', values: z.object({ acknowledgement: z.string().trim().max(1000).optional() }) },
          return: { label: 'Return to assigner', to: 'verify', needsNote: true },
        },
      },
      do: {
        label: 'Do and close out', owner: () => ({ userFromData: 'assigneeId' }), due: { fromData: 'dueDate' }, continuesPrevious: true,
        actions: { close_out: { label: 'Close out', to: 'verify', values: z.object({ workDone: text(4000) }) } },
      },
      verify: {
        label: 'Verify and close', owner: RAISER, due: { days: 2 },
        actions: {
          verified: { label: 'Verified and closed', to: 'done', outcome: 'done' },
          return: { label: 'Return to assignee', to: 'do', needsNote: true },
        },
      },
    },
  },

  ESC: {
    code: 'ESC', name: 'Escalation', raisers: null,
    data: z.object({
      subject: text(300), why: text(4000), escalateToId: z.string().uuid(),
      relatedRef: z.string().trim().max(40).optional(),
      priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
      details: z.string().trim().max(8000).optional(),
    }).strict(),
    first: () => 'acknowledge',
    steps: {
      acknowledge: {
        label: 'Acknowledge', owner: () => ({ userFromData: 'escalateToId' }), due: { hours: 4 },
        actions: { acknowledge: { label: 'Acknowledge', to: 'resolve', values: z.object({ acknowledgement: z.string().trim().max(1000).optional() }) } },
      },
      resolve: {
        label: 'Resolve or decide', owner: () => ({ userFromData: 'escalateToId' }), due: { days: 2 }, continuesPrevious: true,
        actions: {
          resolve: { label: 'Resolve', to: 'confirm', values: z.object({ decision: text(300), resolution: text(4000) }) },
          return: { label: 'Return for information', to: 'confirm', needsNote: true },
          escalate_further: { label: 'Escalate further', to: 'acknowledge', needsNote: true, values: z.object({ escalateToId: z.string().uuid() }) },
        },
      },
      confirm: {
        label: 'Confirm resolution', owner: RAISER, due: { days: 1 },
        actions: {
          confirmed: { label: 'Confirm and close', to: 'done', outcome: 'resolved' },
          reopen: { label: 'Not resolved', to: 'resolve', needsNote: true },
        },
      },
    },
  },

  ...MANAGEMENT_WORKFLOWS,
  ...MAINTENANCE_WORKFLOWS,
  APL: LIMIT_WORKFLOW,
};

/** data fields whose user must be more senior than the raiser, checked when they are set. */
export const SENIOR_TO_RAISER: Record<string, string> = { ESC: 'escalateToId' };
/** data fields naming a person the raiser assigns work to. */
export const ASSIGNEE_FIELD: Record<string, string> = { TSK: 'assigneeId' };

export interface Verdict {
  ok: true; to: string; ended: 'done' | 'rejected' | null; outcome: string | null; data: Record<string, any>; answers: Record<string, unknown>;
}
export interface Refusal { ok: false; status: 400 | 409; message: string; details?: unknown }

/** Pure check of one action against the record's step. Who may act is checked by the caller. */
export function decideStep(def: WorkflowDef, step: string, action: string, c: Ctx,
  input: { note?: string; evidence?: unknown[]; values?: unknown }): Verdict | Refusal {
  const s = def.steps[step];
  if (!s) return { ok: false, status: 409, message: 'This record is closed' };
  const a = s.actions[action];
  if (!a || (a.when && !a.when(c))) return { ok: false, status: 409, message: `"${action}" is not possible at step "${s.label}"` };
  if (a.needsNote && !(input.note && input.note.trim().length >= 5)) return { ok: false, status: 400, message: 'Please add a note (at least 5 characters)' };
  if (a.needsEvidence && !(input.evidence && input.evidence.length > 0)) return { ok: false, status: 400, message: 'Upload the document for this step' };
  let answers: Record<string, unknown> = {};
  if (a.values) {
    const r = a.values.strict().safeParse(input.values ?? {});
    if (!r.success) {
      return { ok: false, status: 400, message: 'Some fields are missing or invalid',
        details: r.error.issues.map((i) => ({ field: `values.${i.path.join('.')}`, message: i.message })) };
    }
    answers = Object.fromEntries(Object.entries(r.data as Record<string, unknown>).filter(([, v]) => v !== undefined));
  } else if (input.values && Object.keys(input.values as object).length > 0) {
    return { ok: false, status: 400, message: 'This step takes no form values' };
  }
  const data = { ...c.data, ...answers, ...(a.sets ?? {}) };
  const merged: Ctx = { ...c, data };
  const problem = a.check?.(merged);
  if (problem) return { ok: false, status: 400, message: problem };
  const to = typeof a.to === 'function' ? a.to(merged) : a.to;
  const ended = to === 'done' || to === 'rejected' ? to : null;
  const outcome = ended ? (typeof a.outcome === 'function' ? a.outcome(merged) : (a.outcome ?? null)) : null;
  return { ok: true, to, ended, outcome, data, answers };
}

/** Actions open at a step, for the screen to offer, with the form fields each one takes. */
export function actionsAt(def: WorkflowDef, step: string, c: Ctx) {
  const s = def.steps[step];
  if (!s) return [];
  return Object.entries(s.actions).filter(([, a]) => !a.when || a.when(c))
    .map(([id, a]) => ({ id, label: a.label, needsNote: !!a.needsNote, needsEvidence: !!a.needsEvidence, fields: a.values ? Object.keys(a.values.shape) : [] }));
}

export function dueAt(due: StepDef['due'] | undefined, data: Record<string, any>, current: Date | null, now = new Date()): Date | null {
  if (!due) return null;
  if (due.keep) return current;
  if (due.fromData) {
    const v = data[due.fromData];
    return v ? new Date(`${v}T23:59:59Z`) : null;
  }
  const ms = (due.hours ?? 0) * 3600_000 + (due.days ?? 0) * 86400_000;
  // `from`: count from a time in the data (e.g. when a breach was received), else from now.
  const start = due.from && data[due.from] ? new Date(data[due.from]) : now;
  return new Date(start.getTime() + ms);
}
