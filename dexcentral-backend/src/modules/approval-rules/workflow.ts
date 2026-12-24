/** Which approval rules a client can set, and the workflow that changes them. Pure rules, no database. */
import { z } from 'zod';
import type { WorkflowDef } from '../workflow/definitions.js';
import { currency, money, REJECT } from '../workflow/parts.js';

const MD = 'md-director';

/** `perPosition`: each manager has an own limit. Otherwise one limit for everybody. */
export const RULES: Record<string, { name: string; perPosition: boolean; defaultApprover: string }> = {
  'spending-requests': { name: 'Spending in the budget', perPosition: true, defaultApprover: MD },
  'spending-unbudgeted': { name: 'Spending outside the budget', perPosition: true, defaultApprover: MD },
  gifts: { name: 'Gifts and hospitality', perPosition: false, defaultApprover: 'risk-compliance-manager' },
};

const changeSchema = z.object({
  ruleKey: z.string().refine((k) => k in RULES, 'Unknown rule'),
  currency,
  limitAmount: money.nullable().default(null),
  roleLimits: z.record(z.string().max(60), money).default({}),
  approverRole: z.string().max(60).nullable().default(null),
}).strict();
export type Change = z.infer<typeof changeSchema>;

export const LIMIT_WORKFLOW: WorkflowDef = {
  code: 'APL', name: 'Change of approval limits', raisers: ['client-admin'],
  ownRequest: true, skipVacant: true, refDepartment: 'raiser',
  data: z.object({ change: changeSchema, reason: z.string().trim().min(5, 'Please give a reason (at least 5 characters)').max(1000) }).strict(),
  prepare: (data) => ({ data, dedupeKey: `approval-rule:${data.change.ruleKey}` }),
  first: () => 'confirm',
  steps: {
    confirm: {
      label: 'Confirm the new limits', owner: () => MD, due: { days: 3 },
      actions: { approve: { label: 'Confirm', to: 'done', outcome: 'approved' }, reject: REJECT },
    },
  },
};
