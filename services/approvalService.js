/**
 * STEP 14 — Approval Workflow (Phase 1)
 *
 * Shared Approval collection. Fixed-order steps (not random):
 *   Record → Submit → Approval created → Step 1 Supt → Step 2 Manager → Final
 *
 * Only the current step-holder may act. Later approvers get HTTP 403.
 *
 * APIs:
 *   GET  /api/approvals?status=pending
 *   GET  /api/approvals?includeHistory=true
 *   POST /api/approvals/:id/act   { approved: true } | { approved: false }
 *
 * Response: { ok: true, data }
 *
 * Crew Change chain comes from config/roles.js APPROVAL_CHAIN.crew_change
 * (Superintendent → Crew Manager) — not hardcoded in the route.
 */

const mongoose = require('mongoose');
const Approval = require('../models/Approval');
const CrewChange = require('../models/CrewChange');
const Staff = require('../models/Staff');
require('../models/CrewAssignment');
const Expense = require('../models/Expense');
require('../models/Travel');
require('../models/LeaveRequest');
require('../models/Payroll');
const {
  ROLES,
  APPROVAL_CHAIN,
  CONTRACT_APPROVER_ROLES,
  resolvePortalRole,
} = require('../config/roles');
const {
  notifyNextApprover,
  notifyCrewChangeApproved,
  notifyCrewChangeRejected,
  notifyApprovalSubmitted,
  notifyStandaloneNextApprover,
} = require('./crewChangeNotificationService');
const { emitSocketEvent } = require('./socketService');

async function emitCrewChangeUpdate(crewChangeId) {
  if (!crewChangeId) return;
  const populated = await CrewChange.findById(crewChangeId)
    .populate('vessel', 'name imoNumber')
    .populate('approval')
    .populate('onSigners.crew', 'personalInfo.firstName personalInfo.lastName')
    .populate('offSigners.crew', 'personalInfo.firstName personalInfo.lastName');
  if (populated) emitSocketEvent('crew_change:updated', populated);
}

async function emitApprovalUpdate(approvalOrId, action = 'updated') {
  try {
    let approval = approvalOrId;
    if (!approval || !approval.referenceCode || !approval.populated?.('relatedId')) {
      const id = approval?._id || approvalOrId;
      approval = await Approval.findById(id)
        .populate('vessel', 'name imoNumber')
        .populate('relatedId');
    }
    if (!approval) return;
    emitSocketEvent('approval:updated', {
      action,
      clientId: String(approval.client),
      approvalId: String(approval._id),
      type: approval.type,
      status: approval.status,
      approval: serializeApproval(approval),
    });
  } catch (err) {
    console.warn('[socket] approval emit failed:', err?.message || err);
  }
}

const CREW_CHANGE_CHAIN = APPROVAL_CHAIN.crew_change || [
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_MANAGER,
];

/** Spec: these portals read the same Approval records */
const APPROVAL_READ_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.DPA,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
];

const APPROVAL_PRIMARY_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_MANAGER,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.DPA,
  ROLES.SENIOR_CREWING_OFFICER,
];

const ROLE_LABELS = {
  [ROLES.CREWING_SUPERINTENDENT]: 'Crewing Superintendent',
  [ROLES.CREWING_MANAGER]: 'Crewing Manager',
  [ROLES.CREWING_COORDINATOR]: 'Crewing Coordinator',
  [ROLES.FLEET_DIRECTOR]: 'Fleet Director',
  [ROLES.MD_DIRECTOR]: 'MD Director',
  [ROLES.HR_DIRECTOR]: 'HR Director',
  [ROLES.CREWING_OFFICER]: 'Crewing Officer',
};

const BUDGET_EXPENSE_CHAIN = APPROVAL_CHAIN.budget_expense || [
  ROLES.CREWING_MANAGER,
  ROLES.HR_DIRECTOR,
];

