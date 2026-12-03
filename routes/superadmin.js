const express = require('express');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { auth, superAdminAuth } = require('../middleware/auth');
const PortalConfig = require('../models/PortalConfig');
const SuperAdminAuditLog = require('../models/SuperAdminAuditLog');
const SystemSetting = require('../models/SystemSetting');
const Admin = require('../models/Admin');
const Client = require('../models/Client');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const Vessel = require('../models/Vessel');
const { ROLES, resolvePortalRole } = require('../config/roles');

const router = express.Router();

// Helper to record audit log
async function recordAuditLog(req, action, entityType, entityId, entityName, details, previousState = null, newState = null) {
  try {
    await SuperAdminAuditLog.create({
      actorId: req.user?._id || null,
      actorEmail: req.user?.email || 'superadmin@gmail.com',
      actorName: req.user?.fullName || 'Super Administrator',
      action,
      entityType,
      entityId: String(entityId || ''),
      entityName: String(entityName || ''),
      details: String(details || ''),
      previousState,
      newState,
      ipAddress: req.ip || req.connection?.remoteAddress || '',
      userAgent: req.get('user-agent') || '',
    });
  } catch (err) {
    console.error('Failed to record superadmin audit log:', err.message);
  }
}

// ==========================================
// PUBLIC / AUTHENTICATED PORTAL CONFIGURATION
// (Used by frontend portals to detect active status)
// ==========================================
router.get('/public-config', async (req, res) => {
  try {
    const portals = await PortalConfig.find({}).lean();
    const settings = await SystemSetting.findOne({ key: 'global_settings' }).lean();

    // Simplify payload for client consumption
    const configMap = {};
    for (const p of portals) {
      configMap[p.portalId] = {
        portalId: p.portalId,
        name: p.name,
        category: p.category,
        description: p.description,
        icon: p.icon,
        isEnabled: p.isEnabled,
        path: p.path,
        allowedRoles: p.allowedRoles || [],
        sections: (p.sections || []).map((s) => ({
          sectionId: s.sectionId,
          name: s.name,
          path: s.path,
          category: s.category,
          icon: s.icon,
          order: s.order,
          isEnabled: s.isEnabled,
          isHidden: s.isHidden,
          isRemoved: s.isRemoved,
          features: s.features || [],
        })),
      };
    }

    res.json({
      portals: configMap,
      settings: settings || { maintenanceMode: false, demoLoginEnabled: true },
    });
  } catch (error) {
    console.error('Error fetching public config:', error);
    res.status(500).json({ message: 'Failed to fetch portal configuration' });
  }
});

// All routes below this line require Super Admin authentication!
// ==========================================
// PUBLIC WEBSITE STATUS
// ==========================================
router.get('/website-status', async (req, res) => {
  try {
    let settings = await SystemSetting.findOne({ key: 'global_settings' }).lean();
    if (!settings) {
      settings = {
        maintenanceMode: false,
        maintenanceMessage: 'The system is undergoing scheduled maintenance. Please check back shortly.',
      };
    }
    res.json({
      isOnline: !settings.maintenanceMode,
      maintenanceMode: Boolean(settings.maintenanceMode),
      message: settings.maintenanceMessage || 'The system is undergoing scheduled maintenance. Please check back shortly.',
      updatedAt: settings.updatedAt || new Date(),
      updatedBy: settings.updatedBy || 'super_admin',
    });
  } catch (error) {
    console.error('Error fetching website status:', error);
    res.status(500).json({ message: 'Failed to fetch website status' });
  }
});

