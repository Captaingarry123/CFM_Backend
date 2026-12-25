/** Uploaded files: what is accepted, who may open them, and that they stay with their record. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '../src/db/context.js';
import { cleanName, fileTypeOf } from '../src/modules/files/file-types.js';
import { s3Store, type FileStore, type ScanStatus } from '../src/modules/files/store.js';
import { ago, as, login, PASSWORD, PDF, seedClient, startTestApp, upload, type TestEnv } from './helpers.js';

const zip = (...parts: string[]) => Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from(parts.join('\0'))]);
const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');
const pdf = fileTypeOf(PDF)!;

describe('what a file is', () => {
  it('is decided from its content', () => {
    expect(pdf.mediaType).toBe('application/pdf');
    expect(fileTypeOf(PNG)?.mediaType).toBe('image/png');
    expect(fileTypeOf(Buffer.from('ffd8ffe0', 'hex'))?.mediaType).toBe('image/jpeg');
    expect(fileTypeOf(zip('word/document.xml'))?.extensions).toEqual(['docx']);
    expect(fileTypeOf(zip('xl/workbook.xml'))?.extensions).toEqual(['xlsx']);
    for (const refused of [zip('word/document.xml', 'word/vbaProject.bin'), zip('run.exe'), Buffer.from('MZ program'), Buffer.from('<html>')]) {
      expect(fileTypeOf(refused)).toBeNull();
    }
  });
  it('its name loses folders and hidden characters and gets the ending that fits', () => {
    expect(cleanName('C:\\scans\\Report.PDF', pdf)).toBe('Report.PDF');
    expect(cleanName('../../etc/passwd', pdf)).toBe('passwd.pdf');
    expect(cleanName('scan\u202efdp.exe', pdf)).toBe('scanfdp.exe.pdf');
    expect(cleanName('Ναυτιλία 船.pdf', pdf)).toBe('Ναυτιλία 船.pdf');
    expect(cleanName(`${'x'.repeat(300)}.pdf`, pdf)).toHaveLength(94);
  });
});

describe('S3', () => {
  const tagged = (value?: string) => s3Store('docs', { send: async () => ({ TagSet: value ? [{ Key: 'GuardDutyMalwareScanStatus', Value: value }] : [] }) } as any).scanStatus('k');
  it('reads the result of the virus scan from the tag', async () => {
    expect(await tagged()).toBe('pending');
    expect(await tagged('NO_THREATS_FOUND')).toBe('clean');
    expect(await tagged('THREATS_FOUND')).toBe('blocked');
    for (const other of ['UNSUPPORTED', 'ACCESS_DENIED', 'FAILED']) expect(await tagged(other)).toBe('unchecked');
  });
  it('stores the content with its checksum', async () => {
    const sent: any[] = [];
    const store = s3Store('docs', { send: async (c: any) => { sent.push(c.input); return { Body: { transformToByteArray: async () => PDF } }; } } as any);
    await store.put({ key: 'c/f', content: PDF, mediaType: 'application/pdf', sha256: 'ab'.repeat(32) });
    expect(sent[0]).toMatchObject({ Bucket: 'docs', Key: 'c/f', ContentType: 'application/pdf', ChecksumSHA256: Buffer.from('ab'.repeat(32), 'hex').toString('base64') });
    expect((await store.get('c/f')).equals(PDF)).toBe(true);
  });
});

describe('uploading and opening', () => {
  let env: TestEnv;
  let clientId: string;
  let scan: ScanStatus = 'clean';
  const kept = new Map<string, Buffer>();
  const store: FileStore = {
    put: async (f) => { kept.set(f.key, f.content); },
    get: async (key) => kept.get(key)!,
    scanStatus: async () => scan,
  };
  const tok: Record<string, string> = {};
  const call = (who: string, method: 'GET' | 'POST', url: string, payload?: unknown) =>
    env.app.inject({ method, url: `/api/v2${url}`, headers: as(tok[who]!), payload: payload as any });
  const open = (who: string, id: string) => call(who, 'GET', `/files/${id}`);
  const add = async (who: string, name?: string) => { const r = await upload(env.app, tok[who]!, name); expect(r.statusCode, r.body).toBe(201); return r.json().id as string; };
  const raise = (who: string, evidence: unknown) => call(who, 'POST', '/workflow-records', {
    workflow: 'SCR', title: 'Screen a port agent', data: { partyType: 'port-agent', partyName: 'Harbour Agency' }, evidence });
  const sql = (text: string, values: unknown[]) => withContext(env.owner, { clientId, userId: null }, (tx) => tx.query(text, values));
  const actions = async (id: string) =>
    (await sql(`select action from audit_log where entity_type = 'file' and entity_id = $1 order by id`, [id])).rows.map((r) => r.action);

  beforeAll(async () => {
    env = await startTestApp(store);
    const c = await seedClient(env.owner, 'F');
    clientId = c.clientId;
    const admin = (await login(env.app, c.adminEmail)).token!;
    for (const [name, roleKey] of [['Cody', 'compliance-officer'], ['Bella', 'buyer'], ['Theo', 'tech-director']] as const) {
      const email = `${name}.${clientId.slice(0, 8)}@files.test`.toLowerCase();
      const r = await env.app.inject({ method: 'POST', url: '/api/v2/admin/users', headers: as(admin),
        payload: { email, fullName: name, roleKey, temporaryPassword: PASSWORD, accessValidFrom: ago(1) } });
      expect(r.statusCode, r.body).toBe(201);
      tok[name] = (await login(env.app, email)).token!;
    }
    const other = await seedClient(env.owner, 'G');
    tok.stranger = (await login(env.app, other.adminEmail)).token!;
  });
  afterAll(async () => { await env.close(); });

  it('refuses what is not a document, too large, empty or without a name or sign-in', async () => {
    const send = (content: Buffer, name = 'report.pdf', token = tok.Bella!) => upload(env.app, token, name, content);
    expect((await send(Buffer.from('MZ program'))).json().message).toMatch(/Only PDF/);
    expect((await send(Buffer.alloc(0))).statusCode).toBe(400);
    expect((await send(PDF, '')).statusCode).toBe(400);
    expect((await send(Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]))).statusCode).toBe(413);
    expect((await send(PDF, 'a.pdf', 'nobody')).statusCode).toBe(401);
    expect(kept.size).toBe(0);
  });

  it('only this route takes raw content', async () => {
    const r = await env.app.inject({ method: 'POST', url: '/api/v2/workflow-records', payload: PDF, headers: { ...as(tok.Bella!), 'content-type': 'application/octet-stream' } });
    expect(r.statusCode).toBe(415);
  });

  it('is private to its uploader, then follows the record', async () => {
    const id = await add('Bella', 'Licence – Ø.pdf');
    const mine = await open('Bella', id);
    expect(mine.rawPayload.equals(PDF)).toBe(true);
    expect(mine.headers).toMatchObject({ 'content-type': 'application/pdf', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
    expect(mine.headers['content-disposition']).toBe("attachment; filename*=UTF-8''Licence%20%E2%80%93%20%C3%98.pdf");
    for (const who of ['Cody', 'Theo', 'stranger']) expect((await open(who, id)).statusCode).toBe(404);

    const rec = await raise('Bella', [{ fileId: id }]);
    expect(rec.statusCode, rec.body).toBe(201);
    expect(rec.json().history[0].evidence).toEqual([{ fileId: id, name: 'Licence – Ø.pdf' }]);
    expect((await open('Cody', id)).statusCode).toBe(200);
    for (const who of ['Theo', 'stranger']) expect((await open(who, id)).statusCode).toBe(404);
    expect(await actions(id)).toEqual(['upload', 'open', 'open']);
  });

  it('belongs to one record for good, and only its uploader can attach it', async () => {
    const id = await add('Bella');
    expect((await raise('Cody', [{ fileId: id }])).statusCode).toBe(400);
    expect((await raise('Bella', [{ name: 'report.pdf' }])).statusCode).toBe(400);
    expect((await raise('Bella', [{ fileId: id }])).statusCode).toBe(201);
    expect((await raise('Bella', [{ fileId: id }])).statusCode).toBe(400);
    await expect(sql(`update files set entity_id = gen_random_uuid() where id = $1`, [id])).rejects.toThrow('cannot be moved');
  });

  it('a screening is not finished without the report', async () => {
    const { id } = (await raise('Bella', [])).json();
    const clear = (evidence: unknown[]) => call('Cody', 'POST', `/workflow-records/${id}/actions`,
      { action: 'clear', values: { listsChecked: ['OFAC'], nextScreening: '2099-01-01' }, evidence });
    expect((await clear([])).json().message).toBe('Upload the document for this step');
    const report = await add('Cody', 'screening.pdf');
    const done = await clear([{ fileId: report }]);
    expect(done.json().history.at(-1).evidence).toEqual([{ fileId: report, name: 'screening.pdf' }]);
    expect((await open('Bella', report)).statusCode).toBe(200); // she asked for the screening
  });

  it('is handed out only after the virus scan found it clean', async () => {
    const id = await add('Bella');
    const refusal = async (status: ScanStatus) => { scan = status; const r = await open('Bella', id); return [r.statusCode, r.json().error]; };
    try {
      expect(await refusal('pending')).toEqual([409, 'file_being_checked']);
      expect(await refusal('unchecked')).toEqual([409, 'file_not_checked']);
      expect(await refusal('blocked')).toEqual([423, 'file_blocked']);
      expect(await refusal('clean')).toEqual([423, 'file_blocked']); // stays blocked
    } finally { scan = 'clean'; }
    expect(await actions(id)).toEqual(['upload', 'open_refused', 'open_refused', 'open_refused']);
  });

  it('content that was changed in the store is not handed out', async () => {
    const id = await add('Bella');
    kept.set(`${clientId}/${id}`, Buffer.from('%PDF-something else'));
    expect((await open('Bella', id)).statusCode).toBe(500);
  });
});
