/**
 * The client's own approval limits: which rules exist, who may have a limit, and
 * how a change is asked for (workflow APL) and applied.
 *
 *   GET /api/v2/admin/approval-rules   the rules, their open changes, and the positions that can have a limit
 *
 * A change is never saved directly. The client administrator raises an APL record
 * and the Managing Director confirms it: with one person, somebody could raise a
 * limit, have a request approved and lower the limit again.
 *
 * Nothing in code holds an amount. No limit means the strictest path.
 */
import type { FastifyInstance } from 'fastify';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, forbidden, HttpError } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { recordAudit } from '../audit/audit.service.js';
import type { ApprovalRule, WorkflowDef } from '../workflow/definitions.js';
import { MANAGEMENT_WORKFLOWS } from '../management/workflows.js';
import { RULES, type Change } from './workflow.js';

const MD = 'md-director';

interface Role { key: string; name: string; reportsTo: string | null; department: string; held: boolean }
async function loadRoles(tx: Tx): Promise<Map<string, Role>> {
  const { rows } = await tx.query<Role>(
    `select r.key, r.name, r.reports_to as "reportsTo", r.department_code as department,
            exists (select 1 from users u where u.role_key = r.key and u.status = 'active' and now() >= u.access_valid_from
                      and (u.access_valid_until is null or now() < u.access_valid_until)) as held
       from roles r order by r.level, r.name`);
  return new Map(rows.map((r) => [r.key, r]));
}

/** Everybody above a position that asks for money. The Managing Director has no limit. */
function limitPositions(roles: Map<string, Role>): Role[] {
  const above = new Set<string>();
  for (const raiser of MANAGEMENT_WORKFLOWS.MAR!.raisers!) {
    for (let key = roles.get(raiser)?.reportsTo ?? null; key && key !== MD; key = roles.get(key)?.reportsTo ?? null) above.add(key);
  }
  return [...roles.values()].filter((r) => above.has(r.key));
}

/** The rule as a person reads it, by label. Used for the approver's screen and the history. */
function describe(ruleKey: string, r: Omit<Change, 'ruleKey'> | null, roles: Map<string, Role>): Record<string, string> {
  const rule = RULES[ruleKey]!;
  const amount = (n: number | null | undefined) => (n === null || n === undefined ? 'No limit set' : `${r!.currency} ${n.toLocaleString('en-US')}`);
  const nameOf = (key: string) => roles.get(key)?.name ?? key;
  return {
    ...(rule.perPosition
      ? Object.fromEntries(limitPositions(roles).map((p) => [p.name, amount(r?.roleLimits[p.key])]))
      : { 'Limit for everybody': amount(r?.limitAmount) }),
    'Approver above the limits': nameOf(r?.approverRole ?? rule.defaultApprover),
  };
}

async function readRule(tx: Tx, key: string): Promise<ApprovalRule | null> {
  const { rows } = await tx.query(
    'select limit_amount, currency, approver_role, role_limits from approval_rules where rule_key = $1', [key]);
  const r = rows[0];
  return r ? { limitAmount: r.limit_amount === null ? null : Number(r.limit_amount), currency: r.currency, approverRole: r.approver_role, roleLimits: r.role_limits } : null;
}
export const ruleFor = async (tx: Tx, def: WorkflowDef, data: Record<string, any>): Promise<ApprovalRule | null> =>
  def.ruleKey ? readRule(tx, typeof def.ruleKey === 'string' ? def.ruleKey : def.ruleKey(data)) : null;