router.use(auth);
router.use(superAdminAuth);
// ==========================================
// GLOBAL WEBSITE CONTROL (ON / OFF SWITCH)
// ==========================================
router.post('/website-status', async (req, res) => {
  try {
    const { isOnline, password, maintenanceMessage } = req.body;

    if (typeof isOnline !== 'boolean') {
      return res.status(400).json({ success: false, message: 'Invalid payload: isOnline boolean is required.' });
    }

    // When turning ON, verify Super Admin credentials
    if (isOnline === true) {
      if (!password || typeof password !== 'string' || !password.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Super Admin password verification is required to reactivate the website online.',
        });
      }

      // Look up super admin
      let admin = null;
      if (req.user?.email) {
        admin = await Admin.findOne({ email: req.user.email });
      }
      if (!admin) {
        admin = await Admin.findOne({ email: 'superadmin@gmail.com' });
      }
      if (!admin) {
        admin = await Admin.findOne({ role: 'super_admin' });
      }

      if (!admin) {
        return res.status(403).json({ success: false, message: 'Super Admin account not found.' });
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
        await recordAuditLog(
          req,
          'GLOBAL_WEBSITE_ONLINE_FAILED',
          'system_control',
          'global_website',
          'Global Website Status',
          'Failed attempt to reactivate website: Invalid Super Admin password supplied.'
        );
        return res.status(401).json({
          success: false,
          message: 'Invalid Super Admin password. Reactivation denied.',
        });
      }
    }

    // Find or initialize global settings
    let settings = await SystemSetting.findOne({ key: 'global_settings' });
    if (!settings) {
      settings = new SystemSetting({ key: 'global_settings' });
    }

    const previousState = {
      isOnline: !settings.maintenanceMode,
      maintenanceMode: settings.maintenanceMode,
      maintenanceMessage: settings.maintenanceMessage,
    };

    // Update state
    settings.maintenanceMode = !isOnline;
    if (maintenanceMessage && typeof maintenanceMessage === 'string' && maintenanceMessage.trim()) {
      settings.maintenanceMessage = maintenanceMessage.trim();
    }
    settings.updatedBy = req.user?.email || 'superadmin@gmail.com';
    await settings.save();

    // Update in-memory cache immediately for 503 middleware
    try {
      const { setMaintenanceModeCache } = require('../middleware/maintenance');
      setMaintenanceModeCache(settings.maintenanceMode, settings.maintenanceMessage);
    } catch (cacheErr) {
      console.warn('Could not update maintenance cache:', cacheErr.message);
    }

    // Audit log
    await recordAuditLog(
      req,
      isOnline ? 'GLOBAL_WEBSITE_ONLINE' : 'GLOBAL_WEBSITE_OFFLINE',
      'system_control',
      'global_website',
      'Global Website Status',
      isOnline
        ? 'Super Admin reactivated website to ONLINE status. All portals, APIs and public traffic restored.'
        : 'Super Admin switched website OFFLINE into Maintenance Mode. Normal traffic returning HTTP 503. Message: ' + settings.maintenanceMessage,
      previousState,
      {
        isOnline,
        maintenanceMode: settings.maintenanceMode,
        maintenanceMessage: settings.maintenanceMessage,
      }
    );

    return res.json({
      success: true,
      isOnline,
      maintenanceMode: settings.maintenanceMode,
      message: isOnline
        ? 'Website successfully reactivated ONLINE! All portals and normal traffic have been restored.'
        : 'Website is now OFFLINE! Global Maintenance Mode is active (HTTP 503 for normal users).',
      updatedAt: settings.updatedAt,
      maintenanceMessage: settings.maintenanceMessage,
    });
  } catch (error) {
    console.error('Error changing global website status:', error);
    res.status(500).json({ success: false, message: 'Failed to update website status' });
  }
});


// ==========================================
// 1. DASHBOARD & KPIS
// ==========================================
router.get('/stats', async (req, res) => {
  try {
    const [
      totalPortals,
      activePortals,
      disabledPortals,
      adminCount,
      clientCount,
      staffCount,
      vesselUserCount,
      auditCount,
      recentAudits,
      settings,
      portalsList,
    ] = await Promise.all([
      PortalConfig.countDocuments(),
      PortalConfig.countDocuments({ isEnabled: true }),
      PortalConfig.countDocuments({ isEnabled: false }),
      Admin.countDocuments(),
      Client.countDocuments(),
      Staff.countDocuments(),
      VesselUser.countDocuments(),
      SuperAdminAuditLog.countDocuments(),
      SuperAdminAuditLog.find({}).sort({ timestamp: -1 }).limit(10).lean(),
      SystemSetting.findOne({ key: 'global_settings' }).lean(),
      PortalConfig.find({}).select('portalId name isEnabled sections category').lean(),
    ]);

    let totalSections = 0;
    let activeSections = 0;
    let disabledSections = 0;

    for (const p of portalsList) {
      for (const s of p.sections || []) {
        totalSections++;
        if (p.isEnabled && s.isEnabled && !s.isRemoved) {
          activeSections++;
        } else {
          disabledSections++;
        }
      }
    }

    const totalUsers = adminCount + clientCount + staffCount + vesselUserCount;

    res.json({
      portals: {
        total: totalPortals,
        active: activePortals,
        disabled: disabledPortals,
      },
      sections: {
        total: totalSections,
        active: activeSections,
        disabled: disabledSections,
      },
      users: {
        total: totalUsers,
        admins: adminCount,
        clients: clientCount,
        staff: staffCount,
        vesselUsers: vesselUserCount,
      },
      audits: {
        total: auditCount,
        recent: recentAudits,
      },
      settings: settings || {},
    });
  } catch (error) {
    console.error('Superadmin stats error:', error);
    res.status(500).json({ message: 'Failed to load Super Admin stats' });
  }
});

// ==========================================
// 2. PORTAL MANAGEMENT
// ==========================================
router.get('/portals', async (req, res) => {
  try {
    const portals = await PortalConfig.find({}).sort({ category: 1, name: 1 }).lean();
    res.json(portals);
  } catch (error) {
    console.error('Error fetching portals:', error);
    res.status(500).json({ message: 'Failed to fetch portals' });
  }
});

