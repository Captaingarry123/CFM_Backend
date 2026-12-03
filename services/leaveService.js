/**
 * F28 — Leave & Vacation
 * One LeaveRequest document shared by HR Director and Crewing Manager.
 * HR Director creates and submits. Crewing Manager approves via Approval.
 */

const mongoose = require('mongoose');
const LeaveRequest = require('../models/LeaveRequest');
const { LEAVE_TYPES } = require('../models/LeaveRequest');
const Crew = require('../models/Crew');
const { ROLES } = require('../config/roles');
const { emitSocketEvent } = require('./socketService');

const OPEN_STATUSES = ['pending', 'pending_approval'];
const VESSEL_BOUND_ROLES = [ROLES.MASTER, ROLES.HOD];
const READ_ROLES = [ROLES.HR_DIRECTOR, ROLES.CREWING_MANAGER];
const CREATE_ROLES = [ROLES.HR_DIRECTOR];

function roleAllowed(role, list) {
  return Boolean(role) && list.includes(role);
}

function oid(id) {
  if (!id) return null;
  const value = id._id || id;
  const str = String(value);
  return mongoose.Types.ObjectId.isValid(str) ? new mongoose.Types.ObjectId(str) : null;
}

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function parseDateOnly(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function dayCount(fromDate, toDate) {
  const ms = toDate.getTime() - fromDate.getTime();
  return Math.floor(ms / 86400000) + 1;
}

function businessKeyOf(crewId, fromDate, toDate, leaveType, reason) {
  return [
    String(crewId),
    fromDate.toISOString().slice(0, 10),
    toDate.toISOString().slice(0, 10),
    leaveType,
    String(reason || '').trim().toLowerCase(),
  ].join('|');
}

function isVesselBound(actor = {}) {
  return actor.userType === 'vessel' || roleAllowed(actor.role, VESSEL_BOUND_ROLES);
}

function ownVesselIds(actor = {}) {
  const ids = [];
  if (actor.vesselId) ids.push(String(actor.vesselId));
  if (actor.activeStaffVesselId) ids.push(String(actor.activeStaffVesselId));
  if (Array.isArray(actor.assignedVesselIds)) {
    actor.assignedVesselIds.forEach((id) => ids.push(String(id)));
  }
  return [...new Set(ids.filter((id) => oid(id)))];
}

function assertRead(actor = {}) {
  if (actor.userType === 'admin') return;
  if (roleAllowed(actor.role, READ_ROLES)) return;
  if (isVesselBound(actor)) return;
  throw httpError('Role not permitted for this action', 403);
}

function assertCreate(actor = {}) {
  if (actor.userType === 'admin') return;
  if (roleAllowed(actor.role, CREATE_ROLES)) return;
  throw httpError('Role not permitted for this action', 403);
}

function emitLeaveUpdated(row, action) {
  if (!row) return;
  emitSocketEvent('leave:updated', {
    action,
    clientId: String(row.client),
    leaveId: String(row._id),
    status: row.status,
    record: serializeLeave(row),
  });
}

function serializeLeave(doc) {
  if (!doc) return null;
  const row = doc.toObject ? doc.toObject() : doc;
  const vesselObj = row.vessel && typeof row.vessel === 'object' ? row.vessel : null;
  const approvalId = row.approval && typeof row.approval === 'object'
    ? row.approval._id || row.approval
    : row.approval;
  return {
    _id: row._id,
    id: String(row._id),
    leaveId: String(row._id),
    referenceCode: row.referenceCode || '',
    crewMemberId: row.crewMemberId ? String(row.crewMemberId._id || row.crewMemberId) : '',
    crewName: row.crewName || '',
    rank: row.rank || '',
    vesselId: vesselObj?._id ? String(vesselObj._id) : (row.vessel ? String(row.vessel) : ''),
    vesselName: row.vesselName || vesselObj?.name || '',
    leaveType: row.leaveType || '',
    fromDate: row.fromDate || null,
    toDate: row.toDate || null,
    days: row.days || 0,
    duration: row.days ? `${row.days} day${row.days === 1 ? '' : 's'}` : '',
    reason: row.reason || '',
    status: row.status,
    createdBy: row.createdBy || null,
    createdByName: row.createdByName || '',
    verified: row.verified === true,
    approvalId: approvalId ? String(approvalId) : '',
    submittedAt: row.submittedAt || null,
    approvedByName: row.approvedByName || '',
    approvedAt: row.approvedAt || null,
    rejectedAt: row.rejectedAt || null,
    rejectionReason: row.rejectionReason || '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function nextReferenceCode(clientOid) {
  const year = new Date().getUTCFullYear();
  const prefix = `LV-${year}-`;
  const latest = await LeaveRequest.findOne({
    client: clientOid,
    referenceCode: new RegExp(`^${prefix}`),
  })
    .sort({ referenceCode: -1 })
    .select('referenceCode')
    .lean();
  let seq = 1;
  if (latest?.referenceCode) {
    const n = parseInt(String(latest.referenceCode).split('-').pop(), 10);
    if (!Number.isNaN(n)) seq = n + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function applyReadScope(filter, actor) {
  if (isVesselBound(actor)) {
    const ids = ownVesselIds(actor).map((id) => oid(id)).filter(Boolean);
    filter.vessel = ids.length ? { $in: ids } : { $in: [] };
    return;
  }
  if (!roleAllowed(actor.role, READ_ROLES) && actor.userType !== 'admin') {
    const staffId = oid(actor.staffId);
    filter.createdBy = staffId || { $in: [] };
  }
}

function startOfUtcDay(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

async function buildSummary(clientOid, actor) {
  const filter = { client: clientOid };
  applyReadScope(filter, actor);
  const rows = await LeaveRequest.find(filter).select('status fromDate toDate leaveType').lean();
  const today = startOfUtcDay();
  const in7 = new Date(today.getTime() + 7 * 86400000);
  let pending = 0;
  let pendingApproval = 0;
  let onLeaveNow = 0;
  let returning7d = 0;
  let annualDays = 0;
  rows.forEach((row) => {
    if (row.status === 'pending') pending += 1;
    if (row.status === 'pending_approval') pendingApproval += 1;
    if (row.status !== 'approved' || !row.fromDate || !row.toDate) return;
    const from = startOfUtcDay(new Date(row.fromDate));
    const to = startOfUtcDay(new Date(row.toDate));
    if (from <= today && to >= today) onLeaveNow += 1;
    if (to >= today && to <= in7) returning7d += 1;
    if (row.leaveType === 'Annual Leave' || row.leaveType === 'Vacation') {
      annualDays += dayCount(from, to);
    }
  });
  return {
    pending,
    pendingApproval,
    pendingRequests: pending + pendingApproval,
    onLeaveNow,
    returning7d,
    restViolations: 0,
    mlcAlerts: 0,
    annualDays,
  };
}

async function listLeave(clientId, query = {}, actor = {}) {
  assertRead(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const filter = { client: clientOid };
  applyReadScope(filter, actor);

  const status = String(query.status || '').trim().toLowerCase();
  const includeHistory = query.includeHistory === 'true' || query.includeHistory === true;
  if (status === 'pending') {
    filter.status = { $in: OPEN_STATUSES };
  } else if (status === 'completed' || status === 'approved' || includeHistory) {
    filter.status = includeHistory ? { $in: ['approved', 'rejected'] } : 'approved';
  } else if (status && status !== 'all') {
    filter.status = status;
  }

  const rows = await LeaveRequest.find(filter).sort({ createdAt: -1 }).limit(500);
  const summary = await buildSummary(clientOid, actor);
  return {
    ok: true,
    data: rows.map(serializeLeave),
    summary,
  };
}

async function createLeave(clientId, body = {}, actor = {}, options = {}) {
  assertCreate(actor);
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const crewMemberId = oid(body.crewMemberId || body.crewId);
  if (!crewMemberId) throw httpError('crewMemberId is required', 400);

  const fromDate = parseDateOnly(body.fromDate);
  const toDate = parseDateOnly(body.toDate);
  if (!fromDate) throw httpError('fromDate is required', 400);
  if (!toDate) throw httpError('toDate is required', 400);
  if (toDate < fromDate) throw httpError('toDate must be on or after fromDate', 400);

  const leaveType = String(body.leaveType || '').trim();
  if (!leaveType) throw httpError('leaveType is required', 400);
  if (!LEAVE_TYPES.includes(leaveType)) {
    throw httpError(`leaveType is not allowed. Allowed: ${LEAVE_TYPES.join(', ')}`, 400);
  }

  const reason = String(body.reason || '').trim();
  const idempotencyKey = String(options.idempotencyKey || '').trim();
  const key = businessKeyOf(crewMemberId, fromDate, toDate, leaveType, reason);

  if (idempotencyKey) {
    const byKey = await LeaveRequest.findOne({ client: clientOid, idempotencyKey });
    if (byKey) return { ok: true, data: serializeLeave(byKey), duplicate: true };
  }

  const openMatch = await LeaveRequest.findOne({
    client: clientOid,
    businessKey: key,
    status: { $in: OPEN_STATUSES },
  });
  if (openMatch) return { ok: true, data: serializeLeave(openMatch), duplicate: true };

  const crew = await Crew.findById(crewMemberId).populate('currentVessel', 'name');
  if (!crew) throw httpError('Crew member not found', 400);

  const vesselObj = crew.currentVessel && typeof crew.currentVessel === 'object' ? crew.currentVessel : null;
  const vesselId = vesselObj?._id || crew.currentVessel || null;
  const referenceCode = await nextReferenceCode(clientOid);

  const row = await LeaveRequest.create({
    client: clientOid,
    referenceCode,
    crewMemberId,
    crewName: crew.fullName || '',
    rank: crew.rank || '',
    vessel: vesselId || undefined,
    vesselName: vesselObj?.name || crew.vessel || '',
    leaveType,
    fromDate,
    toDate,
    days: dayCount(fromDate, toDate),
    reason,
    businessKey: key,
    idempotencyKey,
    status: 'pending',
    createdBy: oid(actor.staffId) || oid(actor.userId),
    createdByName: actor.staffName || '',
    verified: false,
  });

  emitLeaveUpdated(row, 'created');
  return { ok: true, data: serializeLeave(row) };
}

async function submitLeave(clientId, leaveId, actor = {}) {
  assertCreate(actor);
  const clientOid = oid(clientId);
  const id = oid(leaveId);
  if (!clientOid || !id) throw httpError('Invalid leave id', 400);

  const row = await LeaveRequest.findOne({ _id: id, client: clientOid });
  if (!row) throw httpError('Leave request not found', 404);

  if (row.status === 'pending_approval' && row.approval) {
    return { ok: true, data: serializeLeave(row), alreadySubmitted: true };
  }
  if (row.status !== 'pending') {
    throw httpError(`Cannot submit. Current status is "${row.status}"`, 400);
  }

  const { createLeaveRequestApproval } = require('./approvalService');
  const approval = await createLeaveRequestApproval(row, actor);
  row.status = 'pending_approval';
  row.approval = approval._id;
  row.submittedAt = row.submittedAt || new Date();
  await row.save();

  emitLeaveUpdated(row, 'submitted');
  return { ok: true, data: serializeLeave(row) };
}

async function applyLeaveDecision(approval, isApprove, comments = '', actor = {}) {
  const id = oid(approval?.relatedId);
  if (!id) return null;
  const row = await LeaveRequest.findById(id);
  if (!row) return null;
  if (isApprove) {
    row.status = 'approved';
    row.approvedBy = oid(actor.staffId) || oid(actor.userId);
    row.approvedByName = actor.staffName || '';
    row.approvedAt = new Date();
  } else {
    row.status = 'rejected';
    row.rejectedAt = new Date();
    row.rejectionReason = String(comments || '').trim();
  }
  await row.save();
  emitLeaveUpdated(row, isApprove ? 'approved' : 'rejected');
  return row;
}

module.exports = {
  listLeave,
  createLeave,
  submitLeave,
  applyLeaveDecision,
  serializeLeave,
};
