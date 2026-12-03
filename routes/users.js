/**
 * F22 — Users, Roles & Hierarchy
 * Mounted at /api/users
 *
 *   GET  /api/users
 *   POST /api/users
 *   POST /api/users/reassign-vessel
 */

const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole, ROLES } = require('../config/roles');
const Staff = require('../models/Staff');
const Vessel = require('../models/Vessel');
const { isPasswordCompliant, PASSWORD_POLICY_DESCRIPTION } = require('../utils/passwordPolicy');
const { deriveStaffPermissions } = require('../utils/staffAccessProfiles');
const { emitSocketEvent } = require('../services/socketService');

const router = express.Router();

const ROLE_LABELS = {
  md_director: 'MD Director',
  fleet_director: 'Fleet Director',
  hr_director: 'HR Director',
  dpa: 'DPA',
  crewing_manager: 'Crewing Manager',
  crewing_superintendent: 'Crew Superintendent',
  senior_crewing_officer: 'Senior Crewing Officer',
  crewing_officer: 'Crewing Officer',
  crewing_coordinator: 'Crewing Coordinator',
};

const ROLE_RANK = {
  crewing_coordinator: 10,
  crewing_officer: 20,
  senior_crewing_officer: 30,
  crewing_superintendent: 40,
  crewing_manager: 50,
  dpa: 55,
  hr_director: 55,
  fleet_director: 60,
  md_director: 70,
  admin: 100,
};

const ROLE_TO_DESIGNATION = {
  md_director: 'MD Director',
  fleet_director: 'Fleet Director',
  hr_director: 'HR Director',
  dpa: 'DPA',
  crewing_manager: 'Crewing Manager',
  crewing_superintendent: 'Crew Superintendent',
  senior_crewing_officer: 'Senior Crewing Officer',
  crewing_officer: 'Crewing Officer',
  crewing_coordinator: 'Crewing Assistant',
};

const READ_ROLES = new Set([
  ROLES.ADMIN,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.DPA,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
]);

const WRITE_ROLES = new Set([
  ROLES.ADMIN,
  ROLES.MD_DIRECTOR,
  ROLES.FLEET_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
]);

function notAuthenticated(res) {
  return res.status(401).json({
    ok: false,
    error: 'Not authenticated',
    message: 'Not authenticated',
  });
}

function usersAuth(req, res, next) {
  const header = req.header('Authorization');
  const token = header ? String(header).replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) return notAuthenticated(res);
  try {
    jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return notAuthenticated(res);
  }
  return auth(req, res, next);
}

function getClientId(req) {
  if (req.userType === 'admin') {
    return req.query?.clientId || req.body?.clientId || null;
  }
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client?._id || vessel.client || null;
    return req.user?.client || null;
  }
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function designationAllowsRead(req) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  if (!d.trim()) return false;
  return (
    /managing\s*director|\bmd\b/.test(d)
    || /fleet\s*director/.test(d)
    || /hr\s*director|human\s*resources/.test(d)
    || /\bdpa\b|designated\s*person/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing|senior\s*officer/.test(d)
    || /crewing\s*officer|crew\s*officer/.test(d)
    || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
  );
}

function forbidden(res, message = 'Role not permitted for this action') {
  return res.status(403).json({
    ok: false,
    error: message,
    message,
  });
}

function canRead(req) {
  if (req.userType === 'admin') return true;
  if (req.userType === 'client' && !req.user?.isStaff) return true;
  const role = getRole(req);
  return READ_ROLES.has(role) || designationAllowsRead(req);
}

function canWrite(req) {
  if (req.userType === 'admin') return true;
  if (req.userType === 'client' && !req.user?.isStaff) return true;
  const role = getRole(req);
  return WRITE_ROLES.has(role);
}

function roleKeyFromStaff(staff = {}) {
  return resolvePortalRole(
    {
      designation: staff.designation,
      staffDesignation: staff.designation,
      loginRole: staff.loginRole,
      isStaff: true,
    },
    'client'
  );
}

