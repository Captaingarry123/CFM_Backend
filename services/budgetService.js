/**
 * STEP 30 — Budget, Cost & Expenses (Phase 2)
 *
 * Shared Budget + Expense collections. Overview / Pending Invoices /
 * Budget Tracking / Variance all read the same records. Connected
 * portals never get a copy.
 *
 *   GET  /api/budget
 *   GET  /api/budget?status=pending
 *   POST /api/budget/expenses
 *   GET  /api/budget/variance
 *
 * Write: Crew Manager, HR Director
 * Financial figures: MD, HR Director, Crew Manager
 * spentUSD = sum of approved expenses only
 *
 * Crew-change actualCostUSD and travel costUSD auto-roll into scope=crewing
 * and must not be double-entered.
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const mongoose = require('mongoose');
const Budget = require('../models/Budget');
const Expense = require('../models/Expense');
const Vessel = require('../models/Vessel');
const { emitSocketEvent } = require('./socketService');

function emitBudgetUpdated(action, clientOid, record) {
  if (!record) return;
  emitSocketEvent('budget:updated', {
    action,
    clientId: String(clientOid),
    id: String(record._id || record.id || ''),
    record: record.expenseCode ? serializeExpense(record, { includeFinancial: true }) : record,
  });
}
const { ROLES } = require('../config/roles');
const {
  EXPENSE_SCOPES,
  DEFAULT_SCOPE_ALLOCATIONS,
  defaultAllocatedUSD,
  getMdApprovalThreshold,
  currentPeriod,
  parsePeriod,
  normalizeScope,
} = require('../config/budget');

const COLLECTIONS = ['Budget', 'Expense'];

/** HR creates and submits; CM / MD act in the approval chain only. */
const BUDGET_WRITE_ROLES = [ROLES.HR_DIRECTOR];

const BUDGET_FINANCIAL_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
];

const BUDGET_READ_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.MASTER,
  ROLES.FLEET_DIRECTOR,
  ROLES.DPA,
];

const SHARED_ACROSS = [
  'md_director',
  'hr_director',
  'crewing_manager',
  'crewing_superintendent',
  'crewing_officer',
  'crewing_coordinator',
  'master',
];

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessBudget(role) {
  return roleAllowed(role, BUDGET_READ_ROLES);
}

function canWriteBudget(role) {
  return roleAllowed(role, BUDGET_WRITE_ROLES);
}

function canViewFinancial(role) {
  return roleAllowed(role, BUDGET_FINANCIAL_ROLES);
}

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function assertRead(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (!role) return;
    if (canAccessBudget(role)) return;
    throw httpError('Not authorized to view Budget / Cost & Expenses', 403);
  }
  throw httpError('Not authorized to view Budget / Cost & Expenses', 403);
}