function isBudgetExpenseApproval(approval) {
  if (!approval) return false;
  return approval.type === 'budget'
    || approval.relatedType === 'budget_expense';
}

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessApprovals(role) {
  return roleAllowed(role, APPROVAL_READ_ROLES);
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

function assertReadAccess(role, userType, isStaff = false) {
  if (userType === 'admin' || (!isStaff && userType === 'client')) return;
  if (canAccessApprovals(role)) return;
  throw httpError('Not authorized to access Approvals', 403);
}

function currentStepOf(approval) {
  if (!approval) return null;
  const steps = approval.steps || [];
  return steps.find((s) => s.stepNumber === approval.currentStep) || null;
}

function canActOnCurrentStep(role, approval, actor = {}) {
  const step = currentStepOf(approval);
  if (!step || step.status !== 'pending') return false;
  if (approval.status !== 'pending') return false;

  if (actor?.userType === 'admin' || (!actor?.isStaff && actor?.userType === 'client')) {
    return true;
  }

  if (!role) return false;

  if (role === ROLES.DPA || role === ROLES.MD_DIRECTOR) {
    return true;
  }

  if (isContractAssignmentApproval(approval)) {
    return CONTRACT_APPROVER_ROLES.includes(role) || role === ROLES.FLEET_DIRECTOR;
  }

  const approvers = [step.roleKey, ...(step.alternateRoleKeys || [])].filter(Boolean);
  return approvers.includes(role);
}

/**
 * Who is behind a budget request: whoever submitted it, plus whoever created
 * the expense (a draft can be created by one person and submitted by another).
 */
function budgetRequesterIds(approval, expense = null) {
  return [approval?.requestedBy, expense?.createdBy]
    .filter(Boolean)
    .map((id) => String(id._id || id));
}

/** Staff logins share the company's userId, so staff are identified by staffId only. */
function isBudgetRequester(approval, expense, actor = {}) {
  if (!isBudgetExpenseApproval(approval)) return false;
  const actorId = actor.staffId || (actor.isStaff ? null : actor.userId);
  return Boolean(actorId) && budgetRequesterIds(approval, expense).includes(String(actorId));
}

async function loadBudgetExpense(approval) {
  if (!approval?.relatedId || !isBudgetExpenseApproval(approval)) return null;
  return Expense.findById(approval.relatedId).select('createdBy createdByRole').lean();
}

/**
 * Requesters cannot decide their own budget request. If they are the only
 * people holding the next step's role, that step goes to the MD instead of
 * waiting on someone who is not allowed to act.
 */
async function resolveNextBudgetStep(approval, expense, nextStep) {
  if (!nextStep || nextStep.roleKey === ROLES.MD_DIRECTOR) return nextStep;
  const requesterIds = budgetRequesterIds(approval, expense);
  const staff = await Staff.find({ client: approval.client, isActive: true }).select('designation').lean();
  const holderIds = staff
    .filter((row) => resolvePortalRole(row, 'client') === nextStep.roleKey)
    .map((row) => String(row._id));
  if (holderIds.some((id) => !requesterIds.includes(id))) return nextStep;
  const requesterHoldsStep = holderIds.length > 0 || expense?.createdByRole === nextStep.roleKey;
  if (!requesterHoldsStep) return nextStep;

  const mdStep = approval.steps.find(
    (s) => s.stepNumber > nextStep.stepNumber && s.roleKey === ROLES.MD_DIRECTOR
  );
  if (mdStep) {
    nextStep.status = 'skipped';
    nextStep.comments = 'Skipped: the requester cannot approve their own budget request';
    return mdStep;
  }
  nextStep.roleKey = ROLES.MD_DIRECTOR;
  nextStep.roleLabel = ROLE_LABELS[ROLES.MD_DIRECTOR];
  return nextStep;
}

function approvalVesselId(approval) {
  const vessel = approval?.vessel;
  if (!vessel) return '';
  if (typeof vessel === 'object') return String(vessel._id || vessel.id || '');
  return String(vessel);
}

/**
 * Vessels on the logged-in staff record.
 * null = unrestricted (admin). [] = this login has no vessel assignment.
 */
async function assignedVesselIdsForActor(actor = {}) {
  if (actor.userType === 'admin') return null;
  if (actor.staffId) {
    const staff = await Staff.findById(actor.staffId).select('responsibilityVessel').lean();
    if (staff) {
      return (staff.responsibilityVessel || []).map((id) => String(id)).filter(Boolean);
    }
  }
  if (Array.isArray(actor.assignedVesselIds)) {
    return actor.assignedVesselIds.map((id) => String(id)).filter(Boolean);
  }
  return [];
}

async function contractVesselGate(actor = {}, clientId) {
  const vesselIds = await assignedVesselIdsForActor(actor);
  if (vesselIds == null) return { unrestricted: true, vesselIds: [], coveredByRole: new Set() };
  const peers = clientId
    ? await Staff.find({ client: clientId, isActive: true }).select('designation responsibilityVessel').lean()
    : [];
  const coveredByRole = new Set();
  for (const peer of peers) {
    if (resolvePortalRole(peer, 'client') !== actor.role) continue;
    for (const id of peer.responsibilityVessel || []) coveredByRole.add(String(id));
  }
  return { unrestricted: false, vesselIds, coveredByRole };
}

function passesContractVesselGate(approval, gate) {
  if (!isContractAssignmentApproval(approval)) return true;
  const vesselId = approvalVesselId(approval);
  if (!vesselId || gate.unrestricted) return true;
  if (gate.vesselIds.includes(vesselId)) return true;
  // Dummy login with no vessel cannot act.
  if (!gate.vesselIds.length) return false;
  // Real role login can act when nobody in that role is assigned to this vessel.
  return !gate.coveredByRole.has(vesselId);
}

async function assertContractVesselAccess(approval, actor = {}) {
  if (actor.role === ROLES.DPA || actor.role === ROLES.MD_DIRECTOR || actor.role === ROLES.FLEET_DIRECTOR) {
    return;
  }
  if (!isContractAssignmentApproval(approval)) return;
  const gate = await contractVesselGate(actor, approval.client);
  if (passesContractVesselGate(approval, gate)) return;
  throw httpError(
    'Only the staff login assigned to this vessel and approval role can act on this contract',
    403
  );
}

const APPROVAL_CREATE_ROLES = [
  ROLES.CREWING_OFFICER,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.CREWING_MANAGER,
];

const TYPE_LABELS = {
  crew_change: 'Crew Change',
  travel: 'Travel',
  contract: 'Contract',
  budget: 'Budget',
  document_verification: 'Document Verification',
  leave_request: 'Leave Request',
  payroll: 'Payroll',
  other: 'Other',
};

function chainTypeForApproval(type = 'other') {
  if (type === 'budget') return 'budget_expense';
  if (type === 'document_verification') return 'document_verification';
  if (APPROVAL_CHAIN[type]) return type;
  return 'crew_change';
}

function isDocumentVerificationApproval(approval) {
  if (!approval) return false;
  return approval.type === 'document_verification'
    || approval.relatedType === 'document_verification';
}

function isContractAssignmentApproval(approval) {
  if (!approval) return false;
  return approval.type === 'contract'
    || approval.relatedModel === 'CrewAssignment';
}

async function nextApprovalReferenceCode(clientId) {
  const year = new Date().getFullYear();
  const prefix = `AP-${year}-`;
  const latest = await Approval.findOne({
    client: clientId,
    referenceCode: new RegExp(`^${prefix}`),
  })
    .sort({ referenceCode: -1 })
    .select('referenceCode')
    .lean();
  let seq = 1;
  if (latest?.referenceCode) {
    const part = latest.referenceCode.split('-').pop();
    const n = parseInt(part, 10);
    if (!Number.isNaN(n)) seq = n + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function mapPriority(value = '') {
  const v = String(value || '').toLowerCase();
  if (v.includes('urgent') || v.includes('same day')) return 'urgent';
  if (v.includes('high')) return 'high';
  return 'normal';
}

function mapFormType(value = '') {
  const v = String(value || '').toLowerCase();
  if (v.includes('crew change')) return 'crew_change';
  if (v.includes('travel')) return 'travel';
  if (v.includes('contract')) return 'contract';
  if (v.includes('budget') || v.includes('payment') || v.includes('vendor')) return 'budget';
  return 'other';
}

function parseRecommendedAction(value = '') {
  const v = String(value || '').toLowerCase().trim();
  if (['approved', 'approve', 'rejected', 'reject'].includes(v)) {
    return v.startsWith('reject') ? 'rejected' : 'approved';
  }
  return '';
}

function shortDateLabel(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' });
}

function durationFromSignOnOff(startValue, endValue) {
  if (!startValue || !endValue) return '';
  const start = new Date(startValue);
  const end = new Date(endValue);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return '';
  let months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth());
  let days = end.getUTCDate() - start.getUTCDate();
  if (days < 0) {
    months -= 1;
    days += new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 0)).getUTCDate();
  }
  const parts = [];
  if (months > 0) parts.push(months === 1 ? '1 month' : `${months} months`);
  if (days > 0) parts.push(days === 1 ? '1 day' : `${days} days`);
  return parts.join(' ') || '0 days';
}

