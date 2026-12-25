/**
 * Where the content of uploaded files is kept.
 *
 * In AWS: the client's own S3 bucket, which encrypts every file, keeps every
 * version and refuses deletes (infra/modules/client-stack/data.tf). The app signs
 * in with its task role, so there are no keys to configure. AWS scans every new
 * file for viruses (GuardDuty) and writes the result on it as a tag.
 * On a developer's machine and in tests: a folder, without a scan.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GetObjectCommand, GetObjectTaggingCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface StoredFile { key: string; content: Buffer; mediaType: string; /** Hex. */ sha256: string }

/** unchecked: the scan could not read the file, for example because it has a password. */
export type ScanStatus = 'pending' | 'clean' | 'blocked' | 'unchecked';

export interface FileStore {
  scanStatus(key: string): Promise<ScanStatus>;
  put(file: StoredFile): Promise<void>;
  get(key: string): Promise<Buffer>;
}

const SCAN_TAG = 'GuardDutyMalwareScanStatus';

export function s3Store(bucket: string, client: Pick<S3Client, 'send'> = new S3Client({})): FileStore {
  return {
    async put({ key, content, mediaType, sha256 }) {
      // S3 checks the content against the checksum and refuses it when it was damaged on the way.
      await client.send(new PutObjectCommand({
        Bucket: bucket, Key: key, Body: content, ContentType: mediaType,
        ChecksumSHA256: Buffer.from(sha256, 'hex').toString('base64'),
      }));
    },
    async scanStatus(key) {
      const { TagSet } = await client.send(new GetObjectTaggingCommand({ Bucket: bucket, Key: key }));
      const result = TagSet?.find((t) => t.Key === SCAN_TAG)?.Value;
      if (!result) return 'pending';
      if (result === 'NO_THREATS_FOUND') return 'clean';
      return result === 'THREATS_FOUND' ? 'blocked' : 'unchecked';
    },
    async get(key) {
      const { Body } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return Buffer.from(await Body!.transformToByteArray());
    },
  };
}

export function folderStore(folder: string): FileStore {
  return {
    async put({ key, content }) {
      const target = path.join(folder, key);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, { flag: 'wx' });
    },
    scanStatus: async () => 'clean',
    get: (key) => readFile(path.join(folder, key)),
  };
}
