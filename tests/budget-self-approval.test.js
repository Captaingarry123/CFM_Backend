// Run: npm run test:budget-approval
// Nobody may decide their own budget request. Real routes and services, with
// the database replaced by in-memory maps.
const path = require('path');
const B = path.resolve(__dirname, '..');
const r = (p) => require(path.join(B, p));
const assert = require('assert');
process.env.JWT_SECRET = 'test';
const express = require('express');
const http = require('http');

const authPath = require.resolve(path.join(B, 'middleware/auth.js'));
const realAuth = require(authPath);
require.cache[authPath].exports = {
  ...realAuth,
  auth: (req, res, next) => {
    const h = JSON.parse(req.headers['x-test-user']);
    req.userType = h.userType; req.user = h.user; next();
  },
};
const notified = [];
const portalNotifications = r('services/portalNotificationService.js');
portalNotifications.createPortalNotification = async (input) => { notified.push(input.targetRole); return {}; };

const Approval = r('models/Approval');
const Expense = r('models/Expense');
const Budget = r('models/Budget');
const Staff = r('models/Staff');

const CLIENT = '64a00000000000000000000a';
const approvals = new Map();
const expenses = new Map();
let staffRows = [];
let budget;

// Chainable query stub: populate/select/sort are no-ops, lean returns plain objects.
const query = (value, lean = false) => ({
  populate() { return this; }, select() { return this; }, sort() { return this; },
  lean() { return query(value, true); },
  then(ok, fail) {
    const plain = (d) => (lean && d?.toObject ? d.toObject() : d);
    return Promise.resolve(Array.isArray(value) ? value.map(plain) : plain(value)).then(ok, fail);
  },
});
Approval.prototype.save = async function save() { await this.validate(); approvals.set(String(this._id), this); return this; };
Approval.create = async (data) => new Approval(data).save();
Approval.findById = (id) => query(approvals.get(String(id)) || null);
// The inbox populates relatedId, so hand it the expense like mongoose would.
Approval.find = () => query([...approvals.values()].filter((a) => a.status === 'pending').map((a) => {
  const plain = a.toObject(); plain.relatedId = expenses.get(String(a.relatedId))?.toObject() || null; return plain;
}));
Expense.prototype.save = async function save() { await this.validate(); expenses.set(String(this._id), this); return this; };
Expense.prototype.populate = async function populate() { return this; };
Expense.findById = (id) => query(expenses.get(String(id)) || null);
Expense.findOne = (f) => query((f._id && expenses.get(String(f._id))) || null);
Budget.findOne = () => query(budget);
Budget.findById = () => query(budget);
Staff.find = () => query(staffRows);
Staff.findById = (id) => query(staffRows.find((s) => s._id === String(id)) || null);

const person = (n, designation) => ({ _id: `64b00000000000000000000${n}`, designation });
const HR1 = person(1, 'HR Director');
const HR2 = person(2, 'HR Director');
const CM = person(3, 'Crewing Manager');
const MD = person(4, 'Managing Director');
const as = (s) => ({
  userType: 'client',
  user: { _id: CLIENT, isStaff: true, staffId: s._id, staffName: s.designation, designation: s.designation, staffDesignation: s.designation },
});
const COMPANY = { userType: 'client', user: { _id: CLIENT, companyName: 'Co' } };