router.post('/portals', async (req, res) => {
  try {
    const { portalId, name, category, description, path, icon, allowedRoles, sections } = req.body;
    if (!portalId || !name || !path) {
      return res.status(400).json({ message: 'portalId, name, and path are required' });
    }

    const cleanId = String(portalId).toLowerCase().trim().replace(/[^a-z0-9_-]/g, '-');
    const existing = await PortalConfig.findOne({ portalId: cleanId });
    if (existing) {
      return res.status(400).json({ message: `Portal with ID '${cleanId}' already exists` });
    }

    const portal = new PortalConfig({
      portalId: cleanId,
      name: name.trim(),
      category: category || 'Custom',
      description: description || '',
      path: path.trim(),
      icon: icon || 'Ship',
      isEnabled: true,
      isProtected: false,
      allowedRoles: Array.isArray(allowedRoles) ? allowedRoles : [],
      sections: Array.isArray(sections) ? sections : [],
      lastModifiedBy: req.user?.email || 'super_admin',
    });

    await portal.save();
    await recordAuditLog(req, 'PORTAL_CREATED', 'portal', portal.portalId, portal.name, `Created portal ${portal.name}`, null, portal.toObject());

    res.status(201).json({ message: 'Portal created successfully', portal });
  } catch (error) {
    console.error('Error creating portal:', error);
    res.status(500).json({ message: error.message || 'Failed to create portal' });
  }
});

router.put('/portals/:portalId', async (req, res) => {
  try {
    const { portalId } = req.params;
    const { name, category, description, path, icon, allowedRoles, settings } = req.body;

    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) {
      return res.status(404).json({ message: 'Portal not found' });
    }

    const previous = portal.toObject();
    if (name) portal.name = name.trim();
    if (category) portal.category = category;
    if (description !== undefined) portal.description = description;
    if (path) portal.path = path.trim();
    if (icon) portal.icon = icon;
    if (allowedRoles) portal.allowedRoles = allowedRoles;
    if (settings) portal.settings = { ...portal.settings, ...settings };
    portal.lastModifiedBy = req.user?.email || 'super_admin';

    await portal.save();
    await recordAuditLog(req, 'PORTAL_UPDATED', 'portal', portal.portalId, portal.name, `Updated portal configuration for ${portal.name}`, previous, portal.toObject());

    res.json({ message: 'Portal updated successfully', portal });
  } catch (error) {
    console.error('Error updating portal:', error);
    res.status(500).json({ message: 'Failed to update portal' });
  }
});

router.patch('/portals/:portalId/toggle', async (req, res) => {
  try {
    const { portalId } = req.params;
    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) {
      return res.status(404).json({ message: 'Portal not found' });
    }

    const previousStatus = portal.isEnabled;
    portal.isEnabled = !previousStatus;
    portal.lastModifiedBy = req.user?.email || 'super_admin';
    await portal.save();

    const action = portal.isEnabled ? 'PORTAL_ENABLED' : 'PORTAL_DISABLED';
    const detail = `${portal.isEnabled ? 'Enabled' : 'Disabled'} portal ${portal.name}`;
    await recordAuditLog(req, action, 'portal', portal.portalId, portal.name, detail, { isEnabled: previousStatus }, { isEnabled: portal.isEnabled });

    res.json({
      message: `Portal ${portal.name} is now ${portal.isEnabled ? 'Enabled' : 'Disabled'}`,
      isEnabled: portal.isEnabled,
      portal,
    });
  } catch (error) {
    console.error('Error toggling portal status:', error);
    res.status(500).json({ message: 'Failed to toggle portal status' });
  }
});

router.delete('/portals/:portalId', async (req, res) => {
  try {
    const { portalId } = req.params;
    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) {
      return res.status(404).json({ message: 'Portal not found' });
    }

    if (portal.isProtected) {
      return res.status(400).json({ message: 'Core system portals cannot be deleted. You may disable them instead.' });
    }

    const backup = portal.toObject();
    await PortalConfig.deleteOne({ portalId });
    await recordAuditLog(req, 'PORTAL_DELETED', 'portal', portalId, backup.name, `Deleted portal ${backup.name}`, backup, null);

    res.json({ message: `Portal ${backup.name} deleted successfully` });
  } catch (error) {
    console.error('Error deleting portal:', error);
    res.status(500).json({ message: 'Failed to delete portal' });
  }
});

// ==========================================
// 3. SECTION MANAGEMENT
// ==========================================
// Get all sections across all portals in one flat list
router.get('/sections', async (req, res) => {
  try {
    const portals = await PortalConfig.find({}).lean();
    const allSections = [];

    for (const p of portals) {
      for (const s of p.sections || []) {
        allSections.push({
          portalId: p.portalId,
          portalName: p.name,
          portalCategory: p.category,
          portalEnabled: p.isEnabled,
          sectionId: s.sectionId,
          name: s.name,
          path: s.path,
          description: s.description,
          icon: s.icon,
          isEnabled: s.isEnabled,
          isHidden: s.isHidden,
          isRemoved: s.isRemoved,
          isProtected: s.isProtected,
          order: s.order,
          features: s.features || [],
        });
      }
    }

    res.json(allSections);
  } catch (error) {
    console.error('Error fetching all sections:', error);
    res.status(500).json({ message: 'Failed to fetch sections' });
  }
});

// Get sections for a specific portal
router.get('/portals/:portalId/sections', async (req, res) => {
  try {
    const { portalId } = req.params;
    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) return res.status(404).json({ message: 'Portal not found' });
    res.json(portal.sections || []);
  } catch (error) {
    res.status(500).json({ message: 'Failed to fetch portal sections' });
  }
});

