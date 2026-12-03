const express = require('express');
const multer = require('multer');
const { body, validationResult } = require('express-validator');
const XLSX = require('xlsx-prototype-pollution-fixed');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const Admin = require('../models/Admin');
const { uploadToS3 } = require('../services/s3Service');
const { getActiveVesselLocations, clearVesselLocationsForVessels } = require('../services/vesselLocationService');
const Client = require('../models/Client');
const Crew = require('../models/Crew');
const ClientRequest = require('../models/ClientRequest');
const Reminder = require('../models/Reminder');
const Fleet = require('../models/Fleet');
const Vessel = require('../models/Vessel');
const CrewAssignment = require('../models/CrewAssignment');
const CrewFlightRequest = require('../models/CrewFlightRequest');
const Staff = require('../models/Staff');
const VesselUser = require('../models/VesselUser');
const UnlockRequest = require('../models/UnlockRequest');
const DailyCrewList = require('../models/DailyCrewList');
const Timesheet = require('../models/Timesheet');
const CrewReport = require('../models/CrewReport');
const ProvisionsList = require('../models/ProvisionsList');
const EngineLog = require('../models/EngineLog');
const fs = require('fs');
const path = require('path');
const { auth, adminAuth, checkPermission } = require('../middleware/auth');
const { isPasswordCompliant, PASSWORD_POLICY_DESCRIPTION } = require('../utils/passwordPolicy');
const { deriveStaffPermissions } = require('../utils/staffAccessProfiles');
const { emitSocketEvent } = require('../services/socketService');

function emitStaffVesselAssignmentLive(clientId, staff) {
  if (!clientId || !staff) return;
  const vesselIds = (Array.isArray(staff.responsibilityVessel) ? staff.responsibilityVessel : [])
    .map((id) => String(id))
    .filter(Boolean);
  emitSocketEvent('staff:assigned_vessels_updated', {
    clientId: String(clientId),
    staffId: String(staff._id),
    assignedVesselIds: vesselIds,
  });
  emitSocketEvent('fleet:vessels_updated', { clientId: String(clientId) });
}
const whatsappService = require('../services/whatsappService');
const { sendClientCrewStatusNotification, sendClientRequestStatusNotification } = require('../services/notificationService');

// Custom validator for MongoDB ObjectId
const isMongoId = (value) => {
  return mongoose.Types.ObjectId.isValid(value);
};

const STAFF_DEPT_CATEGORY_VALUES = new Set(['', 'HR_Crewing', 'Technical', 'Finance', 'Administration', 'Warehouse', 'Purchasing']);

/** Ensures vessel crewing/technical staff belong to client and match dept categories */
async function validateVesselStaffForClient(clientId, crewingStaffId, technicalStaffId) {
  const clientStr = clientId.toString();
  if (crewingStaffId) {
    const s = await Staff.findById(crewingStaffId).select('client departmentCategory');
    if (!s || s.client.toString() !== clientStr) {
      return { ok: false, message: 'Crewing officer must be staff of this client' };
    }
    const cat = s.departmentCategory || '';
    if (cat === 'Technical' || cat === 'Finance' || cat === 'Administration') {
      return { ok: false, message: 'Crewing officer must be HR/Crewing (or legacy unset)' };
    }
  }
  if (technicalStaffId) {
    const s = await Staff.findById(technicalStaffId).select('client departmentCategory');
    if (!s || s.client.toString() !== clientStr) {
      return { ok: false, message: 'Operations staff must belong to this client' };
    }
    const cat = s.departmentCategory || '';
    if (cat === 'HR_Crewing' || cat === 'Finance' || cat === 'Administration') {
      return { ok: false, message: 'Operations staff must be Technical (or legacy unset)' };
    }
  }
  return { ok: true };
}

/** Validates optional staff responsibility vessels belong to the same client */
async function resolveStaffResponsibilityVessels(vesselIds, clientId) {
  if (vesselIds === undefined || vesselIds === null || vesselIds === '') {
    return { value: [] };
  }

  const inputList = Array.isArray(vesselIds) ? vesselIds : [vesselIds];
  const cleaned = [...new Set(
    inputList
      .map((v) => (v === null || v === undefined ? '' : String(v).trim()))
      .filter(Boolean)
  )];

  if (cleaned.length === 0) {
    return { value: [] };
  }

  for (const vesselId of cleaned) {
    if (!mongoose.Types.ObjectId.isValid(vesselId)) {
      return { error: 'Invalid responsibility vessel' };
    }
  }

  const vessels = await Vessel.find({ _id: { $in: cleaned } }).select('_id client');
  if (vessels.length !== cleaned.length) {
    return { error: 'Responsibility vessel not found' };
  }
  if (vessels.some((v) => v.client.toString() !== clientId.toString())) {
    return { error: 'Vessel does not belong to this client' };
  }

  return { value: vessels.map((v) => v._id) };
}

const router = express.Router();

// Multer for profile avatar upload (memory storage)
const avatarStorage = multer.memoryStorage();
const avatarUpload = multer({
  storage: avatarStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Invalid file type. Allowed: JPEG, PNG, GIF, WebP'), false);
  }
});

const {
  replaceUserProfileMedia,
  replaceUserProfileBannerWithUrl,
  buildProfileMediaResponse,
} = require('../services/profileMediaService');

async function saveAdminProfileAvatar(req, res) {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No image file uploaded' });
    }

    const uploadResult = await replaceUserProfileMedia({
      Model: Admin,
      userId: req.user._id,
      portal: 'admin',
      assetType: 'avatar',
      fileBuffer: req.file.buffer,
      fileName: req.file.originalname || `avatar-${req.user._id}.jpg`,
      mimeType: req.file.mimetype,
    });

    res.json({
      message: 'Profile image updated successfully',
      ...buildProfileMediaResponse('avatar', uploadResult),
    });
  } catch (error) {
    console.error('Upload admin profile avatar error:', error);
    res.status(500).json({ message: error.message || 'Failed to upload profile image' });
  }
}

async function saveAdminProfileBanner(req, res) {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No image file uploaded' });
    }

    const uploadResult = await replaceUserProfileMedia({
      Model: Admin,
      userId: req.user._id,
      portal: 'admin',
      assetType: 'banner',
      fileBuffer: req.file.buffer,
      fileName: req.file.originalname || `banner-${req.user._id}.jpg`,
      mimeType: req.file.mimetype,
    });

    res.json({
      message: 'Profile banner updated successfully',
      ...buildProfileMediaResponse('banner', uploadResult),
    });
  } catch (error) {
    console.error('Upload admin profile banner error:', error);
    res.status(500).json({ message: error.message || 'Failed to upload profile banner' });
  }
}

// POST /api/admin/profile/avatar – must be first so it always matches
router.post('/profile/avatar', auth, adminAuth, (req, res, next) => {
  avatarUpload.single('avatar')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ message: err.message || 'File upload failed' });
    }
    next();
  });
}, saveAdminProfileAvatar);

// Handle OPTIONS requests for CORS preflight (must be before auth middleware)
router.options('*', (req, res) => {
  const origin = req.headers.origin;
  const allowedOrigins = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'https://captaincary-frontend-2.onrender.com',
    'https://captaincary-frontend-3.onrender.com',
    'https://captaincary-frontend.onrender.com'
  ];

  if (origin && allowedOrigins.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
  } else {
    res.header('Access-Control-Allow-Origin', '*');
  }

  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Cache-Control, Accept');
  res.header('Access-Control-Allow-Credentials', 'true');
  res.header('Access-Control-Max-Age', '86400'); // 24 hours
  res.sendStatus(204); // No Content for OPTIONS
});

