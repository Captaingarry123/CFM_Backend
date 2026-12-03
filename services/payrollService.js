/**
 * Phase 4 — Payroll, Wages & Allotments
 *
 * Shared Payroll collection. Wage Overview / Allotments / Overtime /
 * Budget / Wage Scale / Reports / History all read the same records.
 * Overtime Records and New Entry mutate the same collection. Connected
 * portals never get a copy.
 *
 *   GET  /api/payroll
 *   GET  /api/payroll?page=&limit=
 *   GET  /api/payroll?includeHistory=true
 *   POST /api/payroll
 *
 * Write: HR Director, Officer
 * Read:  HR Director, Officer, Crew Manager, Crew Superintendent,
 *        Senior Officer, Managing Director
 *
 * Response: { ok: true, data } | { ok: false, error }
 */

const mongoose = require('mongoose');
const Payroll = require('../models/Payroll');
const { ROLES } = require('../config/roles');
const { emitSocketEvent } = require('./socketService');

function emitPayrollUpdated(action, clientOid, row) {
  if (!row) return;
  emitSocketEvent('payroll:updated', {
    action,
    clientId: String(clientOid),
    payrollId: String(row._id),
    payrollCode: row.payrollCode || '',
    status: row.status || '',
  });
}

const PAYROLL_WRITE_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_OFFICER,
];

const PAYROLL_READ_ROLES = [
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.MD_DIRECTOR,
];

const COLLECTIONS = ['Payroll'];

const PAYROLL_PROCESS_ROLES = [ROLES.HR_DIRECTOR];

const HISTORY_STATUSES = [
  'processed',
  'paid',
  'cancelled',
  'adjusted',
  'rejected',
  'approved',
];
const ACTIVE_STATUSES = ['draft', 'pending', 'pending_approval', 'changes_requested'];
const PENDING_STATUSES = ['pending', 'pending_approval'];
const MD_VISIBLE_STATUSES = ['approved', 'processed', 'paid'];
const EDITABLE_STATUSES = ['draft', 'changes_requested'];

const SHARED_ACROSS = [
  'hr_director',
  'crewing_officer',
  'crewing_manager',
  'crewing_superintendent',
  'senior_crewing_officer',
  'md_director',
];

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessPayroll(role) {
  return roleAllowed(role, PAYROLL_READ_ROLES);
}

function canWritePayroll(role) {
  return roleAllowed(role, PAYROLL_WRITE_ROLES);
}

function canProcessPayroll(role, userType) {
  if (userType === 'admin') return true;
  return roleAllowed(role, PAYROLL_PROCESS_ROLES);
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
    if (canAccessPayroll(role)) return;
    throw httpError('Not authorized to view Wage & Payroll', 403);
  }
  throw httpError('Not authorized to view Wage & Payroll', 403);
}

function assertWrite(role, userType) {
  if (userType === 'admin') return;
  if (userType === 'client' || userType === 'operation' || userType === 'vessel') {
    if (canWritePayroll(role)) return;
    throw httpError('Not authorized to write Wage & Payroll', 403);
  }
  throw httpError('Not authorized to write Wage & Payroll', 403);
}

function truthy(value) {
  return value === true || value === 'true' || value === '1' || value === 1;
}

function parseNumber(raw, fallback = 0) {
  if (raw == null || raw === '') return fallback;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const match = String(raw).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  if (!match) return fallback;
  return Number(match[0]);
}

function pickText(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

function parseStatus(raw) {
  if (raw == null || raw === '') return null;
  const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 'draft') return 'draft';
  if (key === 'pending' || key === 'awaiting' || key === 'submitted' || key === 'pending_approval') {
    return 'pending_approval';
  }
  if (key === 'changes_requested' || key === 'returned' || key === 'request_changes') {
    return 'changes_requested';
  }
  if (key === 'approved') return 'approved';
  if (key === 'processed' || key === 'process') return 'processed';
  if (key === 'paid' || key === 'disbursed' || key === 'completed') return 'paid';
  if (key === 'adjusted' || key === 'adjustment') return 'adjusted';
  if (key === 'rejected') return 'rejected';
  if (key === 'cancelled' || key === 'canceled') return 'cancelled';
  return null;
}

const PAYROLL_KINDS_SET = new Set([
  'wage',
  'allotment',
  'overtime',
  'budget',
  'wage_scale',
  'wage_adjustment',
]);

function parseKind(body = {}, query = {}) {
  const raw = String(
    body.kind || body.action || body.type || body.recordType || body.section
    || query.kind || query.section || ''
  )
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (/overtime/.test(raw)) return 'overtime';
  if (/allot/.test(raw)) return 'allotment';
  if (/wage_scale|scale|cba/.test(raw)) return 'wage_scale';
  if (/adjust/.test(raw)) return 'wage_adjustment';
  if (/budget/.test(raw)) return 'budget';
  if (/entry|wage|payroll|new_entry/.test(raw) && PAYROLL_KINDS_SET.has('wage')) {
    if (raw === 'payroll' || raw === 'entry' || raw === 'new_entry' || raw === 'wage') return 'wage';
  }
  if (PAYROLL_KINDS_SET.has(raw)) return raw;
  return 'wage';
}