// Add a section to a portal
router.post('/portals/:portalId/sections', async (req, res) => {
  try {
    const { portalId } = req.params;
    const { sectionId, name, path, description, icon, order, features } = req.body;

    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) return res.status(404).json({ message: 'Portal not found' });

    const cleanSectionId = String(sectionId).toLowerCase().trim().replace(/[^a-z0-9_-]/g, '-');
    const existing = portal.sections.find((s) => s.sectionId === cleanSectionId);
    if (existing) {
      return res.status(400).json({ message: `Section '${cleanSectionId}' already exists in this portal` });
    }

    const newSection = {
      sectionId: cleanSectionId,
      name: (name || cleanSectionId).trim(),
      path: path ? path.trim() : `${portal.path}/${cleanSectionId}`,
      description: description || '',
      icon: icon || 'LayoutDashboard',
      order: order !== undefined ? Number(order) : portal.sections.length + 1,
      isEnabled: true,
      isHidden: false,
      isRemoved: false,
      features: Array.isArray(features) ? features : [],
    };

    portal.sections.push(newSection);
    portal.lastModifiedBy = req.user?.email || 'super_admin';
    await portal.save();

    await recordAuditLog(
      req,
      'SECTION_CREATED',
      'section',
      `${portalId}:${cleanSectionId}`,
      newSection.name,
      `Created section ${newSection.name} in portal ${portal.name}`,
      null,
      newSection
    );

    res.status(201).json({ message: 'Section added successfully', section: newSection, portal });
  } catch (error) {
    console.error('Error adding section:', error);
    res.status(500).json({ message: 'Failed to add section' });
  }
});

// Update a section
router.put('/portals/:portalId/sections/:sectionId', async (req, res) => {
  try {
    const { portalId, sectionId } = req.params;
    const { name, path, description, icon, order, features } = req.body;

    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) return res.status(404).json({ message: 'Portal not found' });

    const sec = portal.sections.find((s) => s.sectionId === sectionId);
    if (!sec) return res.status(404).json({ message: 'Section not found in portal' });

    const prev = sec.toObject ? sec.toObject() : { ...sec };
    if (name) sec.name = name.trim();
    if (path) sec.path = path.trim();
    if (description !== undefined) sec.description = description;
    if (icon) sec.icon = icon;
    if (order !== undefined) sec.order = Number(order);
    if (Array.isArray(features)) sec.features = features;

    portal.lastModifiedBy = req.user?.email || 'super_admin';
    await portal.save();

    await recordAuditLog(
      req,
      'SECTION_UPDATED',
      'section',
      `${portalId}:${sectionId}`,
      sec.name,
      `Updated section ${sec.name} in portal ${portal.name}`,
      prev,
      sec
    );

    res.json({ message: 'Section updated successfully', section: sec });
  } catch (error) {
    console.error('Error updating section:', error);
    res.status(500).json({ message: 'Failed to update section' });
  }
});

// Section status toggle: enable, disable, hide, show, remove, restore
router.patch('/portals/:portalId/sections/:sectionId/status', async (req, res) => {
  try {
    const { portalId, sectionId } = req.params;
    const { action } = req.body; // 'enable' | 'disable' | 'hide' | 'show' | 'remove' | 'restore'

    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) return res.status(404).json({ message: 'Portal not found' });

    const sec = portal.sections.find((s) => s.sectionId === sectionId);
    if (!sec) return res.status(404).json({ message: 'Section not found' });

    const previousState = {
      isEnabled: sec.isEnabled,
      isHidden: sec.isHidden,
      isRemoved: sec.isRemoved,
    };

    let logAction = '';
    let logDetail = '';

    switch (action) {
      case 'enable':
        sec.isEnabled = true;
        logAction = 'SECTION_ENABLED';
        logDetail = `Enabled section ${sec.name} in ${portal.name}`;
        break;
      case 'disable':
        sec.isEnabled = false;
        logAction = 'SECTION_DISABLED';
        logDetail = `Disabled section ${sec.name} in ${portal.name}`;
        break;
      case 'hide':
        sec.isHidden = true;
        logAction = 'SECTION_HIDDEN';
        logDetail = `Hidden section ${sec.name} from navigation in ${portal.name}`;
        break;
      case 'show':
        sec.isHidden = false;
        logAction = 'SECTION_SHOWN';
        logDetail = `Made section ${sec.name} visible in navigation in ${portal.name}`;
        break;
      case 'remove':
        sec.isRemoved = true;
        sec.isEnabled = false;
        logAction = 'SECTION_REMOVED';
        logDetail = `Removed section ${sec.name} from ${portal.name}`;
        break;
      case 'restore':
        sec.isRemoved = false;
        sec.isEnabled = true;
        sec.isHidden = false;
        logAction = 'SECTION_RESTORED';
        logDetail = `Restored section ${sec.name} in ${portal.name}`;
        break;
      default:
        return res.status(400).json({ message: 'Invalid action. Allowed: enable, disable, hide, show, remove, restore' });
    }

    portal.lastModifiedBy = req.user?.email || 'super_admin';
    await portal.save();

    await recordAuditLog(
      req,
      logAction,
      'section',
      `${portalId}:${sectionId}`,
      sec.name,
      logDetail,
      previousState,
      { isEnabled: sec.isEnabled, isHidden: sec.isHidden, isRemoved: sec.isRemoved }
    );

    res.json({
      message: logDetail,
      section: sec,
      portal,
    });
  } catch (error) {
    console.error('Error changing section status:', error);
    res.status(500).json({ message: 'Failed to update section status' });
  }
});

