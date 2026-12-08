/**
 * Contract and job offer letter approval chain, chosen by Ganesh on 8 Dec 2026:
 *   Crewing Officer drafts -> Crew Superintendent checks -> Crewing Manager approves
 *   -> the crew member signs.
 *
 * This is the rule the server enforces. The frontend has a copy only to decide
 * which buttons to show (CFM_Frontend src/features/contracts/workflow.js); keep
 * both in step. "crew" is not a login role: it means "the person named on the
 * document", recognised by crew_members.user_id.
 */

export const STAGES = ['draft', 'supt_review', 'manager_approval', 'with_crew', 'signed', 'cancelled'] as const;
export type Stage = (typeof STAGES)[number];
export const FINAL_STAGES: readonly Stage[] = ['signed', 'cancelled'];

export type Actor = 'crewing-officer' | 'crew-supt' | 'crewing-manager' | 'crew';

interface ActionRule {
  label: string;
  allowed: Partial<Record<Actor, Stage[]>>;
  to: Stage;
  reason: boolean; // going backwards or stopping always needs a reason
}

const OPEN: Stage[] = ['draft', 'supt_review', 'manager_approval', 'with_crew'];

export const ACTIONS: Record<string, ActionRule> = {
  submit: { label: 'Submitted for check', allowed: { 'crewing-officer': ['draft'] }, to: 'supt_review', reason: false },
  supt_approve: { label: 'Checked by Superintendent', allowed: { 'crew-supt': ['supt_review'] }, to: 'manager_approval', reason: false },
  manager_approve: { label: 'Approved by Manager', allowed: { 'crewing-manager': ['manager_approval'] }, to: 'with_crew', reason: false },
  return: {
    label: 'Returned for changes',
    allowed: { 'crew-supt': ['supt_review'], 'crewing-manager': ['manager_approval'] },
    to: 'draft',
    reason: true,
  },
  record_signed: { label: 'Signed copy recorded', allowed: { 'crewing-officer': ['with_crew'], crew: ['with_crew'] }, to: 'signed', reason: false },
  crew_decline: { label: 'Declined by crew', allowed: { crew: ['with_crew'] }, to: 'draft', reason: true },
  cancel: { label: 'Cancelled', allowed: { 'crewing-officer': OPEN, 'crewing-manager': OPEN }, to: 'cancelled', reason: true },
};

export const ACTION_IDS = Object.keys(ACTIONS) as [string, ...string[]];

/** History labels for entries that are not chain actions. */
export const OTHER_LABELS: Record<string, string> = { create: 'Draft created', edit: 'Draft edited' };

/**
 * Decides an action. Returns the target stage, or an error message the user can act on.
 * `actors` is every capacity the user has on this document (their role, plus 'crew'
 * if they are the person named on it).
 */
export function decide(actionId: string, stage: Stage, actors: Actor[], reason: string | undefined):
  { ok: true; to: Stage } | { ok: false; status: 403 | 409 | 400; message: string } {
  const rule = ACTIONS[actionId];
  if (!rule) return { ok: false, status: 400, message: 'Unknown action' };
  if (FINAL_STAGES.includes(stage)) return { ok: false, status: 409, message: `This document is ${stage} and can no longer change` };
  const canAtAnyStage = actors.some((a) => rule.allowed[a]);
  const canNow = actors.some((a) => rule.allowed[a]?.includes(stage));
  if (!canNow) {
    return canAtAnyStage
      ? { ok: false, status: 409, message: `This action is not possible while the document is at stage "${stage}"` }
      : { ok: false, status: 403, message: 'Your role cannot take this action' };
  }
  if (rule.reason && String(reason ?? '').trim().length < 5) {
    return { ok: false, status: 400, message: 'Please give a reason (at least 5 characters)' };
  }
  return { ok: true, to: rule.to };
}