(async () => {
  budget = new Budget({ client: CLIENT, period: '2026', allocatedUSD: 100000, mdApprovalThresholdUSD: 10000 });
  const app = express(); app.use(express.json());
  app.use('/api/budget', r('routes/budget.js'));
  app.use('/api/approvals', r('routes/approvals.js'));
  const srv = http.createServer(app); await new Promise((ok) => srv.listen(0, ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (m, u, user, body) => {
    const res = await fetch(base + u, { method: m, headers: { 'content-type': 'application/json', 'x-test-user': JSON.stringify(user) }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const reset = (...staff) => { approvals.clear(); expenses.clear(); notified.length = 0; staffRows = staff; };
  const payload = (amountUSD) => ({ period: '2026', scope: 'crewing', amountUSD, category: 'x', description: 'y' });
  const submit = async (who, amountUSD = 500) => {
    const res = await call('POST', '/api/budget/expenses', who, payload(amountUSD));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    return res.body.data;
  };
  const act = (id, who, action = 'approved') => call('POST', `/api/approvals/${id}/act`, who, { action, comments: 'c' });
  const inbox = async (who) => (await call('GET', '/api/approvals/inbox', who)).body.data.length;

  // Two HR Directors: the requester is refused, the other one can approve.
  reset(HR1, HR2, CM, MD);
  let e = await submit(as(HR1));
  assert.strictEqual((await act(e.approvalId, as(CM))).body.currentApprover, 'hr_director');
  assert.strictEqual(await inbox(as(HR1)), 0);
  assert.strictEqual(await inbox(as(HR2)), 1);
  for (const action of ['approved', 'rejected', 'request_changes']) {
    const res = await act(e.approvalId, as(HR1), action);
    assert.strictEqual(res.status, 403, action);
    assert.match(res.body.message, /your own budget request/);
  }
  assert.strictEqual(expenses.get(e.expenseId).status, 'pending');
  assert.strictEqual((await act(e.approvalId, as(HR2))).body.approvalResult, 'approved');
  assert.strictEqual(expenses.get(e.expenseId).status, 'approved');
  console.log('requester refused, second HR Director can approve ok');

  // One HR Director, at or under the MD limit: the HR step goes to the MD.
  reset(HR1, CM, MD);
  e = await submit(as(HR1));
  assert.strictEqual((await act(e.approvalId, as(CM))).body.currentApprover, 'md_director');
  assert.strictEqual(notified.at(-1), 'md_director');
  assert.strictEqual((await act(e.approvalId, as(HR1))).status, 403);
  assert.strictEqual((await act(e.approvalId, as(MD))).body.approvalResult, 'approved');
  assert.strictEqual(expenses.get(e.expenseId).status, 'approved');
  console.log('only HR Director: step handed to MD ok');

  // One HR Director, over the limit: the MD approves once, not twice.
  reset(HR1, CM, MD);
  e = await submit(as(HR1), 20000);
  const moved = await act(e.approvalId, as(CM));
  assert.strictEqual(moved.body.currentApprover, 'md_director');
  assert.deepStrictEqual(moved.body.data.steps.map((s) => s.status), ['approved', 'skipped', 'pending']);
  assert.strictEqual((await act(e.approvalId, as(MD))).body.approvalResult, 'approved');
  console.log('over the limit: HR step skipped, MD decides once ok');

  // Draft created by one person and submitted by another: both are requesters.
  reset(HR1, HR2, CM, MD);
  const draft = await call('POST', '/api/budget', as(HR1), payload(500));
  const sent = await call('POST', `/api/budget/${draft.body.data.expenseId}/submit`, as(HR2));
  const id = sent.body.data.approvalId;
  assert.strictEqual((await act(id, as(CM))).body.currentApprover, 'md_director');
  approvals.get(id).steps[1].roleKey = 'hr_director'; // as for a request already waiting on HR at deploy
  assert.strictEqual((await act(id, as(HR1))).status, 403);
  assert.strictEqual((await act(id, as(HR2))).status, 403);
  assert.strictEqual((await act(id, as(MD))).body.approvalResult, 'approved');
  console.log('draft creator and submitter both refused ok');

  // The shared company login is not mistaken for the staff member who asked.
  reset(HR1, CM, MD);
  e = await submit(as(HR1));
  assert.strictEqual((await act(e.approvalId, COMPANY)).status, 200);
  console.log('company login still able to act ok');

  srv.close(); process.exit(0);
})().catch((err) => { console.error('FAIL', err); process.exit(1); });