function serializeUser(staff) {
  const id = String(staff._id);
  const roleKey = roleKeyFromStaff(staff) || '';
  const vessels = Array.isArray(staff.responsibilityVessel)
    ? staff.responsibilityVessel
        .map((v) => {
          if (!v) return null;
          if (typeof v === 'object') {
            return {
              _id: String(v._id || v.id || ''),
              name: v.name || '',
              vesselType: v.vesselType || v.type || '',
              imo: v.imo || '',
            };
          }
          return { _id: String(v), name: '', vesselType: '' };
        })
        .filter((v) => v && v._id)
    : [];
  const vesselIds = vessels.map((v) => v._id);
  const vesselsAssigned = vessels.map((v) => v.name).filter(Boolean).join(', ');

  return {
    userId: id,
    id,
    _id: id,
    name: staff.fullName || '',
    fullName: staff.fullName || '',
    email: staff.email || '',
    phone: staff.phone || '',
    designation: staff.designation || '',
    department: staff.department || '',
    departmentCategory: staff.departmentCategory || '',
    role: roleKey,
    roleKey,
    roleLabel: ROLE_LABELS[roleKey] || staff.designation || roleKey,
    hierarchyLevel: ROLE_RANK[roleKey] != null ? ROLE_RANK[roleKey] : null,
    active: staff.isActive !== false,
    lastLogin: staff.lastLogin || null,
    vesselIds,
    vessels,
    vesselsAssigned,
  };
}

function emitUsersLive(clientId, extra = {}) {
  if (!clientId) return;
  const payload = { clientId: String(clientId), ...extra };
  emitSocketEvent('user:updated', payload);
  emitSocketEvent('staff:updated', payload);
}

router.use(usersAuth);
router.use(attachPortalRole);

/**
 * GET /api/users
 */
router.get('/', async (req, res) => {
  try {
    if (!canRead(req)) return forbidden(res, 'Not authorized to view users');
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const staffRows = await Staff.find({ client: clientId })
      .select('-password')
      .populate('responsibilityVessel', 'name imo vesselType type')
      .sort({ fullName: 1 })
      .lean();

    let users = staffRows.map(serializeUser);

    const roleFilter = String(req.query.role || req.query.roleKey || '').trim();
    if (roleFilter) {
      users = users.filter((u) => u.roleKey === roleFilter || u.role === roleFilter);
    }
    if (String(req.query.superintendents || '') === 'true') {
      users = users.filter((u) => u.roleKey === 'crewing_superintendent');
    }

    return res.json({
      ok: true,
      data: users,
      users,
      total: users.length,
    });
  } catch (error) {
    console.error('[users] GET / error:', error);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Failed to load users',
      message: error.message || 'Failed to load users',
    });
  }
});

/**
 * POST /api/users
 */
router.post('/', async (req, res) => {
  try {
    if (!canWrite(req)) return forbidden(res, 'Not authorized to create users');
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const name = String(req.body.name || req.body.fullName || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const phone = String(req.body.phone || '').trim();
    const role = String(req.body.role || req.body.roleKey || '').trim().replace(/-/g, '_');
    const designation = ROLE_TO_DESIGNATION[role] || String(req.body.designation || '').trim();
    const vesselId = req.body.vesselId || req.body.vessel || '';

    if (!name || !email || !password || !designation) {
      return res.status(400).json({
        ok: false,
        error: 'Name, email, password and role are required',
        message: 'Name, email, password and role are required',
      });
    }
    if (!isPasswordCompliant(password)) {
      return res.status(400).json({
        ok: false,
        error: PASSWORD_POLICY_DESCRIPTION,
        message: PASSWORD_POLICY_DESCRIPTION,
      });
    }

    const existing = await Staff.findOne({ client: clientId, email });
    if (existing) {
      return res.status(400).json({
        ok: false,
        error: 'Staff with this email already exists for this client',
        message: 'Staff with this email already exists for this client',
      });
    }

    const responsibilityVessel = [];
    if (vesselId && mongoose.Types.ObjectId.isValid(vesselId)) {
      const vessel = await Vessel.findOne({ _id: vesselId, client: clientId }).select('_id');
      if (vessel) responsibilityVessel.push(vessel._id);
    }

    const staff = new Staff({
      client: clientId,
      fullName: name,
      email,
      password,
      phone: phone || 'N/A',
      designation,
      departmentCategory: 'HR_Crewing',
      responsibilityVessel,
      isActive: true,
      mustChangePassword: true,
      permissions: deriveStaffPermissions({
        designation,
        departmentCategory: 'HR_Crewing',
      }),
    });

    await staff.save();
    await staff.populate('responsibilityVessel', 'name imo vesselType type');

    emitUsersLive(clientId, { staffId: String(staff._id) });
    emitSocketEvent('user:created', { clientId: String(clientId), staffId: String(staff._id) });
    emitSocketEvent('staff:assigned_vessels_updated', {
      clientId: String(clientId),
      staffId: String(staff._id),
      assignedVesselIds: responsibilityVessel.map((id) => String(id)),
    });

    const record = serializeUser(staff.toObject());
    return res.status(201).json({
      ok: true,
      data: record,
      user: record,
    });
  } catch (error) {
    console.error('[users] POST / error:', error);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Failed to create user',
      message: error.message || 'Failed to create user',
    });
  }
});

