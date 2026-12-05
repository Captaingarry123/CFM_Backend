/**
 * Every database call made for a request runs inside one transaction that first
 * tells PostgreSQL who is asking (client, user). Row-level security policies in
 * 001_core.sql read these settings, so a query can only ever see the caller's own
 * client's rows, even if the code forgets a WHERE clause.
 *
 * set_config(..., true) scopes the value to the transaction, so a pooled
 * connection never carries one request's identity into the next.
 */
import type { Db, Tx } from './pool.js';

export interface DbContext {
  clientId: string | null;
  userId: string | null;
}

export async function withContext<T>(db: Db, ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  try {
    await tx.query('begin');
    await tx.query(
      `select set_config('app.client_id', $1, true), set_config('app.user_id', $2, true)`,
      [ctx.clientId ?? '', ctx.userId ?? ''],
    );
    const result = await fn(tx);
    await tx.query('commit');
    return result;
  } catch (err) {
    await tx.query('rollback').catch(() => {});
    throw err;
  } finally {
    tx.release();
  }
}