function assertWrite(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (canWriteBudget(role)) return;
    throw httpError('Not authorized to write Budget / Cost & Expenses', 403);
  }
  throw httpError('Not authorized to write Budget / Cost & Expenses', 403);
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function pickText(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

function parseAmount(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const match = String(raw).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  return Number(match[0]);
}

function defaultScopeRows() {
  return EXPENSE_SCOPES.map((scope) => ({
    scope,
    allocatedUSD: round2(DEFAULT_SCOPE_ALLOCATIONS[scope] || 0),
  }));
}

async function nextExpenseCode(clientOid) {
  const year = new Date().getUTCFullYear();
  const prefix = `EXP-${year}-`;
  const latest = await Expense.findOne({
    client: clientOid,
    expenseCode: new RegExp(`^${prefix}`),
  })
    .sort({ expenseCode: -1 })
    .select('expenseCode')
    .lean();

  let seq = 1;
  if (latest?.expenseCode) {
    const part = latest.expenseCode.split('-').pop();
    const n = parseInt(part, 10);
    if (!Number.isNaN(n)) seq = n + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

async function ensureBudget(clientId, period, actor = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const normalizedPeriod = parsePeriod(period) || currentPeriod();

  let budget = await Budget.findOne({ client: clientOid, period: normalizedPeriod });
  if (budget) return budget;

  const scopes = defaultScopeRows();
  const allocatedUSD = round2(
    scopes.reduce((sum, row) => sum + (Number(row.allocatedUSD) || 0), 0) || defaultAllocatedUSD()
  );

  try {
    budget = await Budget.create({
      client: clientOid,
      period: normalizedPeriod,
      allocatedUSD,
      scopes,
      mdApprovalThresholdUSD: getMdApprovalThreshold(null),
      createdBy: oid(actor.staffId) || oid(actor.userId),
      createdByName: actor.staffName || '',
    });
  } catch (err) {
    if (err && err.code === 11000) {
      budget = await Budget.findOne({ client: clientOid, period: normalizedPeriod });
      if (budget) return budget;
    }
    throw err;
  }
  return budget;
}

function serializeExpense(row, { includeFinancial = true } = {}) {
  if (!row) return null;
  const doc = typeof row.toObject === 'function' ? row.toObject() : row;
  const approvalId = doc.approval ? String(doc.approval) : null;
  const vesselRef = doc.vessel;
  const vesselId = vesselRef
    ? String(typeof vesselRef === 'object' ? (vesselRef._id || vesselRef.id) : vesselRef)
    : null;
  const vesselName = vesselRef && typeof vesselRef === 'object'
    ? (vesselRef.name || '')
    : '';
  const base = {
    id: String(doc._id),
    _id: String(doc._id),
    expenseId: String(doc._id),
    expenseCode: doc.expenseCode || '',
    period: doc.period || '',
    scope: doc.scope || '',
    category: doc.category || '',
    description: doc.description || '',
    status: doc.status || 'pending',
    approvalId,
    approval: approvalId,
    sourceType: doc.sourceType || 'manual',
    sourceId: doc.sourceId ? String(doc.sourceId) : null,
    sourceField: doc.sourceField || '',
    autoRolled: Boolean(doc.autoRolled),
    createdByName: doc.createdByName || '',
    createdByRole: doc.createdByRole || '',
    approvedAt: doc.approvedAt || null,
    rejectedAt: doc.rejectedAt || null,
    vesselId,
    vesselName,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
  if (!includeFinancial) {
    return { ...base, amountUSD: null, restricted: true };
  }
  return { ...base, amountUSD: round2(doc.amountUSD) };
}

function totalsFromExpenses(expenses = [], allocatedUSD = 0) {
  const spentUSD = round2(
    expenses
      .filter((row) => row.status === 'approved')
      .reduce((sum, row) => sum + (Number(row.amountUSD) || 0), 0)
  );
  const pendingUSD = round2(
    expenses
      .filter((row) => row.status === 'pending')
      .reduce((sum, row) => sum + (Number(row.amountUSD) || 0), 0)
  );
  const allocated = round2(allocatedUSD);
  const varianceUSD = round2(allocated - spentUSD);
  const variancePct = allocated
    ? round2((varianceUSD / allocated) * 100)
    : 0;
  return { allocatedUSD: allocated, spentUSD, pendingUSD, varianceUSD, variancePct };
}

function scopeBreakdown(budget, expenses = []) {
  const allocatedMap = new Map();
  for (const row of budget.scopes || []) {
    allocatedMap.set(row.scope, Number(row.allocatedUSD) || 0);
  }
  for (const scope of EXPENSE_SCOPES) {
    if (!allocatedMap.has(scope)) allocatedMap.set(scope, 0);
  }

  return EXPENSE_SCOPES.map((scope) => {
    const scoped = expenses.filter((row) => row.scope === scope);
    const totals = totalsFromExpenses(scoped, allocatedMap.get(scope) || 0);
    return {
      scope,
      ...totals,
    };
  });
}

function serializeBudget(budget, expenses = [], { includeFinancial = true } = {}) {
  const totals = totalsFromExpenses(expenses, budget.allocatedUSD);
  const scopes = scopeBreakdown(budget, expenses);
  const threshold = getMdApprovalThreshold(budget);
  const base = {
    id: String(budget._id),
    _id: String(budget._id),
    period: budget.period,
    scopes: includeFinancial
      ? scopes
      : scopes.map((row) => ({
          scope: row.scope,
          allocatedUSD: null,
          spentUSD: null,
          pendingUSD: null,
          varianceUSD: null,
          variancePct: null,
        })),
    createdAt: budget.createdAt || null,
    updatedAt: budget.updatedAt || null,
  };
  if (!includeFinancial) {
    return {
      ...base,
      allocatedUSD: null,
      spentUSD: null,
      pendingUSD: null,
      varianceUSD: null,
      variancePct: null,
      mdApprovalThresholdUSD: null,
      restricted: true,
    };
  }
  return {
    ...base,
    ...totals,
    mdApprovalThresholdUSD: threshold,
  };
}

function stripPayload(data, includeFinancial) {
  if (includeFinancial) return data;
  return {
    ...data,
    budget: data.budget
      ? { ...data.budget, allocatedUSD: null, spentUSD: null, varianceUSD: null, variancePct: null, pendingUSD: null, mdApprovalThresholdUSD: null, restricted: true }
      : data.budget,
    expenses: (data.expenses || []).map((row) => ({ ...row, amountUSD: null, restricted: true })),
    pending: (data.pending || []).map((row) => ({ ...row, amountUSD: null, restricted: true })),
    tracking: data.tracking
      ? { ...data.tracking, allocatedUSD: null, spentUSD: null, varianceUSD: null, variancePct: null, restricted: true }
      : data.tracking,
    variance: data.variance
      ? { ...data.variance, allocatedUSD: null, spentUSD: null, varianceUSD: null, variancePct: null, restricted: true }
      : data.variance,
    financialVisible: false,
    restricted: true,
  };
}

async function resolveExpenseVessel(clientOid, body = {}, actor = {}) {
  const raw = pickText(body.vesselId, body.vessel);
  if (!raw) return null;
  const vesselOid = oid(raw);
  if (!vesselOid) throw httpError('Invalid vessel id', 400);
  const vessel = await Vessel.findOne({ _id: vesselOid, client: clientOid }).select('name').lean();
  if (!vessel) throw httpError('Vessel not found for this client', 400);
  if (actor.role === ROLES.MASTER || actor.userType === 'vessel') {
    const bound = oid(actor.vesselId);
    if (bound && String(bound) !== String(vesselOid)) {
      throw httpError('Not authorized for this vessel', 403);
    }
  }
  return vesselOid;
}

async function applyExpenseVesselScope(filter, clientOid, actor = {}, query = {}) {
  const bound = oid(actor.vesselId);
  if (actor.userType === 'vessel' || actor.role === ROLES.MASTER) {
    if (!bound) throw httpError('Vessel context required', 403);
    filter.vessel = bound;
    return;
  }
  const requested = pickText(query.vesselId, query.vessel);
  if (requested) {
    const vesselOid = oid(requested);
    if (vesselOid) filter.vessel = vesselOid;
  }
}

function applyExpenseSearchFilter(rows = [], search = '') {
  const q = String(search || '').trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((row) => {
    const doc = typeof row.toObject === 'function' ? row.toObject() : row;
    const hay = [
      doc.expenseCode,
      doc.category,
      doc.description,
      doc.scope,
      doc.status,
      doc.createdByName,
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });
}

async function loadPeriodExpenses(clientOid, period, actor = {}, query = {}) {
  const filter = { client: clientOid, period };
  await applyExpenseVesselScope(filter, clientOid, actor, query);
  const scopeFilter = normalizeScope(query.scope);
  if (scopeFilter) filter.scope = scopeFilter;
  let rows = await Expense.find(filter)
    .populate('vessel', 'name imoNumber')
    .sort({ createdAt: -1 });
  rows = applyExpenseSearchFilter(rows, query.search || query.q);
  return rows;
}

async function listBudget(clientId, query = {}, actor = {}) {
  assertRead(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const period = parsePeriod(query.period) || currentPeriod();
  if (query.period && !parsePeriod(query.period)) {
    throw httpError('Invalid period format. Use YYYY, YYYY-MM, or YYYY-Qn', 400);
  }

  const budget = await ensureBudget(clientOid, period, actor);
  const allExpenses = await loadPeriodExpenses(clientOid, budget.period, actor, query);
  const includeFinancial = actor.userType === 'admin' || canViewFinancial(actor.role);
  const statusFilter = String(query.status || '').trim().toLowerCase();

  let expenses = allExpenses;
  if (statusFilter && statusFilter !== 'all') {
    expenses = allExpenses.filter((row) => row.status === statusFilter);
  }

  const serializedAll = allExpenses.map((row) => serializeExpense(row, { includeFinancial }));
  const serialized = expenses.map((row) => serializeExpense(row, { includeFinancial }));
  const pending = serializedAll.filter((row) => row.status === 'pending');
  const pendingCount = pending.length;
  const budgetView = serializeBudget(budget, allExpenses, { includeFinancial });

  const tracking = {
    allocatedUSD: budgetView.allocatedUSD,
    spentUSD: budgetView.spentUSD,
    varianceUSD: budgetView.varianceUSD,
    variancePct: budgetView.variancePct,
    spentFromApprovedOnly: true,
  };

  const variance = {
    allocatedUSD: budgetView.allocatedUSD,
    spentUSD: budgetView.spentUSD,
    varianceUSD: budgetView.varianceUSD,
    variancePct: budgetView.variancePct,
    formula: 'allocatedUSD - spentUSD',
    byScope: budgetView.scopes,
  };

  const payload = {
    source: 'budget',
    collections: COLLECTIONS,
    sharedAcross: SHARED_ACROSS,
    financialVisible: includeFinancial,
    budget: budgetView,
    expenses: serialized,
    pending,
    pendingCount,
    tracking,
    variance,
    mdApprovalThresholdUSD: includeFinancial ? getMdApprovalThreshold(budget) : null,
  };

  return { ok: true, data: stripPayload(payload, includeFinancial) };
}

async function getVariance(clientId, query = {}, actor = {}) {
  const listed = await listBudget(clientId, query, actor);
  return {
    ok: true,
    data: listed.data.variance,
  };
}

function buildExpenseApproval(expense, actor, threshold) {
  const { createBudgetExpenseApproval } = require('./approvalService');
  return createBudgetExpenseApproval(expense, actor, {
    includeMd: Number(expense.amountUSD) > Number(threshold),
  });
}

async function createExpense(clientId, body = {}, actor = {}, options = {}) {
  if (!options.skipWriteCheck) {
    assertWrite(actor.role, actor.userType);
  }
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const period = parsePeriod(body.period);
  if (!period) {
    throw httpError('Invalid period format. Use YYYY, YYYY-MM, or YYYY-Qn', 400);
  }

  const scope = normalizeScope(body.scope);
  if (!scope) {
    throw httpError(`Invalid scope. Allowed: ${EXPENSE_SCOPES.join(', ')}`, 400);
  }

  const amountUSD = parseAmount(body.amountUSD ?? body.amount);
  if (amountUSD == null || !(amountUSD > 0)) {
    throw httpError('amountUSD must be greater than 0', 400);
  }

  const category = pickText(body.category);
  const description = pickText(body.description, body.notes, body.justification);
  if (!category) throw httpError('category is required', 400);
  if (!description) throw httpError('description is required', 400);

  const clientStatus = pickText(body.status, body.verified);
  if (clientStatus) {
    throw httpError('status and verified are server-controlled', 400);
  }

  const vesselOid = await resolveExpenseVessel(clientOid, body, actor);

  const saveAsDraft = options.saveAsDraft === true
    || body.saveAsDraft === true
    || body.submitForApproval === false;

  const idempotencyKey = pickText(
    options.idempotencyKey,
    body.idempotencyKey,
    body.clientRequestId
  );
  const scopedIdempotency = idempotencyKey ? `${clientOid}:${idempotencyKey}` : '';

  if (scopedIdempotency) {
    const existing = await Expense.findOne({ idempotencyKey: scopedIdempotency });
    if (existing) {
      return {
        ok: true,
        data: {
          expense: serializeExpense(existing, { includeFinancial: true }),
          duplicate: true,
          message: 'Expense already created',
        },
      };
    }
  }

  const budget = await ensureBudget(clientOid, period, actor);
  const threshold = getMdApprovalThreshold(budget);

  let initialStatus = options.status || 'pending';
  if (saveAsDraft && !options.status) initialStatus = 'draft';
  if (options.skipApproval && options.status === 'approved') initialStatus = 'approved';

  const expense = new Expense({
    client: clientOid,
    budget: budget._id,
    vessel: vesselOid || undefined,
    expenseCode: await nextExpenseCode(clientOid),
    period,
    scope,
    amountUSD: round2(amountUSD),
    category,
    description,
    status: initialStatus,
    sourceType: options.sourceType || 'manual',
    sourceId: options.sourceId || null,
    sourceField: options.sourceField || '',
    autoRolled: Boolean(options.autoRolled),
    createdBy: oid(actor.staffId) || oid(actor.userId),
    createdByName: actor.staffName || '',
    createdByRole: actor.role || '',
  });
  if (scopedIdempotency) expense.idempotencyKey = scopedIdempotency;
  if (options.sourceKey) expense.sourceKey = options.sourceKey;
  if (options.status === 'approved') {
    expense.approvedAt = new Date();
  }

  await expense.save();

  if (expense.status === 'pending' && !options.skipApproval) {
    const approval = await buildExpenseApproval(expense, actor, threshold);
    expense.approval = approval._id;
    await expense.save();
  }

  await expense.populate('vessel', 'name imoNumber');
  emitBudgetUpdated(options.status === 'approved' ? 'updated' : 'created', clientOid, expense);

  return {
    ok: true,
    data: {
      expense: serializeExpense(expense, { includeFinancial: true }),
      expenseId: String(expense._id),
      approvalId: expense.approval ? String(expense.approval) : null,
      approvalThresholdUSD: threshold,
      mdRequired: Number(expense.amountUSD) > Number(threshold),
      message: expense.status === 'draft'
        ? 'Budget request saved as draft'
        : expense.status === 'pending'
          ? 'Expense submitted for approval'
          : 'Expense recorded',
    },
  };
}

async function submitExpenseForApproval(clientId, expenseId, actor = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  const id = oid(expenseId);
  if (!clientOid || !id) throw httpError('Invalid expense id', 400);

  const expense = await Expense.findOne({ _id: id, client: clientOid });
  if (!expense) throw httpError('Expense not found', 404);

  if (expense.status === 'pending' && expense.approval) {
    await expense.populate('vessel', 'name imoNumber');
    return {
      ok: true,
      data: {
        expense: serializeExpense(expense, { includeFinancial: true }),
        expenseId: String(expense._id),
        approvalId: String(expense.approval),
        alreadySubmitted: true,
        message: 'Already submitted for approval',
      },
    };
  }

  if (expense.status !== 'draft') {
    throw httpError(`Cannot submit expense in status "${expense.status}"`, 400);
  }

  const budget = await Budget.findById(expense.budget);
  const threshold = getMdApprovalThreshold(budget);
  expense.status = 'pending';
  const approval = await buildExpenseApproval(expense, actor, threshold);
  expense.approval = approval._id;
  await expense.save();
  await expense.populate('vessel', 'name imoNumber');
  emitBudgetUpdated('updated', clientOid, expense);

  return {
    ok: true,
    data: {
      expense: serializeExpense(expense, { includeFinancial: true }),
      expenseId: String(expense._id),
      approvalId: String(approval._id),
      approvalThresholdUSD: threshold,
      mdRequired: Number(expense.amountUSD) > Number(threshold),
      message: 'Submitted for approval',
    },
  };
}

async function upsertRolledExpense(clientId, payload, actor = {}) {
  const clientOid = oid(clientId);
  const existing = await Expense.findOne({
    client: clientOid,
    sourceKey: payload.sourceKey,
  });

  if (existing) {
    existing.amountUSD = round2(payload.amountUSD);
    existing.period = payload.period;
    existing.scope = payload.scope;
    existing.category = payload.category;
    existing.description = payload.description;
    existing.status = 'approved';
    existing.autoRolled = true;
    existing.sourceType = payload.sourceType;
    existing.sourceId = payload.sourceId;
    existing.sourceField = payload.sourceField;
    existing.approvedAt = existing.approvedAt || new Date();
    await existing.save();
    emitBudgetUpdated('updated', clientOid, existing);
    return existing;
  }

  const created = await createExpense(
    clientId,
    {
      period: payload.period,
      scope: payload.scope,
      amountUSD: payload.amountUSD,
      category: payload.category,
      description: payload.description,
    },
    actor,
    {
      skipWriteCheck: true,
      skipApproval: true,
      status: 'approved',
      autoRolled: true,
      sourceType: payload.sourceType,
      sourceId: payload.sourceId,
      sourceField: payload.sourceField,
      sourceKey: payload.sourceKey,
    }
  );
  return created.data.expense;
}

function periodFromDate(raw) {
  if (!raw) return currentPeriod();
  const d = raw instanceof Date ? raw : new Date(raw);
  if (Number.isNaN(d.getTime())) return currentPeriod();
  return currentPeriod(d);
}

/**
 * Auto-roll crew-change actualCostUSD and travelCostUSD into crewing.
 * Uses a stable sourceKey so the same cost is never counted twice.
 */
async function rollCrewChangeCostsIntoBudget(crewChange, actor = {}) {
  if (!crewChange) return [];
  const clientId = crewChange.client;
  const period = periodFromDate(crewChange.targetDate || crewChange.createdAt || new Date());
  const rolled = [];
  const actual = Number(crewChange.actualCostUSD || crewChange.costUSD || 0);
  const travel = Number(crewChange.travelCostUSD || 0);
  const ref = crewChange.referenceCode || String(crewChange._id);

  if (actual > 0) {
    rolled.push(await upsertRolledExpense(clientId, {
      period,
      scope: 'crewing',
      amountUSD: actual,
      category: 'crew_change',
      description: `Crew change ${ref} actual cost`,
      sourceType: 'crew_change',
      sourceId: crewChange._id,
      sourceField: 'actualCostUSD',
      sourceKey: `crew_change:${String(crewChange._id)}:actual`,
    }, actor));
  }

  if (travel > 0) {
    rolled.push(await upsertRolledExpense(clientId, {
      period,
      scope: 'crewing',
      amountUSD: travel,
      category: 'crew_change_travel',
      description: `Crew change ${ref} travel cost`,
      sourceType: 'crew_change',
      sourceId: crewChange._id,
      sourceField: 'travelCostUSD',
      sourceKey: `crew_change:${String(crewChange._id)}:travel`,
    }, actor));
  }

  return rolled;
}

/**
 * Auto-roll travel costUSD into crewing. If the travel row is linked to a
 * crew change, the same sourceKey as crew-change travelCostUSD is used so
 * the cost cannot be double-counted.
 */
async function rollTravelCostIntoBudget(travel, actor = {}) {
  if (!travel) return null;
  const costUSD = Number(travel.costUSD);
  const derived = Number.isFinite(costUSD) && costUSD > 0
    ? costUSD
    : (Number(travel.estimatedCost || travel.ticketCost || 0) + Number(travel.hotelCost || 0));
  if (!(derived > 0)) return null;

  const crewChangeId = travel.crewChange || travel.crewChangeId || null;
  const sourceKey = crewChangeId
    ? `crew_change:${String(crewChangeId)}:travel`
    : `travel:${String(travel._id)}:cost`;

  return upsertRolledExpense(travel.client, {
    period: periodFromDate(travel.travelDate || travel.createdAt || new Date()),
    scope: 'crewing',
    amountUSD: derived,
    category: 'travel',
    description: `Travel ${travel.travelCode || String(travel._id)} cost`,
    sourceType: crewChangeId ? 'crew_change' : 'travel',
    sourceId: crewChangeId || travel._id,
    sourceField: 'costUSD',
    sourceKey,
  }, actor);
}

async function applyApprovedExpense(approval) {
  if (!approval?.relatedId) return null;
  const expense = await Expense.findById(approval.relatedId);
  if (!expense) return null;
  expense.status = 'approved';
  expense.approvedAt = new Date();
  expense.rejectedAt = null;
  await expense.save();
  emitBudgetUpdated('updated', expense.client, expense);
  return expense;
}

async function applyRejectedExpense(approval) {
  if (!approval?.relatedId) return null;
  const expense = await Expense.findById(approval.relatedId);
  if (!expense) return null;
  expense.status = 'rejected';
  expense.rejectedAt = new Date();
  await expense.save();
  emitBudgetUpdated('updated', expense.client, expense);
  return expense;
}

module.exports = {
  COLLECTIONS,
  BUDGET_WRITE_ROLES,
  BUDGET_FINANCIAL_ROLES,
  BUDGET_READ_ROLES,
  SHARED_ACROSS,
  EXPENSE_SCOPES,
  roleAllowed,
  canAccessBudget,
  canWriteBudget,
  canViewFinancial,
  listBudget,
  getVariance,
  createExpense,
  submitExpenseForApproval,
  ensureBudget,
  rollCrewChangeCostsIntoBudget,
  rollTravelCostIntoBudget,
  applyApprovedExpense,
  applyRejectedExpense,
  serializeExpense,
  serializeBudget,
  getMdApprovalThreshold,
  currentPeriod,
};