function extractId(body = {}, params = {}) {
  return body.id || body._id || body.payrollId || params.id || null;
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function sumLineAmounts(lines = []) {
  return round2((Array.isArray(lines) ? lines : []).reduce((sum, line) => (
    sum + (Number(line?.amount) || 0)
  ), 0));
}

function parseLineList(raw) {
  if (!raw) return [];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(raw) ? raw : [];
}

function normalizeDeductionLines(raw) {
  return parseLineList(raw).map((line) => {
    const amount = parseNumber(line.amount ?? line.value);
    if (amount < 0) throw httpError('Deduction amount cannot be negative', 400);
    return {
      type: pickText(line.type, line.deductionType),
      description: pickText(line.description, line.label),
      amount,
      remarks: pickText(line.remarks, line.reference, line.notes),
    };
  });
}

function normalizeAllotmentLines(raw) {
  return parseLineList(raw).map((line) => {
    const amount = parseNumber(line.amount ?? line.allotmentAmount);
    if (amount < 0) throw httpError('Allotment amount cannot be negative', 400);
    return {
      allotteeName: pickText(line.allotteeName, line.allottee, line.name),
      relationship: pickText(line.relationship, line.beneficiaryType, line.relation),
      bankName: pickText(line.bankName, line.bank),
      amount,
      currency: pickText(line.currency) || 'USD',
      remarks: pickText(line.remarks, line.notes),
    };
  });
}

function deriveTotals(row) {
  const overtimeAmount = round2(
    Number(row.overtimeAmount)
    || ((Number(row.overtimeHours) || 0) * (Number(row.overtimeRate) || 0))
  );
  const lineDeductions = sumLineAmounts(row.deductionLines);
  const deductions = lineDeductions > 0 ? lineDeductions : round2(Number(row.deductions) || 0);
  const lineAllotments = sumLineAmounts(row.allotmentLines);
  const allotmentAmount = lineAllotments > 0
    ? lineAllotments
    : round2(Number(row.allotmentAmount) || 0);
  const computedGross = round2(
    (Number(row.basicWage) || 0) + (Number(row.allowances) || 0) + overtimeAmount
  );
  const gross = Number(row.gross) > 0 ? round2(Number(row.gross)) : computedGross;
  const net = round2(gross - deductions);
  const actual = Number(row.actualAmount) || net;
  const budget = Number(row.budgetAmount) || 0;
  const variance = round2(actual - budget);
  return { overtimeAmount, deductions, allotmentAmount, gross, net, actual, budget, variance };
}

function serializePayroll(row) {
  if (!row) return null;
  const doc = typeof row.toObject === 'function' ? row.toObject() : row;
  const totals = deriveTotals(doc);
  const variancePct = totals.budget
    ? round2((totals.variance / totals.budget) * 100)
    : 0;
  return {
    id: String(doc._id),
    _id: String(doc._id),
    payrollId: doc.payrollId || String(doc._id),
    payrollCode: doc.payrollCode || '',
    kind: doc.kind || 'wage',
    crewMember: doc.crewMember || '',
    crewRank: doc.crewRank || '',
    crewMemberId: doc.crew ? String(doc.crew) : null,
    crew: doc.crew ? String(doc.crew) : null,
    vessel: doc.vessel ? String(doc.vessel) : null,
    vesselName: doc.vesselName || '',
    period: doc.period || '',
    periodMonth: doc.periodMonth == null ? null : doc.periodMonth,
    periodYear: doc.periodYear == null ? null : doc.periodYear,
    currency: doc.currency || 'USD',
    basicWage: Number(doc.basicWage) || 0,
    allowances: Number(doc.allowances) || 0,
    overtimeHours: Number(doc.overtimeHours) || 0,
    overtimeRate: Number(doc.overtimeRate) || 0,
    overtimeAmount: totals.overtimeAmount,
    deductions: totals.deductions,
    deductionLines: Array.isArray(doc.deductionLines) ? doc.deductionLines : [],
    allotmentLines: Array.isArray(doc.allotmentLines) ? doc.allotmentLines : [],
    totalDeductions: totals.deductions,
    totalAllotments: totals.allotmentAmount,
    gross: totals.gross,
    grossAmount: totals.gross,
    net: totals.net,
    netAmount: totals.net,
    allotmentAmount: totals.allotmentAmount,
    allottee: doc.allottee || '',
    allotteeRelation: doc.allotteeRelation || '',
    allotteeBank: doc.allotteeBank || '',
    budgetAmount: totals.budget,
    actualAmount: totals.actual,
    variance: totals.variance,
    variancePct,
    wageScale: doc.wageScale || '',
    cba: doc.cba || '',
    adjustmentType: doc.adjustmentType || '',
    adjustmentAmount: Number(doc.adjustmentAmount) || 0,
    adjustmentReason: doc.adjustmentReason || '',
    processedByName: doc.processedByName || doc.createdByName || '',
    notes: doc.notes || '',
    sourceChannel: doc.sourceChannel || '',
    status: doc.status || 'pending',
    approval: doc.approval ? String(doc.approval) : null,
    submittedAt: doc.submittedAt || null,
    processedAt: doc.processedAt || null,
    paidAt: doc.paidAt || null,
    paymentReference: doc.paymentReference || '',
    rejectionReason: doc.rejectionReason || '',
    changeRequestComments: doc.changeRequestComments || '',
    createdByName: doc.createdByName || '',
    createdByRole: doc.createdByRole || '',
    updatedByName: doc.updatedByName || '',
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function recalculateRow(row) {
  const totals = deriveTotals(row);
  row.overtimeAmount = totals.overtimeAmount;
  row.deductions = totals.deductions;
  row.allotmentAmount = totals.allotmentAmount;
  row.gross = totals.gross;
  row.net = totals.net;
  row.actualAmount = totals.net;
  row.variance = totals.variance;
  if (row.allotmentLines?.length) {
    const first = row.allotmentLines[0];
    row.allottee = first.allotteeName || row.allottee;
    row.allotteeRelation = first.relationship || row.allotteeRelation;
    row.allotteeBank = first.bankName || row.allotteeBank;
  }
}

function applyFields(row, body = {}, kind, { allowStatus = false } = {}) {
  const crewMember = pickText(body.crewMember, body.crewName, body.seafarer, body.name);
  if (crewMember) row.crewMember = crewMember;
  if (!row.crewMember) {
    throw httpError('Crew Member is required', 400);
  }

  row.crewRank = pickText(body.crewRank, body.rank, row.crewRank);
  row.crew = oid(body.crewMemberId || body.crew || body.crewId) || row.crew || null;
  row.vessel = oid(body.vessel || body.vesselId) || row.vessel || null;
  row.vesselName = pickText(body.vesselName, body.vessel, row.vesselName);
  row.period = pickText(body.period, body.month, body.payrollPeriod, row.period);
  if (body.periodMonth != null) row.periodMonth = parseInt(body.periodMonth, 10) || null;
  if (body.periodYear != null) row.periodYear = parseInt(body.periodYear, 10) || null;
  row.currency = pickText(body.currency, row.currency) || 'USD';

  if (body.basicWage != null || body.basic != null || body.wage != null) {
    row.basicWage = parseNumber(body.basicWage ?? body.basic ?? body.wage);
  }
  if (body.allowances != null) row.allowances = parseNumber(body.allowances);
  if (body.overtimeHours != null || body.otHours != null || body.hours != null) {
    row.overtimeHours = parseNumber(body.overtimeHours ?? body.otHours ?? body.hours);
  }
  if (body.overtimeRate != null || body.otRate != null || body.rate != null) {
    row.overtimeRate = parseNumber(body.overtimeRate ?? body.otRate ?? body.rate);
  }
  if (body.overtimeAmount != null || body.otAmount != null) {
    row.overtimeAmount = parseNumber(body.overtimeAmount ?? body.otAmount);
  } else if (row.overtimeHours && row.overtimeRate) {
    row.overtimeAmount = round2(row.overtimeHours * row.overtimeRate);
  }

  if (body.deductionLines != null || body.deductionsList != null) {
    row.deductionLines = normalizeDeductionLines(body.deductionLines || body.deductionsList);
  }
  if (body.allotmentLines != null || body.allotments != null) {
    row.allotmentLines = normalizeAllotmentLines(body.allotmentLines || body.allotments);
  }
  if (body.deductions != null && !Array.isArray(body.deductions) && body.deductionLines == null) {
    const deductions = parseNumber(body.deductions);
    if (deductions < 0) throw httpError('Deduction amount cannot be negative', 400);
    row.deductions = deductions;
  }

  const overtimeAmount = Number(row.overtimeAmount) || 0;
  const computedGross = round2(
    (Number(row.basicWage) || 0) + (Number(row.allowances) || 0) + overtimeAmount
  );
  if (body.gross != null || body.grossAmount != null) {
    const gross = parseNumber(body.gross ?? body.grossAmount);
    if (gross < 0) throw httpError('Gross amount cannot be negative', 400);
    row.gross = gross;
  } else if (!row.gross) {
    row.gross = computedGross;
  }

  if (body.allotmentAmount != null || body.allotment != null || body.monthly != null) {
    const allotmentAmount = parseNumber(body.allotmentAmount ?? body.allotment ?? body.monthly);
    if (allotmentAmount < 0) throw httpError('Allotment amount cannot be negative', 400);
    row.allotmentAmount = allotmentAmount;
  }
  row.allottee = pickText(body.allottee, body.beneficiary, row.allottee);
  row.allotteeRelation = pickText(body.allotteeRelation, body.relation, row.allotteeRelation);
  row.allotteeBank = pickText(body.allotteeBank, body.bank, row.allotteeBank);

  if (body.budgetAmount != null || body.budget != null) {
    row.budgetAmount = parseNumber(body.budgetAmount ?? body.budget);
  }
  row.wageScale = pickText(body.wageScale, body.scale, row.wageScale);
  row.cba = pickText(body.cba, body.cbaName, row.cba);
  row.adjustmentType = pickText(body.adjustmentType, row.adjustmentType);
  if (body.adjustmentAmount != null) row.adjustmentAmount = parseNumber(body.adjustmentAmount);
  row.adjustmentReason = pickText(body.adjustmentReason, body.reason, row.adjustmentReason);
  row.notes = pickText(body.notes, body.remarks, row.notes);

  row.kind = kind || row.kind || 'wage';

  if (allowStatus) {
    const explicitStatus = parseStatus(body.status);
    if (explicitStatus) row.status = explicitStatus;
  }

  const channel = pickText(body.sourceChannel, body.channel);
  if (channel) row.sourceChannel = channel;

  recalculateRow(row);
}

function isHistory(row) {
  return HISTORY_STATUSES.includes(row.status);
}

function isPending(row) {
  return ACTIVE_STATUSES.includes(row.status);
}

function isWage(row) {
  return row.kind === 'wage';
}

function isAllotment(row) {
  return row.kind === 'allotment'
    || Number(row.allotmentAmount) > 0
    || (Array.isArray(row.allotmentLines) && row.allotmentLines.length > 0);
}

function isOvertime(row) {
  return row.kind === 'overtime';
}

function isBudget(row) {
  return row.kind === 'budget' || Number(row.budgetAmount) > 0;
}

function isWageScale(row) {
  return row.kind === 'wage_scale' || Boolean(row.wageScale);
}

function isAdjustment(row) {
  return row.kind === 'wage_adjustment' || row.status === 'adjusted';
}

function money(n) {
  return round2(Number(n) || 0);
}

function buildBudget(all) {
  const byVessel = new Map();
  all.forEach((row) => {
    const key = row.vesselName || 'Unassigned';
    if (!byVessel.has(key)) {
      byVessel.set(key, {
        vesselName: key,
        crewCount: 0,
        gross: 0,
        deductions: 0,
        net: 0,
        overtimeAmount: 0,
        allotmentAmount: 0,
        budgetAmount: 0,
        actualAmount: 0,
        variance: 0,
        processedByName: '',
        status: 'pending',
        records: [],
      });
    }
    const bucket = byVessel.get(key);
    bucket.crewCount += 1;
    bucket.gross += money(row.gross);
    bucket.deductions += money(row.deductions);
    bucket.net += money(row.net);
    bucket.overtimeAmount += money(row.overtimeAmount);
    bucket.allotmentAmount += money(row.allotmentAmount);
    bucket.budgetAmount += money(row.budgetAmount);
    bucket.actualAmount += money(row.actualAmount || row.net);
    bucket.records.push(row);
    if (row.processedByName) bucket.processedByName = row.processedByName;
    if (row.status === 'paid' || row.status === 'processed') bucket.status = row.status;
  });
  return [...byVessel.values()].map((row) => {
    row.variance = round2(row.actualAmount - row.budgetAmount);
    row.variancePct = row.budgetAmount
      ? round2((row.variance / row.budgetAmount) * 100)
      : 0;
    row.gross = round2(row.gross);
    row.net = round2(row.net);
    row.deductions = round2(row.deductions);
    row.overtimeAmount = round2(row.overtimeAmount);
    row.allotmentAmount = round2(row.allotmentAmount);
    row.budgetAmount = round2(row.budgetAmount);
    row.actualAmount = round2(row.actualAmount);
    return row;
  });
}

function buildSummary(all) {
  return buildBudget(all).map((row) => ({
    vesselName: row.vesselName,
    crew: row.crewCount,
    gross: row.gross,
    deductions: row.deductions,
    net: row.net,
    currency: 'USD',
    processedByName: row.processedByName || '',
    status: row.status,
  }));
}

function buildCostVariance(budget) {
  return budget.map((row) => ({
    vesselName: row.vesselName,
    budgeted: row.budgetAmount,
    actual: row.actualAmount,
    variance: row.variance,
    variancePct: row.variancePct,
    trend: row.variance > 0 ? 'up' : row.variance < 0 ? 'down' : 'flat',
  }));
}

function buildReports(all, budget) {
  const totalNet = round2(all.reduce((sum, row) => sum + money(row.net), 0));
  const totalOt = round2(all.reduce((sum, row) => sum + money(row.overtimeAmount), 0));
  const totalAllot = round2(all.reduce((sum, row) => sum + money(row.allotmentAmount), 0));
  const totalBudget = round2(budget.reduce((sum, row) => sum + money(row.budgetAmount), 0));
  const totalActual = round2(budget.reduce((sum, row) => sum + money(row.actualAmount), 0));
  return {
    monthlyPayroll: totalNet,
    overtimeCost: totalOt,
    allotments: totalAllot,
    budget: totalBudget,
    actual: totalActual,
    variance: round2(totalActual - totalBudget),
    vessels: budget.length,
    crew: all.length,
    items: budget,
  };
}

function prefixForKind(kind) {
  if (kind === 'allotment') return 'ALT';
  if (kind === 'budget') return 'BDG';
  if (kind === 'wage_scale') return 'SCL';
  if (kind === 'wage_adjustment') return 'ADJ';
  return 'PAY';
}

async function nextPayrollCode(clientOid, prefix = 'PAY') {
  const year = new Date().getFullYear();
  const count = await Payroll.countDocuments({
    client: clientOid,
    payrollCode: new RegExp(`^${prefix}-${year}-`),
  });
  return `${prefix}-${year}-${String(count + 1).padStart(4, '0')}`;
}

async function usePayrollCodeForOvertime(clientOid) {
  const rows = await Payroll.find({
    client: clientOid,
    kind: 'overtime',
    payrollCode: /^OT-/i,
  }).sort({ createdAt: 1 });
  if (!rows.length) return;
  const Approval = require('../models/Approval');
  for (const row of rows) {
    const previous = row.payrollCode;
    row.payrollCode = await nextPayrollCode(clientOid, 'PAY');
    await row.save();
    await Approval.updateMany(
      { client: clientOid, relatedId: row._id },
      { $set: { referenceCode: row.payrollCode, title: `Payroll ${row.payrollCode}` } }
    );
    if (previous !== row.payrollCode) {
      emitPayrollUpdated('updated', clientOid, row);
    }
  }
}

function defaultStatusForKind(kind) {
  if (kind === 'allotment') return 'pending';
  if (kind === 'wage_adjustment') return 'adjusted';
  if (kind === 'wage_scale') return 'processed';
  if (kind === 'budget') return 'processed';
  return 'draft';
}

function assignedVesselIdsOf(actor = {}) {
  const raw = actor.assignedVesselIds || actor.assignedVessels || [];
  return (Array.isArray(raw) ? raw : [])
    .map((item) => {
      if (!item) return '';
      if (typeof item === 'string') return item;
      return String(item._id || item.id || item.vesselId || '');
    })
    .filter(Boolean);
}

function applyVesselScope(records, actor = {}, query = {}) {
  const assigned = assignedVesselIdsOf(actor);
  const companyWide = actor.role === ROLES.CREWING_OFFICER
    || actor.role === ROLES.SENIOR_CREWING_OFFICER;
  const requested = pickText(query.vesselId, query.vessel);
  if (requested) {
    const needle = requested.toLowerCase();
    if (!companyWide && assigned.length && !assigned.includes(String(requested))) {
      const named = records.filter((row) => String(row.vesselName || '').toLowerCase() === needle);
      return named.length ? named : [];
    }
    return records.filter((row) => String(row.vessel || '') === String(requested)
      || String(row.vesselName || '').toLowerCase() === needle);
  }
  if (companyWide || !assigned.length) return records;
  return records.filter((row) => !row.vessel || assigned.includes(String(row.vessel)));
}

function matchesSearch(row, search) {
  if (!search) return true;
  const hay = [
    row.payrollCode,
    row.payrollId,
    row.crewMember,
    row.crewMemberId,
    row.crewRank,
    row.vesselName,
  ].join(' ').toLowerCase();
  return hay.includes(String(search).trim().toLowerCase());
}

function paginate(list, page, limit) {
  if (!limit) return list;
  return list.slice((page - 1) * limit, (page - 1) * limit + limit);
}

async function listPayroll(clientId, query = {}, actor = {}) {
  assertRead(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  await usePayrollCodeForOvertime(clientOid);

  const includeHistory = truthy(query.includeHistory);
  const statusFilter = parseStatus(query.status);
  const kindFilter = parseKind({}, query);
  const hasKindQuery = Boolean(query.kind || query.section);
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limitRaw = parseInt(query.limit, 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : null;

  const all = (await Payroll.find({ client: clientOid }).sort({ createdAt: -1 }).lean())
    .map(serializePayroll);

  let records = applyVesselScope(all, actor, query);
  if (actor.role === ROLES.MD_DIRECTOR) {
    records = records.filter((row) => MD_VISIBLE_STATUSES.includes(row.status));
  }
  if (statusFilter) {
    if (statusFilter === 'pending_approval') {
      records = records.filter((row) => PENDING_STATUSES.includes(row.status));
    } else {
      records = records.filter((row) => row.status === statusFilter);
    }
  } else if (includeHistory) {
    records.sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
  } else {
    records = records.filter((row) => row.status !== 'cancelled');
  }
  if (hasKindQuery) {
    records = records.filter((row) => row.kind === kindFilter);
  }
  const search = pickText(query.search, query.q, query.payrollCode);
  if (search) records = records.filter((row) => matchesSearch(row, search));
  const crewFilter = pickText(query.crew, query.crewName, query.crewMember, query.crewMemberId);
  if (crewFilter) {
    records = records.filter((row) => matchesSearch(row, crewFilter));
  }
  const rankFilter = pickText(query.rank, query.crewRank);
  if (rankFilter) {
    records = records.filter((row) => String(row.crewRank || '').toLowerCase() === rankFilter.toLowerCase());
  }
  const periodFilter = pickText(query.period, query.payrollPeriod);
  if (periodFilter) {
    records = records.filter((row) => String(row.period || '').toLowerCase().includes(periodFilter.toLowerCase()));
  }
  const currencyFilter = pickText(query.currency);
  if (currencyFilter) {
    records = records.filter((row) => String(row.currency || '').toLowerCase() === currencyFilter.toLowerCase());
  }
  const allotteeFilter = pickText(query.allottee);
  if (allotteeFilter) {
    const needle = allotteeFilter.toLowerCase();
    records = records.filter((row) => (
      String(row.allottee || '').toLowerCase().includes(needle)
      || (row.allotmentLines || []).some((line) => String(line.allotteeName || '').toLowerCase().includes(needle))
    ));
  }
  const dateFrom = query.dateFrom || query.createdFrom;
  const dateTo = query.dateTo || query.createdTo;
  if (dateFrom) {
    const from = new Date(dateFrom);
    if (!Number.isNaN(from.getTime())) {
      records = records.filter((row) => row.createdAt && new Date(row.createdAt) >= from);
    }
  }
  if (dateTo) {
    const to = new Date(dateTo);
    if (!Number.isNaN(to.getTime())) {
      to.setHours(23, 59, 59, 999);
      records = records.filter((row) => row.createdAt && new Date(row.createdAt) <= to);
    }
  }

  const pageSource = includeHistory || hasKindQuery
    ? records
    : records.filter((row) => (row.kind || 'wage') === 'wage');
  const pageTotal = pageSource.length;
  const paged = paginate(pageSource, page, limit);

  const scopedAll = actor.role === ROLES.MD_DIRECTOR
    ? applyVesselScope(all, actor, query).filter((row) => MD_VISIBLE_STATUSES.includes(row.status))
    : applyVesselScope(all, actor, query);
  const kpiSource = statusFilter || search || crewFilter ? records : scopedAll.filter((row) => row.status !== 'cancelled');
  const wages = scopedAll.filter(isWage);
  const allotmentsAll = scopedAll.filter(isAllotment);
  const overtime = scopedAll.filter(isOvertime);
  const wageScale = scopedAll.filter(isWageScale);
  const adjustments = scopedAll.filter(isAdjustment);
  const history = scopedAll.filter(isHistory);
  const pending = scopedAll.filter(isPending);
  const wageRows = scopedAll.filter((row) => (row.kind || 'wage') === 'wage' && row.status !== 'cancelled');
  const overtimeRows = scopedAll.filter((row) => row.kind === 'overtime' && row.status !== 'cancelled');
  const budget = buildBudget(wageRows);
  const summary = buildSummary(wageRows);
  const costVariance = buildCostVariance(budget);
  const reports = buildReports(wageRows, budget);
  reports.overtimeCost = round2(overtimeRows.reduce((sum, row) => sum + money(row.overtimeAmount || row.net), 0));

  const allotments = paginate(allotmentsAll, page, limit);

  return {
    ok: true,
    data: {
      source: 'payroll',
      collections: COLLECTIONS,
      records: paged,
      overview: {
        stats: {
          total: scopedAll.filter((row) => row.status !== 'cancelled').length,
          pending: pending.length,
          processed: scopedAll.filter((row) => row.status === 'processed').length,
          paid: scopedAll.filter((row) => row.status === 'paid').length,
          overtime: overtime.length,
          allotments: allotmentsAll.length,
          monthlyPayroll: reports.monthlyPayroll,
          overtimeCost: reports.overtimeCost,
          allotmentTotal: reports.allotments,
          variancePct: reports.budget
            ? round2((reports.variance / reports.budget) * 100)
            : 0,
        },
        records: kpiSource,
      },
      wages,
      payroll: summary,
      summary,
      allotments,
      overtime,
      budget: {
        items: budget,
        pagination: {
          page,
          limit: limit || allotmentsAll.length || 20,
          total: budget.length,
        },
      },
      wageScale,
      adjustments,
      reports,
      costVariance,
      history: includeHistory ? records : history,
      pending,
      sharedAcross: SHARED_ACROSS,
      pagination: {
        page,
        limit: limit || pageTotal || 20,
        total: pageTotal,
      },
    },
  };
}

async function loadPayroll(clientOid, payrollId) {
  if (payrollId == null || payrollId === '') {
    throw httpError('Payroll id is required', 400);
  }
  const key = String(payrollId);
  let row = null;
  if (mongoose.Types.ObjectId.isValid(key)) {
    row = await Payroll.findById(key);
  }
  if (!row) {
    row = await Payroll.findOne({
      client: clientOid,
      $or: [{ payrollId: key }, { payrollCode: key }],
    });
  }
  if (!row) throw httpError('Payroll record not found', 404);
  if (String(row.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }
  return row;
}

async function hydrateCrew(row, body = {}) {
  const crewId = oid(body.crewMemberId || body.crew || body.crewId || row.crew);
  if (!crewId) return;
  try {
    const Crew = require('../models/Crew');
    const crew = await Crew.findById(crewId).select('fullName rank vessel currentVessel');
    if (!crew) return;
    row.crew = crew._id;
    if (!row.crewMember) row.crewMember = crew.fullName || '';
    if (!row.crewRank) row.crewRank = crew.rank || '';
    const vesselRef = crew.currentVessel || crew.vessel;
    if (!row.vessel && vesselRef) {
      row.vessel = oid(vesselRef._id || vesselRef) || row.vessel;
      row.vesselName = pickText(row.vesselName, vesselRef.name);
    }
  } catch (err) {
    console.error('[payroll] crew hydrate failed', err?.message || err);
  }
}

async function createPayroll(clientId, body = {}, actor = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const kind = parseKind(body);
  if (kind === 'wage') {
    const crewMemberId = oid(body.crewMemberId || body.crew || body.crewId);
    if (!crewMemberId) throw httpError('crewMemberId is required', 400);
    if (!pickText(body.period, body.month, body.payrollPeriod)) {
      throw httpError('Payroll period is required', 400);
    }
    if (body.gross == null && body.grossAmount == null && body.basicWage == null && body.basic == null) {
      throw httpError('Gross amount is required', 400);
    }
  }

  const row = new Payroll({
    client: clientOid,
    kind,
    status: defaultStatusForKind(kind),
    createdBy: oid(actor.staffId) || oid(actor.userId),
    createdByName: actor.staffName || '',
    createdByRole: actor.role || '',
    processedByName: actor.staffName || '',
  });

  applyFields(row, body, kind, { allowStatus: false });
  await hydrateCrew(row, body);

  const prefix = prefixForKind(kind);
  row.payrollCode = await nextPayrollCode(clientOid, prefix);

  await row.save();
  row.payrollId = String(row._id);
  await row.save();
  const serialized = serializePayroll(row);
  emitPayrollUpdated('created', clientOid, row);
  const message = kind === 'overtime' ? 'Overtime record saved' : 'Payroll record created';
  return {
    ok: true,
    data: {
      payroll: serialized,
      message,
      sharedAcross: SHARED_ACROSS,
    },
  };
}

async function updatePayroll(clientId, body = {}, actor = {}, params = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const payrollId = extractId(body, params);
  const row = await loadPayroll(clientOid, payrollId);
  const kind = parseKind({ ...body, kind: body.kind || row.kind });
  const editable = EDITABLE_STATUSES.includes(row.status)
    || (row.kind === 'overtime' && row.status === 'pending');
  if (!editable) {
    throw httpError(`Cannot edit payroll in status "${row.status}"`, 409);
  }

  applyFields(row, body, kind || row.kind, { allowStatus: false });
  await hydrateCrew(row, body);
  row.updatedBy = oid(actor.staffId) || oid(actor.userId);
  row.updatedByName = actor.staffName || '';
  if (!row.payrollId) row.payrollId = String(row._id);
  await row.save();
  emitPayrollUpdated('updated', clientOid, row);

  return {
    ok: true,
    data: {
      payroll: serializePayroll(row),
      message: 'Payroll record updated',
      sharedAcross: SHARED_ACROSS,
    },
  };
}

async function upsertPayroll(clientId, body = {}, actor = {}, params = {}) {
  const existingId = extractId(body, params);
  if (existingId) {
    return updatePayroll(clientId, body, actor, params);
  }
  return createPayroll(clientId, body, actor);
}

async function getPayrollById(clientId, payrollId, actor = {}) {
  assertRead(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const row = await loadPayroll(clientOid, payrollId);
  return { ok: true, data: serializePayroll(row) };
}

async function submitPayroll(clientId, payrollId, actor = {}) {
  assertWrite(actor.role, actor.userType);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);
  const row = await loadPayroll(clientOid, payrollId);

  if (row.status === 'pending_approval' && row.approval) {
    return { ok: true, data: serializePayroll(row), alreadySubmitted: true };
  }
  if (!EDITABLE_STATUSES.includes(row.status) && !(row.kind === 'overtime' && row.status === 'pending')) {
    throw httpError(`Cannot submit. Current status is "${row.status}"`, 409);
  }
  if (!row.period) throw httpError('Payroll period is required', 400);
  if (!row.crew && row.crewMember) {
    const Crew = require('../models/Crew');
    const needle = String(row.crewMember).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const crew = await Crew.findOne({ fullName: new RegExp(`^${needle}$`, 'i') }).select('_id');
    if (crew) row.crew = crew._id;
  }
  if (!row.crew) throw httpError('crewMemberId is required', 400);

  const { createPayrollApproval } = require('./approvalService');
  const approval = await createPayrollApproval(row, actor);
  row.status = 'pending_approval';
  row.approval = approval._id;
  row.submittedAt = row.submittedAt || new Date();
  row.submittedBy = oid(actor.staffId) || oid(actor.userId);
  row.changeRequestComments = '';
  await row.save();
  emitPayrollUpdated('submitted', clientOid, row);
  return { ok: true, data: serializePayroll(row) };
}

async function applyPayrollDecision(approval, action, comments = '', actor = {}) {
  const id = oid(approval?.relatedId);
  if (!id) return null;
  const row = await Payroll.findById(id);
  if (!row) return null;
  const note = String(comments || '').trim();
  if (action === 'request_changes') {
    row.status = 'changes_requested';
    row.changeRequestComments = note;
  } else if (action === 'rejected') {
    row.status = 'rejected';
    row.rejectionReason = note;
  } else if (action === 'approved') {
    row.status = 'approved';
  } else if (action === 'step_approved') {
    row.status = 'pending_approval';
  }
  await row.save();
  emitPayrollUpdated(action, row.client, row);
  return row;
}

async function markProcessed(clientId, payrollId, actor = {}, body = {}) {
  if (!canProcessPayroll(actor.role, actor.userType)) {
    throw httpError('Not authorized to process payroll', 403);
  }
  const clientOid = oid(clientId);
  const row = await loadPayroll(clientOid, payrollId);
  if (row.status === 'processed' || row.status === 'paid') {
    throw httpError('Payroll is already processed', 409);
  }
  if (row.status !== 'approved') {
    throw httpError('Payroll must be approved before processing', 409);
  }
  row.status = 'processed';
  row.processedAt = new Date();
  row.processedByName = actor.staffName || '';
  row.updatedBy = oid(actor.staffId) || oid(actor.userId);
  row.updatedByName = actor.staffName || '';
  if (body.paymentReference) row.paymentReference = String(body.paymentReference).trim();
  await row.save();
  emitPayrollUpdated('processed', clientOid, row);
  return { ok: true, data: serializePayroll(row) };
}

async function markPaid(clientId, payrollId, actor = {}, body = {}) {
  if (!canProcessPayroll(actor.role, actor.userType)) {
    throw httpError('Not authorized to mark payroll as paid', 403);
  }
  const clientOid = oid(clientId);
  const row = await loadPayroll(clientOid, payrollId);
  if (row.status === 'paid') {
    throw httpError('Payroll is already paid', 409);
  }
  if (row.status === 'draft' || row.status === 'pending' || row.status === 'pending_approval' || row.status === 'changes_requested') {
    throw httpError('Payroll cannot be paid before final approval', 409);
  }
  if (row.status !== 'processed') {
    throw httpError(`Invalid status transition from "${row.status}" to paid`, 409);
  }
  row.status = 'paid';
  row.paidAt = new Date();
  row.paymentReference = pickText(body.paymentReference, body.reference, row.paymentReference);
  row.updatedBy = oid(actor.staffId) || oid(actor.userId);
  row.updatedByName = actor.staffName || '';
  await row.save();
  emitPayrollUpdated('paid', clientOid, row);
  return { ok: true, data: serializePayroll(row) };
}

module.exports = {
  PAYROLL_WRITE_ROLES,
  PAYROLL_READ_ROLES,
  PAYROLL_PROCESS_ROLES,
  COLLECTIONS,
  SHARED_ACROSS,
  roleAllowed,
  canAccessPayroll,
  canWritePayroll,
  canProcessPayroll,
  listPayroll,
  getPayrollById,
  createPayroll,
  updatePayroll,
  upsertPayroll,
  submitPayroll,
  applyPayrollDecision,
  markProcessed,
  markPaid,
};