// Permanently delete a section from a portal
router.delete('/portals/:portalId/sections/:sectionId', async (req, res) => {
  try {
    const { portalId, sectionId } = req.params;
    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) return res.status(404).json({ message: 'Portal not found' });

    const secIndex = (portal.sections || []).findIndex(
      (s) => String(s.sectionId).toLowerCase() === String(sectionId).toLowerCase()
    );
    if (secIndex === -1) return res.status(404).json({ message: 'Section not found in portal' });

    const deletedSec = portal.sections[secIndex];
    portal.sections.splice(secIndex, 1);
    portal.lastModifiedBy = req.user?.email || 'super_admin';
    await portal.save();

    await recordAuditLog(
      req,
      'SECTION_DELETED',
      'section',
      `${portalId}:${sectionId}`,
      deletedSec.name,
      `Permanently deleted section ${deletedSec.name} from portal ${portal.name}`,
      deletedSec,
      null
    );

    res.json({
      message: `Section ${deletedSec.name} deleted permanently`,
      portal,
    });
  } catch (error) {
    console.error('Error deleting section:', error);
    res.status(500).json({ message: 'Failed to delete section' });
  }
});

// Toggle individual feature inside a section
router.patch('/portals/:portalId/sections/:sectionId/features/:featureKey', async (req, res) => {
  try {
    const { portalId, sectionId, featureKey } = req.params;
    const { isEnabled } = req.body;

    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) return res.status(404).json({ message: 'Portal not found' });

    const sec = portal.sections.find((s) => s.sectionId === sectionId);
    if (!sec) return res.status(404).json({ message: 'Section not found' });

    let feat = (sec.features || []).find((f) => f.key === featureKey);
    if (!feat) {
      if (!sec.features) sec.features = [];
      feat = { key: featureKey, name: featureKey, isEnabled: isEnabled !== false };
      sec.features.push(feat);
    } else {
      feat.isEnabled = isEnabled !== undefined ? isEnabled : !feat.isEnabled;
    }

    portal.lastModifiedBy = req.user?.email || 'super_admin';
    await portal.save();

    await recordAuditLog(
      req,
      'FEATURE_TOGGLED',
      'feature',
      `${portalId}:${sectionId}:${featureKey}`,
      featureKey,
      `Set feature ${featureKey} to ${feat.isEnabled ? 'ENABLED' : 'DISABLED'} in section ${sec.name}`
    );

    res.json({ message: 'Feature updated', feature: feat, section: sec });
  } catch (error) {
    console.error('Error toggling feature:', error);
    res.status(500).json({ message: 'Failed to toggle feature' });
  }
});

// ==========================================
// 4. USER & ROLE MANAGEMENT
// ==========================================
// Get all registered users aggregated across models
router.get('/users', async (req, res) => {
  try {
    const { q, type, status, page = 1, limit = 50 } = req.query;
    const searchRegex = q ? new RegExp(String(q).trim(), 'i') : null;

    const allUsers = [];

    // 1. Admins
    if (!type || type === 'admin') {
      const adminQuery = {};
      if (searchRegex) {
        adminQuery.$or = [{ fullName: searchRegex }, { email: searchRegex }, { username: searchRegex }];
      }
      if (status === 'active') adminQuery.isActive = true;
      if (status === 'inactive') adminQuery.isActive = false;

      const admins = await Admin.find(adminQuery).select('-password').lean();
      for (const a of admins) {
        allUsers.push({
          _id: a._id,
          userType: 'Admin',
          name: a.fullName || a.username,
          email: a.email,
          role: a.role,
          designation: a.role === 'super_admin' ? 'Super Administrator' : 'System Administrator',
          portalCategory: 'Admin Portal',
          portalAccess: ['admin'],
          isActive: a.isActive !== false,
          lastLogin: a.lastLogin,
          createdAt: a.createdAt,
          canDelete: a.email !== 'superadmin@gmail.com',
        });
      }
    }

    // 2. Clients
    if (!type || type === 'client') {
      const clientQuery = {};
      if (searchRegex) {
        clientQuery.$or = [{ companyName: searchRegex }, { email: searchRegex }, { contactPerson: searchRegex }];
      }
      if (status === 'active') clientQuery.isActive = true;
      if (status === 'inactive') clientQuery.isActive = false;

      const clients = await Client.find(clientQuery).select('-password').lean();
      for (const c of clients) {
        allUsers.push({
          _id: c._id,
          userType: 'Client',
          name: c.companyName || c.contactPerson,
          email: c.email,
          role: 'client_owner',
          designation: c.contactPerson ? `Contact: ${c.contactPerson}` : 'Client Organization',
          portalCategory: 'Client Portal',
          portalAccess: ['client'],
          isActive: c.isActive !== false,
          lastLogin: c.lastLogin,
          createdAt: c.createdAt,
          canDelete: true,
        });
      }
    }

    // 3. Staff
    if (!type || type === 'staff') {
      const staffQuery = {};
      if (searchRegex) {
        staffQuery.$or = [{ fullName: searchRegex }, { email: searchRegex }, { designation: searchRegex }];
      }
      if (status === 'active') staffQuery.isActive = true;
      if (status === 'inactive') staffQuery.isActive = false;

      const staffList = await Staff.find(staffQuery).select('-password').populate('client', 'companyName').lean();
      for (const s of staffList) {
        allUsers.push({
          _id: s._id,
          userType: 'Staff',
          name: s.fullName,
          email: s.email,
          role: s.designation || 'Staff',
          designation: s.designation || 'Staff Member',
          portalCategory: s.departmentCategory || 'Operations',
          portalAccess: ['client', (s.departmentCategory || '').toLowerCase()].filter(Boolean),
          clientName: s.client?.companyName || 'CFM',
          isActive: s.isActive !== false,
          lastLogin: s.lastLogin,
          createdAt: s.createdAt,
          canDelete: true,
        });
      }
    }

    // 4. Vessel Users
    if (!type || type === 'vessel') {
      const vesselQuery = {};
      if (searchRegex) {
        vesselQuery.$or = [{ fullName: searchRegex }, { email: searchRegex }, { role: searchRegex }];
      }
      if (status === 'active') vesselQuery.isActive = true;
      if (status === 'inactive') vesselQuery.isActive = false;

      const vesselUsers = await VesselUser.find(vesselQuery).select('-password').populate('vessel', 'name').lean();
      for (const v of vesselUsers) {
        allUsers.push({
          _id: v._id,
          userType: 'VesselUser',
          name: v.fullName || v.email,
          email: v.email,
          role: v.role || 'Master',
          designation: v.role || 'Vessel Officer',
          portalCategory: 'Vessel Terminal',
          portalAccess: ['vessel'],
          vesselName: v.vessel?.name || 'Assigned Vessel',
          isActive: v.isActive !== false,
          lastLogin: v.lastLogin,
          createdAt: v.createdAt,
          canDelete: true,
        });
      }
    }

    // Sort by createdAt descending
    allUsers.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    // Pagination
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 50;
    const startIndex = (pageNum - 1) * limitNum;
    const paginated = allUsers.slice(startIndex, startIndex + limitNum);

    res.json({
      users: paginated,
      total: allUsers.length,
      page: pageNum,
      totalPages: Math.ceil(allUsers.length / limitNum),
    });
  } catch (error) {
    console.error('Error fetching users:', error);
    res.status(500).json({ message: 'Failed to load user list' });
  }
});

