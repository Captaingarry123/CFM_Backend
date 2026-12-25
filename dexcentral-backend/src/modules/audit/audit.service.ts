/**
 * Writing to the audit trail. Always call record() with the same transaction as
 * the change itself: if the change rolls back, so does its audit entry, and a
 * saved change can never be missing from the history.
 *
 * Hashing and the server timestamp are added by the database (audit_log_chain
 * trigger), so callers cannot set or forge them.
 */
import type { Tx } from '../../db/pool.js';
import type { RequestIdentity } from '../../shared/identity.js';

export interface AuditEntry {
  entityType: string;
  entityId: string;
  entityRef?: string | null;
  action: string;
  reason?: string | null;
  before?: unknown;
  after?: unknown;
  deviceTime?: string | null;
}

/** Fields never written to the audit trail, at any depth. */
const REDACTED_KEYS = new Set(['password', 'password_hash', 'passwordHash', 'currentPassword', 'pin', 'token']);

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = REDACTED_KEYS.has(k) ? '[redacted]' : redact(v);
    return out;
  }
  return value;
}

export async function recordAudit(tx: Tx, who: RequestIdentity, entry: AuditEntry): Promise<void> {
  await tx.query(
    `insert into audit_log
       (client_id, actor_user_id, actor_role, acting_for_user_id, entity_type, entity_id, entity_ref,
        action, reason, before, after, request_id, device_time, hash)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, '\\x00')`,
    [
      who.clientId,
      who.userId,
      who.roleKey,
      who.actingForUserId ?? null,
      entry.entityType,
      entry.entityId,
      entry.entityRef ?? null,
      entry.action,
      entry.reason ?? null,
      entry.before === undefined ? null : JSON.stringify(redact(entry.before)),
      entry.after === undefined ? null : JSON.stringify(redact(entry.after)),
      who.requestId,
      entry.deviceTime ?? null,
    ],
  );
}

export interface AuditRow {
  id: string;
  occurredAt: string;
  actorUserId: string | null;
  actorName: string | null;
  actorRole: string | null;
  actingForUserId: string | null;
  action: string;
  reason: string | null;
  before: unknown;
  after: unknown;
  entityRef: string | null;
  requestId: string | null;
  deviceTime: string | null;
}

/** History of one record, oldest first. Serves every History panel. */
export async function listAudit(tx: Tx, entityType: string, entityId: string): Promise<AuditRow[]> {
  const { rows } = await tx.query(
    `select a.id::text, a.occurred_at, a.actor_user_id, u.full_name as actor_name, a.actor_role,
            a.acting_for_user_id, a.action, a.reason, a.before, a.after, a.entity_ref, a.request_id, a.device_time
       from audit_log a
       left join users u on u.id = a.actor_user_id
      where a.entity_type = $1 and a.entity_id = $2
      order by a.id`,
    [entityType, entityId],
  );
  return rows.map((r) => ({
    id: r.id,
    occurredAt: r.occurred_at.toISOString(),
    actorUserId: r.actor_user_id,
    actorName: r.actor_name,
    actorRole: r.actor_role,
    actingForUserId: r.acting_for_user_id,
    action: r.action,
    reason: r.reason,
    before: r.before,
    after: r.after,
    entityRef: r.entity_ref,
    requestId: r.request_id,
    deviceTime: r.device_time ? r.device_time.toISOString() : null,
  }));
}