/**
 * POST /api/users/reassign-vessel
 */
router.post('/reassign-vessel', async (req, res) => {
  try {
    if (!canWrite(req)) return forbidden(res, 'Not authorized to reassign vessels');
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }

    const vesselId = String(req.body.vesselId || '').trim();
    const toStaffId = String(req.body.toStaffId || '').trim();
    if (!mongoose.Types.ObjectId.isValid(vesselId) || !mongoose.Types.ObjectId.isValid(toStaffId)) {
      return res.status(400).json({
        ok: false,
        error: 'Valid vesselId and toStaffId are required',
        message: 'Valid vesselId and toStaffId are required',
      });
    }

    const vessel = await Vessel.findOne({ _id: vesselId, client: clientId }).select('_id');
    if (!vessel) {
      return res.status(404).json({ ok: false, error: 'Vessel not found', message: 'Vessel not found' });
    }

    const toStaff = await Staff.findOne({ _id: toStaffId, client: clientId });
    if (!toStaff) {
      return res.status(404).json({ ok: false, error: 'Staff not found', message: 'Staff not found' });
    }

    const others = await Staff.find({
      client: clientId,
      _id: { $ne: toStaff._id },
      responsibilityVessel: vessel._id,
    });

    await Staff.updateMany(
      { client: clientId, _id: { $ne: toStaff._id }, responsibilityVessel: vessel._id },
      { $pull: { responsibilityVessel: vessel._id } }
    );

    const already = (toStaff.responsibilityVessel || []).some((id) => String(id) === String(vessel._id));
    if (!already) {
      toStaff.responsibilityVessel = [...(toStaff.responsibilityVessel || []), vessel._id];
      await toStaff.save();
    }

    emitUsersLive(clientId, { staffId: String(toStaff._id), vesselId: String(vessel._id) });
    emitSocketEvent('staff:assigned_vessels_updated', {
      clientId: String(clientId),
      staffId: String(toStaff._id),
      assignedVesselIds: (toStaff.responsibilityVessel || []).map((id) => String(id)),
    });
    others.forEach((staff) => {
      emitSocketEvent('staff:assigned_vessels_updated', {
        clientId: String(clientId),
        staffId: String(staff._id),
        assignedVesselIds: (staff.responsibilityVessel || [])
          .map((id) => String(id))
          .filter((id) => id !== String(vessel._id)),
      });
    });
    emitSocketEvent('fleet:vessels_updated', { clientId: String(clientId) });

    return res.json({
      ok: true,
      data: serializeUser(toStaff.toObject()),
    });
  } catch (error) {
    console.error('[users] POST /reassign-vessel error:', error);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Failed to reassign vessel',
      message: error.message || 'Failed to reassign vessel',
    });
  }
});

module.exports = router;
