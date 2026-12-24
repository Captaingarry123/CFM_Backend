/** Pieces the workflow definitions of every department share. */
import { z } from 'zod';
import type { ActionDef, Owner, StepDef } from './definitions.js';

export const text = (max: number) => z.string().trim().min(2).max(max);
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const money = z.number().nonnegative().max(100_000_000);
export const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Currency is a 3-letter code, e.g. USD');
export const RAISER = (): Owner => ({ raiser: true });

/** Send back to the raiser, and the raiser's answers when it comes back. */
export const RETURN = (label = 'Return for more information'): ActionDef => ({ label, to: 'revise', needsNote: true });
export const REJECT: ActionDef = { label: 'Reject', to: 'rejected', outcome: 'rejected', needsNote: true };
export const reviseStep = (backTo: string, label = 'Answer and resubmit'): StepDef => ({
  label: 'Returned to you', owner: RAISER, due: { days: 3 },
  actions: {
    resubmit: { label, to: backTo, needsNote: true },
    withdraw: { label: 'Withdraw', to: 'rejected', outcome: 'withdrawn', needsNote: true },
  },
});
