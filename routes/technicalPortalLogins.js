const express = require('express');
const crypto = require('crypto');
const Staff = require('../models/Staff');
const Vessel = require('../models/Vessel');
const { auth } = require('../middleware/auth');

const router = express.Router();

const TECHNICAL_ROLE_KEYS = [
  'tech director',
  'ops manager',
  'tech superintendent',
  'port captain',
  'port engineer',
  'assist technical manager',
  'marine superintendent',
  'operations hub',
  'operational hub',
  'technical hub',
];

function normalizeRoleText(value = '') {
  return String(value)
    .toLowerCase()
    .replace(/[./_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTechnicalPortalStaff(staff) {
  if (String(staff?.departmentCategory || '').trim() === 'Technical') return true;
  const key = normalizeRoleText(staff?.designation || '');
  if (!key) return false;
  return TECHNICAL_ROLE_KEYS.some((role) => key === role || key.includes(role));
}

router.get('/', auth, async (req, res) => {
  const correlationId = crypto.randomUUID();
  res.set('X-Correlation-Id', correlationId);

  try {
    if (req.userType !== 'client' && req.userType !== 'operation') {
      return res.status(403).json({
        message: 'You are not allowed to view portal logins.',
        correlationId,
      });
    }

    const clientId = req.user?._id || req.user?.id;
    if (!clientId) {
      return res.status(403).json({
        message: 'Client context is missing.',
        correlationId,
      });
    }

    const staffRows = await Staff.find({ client: clientId })
      .select('-password -profileImageData -profileBannerData')
      .lean();

    const technical = staffRows.filter(isTechnicalPortalStaff);
    const vesselIds = [
      ...new Set(
        technical.flatMap((row) =>
          (Array.isArray(row.responsibilityVessel) ? row.responsibilityVessel : []).map((id) =>
            String(id)
          )
        )
      ),
    ];
    const vessels = vesselIds.length
      ? await Vessel.find({ _id: { $in: vesselIds } }).select('_id name').lean()
      : [];
    const vesselsById = new Map(vessels.map((vessel) => [String(vessel._id), vessel]));

    const logins = technical.map((row) => {
      const assignedVessels = (Array.isArray(row.responsibilityVessel) ? row.responsibilityVessel : [])
        .map((id) => vesselsById.get(String(id)))
        .filter(Boolean)
        .map((vessel) => ({
          _id: vessel._id,
          name: vessel.name || 'Unnamed Vessel',
        }));

      return {
        _id: row._id,
        fullName: row.fullName,
        email: row.email,
        phone: row.phone,
        employeeId: row.employeeId || '',
        department: row.department || '',
        designation: row.designation || '',
        directSupervisor: row.directSupervisor || '',
        supervisorEmail: row.supervisorEmail || '',
        dateOfRequest: row.dateOfRequest || null,
        expectedGoLiveDate: row.expectedGoLiveDate || null,
        loginType: row.loginType || '',
        temporaryPasswordSetBy: row.temporaryPasswordSetBy || '',
        passwordCommunicatedVia: row.passwordCommunicatedVia || '',
        isActive: !!row.isActive,
        mustChangePassword: !!row.mustChangePassword,
        loginValidityFrom: row.loginValidityFrom || null,
        loginValidityTo: row.loginValidityTo || null,
        assignedVessels,
        assignedVesselCount: assignedVessels.length,
      };
    });

    return res.json({ ok: true, logins, correlationId });
  } catch (error) {
    console.error(`[technical-portal-logins] ${correlationId}`, error);
    return res.status(500).json({
      message: 'Portal logins could not be loaded.',
      correlationId,
    });
  }
});

module.exports = router;
