const jwt = require('jsonwebtoken');
const Admin = require('../models/Admin');
const Client = require('../models/Client');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const Vessel = require('../models/Vessel');
const { sanitizeProfileImageUrl } = require('../utils/profileImage');
const { verifyActiveSessionToken } = require('../services/authSessionService');

const auth = async (req, res, next) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '');

    if (!token) {
      return res.status(401).json({ message: 'No token, authorization denied' });
    }

    const decoded = await verifyActiveSessionToken(token);
    req.tokenJti = decoded.jti || null;

    // Check if user is admin
    if (decoded.type === 'admin') {
      const admin = await Admin.findById(decoded.id).select('-password');
      if (!admin || !admin.isActive) {
        return res.status(401).json({ message: 'Token is not valid' });
      }
      req.user = admin.toObject ? admin.toObject() : admin;
      req.userType = 'admin';
      // Ensure permissions are included (Super Admin has all permissions implicitly)
      if (!req.user.permissions) {
        req.user.permissions = admin.permissions || {};
      }
      // Ensure role is set
      if (!req.user.role) {
        req.user.role = admin.role;
      }
    }
    // Check if user is client or operation (same Client/Staff model)
    else if (decoded.type === 'client' || decoded.type === 'operation') {
      const resolvedType = decoded.type;

      // Check if this is actually a staff member (staffId in token)
      console.log('[AUTH MIDDLEWARE] Token decoded:', { id: decoded.id, type: decoded.type, staffId: decoded.staffId });

      if (decoded.staffId) {
        console.log('[AUTH MIDDLEWARE] Staff ID found in token:', decoded.staffId);
        const staff = await Staff.findById(decoded.staffId).select('-password');
        if (!staff || staff.isActive === false) {
          return res.status(401).json({ message: 'Token is not valid' });
        }
        if (staff && staff.client.toString() === decoded.id.toString()) {
          const client = await Client.findById(decoded.id).select('-password');
          req.user = client
            ? (client.toObject ? client.toObject() : { ...client })
            : {
              _id: staff.client,
              id: staff.client,
              companyName: 'Client',
              email: staff.email,
              contactPerson: staff.fullName,
              profileImageUrl: null
            };
          req.userType = resolvedType;
          req.user.isStaff = true;
          req.user.staffId = staff._id;
          req.user.designation = staff.designation;
          req.user.staffDesignation = staff.designation;
          req.user.staffName = staff.fullName;
          req.user.email = staff.email;
          if (decoded.loginRole) req.user.loginRole = decoded.loginRole;
          if (decoded.loginPortal) req.user.loginPortal = decoded.loginPortal;
          req.user.mustChangePassword = !!staff.mustChangePassword;
          req.user.profileImageUrl = sanitizeProfileImageUrl(staff.profileImageUrl);
          req.user.profileBannerUrl = staff.profileBannerUrl || null;
          req.user.permissions = staff.permissions || client?.permissions || {};
          const assignedIds = Array.isArray(staff.responsibilityVessel)
            ? staff.responsibilityVessel.map((v) => String(v)).filter(Boolean)
            : [];
          req.user.assignedVesselIds = assignedIds;
          const activeStaffVesselId = String(req.header('x-staff-vessel-id') || '').trim();
          req.user.activeStaffVesselId = assignedIds.includes(activeStaffVesselId) ? activeStaffVesselId : null;

          if (assignedIds.length > 0) {
            const assignedVessels = await Vessel.find({ _id: { $in: assignedIds } }).select('_id name');
            const byId = new Map(assignedVessels.map((v) => [String(v._id), v]));
            req.user.assignedVessels = assignedIds
              .map((id) => byId.get(id))
              .filter(Boolean)
              .map((v) => ({ _id: v._id, name: v.name || 'Unnamed Vessel' }));
          } else {
            req.user.assignedVessels = [];
          }
        } else {
          const client = await Client.findById(decoded.id).select('-password');
          if (!client || !client.isActive) {
            return res.status(401).json({ message: 'Token is not valid' });
          }
          req.user = client.toObject ? client.toObject() : client;
          req.userType = resolvedType;
          req.user.isStaff = false;
          req.user.permissions = client.permissions || {};
        }
      } else {
        // Shared Operations credentials used to mint a hub token with no staff record.
        // Those sessions are no longer accepted.
        if (decoded.isTechnicalHub === true || decoded.loginRole === 'technical-hub') {
          return res.status(401).json({ message: 'Token is not valid' });
        }
        const client = await Client.findById(decoded.id).select('-password');
        if (!client || !client.isActive) {
          return res.status(401).json({ message: 'Token is not valid' });
        }
        req.user = client.toObject ? client.toObject() : client;
        req.userType = resolvedType;
        req.user.isStaff = false;
        if (!req.user.permissions) {
          req.user.permissions = client.permissions || {};
        }
      }
    }
    // Check if user is vessel user
    else if (decoded.type === 'vessel') {
      console.log('[AUTH MIDDLEWARE] Vessel user login detected, ID:', decoded.id);
      const vesselUser = await VesselUser.findById(decoded.id).select('-password').populate('vessel');
      console.log('[AUTH MIDDLEWARE] Vessel user found:', {
        userId: vesselUser?._id,
        vesselId: vesselUser?.vessel?._id || vesselUser?.vessel,
        vesselName: vesselUser?.vessel?.name,
        isActive: vesselUser?.isActive
      });
      if (!vesselUser || !vesselUser.isActive) {
        console.error('[AUTH MIDDLEWARE] Vessel user not found or inactive');
        return res.status(401).json({ message: 'Token is not valid' });
      }
      req.user = vesselUser.toObject ? vesselUser.toObject() : vesselUser;
      req.userType = 'vessel';
      if (decoded.sessionId) {
        req.sessionId = decoded.sessionId;
      }
      console.log('[AUTH MIDDLEWARE] Vessel user set in req.user:', {
        userId: req.user._id,
        vesselId: req.user.vessel?._id || req.user.vessel,
        vesselType: typeof req.user.vessel
      });
    } else {
      return res.status(401).json({ message: 'Invalid token type' });
    }

    if (req.user && typeof req.user === 'object') {
      req.user.profileImageUrl = sanitizeProfileImageUrl(req.user.profileImageUrl);
    }

    next();
  } catch (error) {
    console.error('Auth middleware error:', error.message);

    // Handle JWT expiration errors properly
    if (error.name === 'TokenExpiredError') {
      console.log('JWT expired');
      return res.status(401).json({ message: 'Token has expired' });
    } else if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({ message: 'Invalid token' });
    } else {
      return res.status(401).json({ message: 'Token is not valid' });
    }
  }
};

