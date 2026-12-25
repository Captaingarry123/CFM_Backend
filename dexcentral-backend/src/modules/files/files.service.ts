/**
 * Tying uploaded files to the record they belong to. Every module that takes files
 * calls attachFiles in the transaction that saves its record, and adds its read
 * check to READERS in files.routes.ts.
 */
import { z } from 'zod';
import type { Tx } from '../../db/pool.js';
import { badRequest } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { uuid } from '../../shared/validation.js';

export const MAX_FILES = 20;
export type FileOwner = 'workflow_record' | 'form_record' | 'maintenance_job';

/** As a request names its files. */
export const fileRefs = z.array(z.object({ fileId: uuid }).strict()).max(MAX_FILES);

export interface AttachedFile { fileId: string; name: string; sha256: string }

/**
 * Attaches the caller's own uploads to a record and returns them in the order given.
 * Files already on this same record are fine, so a returned form can be sent again.
 */
export async function attachFiles(tx: Tx, who: RequestIdentity, fileIds: string[], ownerType: FileOwner, ownerId: string): Promise<AttachedFile[]> {
  const ids = [...new Set(fileIds)];
  if (!ids.length) return [];
  await tx.query(
    `update files set entity_type = $1, entity_id = $2, attached_at = now()
      where id = any($3::uuid[]) and uploaded_by = $4 and entity_id is null`, [ownerType, ownerId, ids, who.userId]);
  const { rows } = await tx.query<{ id: string; name: string; sha256: string }>(
    'select id, name, sha256 from files where id = any($1::uuid[]) and entity_type = $2 and entity_id = $3', [ids, ownerType, ownerId]);
  if (rows.length !== ids.length) throw badRequest('A file is missing or already belongs to another record. Add it again');
  const byId = new Map(rows.map((f) => [f.id, f]));
  return ids.map((id) => ({ fileId: id, name: byId.get(id)!.name, sha256: byId.get(id)!.sha256 }));
}
