/**
 * Builds the HTTP application. Kept separate from server.ts so tests can start it
 * in-process without opening a port.
 *
 * Request flow: request id -> security headers -> rate limit -> auth hook
 * (every route is private unless marked config.public) -> route -> error handler.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import type { Db } from './db/pool.js';
import { fromPgError, HttpError, unauthorized } from './shared/errors.js';
import type { RequestIdentity } from './shared/identity.js';
import { AuthService, type AuthSettings } from './modules/auth/auth.service.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { registerMeRoutes } from './modules/me/me.routes.js';
import { registerAdminUserRoutes } from './modules/admin/users.js';
import { registerAdminVesselRoutes } from './modules/admin/vessels.js';
import { registerAssignmentRoutes } from './modules/admin/assignments.js';
import { registerAuditRoutes } from './modules/audit/audit.routes.js';
import { registerTeamRoutes } from './modules/admin/teams.js';
import { registerContractRoutes } from './modules/contracts/contracts.routes.js';
import { registerWorkflowRoutes } from './modules/workflow/workflow.routes.js';
import { registerRiskRoutes } from './modules/risk/risk.routes.js';
import { registerReferenceDataRoutes } from './modules/reference-data/reference-data.routes.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in user. Throws 401 on a public route or when not signed in. */
    identity(): RequestIdentity;
    _identity?: RequestIdentity;
  }
  interface FastifyContextConfig {
    public?: boolean;
  }
}

export interface AppOptions {
  db: Db;
  auth: AuthSettings;
  logLevel?: string;
  /** Login attempts per IP per 15 minutes. Tests raise it because every request comes from 127.0.0.1. */
  loginLimitPerIp?: number;
  /**
   * Browser origins allowed to call the API from another domain. In AWS the website
   * and the API share one domain (CloudFront sends /api/* to the load balancer), so
   * this stays empty there. Local development lists http://localhost:3000.
   */
  corsOrigins?: string[];
}

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: opts.logLevel ?? 'info',
      // Never log credentials or tokens.
      redact: ['req.headers.authorization', 'req.body.password', 'req.body.temporaryPassword'],
    },
    // The browser sends X-Request-Id so one id follows an action through frontend,
    // backend and AWS logs. If missing or malformed, the server makes one.
    genReqId: (req) => {
      const h = req.headers['x-request-id'];
      return typeof h === 'string' && REQUEST_ID.test(h) ? h : randomUUID();
    },
    // Trust exactly one proxy hop (the AWS load balancer), so a client cannot fake
    // its IP by sending its own X-Forwarded-For. Matters for rate limiting.
    trustProxy: (_addr: string, hop: number) => hop < 1,
    bodyLimit: 1024 * 1024,
  });

  await app.register(helmet);
  await app.register(cors, {
    origin: opts.corsOrigins?.length ? opts.corsOrigins : false,
    exposedHeaders: ['x-request-id'],
    allowedHeaders: ['authorization', 'content-type', 'x-request-id'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' });

  const auth = new AuthService(opts.db, opts.auth);

  app.decorateRequest('identity', function (this: { _identity?: RequestIdentity }) {
    if (!this._identity) throw unauthorized();
    return this._identity;
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  app.addHook('preHandler', async (req) => {
    if (req.routeOptions.config?.public) return;
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    req._identity = await auth.authenticate(header.slice(7), req.id);
  });

  app.setErrorHandler((err, req, reply) => {
    const known = err instanceof HttpError ? err : fromPgError(err);
    if (known) {
      return reply.code(known.status).send({ error: known.code, message: known.message, details: known.details, requestId: req.id });
    }
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) {
      const code = e.statusCode === 429 ? 'rate_limited' : 'bad_request';
      return reply.code(e.statusCode).send({ error: code, message: e.message, requestId: req.id });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: 'server_error', message: 'Something went wrong. Quote this request id when reporting it.', requestId: req.id });
  });

  app.get('/health', { config: { public: true } }, async () => ({ ok: true }));

  registerAuthRoutes(app, auth, opts.loginLimitPerIp);
  registerMeRoutes(app, opts.db);
  registerAdminUserRoutes(app, opts.db);
  registerAdminVesselRoutes(app, opts.db);
  registerAssignmentRoutes(app, opts.db);
  registerTeamRoutes(app, opts.db);
  registerAuditRoutes(app, opts.db);
  registerReferenceDataRoutes(app, opts.db);
  registerContractRoutes(app, opts.db);
  registerWorkflowRoutes(app, opts.db);
  registerRiskRoutes(app, opts.db);

  return app;
}
