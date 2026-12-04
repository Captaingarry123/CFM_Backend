// Run: npm run test:security
// Phase 0 smoke tests without a database: models are monkey-patched.
const path = require('path');
const B = path.resolve(__dirname, '..');
const r = (p) => require(path.join(B, p));
const assert = require('assert');
process.env.JWT_SECRET = 'test';
const express = require('express');
const http = require('http');

// Fake auth: identity comes from test headers.
const authPath = require.resolve(path.join(B, 'middleware/auth.js'));
const realAuth = require(authPath);
require.cache[authPath].exports = {
  ...realAuth,
  auth: (req, res, next) => {
    const h = JSON.parse(req.headers['x-test-user'] || 'null');
    if (!h) return res.status(401).json({});
    req.userType = h.userType; req.user = h.user; next();
  },
};
// Fake session verification for sockets.
const sessPath = require.resolve(path.join(B, 'services/authSessionService.js'));
require(sessPath);
require.cache[sessPath].exports.verifyActiveSessionToken = async (t) => JSON.parse(t);

const Crew = r('models/Crew');
const CrewAssignment = r('models/CrewAssignment');
const CREW = '64b000000000000000000001', A = '64a00000000000000000000a', Bc = '64a00000000000000000000b', V1 = '64c000000000000000000001';
Crew.findById = (id) => ({ select() { return this; }, lean: async () => (id === CREW ? { _id: CREW, clientShortlists: [] } : null),
  then(res, rej) { return Promise.resolve(id === CREW ? { _id: CREW, documents: {}, fullName: 'X', clientShortlists: [] } : null).then(res, rej); } });
CrewAssignment.exists = async (q) => (String(q.client) === A && (!q.vessel || String(q.vessel) === V1) ? { _id: 1 } : null);

(async () => {
  const app = express(); app.use(express.json());
  app.use('/api/crew', r('routes/crew.js'));
  app.use('/api/auth', r('routes/auth.js'));
  const srv = http.createServer(app); await new Promise((ok) => srv.listen(0, ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = (m, u, user, body) => fetch(base + u, { method: m, headers: { 'content-type': 'application/json', ...(user ? { 'x-test-user': JSON.stringify(user) } : {}) }, body: body && JSON.stringify(body) });

  // C1
  let res = await call('POST', '/api/auth/admin/register', null, { username: 'x', email: 'a@b.co', password: 'secret12', fullName: 'X', role: 'super_admin' });
  assert.strictEqual(res.status, 403); console.log('C1 admin/register -> 403 ok');

  // C2
  const { isSuperAdmin } = realAuth;
  assert.strictEqual(isSuperAdmin({ userType: 'operation', user: { email: 'superadmin@gmail.com', role: 'super_admin' } }), false);
  assert.strictEqual(isSuperAdmin({ userType: 'admin', user: { email: 'x@y.z', role: 'super_admin' } }), true);
  assert.strictEqual(isSuperAdmin({ userType: 'admin', user: { email: 'superadmin@gmail.com', role: 'admin' } }), false);
  console.log('C2 super admin only by Admin role ok');

  // C3
  const other = { userType: 'client', user: { _id: Bc } }, own = { userType: 'client', user: { _id: A } };
  res = await call('GET', `/api/crew/${CREW}/document/passport`, other); assert.strictEqual(res.status, 404);
  res = await call('GET', `/api/crew/${CREW}/document/passport`, own); assert.notStrictEqual((await res.json()).message, 'Crew not found', 'own tenant must pass the tenant check');
  res = await call('GET', `/api/crew/${CREW}/document/passport`, { userType: 'vessel', user: { vessel: { _id: '64c000000000000000000099', client: A } } }); assert.strictEqual(res.status, 404);
  res = await call('POST', `/api/crew/${CREW}/upload-document/passport`, other); assert.strictEqual(res.status, 404);
  res = await call('PUT', `/api/crew/${CREW}`, other, {}); assert.strictEqual(res.status, 404);
  for (const u of ['/api/crew/test-email', '/api/crew/upload-document', '/api/crew/test-upload']) { res = await call('POST', u, null, {}); assert.ok([401, 404].includes(res.status), u + ' ' + res.status); }
  console.log('C3 cross-tenant document access blocked, test endpoints gone ok');

  // C4
  const demo = r('services/demoLoginService.js');
  delete process.env.ALLOW_DEMO_LOGIN;
  assert.strictEqual(await demo.isDemoUnlock(Buffer.from('44656d6f403132333435', 'hex').toString()), false);
  console.log('C4 demo password refused without ALLOW_DEMO_LOGIN ok');

  // C5
  const sock = r('services/socketService.js');
  const ioSrv = http.createServer(); sock.initSocket(ioSrv); await new Promise((ok) => ioSrv.listen(0, ok));
  const { io } = require('socket.io-client');
  const url = `http://127.0.0.1:${ioSrv.address().port}`;
  const mk = (tok) => new Promise((ok) => { const s = io(url, { auth: tok ? { token: JSON.stringify(tok) } : {}, transports: ['websocket'] }); s.on('connect', () => ok(s)); });
  const anon = await mk(null), a = await mk({ type: 'client', id: A }), b = await mk({ type: 'client', id: Bc });
  const got = { anon: 0, a: 0, b: 0 };
  anon.on('crew:updated', () => got.anon++); a.on('crew:updated', () => got.a++); b.on('crew:updated', () => got.b++);
  b.on('gantt:schedule_updated', () => got.b += 100);
  await new Promise((ok) => setTimeout(ok, 200));
  sock.emitSocketEvent('crew:updated', { clientId: A, crew: {} });
  sock.emitSocketEvent('crew:updated', { crew: {} }); // unknown tenant -> admins only
  anon.emit('gantt:update', { x: 1 });
  await new Promise((ok) => setTimeout(ok, 300));
  assert.deepStrictEqual(got, { anon: 0, a: 1, b: 0 });
  console.log('C5 socket events scoped to tenant, anonymous relays dropped ok');
  [anon, a, b].forEach((s) => s.close()); srv.close(); ioSrv.close(); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
