/**
 * Rate limiting: per signed-in person, so a whole office behind one IP address is
 * not limited together; per IP address for anything not signed in.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { as, login, seedClient, startTestApp, type TestEnv } from './helpers.js';

let env: TestEnv;
let token: string;

beforeAll(async () => {
  env = await startTestApp();
  const c = await seedClient(env.owner, 'L');
  token = (await login(env.app, c.adminEmail)).token!;
});
afterAll(async () => { await env.close(); });

describe('rate limit', () => {
  it('limits anonymous requests per address but not a signed-in person on the same address', async () => {
    let last = 0;
    for (let i = 0; i < 301; i++) last = (await env.app.inject({ method: 'GET', url: '/api/v2/me' })).statusCode;
    expect(last).toBe(429);
    const signedIn = await env.app.inject({ method: 'GET', url: '/api/v2/me', headers: as(token) });
    expect(signedIn.statusCode).toBe(200);
  });

  it('a forged token does not get its own allowance', async () => {
    const forged = await env.app.inject({ method: 'GET', url: '/api/v2/me', headers: as('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad') });
    expect(forged.statusCode).toBe(429); // still counted against the address, which is used up
  });
});
