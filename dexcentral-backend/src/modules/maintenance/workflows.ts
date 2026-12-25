/**
 * The two decisions of planned maintenance that belong in somebody's Live Inbox. Pure rules.
 *
 *   PMV  Maintenance job to verify   whoever did it -> the head of department, or the next one up
 *   PMP  Postpone a maintenance job  head of department on board -> Technical Superintendent
 *
 * Both start only from the PMS (`internal`), which checks the job first, and what is
 * decided is written to the job in the same transaction (maintenance/jobs.ts).
 */
import { z } from 'zod';
import type { WorkflowDef } from '../workflow/definitions.js';
import { day, REJECT, text } from '../workflow/parts.js';

export const MAINTENANCE_WORKFLOWS: Record<string, WorkflowDef> = {
  PMV: {
    code: 'PMV', name: 'Maintenance job to verify', raisers: null, internal: true,
    ownRequest: true, refDepartment: 'raiser', vessel: 'required',
    data: z.object({
      jobId: z.string().uuid(), jobRef: text(40), equipment: text(240), verifierRole: text(60),
      doneOn: day, findings: text(4000), statutory: z.boolean(),
    }).strict(),
    first: () => 'verify',
    steps: {
      verify: {
        label: 'Verify the job', owner: (c) => c.data.verifierRole, due: { days: 3 },
        actions: {
          verify: { label: 'Verified', to: 'done', outcome: 'verified' },
          // Ends here: the job is open again on board, and closing it again asks for a new verification.
          return: { label: 'Not accepted, do it again', to: 'rejected', outcome: 'returned', needsNote: true },
        },
      },
    },
  },
  PMP: {
    code: 'PMP', name: 'Postpone a maintenance job', raisers: null, internal: true,
    ownRequest: true, skipVacant: true, refDepartment: 'raiser', vessel: 'required',
    data: z.object({
      jobId: z.string().uuid(), jobRef: text(40), equipment: text(240), statutory: z.boolean(),
      dueNow: text(60), newDate: day.optional(), newHours: z.number().positive().optional(),
      dryDock: z.boolean(), reason: text(2000), precautions: text(2000),
    }).strict(),
    first: () => 'decide',
    steps: {
      decide: {
        label: 'Decide on the postponement', owner: () => 'tech-superintendent', due: { days: 3 },
        actions: {
          approve: { label: 'Approve', to: 'done', outcome: 'approved', when: (c) => !c.data.statutory },
          // The rule, not the company, sets this due date. The note says what class or flag agreed.
          approve_statutory: { label: 'Approve (note what class or flag agreed)', to: 'done', outcome: 'approved', needsNote: true, when: (c) => c.data.statutory },
          reject: REJECT,
        },
      },
    },
  },
};