// Get countries list (public endpoint - static data)
router.get('/countries', async (req, res) => {
  try {
    console.log('[COUNTRIES] Request received for /admin/countries');
    const countries = [
      'Afghanistan', 'Albania', 'Algeria', 'Andorra', 'Angola', 'Antigua and Barbuda', 'Argentina', 'Armenia',
      'Australia', 'Austria', 'Azerbaijan', 'Bahamas', 'Bahrain', 'Bangladesh', 'Barbados', 'Belarus', 'Belgium',
      'Belize', 'Benin', 'Bhutan', 'Bolivia', 'Bosnia and Herzegovina', 'Botswana', 'Brazil', 'Brunei', 'Bulgaria',
      'Burkina Faso', 'Burundi', 'Cambodia', 'Cameroon', 'Canada', 'Cape Verde', 'Central African Republic', 'Chad',
      'Chile', 'China', 'Colombia', 'Comoros', 'Congo', 'Costa Rica', 'Croatia', 'Cuba', 'Cyprus', 'Czech Republic',
      'Denmark', 'Djibouti', 'Dominica', 'Dominican Republic', 'Ecuador', 'Egypt', 'El Salvador', 'Equatorial Guinea',
      'Eritrea', 'Estonia', 'Ethiopia', 'Fiji', 'Finland', 'France', 'Gabon', 'Gambia', 'Georgia', 'Germany', 'Ghana',
      'Greece', 'Grenada', 'Guatemala', 'Guinea', 'Guinea-Bissau', 'Guyana', 'Haiti', 'Honduras', 'Hungary', 'Iceland',
      'India', 'Indonesia', 'Iran', 'Iraq', 'Ireland', 'Israel', 'Italy', 'Jamaica', 'Japan', 'Jordan', 'Kazakhstan',
      'Kenya', 'Kiribati', 'Kuwait', 'Kyrgyzstan', 'Laos', 'Latvia', 'Lebanon', 'Lesotho', 'Liberia', 'Libya',
      'Liechtenstein', 'Lithuania', 'Luxembourg', 'Madagascar', 'Malawi', 'Malaysia', 'Maldives', 'Mali', 'Malta',
      'Marshall Islands', 'Mauritania', 'Mauritius', 'Mexico', 'Micronesia', 'Moldova', 'Monaco', 'Mongolia',
      'Montenegro', 'Morocco', 'Mozambique', 'Myanmar', 'Namibia', 'Nauru', 'Nepal', 'Netherlands', 'New Zealand',
      'Nicaragua', 'Niger', 'Nigeria', 'North Korea', 'North Macedonia', 'Norway', 'Oman', 'Pakistan', 'Palau',
      'Palestine', 'Panama', 'Papua New Guinea', 'Paraguay', 'Peru', 'Philippines', 'Poland', 'Portugal', 'Qatar',
      'Romania', 'Russia', 'Rwanda', 'Saint Kitts and Nevis', 'Saint Lucia', 'Saint Vincent and the Grenadines',
      'Samoa', 'San Marino', 'Sao Tome and Principe', 'Saudi Arabia', 'Senegal', 'Serbia', 'Seychelles', 'Sierra Leone',
      'Singapore', 'Slovakia', 'Slovenia', 'Solomon Islands', 'Somalia', 'South Africa', 'South Korea', 'South Sudan',
      'Spain', 'Sri Lanka', 'Sudan', 'Suriname', 'Sweden', 'Switzerland', 'Syria', 'Taiwan', 'Tajikistan', 'Tanzania',
      'Thailand', 'Timor-Leste', 'Togo', 'Tonga', 'Trinidad and Tobago', 'Tunisia', 'Turkey', 'Turkmenistan', 'Tuvalu',
      'Uganda', 'Ukraine', 'United Arab Emirates', 'United Kingdom', 'United States', 'Uruguay', 'Uzbekistan', 'Vanuatu',
      'Vatican City', 'Venezuela', 'Vietnam', 'Yemen', 'Zambia', 'Zimbabwe'
    ];
    console.log('[COUNTRIES] Returning', countries.length, 'countries');
    res.json({ countries });
  } catch (error) {
    console.error('[COUNTRIES] Get countries error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// All routes below require admin authentication
router.use(auth, adminAuth);

// Upload profile avatar - saves to S3 and updates Admin.profileImageUrl
router.post('/profile/avatar', avatarUpload.single('avatar'), saveAdminProfileAvatar);

router.post('/profile/banner', avatarUpload.single('banner'), saveAdminProfileBanner);

router.post('/profile/banner-predefined', async (req, res) => {
  try {
    const { bannerUrl } = req.body;

    if (!bannerUrl) {
      return res.status(400).json({ message: 'Banner URL is required' });
    }

    const result = await replaceUserProfileBannerWithUrl({
      Model: Admin,
      userId: req.user._id,
      bannerUrl,
    });

    res.json({
      message: 'Profile banner updated successfully',
      ...result,
    });
  } catch (error) {
    console.error('Update admin predefined banner error:', error);
    res.status(500).json({ message: 'Failed to update banner' });
  }
});

// Get dashboard overview
router.get('/dashboard', async (req, res) => {
  try {
    // First, get all onboarded crew IDs from ClientRequest
    const onboardedCrewIds = await ClientRequest.find({
      status: 'onboarded'
    }).select('crew').lean().maxTimeMS(5000);

    const onboardedIds = onboardedCrewIds
      .map(r => r.crew)
      .filter(id => id != null && mongoose.Types.ObjectId.isValid(id))
      .map(id => new mongoose.Types.ObjectId(id));

    const uniqueOnboardedIds = [...new Set(onboardedIds.map(id => id.toString()))]
      .map(id => new mongoose.Types.ObjectId(id));

    console.log(`[DASHBOARD] Found ${uniqueOnboardedIds.length} onboarded crew to exclude from counts`);

    const crewStats = await Crew.aggregate([
      {
        // Exclude client-created crew from admin dashboard counts
        $match: {
          clientCreated: { $ne: true },
          // Exclude onboarded crew from all counts
          _id: { $nin: uniqueOnboardedIds }
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          pending: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
          approved: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
          rejected: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } },
          missingDocs: { $sum: { $cond: [{ $eq: ['$status', 'missing_docs'] }, 1, 0] } },
          urgent: { $sum: { $cond: ['$priority', 1, 0] } },
          approvedForClients: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'approved'] }, { $eq: ['$approvedForClients', true] }] }, 1, 0] } }
        }
      }
    ]);

    // Log for debugging
    console.log(`[DEBUG] Admin dashboard - Total crew: ${crewStats[0]?.total || 0}`);
    console.log(`[DEBUG] Admin dashboard - Approved crew: ${crewStats[0]?.approved || 0}`);
    console.log(`[DEBUG] Admin dashboard - Approved for clients: ${crewStats[0]?.approvedForClients || 0}`);

    // Use aggregation pipeline to support allowDiskUse for large sorts
    // Exclude client-created crew from recent crew list
    const recentCrew = await Crew.aggregate([
      {
        $match: {
          clientCreated: { $ne: true }
        }
      },
      {
        $project: {
          fullName: 1,
          rank: 1,
          nationality: 1,
          status: 1,
          submittedAt: 1
        }
      },
      {
        $sort: { submittedAt: -1 }
      },
      {
        $limit: 5
      }
    ], { allowDiskUse: true });

    // Get urgent crew (available within next 7 days)
    const sevenDaysFromNow = new Date();
    sevenDaysFromNow.setDate(sevenDaysFromNow.getDate() + 7);

    // Use aggregation pipeline to support allowDiskUse for large sorts
    // Exclude client-created crew from urgent crew list
    const urgentCrew = await Crew.aggregate([
      {
        $match: {
          clientCreated: { $ne: true },
          availabilityDate: {
            $gte: new Date(),
            $lte: sevenDaysFromNow
          }
        }
      },
      {
        $project: {
          fullName: 1,
          rank: 1,
          nationality: 1,
          availabilityDate: 1,
          priority: 1,
          status: 1
        }
      },
      {
        $sort: { availabilityDate: 1 }
      }
    ], { allowDiskUse: true });

    const clientStats = await Client.aggregate([
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          active: { $sum: { $cond: ['$isActive', 1, 0] } }
        }
      }
    ]);

    const pendingRequests = await ClientRequest.find({ status: 'pending' })
      .populate('client', 'companyName contactPerson')
      .populate('crew', 'fullName rank nationality')
      .sort({ requestedAt: -1 })
      .limit(10);


    const finalCrewStats = crewStats[0] || { total: 0, pending: 0, approved: 0, rejected: 0, missingDocs: 0, urgent: 0, approvedForClients: 0 };

    res.json({
      crewStats: finalCrewStats,
      clientStats: clientStats[0] || { total: 0, active: 0 },
      recentCrew,
      pendingRequests,
      urgentCrew
    });
  } catch (error) {
    console.error('Dashboard error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get crew status counts
router.get('/crew/status-counts', async (req, res) => {
  try {
    // Get all onboarded crew IDs from ClientRequest
    const onboardedCrewIds = await ClientRequest.find({
      status: 'onboarded'
    }).select('crew').lean().maxTimeMS(5000);

    const onboardedIds = onboardedCrewIds
      .map(r => r.crew)
      .filter(id => id != null && mongoose.Types.ObjectId.isValid(id))
      .map(id => new mongoose.Types.ObjectId(id));

    const uniqueOnboardedIds = [...new Set(onboardedIds.map(id => id.toString()))]
      .map(id => new mongoose.Types.ObjectId(id));

    const statusCounts = await Crew.aggregate([
      {
        // Exclude client-created crew from status counts
        // Also exclude onboarded crew (they shouldn't appear in pending/approved counts)
        $match: {
          clientCreated: { $ne: true },
          _id: { $nin: uniqueOnboardedIds }
        }
      },
      {
        $group: {
          _id: null,
          pending: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
          approved: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
          rejected: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } },
          missingDocs: { $sum: { $cond: [{ $eq: ['$status', 'missing_docs'] }, 1, 0] } },
          priority: { $sum: { $cond: [{ $eq: ['$priority', 'high'] }, 1, 0] } }
        }
      }
    ]);

    res.json(statusCounts[0] || { pending: 0, approved: 0, rejected: 0, missingDocs: 0, priority: 0 });
  } catch (error) {
    console.error('Status counts error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all crew (requires crewView permission)
router.get('/crew', checkPermission('crewView'), async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      status,
      rank,
      nationality,
      search,
      submissionDateFrom,
      submissionDateTo,
      vesselExperience,
      visaAvailability,
      priority,
      tags,
      hasVisa,
      assignedClients,
      sortBy = 'submittedAt',
      sortOrder = 'desc'
    } = req.query;

    // Convert page and limit to numbers
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 10;

    const query = {};

    // Exclude client-created crew from admin panel (they only show in client's My Fleet)
    query.clientCreated = { $ne: true };

    if (status) query.status = status;
    if (rank) query.rank = rank;
    if (nationality) query.nationality = { $regex: nationality, $options: 'i' };
    if (vesselExperience) query.preferredVesselType = vesselExperience;
    if (priority) {
      if (priority === 'true') query.priority = true;
      else if (priority === 'false') query.priority = false;
      else if (priority === 'urgent') query.priority = true;
    }
    if (tags) {
      if (tags === 'untagged') query.tags = { $exists: false, $size: 0 };
      else query.tags = { $in: [tags] };
    }
    if (assignedClients) {
      if (assignedClients === 'assigned') query.clientShortlists = { $exists: true, $ne: [] };
      else if (assignedClients === 'unassigned') query.clientShortlists = { $exists: true, $size: 0 };
      else if (assignedClients === 'multiple') query.clientShortlists = { $exists: true, $size: { $gt: 1 } };
    }
    if (visaAvailability) {
      if (visaAvailability === 'yes') query['documents.visa'] = { $exists: true };
      else if (visaAvailability === 'no') query['documents.visa'] = { $exists: false };
    }
    if (hasVisa) {
      const now = new Date();
      if (hasVisa === 'immediate') {
        query.availabilityDate = { $lte: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000) };
      } else if (hasVisa === 'short') {
        query.availabilityDate = {
          $lte: new Date(now.getTime() + 4 * 7 * 24 * 60 * 60 * 1000),
          $gte: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
        };
      } else if (hasVisa === 'medium') {
        query.availabilityDate = {
          $lte: new Date(now.getTime() + 3 * 30 * 24 * 60 * 60 * 1000),
          $gte: new Date(now.getTime() + 4 * 7 * 24 * 60 * 60 * 1000)
        };
      } else if (hasVisa === 'long') {
        query.availabilityDate = { $gte: new Date(now.getTime() + 3 * 30 * 24 * 60 * 60 * 1000) };
      }
    }
    if (submissionDateFrom || submissionDateTo) {
      query.submittedAt = {};
      if (submissionDateFrom) query.submittedAt.$gte = new Date(submissionDateFrom);
      if (submissionDateTo) query.submittedAt.$lte = new Date(submissionDateTo);
    }
    if (search) {
      query.$or = [
        { fullName: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } },
        { preferredVesselType: { $regex: search, $options: 'i' } },
        { vesselType: { $regex: search, $options: 'i' } }
      ];
    }

    const sortOptions = {};
    sortOptions[sortBy] = sortOrder === 'desc' ? -1 : 1;

    // Exclude crew members who have ANY approved status in client requests
    // These crew members should not appear in Crew Management table
    // Approved statuses: approved_to_view, approved, onboarded, hired, contract_requested, contract_uploaded, interview_scheduled
    try {
      const approvedStatuses = [

        'approved_to_view',
        'approved',
        'onboarded',
        'hired',
        'contract_requested',
        'contract_uploaded',
        'interview_scheduled'
      ];

      const approvedRequests = await ClientRequest.find({
        status: { $in: approvedStatuses }
      }).select('crew').lean().maxTimeMS(5000);

      const approvedCrewIds = approvedRequests
        .map(r => r.crew)
        .filter(id => id != null && mongoose.Types.ObjectId.isValid(id))
        .map(id => new mongoose.Types.ObjectId(id));

      // Remove duplicates
      const uniqueApprovedCrewIds = [...new Set(approvedCrewIds.map(id => id.toString()))]
        .map(id => new mongoose.Types.ObjectId(id));

      if (uniqueApprovedCrewIds.length > 0) {
        // Exclude these crew IDs from the query
        if (query._id) {
          // If _id filter already exists, combine with $nin
          if (query._id.$nin) {
            query._id.$nin = [...query._id.$nin, ...uniqueApprovedCrewIds];
          } else {
            query._id = { ...query._id, $nin: uniqueApprovedCrewIds };
          }
        } else {
          query._id = { $nin: uniqueApprovedCrewIds };
        }
        console.log(`[FILTER] Excluding ${uniqueApprovedCrewIds.length} crew with approved client requests from Crew Management`);
        console.log(`[FILTER] Approved statuses filtered: ${approvedStatuses.join(', ')}`);
      }
    } catch (filterError) {
      console.error('[FILTER] Error filtering approved crew:', filterError);
      // Continue without filter if there's an error - don't break the query
    }

    // Fetch crews with populate - handle errors gracefully
    // Use aggregation pipeline to support allowDiskUse option
    let crews = [];

    // First, verify data exists with a simple count
    const testCount = await Crew.countDocuments(query);
    console.log(`🔍 Query test count: ${testCount} crews match the query`);

    try {
      // Get actual collection names from models
      const clientCollectionName = Client.collection.name; // 'clients'

      console.log('🔍 Starting aggregation with query:', JSON.stringify(query, null, 2));
      console.log('🔍 Sort options:', JSON.stringify(sortOptions));
      console.log('🔍 Pagination:', { page: pageNum, limit: limitNum });
      console.log('🔍 Client collection name:', clientCollectionName);

      // Since we have only 14 records, fetch all without sort, then sort in memory
      // This avoids the memory limit issue with MongoDB sort
      console.log('🔄 Fetching all crews without sort (will sort in memory)...');

      // Fetch all matching crews without sort (to avoid memory limit)
      const allCrews = await Crew.find(query)
        .select('-documents') // Exclude documents
        .lean();

      console.log(`📊 Fetched ${allCrews.length} crews, sorting in memory...`);

      // Sort in memory
      const sortKey = Object.keys(sortOptions)[0];
      const sortDirection = sortOptions[sortKey];
      allCrews.sort((a, b) => {
        let aVal = a[sortKey];
        let bVal = b[sortKey];

        // Handle Date objects
        if (aVal instanceof Date) aVal = aVal.getTime();
        if (bVal instanceof Date) bVal = bVal.getTime();

        // Handle null/undefined
        if (aVal == null) return 1;
        if (bVal == null) return -1;

        if (aVal < bVal) return sortDirection === 1 ? -1 : 1;
        if (aVal > bVal) return sortDirection === 1 ? 1 : -1;
        return 0;
      });

      // Apply pagination in memory
      const startIndex = (pageNum - 1) * limitNum;
      const endIndex = startIndex + limitNum;
      crews = allCrews.slice(startIndex, endIndex);

      console.log(`✅ Sorted and paginated: showing ${crews.length} crews (page ${pageNum} of ${Math.ceil(allCrews.length / limitNum)})`);

      // Now try to populate clientShortlists manually if we got results
      if (crews.length > 0 && clientCollectionName) {
        try {
          console.log('🔄 Populating clientShortlists...');
          for (let crew of crews) {
            if (crew.clientShortlists && Array.isArray(crew.clientShortlists) && crew.clientShortlists.length > 0) {
              const clientIds = crew.clientShortlists.filter(id => mongoose.Types.ObjectId.isValid(id));
              if (clientIds.length > 0) {
                const clients = await Client.find({
                  _id: { $in: clientIds },
                  isActive: { $ne: false }
                }).select('companyName contactPerson').lean();
                crew.clientShortlists = clients;
              } else {
                crew.clientShortlists = [];
              }
            } else {
              crew.clientShortlists = [];
            }
          }
          console.log('✅ ClientShortlists populated successfully');
        } catch (populateError) {
          console.warn('⚠️ Error populating clientShortlists, continuing without:', populateError.message);
          crews.forEach(crew => {
            crew.clientShortlists = [];
          });
        }
      }

      if (crews.length > 0) {
        console.log('📋 First crew sample:', {
          id: crews[0]._id,
          name: crews[0].fullName,
          rank: crews[0].rank,
          clientShortlistsCount: crews[0].clientShortlists?.length || 0
        });
      }
    } catch (aggregateError) {
      console.error('❌ Error in aggregation:', aggregateError.message);
      console.error('Aggregate error code:', aggregateError.code);
      console.error('Aggregate error name:', aggregateError.name);
      console.error('Aggregate error stack:', aggregateError.stack);
      crews = [];
    }

    // Ensure crews is always an array
    if (!Array.isArray(crews)) {
      console.warn('⚠️ Crews is not an array, converting to array');
      crews = [];
    }

    // Clean up null values from populate (deleted clients)
    if (crews && Array.isArray(crews)) {
      crews.forEach(crew => {
        if (crew.clientShortlists && Array.isArray(crew.clientShortlists)) {
          crew.clientShortlists = crew.clientShortlists.filter(client => client !== null && client !== undefined);
        } else if (!crew.clientShortlists) {
          crew.clientShortlists = [];
        }
      });
    }

    const total = await Crew.countDocuments(query);

    console.log('📤 Sending response:', {
      crewsCount: crews.length,
      total,
      totalPages: Math.ceil(total / limitNum),
      currentPage: pageNum
    });

    res.json({
      crews: crews || [], // Ensure it's always an array
      totalPages: Math.ceil(total / limitNum),
      currentPage: pageNum,
      total
    });
  } catch (error) {
    console.error('Get crews error:', error);
    console.error('Error stack:', error.stack);
    res.status(500).json({
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Get all clients (requires clientView permission)
// Get all clients
router.get('/clients', checkPermission('clientView'), async (req, res) => {
  try {
    const { page = 1, limit = 10, search } = req.query;

    const query = {};
    if (search) {
      query.$or = [
        { companyName: { $regex: search, $options: 'i' } },
        { contactPerson: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } }
      ];
    }

    const clients = await Client.find(query)
      .select('-password')
      .limit(limit * 1)
      .skip((page - 1) * limit)
      .sort({ createdAt: -1 });

    const total = await Client.countDocuments(query);

    res.json({
      clients,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      total
    });
  } catch (error) {
    console.error('Get clients error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Export all clients as Excel with staff, fleets, and vessels (requires clientView permission)
router.get('/clients/export/excel', checkPermission('clientView'), async (req, res) => {
  try {
    console.log('[EXPORT CLIENTS] Starting comprehensive Excel export...');

    // Fetch all clients without pagination
    const clients = await Client.find({})
      .select('-password')
      .sort({ createdAt: -1 })
      .lean();

    console.log(`[EXPORT CLIENTS] Fetched ${clients.length} clients`);

    // Fetch all staff for all clients
    const allStaff = await Staff.find({})
      .select('-password')
      .populate('client', 'companyName')
      .sort({ createdAt: -1 })
      .lean();

    console.log(`[EXPORT CLIENTS] Fetched ${allStaff.length} staff members`);

    // Fetch all fleets for all clients
    const allFleets = await Fleet.find({})
      .populate('client', 'companyName')
      .sort({ createdAt: -1 })
      .lean();

    console.log(`[EXPORT CLIENTS] Fetched ${allFleets.length} fleets`);

    // Fetch all vessels for all fleets
    const allVessels = await Vessel.find({})
      .populate('client', 'companyName')
      .populate('fleet', 'country')
      .sort({ createdAt: -1 })
      .lean();

    console.log(`[EXPORT CLIENTS] Fetched ${allVessels.length} vessels`);

    // Fetch all client requests
    const allRequests = await ClientRequest.find({})
      .populate('client', 'companyName')
      .populate('crew', 'fullName')
      .populate('assignedVessel', 'name')
      .sort({ requestedAt: -1 })
      .lean();

    console.log(`[EXPORT CLIENTS] Fetched ${allRequests.length} requests`);

    // Helper function to format dates
    const formatDate = (date) => {
      if (!date) return '';
      return new Date(date).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    };

    // Prepare Clients data
    const clientsData = clients.length > 0 ? clients.map(client => ({
      'Company Name': client.companyName || '',
      'Contact Person': client.contactPerson || '',
      'Email': client.email || '',
      'Phone': client.phone || '',
      'Address': client.address || '',
      'Industry': client.industry || '',
      'Status': client.isActive ? 'Active' : 'Inactive',
      'Created At': formatDate(client.createdAt),
      'Updated At': formatDate(client.updatedAt)
    })) : [];

    // Prepare Staff data
    const staffData = allStaff.length > 0 ? allStaff.map(staff => ({
      'Client Company': staff.client?.companyName || 'N/A',
      'Full Name': staff.fullName || '',
      'Email': staff.email || '',
      'Phone': staff.phone || '',
      'Designation': staff.designation || '',
      'Department': staff.department || '',
      'Status': staff.isActive ? 'Active' : 'Inactive',
      'Last Login': formatDate(staff.lastLogin),
      'Created At': formatDate(staff.createdAt),
      'Updated At': formatDate(staff.updatedAt)
    })) : [];

    // Prepare Fleets data
    const fleetsData = allFleets.length > 0 ? allFleets.map(fleet => ({
      'Client Company': fleet.client?.companyName || 'N/A',
      'Fleet Country': fleet.country || '',
      'Status': fleet.isActive ? 'Active' : 'Inactive',
      'Created At': formatDate(fleet.createdAt),
      'Updated At': formatDate(fleet.updatedAt)
    })) : [];

    // Prepare Vessels data
    const vesselsData = allVessels.length > 0 ? allVessels.map(vessel => ({
      'Client Company': vessel.client?.companyName || 'N/A',
      'Fleet Country': vessel.fleet?.country || 'N/A',
      'Vessel Name': vessel.name || '',
      'MMSI': vessel.mmsi || '',
      'IMO': vessel.imo || '',
      'Vessel Type': vessel.vesselType || '',
      'Status': vessel.status || '',
      'Created At': formatDate(vessel.createdAt),
      'Updated At': formatDate(vessel.updatedAt)
    })) : [];

    // Prepare Requests data
    const requestsData = allRequests.length > 0 ? allRequests.map(request => ({
      'Client Company': request.client?.companyName || 'N/A',
      'Crew Name': request.crew?.fullName || 'N/A',
      'Request Type': request.requestType || '',
      'Status': request.status || '',
      'Urgency': request.urgency || 'normal',
      'Message': request.message || '',
      'Admin Response': request.adminResponse || '',
      'Requested At': formatDate(request.requestedAt),
      'Responded At': formatDate(request.respondedAt),
      'Interview Scheduled': request.interviewScheduled ? 'Yes' : 'No',
      'Interview Date': formatDate(request.interviewDate),
      'Meeting Platform': request.meetingPlatform || '',
      'Hired': request.status === 'hired' ? 'Yes' : 'No',
      'Contract Uploaded': request.contractDocument?.name ? 'Yes' : 'No',
      'Contract Document Name': request.contractDocument?.name || '',
      'Onboarded': request.status === 'onboarded' ? 'Yes' : 'No',
      'Onboarded At': formatDate(request.onboardedAt),
      'Assigned Vessel': request.assignedVesselName || request.assignedVessel?.name || '',
      'Joining Date': formatDate(request.joiningDate),
      'Joining Port': request.joiningPort || '',
      'Joining Location': request.joiningLocation || ''
    })) : [];

    // Log data counts for debugging
    console.log(`[EXPORT CLIENTS] Data counts - Clients: ${clientsData.length}, Staff: ${staffData.length}, Fleets: ${fleetsData.length}, Vessels: ${vesselsData.length}, Requests: ${requestsData.length}`);

    // Log sample data from each sheet to verify structure
    if (staffData.length > 0) {
      console.log(`[EXPORT CLIENTS] Sample Staff data (first row):`, JSON.stringify(staffData[0], null, 2));
    }
    if (fleetsData.length > 0) {
      console.log(`[EXPORT CLIENTS] Sample Fleets data (first row):`, JSON.stringify(fleetsData[0], null, 2));
    }
    if (vesselsData.length > 0) {
      console.log(`[EXPORT CLIENTS] Sample Vessels data (first row):`, JSON.stringify(vesselsData[0], null, 2));
    }
    if (requestsData.length > 0) {
      console.log(`[EXPORT CLIENTS] Sample Requests data (first row):`, JSON.stringify(requestsData[0], null, 2));
    }

    // Create Excel workbook with multiple sheets
    const workbook = XLSX.utils.book_new();

    // Helper function to add sheet (always add, even if empty)
    const addSheet = (data, sheetName, headers) => {
      try {
        let worksheet;
        if (data && data.length > 0) {
          // Create worksheet from data (this automatically includes headers from object keys)
          worksheet = XLSX.utils.json_to_sheet(data);
          console.log(`[EXPORT CLIENTS] Created ${sheetName} worksheet from ${data.length} rows`);
        } else {
          // Create empty sheet with headers only
          const headerRow = headers.reduce((acc, header) => {
            acc[header] = header;
            return acc;
          }, {});
          worksheet = XLSX.utils.json_to_sheet([headerRow]);
          console.log(`[EXPORT CLIENTS] Created empty ${sheetName} worksheet with headers only`);
        }

        // Verify worksheet was created
        if (!worksheet) {
          throw new Error(`Failed to create worksheet for ${sheetName}`);
        }

        // Add worksheet to workbook
        XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);

        // Verify it was added
        if (!workbook.Sheets[sheetName]) {
          throw new Error(`Failed to add ${sheetName} sheet to workbook`);
        }

        const range = worksheet['!ref'] ? XLSX.utils.decode_range(worksheet['!ref']) : null;
        const rowCount = range ? range.e.r + 1 : 0;
        const colCount = range ? range.e.c + 1 : 0;
        console.log(`[EXPORT CLIENTS] Successfully added ${sheetName} sheet: ${rowCount} rows x ${colCount} cols`);
      } catch (error) {
        console.error(`[EXPORT CLIENTS] Error adding ${sheetName} sheet:`, error);
        // Create a minimal sheet with just headers as fallback
        const headerRow = headers.reduce((acc, header) => {
          acc[header] = header;
          return acc;
        }, {});
        const fallbackWorksheet = XLSX.utils.json_to_sheet([headerRow]);
        XLSX.utils.book_append_sheet(workbook, fallbackWorksheet, sheetName);
        console.log(`[EXPORT CLIENTS] Added fallback ${sheetName} sheet with headers only`);
      }
    };

    // Add Clients sheet
    addSheet(clientsData, 'Clients', [
      'Company Name', 'Contact Person', 'Email', 'Phone', 'Address',
      'Industry', 'Status', 'Created At', 'Updated At'
    ]);

    // Add Staff sheet
    addSheet(staffData, 'Staff', [
      'Client Company', 'Full Name', 'Email', 'Phone', 'Designation',
      'Department', 'Status', 'Last Login', 'Created At', 'Updated At'
    ]);

    // Add Fleets sheet
    addSheet(fleetsData, 'Fleets', [
      'Client Company', 'Fleet Country', 'Status', 'Created At', 'Updated At'
    ]);

    // Add Vessels sheet
    addSheet(vesselsData, 'Vessels', [
      'Client Company', 'Fleet Country', 'Vessel Name', 'MMSI', 'IMO',
      'Vessel Type', 'Status', 'Created At', 'Updated At'
    ]);

    // Add Requests sheet
    addSheet(requestsData, 'Requests', [
      'Client Company', 'Crew Name', 'Request Type', 'Status', 'Urgency',
      'Message', 'Admin Response', 'Requested At', 'Responded At',
      'Interview Scheduled', 'Interview Date', 'Meeting Platform', 'Hired',
      'Contract Uploaded', 'Contract Document Name', 'Onboarded', 'Onboarded At',
      'Assigned Vessel', 'Joining Date', 'Joining Port', 'Joining Location'
    ]);

    // Verify workbook structure before writing
    const expectedSheets = ['Clients', 'Staff', 'Fleets', 'Vessels', 'Requests'];
    console.log(`[EXPORT CLIENTS] Workbook structure verification:`);
    console.log(`[EXPORT CLIENTS] - Total sheets: ${workbook.SheetNames.length}`);
    console.log(`[EXPORT CLIENTS] - Sheet names: ${workbook.SheetNames.join(', ')}`);

    // Verify all expected sheets exist
    expectedSheets.forEach(sheetName => {
      if (!workbook.SheetNames.includes(sheetName)) {
        console.error(`[EXPORT CLIENTS] ERROR: Missing sheet "${sheetName}"!`);
      }
      if (!workbook.Sheets[sheetName]) {
        console.error(`[EXPORT CLIENTS] ERROR: Sheet "${sheetName}" not found in workbook.Sheets!`);
      }
    });

    workbook.SheetNames.forEach((sheetName, index) => {
      const sheet = workbook.Sheets[sheetName];
      if (sheet && sheet['!ref']) {
        const range = XLSX.utils.decode_range(sheet['!ref']);
        const rows = range.e.r + 1;
        const cols = range.e.c + 1;

        // Count actual cells with data
        let cellCount = 0;
        for (const cellAddress in sheet) {
          if (cellAddress.startsWith('!')) continue; // Skip metadata
          cellCount++;
        }

        console.log(`[EXPORT CLIENTS] - Sheet "${sheetName}": ${rows} rows x ${cols} cols, range: ${sheet['!ref']}, cells with data: ${cellCount}`);

        // Log first few cells to verify data exists
        if (cellCount > 0) {
          const sampleCells = Object.keys(sheet).filter(k => !k.startsWith('!')).slice(0, 3);
          console.log(`[EXPORT CLIENTS]   Sample cells: ${sampleCells.join(', ')}`);
          sampleCells.forEach(cell => {
            console.log(`[EXPORT CLIENTS]   ${cell}: ${JSON.stringify(sheet[cell].v)}`);
          });
        }
      } else {
        console.log(`[EXPORT CLIENTS] - Sheet "${sheetName}": No data or invalid range`);
      }
    });

    // Ensure all sheets are in the workbook
    if (workbook.SheetNames.length !== expectedSheets.length) {
      console.error(`[EXPORT CLIENTS] WARNING: Expected ${expectedSheets.length} sheets but found ${workbook.SheetNames.length}`);
    }

    // Generate Excel buffer with explicit options
    const writeOptions = {
      type: 'buffer',
      bookType: 'xlsx',
      bookSST: false,
      cellStyles: false
    };
    const buffer = XLSX.write(workbook, writeOptions);
    console.log(`[EXPORT CLIENTS] Excel buffer generated, size: ${buffer.length} bytes`);

    // Set headers for Excel download with cache control
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    const timestamp = Date.now();
    const filename = `complete_data_export_${new Date().toISOString().split('T')[0]}_${timestamp}.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    res.send(buffer);
    console.log(`[EXPORT CLIENTS] Excel sent successfully, size: ${buffer.length} bytes`);
    console.log(`[EXPORT CLIENTS] Final summary - Sheets: Clients (${clientsData.length}), Staff (${staffData.length}), Fleets (${fleetsData.length}), Vessels (${vesselsData.length}), Requests (${requestsData.length})`);
  } catch (error) {
    console.error('[EXPORT CLIENTS] Error:', error);
    if (!res.headersSent) {
      res.status(500).json({ message: 'Server error' });
    }
  }
});

// Create new client (requires clientCreate permission)
router.post('/clients', checkPermission('clientCreate'), [
  body('companyName').notEmpty().trim().withMessage('Company name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  body('contactPerson').notEmpty().trim().withMessage('Contact person is required'),
  body('phone').notEmpty().trim().withMessage('Phone number is required'),
  body('address').notEmpty().trim().withMessage('Address is required'),
  body('industry').notEmpty().trim().withMessage('Industry is required')
], async (req, res) => {
  try {
    console.log('POST /admin/clients - Request received');
    console.log('Request body:', req.body);
    console.log('Request headers:', req.headers);

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      console.log('Validation errors:', errors.array());
      return res.status(400).json({
        message: 'Validation failed',
        errors: errors.array()
      });
    }

    const { companyName, email, password, contactPerson, phone, address, industry } = req.body;

    // Check if client already exists
    const existingClient = await Client.findOne({ email });
    if (existingClient) {
      console.log('Client already exists with email:', email);
      return res.status(400).json({ message: 'Client already exists with this email' });
    }

    console.log('Creating new client...');
    const client = new Client({
      companyName,
      email,
      password,
      contactPerson,
      phone,
      address,
      industry
    });

    await client.save();
    console.log('Client created successfully:', client._id);

    res.status(201).json({
      message: 'Client created successfully',
      client: {
        id: client._id,
        companyName: client.companyName,
        email: client.email,
        contactPerson: client.contactPerson,
        phone: client.phone,
        address: client.address,
        industry: client.industry
      }
    });
  } catch (error) {
    console.error('Create client error:', error);
    console.error('Error stack:', error.stack);
    res.status(500).json({
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// Get client by ID
router.get('/clients/:id', async (req, res) => {
  try {
    const client = await Client.findById(req.params.id).select('-password');
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }
    res.json(client);
  } catch (error) {
    console.error('Get client error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update client details (requires clientEdit permission)
router.put('/clients/:id', checkPermission('clientEdit'), [
  body('companyName').optional().notEmpty().trim().withMessage('Company name cannot be empty'),
  body('email').optional().isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').optional().isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  body('contactPerson').optional().notEmpty().trim().withMessage('Contact person cannot be empty'),
  body('phone').optional().notEmpty().trim().withMessage('Phone number cannot be empty'),
  body('address').optional().isString().trim(),
  body('industry').optional().notEmpty().trim().withMessage('Industry cannot be empty')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        message: 'Validation failed',
        errors: errors.array()
      });
    }

    const { companyName, email, password, contactPerson, phone, address, industry } = req.body;
    const clientId = req.params.id;

    // Check if client exists
    const client = await Client.findById(clientId);
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    // Check if email is being changed and if it already exists
    if (email && email !== client.email) {
      const existingClient = await Client.findOne({ email, _id: { $ne: clientId } });
      if (existingClient) {
        return res.status(400).json({ message: 'Email already exists for another client' });
      }
      client.email = email;
    }

    // Update fields
    if (companyName !== undefined) client.companyName = companyName;
    if (contactPerson !== undefined) client.contactPerson = contactPerson;
    if (phone !== undefined) client.phone = phone;
    if (address !== undefined) client.address = address;
    if (industry !== undefined) client.industry = industry;
    if (password) client.password = password; // Password will be hashed by pre-save hook

    await client.save();

    // Remove password from response
    const clientResponse = client.toObject();
    delete clientResponse.password;

    res.json({
      message: 'Client updated successfully',
      client: clientResponse
    });
  } catch (error) {
    console.error('Update client error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update client assignment permissions (requires clientEdit permission)
router.put('/clients/:id/assignment-permissions', checkPermission('clientEdit'), [
  body('assignmentView').optional().isBoolean().withMessage('assignmentView must be a boolean'),
  body('assignmentCreate').optional().isBoolean().withMessage('assignmentCreate must be a boolean'),
  body('assignmentEdit').optional().isBoolean().withMessage('assignmentEdit must be a boolean'),
  body('assignmentExport').optional().isBoolean().withMessage('assignmentExport must be a boolean')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        message: 'Validation failed',
        errors: errors.array()
      });
    }

    const clientId = req.params.id;
    const { assignmentView, assignmentCreate, assignmentEdit, assignmentExport } = req.body;

    // Check if client exists
    const client = await Client.findById(clientId);
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    // Initialize permissions object if it doesn't exist
    if (!client.permissions) {
      client.permissions = {};
    }

    // Update assignment permissions
    if (assignmentView !== undefined) {
      client.permissions.assignmentView = assignmentView;
    }
    if (assignmentCreate !== undefined) {
      client.permissions.assignmentCreate = assignmentCreate;
    }
    if (assignmentEdit !== undefined) {
      client.permissions.assignmentEdit = assignmentEdit;
    }
    if (assignmentExport !== undefined) {
      client.permissions.assignmentExport = assignmentExport;
    }

    // Mark permissions as modified to ensure save
    client.markModified('permissions');
    await client.save();

    // Remove password from response
    const clientResponse = client.toObject();
    delete clientResponse.password;

    console.log(`[AUDIT] Admin ${req.user._id} updated assignment permissions for client ${clientId}`);

    res.json({
      message: 'Assignment permissions updated successfully',
      client: clientResponse
    });
  } catch (error) {
    console.error('Update assignment permissions error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update client payroll permissions (requires clientEdit permission)
router.put('/clients/:id/payroll-permissions', checkPermission('clientEdit'), [
  body('payrollView').optional().isBoolean().withMessage('payrollView must be a boolean'),
  body('payrollManage').optional().isBoolean().withMessage('payrollManage must be a boolean'),
  body('payrollExport').optional().isBoolean().withMessage('payrollExport must be a boolean'),
  body('payslipView').optional().isBoolean().withMessage('payslipView must be a boolean')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        message: 'Validation failed',
        errors: errors.array()
      });
    }

    const clientId = req.params.id;
    const { payrollView, payrollManage, payrollExport, payslipView } = req.body;

    // Check if client exists
    const client = await Client.findById(clientId);
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    // Initialize permissions object if it doesn't exist
    if (!client.permissions) {
      client.permissions = {};
    }

    // Update payroll permissions
    if (payrollView !== undefined) {
      client.permissions.payrollView = payrollView;
    }
    if (payrollManage !== undefined) {
      client.permissions.payrollManage = payrollManage;
    }
    if (payrollExport !== undefined) {
      client.permissions.payrollExport = payrollExport;
    }
    if (payslipView !== undefined) {
      client.permissions.payslipView = payslipView;
    }

    // Mark permissions as modified to ensure save
    client.markModified('permissions');
    await client.save();

    // Remove password from response
    const clientResponse = client.toObject();
    delete clientResponse.password;

    console.log(`[AUDIT] Admin ${req.user._id} updated payroll permissions for client ${clientId}`, {
      payrollView,
      payrollManage,
      payrollExport,
      payslipView
    });

    res.json({
      message: 'Client payroll permissions updated successfully',
      client: clientResponse
    });
  } catch (error) {
    console.error('Update client payroll permissions error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Update client maintenance (MOMS & PMS) permissions (requires clientEdit permission)
router.put('/clients/:id/maintenance-permissions', checkPermission('clientEdit'), [
  body('maintenanceDashboardView').optional().isBoolean().withMessage('maintenanceDashboardView must be a boolean'),
  body('downloadReports').optional().isBoolean().withMessage('downloadReports must be a boolean')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        message: 'Validation failed',
        errors: errors.array()
      });
    }

    const clientId = req.params.id;
    const { maintenanceDashboardView, downloadReports } = req.body;

    const client = await Client.findById(clientId);
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    if (!client.permissions) {
      client.permissions = {};
    }

    if (maintenanceDashboardView !== undefined) {
      client.permissions.maintenanceDashboardView = maintenanceDashboardView;
    }
    if (downloadReports !== undefined) {
      client.permissions.downloadReports = downloadReports;
    }

    client.markModified('permissions');
    await client.save();

    const clientResponse = client.toObject();
    delete clientResponse.password;

    console.log(`[AUDIT] Admin ${req.user._id} updated maintenance permissions for client ${clientId}`);

    res.json({
      message: 'Client maintenance permissions updated successfully',
      client: clientResponse
    });
  } catch (error) {
    console.error('Update maintenance permissions error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete client (requires clientDelete permission)
router.delete('/clients/:id', checkPermission('clientDelete'), async (req, res) => {
  try {
    const clientId = req.params.id;

    // Check if client exists
    const client = await Client.findById(clientId);
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    // Check if client has any associated data (requests, staff, fleets, etc.)
    // You can add checks here if needed before deletion

    await Client.findByIdAndDelete(clientId);

    res.json({
      message: 'Client deleted successfully'
    });
  } catch (error) {
    console.error('Delete client error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});


// Delete crew member (Admin only)
router.delete('/crew/:crewId', checkPermission('crewDelete'), async (req, res) => {
  try {
    const { crewId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(crewId)) {
      return res.status(400).json({ message: 'Invalid crew ID' });
    }

    const crew = await Crew.findById(crewId);
    if (!crew) {
      return res.status(404).json({ message: 'Crew member not found' });
    }

    // Check for active crew assignments
    const activeAssignments = await CrewAssignment.countDocuments({
      crew: crewId,
      status: { $in: ['Active', 'Pending Joining'] }
    });

    if (activeAssignments > 0) {
      return res.status(400).json({
        message: `Cannot delete crew member. They have ${activeAssignments} active assignment(s). Please complete or cancel assignments first.`
      });
    }

    // Check for pending client requests
    const pendingRequests = await ClientRequest.countDocuments({
      crew: crewId,
      status: { $in: ['pending', 'approved_to_view', 'hold', 'interview_scheduled', 'hired', 'contract_uploaded'] }
    });

    if (pendingRequests > 0) {
      return res.status(400).json({
        message: `Cannot delete crew member. They have ${pendingRequests} pending request(s). Please resolve requests first.`
      });
    }

    // Delete related flight requests
    await CrewFlightRequest.deleteMany({ crewId: crewId });

    // Delete related client requests (completed/rejected ones)
    await ClientRequest.deleteMany({ crew: crewId });

    // Delete related crew assignments (completed ones)
    await CrewAssignment.deleteMany({ crew: crewId });

    // Remove from client shortlists
    await Client.updateMany(
      { shortlistedCrew: crewId },
      { $pull: { shortlistedCrew: crewId } }
    );

    // Delete the crew member
    await Crew.findByIdAndDelete(crewId);

    console.log(`[DELETE CREW] Crew member ${crewId} (${crew.fullName}) deleted successfully`);
    res.json({ message: 'Crew member deleted successfully' });
  } catch (error) {
    console.error('[DELETE CREW] Error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Remove crew from client shortlist
router.delete('/crew/:crewId/remove-client/:clientId', async (req, res) => {
  try {
    const { crewId, clientId } = req.params;

    const crew = await Crew.findById(crewId);
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    // Remove client from crew's shortlist
    crew.clientShortlists = crew.clientShortlists.filter(id => id.toString() !== clientId);
    await crew.save();

    res.json({
      message: 'Crew removed from client shortlist successfully',
      crew: crew
    });
  } catch (error) {
    console.error('Remove crew from client error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get crew assigned to specific client
router.get('/clients/:clientId/crew', async (req, res) => {
  try {
    const { clientId } = req.params;
    const { page = 1, limit = 10, status, rank, search } = req.query;

    const query = { clientShortlists: clientId };

    if (status) query.status = status;
    if (rank) query.rank = rank;
    if (search) {
      query.$or = [
        { fullName: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } }
      ];
    }

    // Use aggregation to support allowDiskUse for large sorts
    const crews = await Crew.aggregate([
      {
        $match: query
      },
      {
        $project: {
          documents: 0
        }
      },
      {
        $sort: { submittedAt: -1 }
      },
      {
        $skip: (page - 1) * limit
      },
      {
        $limit: limit * 1
      }
    ], { allowDiskUse: true });

    const total = await Crew.countDocuments(query);

    res.json({
      crews,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      total
    });
  } catch (error) {
    console.error('Get client crew error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Bulk assign crew to client
router.post('/crew/bulk-assign-client', checkPermission('crewEdit'), [
  body('crewIds').isArray().notEmpty(),
  body('clientId').notEmpty().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { crewIds, clientId } = req.body;

    const client = await Client.findById(clientId);
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    const results = await Promise.all(
      crewIds.map(async (crewId) => {
        try {
          const crew = await Crew.findById(crewId);
          if (!crew) {
            return { crewId, success: false, error: 'Crew not found' };
          }

          if (!crew.clientShortlists.includes(clientId)) {
            crew.clientShortlists.push(clientId);
            await crew.save();
          }

          return { crewId, success: true };
        } catch (error) {
          return { crewId, success: false, error: error.message };
        }
      })
    );

    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;

    res.json({
      message: `Bulk assignment completed: ${successful} successful, ${failed} failed`,
      results,
      summary: { successful, failed, total: crewIds.length }
    });
  } catch (error) {
    console.error('Bulk assign crew error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update individual crew status
router.patch('/crew/:id/status', checkPermission('crewEdit'), [
  body('status').isIn(['pending', 'approved', 'rejected', 'missing_docs']),
  body('priority').optional().isBoolean(),
  body('tags').optional().isArray(),
  body('internalComments').optional().isString(),
  body('adminNotes').optional().isString(),
  body('approvedForClients').optional().isBoolean()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { status, priority, tags, internalComments, adminNotes, approvedForClients } = req.body;

    const crew = await Crew.findById(req.params.id);
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    const updateData = { status };
    if (priority !== undefined) updateData.priority = priority;
    if (tags) updateData.tags = tags;
    if (internalComments !== undefined) updateData.internalComments = internalComments;
    if (adminNotes !== undefined) updateData.adminNotes = adminNotes;

    // Automatically set approvedForClients to true when status is approved
    if (status === 'approved') {
      updateData.approvedForClients = approvedForClients !== undefined ? approvedForClients : true;
    } else if (approvedForClients !== undefined) {
      updateData.approvedForClients = approvedForClients;
    }

    const updatedCrew = await Crew.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true }
    );

    res.json(updatedCrew);
  } catch (error) {
    console.error('Update crew status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Bulk update crew status
router.patch('/crew/bulk-status', checkPermission('crewEdit'), [
  body('crewIds').isArray().notEmpty(),
  body('status').isIn(['pending', 'approved', 'rejected', 'missing_docs']),
  body('priority').optional().isBoolean(),
  body('tags').optional().isArray(),
  body('internalComments').optional().isString(),
  body('adminNotes').optional().isString(),
  body('approvedForClients').optional().isBoolean()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { crewIds, status, priority, tags, internalComments, adminNotes, approvedForClients } = req.body;

    const updateData = { status };
    if (priority !== undefined) updateData.priority = priority;
    if (tags) updateData.tags = tags;
    if (internalComments !== undefined) updateData.internalComments = internalComments;
    if (adminNotes !== undefined) updateData.adminNotes = adminNotes;

    // Automatically set approvedForClients to true when status is approved
    if (status === 'approved') {
      updateData.approvedForClients = approvedForClients !== undefined ? approvedForClients : true;
    } else if (approvedForClients !== undefined) {
      updateData.approvedForClients = approvedForClients;
    }

    const results = await Promise.all(
      crewIds.map(async (crewId) => {
        try {
          const crew = await Crew.findByIdAndUpdate(crewId, updateData, { new: true });
          if (!crew) {
            return { crewId, success: false, error: 'Crew not found' };
          }
          return { crewId, success: true };
        } catch (error) {
          return { crewId, success: false, error: error.message };
        }
      })
    );

    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;

    res.json({
      message: `Bulk status update completed: ${successful} successful, ${failed} failed`,
      results,
      summary: { successful, failed, total: crewIds.length }
    });
  } catch (error) {
    console.error('Bulk status update error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Bulk assign tags
router.patch('/crew/bulk-tags', [
  body('crewIds').isArray().notEmpty(),
  body('tags').isArray()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { crewIds, tags } = req.body;

    const results = await Promise.all(
      crewIds.map(async (crewId) => {
        try {
          const crew = await Crew.findById(crewId);
          if (!crew) {
            return { crewId, success: false, error: 'Crew not found' };
          }

          // Merge new tags with existing ones
          const existingTags = crew.tags || [];
          const newTags = [...new Set([...existingTags, ...tags])];
          crew.tags = newTags;
          await crew.save();

          return { crewId, success: true };
        } catch (error) {
          return { crewId, success: false, error: error.message };
        }
      })
    );

    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;

    res.json({
      message: `Bulk tag assignment completed: ${successful} successful, ${failed} failed`,
      results,
      summary: { successful, failed, total: crewIds.length }
    });
  } catch (error) {
    console.error('Bulk tag assignment error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Bulk export crew data
router.post('/crew/bulk-export', checkPermission('crewView'), [
  body('crewIds').isArray().notEmpty(),
  body('format').optional().isIn(['csv', 'excel'])
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { crewIds, format = 'csv' } = req.body;

    const crews = await Crew.find({ _id: { $in: crewIds } })
      .select('-documents')
      .populate('clientShortlists', 'companyName contactPerson')
      .lean(); // Convert to plain objects for export

    if (format === 'excel') {
      const workbook = XLSX.utils.book_new();
      const worksheet = XLSX.utils.json_to_sheet(crews.map(crew => ({
        'Full Name': crew.fullName,
        'Email': crew.email,
        'Phone': crew.phone,
        'Rank': crew.rank,
        'Nationality': crew.nationality,
        'Current Location': crew.currentLocation,
        'Date of Birth': new Date(crew.dateOfBirth).toLocaleDateString(),
        'Availability Date': new Date(crew.availabilityDate).toLocaleDateString(),
        'Status': crew.status,
        'Priority': crew.priority ? 'Yes' : 'No',
        'Tags': crew.tags ? crew.tags.join(', ') : '',
        'Assigned Clients': crew.clientShortlists ? crew.clientShortlists.map(c => c.companyName).join(', ') : '',
        'Submitted At': new Date(crew.submittedAt).toLocaleDateString()
      })));

      XLSX.utils.book_append_sheet(workbook, worksheet, 'Crew Data');
      const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="crew-data.xlsx"');
      res.send(buffer);
    } else {
      // CSV format
      const csvData = crews.map(crew => ({
        'Full Name': crew.fullName,
        'Email': crew.email,
        'Phone': crew.phone,
        'Rank': crew.rank,
        'Nationality': crew.nationality,
        'Current Location': crew.currentLocation,
        'Date of Birth': new Date(crew.dateOfBirth).toLocaleDateString(),
        'Availability Date': new Date(crew.availabilityDate).toLocaleDateString(),
        'Status': crew.status,
        'Priority': crew.priority ? 'Yes' : 'No',
        'Tags': crew.tags ? crew.tags.join(', ') : '',
        'Assigned Clients': crew.clientShortlists ? crew.clientShortlists.map(c => c.companyName).join(', ') : '',
        'Submitted At': new Date(crew.submittedAt).toLocaleDateString()
      }));

      const csv = XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(csvData));
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="crew-data.csv"');
      res.send(csv);
    }
  } catch (error) {
    console.error('Bulk export error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get advanced analytics and reporting data
router.get('/analytics/overview', adminAuth, async (req, res) => {
  try {
    const { period = '30d' } = req.query;
    console.log('Analytics request for period:', period);

    let dateFilter = {};
    const now = new Date();

    switch (period) {
      case '7d':
        dateFilter = { $gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) };
        break;
      case '30d':
        dateFilter = { $gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) };
        break;
      case '90d':
        dateFilter = { $gte: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000) };
        break;
      case '1y':
        dateFilter = { $gte: new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000) };
        break;
    }

    console.log('Date filter:', dateFilter);

    // Crew statistics
    const crewStats = await Crew.aggregate([
      {
        $match: {
          submittedAt: dateFilter
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          pending: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
          approved: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
          rejected: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } },
          missingDocs: { $sum: { $cond: [{ $eq: ['$status', 'missing_docs'] }, 1, 0] } },
          priority: { $sum: { $cond: ['$priority', 1, 0] } },
          withVisa: { $sum: { $cond: [{ $ne: ['$documents.visa', null] }, 1, 0] } }
        }
      }
    ]);

    // Nationality distribution
    const nationalityStats = await Crew.aggregate([
      {
        $match: {
          submittedAt: dateFilter
        }
      },
      { $group: { _id: '$nationality', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 }
    ]);

    // Rank distribution
    const rankStats = await Crew.aggregate([
      {
        $match: {
          submittedAt: dateFilter
        }
      },
      { $group: { _id: '$rank', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 15 }
    ]);

    // Vessel type preferences
    const vesselStats = await Crew.aggregate([
      {
        $match: {
          preferredVesselType: { $exists: true, $ne: null },
          submittedAt: dateFilter
        }
      },
      { $group: { _id: '$preferredVesselType', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);

    // Monthly submission trends
    const monthlyTrends = await Crew.aggregate([
      {
        $match: {
          submittedAt: dateFilter
        }
      },
      {
        $group: {
          _id: {
            year: { $year: '$submittedAt' },
            month: { $month: '$submittedAt' }
          },
          count: { $sum: 1 }
        }
      },
      { $sort: { '_id.year': 1, '_id.month': 1 } }
    ]);

    // Document completion rates
    const documentStats = await Crew.aggregate([
      {
        $match: {
          submittedAt: dateFilter
        }
      },
      {
        $project: {
          hasCV: { $cond: [{ $ne: ['$documents.cv', null] }, 1, 0] },
          hasPassport: { $cond: [{ $ne: ['$documents.passport', null] }, 1, 0] },
          hasCDC: { $cond: [{ $ne: ['$documents.cdc', null] }, 1, 0] },
          hasSTCW: { $cond: [{ $ne: ['$documents.stcw', null] }, 1, 0] },
          hasCOC: { $cond: [{ $ne: ['$documents.coc', null] }, 1, 0] },
          hasSeamanBook: { $cond: [{ $ne: ['$documents.seamanBook', null] }, 1, 0] },
          hasVisa: { $cond: [{ $ne: ['$documents.visa', null] }, 1, 0] },
          hasPhoto: { $cond: [{ $ne: ['$documents.photo', null] }, 1, 0] }
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          cvComplete: { $sum: '$hasCV' },
          passportComplete: { $sum: '$hasPassport' },
          cdcComplete: { $sum: '$hasCDC' },
          stcwComplete: { $sum: '$hasSTCW' },
          cocComplete: { $sum: '$hasCOC' },
          seamanBookComplete: { $sum: '$hasSeamanBook' },
          visaComplete: { $sum: '$hasVisa' },
          photoComplete: { $sum: '$hasPhoto' }
        }
      }
    ]);

    // Client assignment statistics
    const clientStats = await Crew.aggregate([
      {
        $match: {
          submittedAt: dateFilter
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          assigned: { $sum: { $cond: [{ $gt: [{ $size: { $ifNull: ['$clientShortlists', []] } }, 0] }, 1, 0] } },
          unassigned: { $sum: { $cond: [{ $eq: [{ $size: { $ifNull: ['$clientShortlists', []] } }, 0] }, 1, 0] } }
        }
      }
    ]);

    res.json({
      crewStats: crewStats[0] || { total: 0, pending: 0, approved: 0, rejected: 0, missingDocs: 0, priority: 0, withVisa: 0 },
      nationalityStats,
      rankStats,
      vesselStats,
      monthlyTrends,
      documentStats: documentStats[0] || {},
      clientStats: clientStats[0] || { total: 0, assigned: 0, unassigned: 0 }
    });
  } catch (error) {
    console.error('Analytics error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get screening analytics
router.get('/screening-analytics', adminAuth, async (req, res) => {
  try {
    // Status distribution
    const statusDistribution = await Crew.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]);

    // Country distribution
    const countryDistribution = await Crew.aggregate([
      { $group: { _id: '$nationality', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 20 }
    ]);

    // Recent submissions - use aggregation to support allowDiskUse
    const recentSubmissions = await Crew.aggregate([
      {
        $project: {
          fullName: 1,
          rank: 1,
          nationality: 1,
          status: 1,
          submittedAt: 1
        }
      },
      {
        $sort: { submittedAt: -1 }
      },
      {
        $limit: 10
      }
    ], { allowDiskUse: true });

    // Monthly trends
    const monthlyTrends = await Crew.aggregate([
      {
        $group: {
          _id: {
            year: { $year: '$submittedAt' },
            month: { $month: '$submittedAt' }
          },
          count: { $sum: 1 }
        }
      },
      { $sort: { '_id.year': 1, '_id.month': 1 } },
      { $limit: 12 }
    ]);

    res.json({
      statusDistribution: statusDistribution.reduce((acc, item) => {
        acc[item._id] = item.count;
        return acc;
      }, {}),
      countryDistribution,
      recentSubmissions,
      monthlyTrends
    });
  } catch (error) {
    console.error('Screening analytics error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get admin users
router.get('/admins', async (req, res) => {
  try {
    const { page = 1, limit = 10, search, role } = req.query;
    const query = {};

    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } }
      ];
    }

    if (role) {
      query.role = role;
    }

    const admins = await Admin.find(query)
      .select('-password')
      .limit(limit * 1)
      .skip((page - 1) * limit)
      .sort({ createdAt: -1 })
      .lean(); // Use lean() for better performance

    const total = await Admin.countDocuments(query);

    res.json({
      admins,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      total
    });
  } catch (error) {
    console.error('Get admins error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Create new admin user (Super Admin only)
router.post('/admins', [
  body('name').notEmpty().trim(),
  body('email').isEmail().normalizeEmail(),
  body('password').isLength({ min: 6 }),
  body('role').isIn(['super_admin', 'admin', 'moderator'])
], async (req, res) => {
  try {
    // Check if current user is Super Admin
    const currentAdmin = await Admin.findById(req.user._id);
    if (!currentAdmin || currentAdmin.role !== 'super_admin') {
      return res.status(403).json({ message: 'Only Super Admin can create new admin users' });
    }

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { name, email, password, role } = req.body;

    // Prevent creating another Super Admin
    if (role === 'super_admin') {
      return res.status(403).json({ message: 'Cannot create another Super Admin' });
    }

    // Check if admin already exists
    const existingAdmin = await Admin.findOne({ email });
    if (existingAdmin) {
      return res.status(400).json({ message: 'Admin already exists with this email' });
    }

    // Create admin with correct field mapping
    const admin = new Admin({
      username: email, // Use email as username
      fullName: name,  // Map name to fullName
      email,
      password, // Let the pre-save hook handle hashing
      role
    });

    await admin.save();

    res.status(201).json({
      message: 'Admin created successfully',
      admin: {
        id: admin._id,
        name: admin.fullName,
        email: admin.email,
        role: admin.role,
        permissions: admin.permissions,
        createdAt: admin.createdAt
      }
    });
  } catch (error) {
    console.error('Create admin error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update admin user
router.patch('/admins/:id', [
  body('name').optional().notEmpty().trim(),
  body('email').optional().isEmail().normalizeEmail(),
  body('role').optional().isIn(['super_admin', 'admin', 'moderator']),
  body('isActive').optional().isBoolean()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { name, email, role, isActive } = req.body;
    const updateData = {};

    if (name) updateData.fullName = name;
    if (email) {
      updateData.email = email;
      updateData.username = email; // Update username when email changes
    }
    if (role) updateData.role = role;
    if (isActive !== undefined) updateData.isActive = isActive;

    const admin = await Admin.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true }
    ).select('-password');

    if (!admin) {
      return res.status(404).json({ message: 'Admin not found' });
    }

    res.json({
      message: 'Admin updated successfully',
      admin
    });
  } catch (error) {
    console.error('Update admin error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Change admin password (Super Admin only)
router.patch('/admins/:id/password', [
  body('newPassword').isLength({ min: 6 })
], async (req, res) => {
  try {
    // Check if current user is Super Admin
    const currentAdmin = await Admin.findById(req.user._id);
    if (!currentAdmin || currentAdmin.role !== 'super_admin') {
      return res.status(403).json({ message: 'Only Super Admin can change passwords' });
    }

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { newPassword } = req.body;
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    const admin = await Admin.findByIdAndUpdate(
      req.params.id,
      { password: hashedPassword },
      { new: true }
    ).select('-password');

    if (!admin) {
      return res.status(404).json({ message: 'Admin not found' });
    }

    res.json({
      message: 'Password updated successfully',
      admin
    });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete admin user (Super Admin only)
router.delete('/admins/:id', async (req, res) => {
  try {
    // Check if current user is Super Admin
    const currentAdmin = await Admin.findById(req.user._id);
    if (!currentAdmin || currentAdmin.role !== 'super_admin') {
      return res.status(403).json({ message: 'Only Super Admin can delete admin users' });
    }

    // Prevent deleting self
    if (req.params.id === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot delete your own account' });
    }

    const admin = await Admin.findById(req.params.id);
    if (!admin) {
      return res.status(404).json({ message: 'Admin not found' });
    }

    // Prevent deleting Super Admin
    if (admin.role === 'super_admin') {
      return res.status(403).json({ message: 'Cannot delete Super Admin account' });
    }

    await Admin.findByIdAndDelete(req.params.id);

    res.json({ message: 'Admin deleted successfully' });
  } catch (error) {
    console.error('Delete admin error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get admin permissions (Super Admin only)
router.get('/admins/:id/permissions', async (req, res) => {
  try {
    // Check if current user is Super Admin
    const currentAdmin = await Admin.findById(req.user._id);
    if (!currentAdmin || currentAdmin.role !== 'super_admin') {
      return res.status(403).json({ message: 'Only Super Admin can view permissions' });
    }

    const admin = await Admin.findById(req.params.id).select('permissions role fullName email');
    if (!admin) {
      return res.status(404).json({ message: 'Admin not found' });
    }

    res.json({
      admin: {
        id: admin._id,
        name: admin.fullName,
        email: admin.email,
        role: admin.role
      },
      permissions: admin.permissions || {}
    });
  } catch (error) {
    console.error('Get permissions error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update admin permissions (Super Admin only)
router.patch('/admins/:id/permissions', async (req, res) => {
  try {
    // Check if current user is Super Admin
    const currentAdmin = await Admin.findById(req.user._id);
    if (!currentAdmin || currentAdmin.role !== 'super_admin') {
      return res.status(403).json({ message: 'Only Super Admin can update permissions' });
    }

    const admin = await Admin.findById(req.params.id);
    if (!admin) {
      return res.status(404).json({ message: 'Admin not found' });
    }

    // Cannot change permissions for Super Admin
    if (admin.role === 'super_admin') {
      return res.status(403).json({ message: 'Cannot change permissions for Super Admin' });
    }

    const { permissions } = req.body;

    // Update permissions
    if (permissions) {
      admin.permissions = {
        ...admin.permissions,
        ...permissions
      };
      await admin.save();
    }

    res.json({
      message: 'Permissions updated successfully',
      admin: {
        id: admin._id,
        name: admin.fullName,
        email: admin.email,
        role: admin.role,
        permissions: admin.permissions
      }
    });
  } catch (error) {
    console.error('Update permissions error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get system logs
router.get('/logs', async (req, res) => {
  try {
    const { page = 1, limit = 50, level, startDate, endDate } = req.query;
    const query = {};

    if (level) query.level = level;
    if (startDate && endDate) {
      query.timestamp = {
        $gte: new Date(startDate),
        $lte: new Date(endDate)
      };
    }

    // This would typically come from a logging system
    // For now, we'll return a mock response
    const logs = [
      {
        id: '1',
        level: 'info',
        message: 'Crew member John Doe submitted application',
        timestamp: new Date(),
        userId: 'crew123',
        action: 'crew_submission'
      },
      {
        id: '2',
        level: 'warning',
        message: 'Document upload failed for crew member Jane Smith',
        timestamp: new Date(),
        userId: 'crew456',
        action: 'document_upload'
      },
      {
        id: '3',
        level: 'error',
        message: 'Email notification failed to send',
        timestamp: new Date(),
        userId: 'admin789',
        action: 'notification'
      }
    ];

    res.json({
      logs,
      totalPages: 1,
      currentPage: page,
      total: logs.length
    });
  } catch (error) {
    console.error('Get logs error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get system statistics
router.get('/system-stats', async (req, res) => {
  try {
    const crewCount = await Crew.countDocuments();
    const clientCount = await Client.countDocuments();
    const adminCount = await Admin.countDocuments();

    const recentCrew = await Crew.countDocuments({
      submittedAt: { $gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) }
    });

    const recentClients = await Client.countDocuments({
      createdAt: { $gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) }
    });

    res.json({
      crewCount,
      clientCount,
      adminCount,
      recentCrew,
      recentClients,
      systemHealth: 'healthy',
      lastBackup: new Date(),
      storageUsed: '2.5 GB',
      uptime: '99.9%'
    });
  } catch (error) {
    console.error('Get system stats error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update client status
router.patch('/clients/:id/status', checkPermission('clientEdit'), [
  body('isActive').isBoolean()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { isActive } = req.body;
    const client = await Client.findByIdAndUpdate(
      req.params.id,
      { isActive },
      { new: true }
    ).select('-password');

    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    res.json(client);
  } catch (error) {
    console.error('Update client status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get client requests
router.get('/requests', checkPermission('requestView'), async (req, res) => {
  try {
    const { page = 1, limit = 10, status, search } = req.query;
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 10;

    const query = {};
    if (status) query.status = status;

    console.log('[GET REQUESTS] Fetching requests with query:', JSON.stringify(query));
    console.log('[GET REQUESTS] Pagination:', { page: pageNum, limit: limitNum });

    // Build search query if search term provided
    let searchQuery = { ...query };
    if (search) {
      const searchRegex = new RegExp(search, 'i');
      searchQuery.$or = [
        { requestType: searchRegex },
        { message: searchRegex }
      ];
    }

    // Get total count first (for pagination) - use estimated count if query is simple
    let total;
    try {
      if (Object.keys(searchQuery).length === 0 || (Object.keys(searchQuery).length === 1 && searchQuery.status)) {
        // Simple query - use estimated count for speed
        total = await ClientRequest.countDocuments(searchQuery).maxTimeMS(5000);
      } else {
        // Complex query - use regular count
        total = await ClientRequest.countDocuments(searchQuery).maxTimeMS(5000);
      }
      console.log(`[GET REQUESTS] Total matching requests: ${total}`);
    } catch (countError) {
      console.warn('[GET REQUESTS] Count error, using 0:', countError.message);
      total = 0;
    }

    // Fetch only the required page's data (much faster!)
    let requests = [];
    try {
      // Fetch requests for current page only - use aggregation for better performance
      const skip = (pageNum - 1) * limitNum;

      // Use aggregation to exclude data buffer directly in query (much faster)
      // This prevents loading large data buffers into memory
      const startTime = Date.now();

      // Convert ObjectIds in searchQuery to proper format for aggregation
      const aggregationQuery = JSON.parse(JSON.stringify(searchQuery)); // Deep clone
      if (aggregationQuery.client && mongoose.Types.ObjectId.isValid(aggregationQuery.client)) {
        aggregationQuery.client = new mongoose.Types.ObjectId(aggregationQuery.client);
      }
      if (aggregationQuery.crew && mongoose.Types.ObjectId.isValid(aggregationQuery.crew)) {
        aggregationQuery.crew = new mongoose.Types.ObjectId(aggregationQuery.crew);
      }

      console.log('[GET REQUESTS] Aggregation query:', JSON.stringify(aggregationQuery, null, 2));
      console.log('[GET REQUESTS] Search query:', JSON.stringify(searchQuery, null, 2));

      try {
        requests = await ClientRequest.aggregate([
          { $match: aggregationQuery },
          { $sort: { requestedAt: -1 } },
          { $skip: skip },
          { $limit: limitNum },
          {
            $project: {
              // Include contractDocument metadata but exclude data buffer
              // Use a simpler approach - just project the fields we need
              contractDocument: {
                $cond: {
                  if: {
                    $and: [
                      { $ne: ['$contractDocument', null] },
                      { $ne: ['$contractDocument', {}] }
                    ]
                  },
                  then: {
                    name: '$contractDocument.name',
                    url: '$contractDocument.url',
                    mimetype: '$contractDocument.mimetype',
                    size: '$contractDocument.size',
                    uploadedAt: '$contractDocument.uploadedAt',
                    uploadedBy: '$contractDocument.uploadedBy',
                    crewId: '$contractDocument.crewId'
                    // Explicitly exclude 'data' buffer - it won't be included in projection
                  },
                  else: null
                }
              },
              // Include all other fields
              client: 1,
              crew: 1,
              requestType: 1,
              message: 1,
              urgency: 1,
              status: 1,
              adminResponse: 1,
              requestedAt: 1,
              respondedAt: 1,
              followUps: 1,
              meetingLink: 1,
              meetingPlatform: 1,
              interviewDate: 1,
              meetingNotes: 1,
              vesselAssigned: 1,
              assignedVessel: 1,
              assignedVesselName: 1,
              assignedAt: 1,
              assignedBy: 1,
              joiningDate: 1,
              joiningPort: 1,
              joiningLocation: 1,
              onboardedAt: 1,
              createdAt: 1,
              updatedAt: 1,
              _id: 1
            }
          }
        ], { maxTimeMS: 5000, allowDiskUse: false }); // 5 second timeout, no disk use for better performance

        console.log('[GET REQUESTS] Aggregation result count:', requests.length);
      } catch (aggError) {
        console.error('[GET REQUESTS] Aggregation error:', aggError.message);
        console.error('[GET REQUESTS] Aggregation error stack:', aggError.stack);
        // Fallback to regular find if aggregation fails
        console.log('[GET REQUESTS] Falling back to regular find...');
        requests = await ClientRequest.find(searchQuery)
          .sort({ requestedAt: -1 })
          .skip(skip)
          .limit(limitNum)
          .select('-contractDocument.data') // Exclude data buffer but keep metadata
          .maxTimeMS(5000)
          .lean();

        // Remove data buffer manually if still present and ensure contractDocument structure
        requests = requests.map(req => {
          if (req.contractDocument) {
            if (req.contractDocument.data) {
              delete req.contractDocument.data;
            }
            // Ensure contractDocument has proper structure (even if empty)
            if (!req.contractDocument.name && !req.contractDocument.url) {
              // Keep it as is if it exists, but ensure it's not just an empty object
              if (Object.keys(req.contractDocument).length === 0) {
                req.contractDocument = null;
              }
            }
          }
          return req;
        });
      }

      const fetchTime = Date.now() - startTime;
      console.log(`[GET REQUESTS] Fetched ${requests.length} requests in ${fetchTime}ms`);

      // Manually populate client and crew only for this page's requests (max 10-20 records)
      if (requests.length > 0) {
        const populateStartTime = Date.now();

        // Extract and validate ObjectIds (aggregation returns ObjectIds as strings sometimes)
        const clientIds = [];
        const crewIds = [];

        requests.forEach(r => {
          if (r.client) {
            // Handle both ObjectId and string formats from aggregation
            const clientId = mongoose.Types.ObjectId.isValid(r.client)
              ? (typeof r.client === 'string' ? new mongoose.Types.ObjectId(r.client) : r.client)
              : null;
            if (clientId && !clientIds.some(id => id.toString() === clientId.toString())) {
              clientIds.push(clientId);
            }
          }
          if (r.crew) {
            // Handle both ObjectId and string formats from aggregation
            const crewId = mongoose.Types.ObjectId.isValid(r.crew)
              ? (typeof r.crew === 'string' ? new mongoose.Types.ObjectId(r.crew) : r.crew)
              : null;
            if (crewId && !crewIds.some(id => id.toString() === crewId.toString())) {
              crewIds.push(crewId);
            }
          }
        });

        console.log(`[GET REQUESTS] Populating ${clientIds.length} clients and ${crewIds.length} crews`);

        // Fetch clients and crews in parallel with timeout protection
        let clients = [];
        let crews = [];

        try {
          const populatePromises = [];
          if (clientIds.length > 0) {
            populatePromises.push(
              Client.find({ _id: { $in: clientIds } })
                .select('companyName contactPerson email phone')
                .lean()
            );
          } else {
            populatePromises.push(Promise.resolve([]));
          }

          if (crewIds.length > 0) {
            populatePromises.push(
              Crew.find({ _id: { $in: crewIds } })
                .select('fullName rank nationality email')
                .lean()
            );
          } else {
            populatePromises.push(Promise.resolve([]));
          }

          // Execute with timeout (3 seconds max - very fast!)
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Populate timeout')), 3000)
          );

          [clients, crews] = await Promise.race([
            Promise.all(populatePromises),
            timeoutPromise
          ]);
        } catch (populateError) {
          console.warn('[GET REQUESTS] Populate error or timeout, continuing without populate:', populateError.message);
          clients = [];
          crews = [];
        }

        // Create lookup maps
        const clientMap = new Map(clients.map(c => [c._id.toString(), c]));
        const crewMap = new Map(crews.map(c => [c._id.toString(), c]));

        // Populate each request
        requests.forEach(req => {
          if (req.client) {
            const clientIdStr = req.client.toString();
            req.client = clientMap.get(clientIdStr) || null;
          } else {
            req.client = null;
          }
          if (req.crew) {
            const crewIdStr = req.crew.toString();
            req.crew = crewMap.get(crewIdStr) || null;
          } else {
            req.crew = null;
          }
        });

        const populateTime = Date.now() - populateStartTime;
        console.log(`[GET REQUESTS] Populated in ${populateTime}ms`);
      }
    } catch (fetchError) {
      console.error('[GET REQUESTS] Error fetching requests:', fetchError.message);
      console.error('[GET REQUESTS] Error stack:', fetchError.stack);
      requests = [];
    }

    // Ensure requests is an array
    if (!Array.isArray(requests)) {
      console.warn('[GET REQUESTS] Requests is not an array, converting...');
      requests = [];
    }

    // Debug: Log first request structure including contractDocument
    if (requests.length > 0) {
      console.log('[GET REQUESTS] First request structure:', {
        id: requests[0]._id,
        hasClient: !!requests[0].client,
        hasCrew: !!requests[0].crew,
        clientType: typeof requests[0].client,
        crewType: typeof requests[0].crew,
        client: requests[0].client?.companyName || requests[0].client,
        crew: requests[0].crew?.fullName || requests[0].crew,
        requestType: requests[0].requestType,
        status: requests[0].status,
        hasContractDocument: !!requests[0].contractDocument,
        contractDocument: requests[0].contractDocument ? {
          name: requests[0].contractDocument.name,
          hasData: !!requests[0].contractDocument.data,
          mimetype: requests[0].contractDocument.mimetype,
          size: requests[0].contractDocument.size,
          uploadedAt: requests[0].contractDocument.uploadedAt
        } : null
      });

      // Log all requests with contractDocument for debugging
      const requestsWithContract = requests.filter(r => r.contractDocument);
      console.log(`[GET REQUESTS] Found ${requestsWithContract.length} requests with contractDocument out of ${requests.length} total`);
      if (requestsWithContract.length > 0) {
        console.log('[GET REQUESTS] Sample contractDocument:', requestsWithContract[0].contractDocument);
      }
    } else {
      console.warn('[GET REQUESTS] No requests returned from aggregation, but total count is:', total);
    }

    console.log('[GET REQUESTS] Response:', {
      total,
      totalPages: Math.ceil(total / limitNum),
      requestsCount: requests.length,
      currentPage: pageNum,
      firstRequest: requests[0] ? {
        id: requests[0]._id,
        client: requests[0].client?.companyName || 'No client',
        crew: requests[0].crew?.fullName || 'No crew',
        requestType: requests[0].requestType
      } : null
    });

    res.json({
      requests: requests || [],
      totalPages: Math.ceil(total / limitNum),
      currentPage: pageNum,
      total
    });
  } catch (error) {
    console.error('[GET REQUESTS] Get requests error:', error);
    console.error('[GET REQUESTS] Error stack:', error.stack);
    // Always send a response, even on error
    res.status(500).json({
      requests: [],
      totalPages: 0,
      currentPage: parseInt(req.query.page) || 1,
      total: 0,
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Get "Bar to Respond" - pending requests that need admin response
// IMPORTANT: This route must be defined BEFORE /requests/:id to avoid route conflicts
router.get('/requests/bar-to-respond', async (req, res) => {
  try {
    console.log('[BAR TO RESPOND] Fetching requests...');
    console.log('[BAR TO RESPOND] User:', req.user?._id, 'Role:', req.user?.role);

    // Find requests with proper error handling
    let requests = [];
    try {
      const query = {
        status: { $in: ['pending', 'approved_to_view', 'hold', 'interview_scheduled', 'hired', 'contract_uploaded'] }
      };

      console.log('[BAR TO RESPOND] Query:', JSON.stringify(query));

      // Try with populate first
      requests = await ClientRequest.find(query)
        .select('-contractDocument') // Exclude large contract document field
        .populate({
          path: 'client',
          select: 'companyName contactPerson email phone',
          model: 'Client',
          strictPopulate: false
        })
        .populate({
          path: 'crew',
          select: 'fullName rank nationality',
          model: 'Crew',
          strictPopulate: false
        })
        .sort({ requestedAt: -1 })
        .lean();

      console.log('[BAR TO RESPOND] Query successful, found:', requests.length);
    } catch (queryError) {
      console.error('[BAR TO RESPOND] Query error:', queryError);
      console.error('[BAR TO RESPOND] Error details:', {
        message: queryError.message,
        stack: queryError.stack,
        name: queryError.name
      });

      // Try without populate if populate fails
      try {
        requests = await ClientRequest.find({
          status: { $in: ['pending', 'approved_to_view', 'hold', 'interview_scheduled', 'hired', 'contract_uploaded'] }
        })
          .select('-contractDocument') // Exclude large contract document field
          .sort({ requestedAt: -1 })
          .lean();
        console.log('[BAR TO RESPOND] Fallback query successful, found:', requests.length);
      } catch (fallbackError) {
        console.error('[BAR TO RESPOND] Fallback query also failed:', fallbackError);
        throw fallbackError;
      }
    }

    console.log('[BAR TO RESPOND] Found requests:', requests.length);

    // Filter out any requests with null client or crew (if populate failed)
    const validRequests = (requests || []).filter(req => {
      // Allow requests even if populate failed - we'll handle missing data in frontend
      return req;
    });

    // Ensure all requests have at least basic structure
    const formattedRequests = validRequests.map(req => ({
      ...req,
      client: req.client || { companyName: 'Unknown', contactPerson: 'N/A' },
      crew: req.crew || { fullName: 'Unknown', rank: 'N/A' }
    }));

    console.log('[BAR TO RESPOND] Returning', formattedRequests.length, 'requests');

    res.json({
      requests: formattedRequests,
      total: formattedRequests.length
    });
  } catch (error) {
    console.error('[BAR TO RESPOND] Get bar to respond error:', error);
    console.error('[BAR TO RESPOND] Error details:', {
      message: error.message,
      stack: error.stack,
      name: error.name,
      code: error.code
    });
    res.status(500).json({
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// Get request by ID
router.get('/requests/:id', async (req, res) => {
  const startTime = Date.now();
  try {
    // Fetch request without contractDocument and use lean for performance
    const request = await ClientRequest.findById(req.params.id)
      .select('-contractDocument') // Exclude large contract document field
      .maxTimeMS(5000) // 5 second timeout
      .lean();

    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    // Fetch client and crew separately with optimized queries (parallel)
    // Don't include documents.contract in crew select to avoid loading large buffers
    const [client, crew] = await Promise.all([
      // Fetch client
      request.client ? Client.findById(request.client)
        .select('companyName contactPerson email phone address industry')
        .maxTimeMS(3000)
        .lean()
        .catch(() => null) : Promise.resolve(null),

      // Fetch crew WITHOUT documents to avoid loading large buffers
      request.crew ? Crew.findById(request.crew)
        .select('fullName rank nationality email phone currentLocation')
        .maxTimeMS(3000)
        .lean()
        .catch(() => null) : Promise.resolve(null)
    ]);

    // Attach populated data
    request.client = client;
    request.crew = crew;

    // Fetch request-specific contractDocument metadata separately (without data buffer)
    try {
      // Use findById with select to get contractDocument metadata (simpler than aggregate)
      const requestWithContract = await ClientRequest.findById(request._id)
        .select('contractDocument.name contractDocument.url contractDocument.mimetype contractDocument.size contractDocument.uploadedAt contractDocument.uploadedBy contractDocument.crewId')
        .lean()
        .maxTimeMS(2000);

      if (requestWithContract && requestWithContract.contractDocument) {
        const contractDoc = requestWithContract.contractDocument;
        // Check if contract document is not empty object and has at least one field
        const hasContractData = contractDoc &&
          typeof contractDoc === 'object' &&
          contractDoc !== null &&
          !Array.isArray(contractDoc) &&
          Object.keys(contractDoc).length > 0 &&
          (contractDoc.name || contractDoc.url || contractDoc.mimetype || contractDoc.size || contractDoc.uploadedAt);

        if (hasContractData) {
          request.contractDocument = {
            name: contractDoc.name || null,
            url: contractDoc.url || null,
            mimetype: contractDoc.mimetype || null,
            size: contractDoc.size || null,
            uploadedAt: contractDoc.uploadedAt || null,
            uploadedBy: contractDoc.uploadedBy || null,
            crewId: contractDoc.crewId || null
            // Exclude 'data' buffer - fetch via separate endpoint if needed
          };
          console.log('[GET REQUEST] Contract document metadata attached:', {
            hasName: !!request.contractDocument.name,
            hasUrl: !!request.contractDocument.url,
            hasMimetype: !!request.contractDocument.mimetype,
            hasSize: !!request.contractDocument.size,
            hasUploadedAt: !!request.contractDocument.uploadedAt,
            allKeys: Object.keys(request.contractDocument)
          });
        } else {
          console.log('[GET REQUEST] Contract document exists but is empty or has no metadata fields:', contractDoc);
        }
      } else {
        console.log('[GET REQUEST] No contract document found in request');
      }
    } catch (requestContractError) {
      console.warn('[GET REQUEST] Error fetching request contract metadata:', requestContractError.message);
      // Continue without request contract metadata
    }

    // Fetch crew-level contract metadata separately (without data buffer) if crew exists
    // Use aggregation to project only metadata fields, excluding the data buffer
    if (request.crew && request.crew._id) {
      try {
        const crewId = typeof request.crew._id === 'string'
          ? new mongoose.Types.ObjectId(request.crew._id)
          : request.crew._id;

        const crewWithContract = await Crew.aggregate([
          { $match: { _id: crewId } },
          {
            $project: {
              'documents.contract.name': 1,
              'documents.contract.url': 1,
              'documents.contract.mimetype': 1,
              'documents.contract.size': 1,
              'documents.contract.uploadedAt': 1
              // Explicitly exclude 'data' field
            }
          }
        ]).maxTimeMS(2000).exec();

        if (crewWithContract && crewWithContract[0] && crewWithContract[0].documents && crewWithContract[0].documents.contract) {
          request.crew.documents = {
            contract: {
              name: crewWithContract[0].documents.contract.name,
              url: crewWithContract[0].documents.contract.url,
              mimetype: crewWithContract[0].documents.contract.mimetype,
              size: crewWithContract[0].documents.contract.size,
              uploadedAt: crewWithContract[0].documents.contract.uploadedAt
              // Exclude 'data' buffer - fetch via separate endpoint if needed
            }
          };
        }
      } catch (contractError) {
        console.warn('[GET REQUEST] Error fetching crew contract metadata:', contractError.message);
        // Continue without contract metadata
      }
    }

    const fetchTime = Date.now() - startTime;
    console.log('[GET REQUEST] Request details fetched in', fetchTime + 'ms:', {
      requestId: request._id,
      crewId: request.crew?._id,
      hasContract: !!request.crew?.documents?.contract,
      contractSize: request.crew?.documents?.contract?.size
    });

    res.json(request);
  } catch (error) {
    const fetchTime = Date.now() - startTime;
    console.error(`[GET REQUEST] Error after ${fetchTime}ms:`, error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Respond to client request (legacy endpoint - supports old statuses)
router.patch('/requests/:id/respond', checkPermission('requestRespond'), [
  body('status').isIn(['approved', 'rejected', 'completed', 'approved_to_view', 'hold', 'interview_scheduled', 'hired', 'contract_requested', 'contract_uploaded', 'onboarded']),
  body('adminResponse').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { status, adminResponse } = req.body;

    console.log('[RESPOND] Updating request:', {
      requestId: req.params.id,
      status: status,
      hasAdminResponse: !!adminResponse
    });

    const request = await ClientRequest.findById(req.params.id)
      .populate('client', 'companyName contactPerson email')
      .populate('crew', 'fullName rank nationality email');

    if (!request) {
      console.log('[RESPOND] Request not found:', req.params.id);
      return res.status(404).json({ message: 'Request not found' });
    }

    // Validate status against model enum
    const validStatuses = ['pending', 'approved_to_view', 'hold', 'interview_scheduled', 'hired', 'contract_requested', 'contract_uploaded', 'onboarded', 'approved', 'rejected', 'completed'];
    if (!validStatuses.includes(status)) {
      console.log('[RESPOND] Invalid status:', status);
      return res.status(400).json({
        message: `Invalid status: ${status}. Valid statuses are: ${validStatuses.join(', ')}`
      });
    }

    // Update request status
    request.status = status;
    if (adminResponse !== undefined) {
      request.adminResponse = adminResponse;
    }
    request.respondedAt = new Date();

    try {
      await request.save();
      console.log('[RESPOND] Request updated successfully:', request._id);
    } catch (saveError) {
      console.error('[RESPOND] Error saving request:', saveError);
      return res.status(400).json({
        message: 'Error updating request',
        error: process.env.NODE_ENV === 'development' ? saveError.message : 'Validation error'
      });
    }

    // If request is approved, automatically add crew to client's shortlist
    if (status === 'approved' && request.crew && request.client) {
      const crew = await Crew.findById(request.crew._id || request.crew);
      if (crew && !crew.clientShortlists.includes(request.client._id || request.client)) {
        crew.clientShortlists.push(request.client._id || request.client);
        await crew.save();
        console.log(`[AUDIT] Auto-shortlisted crew ${crew.fullName} (ID: ${crew._id}) for client ${request.client._id || request.client} when admin approved request`);
      }
    }

    // Send notification to client
    try {
      await sendClientRequestStatusNotification(request.client, request, status);
    } catch (notificationError) {
      console.error('Client notification error:', notificationError);
      // Don't fail the request if notifications fail
    }

    res.json(request);
  } catch (error) {
    console.error('Respond to request error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Approve to view documents (admin action)
router.patch('/requests/:id/approve-to-view', checkPermission('requestRespond'), [
  body('adminResponse').optional().isString()
], async (req, res) => {
  const startTime = Date.now();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    // Check request status first without loading full document
    const requestCheck = await ClientRequest.findById(req.params.id)
      .select('status client crew')
      .maxTimeMS(3000)
      .lean();

    if (!requestCheck) {
      return res.status(404).json({ message: 'Request not found' });
    }

    if (requestCheck.status !== 'pending') {
      return res.status(400).json({
        message: 'Can only approve pending requests to view documents'
      });
    }

    // Update request status efficiently
    await ClientRequest.updateOne(
      { _id: req.params.id },
      {
        $set: {
          status: 'approved_to_view',
          adminResponse: req.body.adminResponse || 'Approved to view documents',
          respondedAt: new Date()
        }
      }
    ).maxTimeMS(3000);

    // Fetch client and crew for notification (parallel)
    const [client, crew] = await Promise.all([
      Client.findById(requestCheck.client)
        .select('companyName contactPerson email')
        .maxTimeMS(2000)
        .lean()
        .catch(() => null),
      Crew.findById(requestCheck.crew)
        .select('fullName rank nationality email')
        .maxTimeMS(2000)
        .lean()
        .catch(() => null)
    ]);

    // Send notification to client
    try {
      const Notification = require('../models/Notification');
      const clientId = client?._id || requestCheck.client;
      await Notification.create({
        recipientType: 'client',
        recipientId: clientId,
        recipientModel: 'Client',
        type: 'request_approved',
        title: 'Approved to View Documents',
        message: `Your request for ${crew?.fullName || 'candidate'} has been approved. You can now view documents and take action.`,
        relatedId: req.params.id,
        relatedType: 'request',
        actionUrl: `/client/portal?tab=shortlisted&requestId=${req.params.id}`
      });
    } catch (notificationError) {
      console.error('Notification error:', notificationError);
    }

    const totalTime = Date.now() - startTime;
    console.log(`[APPROVE TO VIEW] Completed in ${totalTime}ms for request ${req.params.id}`);

    res.json({
      message: 'Approved to view documents successfully',
      requestId: req.params.id,
      status: 'approved_to_view'
    });
  } catch (error) {
    console.error('Approve to view error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Schedule meeting (admin action)
router.patch('/requests/:id/schedule-meeting', checkPermission('requestRespond'), [
  body('meetingLink').notEmpty().isString(),
  body('meetingPlatform').isIn(['Google Meet', 'Microsoft Teams', 'Zoom', 'Other']),
  body('interviewDate').optional().isISO8601(),
  body('meetingNotes').optional().isString()
], async (req, res) => {
  const startTime = Date.now();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    // Check request status first without loading full document
    const requestCheck = await ClientRequest.findById(req.params.id)
      .select('status client crew')
      .maxTimeMS(3000)
      .lean();

    if (!requestCheck) {
      return res.status(404).json({ message: 'Request not found' });
    }

    if (!['approved_to_view', 'hold', 'pending'].includes(requestCheck.status)) {
      return res.status(400).json({
        message: 'Can only schedule meeting for approved, held, or pending requests'
      });
    }

    // Update request efficiently
    const updateData = {
      status: 'interview_scheduled',
      interviewScheduled: true,
      meetingLink: req.body.meetingLink,
      meetingPlatform: req.body.meetingPlatform,
      meetingNotes: req.body.meetingNotes || '',
      respondedAt: new Date()
    };
    if (req.body.interviewDate) {
      updateData.interviewDate = new Date(req.body.interviewDate);
    }

    await ClientRequest.updateOne(
      { _id: req.params.id },
      { $set: updateData }
    ).maxTimeMS(3000);

    // Fetch client and crew for notification (parallel)
    const [client, crew] = await Promise.all([
      Client.findById(requestCheck.client)
        .select('companyName contactPerson email')
        .maxTimeMS(2000)
        .lean()
        .catch(() => null),
      Crew.findById(requestCheck.crew)
        .select('fullName rank nationality email')
        .maxTimeMS(2000)
        .lean()
        .catch(() => null)
    ]);

    // Send notification to client
    try {
      const Notification = require('../models/Notification');
      const clientId = client?._id || requestCheck.client;
      await Notification.create({
        recipientType: 'client',
        recipientId: clientId,
        recipientModel: 'Client',
        type: 'interview_scheduled',
        title: 'Interview Meeting Scheduled',
        message: `Interview meeting has been scheduled for ${crew?.fullName || 'candidate'}. Meeting link: ${req.body.meetingLink}`,
        relatedId: req.params.id,
        relatedType: 'request',
        priority: 'high',
        actionUrl: `/client/portal?tab=shortlisted&requestId=${req.params.id}`,
        metadata: {
          meetingLink: req.body.meetingLink,
          meetingPlatform: req.body.meetingPlatform,
          interviewDate: req.body.interviewDate
        }
      });
    } catch (notificationError) {
      console.error('Notification error:', notificationError);
    }

    const totalTime = Date.now() - startTime;
    console.log(`[SCHEDULE MEETING] Completed in ${totalTime}ms for request ${req.params.id}`);

    res.json({
      message: 'Meeting scheduled successfully',
      requestId: req.params.id,
      status: 'interview_scheduled',
      meetingLink: req.body.meetingLink
    });
  } catch (error) {
    console.error('Schedule meeting error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Request contract document upload (admin action after candidate is hired)
router.patch('/requests/:id/request-contract', checkPermission('requestRespond'), [
  body('message').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const request = await ClientRequest.findById(req.params.id)
      .populate('client', 'companyName contactPerson email')
      .populate('crew', 'fullName rank nationality email');

    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    if (request.status !== 'hired') {
      return res.status(400).json({
        message: 'Can only request contract upload for hired candidates'
      });
    }

    request.status = 'contract_requested';
    request.contractUploadRequested = true;
    request.contractUploadRequestedAt = new Date();
    request.contractUploadRequestedBy = req.user._id;
    if (req.body.message) {
      request.adminResponse = req.body.message;
    }
    await request.save();

    // Send notification to client
    try {
      const Notification = require('../models/Notification');
      await Notification.create({
        recipientType: 'client',
        recipientId: request.client._id,
        type: 'contract_upload_required',
        title: 'Contract Document Upload Required',
        message: `Please upload the contract document and flight booking request for ${request.crew?.fullName || 'candidate'}.`,
        relatedId: request._id,
        relatedType: 'client_request',
        priority: 'high',
        actionUrl: `/client/portal?tab=shortlisted&requestId=${request._id}`
      });
    } catch (notificationError) {
      console.error('Notification error:', notificationError);
    }

    res.json({
      message: 'Contract upload requested successfully',
      request
    });
  } catch (error) {
    console.error('Request contract error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Provide flight ticket and mark as onboarded (admin final action)
router.patch('/requests/:id/onboard', checkPermission('requestRespond'), [
  body('ticketNumber').optional().isString(),
  body('airline').optional().isString(),
  body('departureDate').optional().isISO8601(),
  body('departureTime').optional().isString(),
  body('arrivalDate').optional().isISO8601(),
  body('arrivalTime').optional().isString(),
  body('departureAirport').optional().isString(),
  body('arrivalAirport').optional().isString(),
  body('documentUrl').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const request = await ClientRequest.findById(req.params.id)
      .populate('client', 'companyName contactPerson email')
      .populate('crew', 'fullName rank nationality email');

    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    if (request.status !== 'contract_uploaded') {
      return res.status(400).json({
        message: 'Can only onboard candidates after contract is uploaded'
      });
    }

    // Update flight ticket information
    if (req.body.ticketNumber || req.body.airline) {
      request.flightTicket = {
        ticketNumber: req.body.ticketNumber || '',
        airline: req.body.airline || '',
        departureDate: req.body.departureDate ? new Date(req.body.departureDate) : undefined,
        departureTime: req.body.departureTime || '',
        arrivalDate: req.body.arrivalDate ? new Date(req.body.arrivalDate) : undefined,
        arrivalTime: req.body.arrivalTime || '',
        departureAirport: req.body.departureAirport || '',
        arrivalAirport: req.body.arrivalAirport || '',
        documentUrl: req.body.documentUrl || '',
        uploadedAt: new Date(),
        uploadedBy: req.user._id
      };
    }

    request.status = 'onboarded';
    request.onboardedAt = new Date();
    request.onboardedBy = req.user._id;
    await request.save();

    // Send notification to client
    try {
      const Notification = require('../models/Notification');
      await Notification.create({
        recipientType: 'client',
        recipientId: request.client._id,
        type: 'candidate_onboarded',
        title: 'Successfully Onboarded - Please Assign Vessel',
        message: `${request.crew?.fullName || 'Candidate'} has been successfully onboarded. Flight ticket details have been provided. Please proceed to assign the vessel and download the ticket.`,
        relatedId: request._id,
        relatedType: 'client_request',
        priority: 'high',
        actionUrl: `/client/requests?status=onboarded&requestId=${request._id}`
      });
    } catch (notificationError) {
      console.error('Notification error:', notificationError);
    }

    res.json({
      message: 'Candidate successfully onboarded',
      request
    });
  } catch (error) {
    console.error('Onboard error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get contract document for crew (Admin only)
router.get('/crew/:id/contract', auth, adminAuth, async (req, res) => {
  try {
    const Crew = require('../models/Crew');
    // Explicitly select documents.contract with data field
    const crew = await Crew.findById(req.params.id)
      .select('documents.contract fullName');

    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    if (!crew.documents || !crew.documents.contract) {
      return res.status(404).json({ message: 'Contract document not found' });
    }

    // Serve from database if data exists, otherwise try filesystem (backward compatibility)
    const isDownload = req.query.download === 'true';

    console.log('[GET CONTRACT] Crew contract document check:', {
      hasData: !!crew.documents.contract.data,
      dataSize: crew.documents.contract.data ? crew.documents.contract.data.length : 0,
      hasUrl: !!crew.documents.contract.url,
      url: crew.documents.contract.url,
      name: crew.documents.contract.name,
      size: crew.documents.contract.size,
      mimetype: crew.documents.contract.mimetype
    });

    if (crew.documents.contract.data && crew.documents.contract.data.length > 0) {
      // Serve from database
      const contentType = crew.documents.contract.mimetype || 'application/pdf';
      res.setHeader('Content-Type', contentType);
      if (isDownload) {
        res.setHeader('Content-Disposition', `attachment; filename="${crew.documents.contract.name || `Contract_${crew.fullName.replace(/\s+/g, '_')}.pdf`}"`);
      } else {
        res.setHeader('Content-Disposition', `inline; filename="${crew.documents.contract.name || 'contract.pdf'}"`);
      }
      res.setHeader('Content-Length', crew.documents.contract.size || crew.documents.contract.data.length);
      res.setHeader('Cache-Control', 'no-cache');
      res.send(crew.documents.contract.data);
    } else if (crew.documents.contract.url) {
      // Fallback to filesystem for old records
      const fs = require('fs');
      const path = require('path');

      const baseDir = path.join(__dirname, '..');
      let filePath = crew.documents.contract.url;

      if (filePath.startsWith('/')) {
        filePath = filePath.substring(1);
      }

      const fullPath = path.resolve(baseDir, filePath);

      if (!fs.existsSync(fullPath)) {
        return res.status(404).json({ message: 'Contract file not found on server' });
      }

      if (isDownload) {
        res.download(fullPath, crew.documents.contract.name || `Contract_${crew.fullName.replace(/\s+/g, '_')}.pdf`, (err) => {
          if (err) {
            console.error('[GET CONTRACT] Download error:', err);
            if (!res.headersSent) {
              res.status(500).json({ message: 'Error downloading contract file' });
            }
          }
        });
      } else {
        const fileExtension = path.extname(fullPath).toLowerCase();
        let contentType = 'application/pdf';

        if (fileExtension === '.doc' || fileExtension === '.docx') {
          contentType = 'application/msword';
        } else if (fileExtension === '.jpg' || fileExtension === '.jpeg') {
          contentType = 'image/jpeg';
        } else if (fileExtension === '.png') {
          contentType = 'image/png';
        }

        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `inline; filename="${crew.documents.contract.name || 'contract.pdf'}"`);
        res.setHeader('Cache-Control', 'no-cache');

        const fileStream = fs.createReadStream(fullPath);
        fileStream.pipe(res);
      }
    } else {
      return res.status(404).json({ message: 'Contract file not available' });
    }

    console.log(`[AUDIT] Admin ${req.user._id} accessed contract for crew ${crew.fullName} (ID: ${crew._id})`);
  } catch (error) {
    console.error('[GET CONTRACT] Error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Download/view contract document for a specific request
router.get('/requests/:id/contract', auth, adminAuth, async (req, res) => {
  try {
    // Explicitly select contractDocument with data field
    const request = await ClientRequest.findById(req.params.id)
      .select('contractDocument crew')
      .populate('crew', 'fullName');

    if (!request) {
      return res.status(404).json({ message: 'Client request not found' });
    }

    if (!request.contractDocument) {
      return res.status(404).json({ message: 'Contract document not uploaded for this request' });
    }

    const isDownload = req.query.download === 'true';

    console.log('[REQUEST CONTRACT VIEW] Contract document check:', {
      hasData: !!request.contractDocument.data,
      dataSize: request.contractDocument.data ? request.contractDocument.data.length : 0,
      hasUrl: !!request.contractDocument.url,
      url: request.contractDocument.url,
      name: request.contractDocument.name,
      size: request.contractDocument.size,
      mimetype: request.contractDocument.mimetype
    });

    // Serve from database if data exists, otherwise try filesystem (backward compatibility)
    if (request.contractDocument.data && request.contractDocument.data.length > 0) {
      // Validate data size - should be at least 100 bytes for a valid PDF
      const dataSize = request.contractDocument.data.length;
      if (dataSize < 100) {
        console.error('[REQUEST CONTRACT VIEW] Contract data is too small:', dataSize, 'bytes. This suggests the file was not uploaded correctly.');
        // Try to fallback to URL if available
        if (request.contractDocument.url) {
          console.log('[REQUEST CONTRACT VIEW] Falling back to URL-based file');
          // Will be handled by the else if block below
        } else {
          return res.status(500).json({
            message: 'Contract document data is corrupted or incomplete. Please re-upload the contract document.',
            details: `File size is only ${dataSize} bytes, which is too small for a valid PDF.`
          });
        }
      } else {
        // Serve from database
        const contentType = request.contractDocument.mimetype || 'application/pdf';
        res.setHeader('Content-Type', contentType);
        if (isDownload) {
          res.setHeader('Content-Disposition', `attachment; filename="${request.contractDocument.name || `Contract_${request.crew?.fullName || 'crew'}.pdf`}"`);
        } else {
          res.setHeader('Content-Disposition', `inline; filename="${request.contractDocument.name || 'contract.pdf'}"`);
        }
        res.setHeader('Content-Length', request.contractDocument.size || request.contractDocument.data.length);
        res.setHeader('Cache-Control', 'no-cache');
        res.send(request.contractDocument.data);
        console.log(`[REQUEST CONTRACT VIEW] Admin ${req.user._id} accessed contract for request ${request._id}`);
        return; // Important: return here to prevent further execution
      }
    }

    // Fallback to filesystem if data is missing or too small
    if (request.contractDocument.url) {
    } else if (request.contractDocument.url) {
      // Fallback to filesystem for old records
      const fs = require('fs');
      const path = require('path');

      let filePath = request.contractDocument.url;
      if (!filePath) {
        return res.status(404).json({ message: 'Contract file path missing' });
      }

      if (filePath.startsWith('/')) {
        filePath = filePath.substring(1);
      }

      const fullPath = path.resolve(path.join(__dirname, '..', filePath));
      if (!fs.existsSync(fullPath)) {
        return res.status(404).json({ message: 'Contract file not found on server' });
      }

      if (isDownload) {
        res.download(fullPath, request.contractDocument.name || `Contract_${request.crew?.fullName || 'crew'}.pdf`, (err) => {
          if (err) {
            console.error('[REQUEST CONTRACT DOWNLOAD] Error:', err);
            if (!res.headersSent) {
              res.status(500).json({ message: 'Error downloading contract file' });
            }
          }
        });
      } else {
        const fileExtension = path.extname(fullPath).toLowerCase();
        let contentType = 'application/pdf';

        if (fileExtension === '.doc' || fileExtension === '.docx') {
          contentType = 'application/msword';
        } else if (fileExtension === '.jpg' || fileExtension === '.jpeg') {
          contentType = 'image/jpeg';
        } else if (fileExtension === '.png') {
          contentType = 'image/png';
        }

        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `inline; filename="${request.contractDocument.name || 'contract.pdf'}"`);
        res.setHeader('Cache-Control', 'no-cache');

        const fileStream = fs.createReadStream(fullPath);
        fileStream.pipe(res);
      }
    } else {
      return res.status(404).json({ message: 'Contract file not available' });
    }

    // If we reach here, neither data nor URL was available
    if (!request.contractDocument.data && !request.contractDocument.url) {
      return res.status(404).json({
        message: 'Contract file not available',
        details: 'The contract document data is missing. Please contact support or re-upload the contract.'
      });
    }

    console.log(`[REQUEST CONTRACT VIEW] Admin ${req.user._id} accessed contract for request ${request._id}`);
  } catch (error) {
    console.error('[REQUEST CONTRACT VIEW] Error:', error);
    if (!res.headersSent) {
      res.status(500).json({ message: 'Server error', error: error.message });
    }
  }
});

// Request contract upload from client for a crew member
router.post('/requests/:id/request-contract-upload', checkPermission('requestRespond'), async (req, res) => {
  try {
    const { sendContractUploadRequestNotification } = require('../services/notificationService');

    const request = await ClientRequest.findById(req.params.id)
      .populate('client', 'companyName contactPerson email')
      .populate('crew', 'fullName rank nationality');

    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    if (!request.client || !request.crew) {
      return res.status(400).json({ message: 'Client or crew information is missing' });
    }

    // Mark that contract upload has been requested
    request.contractUploadRequested = true;
    request.contractUploadRequestedAt = new Date();
    request.contractUploadRequestedBy = req.user._id;
    await request.save();

    // Send notification to client
    try {
      console.log(`[REQUEST CONTRACT UPLOAD] Admin ${req.user._id} requesting contract upload`);
      console.log(`[REQUEST CONTRACT UPLOAD] Request ID: ${request._id}`);
      console.log(`[REQUEST CONTRACT UPLOAD] Client: ${request.client._id} (${request.client.companyName})`);
      console.log(`[REQUEST CONTRACT UPLOAD] Crew: ${request.crew._id} (${request.crew.fullName})`);

      await sendContractUploadRequestNotification(
        request.client,
        request.crew,
        request._id
      );

      console.log(`[AUDIT] Admin ${req.user._id} requested contract upload from client ${request.client._id} for crew ${request.crew._id}`);

      res.json({
        message: 'Contract upload request sent to client successfully',
        client: request.client.companyName,
        crew: request.crew.fullName,
        clientId: request.client._id,
        crewId: request.crew._id
      });
    } catch (notificationError) {
      console.error('[REQUEST CONTRACT UPLOAD] Notification error:', notificationError);
      console.error('[REQUEST CONTRACT UPLOAD] Error details:', {
        message: notificationError.message,
        stack: notificationError.stack,
        name: notificationError.name
      });
      res.status(500).json({
        message: 'Request sent but notification failed',
        error: notificationError.message,
        details: process.env.NODE_ENV === 'development' ? notificationError.stack : undefined
      });
    }
  } catch (error) {
    console.error('Request contract upload error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Request vessel assignment from client (after contract uploaded)
router.post('/requests/:id/request-vessel-assignment', checkPermission('requestRespond'), async (req, res) => {
  const startTime = Date.now();
  try {
    console.log('[REQUEST VESSEL ASSIGNMENT] Starting request:', {
      requestId: req.params.id,
      adminId: req.user?._id
    });

    // Fetch request without contractDocument and use lean for performance
    const request = await ClientRequest.findById(req.params.id)
      .select('-contractDocument') // Exclude large contract document field
      .maxTimeMS(5000) // 5 second timeout
      .lean();

    if (!request) {
      console.log('[REQUEST VESSEL ASSIGNMENT] Request not found:', req.params.id);
      return res.status(404).json({ message: 'Request not found' });
    }

    // Fetch client and crew separately in parallel (optimized)
    // Extract IDs from request (handle both ObjectId and populated objects)
    const requestClientIdRaw = request.client ? (typeof request.client === 'object' ? request.client._id || request.client : request.client) : null;
    const requestCrewIdRaw = request.crew ? (typeof request.crew === 'object' ? request.crew._id || request.crew : request.crew) : null;

    const [client, crew] = await Promise.all([
      requestClientIdRaw ? Client.findById(requestClientIdRaw)
        .select('companyName contactPerson email')
        .maxTimeMS(3000)
        .lean()
        .catch((err) => {
          console.warn('[REQUEST VESSEL ASSIGNMENT] Error fetching client:', err.message);
          return null;
        }) : Promise.resolve(null),
      requestCrewIdRaw ? Crew.findById(requestCrewIdRaw)
        .select('fullName rank nationality')
        .maxTimeMS(3000)
        .lean()
        .catch((err) => {
          console.warn('[REQUEST VESSEL ASSIGNMENT] Error fetching crew:', err.message);
          return null;
        }) : Promise.resolve(null)
    ]);

    // Attach populated data
    request.client = client;
    request.crew = crew;

    console.log('[REQUEST VESSEL ASSIGNMENT] Request found:', {
      requestId: request._id,
      status: request.status,
      vesselAssignmentRequested: request.vesselAssignmentRequested,
      hasClient: !!request.client,
      hasCrew: !!request.crew,
      clientId: requestClientIdRaw,
      crewId: requestCrewIdRaw
    });

    if (!request.client || !request.crew) {
      console.log('[REQUEST VESSEL ASSIGNMENT] Missing client or crew:', {
        hasClient: !!request.client,
        hasCrew: !!request.crew,
        clientId: requestClientIdRaw,
        crewId: requestCrewIdRaw,
        originalClient: request.client,
        originalCrew: request.crew
      });
      return res.status(400).json({
        message: 'Client or crew information is missing',
        details: {
          hasClient: !!request.client,
          hasCrew: !!request.crew
        }
      });
    }

    if (request.status !== 'contract_uploaded') {
      console.log('[REQUEST VESSEL ASSIGNMENT] Invalid status:', {
        currentStatus: request.status,
        requiredStatus: 'contract_uploaded',
        requestId: request._id
      });
      return res.status(400).json({
        message: `Can only request vessel assignment for contract_uploaded status. Current status: ${request.status}`,
        currentStatus: request.status,
        requiredStatus: 'contract_uploaded'
      });
    }

    // Check if already requested - but allow re-requesting if no notification exists (previous attempt failed)
    const Notification = require('../models/Notification');
    // Get clientId from populated client object
    const clientId = request.client?._id ? request.client._id.toString() : (requestClientIdRaw ? requestClientIdRaw.toString() : null);

    if (!clientId) {
      console.log('[REQUEST VESSEL ASSIGNMENT] Client ID is missing');
      return res.status(400).json({ message: 'Client ID is missing' });
    }

    if (request.vesselAssignmentRequested) {
      // Check if a notification actually exists for this request
      const existingNotification = await Notification.findOne({
        recipientType: 'client',
        recipientId: clientId,
        relatedId: request._id,
        type: 'client_request',
        relatedType: 'request'
      })
        .maxTimeMS(3000)
        .lean();

      if (existingNotification) {
        console.log('[REQUEST VESSEL ASSIGNMENT] Already requested with existing notification');
        return res.status(400).json({ message: 'Vessel assignment already requested' });
      } else {
        // Flag is set but no notification exists - previous attempt failed, allow retry
        console.log('[REQUEST VESSEL ASSIGNMENT] Flag set but no notification found - allowing retry');
        // Reset the flag using updateOne
        await ClientRequest.updateOne(
          { _id: req.params.id },
          { $set: { vesselAssignmentRequested: false } }
        ).maxTimeMS(2000);
      }
    }

    // Send notification to client first
    try {
      // Handle both populated and non-populated client
      const clientName = request.client?.companyName || 'Client';
      const crewName = request.crew?.fullName || 'Crew';
      const crewRank = request.crew?.rank || '';

      const notification = await Notification.create({
        recipientType: 'client',
        recipientId: clientId,
        recipientModel: 'Client', // Required field
        type: 'client_request', // Using valid enum value
        title: 'Please Assign Vessel',
        message: `Please proceed to assign the vessel for ${crewName}${crewRank ? ` (${crewRank})` : ''}. Contract document has been reviewed and approved.`,
        relatedId: request._id,
        relatedType: 'request', // Using valid enum value ('request' not 'client_request')
        priority: 'high',
        actionUrl: `/client/requests?status=contract_uploaded&requestId=${request._id}`
      });

      // Only mark as requested AFTER notification succeeds
      // Use updateOne instead of save() to avoid loading full document
      await ClientRequest.updateOne(
        { _id: req.params.id },
        {
          $set: {
            vesselAssignmentRequested: true,
            vesselAssignmentRequestedAt: new Date(),
            vesselAssignmentRequestedBy: req.user._id
          }
        }
      ).maxTimeMS(3000);

      const totalTime = Date.now() - startTime;
      console.log(`[AUDIT] Admin ${req.user._id} requested vessel assignment from client ${clientId} for crew ${request.crew?._id || request.crew} (completed in ${totalTime}ms)`);

      res.json({
        message: 'Vessel assignment request sent to client successfully',
        client: clientName,
        crew: crewName,
        clientId: clientId,
        crewId: request.crew?._id ? request.crew._id.toString() : request.crew.toString()
      });
    } catch (notificationError) {
      console.error('[REQUEST VESSEL ASSIGNMENT] Notification error:', notificationError);
      console.error('[REQUEST VESSEL ASSIGNMENT] Error details:', {
        message: notificationError.message,
        stack: notificationError.stack,
        errors: notificationError.errors
      });
      // Notification failed - don't set the flag, allow retry
      res.status(500).json({
        message: 'Failed to send vessel assignment request notification',
        error: notificationError.message,
        details: process.env.NODE_ENV === 'development' ? notificationError.stack : undefined
      });
    }
  } catch (error) {
    const totalTime = Date.now() - startTime;
    console.error(`[REQUEST VESSEL ASSIGNMENT] Error after ${totalTime}ms:`, {
      message: error.message,
      stack: error.stack,
      requestId: req.params.id,
      adminId: req.user?._id
    });

    // Return appropriate error status based on error type
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({
        message: 'Invalid request data',
        error: error.message
      });
    }

    res.status(500).json({
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? error.message : 'An unexpected error occurred'
    });
  }
});

// Assign vessel from request (Admin can assign vessel for any client)
router.post('/requests/:id/assign-vessel', checkPermission('requestRespond'), [
  body('vesselId').custom(isMongoId).withMessage('Valid vessel ID is required'),
  body('joiningDate').isISO8601().withMessage('Valid joining date is required'),
  body('joiningPort').optional().isString().trim(),
  body('joiningLocation').optional().isString().trim()
], async (req, res) => {
  try {
    console.log('[ADMIN ASSIGN VESSEL FROM REQUEST] Request received:', {
      requestId: req.params.id,
      adminId: req.user?._id,
      body: req.body
    });

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      console.log('[ADMIN ASSIGN VESSEL FROM REQUEST] Validation errors:', errors.array());
      return res.status(400).json({ errors: errors.array() });
    }

    const request = await ClientRequest.findById(req.params.id)
      .populate('crew', 'fullName rank')
      .populate('client', 'companyName');

    if (!request) {
      console.log('[ADMIN ASSIGN VESSEL FROM REQUEST] Request not found:', req.params.id);
      return res.status(404).json({ message: 'Request not found' });
    }

    // Allow vessel assignment from contract_uploaded status, will auto-set to onboarded
    if (request.status !== 'onboarded' && request.status !== 'contract_uploaded') {
      return res.status(400).json({
        message: 'Can only assign vessel to crew members with contract uploaded or onboarded status'
      });
    }

    if (request.vesselAssigned) {
      return res.status(400).json({
        message: 'Vessel already assigned for this request'
      });
    }

    const { vesselId, joiningDate, joiningPort, joiningLocation } = req.body;

    // Get client ID from request
    const clientId = request.client?._id ? request.client._id.toString() : request.client.toString();

    // Check if vessel exists and belongs to the client from the request
    const vessel = await Vessel.findById(vesselId);
    if (!vessel || vessel.client.toString() !== clientId) {
      return res.status(404).json({ message: 'Vessel not found or not assigned to the client company' });
    }

    // Check if crew exists
    const crew = await Crew.findById(request.crew._id);
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    // Check if crew is already assigned to a vessel for this client
    const existingAssignment = await CrewAssignment.findOne({
      crew: request.crew._id,
      client: clientId,
      status: { $in: ['Active', 'Pending Joining'] }
    });

    if (existingAssignment) {
      return res.status(400).json({
        message: 'Crew is already assigned to a vessel. Please use swap crew instead.'
      });
    }

    // Create assignment record
    const assignment = new CrewAssignment({
      crew: request.crew._id,
      vessel: vesselId,
      client: clientId,
      assignmentType: 'joining',
      joiningDate: new Date(joiningDate),
      joiningPort,
      joiningLocation,
      status: 'Active'
    });

    await assignment.save();

    // Update crew record
    crew.currentVessel = vesselId;
    crew.currentAssignment = assignment._id;
    crew.assignmentStatus = 'Assigned';
    await crew.save();

    // Update request with vessel assignment info and set status to onboarded
    request.vesselAssigned = true;
    request.assignedVessel = vesselId;
    request.assignedVesselName = vessel.name;
    request.assignedAt = new Date();
    request.assignedBy = req.user._id; // Admin who assigned
    request.joiningDate = new Date(joiningDate);
    request.joiningPort = joiningPort;
    request.joiningLocation = joiningLocation;
    // Auto-set status to onboarded when vessel is assigned
    if (request.status === 'contract_uploaded') {
      request.status = 'onboarded';
      request.onboardedAt = new Date();
      request.onboardedBy = req.user._id;
    }
    await request.save();

    // Send notification to client
    try {
      const Notification = require('../models/Notification');
      await Notification.create({
        recipientType: 'client',
        recipientId: clientId,
        type: 'vessel_assigned',
        title: 'Crew Assigned to Vessel',
        message: `The crew ${crew.fullName} (${crew.rank}) has been assigned to vessel ${vessel.name} by admin.`,
        relatedId: request._id,
        relatedType: 'client_request',
        priority: 'high',
        actionUrl: `/client/requests?status=onboarded&requestId=${request._id}`
      });
    } catch (notificationError) {
      console.error('Notification error:', notificationError);
    }

    res.json({
      message: 'Crew assigned to vessel successfully',
      request
    });
  } catch (error) {
    console.error('Admin assign vessel from request error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Export crew data
router.get('/export/crew', async (req, res) => {
  try {
    const { status, rank, nationality } = req.query;

    const query = {};
    if (status) query.status = status;
    if (rank) query.rank = rank;
    if (nationality) query.nationality = { $regex: nationality, $options: 'i' };

    // Use aggregation to support allowDiskUse for large sorts
    const crews = await Crew.aggregate([
      {
        $match: query
      },
      {
        $project: {
          documents: 0,
          internalComments: 0,
          adminNotes: 0
        }
      },
      {
        $sort: { submittedAt: -1 }
      }
    ], { allowDiskUse: true });

    // Convert to CSV format
    const csvHeader = 'Name,Email,Phone,Rank,Nationality,Location,DOB,Availability,Status,Priority,Submitted\n';
    const csvData = crews.map(crew =>
      `"${crew.fullName}","${crew.email}","${crew.phone}","${crew.rank}","${crew.nationality}","${crew.currentLocation}","${crew.dateOfBirth.toISOString().split('T')[0]}","${crew.availabilityDate.toISOString().split('T')[0]}","${crew.status}","${crew.priority}","${crew.submittedAt.toISOString().split('T')[0]}"`
    ).join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=crew-data.csv');
    res.send(csvHeader + csvData);
  } catch (error) {
    console.error('Export crew error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Assign crew to specific client shortlist (admin only)
router.post('/crew/:crewId/assign-client', [
  body('clientId').custom(isMongoId).withMessage('Valid client ID required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { crewId } = req.params;
    const { clientId } = req.body;

    const crew = await Crew.findById(crewId);
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    const client = await Client.findById(clientId);
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    // Add client to crew's shortlist if not already there
    if (!crew.clientShortlists.includes(clientId)) {
      crew.clientShortlists.push(clientId);
      await crew.save();
    }

    res.json({
      message: 'Crew assigned to client shortlist successfully',
      crew: {
        id: crew._id,
        name: crew.fullName,
        rank: crew.rank
      },
      client: {
        id: client._id,
        name: client.companyName
      }
    });
  } catch (error) {
    console.error('Assign crew to client error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Remove crew from specific client shortlist (admin only)
router.delete('/crew/:crewId/remove-client/:clientId', async (req, res) => {
  try {
    const { crewId, clientId } = req.params;

    const crew = await Crew.findById(crewId);
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    crew.clientShortlists = crew.clientShortlists.filter(
      id => id.toString() !== clientId
    );
    await crew.save();

    res.json({ message: 'Crew removed from client shortlist successfully' });
  } catch (error) {
    console.error('Remove crew from client error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all reminders
router.get('/reminders', async (req, res) => {
  try {
    const { status, priority, dueDate } = req.query;

    const query = {};
    if (status) query.status = status;
    if (priority) query.priority = priority;
    if (dueDate) {
      const date = new Date(dueDate);
      query.dueDate = { $lte: date };
    }

    const reminders = await Reminder.find(query)
      .populate('crewId', 'fullName rank')
      .populate('clientId', 'companyName contactPerson')
      .populate('createdBy', 'fullName')
      .populate('assignedTo', 'fullName')
      .sort({ dueDate: 1 });

    res.json(reminders);
  } catch (error) {
    console.error('Get reminders error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Create new reminder
router.post('/reminders', [
  body('title').notEmpty().withMessage('Title is required'),
  body('description').notEmpty().withMessage('Description is required'),
  body('dueDate').isISO8601().withMessage('Valid due date is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      title,
      description,
      crewId,
      clientId,
      priority = 'medium',
      dueDate,
      tags = [],
      notes
    } = req.body;

    const reminder = new Reminder({
      title,
      description,
      crewId: crewId || null,
      clientId: clientId || null,
      priority,
      dueDate: new Date(dueDate),
      tags,
      notes,
      createdBy: req.user ? req.user._id : null
    });

    await reminder.save();
    await reminder.populate('crewId', 'fullName rank');
    await reminder.populate('clientId', 'companyName contactPerson');

    res.status(201).json(reminder);
  } catch (error) {
    console.error('Create reminder error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update reminder status
router.patch('/reminders/:id/status', [
  body('status').isIn(['pending', 'completed', 'cancelled']).withMessage('Valid status required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { status } = req.body;

    const reminder = await Reminder.findById(id);
    if (!reminder) {
      return res.status(404).json({ message: 'Reminder not found' });
    }

    reminder.status = status;
    if (status === 'completed') {
      reminder.completedAt = new Date();
      reminder.completedBy = req.user._id;
    }

    await reminder.save();
    res.json(reminder);
  } catch (error) {
    console.error('Update reminder status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete reminder
router.delete('/reminders/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const reminder = await Reminder.findById(id);
    if (!reminder) {
      return res.status(404).json({ message: 'Reminder not found' });
    }

    await Reminder.findByIdAndDelete(id);
    res.json({ message: 'Reminder deleted successfully' });
  } catch (error) {
    console.error('Delete reminder error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get admin settings
router.get('/settings', async (req, res) => {
  try {
    // Return default settings structure
    const defaultSettings = {
      profile: {
        name: req.user.fullName || '',
        email: req.user.email || '',
        phone: req.user.phone || '',
        role: req.user.role || 'admin'
      },
      notifications: {
        emailNotifications: true,
        smsNotifications: false,
        pushNotifications: true,
        reminderNotifications: true
      },
      system: {
        autoBackup: true,
        dataRetention: '1year',
        sessionTimeout: '30min',
        maintenanceMode: false
      },
      security: {
        twoFactorAuth: false,
        passwordExpiry: '90days',
        loginAttempts: 5,
        ipWhitelist: []
      }
    };

    res.json(defaultSettings);
  } catch (error) {
    console.error('Get settings error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update admin settings
router.put('/settings', async (req, res) => {
  try {
    const { profile, notifications, system, security } = req.body;

    // Update admin profile if provided
    if (profile) {
      const updateData = {};
      if (profile.name) updateData.fullName = profile.name;
      if (profile.email) updateData.email = profile.email;
      if (profile.phone) updateData.phone = profile.phone;
      if (profile.role) updateData.role = profile.role;

      if (Object.keys(updateData).length > 0) {
        await Admin.findByIdAndUpdate(req.user._id, updateData);
      }
    }

    // For now, just return success - in a real app, you'd save these to a settings collection
    res.json({
      message: 'Settings updated successfully',
      settings: { profile, notifications, system, security }
    });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// WhatsApp Integration Routes
router.get('/whatsapp/status', async (req, res) => {
  try {
    res.json({
      isReady: whatsappService.isClientReady(),
      qrCode: whatsappService.getQRCode()
    });
  } catch (error) {
    console.error('Get WhatsApp status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/whatsapp/initialize', async (req, res) => {
  try {
    await whatsappService.initialize();
    res.json({ message: 'WhatsApp service initialized' });
  } catch (error) {
    console.error('Initialize WhatsApp error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/whatsapp/send-test', [
  body('phoneNumber').notEmpty().withMessage('Phone number is required'),
  body('message').notEmpty().withMessage('Message is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { phoneNumber, message } = req.body;

    if (!whatsappService.isClientReady()) {
      return res.status(400).json({ message: 'WhatsApp client is not ready' });
    }

    await whatsappService.sendMessage(phoneNumber, message);
    res.json({ message: 'Test message sent successfully' });
  } catch (error) {
    console.error('Send test WhatsApp message error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get reports data
router.get('/reports', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    console.log('Reports request params:', { startDate, endDate });

    // Build date filter
    const dateFilter = {};
    if (startDate) dateFilter.$gte = new Date(startDate);
    if (endDate) dateFilter.$lte = new Date(endDate);

    console.log('Date filter:', dateFilter);

    // Get crew statistics
    const crewMatchFilter = Object.keys(dateFilter).length > 0 ? { submittedAt: dateFilter } : {};
    console.log('Crew match filter:', crewMatchFilter);

    const crewStats = await Crew.aggregate([
      { $match: crewMatchFilter },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 }
        }
      }
    ]);

    const crewStatsObj = crewStats.reduce((acc, stat) => {
      acc[stat._id] = stat.count;
      return acc;
    }, {});

    // Get client statistics
    const clientMatchFilter = Object.keys(dateFilter).length > 0 ? { createdAt: dateFilter } : {};
    console.log('Client match filter:', clientMatchFilter);

    const clientStats = await Client.aggregate([
      { $match: clientMatchFilter },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 }
        }
      }
    ]);

    const clientStatsObj = clientStats.reduce((acc, stat) => {
      acc[stat._id] = stat.count;
      return acc;
    }, {});

    // Get request statistics
    const requestMatchFilter = Object.keys(dateFilter).length > 0 ? { requestedAt: dateFilter } : {};
    console.log('Request match filter:', requestMatchFilter);

    const requestStats = await ClientRequest.aggregate([
      { $match: requestMatchFilter },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 }
        }
      }
    ]);

    const requestStatsObj = requestStats.reduce((acc, stat) => {
      acc[stat._id] = stat.count;
      return acc;
    }, {});

    // Get total counts
    const totalCrew = await Crew.countDocuments();
    const totalClients = await Client.countDocuments();
    const totalRequests = await ClientRequest.countDocuments();

    console.log('Aggregation results:', {
      crewStats,
      clientStats,
      requestStats,
      totalCrew,
      totalClients,
      totalRequests
    });

    // Get additional client stats
    const activeClients = await Client.countDocuments({ isActive: true });
    const inactiveClients = await Client.countDocuments({ isActive: false });

    // Get crew priority count
    const priorityCrew = await Crew.countDocuments({ priority: true });

    const responseData = {
      crewStats: {
        total: totalCrew,
        approved: crewStatsObj.approved || 0,
        pending: crewStatsObj.pending || 0,
        rejected: crewStatsObj.rejected || 0,
        missingDocs: crewStatsObj.missing_docs || 0,
        priority: priorityCrew
      },
      clientStats: {
        total: totalClients,
        active: activeClients,
        inactive: inactiveClients,
        newThisMonth: 0, // TODO: Calculate based on date
        totalRequests: totalRequests
      },
      requestStats: {
        total: totalRequests,
        pending: requestStatsObj.pending || 0,
        approved: requestStatsObj.approved || 0,
        rejected: requestStatsObj.rejected || 0,
        completed: requestStatsObj.completed || 0
      },
      monthlyData: []
    };

    console.log('Final response data:', responseData);
    res.json(responseData);
  } catch (error) {
    console.error('Get reports error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Export reports
router.get('/reports/export', async (req, res) => {
  try {
    const { type, startDate, endDate } = req.query;

    // Build date filter
    const dateFilter = {};
    if (startDate) dateFilter.$gte = new Date(startDate);
    if (endDate) dateFilter.$lte = new Date(endDate);

    let data = [];
    let filename = '';
    let worksheetName = '';

    switch (type) {
      case 'crew':
        data = await Crew.find(Object.keys(dateFilter).length > 0 ? { submittedAt: dateFilter } : {})
          .select('fullName email phone rank nationality status submittedAt')
          .lean();
        filename = 'crew-report';
        worksheetName = 'Crew Members';
        break;

      case 'clients':
        const clientFilter = Object.keys(dateFilter).length > 0 ? { createdAt: dateFilter } : {};
        data = await Client.find(clientFilter)
          .select('companyName contactPerson email phone isActive createdAt')
          .lean();
        filename = 'clients-report';
        worksheetName = 'Clients';
        break;

      case 'requests':
        const requestFilter = Object.keys(dateFilter).length > 0 ? { requestedAt: dateFilter } : {};
        data = await ClientRequest.find(requestFilter)
          .populate('client', 'companyName contactPerson')
          .populate('crew', 'fullName rank')
          .select('requestType status message requestedAt respondedAt')
          .lean();
        filename = 'requests-report';
        worksheetName = 'Requests';
        break;

      default:
        // Overview report with all data
        const crewData = await Crew.find().select('fullName rank nationality status submittedAt').lean();
        const clientData = await Client.find().select('companyName contactPerson isActive createdAt').lean();
        const requestData = await ClientRequest.find()
          .populate('client', 'companyName')
          .populate('crew', 'fullName rank')
          .select('requestType status requestedAt')
          .lean();

        data = {
          'Crew Members': crewData,
          'Clients': clientData,
          'Requests': requestData
        };
        filename = 'overview-report';
    }

    // Create Excel workbook
    const workbook = XLSX.utils.book_new();

    if (type === 'overview') {
      // Multiple sheets for overview
      Object.keys(data).forEach(sheetName => {
        const worksheet = XLSX.utils.json_to_sheet(data[sheetName]);
        XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
      });
    } else {
      // Single sheet for specific reports
      const worksheet = XLSX.utils.json_to_sheet(data);
      XLSX.utils.book_append_sheet(workbook, worksheet, worksheetName);
    }

    // Generate Excel buffer
    const excelBuffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    // Set headers for Excel download
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}-${new Date().toISOString().split('T')[0]}.xlsx"`);
    res.send(excelBuffer);

  } catch (error) {
    console.error('Export reports error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get screening analytics
router.get('/screening-analytics', adminAuth, async (req, res) => {
  try {
    console.log('Fetching screening analytics...');

    // Get recent screening submissions (last 30 days)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const recentSubmissions = await Crew.find({
      createdAt: { $gte: thirtyDaysAgo }
    })
      .select('fullName nationality rank status createdAt')
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    // Get status distribution
    const statusDistribution = await Crew.aggregate([
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 }
        }
      }
    ]);

    // Convert to object format
    const statusDist = {};
    statusDistribution.forEach(item => {
      statusDist[item._id] = item.count;
    });

    // Get country distribution
    const countryDistribution = await Crew.aggregate([
      {
        $group: {
          _id: '$nationality',
          count: { $sum: 1 }
        }
      },
      {
        $sort: { count: -1 }
      },
      {
        $limit: 10
      }
    ]);

    // Convert to object format
    const countryDist = {};
    countryDistribution.forEach(item => {
      countryDist[item._id] = item.count;
    });

    // Get monthly trends (last 6 months)
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

    const monthlyTrends = await Crew.aggregate([
      {
        $match: {
          createdAt: { $gte: sixMonthsAgo }
        }
      },
      {
        $group: {
          _id: {
            year: { $year: '$createdAt' },
            month: { $month: '$createdAt' }
          },
          count: { $sum: 1 }
        }
      },
      {
        $sort: { '_id.year': 1, '_id.month': 1 }
      }
    ]);

    // Format recent submissions for frontend
    const formattedSubmissions = recentSubmissions.map(crew => ({
      crewName: crew.fullName,
      nationality: crew.nationality,
      rank: crew.rank,
      status: crew.status,
      submittedAt: crew.createdAt
    }));

    const analytics = {
      recentSubmissions: formattedSubmissions,
      statusDistribution: statusDist,
      countryDistribution: countryDist,
      monthlyTrends: monthlyTrends
    };

    console.log('Screening analytics data:', analytics);
    res.json(analytics);

  } catch (error) {
    console.error('Screening analytics error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// ==================== FLEET & VESSEL MANAGEMENT ====================

// Create Fleet (Admin only)
// Note: Fleet only has 'country' field, 'name' field is not used/required
router.post('/fleets', checkPermission('fleetVesselCreate'), [
  body('country')
    .optional()
    .trim(),
  body('clientId')
    .notEmpty()
    .withMessage('Client ID is required')
    .custom((value) => {
      console.log('[FLEET CREATE] Validating clientId:', value, 'isValid:', isMongoId(value));
      if (!isMongoId(value)) {
        throw new Error('Valid client ID is required');
      }
      return true;
    })
  // No validation for 'name' field - Fleet model doesn't use 'name'
  // If 'name' is sent in the request, it will be ignored
], async (req, res) => {
  try {
    console.log('[FLEET CREATE] Request received:', {
      body: req.body,
      country: req.body.country,
      clientId: req.body.clientId,
      clientIdType: typeof req.body.clientId
    });

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      console.log('[FLEET CREATE] Validation errors:', JSON.stringify(errors.array(), null, 2));
      return res.status(400).json({
        message: 'Validation failed',
        errors: errors.array()
      });
    }

    // Trim country manually as well
    // Extract only the fields we need - ignore 'name' if sent
    const { country, clientId } = req.body;
    const trimmedCountry = country ? country.trim() : '';

    // Check if client exists
    const client = await Client.findById(clientId);
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    // Check if fleet with same country already exists for this client (only if country is provided)
    if (trimmedCountry) {
      const existingFleet = await Fleet.findOne({ country: trimmedCountry, client: clientId });
      if (existingFleet) {
        return res.status(400).json({ message: 'Fleet with this country already exists for this client' });
      }
    }

    const fleet = new Fleet({
      country: trimmedCountry,
      client: clientId
    });

    await fleet.save();

    res.status(201).json({
      message: 'Fleet created successfully',
      fleet
    });
  } catch (error) {
    console.error('Create fleet error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all fleets (requires fleetVesselView permission)
router.get('/fleets', checkPermission('fleetVesselView'), async (req, res) => {
  try {
    const { clientId, isActive } = req.query;

    const query = {};
    if (clientId) query.client = clientId;
    if (isActive !== undefined) query.isActive = isActive === 'true';

    const fleets = await Fleet.find(query)
      .populate('client', 'companyName contactPerson email')
      .sort({ createdAt: -1 });

    res.json({ fleets });
  } catch (error) {
    console.error('Get fleets error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get fleet by ID (Admin only)
router.get('/fleets/:id', async (req, res) => {
  try {
    const fleet = await Fleet.findById(req.params.id)
      .populate('client', 'companyName contactPerson email')
      .populate({
        path: 'vessels',
        model: 'Vessel'
      });

    if (!fleet) {
      return res.status(404).json({ message: 'Fleet not found' });
    }

    res.json(fleet);
  } catch (error) {
    console.error('Get fleet error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update Fleet (Admin only)
router.patch('/fleets/:id', checkPermission('fleetVesselEdit'), [
  body('country').optional().notEmpty().trim(),
  body('isActive').optional().isBoolean()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { country, isActive } = req.body;
    const fleet = await Fleet.findById(req.params.id);

    if (!fleet) {
      return res.status(404).json({ message: 'Fleet not found' });
    }

    if (country) {
      // Check if fleet with same country already exists for this client
      const existingFleet = await Fleet.findOne({ country, client: fleet.client, _id: { $ne: fleet._id } });
      if (existingFleet) {
        return res.status(400).json({ message: 'Fleet with this country already exists for this client' });
      }
      fleet.country = country.trim();
    }
    if (isActive !== undefined) fleet.isActive = isActive;

    await fleet.save();

    res.json({
      message: 'Fleet updated successfully',
      fleet
    });
  } catch (error) {
    console.error('Update fleet error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete Fleet (Admin only)
router.delete('/fleets/:id', checkPermission('fleetVesselDelete'), async (req, res) => {
  try {
    const fleet = await Fleet.findById(req.params.id);
    if (!fleet) {
      return res.status(404).json({ message: 'Fleet not found' });
    }

    // Check if fleet has vessels
    const vesselCount = await Vessel.countDocuments({ fleet: fleet._id });
    if (vesselCount > 0) {
      return res.status(400).json({
        message: `Cannot delete fleet. It has ${vesselCount} vessel(s) assigned. Please remove or reassign vessels first.`
      });
    }

    await Fleet.findByIdAndDelete(req.params.id);

    res.json({ message: 'Fleet deleted successfully' });
  } catch (error) {
    console.error('Delete fleet error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Create Vessel (Admin only)
router.post('/vessels', checkPermission('fleetVesselCreate'), [
  body('name').notEmpty().trim().withMessage('Vessel name is required'),
  body('fleetId')
    .optional({ values: 'falsy' })
    .custom((value) => {
      // If value is provided, it must be a valid MongoDB ObjectId
      if (value !== undefined && value !== null && value !== '') {
        if (!isMongoId(value)) {
          throw new Error('Valid fleet ID is required if provided');
        }
      }
      return true;
    })
    .withMessage('Valid fleet ID is required if provided'),
  body('clientId')
    .optional({ values: 'falsy' })
    .custom((value) => {
      // If value is provided, it must be a valid MongoDB ObjectId
      if (value !== undefined && value !== null && value !== '') {
        if (!isMongoId(value)) {
          throw new Error('Valid client ID is required if provided');
        }
      }
      return true;
    })
    .withMessage('Valid client ID is required if provided'),
  body('mmsi').optional().isString().trim(),
  body('imo').optional().isString().trim(),
  body('callSign').optional({ values: 'falsy' }).isString().trim(),
  body('flagState').optional({ values: 'falsy' }).isString().trim(),
  body('portOfRegistry').optional({ values: 'falsy' }).isString().trim(),
  body('classSociety').optional({ values: 'falsy' }).isString().trim(),
  body('yearBuilt').optional({ values: 'falsy' }).isInt({ min: 1700, max: 2100 }),
  body('placeBuilt').optional({ values: 'falsy' }).isString().trim(),
  body('registeredOwner').optional({ values: 'falsy' }).isString().trim(),
  body('loginUserId').optional({ values: 'falsy' }).isString().trim(),
  body('vesselType').optional().isString().trim(),
  body('status').optional().isIn(['Active', 'In Maintenance', 'Archived']),
  body('password').optional().isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  body('createdBy')
    .optional({ values: 'falsy' }) // Allow undefined, null, empty string
    .custom((value) => {
      // If value is provided, it must be a valid MongoDB ObjectId
      if (value !== undefined && value !== null && value !== '') {
        if (!isMongoId(value)) {
          throw new Error('Valid staff ID is required if provided');
        }
      }
      return true;
    })
    .withMessage('Valid staff ID is required if provided'),
  body('crewingStaff')
    .optional({ values: 'falsy' })
    .custom((value) => {
      if (value !== undefined && value !== null && value !== '' && !isMongoId(value)) {
        throw new Error('Valid crewing staff ID is required if provided');
      }
      return true;
    }),
  body('technicalStaff')
    .optional({ values: 'falsy' })
    .custom((value) => {
      if (value !== undefined && value !== null && value !== '' && !isMongoId(value)) {
        throw new Error('Valid technical staff ID is required if provided');
      }
      return true;
    }),
  body('logConfig.hasGenerator3').optional().isBoolean(),
  body('logConfig.vlsfoEnabled').optional().isBoolean(),
  body('logConfig.cylinderOilEnabled').optional().isBoolean(),
  body('logConfig.sludgeTankCapacityM3').optional().isFloat({ min: 0 })
], async (req, res) => {
  try {
    // Log the raw request body first
    console.log('[VESSEL CREATE] Raw request body:', JSON.stringify(req.body, null, 2));

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      console.error('[VESSEL CREATE] Validation errors:', errors.array());
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      name,
      fleetId,
      clientId,
      mmsi,
      imo,
      callSign,
      flagState,
      portOfRegistry,
      classSociety,
      yearBuilt,
      placeBuilt,
      registeredOwner,
      loginUserId,
      vesselType,
      status = 'Active',
      createdBy,
      crewingStaff,
      technicalStaff,
      password,
      logConfig = {}
    } = req.body;

    console.log('[VESSEL CREATE] Extracted values:', {
      name,
      fleetId,
      clientId,
      createdBy,
      createdByType: typeof createdBy,
      createdByValue: createdBy,
      fullBody: JSON.stringify(req.body, null, 2)
    });

    let clientIdToUse = null;
    let fleetIdToUse = null;

    // If fleetId is provided, get client from fleet
    if (fleetId) {
      const fleet = await Fleet.findById(fleetId);
      if (!fleet) {
        return res.status(404).json({ message: 'Fleet not found' });
      }
      clientIdToUse = fleet.client;
      fleetIdToUse = fleetId;

      // Check if vessel with same name already exists in this fleet
      const existingVessel = await Vessel.findOne({ name, fleet: fleetId });
      if (existingVessel) {
        return res.status(400).json({ message: 'Vessel with this name already exists in this fleet' });
      }
    } else if (clientId) {
      // If no fleetId but clientId is provided, use clientId directly
      const client = await Client.findById(clientId);
      if (!client) {
        return res.status(404).json({ message: 'Client not found' });
      }
      clientIdToUse = clientId;

      // Check if vessel with same name already exists for this client (without fleet)
      const existingVessel = await Vessel.findOne({ name, client: clientId, fleet: null });
      if (existingVessel) {
        return res.status(400).json({ message: 'Vessel with this name already exists for this client' });
      }
    } else {
      // Neither fleetId nor clientId provided
      return res.status(400).json({ message: 'Either fleet ID or client ID is required' });
    }

    const rawLoginForId =
      loginUserId !== undefined && loginUserId !== null && String(loginUserId).trim()
        ? String(loginUserId).trim()
        : '';
    const loginIdNormalized = rawLoginForId ? rawLoginForId.toLowerCase() : undefined;
    if (loginIdNormalized) {
      const taken = await Vessel.findOne({ loginUserId: loginIdNormalized });
      if (taken) {
        return res.status(400).json({ message: 'User ID is already assigned to another vessel' });
      }
    }

    let yearBuiltVal;
    if (yearBuilt !== undefined && yearBuilt !== null && yearBuilt !== '') {
      const n = Number(yearBuilt);
      if (!Number.isNaN(n)) yearBuiltVal = n;
    }

    // Build vessel object
    const vesselData = {
      name,
      client: clientIdToUse,
      mmsi,
      imo,
      callSign: callSign !== undefined && callSign !== null ? String(callSign).trim() : undefined,
      flagState: flagState !== undefined && flagState !== null ? String(flagState).trim() : undefined,
      portOfRegistry: portOfRegistry !== undefined && portOfRegistry !== null ? String(portOfRegistry).trim() : undefined,
      classSociety: classSociety !== undefined && classSociety !== null ? String(classSociety).trim() : undefined,
      placeBuilt: placeBuilt !== undefined && placeBuilt !== null ? String(placeBuilt).trim() : undefined,
      registeredOwner: registeredOwner !== undefined && registeredOwner !== null ? String(registeredOwner).trim() : undefined,
      loginUserId: loginIdNormalized,
      vesselType,
      status,
      logConfig: {
        hasGenerator3: !!logConfig.hasGenerator3,
        vlsfoEnabled: !!logConfig.vlsfoEnabled,
        cylinderOilEnabled: !!logConfig.cylinderOilEnabled,
        sludgeTankCapacityM3: Number(logConfig.sludgeTankCapacityM3 || 0)
      }
    };
    if (yearBuiltVal !== undefined) {
      vesselData.yearBuilt = yearBuiltVal;
    }

    // Only include fleet if it was provided
    if (fleetIdToUse) {
      vesselData.fleet = fleetIdToUse;
    }

    const crewingId = crewingStaff && String(crewingStaff).trim() ? String(crewingStaff).trim() : null;
    const technicalId = technicalStaff && String(technicalStaff).trim() ? String(technicalStaff).trim() : null;
    if (crewingId || technicalId) {
      const v = await validateVesselStaffForClient(clientIdToUse, crewingId, technicalId);
      if (!v.ok) {
        return res.status(400).json({ message: v.message });
      }
      if (crewingId) vesselData.crewingStaff = crewingId;
      if (technicalId) vesselData.technicalStaff = technicalId;
    }

    // Add createdBy if provided (validation already ensures it's a valid ObjectId if provided)
    if (createdBy && typeof createdBy === 'string' && createdBy.trim()) {
      vesselData.createdBy = createdBy.trim();
      console.log('[VESSEL CREATE] ✓ Adding createdBy to vessel:', createdBy);
    } else if (crewingId) {
      vesselData.createdBy = crewingId;
      console.log('[VESSEL CREATE] ✓ createdBy synced from crewingStaff');
    } else {
      console.log('[VESSEL CREATE] ✗ No createdBy provided. Value:', createdBy, 'Type:', typeof createdBy);
    }

    console.log('[VESSEL CREATE] Vessel data object:', JSON.stringify(vesselData, null, 2));

    const { nextVesselCode } = require('../services/referenceIdService');
    vesselData.vesselCode = await nextVesselCode(clientIdToUse);

    const vessel = new Vessel(vesselData);

    console.log('[VESSEL CREATE] Vessel object before save:', {
      name: vessel.name,
      createdBy: vessel.createdBy,
      createdByType: typeof vessel.createdBy,
      vesselData: JSON.stringify(vessel.toObject(), null, 2)
    });

    await vessel.save();

    console.log('[VESSEL CREATE] Vessel saved. Checking saved vessel...');

    // Refresh the vessel to ensure all fields are included
    const savedVessel = await Vessel.findById(vessel._id);

    console.log('[VESSEL CREATE] Vessel saved, createdBy in saved vessel:', savedVessel.createdBy);
    console.log('[VESSEL CREATE] Full saved vessel:', JSON.stringify(savedVessel.toObject(), null, 2));

    // Create VesselUser if password is provided
    if (password && password.trim()) {
      let vesselUserEmail;
      if (rawLoginForId) {
        vesselUserEmail = rawLoginForId.includes('@')
          ? rawLoginForId.toLowerCase()
          : `${rawLoginForId
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, '.')
            .replace(/^\.+|\.+$/g, '') || 'user'}@vessel.local`;
      } else {
        vesselUserEmail = `${name.toLowerCase().replace(/\s+/g, '.')}@vessel.local`;
      }

      let emailCandidate = vesselUserEmail;
      let suffix = 0;
      while (await VesselUser.findOne({ email: emailCandidate })) {
        suffix += 1;
        const at = emailCandidate.lastIndexOf('@');
        const local = at === -1 ? emailCandidate : emailCandidate.slice(0, at);
        const domain = at === -1 ? 'vessel.local' : emailCandidate.slice(at + 1);
        emailCandidate = `${local}.${suffix}@${domain}`;
        if (suffix > 100) {
          return res.status(400).json({ message: 'Could not allocate a unique vessel login email' });
        }
      }
      vesselUserEmail = emailCandidate;

      const existingVesselUser = await VesselUser.findOne({ vessel: savedVessel._id, isActive: true });

      if (!existingVesselUser) {
        const vesselUser = new VesselUser({
          email: vesselUserEmail,
          password: password.trim(),
          fullName: `${name} Master`,
          role: 'Vessel Master',
          vessel: savedVessel._id,
          isActive: true
        });

        await vesselUser.save();
        console.log('[VESSEL CREATE] VesselUser created for vessel:', savedVessel.name);
      } else {
        existingVesselUser.password = password.trim();
        await existingVesselUser.save();
        console.log('[VESSEL CREATE] VesselUser password updated for vessel:', savedVessel.name);
      }
    }

    res.status(201).json({
      message: 'Vessel created successfully',
      vessel: savedVessel
    });
  } catch (error) {
    console.error('Create vessel error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all vessels (Admin only)
router.get('/vessels', checkPermission('fleetVesselView'), async (req, res) => {
  try {
    const { fleetId, clientId, status } = req.query;

    const query = {};
    if (fleetId) query.fleet = fleetId;
    if (clientId) query.client = clientId;
    if (status) query.status = status;

    const vessels = await Vessel.find(query)
      .populate('fleet', 'name')
      .populate('client', 'companyName contactPerson email')
      .populate('crewingStaff', 'fullName email department departmentCategory')
      .populate('technicalStaff', 'fullName email department departmentCategory')
      .populate('createdBy', 'fullName email')
      .sort({ createdAt: -1 });

    // Debug: Log vessels with createdBy
    if (vessels.length > 0) {
      console.log('[VESSEL FETCH] Fetched vessels, sample createdBy:', vessels.slice(0, 3).map(v => ({
        name: v.name,
        createdBy: v.createdBy,
        createdByType: typeof v.createdBy
      })));
    }

    res.json({ vessels });
  } catch (error) {
    console.error('Get vessels error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get vessel by ID (Admin only)
router.get('/vessels/:id([0-9a-fA-F]{24})', async (req, res) => {
  try {
    const vessel = await Vessel.findById(req.params.id)
      .populate('fleet', 'name description')
      .populate('client', 'companyName contactPerson email')
      .populate('crewingStaff', 'fullName email department departmentCategory')
      .populate('technicalStaff', 'fullName email department departmentCategory')
      .populate('createdBy', 'fullName email');

    if (!vessel) {
      return res.status(404).json({ message: 'Vessel not found' });
    }

    res.json(vessel);
  } catch (error) {
    console.error('Get vessel error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update Vessel (Admin only)
router.patch('/vessels/:id([0-9a-fA-F]{24})', checkPermission('fleetVesselEdit'), [
  body('name').optional().notEmpty().trim(),
  body('mmsi').optional().isString().trim(),
  body('imo').optional().isString().trim(),
  body('callSign').optional({ values: 'falsy' }).isString().trim(),
  body('flagState').optional({ values: 'falsy' }).isString().trim(),
  body('portOfRegistry').optional({ values: 'falsy' }).isString().trim(),
  body('classSociety').optional({ values: 'falsy' }).isString().trim(),
  body('yearBuilt')
    .optional({ values: 'null' })
    .custom((value) => value === null || value === undefined || value === '' || (Number.isInteger(Number(value)) && Number(value) >= 1700 && Number(value) <= 2100))
    .withMessage('Year built must be between 1700 and 2100'),
  body('placeBuilt').optional({ values: 'falsy' }).isString().trim(),
  body('registeredOwner').optional({ values: 'falsy' }).isString().trim(),
  body('loginUserId').optional({ values: 'falsy' }).isString().trim(),
  body('vesselType').optional().isString().trim(),
  body('fleetId').optional().custom(isMongoId).withMessage('Valid fleet ID is required'),
  body('status').optional().isIn(['Active', 'In Maintenance', 'Archived']),
  body('password').optional().isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  body('createdBy').optional().custom((value) => {
    if (value === null || value === undefined || value === '') return true;
    return isMongoId(value);
  }).withMessage('Valid staff ID is required if provided'),
  body('crewingStaff').optional().custom((value) => {
    if (value === null || value === undefined || value === '') return true;
    return isMongoId(value);
  }).withMessage('Valid crewing staff ID is required if provided'),
  body('technicalStaff').optional().custom((value) => {
    if (value === null || value === undefined || value === '') return true;
    return isMongoId(value);
  }).withMessage('Valid technical staff ID is required if provided'),
  body('logConfig.hasGenerator3').optional().isBoolean(),
  body('logConfig.vlsfoEnabled').optional().isBoolean(),
  body('logConfig.cylinderOilEnabled').optional().isBoolean(),
  body('logConfig.sludgeTankCapacityM3').optional().isFloat({ min: 0 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      name,
      mmsi,
      imo,
      callSign,
      flagState,
      portOfRegistry,
      classSociety,
      yearBuilt,
      placeBuilt,
      registeredOwner,
      loginUserId,
      vesselType,
      fleetId,
      status,
      createdBy,
      crewingStaff,
      technicalStaff,
      password,
      logConfig
    } = req.body;
    const vessel = await Vessel.findById(req.params.id);

    if (!vessel) {
      return res.status(404).json({ message: 'Vessel not found' });
    }

    if (name) vessel.name = name;
    if (mmsi !== undefined) vessel.mmsi = mmsi;
    if (imo !== undefined) vessel.imo = imo;
    if (callSign !== undefined) vessel.callSign = callSign ? String(callSign).trim() : undefined;
    if (flagState !== undefined) vessel.flagState = flagState ? String(flagState).trim() : undefined;
    if (portOfRegistry !== undefined) vessel.portOfRegistry = portOfRegistry ? String(portOfRegistry).trim() : undefined;
    if (classSociety !== undefined) vessel.classSociety = classSociety ? String(classSociety).trim() : undefined;
    if (yearBuilt !== undefined) {
      if (yearBuilt === null || yearBuilt === '') {
        vessel.yearBuilt = undefined;
      } else {
        const n = Number(yearBuilt);
        vessel.yearBuilt = Number.isNaN(n) ? undefined : n;
      }
    }
    if (placeBuilt !== undefined) vessel.placeBuilt = placeBuilt ? String(placeBuilt).trim() : undefined;
    if (registeredOwner !== undefined) vessel.registeredOwner = registeredOwner ? String(registeredOwner).trim() : undefined;
    if (loginUserId !== undefined) {
      const raw = loginUserId === null || loginUserId === '' ? '' : String(loginUserId).trim();
      const normalized = raw ? raw.toLowerCase() : undefined;
      if (normalized) {
        const taken = await Vessel.findOne({ loginUserId: normalized, _id: { $ne: vessel._id } });
        if (taken) {
          return res.status(400).json({ message: 'User ID is already assigned to another vessel' });
        }
        vessel.loginUserId = normalized;
      } else {
        vessel.loginUserId = undefined;
      }
    }
    if (vesselType !== undefined) vessel.vesselType = vesselType;
    if (status) vessel.status = status;
    if (logConfig) {
      vessel.logConfig = vessel.logConfig || {};
      if (logConfig.hasGenerator3 !== undefined) vessel.logConfig.hasGenerator3 = !!logConfig.hasGenerator3;
      if (logConfig.vlsfoEnabled !== undefined) vessel.logConfig.vlsfoEnabled = !!logConfig.vlsfoEnabled;
      if (logConfig.cylinderOilEnabled !== undefined) vessel.logConfig.cylinderOilEnabled = !!logConfig.cylinderOilEnabled;
      if (logConfig.sludgeTankCapacityM3 !== undefined) vessel.logConfig.sludgeTankCapacityM3 = Number(logConfig.sludgeTankCapacityM3 || 0);
    }

    // Handle crewingStaff / technicalStaff
    if (crewingStaff !== undefined) {
      if (crewingStaff === null || crewingStaff === '') {
        vessel.crewingStaff = undefined;
        if (createdBy === undefined) {
          vessel.createdBy = undefined;
        }
      } else {
        const v = await validateVesselStaffForClient(vessel.client, crewingStaff, null);
        if (!v.ok) {
          return res.status(400).json({ message: v.message });
        }
        vessel.crewingStaff = crewingStaff;
        if (createdBy === undefined) {
          vessel.createdBy = crewingStaff;
        }
      }
    }
    if (technicalStaff !== undefined) {
      if (technicalStaff === null || technicalStaff === '') {
        vessel.technicalStaff = undefined;
      } else {
        const v = await validateVesselStaffForClient(vessel.client, null, technicalStaff);
        if (!v.ok) {
          return res.status(400).json({ message: v.message });
        }
        vessel.technicalStaff = technicalStaff;
      }
    }

    // Handle createdBy update (can be set to null to clear it)
    if (createdBy !== undefined) {
      if (createdBy === null || createdBy === '') {
        vessel.createdBy = undefined; // Clear createdBy
      } else {
        vessel.createdBy = createdBy;
      }
      console.log('[VESSEL UPDATE] Updating createdBy:', {
        vesselId: vessel._id,
        createdBy: vessel.createdBy
      });
    }

    // Handle fleet transfer
    if (fleetId) {
      const newFleet = await Fleet.findById(fleetId);
      if (!newFleet) {
        return res.status(404).json({ message: 'Fleet not found' });
      }
      // Ensure the new fleet belongs to the same client
      if (newFleet.client.toString() !== vessel.client.toString()) {
        return res.status(400).json({ message: 'Cannot transfer vessel to a fleet from a different client' });
      }
      vessel.fleet = fleetId;
    }

    await vessel.save();

    // Update VesselUser password if provided
    if (password && password.trim()) {
      const vesselUser = await VesselUser.findOne({ vessel: vessel._id, isActive: true });
      if (vesselUser) {
        vesselUser.password = password.trim();
        await vesselUser.save();
        console.log('[VESSEL UPDATE] VesselUser password updated for vessel:', vessel.name);
      } else {
        const rawLogin = vessel.loginUserId || '';
        let vesselUserEmail;
        if (rawLogin) {
          vesselUserEmail = rawLogin.includes('@')
            ? rawLogin.toLowerCase()
            : `${rawLogin
              .toLowerCase()
              .replace(/[^a-z0-9._-]+/g, '.')
              .replace(/^\.+|\.+$/g, '') || 'user'}@vessel.local`;
        } else {
          vesselUserEmail = `${vessel.name.toLowerCase().replace(/\s+/g, '.')}@vessel.local`;
        }
        let emailCandidate = vesselUserEmail;
        let suffix = 0;
        while (await VesselUser.findOne({ email: emailCandidate })) {
          suffix += 1;
          const at = emailCandidate.lastIndexOf('@');
          const local = at === -1 ? emailCandidate : emailCandidate.slice(0, at);
          const domain = at === -1 ? 'vessel.local' : emailCandidate.slice(at + 1);
          emailCandidate = `${local}.${suffix}@${domain}`;
          if (suffix > 100) {
            return res.status(400).json({ message: 'Could not allocate a unique vessel login email' });
          }
        }
        const newVesselUser = new VesselUser({
          email: emailCandidate,
          password: password.trim(),
          fullName: `${vessel.name} Master`,
          role: 'Vessel Master',
          vessel: vessel._id,
          isActive: true
        });
        await newVesselUser.save();
        console.log('[VESSEL UPDATE] VesselUser created for vessel:', vessel.name);
      }
    }

    res.json({
      message: 'Vessel updated successfully',
      vessel
    });
  } catch (error) {
    console.error('Update vessel error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete Vessel (Admin only)
router.delete('/vessels/:id([0-9a-fA-F]{24})', checkPermission('fleetVesselDelete'), async (req, res) => {
  try {
    const vessel = await Vessel.findById(req.params.id);
    if (!vessel) {
      return res.status(404).json({ message: 'Vessel not found' });
    }

    // Remove dependent data so the vessel can be deleted (admin cleanup)
    const assignmentResult = await CrewAssignment.deleteMany({ vessel: vessel._id });
    const vesselUserResult = await VesselUser.deleteMany({ vessel: vessel._id });

    await Vessel.findByIdAndDelete(req.params.id);

    res.json({
      message: 'Vessel deleted successfully',
      removedAssignments: assignmentResult.deletedCount || 0,
      removedVesselUsers: vesselUserResult.deletedCount || 0
    });
  } catch (error) {
    console.error('Delete vessel error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get vessel locations (Admin, Staff, Client)
router.get('/vessels/locations', auth, async (req, res) => {
  try {
    const requesterType = req.userType || req.user?.userType;

    let allowedVesselIds = null;
    if (requesterType === 'client') {
      const clientLookup = [];
      if (req.user?._id && mongoose.Types.ObjectId.isValid(req.user._id)) {
        clientLookup.push({ _id: req.user._id });
      }
      if (req.user?.email) {
        clientLookup.push({ email: req.user.email });
      }

      const client = clientLookup.length
        ? await Client.findOne({ $or: clientLookup }).select('_id').lean()
        : null;

      if (!client) {
        return res.status(404).json({ message: 'Client not found' });
      }
      const clientVessels = await Vessel.find({ client: client._id }).select('_id').lean();
      allowedVesselIds = clientVessels.map((v) => v._id);
    }

    // Only return vessel users whose location was updated within the active
    // window (default 10 minutes, configurable up to 60). This mirrors the
    // /vessel/active-locations behaviour so the map only shows currently
    // online vessels and not stale records from long-logged-out users.
    const windowMinutes = Math.max(
      1,
      Math.min(60, Number(req.query.windowMinutes) || 10)
    );

    const { locations, windowMinutes: resolvedWindow } = await getActiveVesselLocations({
      windowMinutes,
      allowedVesselIds
    });

    res.json({ locations, windowMinutes: resolvedWindow });
  } catch (error) {
    console.error('Get vessel locations error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Clear vessel locations (for testing)
router.delete('/vessels/locations', auth, async (req, res) => {
  try {
    const VesselUser = require('../models/VesselUser');
    const Vessel = require('../models/Vessel');

    // Get all vessels based on user type
    let query = {};

    // If client user, only clear locations for their vessels
    if (req.user.userType === 'client') {
      const Client = require('../models/Client');
      const client = await Client.findOne({ email: req.user.email });
      if (!client) {
        return res.status(404).json({ message: 'Client not found' });
      }
      query = { client: client._id };
    }

    const vessels = await Vessel.find(query).select('_id');
    const vesselIds = vessels.map(v => v._id);

    const result = await clearVesselLocationsForVessels(vesselIds);

    console.log(`[VESSEL LOCATIONS] Cleared locations for ${result.clearedUsers} vessel users and ${result.clearedSessions} sessions`);

    res.json({
      message: 'Vessel locations cleared successfully',
      clearedCount: result.clearedUsers,
      clearedSessions: result.clearedSessions
    });
  } catch (error) {
    console.error('Clear vessel locations error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all crew assignments and swap histories (Admin only)
router.get('/assignments', checkPermission('assignmentView'), async (req, res) => {
  try {
    const {
      clientId,
      vesselId,
      status,
      assignmentType,
      page = 1,
      limit = 20
    } = req.query;

    const query = {};
    if (clientId) query.client = clientId;
    if (vesselId) query.vessel = vesselId;
    if (status) query.status = status;
    if (assignmentType) query.assignmentType = assignmentType;

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const assignments = await CrewAssignment.find(query)
      .populate('crew', 'fullName rank email phone nationality')
      .populate({
        path: 'vessel',
        select: 'name vesselId imo status',
        populate: {
          path: 'fleet',
          select: 'name'
        }
      })
      .populate('previousVessel', 'name vesselId imo')
      .populate('client', 'companyName contactPerson email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));

    const total = await CrewAssignment.countDocuments(query);

    res.json({
      assignments,
      total,
      totalPages: Math.ceil(total / parseInt(limit)),
      currentPage: parseInt(page)
    });
  } catch (error) {
    console.error('Get assignments error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Export deployment logs (Admin only) - MUST come before /assignments/:id route
router.get('/assignments/export', checkPermission('assignmentExport'), async (req, res) => {
  try {
    console.log('Export assignments request received');
    const { clientId, vesselId, status, assignmentType, startDate, endDate } = req.query;
    console.log('Export filters:', { clientId, vesselId, status, assignmentType, startDate, endDate });

    const query = {};
    if (clientId && clientId !== '' && clientId !== 'undefined') query.client = clientId;
    if (vesselId && vesselId !== '' && vesselId !== 'undefined') query.vessel = vesselId;
    if (status && status !== '' && status !== 'undefined') query.status = status;
    if (assignmentType && assignmentType !== '' && assignmentType !== 'undefined') query.assignmentType = assignmentType;

    // Date filtering
    if (startDate || endDate) {
      const dateFilter = {};
      if (startDate && startDate !== '' && startDate !== 'undefined') {
        const start = new Date(startDate);
        if (!isNaN(start.getTime())) {
          dateFilter.$gte = start;
        }
      }
      if (endDate && endDate !== '' && endDate !== 'undefined') {
        const end = new Date(endDate);
        if (!isNaN(end.getTime())) {
          dateFilter.$lte = end;
        }
      }
      if (Object.keys(dateFilter).length > 0) {
        query.createdAt = dateFilter;
      }
    }

    console.log('Query:', JSON.stringify(query, null, 2));
    const assignments = await CrewAssignment.find(query)
      .populate('crew', 'fullName rank email phone nationality')
      .populate('vessel', 'name vesselId imo status')
      .populate('previousVessel', 'name vesselId imo')
      .populate('client', 'companyName contactPerson email')
      .sort({ createdAt: -1 });

    console.log(`Found ${assignments.length} assignments to export`);

    // Prepare data for export
    const exportData = assignments.map(assignment => {
      try {
        const formatDate = (date) => {
          if (!date) return 'N/A';
          try {
            const d = new Date(date);
            if (isNaN(d.getTime())) return 'N/A';
            return d.toLocaleDateString('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' });
          } catch (e) {
            return 'N/A';
          }
        };

        return {
          'Crew Name': assignment.crew?.fullName || 'N/A',
          'Rank': assignment.crew?.rank || 'N/A',
          'Email': assignment.crew?.email || 'N/A',
          'Phone': assignment.crew?.phone || 'N/A',
          'Nationality': assignment.crew?.nationality || 'N/A',
          'Vessel Name': assignment.vessel?.name || 'N/A',
          'Vessel ID': assignment.vessel?.vesselId || 'N/A',
          'IMO': assignment.vessel?.imo || 'N/A',
          'Vessel Status': assignment.vessel?.status || 'N/A',
          'Client': assignment.client?.companyName || 'N/A',
          'Client Contact': assignment.client?.contactPerson || 'N/A',
          'Client Email': assignment.client?.email || 'N/A',
          'Assignment Type': assignment.assignmentType || 'N/A',
          'Status': assignment.status || 'N/A',
          'Joining Date': formatDate(assignment.joiningDate),
          'Joining Port': assignment.joiningPort || 'N/A',
          'Joining Location': assignment.joiningLocation || 'N/A',
          'Previous Vessel': assignment.previousVessel?.name || 'N/A',
          'Swap Reason': assignment.swapReason || 'N/A',
          'Effective Date': formatDate(assignment.effectiveDate),
          'Assigned At': formatDate(assignment.assignedAt),
          'Created At': formatDate(assignment.createdAt)
        };
      } catch (err) {
        console.error('Error processing assignment:', assignment._id, err);
        return {
          'Crew Name': 'Error',
          'Rank': 'Error',
          'Error': `Failed to process assignment: ${err.message}`
        };
      }
    });

    console.log(`Processed ${exportData.length} records for export`);

    // Check if we have data to export
    if (!exportData || exportData.length === 0) {
      return res.status(404).json({ message: 'No assignments found to export' });
    }

    console.log('Creating Excel workbook...');
    // Create workbook
    let workbook, worksheet, buffer;
    try {
      workbook = XLSX.utils.book_new();
      worksheet = XLSX.utils.json_to_sheet(exportData);
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Deployment Logs');

      // Generate buffer
      console.log('Generating Excel buffer...');
      buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
      console.log(`Buffer generated successfully, size: ${buffer.length} bytes`);
    } catch (xlsxError) {
      console.error('XLSX library error:', xlsxError);
      throw new Error(`Failed to generate Excel file: ${xlsxError.message}`);
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="deployment_logs_${new Date().toISOString().split('T')[0]}.xlsx"`);
    console.log('Sending response...');
    res.send(buffer);
    console.log('Export completed successfully');
  } catch (error) {
    console.error('Export assignments error:', error);
    console.error('Error stack:', error.stack);
    console.error('Error details:', {
      message: error.message,
      name: error.name,
      code: error.code
    });
    res.status(500).json({
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// Get assignment by ID (Admin only) - MUST come after /assignments/export route
router.get('/assignments/:id', async (req, res) => {
  try {
    const assignment = await CrewAssignment.findById(req.params.id)
      .populate('crew', 'fullName rank email phone nationality')
      .populate('vessel', 'name vesselId imo status')
      .populate('previousVessel', 'name vesselId imo')
      .populate('client', 'companyName contactPerson email')
      .populate('previousAssignment');

    if (!assignment) {
      return res.status(404).json({ message: 'Assignment not found' });
    }

    res.json(assignment);
  } catch (error) {
    console.error('Get assignment error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// ==================== STAFF MANAGEMENT ====================

const parseStaffOptionalDate = (val, opts = {}) => {
  if (val === undefined || val === null || val === '') return undefined;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return undefined;
  if (opts.endOfDay) {
    d.setHours(23, 59, 59, 999);
  }
  if (opts.startOfDay) {
    d.setHours(0, 0, 0, 0);
  }
  return d;
};

// Get all staff for a client
router.get('/clients/:clientId/staff', checkPermission('clientView'), async (req, res) => {
  try {
    const { clientId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(clientId)) {
      return res.status(400).json({ message: 'Invalid client ID' });
    }

    const staff = await Staff.find({ client: clientId })
      .select('-password')
      .populate('responsibilityVessel', 'name imo')
      .sort({ createdAt: -1 });

    res.json({ staff });
  } catch (error) {
    console.error('Get staff error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Create new staff for a client
router.post('/clients/:clientId/staff', checkPermission('clientCreate'), [
  body('fullName').notEmpty().trim().withMessage('Full name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').custom((value) => {
    if (!isPasswordCompliant(value)) {
      throw new Error(PASSWORD_POLICY_DESCRIPTION);
    }
    return true;
  }),
  body('phone').notEmpty().trim().withMessage('Phone number is required'),
  body('designation').notEmpty().trim().withMessage('Designation is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { clientId } = req.params;
    const {
      fullName,
      email,
      password,
      phone,
      designation,
      department,
      departmentCategory,
      responsibilityVessel,
      employeeId,
      directSupervisor,
      supervisorEmail,
      dateOfRequest,
      expectedGoLiveDate,
      requestedUsername,
      loginType,
      temporaryPasswordSetBy,
      passwordCommunicatedVia,
      accountStatusKind,
      loginValidityFrom,
      loginValidityTo,
      mustChangePassword
    } = req.body;

    if (!mongoose.Types.ObjectId.isValid(clientId)) {
      return res.status(400).json({ message: 'Invalid client ID' });
    }

    // Check if client exists
    const client = await Client.findById(clientId);
    if (!client) {
      return res.status(404).json({ message: 'Client not found' });
    }

    // Check if email already exists for this client
    const existingStaff = await Staff.findOne({ client: clientId, email });
    if (existingStaff) {
      return res.status(400).json({ message: 'Staff with this email already exists for this client' });
    }

    const rv = await resolveStaffResponsibilityVessels(responsibilityVessel, clientId);
    if (rv.error) {
      return res.status(400).json({ message: rv.error });
    }

    const cat = STAFF_DEPT_CATEGORY_VALUES.has(departmentCategory) ? departmentCategory : '';
    const statusKind =
      ['active', 'inactive_pending', 'training_demo'].includes(accountStatusKind) ? accountStatusKind : '';
    const isActive = statusKind === 'inactive_pending' ? false : true;
    const lt = ['standard', 'sso', '2fa'].includes(loginType) ? loginType : '';
    // Create staff
    const staff = new Staff({
      client: clientId,
      fullName,
      email,
      password,
      phone,
      designation,
      department: department || '',
      departmentCategory: cat,
      responsibilityVessel: rv.value,
      isActive,
      employeeId: typeof employeeId === 'string' ? employeeId.trim() : '',
      directSupervisor: typeof directSupervisor === 'string' ? directSupervisor.trim() : '',
      supervisorEmail: typeof supervisorEmail === 'string' ? supervisorEmail.trim() : '',
      dateOfRequest: parseStaffOptionalDate(dateOfRequest),
      expectedGoLiveDate: parseStaffOptionalDate(expectedGoLiveDate),
      requestedUsername: typeof requestedUsername === 'string' ? requestedUsername.trim() : '',
      loginType: lt,
      temporaryPasswordSetBy: typeof temporaryPasswordSetBy === 'string' ? temporaryPasswordSetBy.trim() : '',
      passwordCommunicatedVia: typeof passwordCommunicatedVia === 'string' ? passwordCommunicatedVia.trim() : '',
      accountStatusKind: statusKind,
      loginValidityFrom: parseStaffOptionalDate(loginValidityFrom, { startOfDay: true }),
      loginValidityTo: parseStaffOptionalDate(loginValidityTo, { endOfDay: true }),
      mustChangePassword: Boolean(mustChangePassword),
      permissions: deriveStaffPermissions({
        designation,
        departmentCategory: cat
      })
    });

    await staff.save();
    emitStaffVesselAssignmentLive(clientId, staff);

    // Remove password from response
    const staffResponse = staff.toObject();
    delete staffResponse.password;

    res.status(201).json({
      message: 'Staff created successfully',
      staff: staffResponse
    });
  } catch (error) {
    console.error('Create staff error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update staff
router.put('/clients/:clientId/staff/:staffId', checkPermission('clientEdit'), [
  body('fullName').optional().notEmpty().trim(),
  body('email').optional().isEmail().normalizeEmail(),
  body('password').optional().custom((value) => {
    if (value === undefined || value === null || value === '') return true;
    if (!isPasswordCompliant(value)) {
      throw new Error(PASSWORD_POLICY_DESCRIPTION);
    }
    return true;
  }),
  body('phone').optional().notEmpty().trim(),
  body('designation').optional().notEmpty().trim(),
  body('department').optional().isString().trim(),
  body('departmentCategory').optional().isIn(['', 'HR_Crewing', 'Technical', 'Finance', 'Administration', 'Warehouse', 'Purchasing']),
  body('isActive').optional().isBoolean(),
  body('responsibilityVessel').optional()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { clientId, staffId } = req.params;
    const {
      fullName,
      email,
      password,
      phone,
      designation,
      department,
      departmentCategory,
      isActive,
      responsibilityVessel,
      employeeId,
      directSupervisor,
      supervisorEmail,
      dateOfRequest,
      expectedGoLiveDate,
      requestedUsername,
      loginType,
      temporaryPasswordSetBy,
      passwordCommunicatedVia,
      accountStatusKind,
      loginValidityFrom,
      loginValidityTo,
      mustChangePassword
    } = req.body;

    if (!mongoose.Types.ObjectId.isValid(clientId) || !mongoose.Types.ObjectId.isValid(staffId)) {
      return res.status(400).json({ message: 'Invalid ID' });
    }

    const staff = await Staff.findOne({ _id: staffId, client: clientId });
    if (!staff) {
      return res.status(404).json({ message: 'Staff not found' });
    }

    // Update fields
    if (fullName) staff.fullName = fullName;
    if (email) {
      // Check if email already exists for another staff in the same client
      const existingStaff = await Staff.findOne({ client: clientId, email, _id: { $ne: staffId } });
      if (existingStaff) {
        return res.status(400).json({ message: 'Email already exists for another staff member' });
      }
      staff.email = email;
    }
    if (password) staff.password = password; // Password will be hashed by pre-save hook
    if (phone) staff.phone = phone;
    if (designation) staff.designation = designation;
    if (department !== undefined) staff.department = department;
    if (departmentCategory !== undefined) {
      staff.departmentCategory = STAFF_DEPT_CATEGORY_VALUES.has(departmentCategory) ? departmentCategory : '';
    }
    if (responsibilityVessel !== undefined) {
      const rv = await resolveStaffResponsibilityVessels(
        responsibilityVessel === '' || responsibilityVessel === null ? [] : responsibilityVessel,
        clientId
      );
      if (rv.error) {
        return res.status(400).json({ message: rv.error });
      }
      staff.responsibilityVessel = rv.value;
    }
    if (isActive !== undefined) staff.isActive = isActive;
    if (employeeId !== undefined) staff.employeeId = typeof employeeId === 'string' ? employeeId.trim() : '';
    if (directSupervisor !== undefined) staff.directSupervisor = typeof directSupervisor === 'string' ? directSupervisor.trim() : '';
    if (supervisorEmail !== undefined) staff.supervisorEmail = typeof supervisorEmail === 'string' ? supervisorEmail.trim() : '';
    if (dateOfRequest !== undefined) {
      const d = parseStaffOptionalDate(dateOfRequest);
      staff.dateOfRequest = d;
    }
    if (expectedGoLiveDate !== undefined) {
      staff.expectedGoLiveDate = parseStaffOptionalDate(expectedGoLiveDate);
    }
    if (requestedUsername !== undefined) staff.requestedUsername = typeof requestedUsername === 'string' ? requestedUsername.trim() : '';
    if (loginType !== undefined) {
      staff.loginType = ['standard', 'sso', '2fa'].includes(loginType) ? loginType : '';
    }
    if (temporaryPasswordSetBy !== undefined) {
      staff.temporaryPasswordSetBy = typeof temporaryPasswordSetBy === 'string' ? temporaryPasswordSetBy.trim() : '';
    }
    if (passwordCommunicatedVia !== undefined) {
      staff.passwordCommunicatedVia = typeof passwordCommunicatedVia === 'string' ? passwordCommunicatedVia.trim() : '';
    }
    if (accountStatusKind !== undefined) {
      const sk = ['active', 'inactive_pending', 'training_demo'].includes(accountStatusKind) ? accountStatusKind : '';
      staff.accountStatusKind = sk;
      if (sk === 'inactive_pending') staff.isActive = false;
      if (sk === 'active' || sk === 'training_demo') staff.isActive = true;
    }
    if (loginValidityFrom !== undefined) {
      staff.loginValidityFrom = parseStaffOptionalDate(loginValidityFrom, { startOfDay: true });
    }
    if (loginValidityTo !== undefined) {
      staff.loginValidityTo = parseStaffOptionalDate(loginValidityTo, { endOfDay: true });
    }
    if (mustChangePassword !== undefined) staff.mustChangePassword = Boolean(mustChangePassword);

    // Keep role-based access aligned with latest designation/department.
    if (designation !== undefined || departmentCategory !== undefined) {
      staff.permissions = deriveStaffPermissions({
        designation: staff.designation,
        departmentCategory: staff.departmentCategory
      });
      staff.markModified('permissions');
    }

    await staff.save();
    emitStaffVesselAssignmentLive(clientId, staff);

    // Remove password from response
    const staffResponse = staff.toObject();
    delete staffResponse.password;

    res.json({
      message: 'Staff updated successfully',
      staff: staffResponse
    });
  } catch (error) {
    console.error('Update staff error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete staff
router.delete('/clients/:clientId/staff/:staffId', checkPermission('clientDelete'), async (req, res) => {
  try {
    const { clientId, staffId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(clientId) || !mongoose.Types.ObjectId.isValid(staffId)) {
      return res.status(400).json({ message: 'Invalid ID' });
    }

    const staff = await Staff.findOne({ _id: staffId, client: clientId });
    if (!staff) {
      return res.status(404).json({ message: 'Staff not found' });
    }

    await Staff.findByIdAndDelete(staffId);

    res.json({ message: 'Staff deleted successfully' });
  } catch (error) {
    console.error('Delete staff error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update staff permissions
router.put('/clients/:clientId/staff/:staffId/permissions', checkPermission('clientEdit'), [
  body('permissions').isObject().withMessage('Permissions object is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { clientId, staffId } = req.params;
    const { permissions } = req.body;

    if (!mongoose.Types.ObjectId.isValid(clientId) || !mongoose.Types.ObjectId.isValid(staffId)) {
      return res.status(400).json({ message: 'Invalid ID' });
    }

    const staff = await Staff.findOne({ _id: staffId, client: clientId });
    if (!staff) {
      return res.status(404).json({ message: 'Staff not found' });
    }

    // Update permissions
    if (permissions) {
      // Initialize permissions object if it doesn't exist
      if (!staff.permissions) {
        staff.permissions = {};
      }
      // Update all provided permissions
      Object.keys(permissions).forEach(key => {
        if (permissions[key] !== undefined) {
          staff.permissions[key] = permissions[key];
        }
      });
    }

    // Mark permissions as modified to ensure save
    staff.markModified('permissions');
    await staff.save();

    // Remove password from response
    const staffResponse = staff.toObject();
    delete staffResponse.password;

    console.log(`[AUDIT] Admin ${req.user._id} updated permissions for staff ${staff._id} of client ${clientId}`);

    res.json({
      message: 'Staff permissions updated successfully',
      staff: staffResponse
    });
  } catch (error) {
    console.error('Update staff permissions error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Create Vessel User (Admin only)
router.post('/vessel-users', checkPermission('fleetVesselCreate'), [
  body('email').isEmail().normalizeEmail(),
  body('password').isLength({ min: 6 }),
  body('fullName').isLength({ min: 2 }),
  body('vesselId').custom(isMongoId).withMessage('Invalid vessel ID'),
  body('role').optional().isIn(['Vessel Master', 'Vessel Admin'])
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { email, password, fullName, vesselId, role = 'Vessel Master' } = req.body;

    // Check if vessel exists
    const vessel = await Vessel.findById(vesselId);
    if (!vessel) {
      return res.status(404).json({ message: 'Vessel not found' });
    }

    // Check if user already exists
    const existingUser = await VesselUser.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: 'User with this email already exists' });
    }

    // Create vessel user
    const vesselUser = new VesselUser({
      email,
      password,
      fullName,
      role,
      vessel: vesselId,
      isActive: true
    });

    await vesselUser.save();

    // Populate vessel name for response
    await vesselUser.populate('vessel', 'name');

    console.log(`[AUDIT] Admin ${req.user._id} created vessel user ${vesselUser._id} for vessel ${vesselId}`);

    const userResponse = vesselUser.toObject();
    delete userResponse.password;

    res.status(201).json({
      message: 'Vessel user created successfully',
      user: userResponse
    });
  } catch (error) {
    console.error('Create vessel user error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all vessel users (Admin only)
router.get('/vessel-users', checkPermission('fleetVesselView'), async (req, res) => {
  try {
    const vesselUsers = await VesselUser.find()
      .populate('vessel', 'name')
      .select('-password')
      .sort({ createdAt: -1 });

    res.json(vesselUsers);
  } catch (error) {
    console.error('Get vessel users error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get vessel users for a specific vessel
router.get('/vessels/:vesselId/users', checkPermission('fleetVesselView'), async (req, res) => {
  try {
    const { vesselId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(vesselId)) {
      return res.status(400).json({ message: 'Invalid vessel ID' });
    }

    const vesselUsers = await VesselUser.find({ vessel: vesselId })
      .populate('vessel', 'name')
      .select('-password')
      .sort({ createdAt: -1 });

    res.json(vesselUsers);
  } catch (error) {
    console.error('Get vessel users error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update vessel user (Admin only)
router.put('/vessel-users/:userId', checkPermission('fleetVesselEdit'), [
  body('email').optional().isEmail().normalizeEmail(),
  body('password').optional().isLength({ min: 6 }),
  body('fullName').optional().isLength({ min: 2 }),
  body('role').optional().isIn(['Vessel Master', 'Vessel Admin']),
  body('isActive').optional().isBoolean()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { userId } = req.params;
    const { email, password, fullName, role, isActive } = req.body;

    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({ message: 'Invalid user ID' });
    }

    const vesselUser = await VesselUser.findById(userId);
    if (!vesselUser) {
      return res.status(404).json({ message: 'Vessel user not found' });
    }

    // Check if email is being changed and if it already exists
    if (email && email !== vesselUser.email) {
      const existingUser = await VesselUser.findOne({ email });
      if (existingUser) {
        return res.status(400).json({ message: 'User with this email already exists' });
      }
      vesselUser.email = email;
    }

    if (password) vesselUser.password = password;
    if (fullName) vesselUser.fullName = fullName;
    if (role) vesselUser.role = role;
    if (isActive !== undefined) vesselUser.isActive = isActive;

    await vesselUser.save();

    await vesselUser.populate('vessel', 'name');

    console.log(`[AUDIT] Admin ${req.user._id} updated vessel user ${userId}`);

    const userResponse = vesselUser.toObject();
    delete userResponse.password;

    res.json({
      message: 'Vessel user updated successfully',
      user: userResponse
    });
  } catch (error) {
    console.error('Update vessel user error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete vessel user (Admin only)
router.delete('/vessel-users/:userId', checkPermission('fleetVesselDelete'), async (req, res) => {
  try {
    const { userId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({ message: 'Invalid user ID' });
    }

    const vesselUser = await VesselUser.findById(userId);
    if (!vesselUser) {
      return res.status(404).json({ message: 'Vessel user not found' });
    }

    await VesselUser.findByIdAndDelete(userId);

    console.log(`[AUDIT] Admin ${req.user._id} deleted vessel user ${userId}`);

    res.json({ message: 'Vessel user deleted successfully' });
  } catch (error) {
    console.error('Delete vessel user error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// ==================== UNLOCK REQUESTS ====================

// Get all unlock requests (Admin)
router.get('/unlock-requests', checkPermission('requestView'), async (req, res) => {
  try {
    const { status, page = 1, limit = 10 } = req.query;
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 10;
    const skip = (pageNum - 1) * limitNum;

    const query = {};
    if (status) {
      query.status = status;
    }

    const total = await UnlockRequest.countDocuments(query);
    let requests = await UnlockRequest.find(query)
      .populate('vessel', 'name')
      .populate('requestedBy', 'fullName email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean();

    // Manually populate reviewedBy and clientReviewedBy
    const Client = require('../models/Client');

    for (let request of requests) {
      // Populate clientReviewedBy
      if (request.clientReviewedBy) {
        try {
          const clientReviewer = await Client.findById(request.clientReviewedBy).select('fullName companyName').lean();
          if (clientReviewer) {
            request.clientReviewedBy = {
              _id: clientReviewer._id,
              fullName: clientReviewer.fullName || clientReviewer.companyName || 'Unknown'
            };
          }
        } catch (err) {
          console.error('Error populating clientReviewedBy:', err);
        }
      }

      // Populate reviewedBy (Admin)
      if (request.reviewedBy && request.reviewedByModel) {
        try {
          const Model = request.reviewedByModel === 'Admin' ? Admin : Client;
          const reviewer = await Model.findById(request.reviewedBy).select('fullName companyName').lean();
          if (reviewer) {
            request.reviewedBy = {
              _id: reviewer._id,
              fullName: reviewer.fullName || reviewer.companyName || 'Unknown'
            };
          }
        } catch (err) {
          console.error('Error populating reviewedBy:', err);
        }
      }
    }

    res.json({
      requests,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum)
      }
    });
  } catch (error) {
    console.error('Get unlock requests error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Approve/Reject unlock request (Admin)
router.patch('/unlock-requests/:id/review', checkPermission('requestRespond'), [
  body('status').isIn(['Approved', 'Rejected']).withMessage('Status must be Approved or Rejected'),
  body('reviewComments').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { status, reviewComments } = req.body;
    const unlockRequest = await UnlockRequest.findById(req.params.id)
      .populate('vessel', 'name')
      .populate('documentId');

    if (!unlockRequest) {
      return res.status(404).json({ message: 'Unlock request not found' });
    }

    if (unlockRequest.status !== 'ClientApproved') {
      return res.status(400).json({
        message: 'Request must be approved by client first before admin can review'
      });
    }

    // Update unlock request - Admin final approval/rejection
    unlockRequest.status = status === 'Approved' ? 'AdminApproved' : 'Rejected';
    unlockRequest.reviewedBy = req.user._id;
    unlockRequest.reviewedByModel = 'Admin';
    unlockRequest.reviewedAt = new Date();
    if (reviewComments) {
      unlockRequest.reviewComments = reviewComments;
    }

    await unlockRequest.save();

    // If admin approved, unlock the document
    if (status === 'Approved') {
      let document;
      switch (unlockRequest.documentType) {
        case 'DailyCrewList':
          document = await DailyCrewList.findById(unlockRequest.documentId);
          if (document) {
            document.isLocked = false;
            document.lockedAt = null;
            await document.save();
          }
          break;
        case 'Timesheet':
          document = await Timesheet.findById(unlockRequest.documentId);
          if (document) {
            document.isLocked = false;
            document.lockedAt = null;
            await document.save();
          }
          break;
        case 'CrewReport':
          document = await CrewReport.findById(unlockRequest.documentId);
          if (document) {
            document.isLocked = false;
            document.lockedAt = null;
            await document.save();
          }
          break;
        case 'ProvisionsList':
          document = await ProvisionsList.findById(unlockRequest.documentId);
          if (document) {
            document.isLocked = false;
            document.lockedAt = null;
            await document.save();
          }
          break;
        case 'EngineLog':
          document = await EngineLog.findById(unlockRequest.documentId);
          if (document) {
            document.isLocked = false;
            document.lockedAt = null;
            await document.save();
          }
          break;
      }
    }

    // Audit logging
    try {
      const AuditLog = require('../models/AuditLog');
      const auditLog = new AuditLog({
        userId: req.user._id,
        userType: 'admin',
        userName: req.user.fullName || 'Admin',
        action: 'unlock_request',
        entityType: unlockRequest.documentType,
        entityId: unlockRequest.documentId,
        oldValues: { unlockRequestStatus: 'Pending' },
        newValues: { unlockRequestStatus: status, reviewedBy: req.user._id },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        timestamp: new Date()
      });
      await auditLog.save();
    } catch (auditError) {
      console.error('Audit logging error:', auditError);
    }

    res.json(unlockRequest);
  } catch (error) {
    console.error('Review unlock request error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

module.exports = router;
