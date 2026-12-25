/**
 * Uploading and opening files, for every portal.
 *
 *   POST /api/v2/files       the content as application/octet-stream, its name URL-encoded in X-File-Name
 *                            -> { id, name, mediaType, size }
 *   GET  /api/v2/files/:id   the content
 *
 * WHY through the API and not straight to S3: the content is checked before it is
 * kept, and who may open a file follows from who may read its record at that moment.
 * The name is in a header because addresses are written to the request log, and a
 * name can hold a person's name.
 *
 * A file is handed out only after the virus scan found it clean (see store.ts):
 * 409 file_being_checked, 409 file_not_checked and 423 file_blocked otherwise.
 * A blocked file is kept, because it is evidence.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withContext } from '../../db/context.js';
import type { Db, Tx } from '../../db/pool.js';
import { badRequest, HttpError, notFound } from '../../shared/errors.js';
import type { RequestIdentity } from '../../shared/identity.js';
import { parse, uuid } from '../../shared/validation.js';
import { recordAudit } from '../audit/audit.service.js';
import { assertFormReadable } from '../forms/access.js';
import { assertJobReadable } from '../maintenance/jobs.js';
import { assertWorkflowAuditVisible } from '../workflow/workflow.routes.js';
import { cleanName, fileTypeOf } from './file-types.js';
import type { FileOwner } from './files.service.js';
import type { FileStore, ScanStatus } from './store.js';

export const MAX_BYTES = 10 * 1024 * 1024;

/** Throws not found unless the person may read the record the file belongs to. */
const READERS: Record<FileOwner, (tx: Tx, who: RequestIdentity, recordId: string) => Promise<void>> = {
  workflow_record: assertWorkflowAuditVisible,
  form_record: assertFormReadable,
  maintenance_job: assertJobReadable,
};

const REFUSED: Record<Exclude<ScanStatus, 'clean'>, HttpError> = {
  pending: new HttpError(409, 'This file is still being checked for viruses. Try again in a minute', 'file_being_checked'),
  unchecked: new HttpError(409, 'This file could not be checked for viruses, so it cannot be opened. If it has a password, upload it again without one', 'file_not_checked'),
  blocked: new HttpError(423, 'A virus was found in this file, so it cannot be opened', 'file_blocked'),
};

const keyOf = (clientId: string, fileId: string) => `${clientId}/${fileId}`;
const sha256Of = (content: Buffer) => createHash('sha256').update(content).digest('hex');

function nameFrom(header: unknown): string {
  try {
    return parse(z.string().min(1).max(2000), decodeURIComponent(String(header ?? '')));
  } catch {
    throw badRequest('The name of the file is missing');
  }
}

export function registerFileRoutes(app: FastifyInstance, db: Db, store: FileStore | undefined): void {
  const storage = () => {
    if (!store) throw new HttpError(503, 'Storing files is not set up on this server', 'files_unavailable');
    return store;
  };

  // Its own scope, so that only this route takes raw content.
  app.register(async (scope) => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    scope.post('/api/v2/files', { bodyLimit: MAX_BYTES, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
      const who = req.identity();
      const given = nameFrom(req.headers['x-file-name']);
      const content = req.body;
      if (!Buffer.isBuffer(content) || !content.length) throw badRequest('The file is empty');
      const type = fileTypeOf(content);
      if (!type) throw badRequest('Only PDF, JPG, PNG, Word (.docx) and Excel (.xlsx) files without macros can be uploaded');
      const file = { id: randomUUID(), name: cleanName(given, type), mediaType: type.mediaType, size: content.length };
      const sha256 = sha256Of(content);
      // The content first: a row without content would be a document that cannot be opened.
      await storage().put({ key: keyOf(who.clientId, file.id), content, mediaType: file.mediaType, sha256 });
      await withContext(db, who, async (tx) => {
        await tx.query(
          'insert into files (id, client_id, name, media_type, size_bytes, sha256, uploaded_by) values ($1, $2, $3, $4, $5, $6, $7)',
          [file.id, who.clientId, file.name, file.mediaType, file.size, sha256, who.userId]);
        await recordAudit(tx, who, { entityType: 'file', entityId: file.id, action: 'upload', after: { ...file, sha256 } });
      });
      reply.code(201);
      return file;
    });
  });

  app.get('/api/v2/files/:id', async (req, reply) => {
    const who = req.identity();
    const { id } = parse(z.object({ id: uuid }), req.params);
    const files = storage();
    // Refusals are thrown after the transaction, so that the attempt stays in the audit trail.
    const { file, scan } = await withContext(db, who, async (tx) => {
      const { rows } = await tx.query('select * from files where id = $1', [id]);
      const f = rows[0];
      if (!f) throw notFound('File not found');
      if (f.entity_type) await READERS[f.entity_type as FileOwner](tx, who, f.entity_id);
      else if (f.uploaded_by !== who.userId) throw notFound('File not found');
      let status: ScanStatus = f.scan_status;
      if (status === 'pending' || status === 'unchecked') {
        status = await files.scanStatus(keyOf(who.clientId, id));
        if (status !== f.scan_status) await tx.query('update files set scan_status = $2 where id = $1', [id, status]);
      }
      if (status !== 'pending') {
        await recordAudit(tx, who, {
          entityType: 'file', entityId: id, action: status === 'clean' ? 'open' : 'open_refused',
          after: { name: f.name, scan: status, entityType: f.entity_type, entityId: f.entity_id },
        });
      }
      return { file: f, scan: status };
    });
    if (scan !== 'clean') throw REFUSED[scan];
    const content = await files.get(keyOf(who.clientId, id));
    if (sha256Of(content) !== file.sha256) throw new Error(`Stored content of file ${id} does not match its checksum`);
    return reply
      .header('content-type', file.media_type)
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
      .header('cache-control', 'private, no-store')
      .send(content);
  });
}