/** Checks a new change against the company's positions, and adds old and new values for the person who confirms it. */
export async function completeLimitChange(tx: Tx, data: Record<string, any>): Promise<Record<string, any>> {
  const change = data.change as Change;
  const rule = RULES[change.ruleKey]!;
  const roles = await loadRoles(tx);
  const open = await tx.query(`select ref from workflow_records where dedupe_key = $1 and status = 'open'`, [`approval-rule:${change.ruleKey}`]);
  if (open.rows[0]) throw new HttpError(409, `A change of this rule is still waiting: ${open.rows[0].ref}`, 'conflict');

  const positions = limitPositions(roles);
  const wrong = Object.keys(change.roleLimits).find((k) => !rule.perPosition || !positions.some((p) => p.key === k));
  if (wrong) throw badRequest(`This position cannot have a limit here: ${roles.get(wrong)?.name ?? wrong}`);
  if (rule.perPosition && change.limitAmount !== null) throw badRequest('Set the limit for each position');
  if (change.approverRole) {
    const approver = roles.get(change.approverRole);
    if (!approver || ['VSL', 'EXT', 'ADM'].includes(approver.department)) throw badRequest('Choose a shore position as the approver');
    if (!approver.held) throw badRequest(`Nobody holds the position ${approver.name} now, so it cannot be the approver`);
  }
  const before = describe(change.ruleKey, await readRule(tx, change.ruleKey), roles);
  const after = describe(change.ruleKey, change, roles);
  const figures = Object.entries(after).map(([label, value]) => ({
    key: label, label, value: before[label] === value ? `${value} (no change)` : `${value} (now: ${before[label]})`,
  }));
  if (figures.every((f) => f.value.endsWith('(no change)')) && (await readRule(tx, change.ruleKey))?.currency === change.currency) {
    throw badRequest('Nothing is different from the limits you have now');
  }
  return { ...data, figures };
}

/** Called by the workflow engine when the Managing Director confirms a change, in the same transaction. */
export async function applyLimitChange(tx: Tx, who: RequestIdentity, recordId: string, ref: string, data: Record<string, any>) {
  const c = data.change as Change;
  const roles = await loadRoles(tx);
  const before = await readRule(tx, c.ruleKey);
  await tx.query(
    `insert into approval_rules (client_id, rule_key, limit_amount, currency, approver_role, role_limits, updated_by)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (client_id, rule_key) do update set limit_amount = excluded.limit_amount, currency = excluded.currency,
       approver_role = excluded.approver_role, role_limits = excluded.role_limits, updated_by = excluded.updated_by, updated_at = now()`,
    [who.clientId, c.ruleKey, c.limitAmount, c.currency, c.approverRole, c.roleLimits, who.userId]);
  // The key only stops two open changes of one rule; a finished one must not block the next.
  await tx.query('update workflow_records set dedupe_key = null where id = $1', [recordId]);
  await recordAudit(tx, who, {
    entityType: 'approval_rule', entityId: c.ruleKey, action: 'set', reason: `${ref}: ${data.reason}`,
    before: before && describe(c.ruleKey, before, roles), after: describe(c.ruleKey, c, roles),
  });
}

export function registerApprovalRuleRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/v2/admin/approval-rules', async (req) => {
    const who = req.identity();
    if (!who.isClientAdmin && !who.readsAllDepartments && who.roleKey !== MD) throw forbidden();
    return withContext(db, who, async (tx) => {
      const roles = await loadRoles(tx);
      const { rows: saved } = await tx.query(
        `select rule_key as "key", limit_amount as "limitAmount", currency, approver_role as "approverRole", role_limits as "roleLimits", updated_at as "updatedAt"
           from approval_rules`);
      const { rows: open } = await tx.query(
        `select w.ref, w.created_at as "askedAt", u.full_name as "askedBy", w.data from workflow_records w join users u on u.id = w.raised_by
          where w.workflow = 'APL' and w.status = 'open'`);
      const items = Object.entries(RULES).map(([key, rule]) => {
        const s = saved.find((x) => x.key === key);
        const waiting = open.find((o) => o.data.change.ruleKey === key);
        return {
          key, ...rule,
          limitAmount: s?.limitAmount === null || s === undefined ? null : Number(s.limitAmount),
          currency: s?.currency ?? 'USD', approverRole: s?.approverRole ?? null, roleLimits: s?.roleLimits ?? {}, updatedAt: s?.updatedAt ?? null,
          waiting: waiting ? { ref: waiting.ref, askedAt: waiting.askedAt, askedBy: waiting.askedBy, figures: waiting.data.figures } : null,
        };
      });
      const brief = (r: Role) => ({ key: r.key, name: r.name, held: r.held });
      return {
        items,
        positions: limitPositions(roles).map(brief),
        approvers: [...roles.values()].filter((r) => r.held && !['VSL', 'EXT', 'ADM'].includes(r.department)).map(brief),
      };
    });
  });
}