// Create a new user from Super Admin
router.post('/users', async (req, res) => {
  try {
    const { userType, fullName, email, password, role, designation, departmentCategory, client, vessel } = req.body;

    if (!userType || !email || !password) {
      return res.status(400).json({ message: 'userType, email, and password are required' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();

    if (userType === 'Admin') {
      const existing = await Admin.findOne({ email: normalizedEmail });
      if (existing) return res.status(400).json({ message: 'Admin with this email already exists' });

      const newAdmin = new Admin({
        username: normalizedEmail.split('@')[0] || 'admin',
        email: normalizedEmail,
        password,
        fullName: fullName || 'Administrator',
        role: role === 'super_admin' ? 'super_admin' : 'admin',
        isActive: true,
      });
      await newAdmin.save();
      await recordAuditLog(req, 'USER_CREATED', 'user', newAdmin._id, newAdmin.fullName, `Created Admin user ${newAdmin.email}`);
      return res.status(201).json({ message: 'Admin user created successfully', user: newAdmin });
    }

    if (userType === 'Staff') {
      const existing = await Staff.findOne({ email: normalizedEmail });
      if (existing) return res.status(400).json({ message: 'Staff with this email already exists' });

      const defaultClient = client || (await Client.findOne({ isActive: true }))?._id;
      if (!defaultClient) return res.status(400).json({ message: 'Please select a valid Client organization for this staff member' });

      const newStaff = new Staff({
        fullName: fullName || 'Staff Member',
        email: normalizedEmail,
        password,
        designation: designation || role || 'Crewing Officer',
        departmentCategory: departmentCategory || 'HR_Crewing',
        client: defaultClient,
        isActive: true,
      });
      await newStaff.save();
      await recordAuditLog(req, 'USER_CREATED', 'user', newStaff._id, newStaff.fullName, `Created Staff user ${newStaff.email}`);
      return res.status(201).json({ message: 'Staff user created successfully', user: newStaff });
    }

    if (userType === 'VesselUser') {
      const existing = await VesselUser.findOne({ email: normalizedEmail });
      if (existing) return res.status(400).json({ message: 'Vessel user with this email already exists' });

      const defaultVessel = vessel || (await Vessel.findOne({ isActive: true }))?._id;
      if (!defaultVessel) return res.status(400).json({ message: 'Please select a valid Vessel for this login' });

      const newVesselUser = new VesselUser({
        fullName: fullName || 'Master',
        email: normalizedEmail,
        password,
        role: role || 'master',
        vessel: defaultVessel,
        isActive: true,
      });
      await newVesselUser.save();
      await recordAuditLog(req, 'USER_CREATED', 'user', newVesselUser._id, newVesselUser.fullName, `Created Vessel user ${newVesselUser.email}`);
      return res.status(201).json({ message: 'Vessel user created successfully', user: newVesselUser });
    }

    res.status(400).json({ message: 'Unsupported userType. Allowed: Admin, Staff, VesselUser' });
  } catch (error) {
    console.error('Error creating user:', error);
    res.status(500).json({ message: error.message || 'Failed to create user' });
  }
});

// Update user details & role
router.put('/users/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const { userType, fullName, email, role, designation, departmentCategory, permissions } = req.body;

    let targetDoc = null;
    let collectionName = '';

    if (userType === 'Admin') {
      targetDoc = await Admin.findById(userId);
      collectionName = 'Admin';
    } else if (userType === 'Client') {
      targetDoc = await Client.findById(userId);
      collectionName = 'Client';
    } else if (userType === 'Staff') {
      targetDoc = await Staff.findById(userId);
      collectionName = 'Staff';
    } else if (userType === 'VesselUser') {
      targetDoc = await VesselUser.findById(userId);
      collectionName = 'VesselUser';
    } else {
      targetDoc = (await Admin.findById(userId)) || (await Staff.findById(userId)) || (await Client.findById(userId)) || (await VesselUser.findById(userId));
    }

    if (!targetDoc) return res.status(404).json({ message: 'User not found' });

    const previous = targetDoc.toObject ? targetDoc.toObject() : { ...targetDoc };

    if (fullName) {
      if (targetDoc.fullName !== undefined) targetDoc.fullName = fullName.trim();
      if (targetDoc.companyName !== undefined && userType === 'Client') targetDoc.companyName = fullName.trim();
    }
    if (email) targetDoc.email = String(email).toLowerCase().trim();
    if (role && targetDoc.role !== undefined) targetDoc.role = role;
    if (designation && targetDoc.designation !== undefined) targetDoc.designation = designation;
    if (departmentCategory && targetDoc.departmentCategory !== undefined) targetDoc.departmentCategory = departmentCategory;
    if (permissions && targetDoc.permissions !== undefined) targetDoc.permissions = { ...targetDoc.permissions, ...permissions };

    await targetDoc.save();

    await recordAuditLog(
      req,
      'USER_UPDATED',
      'user',
      userId,
      targetDoc.fullName || targetDoc.email,
      `Updated user profile & permissions for ${targetDoc.email}`,
      previous,
      targetDoc.toObject()
    );

    res.json({ message: 'User updated successfully', user: targetDoc });
  } catch (error) {
    console.error('Error updating user:', error);
    res.status(500).json({ message: 'Failed to update user' });
  }
});

// Toggle user active status (deactivate / activate)
router.patch('/users/:userId/toggle-status', async (req, res) => {
  try {
    const { userId } = req.params;
    const { userType } = req.body;

    let targetDoc = null;
    if (userType === 'Admin') targetDoc = await Admin.findById(userId);
    else if (userType === 'Client') targetDoc = await Client.findById(userId);
    else if (userType === 'Staff') targetDoc = await Staff.findById(userId);
    else if (userType === 'VesselUser') targetDoc = await VesselUser.findById(userId);
    else {
      targetDoc = (await Admin.findById(userId)) || (await Staff.findById(userId)) || (await Client.findById(userId)) || (await VesselUser.findById(userId));
    }

    if (!targetDoc) return res.status(404).json({ message: 'User not found' });

    // Prevent deactivating root superadmin
    if (targetDoc.email === 'superadmin@gmail.com') {
      return res.status(400).json({ message: 'The primary Super Administrator account cannot be deactivated.' });
    }

    const previousStatus = targetDoc.isActive;
    targetDoc.isActive = !previousStatus;
    await targetDoc.save();

    const action = targetDoc.isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED';
    const detail = `${targetDoc.isActive ? 'Activated' : 'Deactivated'} user account ${targetDoc.email}`;
    await recordAuditLog(req, action, 'user', userId, targetDoc.fullName || targetDoc.email, detail, { isActive: previousStatus }, { isActive: targetDoc.isActive });

    res.json({
      message: detail,
      isActive: targetDoc.isActive,
      user: targetDoc,
    });
  } catch (error) {
    console.error('Error toggling user status:', error);
    res.status(500).json({ message: 'Failed to change user status' });
  }
});

// Reset user password
router.post('/users/:userId/reset-password', async (req, res) => {
  try {
    const { userId } = req.params;
    const { newPassword, userType } = req.body;

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters long' });
    }

    let targetDoc = null;
    if (userType === 'Admin') targetDoc = await Admin.findById(userId);
    else if (userType === 'Client') targetDoc = await Client.findById(userId);
    else if (userType === 'Staff') targetDoc = await Staff.findById(userId);
    else if (userType === 'VesselUser') targetDoc = await VesselUser.findById(userId);
    else {
      targetDoc = (await Admin.findById(userId)) || (await Staff.findById(userId)) || (await Client.findById(userId)) || (await VesselUser.findById(userId));
    }

    if (!targetDoc) return res.status(404).json({ message: 'User not found' });

    targetDoc.password = newPassword;
    await targetDoc.save();

    await recordAuditLog(
      req,
      'USER_PASSWORD_RESET',
      'user',
      userId,
      targetDoc.fullName || targetDoc.email,
      `Reset password for user ${targetDoc.email}`
    );

    res.json({ message: `Password reset successfully for ${targetDoc.email}` });
  } catch (error) {
    console.error('Error resetting password:', error);
    res.status(500).json({ message: 'Failed to reset password' });
  }
});

