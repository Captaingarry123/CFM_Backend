/**
 * All runtime settings come from environment variables, checked once at startup.
 * Why: a missing or weak secret should stop the server from starting, not fail
 * quietly on the first login. In AWS these values come from Secrets Manager.
 */
import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  MIGRATION_DATABASE_URL: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  ACCESS_TOKEN_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
  SESSION_HOURS: z.coerce.number().int().min(1).max(24).default(12),
  // Comma-separated browser origins allowed to call the API cross-domain (local dev only).
  CORS_ORIGINS: z.string().default('').transform((v) => v.split(',').map((o) => o.trim()).filter(Boolean)),
  // Proxies in front of the API whose X-Forwarded-For we trust. AWS: 2 (CloudFront, then the
  // load balancer, which only accepts CloudFront). Local: 1. Too high lets clients fake their IP.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(3).default(1),
  // Where uploaded files are kept: the S3 bucket in AWS, or a folder on a developer's machine.
  DOCUMENTS_BUCKET: z.string().min(3).optional(),
  DOCUMENTS_DIR: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  return parsed.data;
}
