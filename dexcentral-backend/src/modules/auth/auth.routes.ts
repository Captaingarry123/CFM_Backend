import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../../shared/validation.js';
import type { AuthService } from './auth.service.js';

const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) });

export function registerAuthRoutes(app: FastifyInstance, auth: AuthService, loginLimitPerIp = 30): void {
  // Brute-force protection, two layers:
  //  - per account: 10 failed logins in a row lock it for 15 minutes (in the
  //    database, so it holds across every API container);
  //  - per IP: 30 login attempts per 15 minutes (stops one machine trying many accounts).
  app.post('/api/v2/auth/login', {
    config: { public: true, rateLimit: { max: loginLimitPerIp, timeWindow: '15 minutes' } },
  }, async (req) => {
    const body = parse(loginSchema, req.body);
    const { token, identity, sessionExpiresAt } = await auth.login(body.email, body.password, {
      ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id,
    });
    return {
      token,
      sessionExpiresAt: sessionExpiresAt.toISOString(),
      user: { id: identity.userId, fullName: identity.fullName, roleKey: identity.roleKey, departmentCode: identity.departmentCode, scope: identity.scope },
    };
  });

  app.post('/api/v2/auth/refresh', async (req) => ({ token: await auth.refresh(req.identity()) }));

  app.post('/api/v2/auth/logout', async (req, reply) => {
    await auth.logout(req.identity());
    reply.code(204);
  });
}