// System Roles and Descriptions
router.get('/roles', (req, res) => {
  const rolesList = [
    { key: 'super_admin', name: 'Super Administrator', level: 100, description: 'Absolute complete authority across all portals, sections, settings, and users.' },
    { key: 'admin', name: 'System Administrator', level: 90, description: 'Operational administrator with fleet, payroll, and crew management capabilities.' },
    { key: 'md_director', name: 'MD / Managing Director', level: 70, description: 'Executive authority for company approvals, high budgets, and governance.' },
    { key: 'fleet_director', name: 'Fleet Director', level: 60, description: 'Fleet-wide vessel deployment, superintendent management, and strategic rotation.' },
    { key: 'hr_director', name: 'HR Director', level: 55, description: 'Human resources policy, high-level crewing decisions, and department budget.' },
    { key: 'dpa', name: 'DPA (Designated Person Ashore)', level: 55, description: 'Direct safety link between vessel and shore, ISM Code compliance, audit oversight.' },
    { key: 'crewing_manager', name: 'Crewing Manager', level: 50, description: 'Crew change sign-offs, rotation approvals, contract authorizations, and appraisals.' },
    { key: 'tech_superintendent', name: 'Technical Superintendent', level: 45, description: 'Vessel engineering oversight, defect management, drydocking, and maintenance.' },
    { key: 'crewing_superintendent', name: 'Crew Superintendent', level: 40, description: 'Vessel-specific crew logistics, flight authorizations, and seafarer readiness.' },
    { key: 'senior_crewing_officer', name: 'Senior Crewing Officer', level: 30, description: 'Officer assignments, certificate verification, and manning compliance.' },
    { key: 'crewing_officer', name: 'Crewing Officer', level: 20, description: 'Day-to-day seafarer assignments, contract generation, and communications.' },
    { key: 'crewing_coordinator', name: 'Crewing Assistant / Coordinator', level: 10, description: 'Document collection, data verification, onboarding checklists, and records.' },
    { key: 'master', name: 'Vessel Master / Captain', level: 35, description: 'Onboard command authority, daily crew lists, timesheet sign-offs, and voyages.' },
    { key: 'chief_engineer', name: 'Chief Engineer', level: 35, description: 'Engine room leadership, PMS machinery maintenance, fuel/oil logs, and defects.' },
    { key: 'partner', name: 'External Manning Partner', level: 5, description: 'Vendor submission of candidate dossiers and document uploads.' },
  ];

  res.json(rolesList);
});