function budgetViewOf(a, step) {
  const related = a.relatedId && typeof a.relatedId === 'object' ? a.relatedId : {};
  const amountUSD = related.amountUSD != null ? Number(related.amountUSD) : null;
  let amountLabel = '—';
  if (amountUSD != null && Number.isFinite(amountUSD)) {
    amountLabel = `$${amountUSD.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    })}`;
  }
  const scope = related.scope ? String(related.scope) : '';
  const category = related.category ? String(related.category) : '';
  const period = related.period ? String(related.period) : '';
  const expenseCode = related.expenseCode || a.referenceCode || '';
  const vesselName = related.vesselName
    || (a.vessel && typeof a.vessel === 'object' ? a.vessel.name : '')
    || '';
  let review = '';
  const status = String(a.status || '').toLowerCase();
  if (status === 'pending' && step) {
    review = `Awaiting ${step.roleLabel || ROLE_LABELS[step.roleKey] || step.roleKey}`;
  } else if (a.status) {
    review = String(a.status);
  }
  return {
    amountUSD,
    amountLabel,
    scope,
    category,
    period,
    expenseCode,
    description: related.description || a.description || '',
    vesselName,
    requestedBy: a.requestedByName || related.createdByName || '',
    review,
  };
}

function contractViewOf(a, step) {
  const related = a.relatedId && typeof a.relatedId === 'object' ? a.relatedId : {};
  const title = String(a.title || '');
  const descriptionParts = String(a.description || '')
    .split(/\s*[—–-]\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  const contract = related.contractReference
    || title.replace(/^contract approval:\s*/i, '').trim()
    || '';
  const crew = related.crewMember || descriptionParts[0] || '';
  const rank = related.rank || descriptionParts[1] || '';
  const vesselName = related.vesselName
    || (a.vessel && typeof a.vessel === 'object' ? a.vessel.name : '')
    || descriptionParts[2]
    || '';
  const party = [crew, rank, vesselName].filter(Boolean).join(' · ');
  let value = '';
  if (related.wageUSD != null && related.wageUSD !== '') {
    const amount = Number(related.wageUSD);
    value = Number.isNaN(amount) ? String(related.wageUSD) : `$${amount.toLocaleString('en-US')}`;
  }
  const start = shortDateLabel(related.joiningDate || related.startDate);
  const end = shortDateLabel(related.expectedSignOffDate || related.signOffDate || related.endDate);
  const duration = durationFromSignOnOff(
    related.joiningDate || related.startDate,
    related.expectedSignOffDate || related.signOffDate || related.endDate
  ) || (related.contractMonths ? `${related.contractMonths} months` : '');
  const requestedBy = a.requestedByName || related.createdByName || '';
  let review = '';
  const status = String(a.status || '').toLowerCase();
  if (status === 'pending' && step) {
    review = `Awaiting ${step.roleLabel || ROLE_LABELS[step.roleKey] || step.roleKey}`;
  } else if (a.status) {
    review = String(a.status);
  }
  return {
    contract,
    ref: contract,
    crew,
    rank,
    vessel: vesselName,
    signOn: start,
    signOff: end,
    party,
    value,
    duration,
    requestedBy,
    review,
  };
}

function serializeApproval(doc) {
  if (!doc) return null;
  const a = doc.toObject ? doc.toObject() : doc;
  const step = (a.steps || []).find((s) => s.stepNumber === a.currentStep) || null;
  const contractView = a.type === 'contract' || a.relatedModel === 'CrewAssignment'
    ? contractViewOf(a, step)
    : null;
  const budgetView = isBudgetExpenseApproval(a)
    ? budgetViewOf(a, step)
    : null;
  const related = a.relatedId && typeof a.relatedId === 'object' ? a.relatedId : {};
  const payrollView = (a.type === 'payroll' || a.relatedModel === 'Payroll')
    ? {
      payrollId: related.payrollId || (related._id ? String(related._id) : ''),
      payrollCode: related.payrollCode || a.referenceCode || '',
      crewMember: related.crewMember || '',
      crewRank: related.crewRank || '',
      vesselName: related.vesselName || '',
      period: related.period || '',
      currency: related.currency || 'USD',
      kind: related.kind || '',
      overtimeHours: related.overtimeHours || 0,
      overtimeAmount: related.overtimeAmount || 0,
      gross: related.gross || 0,
      deductions: related.deductions || 0,
      allotmentAmount: related.allotmentAmount || 0,
      net: related.net || 0,
      status: related.status || '',
      submittedBy: a.requestedByName || related.createdByName || '',
      submittedAt: a.submittedAt || related.submittedAt || null,
    }
    : null;
  return {
    _id: a._id,
    id: String(a._id),
    referenceCode: a.referenceCode || '',
    type: a.type || 'crew_change',
    typeLabel: TYPE_LABELS[a.type] || a.type || 'Other',
    relatedType: a.relatedType || 'crew_change',
    relatedId: a.relatedId || null,
    vessel: a.vessel || null,
    title: a.title || '',
    description: a.description || '',
    priority: a.priority || 'normal',
    recommendedAction: a.recommendedAction || '',
    requestedBy: a.requestedBy || null,
    requestedByName: a.requestedByName || contractView?.requestedBy || '',
    contractView,
    budgetView,
    payrollView,
    submittedAt: a.submittedAt || null,
    status: a.status,
    currentStep: a.currentStep,
    currentApprover: step ? step.roleKey : null,
    currentApproverLabel: step ? (step.roleLabel || ROLE_LABELS[step.roleKey] || step.roleKey) : null,
    steps: (a.steps || []).map((s) => ({
      stepNumber: s.stepNumber,
      roleKey: s.roleKey,
      roleLabel: s.roleLabel || ROLE_LABELS[s.roleKey] || s.roleKey,
      status: s.status,
      actedBy: s.actedBy || null,
      actedByName: s.actedByName || '',
      actedAt: s.actedAt || null,
      comments: s.comments || '',
    })),
    completedAt: a.completedAt || null,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

function buildChainSteps(type = 'crew_change', extraRoles = []) {
  if (type === 'contract' || type === 'assignment') {
    const [primary, ...alternateRoleKeys] = CONTRACT_APPROVER_ROLES;
    return [{
      stepNumber: 1,
      roleKey: primary,
      alternateRoleKeys,
      roleLabel: CONTRACT_APPROVER_ROLES.map((r) => ROLE_LABELS[r] || r).join(' or '),
      status: 'pending',
    }];
  }

  const chain = [...(APPROVAL_CHAIN[type] || CREW_CHANGE_CHAIN)];
  for (const roleKey of extraRoles) {
    if (roleKey && !chain.includes(roleKey)) chain.push(roleKey);
  }
  return chain.map((roleKey, i) => ({
    stepNumber: i + 1,
    roleKey,
    roleLabel: ROLE_LABELS[roleKey] || roleKey,
    status: 'pending',
  }));
}

async function notifyContractApproversSubmitted(approval, clientId) {
  for (const roleKey of CONTRACT_APPROVER_ROLES) {
    try {
      await notifyApprovalSubmitted(approval, clientId, roleKey);
    } catch (err) {
      console.error('[approval] contract notify failed', roleKey, err?.message || err);
    }
  }
}

function buildBudgetExpenseSteps(includeMd = false) {
  const extra = includeMd ? [ROLES.MD_DIRECTOR] : [];
  return buildChainSteps('budget_expense', extra);
}

/**
 * Create the shared Approval for a submitted Crew Change.
 * Steps come from APPROVAL_CHAIN.crew_change (Supt → Manager).
 */
async function createCrewChangeApproval(crewChange, actor = {}) {
  const steps = buildChainSteps('crew_change');
  const approval = await Approval.create({
    client: crewChange.client,
    referenceCode: crewChange.referenceCode,
    type: 'crew_change',
    relatedType: 'crew_change',
    relatedModel: 'CrewChange',
    relatedId: crewChange._id,
    vessel: crewChange.vessel,
    title: `Crew Change ${crewChange.referenceCode}`,
    description: crewChange.reason || crewChange.notes || 'Crew change approval request',
    requestedBy: actor.staffId || crewChange.createdBy || null,
    requestedByName: actor.staffName || crewChange.createdByName || '',
    status: 'pending',
    currentStep: 1,
    steps,
  });
  await emitApprovalUpdate(approval, 'submitted');
  return approval;
}

/**
 * Create the shared Approval for a submitted budget expense.
 * Chain: Crewing Manager → HR Director → MD (only if amount exceeds configured threshold).
 */
async function createBudgetExpenseApproval(expense, actor = {}, options = {}) {
  const includeMd = options.includeMd === true;
  const steps = buildBudgetExpenseSteps(includeMd);
  const approval = await Approval.create({
    client: expense.client,
    referenceCode: expense.expenseCode,
    type: 'budget',
    relatedType: 'budget_expense',
    relatedModel: 'Expense',
    relatedId: expense._id,
    vessel: expense.vessel || undefined,
    title: `Budget expense ${expense.expenseCode || ''}`.trim(),
    description: expense.description || 'Budget expense approval request',
    requestedBy: actor.staffId || expense.createdBy || null,
    requestedByName: actor.staffName || expense.createdByName || '',
    status: 'pending',
    currentStep: 1,
    steps,
  });
  await emitApprovalUpdate(approval, 'submitted');
  const firstStep = steps[0];
  if (firstStep?.roleKey) {
    await notifyApprovalSubmitted(approval, expense.client, firstStep.roleKey);
  }
  return approval;
}

/**
 * F14 — travel_booking above the configured threshold.
 * Chain is APPROVAL_CHAIN.travel_booking (Crewing Superintendent only).
 */
async function createTravelBookingApproval(travel, actor = {}) {
  const steps = buildChainSteps('travel_booking');
  const approval = await Approval.create({
    client: travel.client,
    referenceCode: travel.travelCode,
    type: 'travel',
    relatedType: 'travel',
    relatedModel: 'Travel',
    relatedId: travel._id,
    vessel: travel.vessel || undefined,
    title: `Travel booking ${travel.travelCode || ''}`.trim(),
    description: [
      travel.crewMember,
      travel.direction,
      `${travel.from || ''} → ${travel.to || ''}`,
      travel.costUSD != null ? `USD ${travel.costUSD}` : '',
    ].filter(Boolean).join(' · '),
    requestedBy: actor.staffId || travel.createdBy || null,
    requestedByName: actor.staffName || travel.createdByName || '',
    status: 'pending',
    currentStep: 1,
    steps,
  });
  await notifyApprovalSubmitted(approval, travel.client, steps[0].roleKey);
  await emitApprovalUpdate(approval, 'submitted');
  return approval;
}

/**
 * F28 — leave_request. Chain is Crewing Manager only.
 * Repeated submit returns the existing pending approval.
 */
async function createLeaveRequestApproval(leave, actor = {}) {
  const existing = await Approval.findOne({
    client: leave.client,
    relatedModel: 'LeaveRequest',
    relatedId: leave._id,
    status: { $in: ['pending', 'approved'] },
  });
  if (existing) return existing;

  const steps = buildChainSteps('leave_request');
  const approval = await Approval.create({
    client: leave.client,
    referenceCode: leave.referenceCode,
    type: 'leave_request',
    relatedType: 'leave_request',
    relatedModel: 'LeaveRequest',
    relatedId: leave._id,
    vessel: leave.vessel || undefined,
    title: `Leave ${leave.referenceCode || ''}`.trim(),
    description: [
      leave.crewName,
      leave.rank,
      leave.leaveType,
      leave.reason,
    ].filter(Boolean).join(' · '),
    requestedBy: actor.staffId || leave.createdBy || null,
    requestedByName: actor.staffName || leave.createdByName || '',
    status: 'pending',
    currentStep: 1,
    steps,
    submittedAt: new Date(),
  });
  try {
    await notifyApprovalSubmitted(approval, leave.client, steps[0].roleKey);
  } catch (err) {
    console.error('[approval] leave notify failed', err?.message || err);
  }
  await emitApprovalUpdate(approval, 'submitted');
  return approval;
}

/**
 * F41 — payroll. Chain: Crewing Manager → HR Director.
 * Repeated submit reuses the existing pending approval.
 */
async function createPayrollApproval(payroll, actor = {}) {
  const existing = await Approval.findOne({
    client: payroll.client,
    relatedModel: 'Payroll',
    relatedId: payroll._id,
    status: { $in: ['pending', 'approved'] },
  });
  if (existing) return existing;

  const steps = buildChainSteps('payroll');
  const approval = await Approval.create({
    client: payroll.client,
    referenceCode: payroll.payrollCode,
    type: 'payroll',
    relatedType: 'payroll',
    relatedModel: 'Payroll',
    relatedId: payroll._id,
    vessel: payroll.vessel || undefined,
    title: `Payroll ${payroll.payrollCode || ''}`.trim(),
    description: [
      payroll.crewMember,
      payroll.crewRank,
      payroll.vesselName,
      payroll.period,
      payroll.currency,
      payroll.gross != null ? `${payroll.currency || 'USD'} ${payroll.gross}` : '',
    ].filter(Boolean).join(' · '),
    requestedBy: actor.staffId || payroll.createdBy || null,
    requestedByName: actor.staffName || payroll.createdByName || '',
    status: 'pending',
    currentStep: 1,
    steps,
    submittedAt: new Date(),
  });
  try {
    await notifyApprovalSubmitted(approval, payroll.client, steps[0].roleKey);
  } catch (err) {
    console.error('[approval] payroll notify failed', err?.message || err);
  }
  await emitApprovalUpdate(approval, 'submitted');
  return approval;
}

async function listApprovals(clientId, query = {}, actor = {}) {
  assertReadAccess(actor.role, actor.userType, actor.isStaff);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;

  const includeHistory =
    query.includeHistory === 'true' || query.includeHistory === true;
  const mineOnly = query.mineOnly === 'true' || query.mineOnly === true;
  const mySubmissions =
    query.mySubmissions === 'true' || query.mySubmissions === true;

  const filter = { client: clientOid };
  if (query.type) filter.type = query.type;

  if (mySubmissions && actor.staffId) {
    filter.requestedBy = oid(actor.staffId);
    if (!query.status && !includeHistory) {
      filter.status = { $in: ['draft', 'pending', 'approved', 'rejected'] };
    }
  } else if (includeHistory) {
    filter.status = { $in: ['approved', 'rejected'] };
  } else if (query.status && query.status !== 'all') {
    filter.status = query.status;
  } else if (!query.status) {
    filter.status = 'pending';
  }

  let rows = await Approval.find(filter)
    .populate('vessel', 'name imoNumber')
    .populate('relatedId')
    .sort({ updatedAt: -1, createdAt: -1 });

  if (mineOnly && (!query.status || query.status === 'pending') && !includeHistory && !mySubmissions) {
    const gate = await contractVesselGate(actor, clientOid);
    rows = rows.filter((a) => (
      canActOnCurrentStep(actor.role, a)
      && !isBudgetRequester(a, a.relatedId, actor)
      && passesContractVesselGate(a, gate)
    ));
  }

  const total = rows.length;
  const pageRows = rows.slice(skip, skip + limit);

  return {
    ok: true,
    data: pageRows.map(serializeApproval),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

async function listApprovalInbox(clientId, query = {}, actor = {}) {
  return listApprovals(
    clientId,
    { ...query, status: 'pending', mineOnly: 'true' },
    actor
  );
}

function assertCanCreateApproval(actor = {}) {
  if (actor.userType === 'admin') return;
  if (roleAllowed(actor.role, APPROVAL_CREATE_ROLES)) return;
  throw httpError('Not authorized to create approval requests', 403);
}

/**
 * POST /api/approvals — create draft approval request (F02 Part 1).
 * Server-set fields (status, requestedBy, referenceCode) are ignored from body.
 */
async function createApproval(clientId, body = {}, actor = {}) {
  assertCanCreateApproval(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const type = mapFormType(body.type || body.approvalType || '');
  const title = String(body.title || body.subject || '').trim();
  const description = String(body.description || body.comment || body.details || '').trim();
  const recommendedAction = parseRecommendedAction(body.action || body.recommendedAction || '');

  if (!title) throw httpError('Subject is required', 400);
  if (!description) throw httpError('Details / comment is required', 400);

  const vesselId = oid(body.vesselId || body.vessel);
  const priority = mapPriority(body.priority);
  const fingerprint = {
    client: clientOid,
    requestedBy: oid(actor.staffId),
    title,
    type,
    status: 'draft',
  };

  if (fingerprint.requestedBy) {
    const recent = await Approval.findOne(fingerprint)
      .sort({ createdAt: -1 })
      .populate('vessel', 'name imoNumber');
    if (recent && Date.now() - new Date(recent.createdAt).getTime() < 2 * 60 * 1000) {
      return { ok: true, data: serializeApproval(recent), duplicate: true };
    }
  }

  const referenceCode = await nextApprovalReferenceCode(clientOid);
  const approval = await Approval.create({
    client: clientOid,
    referenceCode,
    type,
    relatedType: 'other',
    vessel: vesselId || undefined,
    title,
    description,
    priority,
    recommendedAction,
    requestedBy: actor.staffId || null,
    requestedByName: actor.staffName || '',
    status: 'draft',
    currentStep: 0,
    steps: [],
  });

  const populated = await Approval.findById(approval._id).populate('vessel', 'name imoNumber');
  await emitApprovalUpdate(populated, 'created');
  return { ok: true, data: serializeApproval(populated) };
}

/**
 * POST /api/approvals/:id/submit — start approval chain (F02 Part 2).
 */
async function submitApproval(clientId, approvalId, actor = {}) {
  assertReadAccess(actor.role, actor.userType);
  const clientOid = oid(clientId);
  const id = oid(approvalId);
  if (!clientOid || !id) throw httpError('Invalid approval id', 400);

  const approval = await Approval.findById(id);
  if (!approval) throw httpError('Approval not found', 404);
  if (String(approval.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }
  if (approval.status !== 'draft') {
    if (approval.status === 'pending') {
      return { ok: true, data: serializeApproval(approval), alreadySubmitted: true };
    }
    throw httpError(`Cannot submit. Current status is "${approval.status}"`, 400);
  }

  const isRequester =
    actor.staffId && approval.requestedBy
    && String(approval.requestedBy) === String(actor.staffId);
  if (!isRequester && !roleAllowed(actor.role, APPROVAL_CREATE_ROLES) && actor.userType !== 'admin') {
    throw httpError('Only the requester can submit this approval', 403);
  }

  const chainKey = chainTypeForApproval(approval.type);
  const steps = buildChainSteps(chainKey);
  if (!steps.length) throw httpError('No approval chain configured for this type', 400);

  approval.steps = steps;
  approval.currentStep = 1;
  approval.status = 'pending';
  approval.submittedAt = new Date();
  await approval.save();

  const firstStep = steps[0];
  await notifyApprovalSubmitted(approval, clientOid, firstStep.roleKey);

  const populated = await Approval.findById(approval._id)
    .populate('vessel', 'name imoNumber')
    .populate('relatedId');

  await emitApprovalUpdate(populated, 'submitted');
  return { ok: true, data: serializeApproval(populated) };
}

async function getApprovalById(clientId, approvalId, actor = {}) {
  assertReadAccess(actor.role, actor.userType);
  const clientOid = oid(clientId);
  const id = oid(approvalId);
  if (!clientOid || !id) throw httpError('Invalid approval id', 400);

  const row = await Approval.findById(id)
    .populate('vessel', 'name imoNumber')
    .populate('relatedId');
  if (!row) throw httpError('Approval not found', 404);
  if (String(row.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }

  return { ok: true, data: serializeApproval(row) };
}

function parseActBody(body = {}) {
  const comments = body.comments || body.reason || body.remarks || '';
  const action = String(body.action || body.status || '').toLowerCase().trim();
  if (['request_changes', 'changes_requested', 'return', 'returned'].includes(action)) {
    return { kind: 'request_changes', comments };
  }
  if (typeof body.approved === 'boolean') {
    return { kind: body.approved ? 'approved' : 'rejected', comments };
  }
  if (body.approved === 'true' || body.approved === 'false') {
    return { kind: body.approved === 'true' ? 'approved' : 'rejected', comments };
  }
  if (['approved', 'approve', 'true', 'yes'].includes(action)) {
    return { kind: 'approved', comments };
  }
  if (['rejected', 'reject', 'false', 'no'].includes(action)) {
    return { kind: 'rejected', comments };
  }
  throw httpError('approved must be true or false (or action: approved / rejected / request_changes)', 400);
}

/**
 * POST /api/approvals/:id/act
 * Only the current step-holder may act. Later approvers → 403.
 */
async function actOnApproval(clientId, approvalId, body = {}, actor = {}) {
  assertReadAccess(actor.role, actor.userType, actor.isStaff);
  const clientOid = oid(clientId);
  const id = oid(approvalId);
  if (!clientOid || !id) throw httpError('Invalid approval id', 400);

  const { kind, comments } = parseActBody(body);
  const isApprove = kind === 'approved';
  const isRequestChanges = kind === 'request_changes';

  const approval = await Approval.findById(id);
  if (!approval) throw httpError('Approval not found', 404);
  if (String(approval.client) !== String(clientOid)) {
    throw httpError('Access denied', 403);
  }
  if (approval.status !== 'pending') {
    throw httpError(`Approval is already ${approval.status}`, 409);
  }

  const stepIndex = (approval.steps || []).findIndex(
    (s) => s.stepNumber === approval.currentStep
  );
  if (stepIndex < 0) throw httpError('Invalid approval step state', 400);

  const step = approval.steps[stepIndex];
  if (!canActOnCurrentStep(actor.role, approval, actor)) {
    const required = isContractAssignmentApproval(approval)
      ? CONTRACT_APPROVER_ROLES.join(' or ')
      : step.roleKey;
    throw httpError(`Current step requires role '${required}'`, 403);
  }
  await assertContractVesselAccess(approval, actor);

  const requestedExpense = await loadBudgetExpense(approval);
  if (isBudgetRequester(approval, requestedExpense, actor)) {
    throw httpError('You cannot approve or reject your own budget request. Another approver must decide it.', 403);
  }

  if (isRequestChanges || !isApprove) {
    const remarks = String(comments || '').trim();
    if (!remarks) {
      throw httpError(isRequestChanges ? 'Comments are required to request changes' : 'Rejection remarks are required', 400);
    }
  }

  if (isRequestChanges) {
    step.comments = comments || '';
    approval.markModified('steps');
    await approval.save();
    if (approval.relatedModel === 'Payroll' || approval.type === 'payroll') {
      const { applyPayrollDecision } = require('./payrollService');
      await applyPayrollDecision(approval, 'request_changes', comments, actor);
    }
    await emitApprovalUpdate(approval, 'changes_requested');
    return {
      ok: true,
      data: serializeApproval(approval),
      currentStep: approval.currentStep,
      currentApprover: step.roleKey,
      approvalResult: 'changes_requested',
    };
  }

  step.status = isApprove ? 'approved' : 'rejected';
  step.actedBy = actor.staffId || actor.userId || null;
  step.actedByName = actor.staffName || '';
  step.actedAt = new Date();
  step.comments = comments || '';
  approval.markModified('steps');

  const budgetExpense = isBudgetExpenseApproval(approval);
  const linkedCrewChange = !budgetExpense && approval.relatedId && (
    approval.relatedModel === 'CrewChange' || approval.type === 'crew_change'
  );
  const crewChange = linkedCrewChange
    ? await CrewChange.findById(approval.relatedId)
    : null;

  if (!isApprove) {
    approval.status = 'rejected';
    approval.completedAt = new Date();
    await approval.save();

    if (budgetExpense) {
      const { applyRejectedExpense } = require('./budgetService');
      await applyRejectedExpense(approval);
    } else if (crewChange) {
      crewChange.status = 'rejected';
      crewChange.rejectedAt = new Date();
      crewChange.rejectionReason = comments || '';
      await crewChange.save();
      await notifyCrewChangeRejected(crewChange, approval.client, comments);
      await emitCrewChangeUpdate(crewChange._id);
    } else if (approval.relatedModel === 'Document') {
      const { applyDocumentVerificationRejected } = require('./documentService');
      await applyDocumentVerificationRejected(approval, comments);
    } else if (isDocumentVerificationApproval(approval)) {
      const { applyCertificateVerificationRejected } = require('./certificateService');
      await applyCertificateVerificationRejected(approval, comments);
    } else if (isContractAssignmentApproval(approval)) {
      const { applyAssignmentVerificationRejected } = require('./assignmentService');
      await applyAssignmentVerificationRejected(approval, comments);
    } else if (approval.relatedModel === 'Travel') {
      const { applyTravelBookingDecision } = require('./travelService');
      await applyTravelBookingDecision(approval, false, comments);
    } else if (approval.relatedModel === 'LeaveRequest' || approval.type === 'leave_request') {
      const { applyLeaveDecision } = require('./leaveService');
      await applyLeaveDecision(approval, false, comments, actor);
    } else if (approval.relatedModel === 'Payroll' || approval.type === 'payroll') {
      const { applyPayrollDecision } = require('./payrollService');
      await applyPayrollDecision(approval, 'rejected', comments, actor);
    }

    await emitApprovalUpdate(approval, 'rejected');
    return {
      ok: true,
      data: serializeApproval(approval),
      currentStep: approval.currentStep,
      currentApprover: null,
      notificationReceiver: crewChange?.createdBy ? 'requester' : null,
      approvalResult: 'rejected',
    };
  }

  let nextStep = (approval.steps || []).find(
    (s) => s.stepNumber === approval.currentStep + 1
  );
  if (budgetExpense) {
    nextStep = await resolveNextBudgetStep(approval, requestedExpense, nextStep);
  }

  if (isContractAssignmentApproval(approval)) {
    for (const s of approval.steps || []) {
      if (s !== step && s.status === 'pending') s.status = 'skipped';
    }
    approval.markModified('steps');
  } else if (nextStep) {
    approval.currentStep = nextStep.stepNumber;
    await approval.save();

    let notifyResult = null;
    if (crewChange) {
      notifyResult = await notifyNextApprover(crewChange, approval.client, nextStep.roleKey);
      await emitCrewChangeUpdate(crewChange._id);
    } else {
      notifyResult = await notifyStandaloneNextApprover(approval, approval.client, nextStep.roleKey);
    }

    if (approval.relatedModel === 'Payroll' || approval.type === 'payroll') {
      const { applyPayrollDecision } = require('./payrollService');
      await applyPayrollDecision(approval, 'step_approved', comments, actor);
    }

    await emitApprovalUpdate(approval, 'step_approved');
    return {
      ok: true,
      data: serializeApproval(approval),
      currentStep: approval.currentStep,
      currentApprover: nextStep.roleKey,
      notificationReceiver: nextStep.roleKey,
      notification: notifyResult,
      approvalResult: 'step_approved',
    };
  }

  approval.status = 'approved';
  approval.completedAt = new Date();
  await approval.save();

  if (budgetExpense) {
    const { applyApprovedExpense } = require('./budgetService');
    await applyApprovedExpense(approval);
  } else if (crewChange) {
    crewChange.status = 'approved';
    crewChange.approvedAt = new Date();
    await crewChange.save();
    await notifyCrewChangeApproved(crewChange, approval.client);
    await emitCrewChangeUpdate(crewChange._id);
  } else if (approval.relatedModel === 'Document') {
    const { applyDocumentVerificationApproved } = require('./documentService');
    await applyDocumentVerificationApproved(approval, actor);
  } else if (isDocumentVerificationApproval(approval)) {
    const { applyCertificateVerificationApproved } = require('./certificateService');
    await applyCertificateVerificationApproved(approval, actor);
  } else if (isContractAssignmentApproval(approval)) {
    const { applyAssignmentVerificationApproved } = require('./assignmentService');
    await applyAssignmentVerificationApproved(approval, actor);
  } else if (approval.relatedModel === 'Travel') {
    const { applyTravelBookingDecision } = require('./travelService');
    await applyTravelBookingDecision(approval, true, comments);
  } else if (approval.relatedModel === 'LeaveRequest' || approval.type === 'leave_request') {
    const { applyLeaveDecision } = require('./leaveService');
    await applyLeaveDecision(approval, true, comments, actor);
  } else if (approval.relatedModel === 'Payroll' || approval.type === 'payroll') {
    const { applyPayrollDecision } = require('./payrollService');
    await applyPayrollDecision(approval, 'approved', comments, actor);
  }

  await emitApprovalUpdate(approval, 'approved');
  return {
    ok: true,
    data: serializeApproval(approval),
    currentStep: approval.currentStep,
    currentApprover: null,
    notificationReceiver: budgetExpense ? null : ROLES.MASTER,
    approvalResult: 'approved',
    crewChangeStatus: crewChange?.status,
  };
}

function resolveActorRole(user = {}, userType = '') {
  return resolvePortalRole(user, userType);
}

module.exports = {
  CREW_CHANGE_CHAIN,
  APPROVAL_READ_ROLES,
  APPROVAL_PRIMARY_ROLES,
  APPROVAL_CREATE_ROLES,
  ROLE_LABELS,
  BUDGET_EXPENSE_CHAIN,
  roleAllowed,
  canAccessApprovals,
  canActOnCurrentStep,
  currentStepOf,
  serializeApproval,
  buildChainSteps,
  buildBudgetExpenseSteps,
  notifyContractApproversSubmitted,
  nextApprovalReferenceCode,
  createCrewChangeApproval,
  createBudgetExpenseApproval,
  createTravelBookingApproval,
  createLeaveRequestApproval,
  createPayrollApproval,
  createApproval,
  submitApproval,
  listApprovals,
  listApprovalInbox,
  getApprovalById,
  actOnApproval,
  resolveActorRole,
};
