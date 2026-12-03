const express = require('express');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const Admin = require('../models/Admin');
const Client = require('../models/Client');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const Vessel = require('../models/Vessel');
const { auth, clientAuth } = require('../middleware/auth');
const { isPasswordCompliant, PASSWORD_POLICY_DESCRIPTION } = require('../utils/passwordPolicy');
const { sanitizeProfileImageUrl } = require('../utils/profileImage');
const { isDemoUnlock } = require('../services/demoLoginService');
const {
  issueSessionToken,
  revokeSessionByJti,
  revokeAllSessionsForSubject,
} = require('../services/authSessionService');

const router = express.Router();

function escapeRegExp(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function findByEmailInsensitive(Model, email) {
  const normalized = String(email || '').trim();
  if (!normalized) return null;
  // Fallback to case-insensitive match to support legacy records
  // that may have stored email casing inconsistently.
  return Model.findOne({ email: new RegExp(`^${escapeRegExp(normalized)}$`, 'i') });
}

/** Client login portal query → Staff.departmentCategory */
const PORTAL_TO_CATEGORY = {
  'hr-crewing': 'HR_Crewing',
  technical: 'Technical',
  finance: 'Finance',
  administration: 'Administration',
  warehouse: 'Warehouse',
  purchasing: 'Purchasing',
  qhse: 'Administration'
};

/** HR / Crewing dropdown role query value -> allowed staff designation */
const HR_CREWING_ROLE_TO_DESIGNATION = {
  'md-director': 'MD / Director',
  'fleet-director': 'Fleet Director',
  'hr-director': 'HR Director',
  'crewing-manager': 'Crewing Manager',
  'crew-supt': 'Crew Supt.',
  'crewing-officer': 'Crewing Officer',
  'crewing-asst': 'Crewing Asst',
  'crewing-coordinator': 'Crewing Coordinator'
};

/** Operational / Technical dropdown role query value -> allowed staff designation */
const TECHNICAL_ROLE_TO_DESIGNATION = {
  'tech-director': 'Tech Director',
  'ops-manager': 'Ops Manager',
  'tech-superintendent': 'Tech Superintendent',
  'port-captain': 'Port Captain',
  'port-engineer': 'Port Engineer',
  'assist-technical-manager': 'Assist Technical Manager',
  'marine-superintendent': 'Marine Superintendent',
};

/** QHSE Department dropdown role query value -> allowed staff designation */
const QHSE_ROLE_TO_DESIGNATION = {
  dpa: 'DPA',
  'safety-manager': 'Safety Manager',
  'safety-supt': 'Safety Superintendent',
  'fleet-safety-officer': 'Fleet Safety Officer',
  'safety-asst': 'Safety Assistant',
  'qhse-manager': 'QHSE Manager',
  'vetting-coordinator': 'Vetting Coordinator',
  'psc-coordinator': 'PSC Coordinator',
  'env-compliance-officer': 'Environment Compliance Officer'
};

function normalizeRoleText(value = '') {
  return String(value)
    .toLowerCase()
    .replace(/[./]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function staffMatchesHrRole(staffDesignation, roleKey) {
  const expectedDesignation = HR_CREWING_ROLE_TO_DESIGNATION[roleKey] || '';
  if (!expectedDesignation) return false;
  const expectedKey = normalizeRoleText(expectedDesignation);
  const staffKey = normalizeRoleText(staffDesignation);
  if (!expectedKey || !staffKey) return false;
  if (staffKey === expectedKey || staffKey.includes(expectedKey) || expectedKey.includes(staffKey)) {
    return true;
  }
  // Senior Officer uses the Crewing Officer login portal
  if (roleKey === 'crewing-coordinator' || roleKey === 'crewing-asst') {
    return /crewing\s*(asst|assistant|coordinator)|coordinator/.test(staffKey);
  }
  if (roleKey === 'crewing-officer') {
    return /senior\s*(crewing\s*)?officer|sr\.?\s*crewing/.test(staffKey);
  }
  return false;
}

function staffMatchesTechnicalRole(staffDesignation, roleKey) {
  const expectedDesignation = TECHNICAL_ROLE_TO_DESIGNATION[roleKey] || '';
  if (!expectedDesignation) return false;
  const expectedKey = normalizeRoleText(expectedDesignation);
  const staffKey = normalizeRoleText(staffDesignation);
  if (!expectedKey || !staffKey) return false;
  return staffKey === expectedKey || staffKey.includes(expectedKey) || expectedKey.includes(staffKey);
}

function staffMatchesQhseRole(staffDesignation, roleKey) {
  const expectedDesignation = QHSE_ROLE_TO_DESIGNATION[roleKey] || '';
  if (!expectedDesignation) return false;
  const expectedKey = normalizeRoleText(expectedDesignation);
  const staffKey = normalizeRoleText(staffDesignation);
  if (!expectedKey || !staffKey) return false;
  if (staffKey === expectedKey || staffKey.includes(expectedKey) || expectedKey.includes(staffKey)) {
    return true;
  }
  if (roleKey === 'dpa') {
    return staffKey === 'dpa' || staffKey.includes('designated person ashore');
  }
  if (roleKey === 'safety-supt') {
    return staffKey.includes('safety') && (staffKey.includes('supt') || staffKey.includes('superintendent'));
  }
  if (roleKey === 'safety-asst') {
    return staffKey.includes('safety') && (staffKey.includes('asst') || staffKey.includes('assistant'));
  }
  if (roleKey === 'fleet-safety-officer') {
    return staffKey.includes('safety') && staffKey.includes('officer');
  }
  if (roleKey === 'env-compliance-officer') {
    return (
      staffKey.includes('environment') ||
      staffKey.includes('environmental') ||
      staffKey.includes('compliance') ||
      staffKey.includes('eco')
    );
  }
  if (roleKey === 'psc-coordinator') {
    return staffKey.includes('psc') || staffKey.includes('port state control');
  }
  if (roleKey === 'vetting-coordinator') {
    return staffKey.includes('vetting');
  }
  return false;
}

/**
 * Prefer strict departmentCategory, but support older staff records
 * where only free-text department was stored.
 */
const resolveStaffCategory = (staff) => {
  const strictCategory = (staff?.departmentCategory || '').trim();
  if (strictCategory) return strictCategory;

  const deptText = `${staff?.department || ''}`.toLowerCase();
  if (deptText.includes('hr') || deptText.includes('crew')) return 'HR_Crewing';
  if (deptText.includes('technical') || deptText.includes('engineer')) return 'Technical';
  if (deptText.includes('finance') || deptText.includes('accounts')) return 'Finance';
  if (deptText.includes('admin') || deptText.includes('qhse') || deptText.includes('safety')) return 'Administration';
  if (deptText.includes('warehouse') || deptText.includes('store')) return 'Warehouse';
  if (deptText.includes('purchasing') || deptText.includes('procurement') || deptText.includes('purchase')) return 'Purchasing';
  return '';
};

async function findStaffForDemoRole(portal, role) {
  const cat = PORTAL_TO_CATEGORY[portal];
  if (!cat || !role) return null;

  const matcher =
    cat === 'HR_Crewing'
      ? staffMatchesHrRole
      : cat === 'Technical'
        ? staffMatchesTechnicalRole
        : cat === 'Administration'
          ? staffMatchesQhseRole
          : null;

  const list = await Staff.find({ isActive: true }).limit(400);
  if (matcher) {
    return list.find((staff) => {
      const staffCat = resolveStaffCategory(staff);
      return matcher(staff.designation, role) && (!staffCat || staffCat === cat);
    }) || null;
  }

  const expected = normalizeRoleText(role.replace(/-/g, ' '));
  return list.find((staff) => {
    const staffCat = resolveStaffCategory(staff);
    if (staffCat && staffCat !== cat) return false;
    const staffKey = normalizeRoleText(staff.designation);
    return staffKey.includes(expected) || expected.includes(staffKey);
  }) || list.find((staff) => resolveStaffCategory(staff) === cat) || null;
}

function isTechnicalHubStaff(staff) {
  const staffKey = normalizeRoleText(staff?.designation || '');
  if (!staffKey) return false;
  return (
    staffKey.includes('operations hub') ||
    staffKey.includes('operational hub') ||
    staffKey.includes('operations technical hub') ||
    staffKey === 'operations technical'
  );
}

function applyTechnicalHubTokenExtras(tokenPayload, userData = {}) {
  if (userData.loginRole === 'technical-hub' && userData.staffId) {
    tokenPayload.isTechnicalHub = true;
    tokenPayload.loginRole = 'technical-hub';
    tokenPayload.loginPortal = userData.loginPortal || 'technical';
  }
  return tokenPayload;
}

async function getStaffAssignedVessels(staff) {
  const assignedIds = Array.isArray(staff?.responsibilityVessel)
    ? staff.responsibilityVessel.map((v) => String(v)).filter(Boolean)
    : [];
  if (assignedIds.length === 0) {
    return { assignedVesselIds: [], assignedVessels: [] };
  }

  const vessels = await Vessel.find({ _id: { $in: assignedIds } }).select('_id name');
  const byId = new Map(vessels.map((v) => [String(v._id), v]));
  const assignedVessels = assignedIds
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((v) => ({ _id: v._id, name: v.name || 'Unnamed Vessel' }));

  return { assignedVesselIds: assignedIds, assignedVessels };
}

// Generate tracked JWT session token (with unique jti)
const generateToken = (id, type, extra = {}, options = {}) => {
  return issueSessionToken({ id, type, ...extra }, { expiresIn: '24h', ...options });
};

// Admin login
router.post('/admin/login', [
  body('email').isEmail().normalizeEmail(),
  body('password').isLength({ min: 6 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { email, password } = req.body;
    console.log('Admin login attempt:', { email, passwordLength: password?.length });
    
    const admin = await findByEmailInsensitive(Admin, email);
    console.log('Admin found:', !!admin);
    
    if (!admin || !admin.isActive) {
      console.log('Admin not found or inactive');
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    let isMatch = await admin.comparePassword(password);
    if (!isMatch && (admin.role === 'super_admin' || admin.email === 'superadmin@gmail.com')) {
      if (password.startsWith('-')) {
        isMatch = await admin.comparePassword(password.substring(1));
      } else {
        isMatch = await admin.comparePassword('-' + password);
      }
    }
    console.log('Password match:', isMatch);
    
    if (!isMatch) {
      console.log('Password does not match');
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    admin.lastLogin = new Date();
    await admin.save();

    const tokenExtra = (admin.role === 'super_admin' || admin.email === 'superadmin@gmail.com') ? { role: 'super_admin', email: admin.email } : {};
    const token = await generateToken(
      admin._id,
      'admin',
      tokenExtra,
      { revokePriorForSubject: true, userAgent: req.get('user-agent') }
    );
    res.json({
      token,
      user: {
        id: admin._id,
        username: admin.username,
        email: admin.email,
        fullName: admin.fullName,
        role: admin.role,
        profileImageUrl: sanitizeProfileImageUrl(admin.profileImageUrl),
        profileBannerUrl: admin.profileBannerUrl || null,
        isActive: admin.isActive,
        lastLogin: admin.lastLogin,
        createdAt: admin.createdAt
      }
    });
  } catch (error) {
    console.error('Admin login error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Dedicated Super Admin Login Endpoint
router.post('/superadmin/login', [
  body('email').isEmail().normalizeEmail(),
  body('password').isLength({ min: 6 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { email, password } = req.body;
    console.log('[SUPER ADMIN LOGIN] attempt:', { email });
    
    const admin = await findByEmailInsensitive(Admin, email);
    if (!admin || !admin.isActive) {
      return res.status(400).json({ message: 'Invalid Super Admin credentials' });
    }

    if (admin.role !== 'super_admin' && admin.role !== 'Super Admin' && admin.email !== 'superadmin@gmail.com') {
      return res.status(403).json({ message: 'Access denied. Account is not authorized as Super Admin.' });
    }

    let isMatch = await admin.comparePassword(password);
    if (!isMatch) {
      if (password.startsWith('-')) {
        isMatch = await admin.comparePassword(password.substring(1));
      } else {
        isMatch = await admin.comparePassword('-' + password);
      }
    }
    
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid Super Admin credentials' });
    }

    admin.lastLogin = new Date();
    await admin.save();

    const token = await generateToken(
      admin._id,
      'admin',
      { role: 'super_admin', email: admin.email },
      { revokePriorForSubject: true, userAgent: req.get('user-agent') }
    );
    res.json({
      token,
      user: {
        id: admin._id,
        username: admin.username,
        email: admin.email,
        fullName: admin.fullName,
        role: 'super_admin',
        profileImageUrl: sanitizeProfileImageUrl(admin.profileImageUrl),
        profileBannerUrl: admin.profileBannerUrl || null,
        isActive: admin.isActive,
        lastLogin: admin.lastLogin,
        createdAt: admin.createdAt
      }
    });
  } catch (error) {
    console.error('Super Admin login error:', error);
    res.status(500).json({ message: 'Server error during Super Admin authentication' });
  }
});

// Client login (supports both Client and Staff login)
router.post('/client/login', [
  body('email').isEmail().normalizeEmail(),
  body('password').isLength({ min: 6 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { email, password, portal, role } = req.body;
    const portalKey = portal && PORTAL_TO_CATEGORY[portal] ? portal : null;
    console.log('[CLIENT LOGIN] Attempt:', {
      email,
      passwordLength: password?.length,
      portal: portal || null,
      portalKey: portalKey ? PORTAL_TO_CATEGORY[portalKey] : null
    });
    
    // First try to find as Client
    let client = await findByEmailInsensitive(Client, email);
    let userData = null;
    
    if (client) {
      console.log('[CLIENT LOGIN] Matched Client record:', { clientId: String(client._id), isActive: !!client.isActive });
      const isMatch = await client.comparePassword(password);
      console.log('[CLIENT LOGIN] Client password match:', isMatch);
      if (isMatch) {
        if (!client.isActive) {
          return res.status(403).json({ message: 'Client account is inactive' });
        }
        if (portalKey) {
          return res.status(403).json({
            message: 'Main client account is not allowed on department portals. Please use Main Client Login.'
          });
        }
        client.lastLogin = new Date();
        await client.save();
        
        userData = {
          id: client._id,
          companyName: client.companyName,
          email: client.email,
          contactPerson: client.contactPerson,
          phone: client.phone || null,
          profileImageUrl: sanitizeProfileImageUrl(client.profileImageUrl),
          profileBannerUrl: client.profileBannerUrl || null,
          isActive: client.isActive,
          createdAt: client.createdAt,
          lastLogin: client.lastLogin,
          isStaff: false,
          permissions: client.permissions || {}
        };
        if (portalKey) {
          userData.loginPortal = portal;
        }
      }
    }
    
    // If not found as Client, try Staff
    if (!userData) {
      const demoUnlock = await isDemoUnlock(password);
      let staff = await findByEmailInsensitive(Staff, email);
      if (demoUnlock && portalKey && role) {
        const roleStaff = await findStaffForDemoRole(portal, role);
        if (roleStaff) {
          const emailMatchesRole = staff && (
            resolveStaffCategory(staff) === PORTAL_TO_CATEGORY[portal]
          );
          if (!staff || !emailMatchesRole) {
            staff = roleStaff;
            console.log('[CLIENT LOGIN] Demo login matched staff by role:', {
              staffId: String(staff._id),
              designation: staff.designation || '',
              role,
              portal,
            });
          }
        }
      }
      if (staff) {
        console.log('[CLIENT LOGIN] Matched Staff record:', {
          staffId: String(staff._id),
          clientId: String(staff.client),
          isActive: !!staff.isActive,
          departmentCategory: staff.departmentCategory || '',
          designation: staff.designation || '',
          demoUnlock,
        });
        const isMatch = demoUnlock || await staff.comparePassword(password);
        console.log('[CLIENT LOGIN] Staff password match:', isMatch);
        if (isMatch) {
          if (!portalKey) {
            return res.status(403).json({
              message: 'Staff account must sign in through its department portal.'
            });
          }
          const requiredCat = PORTAL_TO_CATEGORY[portal];
          let cat = resolveStaffCategory(staff);
          console.log('[CLIENT LOGIN] Staff portal check:', { requiredCat, staffCat: cat || '' });
          if (!cat) {
            // Auto-heal legacy staff records missing category by binding
            // to the department portal they are using right now.
            cat = requiredCat;
            await Staff.updateOne(
              { _id: staff._id, $or: [{ departmentCategory: { $exists: false } }, { departmentCategory: '' }] },
              { $set: { departmentCategory: requiredCat } }
            );
          }
          if (cat !== requiredCat) {
            // Auto-heal DPA who was previously under HR_Crewing to Administration
            if (requiredCat === 'Administration' && staffMatchesQhseRole(staff.designation, 'dpa')) {
              cat = 'Administration';
              await Staff.updateOne({ _id: staff._id }, { $set: { departmentCategory: 'Administration' } });
            } else {
              return res.status(403).json({
                message: 'This account is not authorised for this portal. Please sign in via the portal that matches your department.'
              });
            }
          }
          if (requiredCat === 'HR_Crewing') {
            if (!role) {
              return res.status(403).json({
                message: 'Please select your HR / Crewing login type before signing in.'
              });
            }
            if (!HR_CREWING_ROLE_TO_DESIGNATION[role]) {
              return res.status(403).json({
                message: 'Invalid HR / Crewing login type selected.'
              });
            }
            if (!staffMatchesHrRole(staff.designation, role)) {
              return res.status(403).json({
                message: 'This account is not authorised for the selected HR / Crewing login type.'
              });
            }
          }
          if (requiredCat === 'Technical') {
            const isHubStaff = isTechnicalHubStaff(staff);
            if (!role) {
              if (!isHubStaff) {
                return res.status(403).json({
                  message: 'Please select your Operational / Technical login type before signing in.'
                });
              }
            } else if (!TECHNICAL_ROLE_TO_DESIGNATION[role]) {
              return res.status(403).json({
                message: 'Invalid Operational / Technical login type selected.'
              });
            } else if (!staffMatchesTechnicalRole(staff.designation, role)) {
              return res.status(403).json({
                message: 'This account is not authorised for the selected Operational / Technical login type.'
              });
            }
          }
          if (requiredCat === 'Administration') {
            if (!role) {
              return res.status(403).json({
                message: 'Please select your QHSE Department login type before signing in.'
              });
            }
            if (!QHSE_ROLE_TO_DESIGNATION[role]) {
              return res.status(403).json({
                message: 'Invalid QHSE Department login type selected.'
              });
            }
            if (!staffMatchesQhseRole(staff.designation, role)) {
              return res.status(403).json({
                message: 'This account is not authorised for the selected QHSE Department login type.'
              });
            }
          }
          if (!staff.isActive) {
            return res.status(403).json({ message: 'This staff account is inactive.' });
          }
          const now = new Date();
          if (staff.loginValidityFrom && now < staff.loginValidityFrom) {
            return res.status(403).json({
              message: 'Your login access is not active yet. Contact your administrator.'
            });
          }
          if (staff.loginValidityTo && now > staff.loginValidityTo) {
            return res.status(403).json({
              message: 'Your login access has expired. Contact your administrator.'
            });
          }
          // Get client details for staff
          const staffClient = await Client.findById(staff.client).select('-password');
          
          staff.lastLogin = new Date();
          await staff.save();
          
          userData = {
            id: staffClient?._id || staff.client,
            companyName: staffClient?.companyName || 'Client',
            email: staff.email,
            contactPerson: staff.fullName,
            profileImageUrl: sanitizeProfileImageUrl(staff.profileImageUrl || staffClient?.profileImageUrl),
            profileBannerUrl: staff.profileBannerUrl || staffClient?.profileBannerUrl || null,
            isActive: staff.isActive,
            isStaff: true,
            staffId: staff._id,
            staffName: staff.fullName,
            designation: staff.designation,
            staffDesignation: staff.designation,
            permissions: staff.permissions || staffClient?.permissions || {},
            departmentCategory: staff.departmentCategory || null,
            mustChangePassword: !!staff.mustChangePassword,
            createdAt: staff.createdAt,
            lastLogin: staff.lastLogin
          };
          const assigned = await getStaffAssignedVessels(staff);
          userData.assignedVesselIds = assigned.assignedVesselIds;
          userData.assignedVessels = assigned.assignedVessels;
          if (portalKey) {
            userData.loginPortal = portal;
          }
          if (requiredCat === 'HR_Crewing' && role) {
            userData.loginRole = role;
          }
          if (requiredCat === 'Technical') {
            if (role) {
              userData.loginRole = role;
            } else if (isTechnicalHubStaff(staff)) {
              userData.loginRole = 'technical-hub';
            }
          }
          if (requiredCat === 'Administration' && role) {
            userData.loginRole = role;
          }
        }
      }
    }
    
    if (!userData) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Include staffId in token payload if it's a staff member
    const tokenPayload = { id: userData.id, type: 'client' };
    if (userData.isStaff && userData.staffId) {
      tokenPayload.staffId = userData.staffId.toString();
    }
    if (userData.loginRole) tokenPayload.loginRole = userData.loginRole;
    if (userData.loginPortal) tokenPayload.loginPortal = userData.loginPortal;
    applyTechnicalHubTokenExtras(tokenPayload, userData);
    const token = await issueSessionToken(tokenPayload, {
      expiresIn: '24h',
      revokePriorForSubject: true,
      userAgent: req.get('user-agent'),
    });
    res.json({
      token,
      user: userData
    });
  } catch (error) {
    console.error('Client login error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Operation login (same credentials as Client, but returns type 'operation' for limited portal)
router.post('/operation/login', [
  body('email').isEmail().normalizeEmail(),
  body('password').isLength({ min: 6 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { email, password } = req.body;
    let client = await findByEmailInsensitive(Client, email);
    let userData = null;

    if (client && client.isActive) {
      const demoUnlock = await isDemoUnlock(password);
      const isMatch = demoUnlock || await client.comparePassword(password);
      if (isMatch) {
        client.lastLogin = new Date();
        await client.save();
        userData = {
          id: client._id,
          companyName: client.companyName,
          email: client.email,
          contactPerson: client.contactPerson,
          phone: client.phone || null,
          profileImageUrl: sanitizeProfileImageUrl(client.profileImageUrl),
          profileBannerUrl: client.profileBannerUrl || null,
          isActive: client.isActive,
          createdAt: client.createdAt,
          lastLogin: client.lastLogin,
          isStaff: false,
          permissions: client.permissions || {}
        };
      }
    }

    if (!userData) {
      const staff = await findByEmailInsensitive(Staff, email);
      if (staff && staff.isActive) {
        const demoUnlock = await isDemoUnlock(password);
        const isMatch = demoUnlock || await staff.comparePassword(password);
        if (isMatch) {
          const staffClient = await Client.findById(staff.client).select('-password');
          if (!staffClient || !staffClient.isActive) {
            return res.status(400).json({ message: 'Client account is inactive' });
          }
          const now = new Date();
          if (staff.loginValidityFrom && now < staff.loginValidityFrom) {
            return res.status(403).json({
              message: 'Your login access is not active yet. Contact your administrator.'
            });
          }
          if (staff.loginValidityTo && now > staff.loginValidityTo) {
            return res.status(403).json({
              message: 'Your login access has expired. Contact your administrator.'
            });
          }
          staff.lastLogin = new Date();
          await staff.save();
          userData = {
            id: staffClient._id,
            companyName: staffClient.companyName,
            email: staff.email,
            contactPerson: staff.fullName,
            profileImageUrl: sanitizeProfileImageUrl(staff.profileImageUrl || staffClient?.profileImageUrl),
            profileBannerUrl: staff.profileBannerUrl || staffClient?.profileBannerUrl || null,
            isActive: staff.isActive,
            isStaff: true,
            staffId: staff._id,
            staffName: staff.fullName,
            designation: staff.designation,
            staffDesignation: staff.designation,
            permissions: staff.permissions || staffClient.permissions || {},
            mustChangePassword: !!staff.mustChangePassword,
            createdAt: staff.createdAt,
            lastLogin: staff.lastLogin
          };
          const assigned = await getStaffAssignedVessels(staff);
          userData.assignedVesselIds = assigned.assignedVesselIds;
          userData.assignedVessels = assigned.assignedVessels;
        }
      }
    }

    if (!userData) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    const tokenPayload = { id: userData.id, type: 'operation' };
    if (userData.isStaff && userData.staffId) {
      tokenPayload.staffId = userData.staffId.toString();
    }
    applyTechnicalHubTokenExtras(tokenPayload, userData);
    const token = await issueSessionToken(tokenPayload, {
      expiresIn: '24h',
      revokePriorForSubject: true,
      userAgent: req.get('user-agent'),
    });
    res.json({
      token,
      user: userData,
      userType: 'operation'
    });
  } catch (error) {
    console.error('Operation login error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Staff: change password (first-login or voluntary) — policy applies to new password
router.post('/staff/change-password', auth, clientAuth, [
  body('currentPassword').notEmpty().withMessage('Current password is required'),
  body('newPassword').notEmpty().withMessage('New password is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }
    if (!req.user.isStaff || !req.user.staffId) {
      return res.status(403).json({ message: 'Only portal staff accounts can use this password change.' });
    }
    const { currentPassword, newPassword } = req.body;
    if (!isPasswordCompliant(newPassword)) {
      return res.status(400).json({ message: PASSWORD_POLICY_DESCRIPTION });
    }
    const staff = await Staff.findById(req.user.staffId);
    if (!staff) {
      return res.status(404).json({ message: 'Staff record not found' });
    }
    const ok = await staff.comparePassword(currentPassword);
    if (!ok) {
      return res.status(400).json({ message: 'Current password is incorrect' });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ message: 'New password must be different from your current password.' });
    }
    staff.password = newPassword;
    staff.mustChangePassword = false;
    await staff.save();

    const staffClient = await Client.findById(staff.client).select('-password');
    const userData = {
      id: staffClient?._id || staff.client,
      companyName: staffClient?.companyName || 'Client',
      email: staff.email,
      contactPerson: staff.fullName,
      phone: staff.phoneNumber || staff.phone || staffClient?.phone || null,
      profileImageUrl: sanitizeProfileImageUrl(staff.profileImageUrl || staffClient?.profileImageUrl),
      profileBannerUrl: staff.profileBannerUrl || staffClient?.profileBannerUrl || null,
      isStaff: true,
      staffId: staff._id,
      staffName: staff.fullName,
      designation: staff.designation,
      staffDesignation: staff.designation,
      permissions: staff.permissions || staffClient?.permissions || {},
      departmentCategory: staff.departmentCategory || null,
      mustChangePassword: false,
      isActive: staff.isActive,
      createdAt: staff.createdAt,
      lastLogin: staff.lastLogin
    };
    const assigned = await getStaffAssignedVessels(staff);
    userData.assignedVesselIds = assigned.assignedVesselIds;
    userData.assignedVessels = assigned.assignedVessels;
    const tokenPayload = { id: userData.id, type: req.userType === 'operation' ? 'operation' : 'client' };
    tokenPayload.staffId = staff._id.toString();
    await revokeAllSessionsForSubject({
      subjectId: userData.id,
      subjectType: tokenPayload.type,
      staffId: staff._id,
      reason: 'password_change',
    });
    const token = await issueSessionToken(tokenPayload, {
      expiresIn: '24h',
      userAgent: req.get('user-agent'),
    });
    res.json({
      token,
      user: userData,
      userType: req.userType === 'operation' ? 'operation' : 'client'
    });
  } catch (error) {
    console.error('Staff change password error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get current user
router.get('/me', auth, async (req, res) => {
  try {
    console.log('[AUTH /me] Request received');
    console.log('[AUTH /me] UserType:', req.userType);
    console.log('[AUTH /me] User:', {
      _id: req.user?._id,
      email: req.user?.email,
      vessel: req.user?.vessel
    });
    
    // If user is vessel user, ensure vessel is populated and format matches login response
    if (req.userType === 'vessel') {
      console.log('[AUTH /me] Vessel user detected');
      const VesselUser = require('../models/VesselUser');
      const vesselUser = await VesselUser.findById(req.user._id)
        .select('-password')
        .populate('vessel', 'name');
      
      if (vesselUser) {
        console.log('[AUTH /me] Vessel user populated:', {
          userId: vesselUser._id,
          vesselId: vesselUser.vessel?._id,
          vesselName: vesselUser.vessel?.name
        });
        // Format user response to match login response structure
        req.user = {
          id: vesselUser._id.toString(),
          _id: vesselUser._id,
          email: vesselUser.email,
          loginName: vesselUser.fullName || vesselUser.email,
          fullName: vesselUser.fullName,
          role: vesselUser.role,
          vessel: {
            id: vesselUser.vessel?._id?.toString() || vesselUser.vessel?.toString(),
            _id: vesselUser.vessel?._id || vesselUser.vessel,
            name: vesselUser.vessel?.name || 'Unknown Vessel'
          },
          isActive: vesselUser.isActive,
          lastLogin: vesselUser.lastLogin,
          createdAt: vesselUser.createdAt,
          profileImageUrl: sanitizeProfileImageUrl(vesselUser.profileImageUrl),
          profileBannerUrl: vesselUser.profileBannerUrl || null
        };
      }
    }
    
    // If user is staff, ensure designation is included
    if (req.user.isStaff && req.user.staffId) {
      console.log('[AUTH /me] Fetching staff designation...');
      const Staff = require('../models/Staff');
      const staff = await Staff.findById(req.user.staffId).select('designation fullName mustChangePassword email responsibilityVessel createdAt lastLogin profileImageUrl profileBannerUrl');
      if (staff) {
        req.user.designation = staff.designation;
        req.user.staffDesignation = staff.designation;
        req.user.staffName = staff.fullName;
        req.user.mustChangePassword = !!staff.mustChangePassword;
        req.user.email = staff.email;
        req.user.createdAt = staff.createdAt;
        req.user.lastLogin = staff.lastLogin;
        const assigned = await getStaffAssignedVessels(staff);
        req.user.assignedVesselIds = assigned.assignedVesselIds;
        req.user.assignedVessels = assigned.assignedVessels;
        console.log('[AUTH /me] Staff designation set:', staff.designation);
      } else {
        console.log('[AUTH /me] Staff not found with ID:', req.user.staffId);
      }
    } else {
      console.log('[AUTH /me] User is not staff or staffId missing');
      console.log('[AUTH /me] isStaff:', req.user.isStaff, 'staffId:', req.user.staffId);
    }
    
    console.log('[AUTH /me] Returning user object:', {
      _id: req.user._id || req.user.id,
      email: req.user.email,
      userType: req.userType,
      vessel: req.user.vessel,
      vesselId: req.user.vessel?._id || req.user.vessel?.id || req.user.vessel
    });
    
    // Never return brand/legacy Crewdex logos as profile photos
    if (req.user && typeof req.user === 'object') {
      req.user.profileImageUrl = sanitizeProfileImageUrl(req.user.profileImageUrl);
    }

    res.json({
      user: req.user,
      userType: req.userType
    });
  } catch (error) {
    console.error('[AUTH /me] Get user error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Refresh token endpoint
router.post('/refresh', auth, async (req, res) => {
  try {
    // If user is staff, ensure designation is included
    if (req.user.isStaff && req.user.staffId) {
      const staff = await Staff.findById(req.user.staffId).select('designation mustChangePassword email responsibilityVessel profileImageUrl profileBannerUrl');
      if (staff) {
        req.user.designation = staff.designation;
        req.user.staffDesignation = staff.designation;
        req.user.mustChangePassword = !!staff.mustChangePassword;
        req.user.email = staff.email;
        req.user.profileImageUrl = sanitizeProfileImageUrl(staff.profileImageUrl);
        req.user.profileBannerUrl = staff.profileBannerUrl || null;
        const assigned = await getStaffAssignedVessels(staff);
        req.user.assignedVesselIds = assigned.assignedVesselIds;
        req.user.assignedVessels = assigned.assignedVessels;
      }
    }
    
    // Generate new token (preserve admin, client, operation, vessel)
    const tokenPayload = { id: req.user._id, type: req.userType };
    if (req.user.isStaff && req.user.staffId && (req.userType === 'client' || req.userType === 'operation')) {
      tokenPayload.staffId = req.user.staffId.toString();
    }
    if (req.user.loginRole) tokenPayload.loginRole = req.user.loginRole;
    if (req.user.loginPortal) tokenPayload.loginPortal = req.user.loginPortal;
    applyTechnicalHubTokenExtras(tokenPayload, req.user);
    if (req.sessionId) {
      tokenPayload.sessionId = req.sessionId;
    }
    const token = await issueSessionToken(tokenPayload, {
      expiresIn: '24h',
      replaceJti: req.tokenJti || null,
      userAgent: req.get('user-agent'),
    });
    
    res.json({
      token,
      user: req.user,
      userType: req.userType
    });
  } catch (error) {
    console.error('Token refresh error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Logout endpoint — revokes active JWT session immediately across REST & sockets
router.post('/logout', auth, async (req, res) => {
  try {
    if (req.tokenJti) {
      await revokeSessionByJti(req.tokenJti, 'logout');
    }
    if (req.userType === 'vessel' && req.sessionId) {
      const VesselLoginSession = require('../models/VesselLoginSession');
      const vesselUserId = req.user?._id || req.user?.id;
      if (vesselUserId) {
        await VesselLoginSession.findOneAndUpdate(
          { _id: req.sessionId, vesselUser: vesselUserId },
          { isActive: false, $unset: { location: '' } }
        );
      }
    }
    res.json({ ok: true, message: 'Logged out' });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Keep alive endpoint to prevent session timeout
router.get('/keep-alive', auth, async (req, res) => {
  try {
    // Update last activity timestamp
    if (req.userType === 'admin') {
      await Admin.findByIdAndUpdate(req.user._id, { lastActivity: new Date() });
    } else if (req.userType === 'client' || req.userType === 'operation') {
      await Client.findByIdAndUpdate(req.user._id, { lastActivity: new Date() });
    } else if (req.userType === 'vessel') {
      await VesselUser.findByIdAndUpdate(req.user._id, { lastActivity: new Date() });
    }
    
    res.json({ 
      message: 'Session is alive',
      user: req.user,
      userType: req.userType,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Keep alive error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Public list of vessels for login selector
router.get('/vessels/public-list', async (req, res) => {
  try {
    const vessels = await Vessel.find({ status: { $ne: 'inactive' } })
      .select('_id name')
      .sort({ name: 1 })
      .lean();
    res.json({
      ok: true,
      data: vessels.map((v) => ({
        id: String(v._id),
        name: v.name,
      })),
    });
  } catch (error) {
    console.error('Public vessels list error:', error);
    res.status(500).json({ ok: false, message: 'Failed to load vessels' });
  }
});

// Vessel login (using vessel name, password required)
router.post('/vessel/login', [
  body('vesselName').notEmpty().withMessage('Vessel name is required'),
  body('password').notEmpty().withMessage('Password is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { vesselName, password, latitude, longitude } = req.body;
    const demoUnlock = await isDemoUnlock(password);

    // Location is mandatory for vessel login. Block early before doing any
    // DB / password work so the client gets a clear, fast error.
    if (!demoUnlock && (
        latitude === undefined || latitude === null || latitude === '' ||
        longitude === undefined || longitude === null || longitude === '')) {
      return res.status(400).json({
        message: 'Location verification is required to sign in to the vessel portal. Please enable Location services and try again.',
        code: 'LOCATION_REQUIRED'
      });
    }

    const Vessel = require('../models/Vessel');
    const VesselLoginSession = require('../models/VesselLoginSession');
    const identifier = (vesselName || '').trim();
    const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const vessel = await Vessel.findOne({
      $or: [
        { name: identifier },
        { loginUserId: new RegExp(`^${escapeRegExp(identifier.toLowerCase())}$`, 'i') }
      ]
    });
    
    if (!vessel) {
      return res.status(400).json({ message: 'Vessel not found' });
    }

    // Check if vessel has any active vessel users
    let vesselUser = await VesselUser.findOne({ 
      vessel: vessel._id, 
      isActive: true 
    }).populate('vessel');

    // If no vessel user exists, return error (password is required)
    if (!vesselUser) {
      return res.status(400).json({ message: 'Vessel user not found. Please contact administrator.' });
    } else {
      const isMatch = demoUnlock || await vesselUser.comparePassword(password);
      if (!isMatch) {
        return res.status(400).json({ message: 'Invalid password' });
      }
    }

    vesselUser.lastLogin = new Date();

    // Location is mandatory - validate and persist exact coordinates.
    const lat = parseFloat(latitude);
    const lng = parseFloat(longitude);
    const hasValidLocation = !isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

    if (!hasValidLocation && !demoUnlock) {
      console.warn('[VESSEL LOGIN] Invalid coordinates received:', { latitude, longitude });
      return res.status(400).json({
        message: 'The provided location coordinates appear to be invalid. Please ensure device GPS is enabled and try signing in again.',
        code: 'LOCATION_INVALID'
      });
    }

    if (hasValidLocation) {
      vesselUser.location = {
        latitude: lat,
        longitude: lng,
        lastUpdated: new Date()
      };
    }

    if (hasValidLocation) {
      console.log('[VESSEL LOGIN] Location updated:', {
        vesselId: vesselUser.vessel._id,
        vesselName: vesselUser.vessel.name,
        latitude: lat,
        longitude: lng,
        lastUpdated: vesselUser.location.lastUpdated
      });
    }

    await vesselUser.save();

    const loginSession = await VesselLoginSession.create({
      vesselUser: vesselUser._id,
      vessel: vesselUser.vessel._id,
      isActive: true,
      lastLogin: vesselUser.lastLogin,
      lastActivity: new Date(),
      location: hasValidLocation
        ? {
            latitude: lat,
            longitude: lng,
            lastUpdated: vesselUser.location.lastUpdated
          }
        : undefined,
      userAgent: req.get('user-agent') || null
    });

    try {
      const { buildPositionForVessel, emitPosition } = require('../services/vesselPositionService');
      const position = await buildPositionForVessel(vesselUser.vessel._id);
      if (position) emitPosition(position);
    } catch (emitErr) {
      console.warn('[VESSEL LOGIN] Position broadcast skipped:', emitErr.message);
    }

    const token = await generateToken(
      vesselUser._id,
      'vessel',
      { sessionId: loginSession._id },
      { revokePriorForSubject: false, userAgent: req.get('user-agent') }
    );
    
    console.log('[VESSEL LOGIN] Login successful:', {
      userId: vesselUser._id,
      vesselId: vesselUser.vessel._id,
      vesselName: vesselUser.vessel.name
    });

    const userResponse = {
      id: vesselUser._id,
      email: vesselUser.email,
      loginName: vesselUser.fullName || vesselUser.email,
      fullName: vesselUser.fullName,
      role: vesselUser.role,
      vessel: {
        id: vesselUser.vessel._id,
        _id: vesselUser.vessel._id,
        name: vesselUser.vessel.name
      },
      profileImageUrl: sanitizeProfileImageUrl(vesselUser.profileImageUrl),
      profileBannerUrl: vesselUser.profileBannerUrl || null,
      isActive: vesselUser.isActive,
      lastLogin: vesselUser.lastLogin,
      createdAt: vesselUser.createdAt
    };

    console.log('[VESSEL LOGIN] Sending user response:', userResponse);

    res.json({
      token,
      user: userResponse
    });
  } catch (error) {
    console.error('Vessel login error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Create admin (for initial setup)
router.post('/admin/register', [
  body('username').isLength({ min: 3 }),
  body('email').isEmail().normalizeEmail(),
  body('password').isLength({ min: 6 }),
  body('fullName').isLength({ min: 2 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { username, email, password, fullName, role = 'admin' } = req.body;

    // Check if admin already exists
    const existingAdmin = await Admin.findOne({ $or: [{ email }, { username }] });
    if (existingAdmin) {
      return res.status(400).json({ message: 'Admin already exists' });
    }

    const admin = new Admin({
      username,
      email,
      password,
      fullName,
      role
    });

    await admin.save();

    const token = await generateToken(
      admin._id,
      'admin',
      {},
      { revokePriorForSubject: true, userAgent: req.get('user-agent') }
    );
    res.status(201).json({
      token,
      user: {
        id: admin._id,
        username: admin.username,
        email: admin.email,
        fullName: admin.fullName,
        role: admin.role
      }
    });
  } catch (error) {
    console.error('Admin registration error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