// ==========================================
// 5. AUDIT LOGS
// ==========================================
router.get('/audit-logs', async (req, res) => {
  try {
    const { action, entityType, search, page = 1, limit = 50 } = req.query;
    const query = {};

    if (action) query.action = action;
    if (entityType) query.entityType = entityType;
    if (search) {
      const reg = new RegExp(String(search).trim(), 'i');
      query.$or = [{ entityName: reg }, { details: reg }, { actorEmail: reg }, { actorName: reg }];
    }

    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 50;
    const skip = (pageNum - 1) * limitNum;

    const [logs, total] = await Promise.all([
      SuperAdminAuditLog.find(query).sort({ timestamp: -1 }).skip(skip).limit(limitNum).lean(),
      SuperAdminAuditLog.countDocuments(query),
    ]);

    res.json({
      logs,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum),
    });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({ message: 'Failed to fetch audit logs' });
  }
});

// ==========================================
// 6. SYSTEM SETTINGS
// ==========================================
router.get('/settings', async (req, res) => {
  try {
    let settings = await SystemSetting.findOne({ key: 'global_settings' }).lean();
    if (!settings) {
      settings = await SystemSetting.create({
        key: 'global_settings',
        maintenanceMode: false,
        allowUserRegistration: true,
        demoLoginEnabled: true,
      });
    }
    res.json(settings);
  } catch (error) {
    console.error('Error fetching system settings:', error);
    res.status(500).json({ message: 'Failed to fetch settings' });
  }
});

router.put('/settings', async (req, res) => {
  try {
    const updateData = req.body;
    delete updateData._id;
    delete updateData.key;

    let settings = await SystemSetting.findOne({ key: 'global_settings' });
    if (!settings) {
      settings = new SystemSetting({ key: 'global_settings' });
    }

    const previous = settings.toObject();
    Object.assign(settings, updateData);
    settings.updatedBy = req.user?.email || 'super_admin';
    await settings.save();
    try { require("../middleware/maintenance").setMaintenanceModeCache(settings.maintenanceMode, settings.maintenanceMessage); } catch(e){}

    await recordAuditLog(
      req,
      'SETTING_UPDATED',
      'setting',
      'global_settings',
      'Global Website Settings',
      'Updated website system settings',
      previous,
      settings.toObject()
    );

    res.json({ message: 'Settings saved successfully', settings });
  } catch (error) {
    console.error('Error updating system settings:', error);
    res.status(500).json({ message: 'Failed to save settings' });
  }
});

module.exports = router;