// SECURITY (C2): super admin is decided only by an Admin record's role.
// It used to also match the email 'superadmin@gmail.com', and staff emails are
// chosen by tenants, so any tenant could create a staff user with that email and
// pass every super-admin check. Never decide privileges from an email string.
const isSuperAdmin = (req) => {
  return Boolean(
    req.user &&
    req.userType === 'admin' &&
    (req.user.role === 'super_admin' || req.user.role === 'Super Admin')
  );
};

const superAdminAuth = (req, res, next) => {
  if (isSuperAdmin(req)) {
    return next();
  }
  return res.status(403).json({ message: 'Access denied. Super Admin privileges required.' });
};

const adminAuth = (req, res, next) => {
  // Check if user is admin OR if user is super_admin (which has all permissions)
  if (isSuperAdmin(req)) {
    req.userType = 'admin';
    return next();
  }
  if (req.userType !== 'admin') {
    console.error('[adminAuth] Access denied:', {
      userType: req.userType,
      userRole: req.user?.role,
      userId: req.user?._id,
      userEmail: req.user?.email || req.user?.username
    });
    return res.status(403).json({ message: 'Access denied. Admin privileges required.' });
  }
  next();
};

const clientAuth = (req, res, next) => {
  if (isSuperAdmin(req) || req.userType === 'client' || req.userType === 'operation') {
    return next();
  }
  return res.status(403).json({ message: 'Access denied. Client or Operation privileges required.' });
};

const vesselAuth = (req, res, next) => {
  if (isSuperAdmin(req) || req.userType === 'vessel') {
    return next();
  }
  return res.status(403).json({ message: 'Access denied. Vessel privileges required.' });
};

const operationAuth = (req, res, next) => {
  if (isSuperAdmin(req) || req.userType === 'operation' || req.userType === 'client') {
    return next();
  }
  return res.status(403).json({ message: 'Access denied. Operation privileges required.' });
};

// Permission checking middleware
const checkPermission = (permission) => {
  return (req, res, next) => {
    // Super Admin has all permissions
    if (isSuperAdmin(req)) {
      return next();
    }

    // Check if user has the required permission
    if (!req.user || !req.user.permissions || !req.user.permissions[permission]) {
      return res.status(403).json({
        message: `Access denied. You need '${permission}' permission to perform this action.`
      });
    }

    next();
  };
};

module.exports = { auth, adminAuth, clientAuth, vesselAuth, operationAuth, checkPermission, superAdminAuth, isSuperAdmin };
