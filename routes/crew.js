const express = require('express');
const multer = require('multer');
const path = require('path');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const Crew = require('../models/Crew');
const Certificate = require('../models/Certificate');
const Vessel = require('../models/Vessel');
const CrewAssignment = require('../models/CrewAssignment');
const ClientRequest = require('../models/ClientRequest');
const { auth, adminAuth } = require('../middleware/auth');
const { sendNewCrewNotification, sendCrewRegistrationConfirmation } = require('../services/notificationService');
const Reminder = require('../models/Reminder');
const { processDocumentWithWatermark } = require('../services/watermarkService');
const cvTemplateService = require('../services/cvTemplateService');
const {
  uploadDocument,
  getObjectStream,
  getObjectStreamFromUrl,
} = require('../services/s3Service');

// Document helpers (keep in sync with client routes)
const DOCUMENT_TYPES = [
  'cv',
  'passport',
  'stcw',
  'coc',
  'seamanBook',
  'visa',
  'photo',
  'aramcoApproveLetter',
  'lastAppraisals',
  'additionalVisas',
  'adnocApproveLetter',
  'marlinsScoreCard',
  'nebosh',
  'poshSafety',
  'contract'
];

const DOCUMENT_META_FIELDS = [
  'name',
  'url',
  'mimetype',
  'size',
  'uploadedAt',
  'uploadedBy',
  'crewId',
  'canDownload',
  'message'
];

// Projection string to exclude heavy Buffer data fields
const DOCUMENT_DATA_PROJECTION = DOCUMENT_TYPES
  .map(type => `-documents.${type}.data`)
  .join(' ');

const sanitizeDocumentMetadata = (doc) => {
  if (!doc) return null;
  const sanitized = {};
  DOCUMENT_META_FIELDS.forEach(field => {
    if (doc[field] !== undefined) {
      sanitized[field] = doc[field];
    }
  });
  return Object.keys(sanitized).length > 0 ? sanitized : null;
};

const sanitizeDocuments = (documents) => {
  if (!documents) return {};
  const sanitized = {};
  DOCUMENT_TYPES.forEach(type => {
    const doc = documents[type];
    if (doc) {
      const meta = sanitizeDocumentMetadata(doc);
      if (meta) {
        sanitized[type] = meta;
      }
    }
  });
  return sanitized;
};

const CERTIFICATE_TYPE_OPTIONS = [
  { key: 'coc', label: 'Certificate of Competency (CoC)', certKey: 'coc' },
  { key: 'stcwTraining', label: 'STCW Training Certificate', certKey: 'stcw' },
  { key: 'flagStateEndorsement', label: 'Flag State Endorsement', certKey: null },
  { key: 'medicalFitness', label: 'Medical Fitness Certificate', certKey: 'medicalCertificate' },
  { key: 'gmdss', label: 'GMDSS Certificate', certKey: 'gmdss' },
  { key: 'tankerEndorsement', label: 'Tanker Endorsement', certKey: null },
  { key: 'vesselClass', label: 'Vessel Class Certificate', certKey: null },
  { key: 'safetyEquipment', label: 'Safety Equipment Certificate', certKey: null },
  { key: 'iopp', label: 'IOPP Certificate', certKey: null },
  { key: 'smc', label: 'SMC Certificate', certKey: null }
];

// Function to create auto-reminders for new crew
const createAutoRemindersForNewCrew = async (crew) => {
  try {
    console.log('Creating auto reminders for crew:', crew._id);

    // Create initial review reminder (due in 2 days)
    const reviewDate = new Date();
    reviewDate.setDate(reviewDate.getDate() + 2);

    const reviewReminder = new Reminder({
      title: 'New Crew Review Required',
      description: `Review new crew submission: ${crew.fullName} (${crew.rank})`,
      dueDate: reviewDate,
      priority: 'high',
      crewId: crew._id,
      status: 'pending',
      createdBy: null // System-generated reminder
    });

    // Create document verification reminder (due in 5 days)
    const docVerificationDate = new Date();
    docVerificationDate.setDate(docVerificationDate.getDate() + 5);

    const docReminder = new Reminder({
      title: 'Document Verification Required',
      description: `Verify documents for: ${crew.fullName}`,
      dueDate: docVerificationDate,
      priority: 'medium',
      crewId: crew._id,
      status: 'pending',
      createdBy: null // System-generated reminder
    });

    await Promise.all([reviewReminder.save(), docReminder.save()]);
    console.log('Auto reminders created successfully for crew:', crew._id);
    return { success: true };
  } catch (error) {
    console.error('Error creating auto reminders:', error);
    throw error;
  }
};

// Function to get logo as hex for RTF embedding (RTF requires hex format)
const getLogoHex = () => {
  try {
    const fs = require('fs');
    const path = require('path');

    // Try multiple possible paths for the logo
    const possiblePaths = [
      path.join(__dirname, '../../frontend/CaptainCary_frontend/public/logo-main1.png'),
      path.join(__dirname, '../../../frontend/CaptainCary_frontend/public/logo-main1.png'),
      path.join(__dirname, '../../../../frontend/CaptainCary_frontend/public/logo-main1.png'),
      path.join(process.cwd(), 'frontend/CaptainCary_frontend/public/logo-main1.png'),
      path.join(process.cwd(), '../frontend/CaptainCary_frontend/public/logo-main1.png')
    ];

    for (const logoPath of possiblePaths) {
      if (fs.existsSync(logoPath)) {
        console.log('Logo found at:', logoPath);
        const logoBuffer = fs.readFileSync(logoPath);
        // Convert buffer to hex string for RTF
        return logoBuffer.toString('hex');
      }
    }

    console.warn('Logo not found in any of the expected paths');
    return null;
  } catch (error) {
    console.error('Error reading logo:', error);
    return null;
  }
};

// Function to generate Word document content with CFM branding (legacy function)
const generateWordDocumentLegacy = (crew, options = {}) => {
  const {
    template = 'cfm-branded',
    includeLogo = true,
    addWatermark = true
  } = options;

  let rtfContent = '';

  // Get logo hex if needed
  const logoHex = includeLogo ? getLogoHex() : null;

  if (template === 'cfm-branded') {
    // Header with logo and address at top left
    // RTF format: \pict\pngblip for PNG images with hex data
    const headerSection = includeLogo && logoHex
      ? `{\\pard\\ql\\fi0\\li0\\sb0\\sa0
{\\pict\\pngblip\\picwgoal3600\\pichgoal3600 ${logoHex}\\par}
\\par
{\\b\\fs18 CHARTER FLEET MARINE\\par}
{\\fs14 12 MARONOA ST, PARAMATTA PARK,\\par}
{\\fs14 CAIRNS, AUSTRALIA 4870.\\par}
\\par
{\\line\\par}
\\par}`
      : `{\\pard\\ql\\fi0\\li0\\sb0\\sa0
{\\b\\fs18 CHARTER FLEET MARINE\\par}
{\\fs14 12 MARONOA ST, PARAMATTA PARK,\\par}
{\\fs14 CAIRNS, AUSTRALIA 4870.\\par}
\\par
{\\line\\par}
\\par}`;

    rtfContent = `{\\rtf1\\ansi\\deff0 {\\fonttbl {\\f0 Times New Roman;}{\\f1 Arial;}}
{\\colortbl;\\red0\\green0\\blue0;\\red0\\green0\\blue255;\\red255\\green0\\blue0;}
\\f0\\fs24
${headerSection}
${addWatermark ? '{\\b\\fs16\\cf2 CFM GROUP - CONFIDENTIAL DOCUMENT\\par}\\par' : ''}
{\\b\\fs32\\cf2 CURRICULUM VITAE\\par}
{\\b\\fs20\\cf2 CFM GROUP MARITIME SERVICES\\par}
\\par
{\\b\\fs24 Personal Information\\par}
{\\b Name:} ${crew.fullName}\\par
{\\b Email:} ${crew.email}\\par
{\\b Phone:} ${crew.phone}\\par
{\\b Rank:} ${crew.rank}\\par
{\\b Nationality:} ${crew.nationality}\\par
${crew.vesselType ? `{\\b Vessel Type:} ${crew.vesselType}\\par` : ''}
{\\b Date of Birth:} ${new Date(crew.dateOfBirth).toLocaleDateString()}\\par
{\\b Availability Date:} ${new Date(crew.availabilityDate).toLocaleDateString()}\\par
\\par
{\\b\\fs24 Professional Information\\par}
${crew.seaTimeSummary ? `{\\b Experience:}\\par ${crew.seaTimeSummary}\\par\\par` : ''}
${crew.preferredVesselType ? `{\\b Preferred Vessel Type:} ${crew.preferredVesselType}\\par` : ''}
${crew.additionalNotes ? `{\\b Additional Notes:}\\par ${crew.additionalNotes}\\par` : ''}
\\par
{\\b\\fs20\\cf2 CFM Group Maritime Services\\par}
{\\b\\fs16\\cf2 Professional Crew Management Solutions\\par}
{\\b\\fs14\\cf2 Email: info@cfmgroup.com | Phone: +1-234-567-8900\\par}
{\\b\\fs14\\cf2 Website: www.cfmgroup.com\\par}
${addWatermark ? '\\par{\\b\\fs12\\cf3 Document generated by CFM Group System on ' + new Date().toLocaleString() + '\\par}' : ''}
}`;
  } else if (template === 'minimal') {
    rtfContent = `{\\rtf1\\ansi\\deff0 {\\fonttbl {\\f0 Times New Roman;}}
{\\colortbl;\\red0\\green0\\blue0;}
\\f0\\fs24
{\\b\\fs28 CURRICULUM VITAE\\par}
\\par
{\\b Name:} ${crew.fullName}\\par
{\\b Email:} ${crew.email}\\par
{\\b Phone:} ${crew.phone}\\par
{\\b Rank:} ${crew.rank}\\par
{\\b Nationality:} ${crew.nationality}\\par
${crew.vesselType ? `{\\b Vessel Type:} ${crew.vesselType}\\par` : ''}
{\\b Date of Birth:} ${new Date(crew.dateOfBirth).toLocaleDateString()}\\par
{\\b Availability Date:} ${new Date(crew.availabilityDate).toLocaleDateString()}\\par
\\par
${crew.seaTimeSummary ? `{\\b Experience:}\\par ${crew.seaTimeSummary}\\par\\par` : ''}
${crew.preferredVesselType ? `{\\b Preferred Vessel Type:} ${crew.preferredVesselType}\\par` : ''}
${crew.additionalNotes ? `{\\b Additional Notes:}\\par ${crew.additionalNotes}\\par` : ''}
}`;
  } else if (template === 'modern') {
    rtfContent = `{\\rtf1\\ansi\\deff0 {\\fonttbl {\\f0 Calibri;}{\\f1 Arial;}}
{\\colortbl;\\red0\\green0\\blue0;\\red0\\green0\\blue255;\\red255\\green0\\blue0;}
\\f0\\fs24
{\\b\\fs36\\cf2 CURRICULUM VITAE\\par}
{\\b\\fs28\\cf2 ${crew.fullName}\\par}
{\\b\\fs20\\cf2 ${crew.rank}\\par}
\\par
{\\b\\fs24\\cf2 Personal Details\\par}
{\\b Email:} ${crew.email}\\par
{\\b Phone:} ${crew.phone}\\par
{\\b Nationality:} ${crew.nationality}\\par
${crew.vesselType ? `{\\b Vessel Type:} ${crew.vesselType}\\par` : ''}
{\\b Date of Birth:} ${new Date(crew.dateOfBirth).toLocaleDateString()}\\par
{\\b Availability Date:} ${new Date(crew.availabilityDate).toLocaleDateString()}\\par
\\par
{\\b\\fs24\\cf2 Professional Experience\\par}
${crew.seaTimeSummary ? `${crew.seaTimeSummary}\\par\\par` : ''}
${crew.preferredVesselType ? `{\\b Vessel Type Preference:} ${crew.preferredVesselType}\\par` : ''}
${crew.additionalNotes ? `{\\b Additional Information:}\\par ${crew.additionalNotes}\\par` : ''}
\\par
{\\b\\fs20\\cf2 CFM Group Maritime Services\\par}
{\\b\\fs16\\cf2 Professional Crew Management Solutions\\par}
}`;
  }

  return Buffer.from(rtfContent, 'utf8');
};

const router = express.Router();

function allowAdminOrClient(req, res, next) {
  if (
    req.userType === 'admin'
    || req.userType === 'client'
    || req.userType === 'operation'
    || req.userType === 'vessel'
  ) {
    return next();
  }
  if (req.user?.isStaff) {
    return next();
  }
  return res.status(403).json({ message: 'Access denied' });
}

function isPrivateS3HttpUrl(url = '') {
  return /amazonaws\.com/i.test(String(url || ''));
}

async function resolveScanObjectStream(scan = {}) {
  const s3Key = String(scan.s3Key || '').trim();
  if (s3Key) {
    return getObjectStream(s3Key);
  }
  const url = String(scan.url || '').trim();
  if (url && isPrivateS3HttpUrl(url)) {
    return getObjectStreamFromUrl(url);
  }
  if (url) {
    const axios = require('axios');
    const response = await axios.get(url, { responseType: 'stream', timeout: 30000 });
    return {
      stream: response.data,
      contentType: response.headers['content-type'] || scan.fileType || 'application/octet-stream',
    };
  }
  return null;
}

function pipeObjectStreamToResponse(
  res,
  object,
  { fileName, contentTypeFallback = 'application/octet-stream', disposition = 'inline' } = {}
) {
  const contentType = object.contentType || contentTypeFallback;
  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="${encodeURIComponent(fileName)}"`
  );
  object.stream.on('error', (err) => {
    console.error('[CREW FILE STREAM] error', err && err.message);
    if (!res.headersSent) {
      res.status(502).json({ message: 'Failed to read file' });
    } else {
      res.end();
    }
  });
  object.stream.pipe(res);
}

function getClientOidForCrewFileRequest(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client || req.user?.client || null;
    return req.user?.client || null;
  }
  return req.user?._id || null;
}

async function resolveCrewCertificateScanStream(clientOid, crewId, record) {
  const scan = record.scan?.toObject ? record.scan.toObject() : (record.scan || {});
  if (scan.url || scan.s3Key) {
    try {
      const object = await resolveScanObjectStream(scan);
      if (object?.stream) return { object, scanMeta: scan };
    } catch (err) {
      console.error('[CREW CERT SCAN] crew subdoc stream failed:', err && err.message);
    }
  }

  if (!clientOid || !crewId) return null;
  const number = String(record.certificateNumber || '').trim();
  const filter = { client: clientOid, crewMemberId: crewId };
  if (number) filter.certificateNumber = number;
  const linked = await Certificate.findOne(filter).sort({ updatedAt: -1 });
  if (!linked?.scan) return null;

  const linkedScan = linked.scan.toObject ? linked.scan.toObject() : linked.scan;
  try {
    const object = await resolveScanObjectStream(linkedScan);
    if (object?.stream) return { object, scanMeta: linkedScan };
  } catch (err) {
    console.error('[CREW CERT SCAN] linked certificate stream failed:', err && err.message);
  }
  return null;
}

// Handle OPTIONS requests for CORS preflight (must be before other routes)
router.options('*', (req, res) => {
  const origin = req.headers.origin;
  const allowedOrigins = [
    'http://localhost:3000',



  ];

  if (origin && allowedOrigins.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
  } else {
    // In production, be more restrictive, but allow for development
    res.header('Access-Control-Allow-Origin', process.env.NODE_ENV === 'production'
      ? (allowedOrigins[0] || '*')
      : '*');
  }

  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Cache-Control, Accept');
  res.header('Access-Control-Allow-Credentials', 'true');
  res.header('Access-Control-Max-Age', '86400'); // 24 hours
  res.sendStatus(204); // No Content for OPTIONS
});

// Configure multer for file uploads - using memory storage to store in database
const storage = multer.memoryStorage();

const upload = multer({
  storage: storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
    fieldSize: 10 * 1024 * 1024, // 10MB limit for field values
    files: 20 // Maximum 20 files
  },
  fileFilter: (req, file, cb) => {
    const fileExt = path.extname(file.originalname).toLowerCase();

    // For CV field, allow PDF + Word (DOC, DOCX) + image (JPG/PNG)
    if (file.fieldname === 'cv') {
      const allowedCvTypes = /pdf|doc|docx|jpeg|jpg|png/;
      const allowedCvMimeTypes = /application\/(pdf|msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document)|image\/(jpeg|png)/;

      const extnameValid = allowedCvTypes.test(fileExt);
      const mimetypeValid = allowedCvMimeTypes.test(file.mimetype) ||
        file.mimetype === 'application/pdf' ||
        file.mimetype === 'application/msword' ||
        file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
        file.mimetype === 'image/jpeg' ||
        file.mimetype === 'image/jpg' ||
        file.mimetype === 'image/png';

      if (extnameValid && mimetypeValid) {
        return cb(null, true);
      } else {
        return cb(new Error('CV: Only PDF, Word (DOC/DOCX) or image files (JPG/PNG) are allowed'));
      }
    }

    // For other fields, allow PDF, JPEG, JPG, PNG only
    const allowedTypes = /pdf|jpeg|jpg|png/;
    const allowedMimeTypes = /application\/pdf|image\/(jpeg|png)/;

    const extname = allowedTypes.test(fileExt);
    const mimetype = allowedMimeTypes.test(file.mimetype) ||
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'image/jpeg' ||
      file.mimetype === 'image/jpg' ||
      file.mimetype === 'image/png';

    if (mimetype && extname) {
      return cb(null, true);
    } else {
      cb(new Error('Only PDF, JPEG, JPG, and PNG files are allowed'));
    }
  }
});

// Debug route to test crew functionality
router.get('/test', (req, res) => {
  res.json({
    message: 'Crew route is working',
    timestamp: new Date().toISOString(),
    multerStorage: 'memoryStorage (files stored in database)'
  });
});

// Debug route to check multer configuration
router.post('/test-upload', upload.single('test'), (req, res) => {
  if (!req.file) {
    return res.json({
      error: 'No file received',
      multerConfig: 'memoryStorage'
    });
  }

  res.json({
    message: 'File received',
    fileInfo: {
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
      size: req.file.size,
      hasBuffer: !!req.file.buffer,
      bufferSize: req.file.buffer ? req.file.buffer.length : 0,
      hasFilename: !!req.file.filename,
      filename: req.file.filename || 'NO FILENAME (correct for memoryStorage)',
      allKeys: Object.keys(req.file)
    },
    multerConfig: 'memoryStorage - files should have buffer, NOT filename'
  });
});

// Multer middleware with error handling
const uploadMiddleware = (req, res, next) => {
  upload.fields([
    { name: 'cv', maxCount: 1 },
    { name: 'passport', maxCount: 1 },
    { name: 'stcw', maxCount: 1 },
    { name: 'coc', maxCount: 1 },
    { name: 'seamanBook', maxCount: 1 },
    { name: 'visa', maxCount: 1 },
    { name: 'photo', maxCount: 1 },
    { name: 'aramcoApproveLetter', maxCount: 1 },
    { name: 'lastAppraisals', maxCount: 1 },
    { name: 'additionalVisas', maxCount: 1 },
    { name: 'adnocApproveLetter', maxCount: 1 },
    { name: 'marlinsScoreCard', maxCount: 1 },
    { name: 'nebosh', maxCount: 1 },
    { name: 'poshSafety', maxCount: 1 }
  ])(req, res, (err) => {
    if (err) {
      console.error('Multer error:', err.message);
      // Handle multer errors (file type, size, etc.)
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({ message: 'File size too large. Maximum size is 5MB.' });
        }
        if (err.code === 'LIMIT_FILE_COUNT') {
          return res.status(400).json({ message: 'Too many files uploaded.' });
        }
        return res.status(400).json({ message: `File upload error: ${err.message}` });
      }
      // Handle fileFilter errors
      if (err.message) {
        return res.status(400).json({ message: err.message });
      }
      return res.status(400).json({ message: 'File upload error' });
    }
    next();
  });
};

// Optional auth middleware - extracts clientId from token if available (doesn't fail if no token)
const optionalAuth = async (req, res, next) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '');
    if (token) {
      const { verifyActiveSessionToken } = require('../services/authSessionService');
      const decoded = await verifyActiveSessionToken(token);
      if (decoded.type === 'client') {
        const Client = require('../models/Client');
        const client = await Client.findById(decoded.id).select('_id');
        if (client) {
          req.clientIdFromToken = client._id.toString();
          console.log('[CREW REGISTRATION] Extracted clientId from token:', req.clientIdFromToken);
        }
      }
    }
  } catch (error) {
    // Ignore auth errors for optional auth - this is a public endpoint
    console.log('[CREW REGISTRATION] Optional auth check failed (expected for public registration):', error.message);
  }
  next();
};

// Middleware to sanitize empty strings to undefined
const sanitizeEmptyStrings = (req, res, next) => {
  // Convert empty strings to undefined for all body fields
  Object.keys(req.body).forEach(key => {
    if (req.body[key] === '') {
      req.body[key] = undefined;
    }
  });
  next();
};

// Helper function to check if this is a client registration
// Only check req.body.clientId - if clientId is explicitly sent in body, it's client registration
// Don't check req.clientIdFromToken because public registration might have a token for auth
const isClientRegistration = (req) => {
  return !!req.body.clientId;
};

// Crew registration (public endpoint with optional auth to extract clientId)
router.post('/register', optionalAuth, uploadMiddleware, sanitizeEmptyStrings, [
  body('fullName').notEmpty().trim().withMessage('Full name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('phone').notEmpty().trim().withMessage('Phone is required'),
  body('phoneCountryCode').optional().trim(),
  body('rank').notEmpty().withMessage('Rank is required'),
  body('employeePosition').optional().trim(),
  body('nationality').notEmpty().trim().withMessage('Nationality is required'),
  body('vesselType').optional().trim(),
  body('dateOfBirth').custom((value) => {
    if (!value) return false;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('Invalid date format'),
  // Conditional validation for bloodType - required only for client registration
  body('bloodType').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Blood type is required');
      }
    }
    return true;
  }),
  // Conditional validation for religion - required only for client registration
  body('religion').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Religion is required');
      }
    }
    return true;
  }),
  body('availabilityDate').custom((value) => {
    if (!value) return false;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('Invalid date format'),
  // Next of Kin validation
  body('nextOfKinFullName').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Next of Kin full name is required');
      }
    }
    return true;
  }),
  body('nextOfKinRelationship').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Relationship is required');
      }
    }
    return true;
  }),
  body('nextOfKinPhone').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Next of Kin phone is required');
      }
    }
    return true;
  }),
  body('nextOfKinPhoneCountryCode').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Next of Kin phone country code is required');
      }
    }
    return true;
  }),
  body('nextOfKinAddress').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Address is required');
      }
    }
    return true;
  }),
  body('nextOfKinEmail').optional().isEmail().normalizeEmail(),
  // Conditional validation for nextOfKinBloodType - required only for client registration
  body('nextOfKinBloodType').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Next of Kin blood type is required');
      }
    }
    return true;
  }),
  // Conditional validation for nextOfKinReligion - required only for client registration
  body('nextOfKinReligion').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Next of Kin religion is required');
      }
    }
    return true;
  }),
  // Uniform Details validation
  body('coverallSize').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Coverall/Boiler suit size is required');
      }
    }
    return true;
  }),
  body('shoeSize').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Shoe size is required');
      }
    }
    return true;
  }),
  // Conditional validation for bank account fields - required only for client registration
  body('bankAccountHolderName').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Bank account holder name is required');
      }
    }
    return true;
  }),
  body('bankAccountNumber').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Bank account number is required');
      }
    }
    return true;
  }),
  body('bankSwiftCode').optional().trim(),
  body('bankName').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Bank name is required');
      }
    }
    return true;
  }),
  body('bankAddress').custom((value, { req }) => {
    if (isClientRegistration(req)) {
      if (!value || (typeof value === 'string' && value.trim() === '')) {
        throw new Error('Bank address is required');
      }
    }
    return true;
  }),
  // Certification validation - All optional
  body('cdcIssueDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('CDC Issue Date must be a valid date'),
  body('cdcExpiryDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('CDC Expiry Date must be a valid date'),
  body('huetIssueDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('HUET Issue Date must be a valid date'),
  body('huetExpiryDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('HUET Expiry Date must be a valid date'),
  body('h2sIssueDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('H2S Issue Date must be a valid date'),
  body('h2sExpiryDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('H2S Expiry Date must be a valid date'),
  body('stcwIssueDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('STCW Issue Date must be a valid date'),
  body('stcwExpiryDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('STCW Expiry Date must be a valid date'),
  body('medicalCertificateIssueDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('Medical Certificate Issue Date must be a valid date'),
  body('medicalCertificateExpiryDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('Medical Certificate Expiry Date must be a valid date'),
  // Optional certifications
  body('cocIssueDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('COC Issue Date must be a valid date'),
  body('cocExpiryDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('COC Expiry Date must be a valid date'),
  body('gmdssIssueDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('GMDSS Issue Date must be a valid date'),
  body('gmdssExpiryDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('GMDSS Expiry Date must be a valid date'),
  // Passport validation (optional)
  body('passportIssueDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('Passport Issue Date must be a valid date'),
  body('passportExpiryDate').optional().custom((value) => {
    if (!value) return true;
    const date = new Date(value);
    return !isNaN(date.getTime());
  }).withMessage('Passport Expiry Date must be a valid date')
], async (req, res) => {
  try {
    console.log('Crew registration request received');
    console.log('Body:', req.body);
    console.log('Files:', req.files);

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      console.log('Validation errors:', errors.array());
      console.log('Request body fields:', Object.keys(req.body));
      console.log('Request body values:', req.body);
      return res.status(400).json({
        message: 'Validation failed',
        errors: errors.array()
      });
    }

    const {
      fullName, email, phone, phoneCountryCode, rank, employeePosition, nationality, vesselType,
      dateOfBirth, bloodType, religion, availabilityDate, seaTimeSummary, preferredVesselType,
      tankersEnergyVessels, cargoContainerBulkVessels,
      specialPurposeResearchVessels, passengerServiceVessels,
      additionalNotes,
      nextOfKinFullName, nextOfKinRelationship, nextOfKinPhone, nextOfKinPhoneCountryCode, nextOfKinEmail,
      nextOfKinBloodType, nextOfKinReligion, nextOfKinAddress,
      coverallSize, shoeSize,
      // Bank Account fields
      bankAccountHolderName, bankAccountNumber, bankSwiftCode, bankName, bankAddress,
      // Certification fields
      cdcIssueDate, cdcExpiryDate,
      huetIssueDate, huetExpiryDate,
      h2sIssueDate, h2sExpiryDate,
      stcwIssueDate, stcwExpiryDate,
      medicalCertificateIssueDate, medicalCertificateExpiryDate,
      cocIssueDate, cocExpiryDate,
      gmdssIssueDate, gmdssExpiryDate,
      passportIssueDate, passportExpiryDate,
      // Client portal fields (optional)
      vesselId,
      clientId,
      crewType, // 'onboard' or 'reliever'
      isGeneralCrew, // If true, crew only appears in Total Crew list
      // Sea service records (optional, JSON string)
      seaServiceRecords
    } = req.body;

    // Check if crew already exists
    console.log('Checking for existing crew with email:', email);
    const existingCrew = await Crew.findOne({ email });
    if (existingCrew) {
      console.log('Crew already exists with this email');
      return res.status(400).json({ message: 'Crew member already registered with this email' });
    }
    console.log('No existing crew found, proceeding with registration');

    // Process uploaded files - upload to S3
    const documents = {};
    if (req.files) {
      console.log('📁 Processing files:', Object.keys(req.files));

      // Process files sequentially to avoid overwhelming S3
      for (const fieldName of Object.keys(req.files)) {
        if (req.files[fieldName] && req.files[fieldName].length > 0) {
          const file = req.files[fieldName][0];
          const fileSizeKB = (file.size / 1024).toFixed(2);
          console.log(`✅ File ${fieldName}: ${file.originalname} (${fileSizeKB} KB, ${file.mimetype})`);

          try {
            // Upload to S3
            const uploadResult = await uploadDocument(
              file.buffer,
              file.originalname,
              file.mimetype,
              fieldName,
              'documents'
            );

            // Store document metadata (without buffer) in MongoDB
            const docObj = {
              fileName: uploadResult.fileName,
              url: uploadResult.fileUrl,
              fileType: uploadResult.fileType,
              fileSize: uploadResult.fileSize,
              status: uploadResult.status,
              uploadedAt: new Date()
            };

            documents[fieldName] = docObj;

            console.log(`   ✅ Document uploaded to S3:`);
            console.log(`      - fileName: ${docObj.fileName}`);
            console.log(`      - fileUrl: ${docObj.url}`);
            console.log(`      - fileType: ${docObj.fileType}`);
            console.log(`      - fileSize: ${docObj.fileSize} bytes`);
            console.log(`      - status: ${docObj.status}`);
          } catch (uploadError) {
            console.error(`   ❌ S3 upload failed for ${fieldName}:`, uploadError);
            return res.status(500).json({
              message: `Failed to upload ${fieldName} to S3: ${uploadError.message}`
            });
          }
        } else {
          console.log(`⚠️  No file found for field: ${fieldName}`);
        }
      }
    } else {
      console.log('❌ No files received');
    }

    console.log('\n📊 Document Summary:');
    console.log(`   Total documents processed: ${Object.keys(documents).length}`);
    console.log(`   Document types: ${Object.keys(documents).join(', ')}`);
    const totalSize = Object.values(documents).reduce((sum, doc) => sum + (doc.size || 0), 0);
    console.log(`   Total size: ${(totalSize / 1024 / 1024).toFixed(2)} MB\n`);

    // Validate required documents (STCW, Seaman Book, visa, COC and photo are optional)
    const requiredDocs = ['cv', 'passport'];
    const missingDocs = requiredDocs.filter(doc => !documents[doc]);

    if (missingDocs.length > 0) {
      const docNames = missingDocs.map(doc => {
        switch (doc) {
          case 'cv': return 'CV';
          case 'passport': return 'Passport';
          case 'stcw': return 'STCW Certificates';
          case 'coc': return 'COC';
          case 'seamanBook': return 'Seaman Book';
          case 'visa': return 'Visa';
          default: return doc;
        }
      });
      return res.status(400).json({
        message: `Required documents missing: ${docNames.join(', ')}`
      });
    }

    console.log('Creating new crew record with data:', {
      fullName,
      email,
      phone,
      rank,
      nationality,
      vesselType,
      dateOfBirth: new Date(dateOfBirth),
      availabilityDate: new Date(availabilityDate),
      documents: Object.keys(documents)
    });

    // Debug: Log documents before creating crew object
    console.log('\n🔍 Documents object before saving:');
    Object.keys(documents).forEach(key => {
      const doc = documents[key];
      console.log(`   ${key}:`, {
        fileName: doc.fileName,
        url: doc.url,
        fileType: doc.fileType,
        fileSize: doc.fileSize,
        status: doc.status
      });
    });

    // Check if this is a client-created crew
    // If clientId is provided (from body or token), it means crew is being registered from client portal (/client/crew/register)
    // This crew should ONLY appear in My Fleet vessel section, NOT in "Available Crew" or "All Crew" list
    // CRITICAL: clientCreated must be set to true when clientId is provided, regardless of vesselId

    // Use clientId from body first, fallback to token if not provided
    const finalClientId = clientId || req.clientIdFromToken;

    const isClientCreated = finalClientId && mongoose.Types.ObjectId.isValid(finalClientId);

    if (finalClientId && !isClientCreated) {
      console.error('[CREW REGISTRATION] WARNING: clientId provided but invalid:', finalClientId);
    }

    // Log the source of clientId
    const clientIdSource = clientId ? 'body' : (req.clientIdFromToken ? 'token' : 'none');

    console.log('[CREW REGISTRATION] Client-created check:', {
      vesselId,
      clientIdFromBody: clientId,
      clientIdFromToken: req.clientIdFromToken,
      finalClientId,
      clientIdSource,
      vesselIdValid: vesselId ? mongoose.Types.ObjectId.isValid(vesselId) : false,
      clientIdValid: finalClientId ? mongoose.Types.ObjectId.isValid(finalClientId) : false,
      isClientCreated,
      note: 'Crew registered from client portal will be marked as clientCreated: true and excluded from Available Crew list'
    });

    const crew = new Crew({
      fullName,
      email,
      phone,
      phoneCountryCode,
      rank,
      employeePosition: employeePosition || undefined,
      nationality,
      vesselType: vesselType || undefined,
      dateOfBirth: new Date(dateOfBirth),
      bloodType: bloodType || undefined,
      religion: religion || undefined,
      availabilityDate: new Date(availabilityDate),
      seaTimeSummary,
      // Parse and save sea service records if provided
      seaServiceRecords: seaServiceRecords ? (() => {
        try {
          const records = typeof seaServiceRecords === 'string' ? JSON.parse(seaServiceRecords) : seaServiceRecords;
          return Array.isArray(records) ? records.map(record => ({
            imoNumber: record.imoNumber || '',
            vesselName: record.vesselName || '',
            rank: record.rank || '',
            vesselType: record.vesselType || '',
            flag: record.flag || '',
            company: record.company || '',
            fromDate: record.fromDate ? new Date(record.fromDate) : undefined,
            toDate: record.toDate ? new Date(record.toDate) : undefined,
            totalDays: record.totalDays || '',
            tradingArea: record.tradingArea || '',
            reasonSignOff: record.reasonSignOff || '',
            grt: record.grt || '',
            dwt: record.dwt || '',
            engineType: record.engineType || '',
            enginePower: record.enginePower || '',
            dpClass: record.dpClass || '',
            status: record.status || ''
          })) : [];
        } catch (error) {
          console.error('Error parsing sea service records:', error);
          return [];
        }
      })() : [],
      preferredVesselType: preferredVesselType && ['Tanker', 'AHTS', 'Yacht', 'Barge', 'Container', 'Bulk Carrier', 'Offshore', 'Other'].includes(preferredVesselType) ? preferredVesselType : undefined,
      tankersEnergyVessels,
      cargoContainerBulkVessels,
      specialPurposeResearchVessels,
      passengerServiceVessels,
      additionalNotes,
      nextOfKin: {
        fullName: nextOfKinFullName,
        relationship: nextOfKinRelationship,
        phone: nextOfKinPhone,
        phoneCountryCode: nextOfKinPhoneCountryCode,
        email: nextOfKinEmail || undefined,
        bloodType: nextOfKinBloodType || undefined,
        religion: nextOfKinReligion || undefined,
        address: nextOfKinAddress
      },
      uniformDetails: {
        coverallSize: coverallSize,
        shoeSize: shoeSize
      },
      bankAccount: {
        ...(bankAccountHolderName && { holderName: bankAccountHolderName }),
        ...(bankAccountNumber && { accountNumber: bankAccountNumber }),
        ...(bankSwiftCode && { swiftCode: bankSwiftCode }),
        ...(bankName && { bankName: bankName }),
        ...(bankAddress && { bankAddress: bankAddress })
      },
      // Mark as client-created if clientId is provided (regardless of vesselId)
      // This ensures crew registered from /client/crew/register is excluded from "Available Crew" list
      clientCreated: isClientCreated,
      // Auto-approve for client if created from client portal
      approvedForClients: isClientCreated ? true : false,
      clientShortlists: isClientCreated ? [finalClientId] : [],
      // Crew type: 'onboard' or 'reliever' (defaults to 'onboard' if not provided)
      crewType: crewType && ['onboard', 'reliever'].includes(crewType) ? crewType : 'onboard',
      // General Crew flag - if true, crew only appears in Total Crew list
      isGeneralCrew: isGeneralCrew === 'true' || isGeneralCrew === true,
      certifications: {
        ...(cdcIssueDate && cdcExpiryDate ? {
          cdc: {
            issueDate: new Date(cdcIssueDate),
            expiryDate: new Date(cdcExpiryDate)
          }
        } : {}),
        ...(huetIssueDate && huetExpiryDate ? {
          huet: {
            issueDate: new Date(huetIssueDate),
            expiryDate: new Date(huetExpiryDate)
          }
        } : {}),
        ...(h2sIssueDate && h2sExpiryDate ? {
          h2s: {
            issueDate: new Date(h2sIssueDate),
            expiryDate: new Date(h2sExpiryDate)
          }
        } : {}),
        ...(stcwIssueDate && stcwExpiryDate ? {
          stcw: {
            issueDate: new Date(stcwIssueDate),
            expiryDate: new Date(stcwExpiryDate)
          }
        } : {}),
        ...(medicalCertificateIssueDate && medicalCertificateExpiryDate ? {
          medicalCertificate: {
            issueDate: new Date(medicalCertificateIssueDate),
            expiryDate: new Date(medicalCertificateExpiryDate)
          }
        } : {}),
        ...(cocIssueDate && cocExpiryDate ? {
          coc: {
            issueDate: new Date(cocIssueDate),
            expiryDate: new Date(cocExpiryDate)
          }
        } : {}),
        ...(gmdssIssueDate && gmdssExpiryDate ? {
          gmdss: {
            issueDate: new Date(gmdssIssueDate),
            expiryDate: new Date(gmdssExpiryDate)
          }
        } : {}),
        // Passport is optional
        ...(passportIssueDate && passportExpiryDate ? {
          passport: {
            issueDate: new Date(passportIssueDate),
            expiryDate: new Date(passportExpiryDate)
          }
        } : {})
      },
      documents
    });

    // Debug: Log crew documents before save
    console.log('\n🔍 Crew object documents before save:');
    Object.keys(crew.documents || {}).forEach(key => {
      const doc = crew.documents[key];

      // Skip if document doesn't exist (optional documents)
      if (!doc) {
        console.log(`   ${key}: (not provided - optional document)`);
        return;
      }

      // CRITICAL: Remove url field if it exists before saving
      if (doc.url) {
        console.error(`   ❌ ERROR: ${key} document has url field in crew object! Removing it...`);
        delete doc.url;
        // Also ensure data exists
        if (!doc.data) {
          console.error(`   ❌ CRITICAL ERROR: ${key} has url but NO data field!`);
        }
      }

      console.log(`   ${key}:`, {
        name: doc.name || 'NO NAME',
        hasData: !!doc.data,
        dataSize: doc.data ? doc.data.length + ' bytes' : 'NO DATA',
        hasUrl: !!doc.url,
        url: doc.url || 'NO URL (correct)',
        mimetype: doc.mimetype || 'NO MIMETYPE',
        size: doc.size || 0
      });
    });

    console.log('💾 Saving crew to database...');
    console.log(`   Documents being saved: ${Object.keys(crew.documents || {}).length} documents`);

    // OPTIMIZATION: Save crew WITHOUT documents first (fast - just metadata)
    // Store documents temporarily
    const documentsToSave = crew.documents;

    // Temporarily remove documents to avoid saving large buffers synchronously
    // We'll save documents asynchronously after response
    const crewDataWithoutDocs = crew.toObject();
    delete crewDataWithoutDocs.documents;
    delete crewDataWithoutDocs._id; // Remove _id for upsert
    delete crewDataWithoutDocs.__v; // Remove version key

    // Generate a new ObjectId for the crew
    const crewId = new mongoose.Types.ObjectId();
    crewDataWithoutDocs._id = crewId;

    // Save crew record quickly using updateOne with upsert (bypasses document validation)
    // This is faster than save() and doesn't require documents to be present
    await Crew.updateOne(
      { _id: crewId },
      { $set: crewDataWithoutDocs },
      { upsert: true, runValidators: false }
    );
    console.log(`✅ Crew record saved successfully with ID: ${crewId} (without documents)\n`);

    // If clientId is provided (crew registered from client portal), automatically assign to vessel if vesselId is also provided
    // Note: Even if vesselId is not provided, crew is still marked as clientCreated: true to exclude from "All Crew" list
    // IMPORTANT: Skip assignment creation if isGeneralCrew is true (general crew only appears in Total Crew)
    const isGeneralCrewFlag = isGeneralCrew === 'true' || isGeneralCrew === true;
    if (isClientCreated && vesselId && mongoose.Types.ObjectId.isValid(vesselId) && !isGeneralCrewFlag) {
      try {
        console.log(`[CLIENT CREW] Auto-assigning crew ${crewId} to vessel ${vesselId} for client ${finalClientId}`);

        // Verify vessel exists and belongs to client
        const vessel = await Vessel.findById(vesselId);
        if (!vessel) {
          console.error(`[CLIENT CREW] Vessel ${vesselId} not found - crew created but not assigned`);
          // Crew is already created, so we'll still return success but log the issue
        } else if (vessel.client.toString() !== finalClientId.toString()) {
          console.error(`[CLIENT CREW] Vessel ${vesselId} does not belong to client ${finalClientId} - crew created but not assigned`);
          // Crew is already created, so we'll still return success but log the issue
        } else {
          // Check if crew is already assigned to a vessel FOR THIS CLIENT
          const existingAssignment = await CrewAssignment.findOne({
            crew: crewId,
            client: finalClientId,
            status: { $in: ['Active', 'Pending Joining'] }
          });

          if (existingAssignment) {
            console.log(`[CLIENT CREW] Crew ${crewId} already has an active assignment`);
            // Still return success, but log the issue
          } else {
            // Create assignment record
            const assignment = new CrewAssignment({
              crew: crewId,
              vessel: vesselId,
              client: finalClientId,
              assignmentType: 'joining',
              joiningDate: new Date(availabilityDate), // Use availability date as joining date
              status: 'Active'
            });

            await assignment.save();

            // Update crew record with assignment and set status to 'approved' (onboard)
            await Crew.updateOne(
              { _id: crewId },
              {
                $set: {
                  currentVessel: vesselId,
                  currentAssignment: assignment._id,
                  assignmentStatus: 'Assigned',
                  status: 'approved' // Set status to 'approved' when manually added to vessel
                },
                $addToSet: { clientShortlists: finalClientId }
              }
            );

            console.log(`[CLIENT CREW] Successfully assigned crew ${crewId} to vessel ${vesselId} with status 'approved'`);
          }
        }
      } catch (assignmentError) {
        console.error('[CLIENT CREW] Error assigning crew to vessel:', assignmentError);
        console.error('[CLIENT CREW] Error details:', {
          message: assignmentError.message,
          stack: assignmentError.stack
        });
        // Return error if assignment fails for client-created crew
        return res.status(500).json({
          message: 'Crew created but failed to assign to vessel. Please contact support.',
          crewId: crewId,
          error: assignmentError.message
        });
      }
    }

    // Send response after assignment is created (for client-created crew)
    res.status(201).json({
      message: 'Crew registration successful',
      crewId: crewId
    });

    // Send registration confirmation email immediately (non-blocking)
    setImmediate(async () => {
      try {
        console.log('[EMAIL] Fetching crew data for email...');
        const crewForEmail = await Crew.findById(crewId)
          .select('_id fullName email rank nationality availabilityDate')
          .lean();

        if (crewForEmail && crewForEmail.email) {
          console.log('[EMAIL] Sending registration confirmation email to:', crewForEmail.email);
          console.log('[EMAIL] Crew ID for email:', crewForEmail._id);
          await sendCrewRegistrationConfirmation(crewForEmail);
          console.log('[EMAIL] Registration confirmation email sent successfully');
        } else {
          console.error('[EMAIL] Crew not found or email missing for crewId:', crewId);
        }
      } catch (emailError) {
        console.error('[EMAIL] Error sending registration confirmation email:', emailError);
        console.error('[EMAIL] Error details:', {
          message: emailError.message,
          stack: emailError.stack
        });
      }
    });

    // Save documents asynchronously (non-blocking - happens in background)
    setImmediate(async () => {
      try {
        console.log('💾 Saving documents asynchronously...');
        // Use updateOne for better performance with large buffers
        await Crew.updateOne(
          { _id: crewId },
          { $set: { documents: documentsToSave } },
          { maxTimeMS: 60000 } // 60 second timeout for document upload
        );
        console.log(`✅ Documents saved successfully for crew ${crewId}`);

        // Verify saved documents were actually saved before marking as missing
        try {
          const savedCrew = await Crew.findById(crewId);
          console.log('🔍 Verifying saved documents in database...');
          const savedDocKeys = Object.keys(savedCrew.documents || {});
          console.log(`   Total documents in database: ${savedDocKeys.length}`);

          // Check required documents (only CV and Passport are required now)
          const requiredDocs = ['cv', 'passport'];
          const missingDocs = requiredDocs.filter(doc => {
            const savedDoc = savedCrew.documents[doc];
            return !savedDoc || (!savedDoc.data && !savedDoc.url);
          });

          // Only set missing_docs if documents are actually missing
          if (missingDocs.length > 0) {
            console.error(`❌ Required documents missing after save: ${missingDocs.join(', ')}`);
            await Crew.updateOne(
              { _id: crewId },
              { $set: { status: 'missing_docs', internalComments: `Required documents missing: ${missingDocs.join(', ')}. Please re-upload documents.` } }
            );
          } else {
            // Check which documents have data (stored in DB) vs url (filesystem)
            let dbCount = 0;
            let fsCount = 0;
            savedDocKeys.forEach(key => {
              const doc = savedCrew.documents[key];
              if (doc) {
                if (doc.data) {
                  console.log(`   ✅ ${key}: Stored in DATABASE (${(doc.size / 1024).toFixed(2)} KB)`);
                  dbCount++;
                } else if (doc.url) {
                  console.log(`   ⚠️  ${key}: Stored in FILESYSTEM (${doc.url})`);
                  fsCount++;
                }
              }
            });
            console.log(`\n📊 Final Status: ${dbCount} in Database, ${fsCount} in Filesystem\n`);
          }
        } catch (verifyError) {
          console.error('Document verification error:', verifyError);
          // Don't mark as missing_docs if verification fails - documents might be saved but verification failed
        }
      } catch (docSaveError) {
        console.error('❌ Error saving documents:', docSaveError);
        // Verify if documents were actually saved despite the error
        try {
          const savedCrew = await Crew.findById(crewId);
          const requiredDocs = ['cv', 'passport'];
          const missingDocs = requiredDocs.filter(doc => {
            const savedDoc = savedCrew.documents?.[doc];
            return !savedDoc || (!savedDoc.data && !savedDoc.url);
          });

          // Only mark as missing_docs if documents are actually missing
          if (missingDocs.length > 0) {
            console.error(`❌ Required documents missing: ${missingDocs.join(', ')}`);
            await Crew.updateOne(
              { _id: crewId },
              { $set: { status: 'missing_docs', internalComments: `Document upload failed during registration. Missing: ${missingDocs.join(', ')}. Please re-upload documents.` } }
            );
          } else {
            console.log('✅ Documents were saved successfully despite error - not marking as missing_docs');
          }
        } catch (updateError) {
          console.error('Error updating crew status:', updateError);
        }
      }

      // Fetch crew for reminders (need full crew object)
      try {
        const crewForReminders = await Crew.findById(crewId);
        if (crewForReminders) {
          try {
            console.log('Creating auto reminders...');
            await createAutoRemindersForNewCrew(crewForReminders);
            console.log('Auto reminders created successfully');
          } catch (reminderError) {
            console.error('Auto reminder creation failed:', reminderError);
          }

          try {
            console.log('Sending admin notification...');
            await sendNewCrewNotification(crewForReminders);
            console.log('Admin notification sent');
            // Note: Crew confirmation email is now sent immediately after registration (see above)
          } catch (notificationError) {
            console.error('Notification error:', notificationError);
          }
        }
      } catch (asyncError) {
        console.error('Error in async processing:', asyncError);
      }
    });
  } catch (error) {
    console.error('Crew registration error:', error);
    console.error('Error details:', {
      message: error.message,
      stack: error.stack,
      name: error.name,
      code: error.code
    });

    // Log additional context for debugging
    console.error('Request context:', {
      body: req.body,
      files: req.files ? Object.keys(req.files) : 'No files',
      contentType: req.headers['content-type']
    });

    res.status(500).json({
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// Get all crew (admin only)
router.get('/', auth, adminAuth, async (req, res) => {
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
      sortBy = 'submittedAt',
      sortOrder = 'desc'
    } = req.query;

    const query = {};

    // Exclude client-created crew from admin panel (they only show in client's My Fleet)
    // Crew registered from /client/crew/register should NOT appear in admin's "All Crew" list
    query.clientCreated = { $ne: true };

    if (status) query.status = status;
    if (rank) query.rank = rank;
    if (nationality) query.nationality = { $regex: nationality, $options: 'i' };
    if (vesselExperience) query.preferredVesselType = vesselExperience;
    if (submissionDateFrom || submissionDateTo) {
      query.submittedAt = {};
      if (submissionDateFrom) query.submittedAt.$gte = new Date(submissionDateFrom);
      if (submissionDateTo) query.submittedAt.$lte = new Date(submissionDateTo);
    }
    if (search) {
      query.$or = [
        { fullName: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } }
      ];
    }

    const sortOptions = {};
    sortOptions[sortBy] = sortOrder === 'desc' ? -1 : 1;

    // Use aggregation to support allowDiskUse for large sorts
    // Note: The $match stage includes clientCreated filter from query object above
    // This ensures client-created crew (from /client/crew/register) are excluded
    const crews = await Crew.aggregate([
      {
        $match: query  // Includes clientCreated: { $ne: true } filter
      },
      {
        $project: {
          documents: 0
        }
      },
      {
        $sort: sortOptions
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
    console.error('Get crews error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Serve document from database (general endpoint for any document type)
// IMPORTANT: This route must come BEFORE /:id route to avoid route matching conflicts
router.get('/:id/document/:docType', auth, allowAdminOrClient, async (req, res) => {
  try {
    console.log(`[DOCUMENT SERVE] Request received: ${req.method} ${req.path}`);
    console.log(`[DOCUMENT SERVE] Params: id=${req.params.id}, docType=${req.params.docType}`);

    const docType = req.params.docType;

    // PERFORMANCE: Only fetch the specific document being requested + crew name
    const crew = await Crew.findById(req.params.id).select({
      [`documents.${docType}`]: 1,
      fullName: 1
    });

    if (!crew) {
      console.log(`[DOCUMENT SERVE] Crew not found: ${req.params.id}`);
      return res.status(404).json({ message: 'Crew not found' });
    }

    const document = crew.documents && crew.documents[docType];

    if (!document) {
      console.log(`[DOCUMENT SERVE] Document not found: ${docType} for crew ${crew.fullName}`);
      return res.status(404).json({ message: `${docType} document not found` });
    }

    console.log(`[DOCUMENT SERVE] Serving ${docType} for crew ${crew.fullName} (${crew._id})`);
    console.log(`[DOCUMENT SERVE] Has data: ${!!document.data}, Has url: ${!!document.url}`);

    // Serve from database if data exists, otherwise try filesystem (backward compatibility)
    if (document.data) {
      console.log(`[DOCUMENT SERVE] Serving from DATABASE (${document.data.length} bytes)`);
      res.setHeader('Content-Type', document.mimetype || 'application/pdf');
      const isDownload = req.query.download === 'true';
      res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${document.name}"`);
      res.setHeader('Content-Length', document.size || document.data.length);
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      // Set CORS headers properly
      const origin = req.headers.origin;
      const allowedOrigins = [
        'http://localhost:3000',
        'http://127.0.0.1:3000',

        'https://crewdex.com.au',
        // 'http://crewdex.com.au'
      ];

      if (origin && allowedOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
      } else {
        res.setHeader('Access-Control-Allow-Origin', process.env.NODE_ENV === 'production'
          ? (allowedOrigins[0] || '*')
          : '*');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.send(document.data);
    } else if (document.url) {
      // Check if URL is external (http/https)
      if (document.url.startsWith('http://') || document.url.startsWith('https://')) {
        console.log(`[DOCUMENT SERVE] Proxying URL via server: ${document.url}`);
        try {
          const object = await resolveScanObjectStream({
            url: document.url,
            s3Key: document.s3Key,
            fileType: document.mimetype,
          });
          if (!object?.stream) {
            return res.status(404).json({ message: 'Document file not available' });
          }

          res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

          const isDownload = req.query.download === 'true';
          const fileName = document.name || 'document';
          pipeObjectStreamToResponse(res, object, {
            fileName,
            contentTypeFallback: document.mimetype || 'application/pdf',
            disposition: isDownload ? 'attachment' : 'inline',
          });
        } catch (proxyError) {
          console.error(`[DOCUMENT SERVE] Error proxying URL:`, proxyError.message);
          return res.status(502).json({
            message: 'Failed to fetch document from storage',
            error: proxyError.message
          });
        }
      } else {
        // Local filesystem path
        console.log(`[DOCUMENT SERVE] Serving from FILESYSTEM (${document.url})`);
        const fs = require('fs');
        const path = require('path');
        let filePath = document.url;

        if (filePath.startsWith('/')) {
          filePath = filePath.substring(1);
        }

        const fullPath = path.resolve(path.join(__dirname, '..', filePath));

        if (!fs.existsSync(fullPath)) {
          return res.status(404).json({ message: 'Document file not found on server' });
        }

        const isDownload = req.query.download === 'true';
        if (isDownload) {
          res.download(fullPath, document.name);
        } else {
          res.sendFile(fullPath);
        }
      }
    } else {
      console.log(`[DOCUMENT SERVE] ERROR: No data or url found for ${docType}`);
      return res.status(404).json({ message: 'Document file not available' });
    }
  } catch (error) {
    console.error('Serve document error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Stream certificate scan from crew profile subdocument (private S3 — not public URL)
router.get('/:id/certificate-record/:recordId/scan', auth, allowAdminOrClient, async (req, res) => {
  try {
    const crew = await Crew.findById(req.params.id).select('certificateRecords fullName');
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    const recordId = String(req.params.recordId || '').trim();
    let record = null;
    if (recordId && crew.certificateRecords?.id) {
      record = crew.certificateRecords.id(recordId);
    }
    if (!record && /^\d+$/.test(recordId)) {
      const idx = Number(recordId);
      record = Array.isArray(crew.certificateRecords) ? crew.certificateRecords[idx] : null;
    }
    if (!record) {
      return res.status(404).json({ message: 'Certificate record not found' });
    }

    const clientOid = getClientOidForCrewFileRequest(req);
    const resolved = await resolveCrewCertificateScanStream(clientOid, crew._id, record);
    if (!resolved?.object?.stream) {
      return res.status(404).json({ message: 'Certificate file not available' });
    }

    const scan = resolved.scanMeta || {};
    const fileName = String(scan.fileName || 'certificate.pdf').trim() || 'certificate.pdf';
    pipeObjectStreamToResponse(res, resolved.object, {
      fileName,
      contentTypeFallback: scan.fileType || 'application/pdf',
    });
  } catch (error) {
    console.error('[CERTIFICATE RECORD SCAN]', error);
    if (!res.headersSent) {
      res.status(500).json({ message: 'Server error' });
    }
  }
});

// Get crew by ID (admin or client for their own crew) - optimized to exclude heavy document Buffers
router.get('/:id', auth, async (req, res) => {
  try {
    // Exclude document.data buffers using projection for faster response
    const crew = await Crew.findById(req.params.id)
      .select(DOCUMENT_DATA_PROJECTION);

    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    // Check if user is client and crew belongs to them
    const userType = req.userType || (req.user?.role ? 'admin' : 'client');
    if (userType === 'client' || userType === 'operation') {
      // Verify crew is client-created and belongs to client's vessels
      if (!crew.clientCreated) {
        return res.status(403).json({ message: 'You can only view crew members you created' });
      }

      // Staff users can view crew from profile flow without strict vessel-assignment block.
      if (!req.user?.isStaff) {
        // Check if crew is assigned to any of client's vessels
        const CrewAssignment = require('../models/CrewAssignment');
        const Vessel = require('../models/Vessel');
        const clientVessels = await Vessel.find({ client: req.user._id }).select('_id');
        const vesselIds = clientVessels.map(v => v._id);

        const assignment = await CrewAssignment.findOne({
          crew: crew._id,
          vessel: { $in: vesselIds },
          client: req.user._id
        });

        if (!assignment) {
          return res.status(403).json({ message: 'Crew member is not assigned to your vessels' });
        }
      }
    } else if (userType === 'vessel') {
      const ownVessel = String(req.user?.vessel?._id || req.user?.vessel || '');
      const crewVessel = String(crew.currentVessel || '');
      if (ownVessel && crewVessel && String(crewVessel) !== ownVessel) {
        return res.status(403).json({ message: 'Access denied' });
      }
    } else if (userType !== 'admin') {
      return res.status(403).json({ message: 'Access denied' });
    }

    // Convert to plain object so we can safely modify before sending
    const crewObj = crew.toObject();

    // Log documents for debugging (metadata only)
    console.log(`[DEBUG] ${userType === 'admin' ? 'Admin' : 'Client'} viewing crew ${crewObj.fullName} (ID: ${crewObj._id})`);
    console.log('[DEBUG] Documents present:', Object.keys(crewObj.documents || {}));
    console.log('[DEBUG] Total documents:', Object.keys(crewObj.documents || {}).length);

    // Strip any accidental data fields and keep only metadata
    crewObj.documents = sanitizeDocuments(crewObj.documents);

    res.json(crewObj);
  } catch (error) {
    console.error('Get crew error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update crew details (client can update their own crew) - with file upload support
router.put('/:id', auth, upload.fields([
  { name: 'cv', maxCount: 1 },
  { name: 'passport', maxCount: 1 },
  { name: 'stcw', maxCount: 1 },
  { name: 'coc', maxCount: 1 },
  { name: 'seamanBook', maxCount: 1 },
  { name: 'visa', maxCount: 1 },
  { name: 'photo', maxCount: 1 },
  { name: 'aramcoApproveLetter', maxCount: 1 },
  { name: 'lastAppraisals', maxCount: 1 },
  { name: 'additionalVisas', maxCount: 1 },
  { name: 'adnocApproveLetter', maxCount: 1 },
  { name: 'marlinsScoreCard', maxCount: 1 },
  { name: 'nebosh', maxCount: 1 },
  { name: 'poshSafety', maxCount: 1 }
]), [
  body('fullName').optional().trim(),
  body('email').optional({ checkFalsy: true }).custom((value) => {
    if (!value || value.trim() === '') return true;
    const validator = require('validator');
    if (!validator.isEmail(value)) {
      throw new Error('Invalid email format');
    }
    return true;
  }).normalizeEmail(),
  body('phone').optional({ checkFalsy: true }).trim(),
  body('phoneCountryCode').optional({ checkFalsy: true }).trim(),
  body('rank').optional().trim(),
  body('nationality').optional().trim(),
  body('dateOfBirth').optional({ checkFalsy: true }).isISO8601(),
  body('availabilityDate').optional({ checkFalsy: true }).isISO8601(),
  body('vesselType').optional().trim(),
  body('preferredVesselType').optional().custom((value) => {
    // Allow empty strings, undefined, or null
    if (!value || value.trim() === '') return true;
    // If provided, validate against allowed values
    const allowedValues = ['Tanker', 'AHTS', 'Yacht', 'Barge', 'Container', 'Bulk Carrier', 'Offshore', 'Other'];
    if (!allowedValues.includes(value)) {
      throw new Error(`Preferred vessel type must be one of: ${allowedValues.join(', ')}`);
    }
    return true;
  }),
  body('seaTimeSummary').optional().trim(),
  body('additionalNotes').optional().trim(),
  // Next of Kin
  body('nextOfKinFullName').optional().trim(),
  body('nextOfKinRelationship').optional().trim(),
  body('nextOfKinPhone').optional({ checkFalsy: true }).trim(),
  body('nextOfKinPhoneCountryCode').optional({ checkFalsy: true }).trim(),
  body('nextOfKinEmail').optional({ checkFalsy: true }).custom((value) => {
    if (!value || value.trim() === '') return true;
    const validator = require('validator');
    if (!validator.isEmail(value)) {
      throw new Error('Invalid email format');
    }
    return true;
  }).normalizeEmail(),
  body('nextOfKinAddress').optional().trim(),
  // Uniform Details
  body('coverallSize').optional().trim(),
  body('shoeSize').optional().trim(),
  // Bank Account
  body('bankAccountHolderName').optional().trim(),
  body('bankAccountNumber').optional().trim(),
  body('bankSwiftCode').optional().trim(),
  body('bankName').optional().trim(),
  body('bankAddress').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      console.log('[CREW UPDATE] Validation errors:', JSON.stringify(errors.array(), null, 2));
      console.log('[CREW UPDATE] Request body:', JSON.stringify(req.body, null, 2));
      return res.status(400).json({
        message: 'Validation failed',
        errors: errors.array()
      });
    }

    const crew = await Crew.findById(req.params.id);
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    // Check if user is client and crew belongs to them
    const userType = req.user.role ? 'admin' : 'client';
    if (userType === 'client') {
      // Verify crew is client-created and belongs to client's vessels
      if (!crew.clientCreated) {
        return res.status(403).json({ message: 'You can only update crew members you created' });
      }

      // Staff users can update training/certificates from crew profile flow.
      if (!req.user?.isStaff) {
        // Check if crew is assigned to any of client's vessels
        const CrewAssignment = require('../models/CrewAssignment');
        const Vessel = require('../models/Vessel');
        const clientVessels = await Vessel.find({ client: req.user._id }).select('_id');
        const vesselIds = clientVessels.map(v => v._id);

        const assignment = await CrewAssignment.findOne({
          crew: crew._id,
          vessel: { $in: vesselIds },
          client: req.user._id
        });

        if (!assignment) {
          return res.status(403).json({ message: 'Crew member is not assigned to your vessels' });
        }
      }
    }

    const {
      fullName, email, phone, phoneCountryCode, rank, employeePosition, nationality, vesselType,
      dateOfBirth, availabilityDate, seaTimeSummary, preferredVesselType,
      tankersEnergyVessels, cargoContainerBulkVessels,
      specialPurposeResearchVessels, passengerServiceVessels,
      additionalNotes,
      nextOfKinFullName, nextOfKinRelationship, nextOfKinPhone, nextOfKinPhoneCountryCode, nextOfKinEmail,
      nextOfKinAddress,
      nextOfKinEmergencyPriority,
      nextOfKinAllotmentBeneficiary,
      coverallSize, shoeSize,
      bankAccountHolderName, bankAccountNumber, bankSwiftCode, bankName, bankAddress,
      seaServiceRecords,
      trainingRecords,
      medicalRecords,
      travelHistory
    } = req.body;

    // Build update object
    const updateData = {};

    if (fullName) updateData.fullName = fullName;
    if (email) updateData.email = email;
    if (phone) updateData.phone = phone;
    if (phoneCountryCode) updateData.phoneCountryCode = phoneCountryCode;
    if (rank) updateData.rank = rank;
    if (employeePosition !== undefined) updateData.employeePosition = employeePosition || undefined;
    if (nationality) updateData.nationality = nationality;
    if (vesselType) updateData.vesselType = vesselType;
    if (dateOfBirth) updateData.dateOfBirth = new Date(dateOfBirth);
    if (availabilityDate) updateData.availabilityDate = new Date(availabilityDate);
    if (seaTimeSummary !== undefined) updateData.seaTimeSummary = seaTimeSummary;
    if (preferredVesselType) updateData.preferredVesselType = preferredVesselType;
    if (tankersEnergyVessels) updateData.tankersEnergyVessels = tankersEnergyVessels;
    if (cargoContainerBulkVessels) updateData.cargoContainerBulkVessels = cargoContainerBulkVessels;
    if (specialPurposeResearchVessels) updateData.specialPurposeResearchVessels = specialPurposeResearchVessels;
    if (passengerServiceVessels) updateData.passengerServiceVessels = passengerServiceVessels;
    if (additionalNotes !== undefined) updateData.additionalNotes = additionalNotes;

    // Next of Kin
    if (
      nextOfKinFullName ||
      nextOfKinRelationship ||
      nextOfKinPhone ||
      nextOfKinPhoneCountryCode ||
      nextOfKinEmail !== undefined ||
      nextOfKinAddress ||
      nextOfKinEmergencyPriority ||
      nextOfKinAllotmentBeneficiary
    ) {
      const existingNextOfKin = crew.nextOfKin?.toObject ? crew.nextOfKin.toObject() : (crew.nextOfKin || {});
      updateData.nextOfKin = {
        ...existingNextOfKin,
        ...(nextOfKinFullName && { fullName: nextOfKinFullName }),
        ...(nextOfKinRelationship && { relationship: nextOfKinRelationship }),
        ...(nextOfKinPhone && { phone: nextOfKinPhone }),
        ...(nextOfKinPhoneCountryCode && { phoneCountryCode: nextOfKinPhoneCountryCode }),
        ...(nextOfKinEmail !== undefined && { email: nextOfKinEmail || undefined }),
        ...(nextOfKinAddress && { address: nextOfKinAddress }),
        ...(nextOfKinEmergencyPriority && { emergencyPriority: nextOfKinEmergencyPriority }),
        ...(nextOfKinAllotmentBeneficiary && { allotmentBeneficiary: nextOfKinAllotmentBeneficiary })
      };
    }

    // Uniform Details
    if (coverallSize || shoeSize) {
      updateData.uniformDetails = {
        ...crew.uniformDetails.toObject(),
        ...(coverallSize && { coverallSize }),
        ...(shoeSize && { shoeSize })
      };
    }

    // Bank Account
    if (bankAccountHolderName || bankAccountNumber || bankSwiftCode !== undefined || bankName || bankAddress) {
      updateData.bankAccount = {
        ...(crew.bankAccount ? crew.bankAccount.toObject() : {}),
        ...(bankAccountHolderName && { holderName: bankAccountHolderName }),
        ...(bankAccountNumber && { accountNumber: bankAccountNumber }),
        ...(bankSwiftCode !== undefined && { swiftCode: bankSwiftCode || undefined }),
        ...(bankName && { bankName }),
        ...(bankAddress && { bankAddress })
      };
    }

    // Sea Service Records
    if (seaServiceRecords !== undefined) {
      try {
        // Parse if it's a JSON string, otherwise use as-is
        const records = typeof seaServiceRecords === 'string' ? JSON.parse(seaServiceRecords) : seaServiceRecords;
        if (Array.isArray(records)) {
          updateData.seaServiceRecords = records.map(record => ({
            imoNumber: record.imoNumber || '',
            vesselName: record.vesselName || '',
            rank: record.rank || '',
            vesselType: record.vesselType || '',
            flag: record.flag || '',
            company: record.company || '',
            fromDate: record.fromDate ? new Date(record.fromDate) : undefined,
            toDate: record.toDate ? new Date(record.toDate) : undefined,
            totalDays: record.totalDays || '',
            tradingArea: record.tradingArea || '',
            reasonSignOff: record.reasonSignOff || '',
            grt: record.grt || '',
            dwt: record.dwt || '',
            engineType: record.engineType || '',
            enginePower: record.enginePower || '',
            dpClass: record.dpClass || '',
            status: record.status || ''
          }));
        }
      } catch (error) {
        console.error('Error parsing sea service records:', error);
        return res.status(400).json({ message: 'Invalid sea service records format' });
      }
    }

    // Training Records
    if (trainingRecords !== undefined) {
      try {
        const records = typeof trainingRecords === 'string' ? JSON.parse(trainingRecords) : trainingRecords;
        if (Array.isArray(records)) {
          updateData.trainingRecords = records.map(record => ({
            trainingType: record.trainingType || '',
            courseName: record.courseName || '',
            providerInstitute: record.providerInstitute || '',
            startDate: record.startDate ? new Date(record.startDate) : undefined,
            endDate: record.endDate ? new Date(record.endDate) : undefined,
            certificateNumber: record.certificateNumber || '',
            certificateExpiry: record.certificateExpiry ? new Date(record.certificateExpiry) : undefined,
            result: record.result || '',
            documentUrl: record.documentUrl || ''
          }));
        }
      } catch (error) {
        console.error('Error parsing training records:', error);
        return res.status(400).json({ message: 'Invalid training records format' });
      }
    }

    // Medical Records
    if (medicalRecords !== undefined) {
      try {
        const records = typeof medicalRecords === 'string' ? JSON.parse(medicalRecords) : medicalRecords;
        if (Array.isArray(records)) {
          updateData.medicalRecords = records.map(record => ({
            dateTime: record.dateTime ? new Date(record.dateTime) : undefined,
            category: record.category || '',
            complaint: record.complaint || '',
            diagnosis: record.diagnosis || '',
            treatmentGiven: record.treatmentGiven || '',
            fitnessForDuty: record.fitnessForDuty || '',
            treatedBy: record.treatedBy || ''
          }));
        }
      } catch (error) {
        console.error('Error parsing medical records:', error);
        return res.status(400).json({ message: 'Invalid medical records format' });
      }
    }

    // Travel History
    if (travelHistory !== undefined) {
      try {
        const records = typeof travelHistory === 'string' ? JSON.parse(travelHistory) : travelHistory;
        if (Array.isArray(records)) {
          updateData.travelHistory = records.map(record => ({
            travelDate: record.travelDate ? new Date(record.travelDate) : undefined,
            origin: record.origin || '',
            destination: record.destination || '',
            purpose: record.purpose || '',
            visaType: record.visaType || '',
            carrierFlight: record.carrierFlight || '',
            costUsd: record.costUsd || '',
            paidBy: record.paidBy || '',
            status: record.status || ''
          }));
        }
      } catch (error) {
        console.error('Error parsing travel history:', error);
        return res.status(400).json({ message: 'Invalid travel history format' });
      }
    }

    // Process uploaded documents if any - use dot notation to update only specific documents
    if (req.files && Object.keys(req.files).length > 0) {
      console.log('[CREW UPDATE] Processing uploaded files:', Object.keys(req.files));

      for (const fieldName of Object.keys(req.files)) {
        if (req.files[fieldName] && req.files[fieldName].length > 0) {
          const file = req.files[fieldName][0];
          console.log(`[CREW UPDATE] Uploading ${fieldName}: ${file.originalname}`);

          try {
            // Upload to S3
            const uploadResult = await uploadDocument(
              file.buffer,
              file.originalname,
              file.mimetype,
              fieldName,
              'documents'
            );

            // Store document metadata (without buffer) in MongoDB
            const docObj = {
              fileName: uploadResult.fileName,
              url: uploadResult.fileUrl,
              fileType: uploadResult.fileType,
              fileSize: uploadResult.fileSize,
              status: uploadResult.status,
              uploadedAt: new Date()
            };

            // Use dot notation to update only this specific document field
            // This preserves all other documents (like required passport)
            updateData[`documents.${fieldName}`] = docObj;

            console.log(`[CREW UPDATE] ✅ Document ${fieldName} uploaded successfully`);
          } catch (uploadError) {
            console.error(`[CREW UPDATE] ❌ Upload failed for ${fieldName}:`, uploadError);
            return res.status(500).json({
              message: `Failed to upload ${fieldName}: ${uploadError.message}`
            });
          }
        }
      }
    }

    const updatedCrew = await Crew.findByIdAndUpdate(
      req.params.id,
      { $set: updateData },
      { new: true, runValidators: true }
    );

    res.json({
      message: 'Crew updated successfully',
      crew: updatedCrew
    });
  } catch (error) {
    console.error('Error updating crew:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Add certificate record with optional scan upload
router.post('/:id/certificates', auth, upload.single('scan'), async (req, res) => {
  try {
    const crew = await Crew.findById(req.params.id);
    if (!crew) return res.status(404).json({ message: 'Crew not found' });

    const roleText = String(req.user?.role || req.user?.designation || '').toLowerCase();
    if (roleText.includes('crew')) {
      return res.status(403).json({ message: 'Crew role can only view certificates' });
    }

    const userType = req.user.role ? 'admin' : 'client';
    if (userType === 'client') {
      if (!crew.clientCreated) {
        return res.status(403).json({ message: 'You can only update crew members you created' });
      }
      // Staff users can record certificates for client-created crew from profile view.
      // Keep assignment restriction for non-staff client users.
      if (!req.user?.isStaff) {
        const clientVessels = await Vessel.find({ client: req.user._id }).select('_id');
        const vesselIds = clientVessels.map(v => v._id);
        const assignment = await CrewAssignment.findOne({
          crew: crew._id,
          vessel: { $in: vesselIds },
          client: req.user._id
        });
        if (!assignment) {
          return res.status(403).json({ message: 'Crew member is not assigned to your vessels' });
        }
      }
    }

    const {
      certificateFor,
      crewMemberOrVessel,
      certificateType,
      certificateNumber,
      issuingAuthority,
      countryOfIssue,
      issueDate,
      expiryDate,
      stcwRegulation,
      autoAlert,
      aiVerify
    } = req.body;

    if (!certificateNumber || !issuingAuthority || !issueDate || !expiryDate) {
      return res.status(400).json({ message: 'Certificate Number, Issuing Authority, Issue Date and Expiry Date are required' });
    }
    if (!req.file) {
      return res.status(400).json({ message: 'Certificate scan upload is required' });
    }

    const issue = new Date(issueDate);
    const expiry = new Date(expiryDate);
    if (Number.isNaN(issue.getTime()) || Number.isNaN(expiry.getTime())) {
      return res.status(400).json({ message: 'Issue Date and Expiry Date must be valid dates' });
    }
    if (expiry <= issue) {
      return res.status(400).json({ message: 'Expiry Date must be after Issue Date' });
    }

    const certTypeMeta = CERTIFICATE_TYPE_OPTIONS.find((o) => o.key === certificateType);
    const certTypeLabel = certTypeMeta?.label || certificateType || 'Certificate';

    const uploadResult = await uploadDocument(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      certificateType || 'certificate',
      'certificates'
    );
    const scanMeta = {
      fileName: uploadResult.fileName || req.file.originalname,
      url: uploadResult.fileUrl || null,
      s3Key: uploadResult.s3Key || '',
      fileType: uploadResult.fileType || req.file.mimetype,
      fileSize: uploadResult.fileSize || req.file.size
    };

    const record = {
      certificateFor: certificateFor === 'Vessel' ? 'Vessel' : 'Crew Member',
      crewMemberOrVessel: String(crewMemberOrVessel || '').trim(),
      certificateType: certificateType || '',
      certificateTypeLabel: certTypeLabel,
      certificateNumber: String(certificateNumber || '').trim(),
      issuingAuthority: String(issuingAuthority || '').trim(),
      countryOfIssue: String(countryOfIssue || '').trim(),
      issueDate: issue,
      expiryDate: expiry,
      stcwRegulation: String(stcwRegulation || 'N/A').trim() || 'N/A',
      autoAlert: String(autoAlert) === 'false' ? false : true,
      aiVerify: String(aiVerify) === 'true',
      aiVerified: false,
      scan: scanMeta
    };

    if (!Array.isArray(crew.certificateRecords)) crew.certificateRecords = [];
    crew.certificateRecords.push(record);

    if (certTypeMeta?.certKey) {
      const key = certTypeMeta.certKey;
      const currentCerts = crew.certifications?.toObject ? crew.certifications.toObject() : (crew.certifications || {});
      crew.certifications = {
        ...currentCerts,
        [key]: {
          issueDate: issue,
          expiryDate: expiry
        }
      };
    }

    await crew.save();
    const updatedCrew = await Crew.findById(req.params.id).select(DOCUMENT_DATA_PROJECTION);
    return res.status(201).json({
      message: 'Certificate saved successfully',
      crew: updatedCrew
    });
  } catch (error) {
    console.error('Error adding certificate:', error);
    return res.status(500).json({ message: 'Failed to save certificate', error: error.message });
  }
});

// Add training record with optional certificate upload (S3)
router.post('/:id/training-records', auth, upload.single('certificate'), async (req, res) => {
  try {
    const crew = await Crew.findById(req.params.id);
    if (!crew) return res.status(404).json({ message: 'Crew not found' });

    const roleText = String(req.user?.role || req.user?.designation || '').toLowerCase();
    if (roleText.includes('crew')) {
      return res.status(403).json({ message: 'Crew role can only view training records' });
    }

    const userType = req.user.role ? 'admin' : 'client';
    if (userType === 'client') {
      if (!crew.clientCreated) {
        return res.status(403).json({ message: 'You can only update crew members you created' });
      }
      if (!req.user?.isStaff) {
        const CrewAssignment = require('../models/CrewAssignment');
        const Vessel = require('../models/Vessel');
        const clientVessels = await Vessel.find({ client: req.user._id }).select('_id');
        const vesselIds = clientVessels.map(v => v._id);
        const assignment = await CrewAssignment.findOne({
          crew: crew._id,
          vessel: { $in: vesselIds },
          client: req.user._id
        });
        if (!assignment) {
          return res.status(403).json({ message: 'Crew member is not assigned to your vessels' });
        }
      }
    }

    const {
      trainingType,
      courseName,
      providerInstitute,
      startDate,
      endDate,
      certificateNumber,
      certificateExpiry,
      result
    } = req.body;

    if (!String(courseName || '').trim()) {
      return res.status(400).json({ message: 'Course name is required' });
    }

    let documentUrl = '';
    if (req.file) {
      const uploadResult = await uploadDocument(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype,
        'training-certificate',
        'training-certificates'
      );
      documentUrl = uploadResult.fileUrl || '';
    }

    const record = {
      trainingType: String(trainingType || '').trim(),
      courseName: String(courseName || '').trim(),
      providerInstitute: String(providerInstitute || '').trim(),
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
      certificateNumber: String(certificateNumber || '').trim(),
      certificateExpiry: certificateExpiry ? new Date(certificateExpiry) : undefined,
      result: String(result || '').trim(),
      documentUrl
    };

    if (!Array.isArray(crew.trainingRecords)) crew.trainingRecords = [];
    crew.trainingRecords.push(record);
    await crew.save();

    const updatedCrew = await Crew.findById(req.params.id).select(DOCUMENT_DATA_PROJECTION);
    return res.status(201).json({ message: 'Training saved successfully', crew: updatedCrew });
  } catch (error) {
    console.error('Error adding training record:', error);
    return res.status(500).json({ message: 'Failed to save training', error: error.message });
  }
});

// Update crew status (admin only)
router.patch('/:id/status', auth, adminAuth, [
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

// Download CV (admin only)
// Prefer serving the original uploaded CV (DB buffer or proxied URL). Fall back to generated RTF only if original not available.
router.get('/:id/cv', auth, adminAuth, async (req, res) => {
  try {
    // Fetch only the cv document and crew name (may include data or url)
    const crew = await Crew.findById(req.params.id).select({ 'documents.cv': 1, fullName: 1 });

    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    if (!crew.documents || !crew.documents.cv) {
      return res.status(404).json({ message: 'CV not found' });
    }

    const cvDoc = crew.documents.cv;

    // 1) Serve DB buffer if present
    if (cvDoc.data) {
      console.log(`[CV DOWNLOAD] Serving CV from database buffer for crew ${crew.fullName} (${crew._id})`);
      res.setHeader('Content-Type', cvDoc.mimetype || 'application/octet-stream');
      const filename = cvDoc.name || `CV_${crew._id}`;
      const isDownload = req.query.download === 'true';
      res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${filename}"`);
      if (cvDoc.size) res.setHeader('Content-Length', cvDoc.size);
      return res.send(cvDoc.data);
    }

    // 2) Proxy external URL (S3/public links) if available
    if (cvDoc.url) {
      const url = cvDoc.url;
      if (url.startsWith('http://') || url.startsWith('https://')) {
        try {
          console.log(`[CV DOWNLOAD] Proxying external CV URL: ${url}`);
          const axios = require('axios');
          const response = await axios.get(url, { responseType: 'stream', timeout: 30000 });
          res.setHeader('Content-Type', response.headers['content-type'] || cvDoc.mimetype || 'application/octet-stream');
          const filename = cvDoc.name || `CV_${crew._id}`;
          const isDownload = req.query.download === 'true';
          res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${filename}"`);
          return response.data.pipe(res);
        } catch (proxyErr) {
          console.error('[CV DOWNLOAD] Error proxying CV URL:', proxyErr && proxyErr.message ? proxyErr.message : proxyErr);
          // fall through to fallback
        }
      } else {
        // Local filesystem path fallback
        try {
          console.log(`[CV DOWNLOAD] Serving CV from filesystem path: ${cvDoc.url}`);
          const fs = require('fs');
          const path = require('path');
          let filePath = cvDoc.url;
          if (filePath.startsWith('/')) filePath = filePath.substring(1);
          const fullPath = path.resolve(path.join(__dirname, '..', filePath));
          if (fs.existsSync(fullPath)) {
            const filename = cvDoc.name || `CV_${crew._id}`;
            const isDownload = req.query.download === 'true';
            if (isDownload) return res.download(fullPath, filename);
            return res.sendFile(fullPath);
          } else {
            console.warn('[CV DOWNLOAD] Filesystem CV not found:', fullPath);
          }
        } catch (fsErr) {
          console.error('[CV DOWNLOAD] Filesystem serve error:', fsErr);
        }
      }
    }

    // 3) Fallback: generate RTF/Word-like document from crew metadata (legacy behaviour)
    console.log(`[CV DOWNLOAD] No original CV buffer/url available for crew ${crew.fullName} (${crew._id}). Generating RTF fallback.`);
    const wordContent = generateWordDocumentLegacy(crew, {
      template: 'cfm-branded',
      includeLogo: true,
      addWatermark: true
    });

    res.setHeader('Content-Type', 'application/rtf');
    res.setHeader('Content-Disposition', `attachment; filename="CV_${crew.fullName.replace(/\\s+/g, '_')}_CFMGroup.rtf"`);
    res.setHeader('Cache-Control', 'no-cache');
    res.send(wordContent);
  } catch (error) {
    console.error('Download CV error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Format CV with specific template (admin only)
router.post('/:id/cv/format', auth, adminAuth, [
  body('template').isIn(['cfm-branded', 'minimal', 'modern', 'executive', 'technical']),
  body('includeLogo').optional().isBoolean(),
  body('addWatermark').optional().isBoolean(),
  body('includeContactInfo').optional().isBoolean(),
  body('includeCompanyDetails').optional().isBoolean()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const crew = await Crew.findById(req.params.id);
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    if (!crew.documents.cv) {
      return res.status(404).json({ message: 'CV not found' });
    }

    const {
      template,
      includeLogo = true,
      addWatermark = true,
      includeContactInfo = true,
      includeCompanyDetails = true
    } = req.body;

    // Generate formatted Word document using template service
    const wordContent = cvTemplateService.generateCV(crew, template, {
      includeLogo,
      addWatermark,
      includeContactInfo,
      includeCompanyDetails
    });

    // Set RTF document headers
    res.setHeader('Content-Type', 'application/rtf');
    res.setHeader('Content-Disposition', `attachment; filename="Formatted_CV_${crew.fullName.replace(/\s+/g, '_')}_${template}.rtf"`);
    res.setHeader('Cache-Control', 'no-cache');

    res.send(wordContent);
  } catch (error) {
    console.error('Format CV error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get available CV templates (admin only)
router.get('/templates', auth, adminAuth, async (req, res) => {
  try {
    const templates = cvTemplateService.getTemplates();
    res.json({ templates });
  } catch (error) {
    console.error('Get CV templates error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Download raw CV (improved): allow admin, authorized client, or proxy public URLs
// Use optionalAuth so public S3 links can be proxied without requiring a token
router.get('/:id/cv/raw', optionalAuth, async (req, res) => {
  try {
    console.log(`[RAW CV] Request: id=${req.params.id} - tokenPresent=${!!req.header('Authorization')}`);

    const crew = await Crew.findById(req.params.id).select({ 'documents.cv': 1, fullName: 1 });

    if (!crew) {
      console.log('[RAW CV] Crew not found:', req.params.id);
      return res.status(404).json({ message: 'Crew not found' });
    }

    const cvDoc = crew.documents && crew.documents.cv;
    if (!cvDoc) {
      console.log(`[RAW CV] CV document missing for crew ${crew.fullName} (${crew._id})`);
      return res.status(404).json({ message: 'CV not found' });
    }

    // Authorization decision
    let allowed = false;
    let allowPublicProxy = false;

    // Admins are allowed
    if (req.userType === 'admin') {
      console.log('[RAW CV] Access granted: userType=admin');
      allowed = true;
    } else if (req.userType === 'client') {
      // For clients, verify this crew is associated with one of their vessels (same logic as /:id)
      try {
        const Vessel = require('../models/Vessel');
        const CrewAssignment = require('../models/CrewAssignment');
        const clientVessels = await Vessel.find({ client: req.user._id }).select('_id');
        const vesselIds = clientVessels.map(v => v._id);
        const assignment = await CrewAssignment.findOne({
          crew: crew._id,
          vessel: { $in: vesselIds },
          client: req.user._id
        });
        if (assignment) {
          console.log('[RAW CV] Access granted: client owns/has assignment for this crew');
          allowed = true;
        } else {
          console.log('[RAW CV] Access denied: client does not have assignment for this crew');
        }
      } catch (authErr) {
        console.error('[RAW CV] Client authorization check error:', authErr);
      }
    } else {
      // No token - allow only if CV has a public http(s) URL we can proxy
      const url = cvDoc.url;
      if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
        // Basic heuristic for public S3 links or external http(s) links
        if (url.includes('amazonaws') || url.includes('s3.') || url.includes('http')) {
          console.log('[RAW CV] No-token request but CV has external URL; allowing proxy for public URL');
          allowPublicProxy = true;
          allowed = true;
        }
      }
    }

    if (!allowed) {
      console.log('[RAW CV] Access forbidden for request:', {
        userType: req.userType || 'none',
        crewId: crew._id
      });
      return res.status(req.header('Authorization') ? 403 : 401).json({ message: 'Access denied' });
    }

    // Serve the CV: prefer DB buffer, otherwise proxy/sentinel to external URL or filesystem
    if (cvDoc.data) {
      console.log(`[RAW CV] Serving from database buffer for crew ${crew.fullName} (${crew._id}) - size=${cvDoc.size || cvDoc.data.length}`);
      res.setHeader('Content-Type', cvDoc.mimetype || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${cvDoc.name || `CV_${crew._id}.pdf`}"`);
      res.setHeader('Content-Length', cvDoc.size || (cvDoc.data && cvDoc.data.length) || undefined);
      return res.send(cvDoc.data);
    }

    if (cvDoc.url) {
      const url = cvDoc.url;
      // If it's an http(s) URL, proxy it (safer for private S3 presigned links and to avoid CORS)
      if (url.startsWith('http://') || url.startsWith('https://')) {
        try {
          console.log('[RAW CV] Proxying external URL:', url);
          const axios = require('axios');
          const response = await axios.get(url, { responseType: 'stream', timeout: 30000 });
          // Set headers from upstream where possible
          res.setHeader('Content-Type', response.headers['content-type'] || cvDoc.mimetype || 'application/octet-stream');
          res.setHeader('Content-Disposition', `attachment; filename="${cvDoc.name || `CV_${crew._id}`}"`);
          // Pipe stream
          return response.data.pipe(res);
        } catch (proxyErr) {
          console.error('[RAW CV] Error proxying external URL:', proxyErr.message || proxyErr);
          return res.status(502).json({ message: 'Failed to fetch CV from external source', error: proxyErr.message || String(proxyErr) });
        }
      } else {
        // Treat as local filesystem path (backward compatibility)
        const fs = require('fs');
        const path = require('path');
        let filePath = cvDoc.url;
        if (filePath.startsWith('/')) filePath = filePath.substring(1);
        const fullPath = path.resolve(path.join(__dirname, '..', filePath));
        if (!fs.existsSync(fullPath)) {
          console.log('[RAW CV] Local CV file not found on server:', fullPath);
          return res.status(404).json({ message: 'CV file not found on server' });
        }
        console.log('[RAW CV] Serving from filesystem:', fullPath);
        return res.download(fullPath, cvDoc.name || `CV_${crew._id}`);
      }
    }

    console.log('[RAW CV] No data or url available for CV');
    return res.status(404).json({ message: 'CV file not available' });
  } catch (error) {
    console.error('Download raw CV error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Reupload CV (admin only)  
// PERFORMANCE: respond immediately and save CV asynchronously so admin UI doesn't block for long Mongo writes
router.post('/:id/cv/reupload', auth, adminAuth, upload.single('cv'), async (req, res) => {
  try {
    const crewId = req.params.id;

    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    // Quick existence check (lightweight query, no documents loaded)
    const crewExists = await Crew.exists({ _id: crewId });
    if (!crewExists) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    // Validate file type: only allow PDF for CV reupload
    try {
      const originalName = req.file.originalname || '';
      const fileExt = path.extname(originalName).toLowerCase();
      const fileMime = (req.file.mimetype || '').toLowerCase();
      console.log(`[CV REUPLOAD] Received file for reupload: name="${originalName}", mimetype="${fileMime}"`);

      const isPdf = fileMime.includes('pdf') || fileExt === '.pdf';
      if (!isPdf) {
        console.log('[CV REUPLOAD] Rejected non-PDF upload');
        return res.status(400).json({ message: 'Invalid file type. Only PDF files are allowed for CV reupload.' });
      }
    } catch (validationErr) {
      console.warn('CV reupload validation error:', validationErr);
      return res.status(400).json({ message: 'Invalid file uploaded' });
    }

    // Build CV document object to store in database (buffer + metadata)
    const cvDocument = {
      name: req.file.originalname,
      data: req.file.buffer,
      mimetype: req.file.mimetype,
      size: req.file.size,
      uploadedAt: new Date()
    };

    // Send fast response to frontend so UI is not blocked
    res.json({
      message: 'CV upload received. It will be saved in the background.',
      document: {
        name: cvDocument.name,
        size: cvDocument.size,
        mimetype: cvDocument.mimetype,
        uploadedAt: cvDocument.uploadedAt
      }
    });

    // Save CV asynchronously – does not block the response or UI
    setImmediate(async () => {
      try {
        const result = await Crew.updateOne(
          { _id: crewId },
          { $set: { 'documents.cv': cvDocument } },
          { maxTimeMS: 60000 }
        );

        if (result.matchedCount === 0 && result.modifiedCount === 0 && result.n === 0) {
          console.error(`[CV REUPLOAD] Crew not found during async save for ID: ${crewId}`);
        } else {
          console.log(
            `[CV REUPLOAD] CV saved successfully for crew ${crewId}. ` +
            `Size: ${(cvDocument.size / 1024 / 1024).toFixed(2)} MB`
          );
        }
      } catch (error) {
        console.error('[CV REUPLOAD] Async CV save error:', error);
      }
    });
  } catch (error) {
    console.error('CV reupload error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get crew statistics (admin only)
router.get('/stats/overview', auth, adminAuth, async (req, res) => {
  try {
    const stats = await Crew.aggregate([
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          pending: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
          approved: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
          rejected: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } },
          missingDocs: { $sum: { $cond: [{ $eq: ['$status', 'missing_docs'] }, 1, 0] } },
          urgent: { $sum: { $cond: ['$priority', 1, 0] } }
        }
      }
    ]);

    const rankStats = await Crew.aggregate([
      { $group: { _id: '$rank', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);

    const nationalityStats = await Crew.aggregate([
      { $group: { _id: '$nationality', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);

    res.json({
      overview: stats[0] || { total: 0, pending: 0, approved: 0, rejected: 0, missingDocs: 0, urgent: 0 },
      rankStats,
      nationalityStats
    });
  } catch (error) {
    console.error('Get crew stats error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Download crew CV in Word format (.docx)
router.get('/:id/cv/word', auth, adminAuth, async (req, res) => {
  try {
    const crew = await Crew.findById(req.params.id);
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    // Use the cvTemplateService to generate actual Word document
    const docxBuffer = await cvTemplateService.generateWordDocument(crew, {
      template: req.query.template || 'cfm-branded',
      includeLogo: req.query.includeLogo !== 'false',
      addWatermark: req.query.addWatermark !== 'false'
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${crew.fullName.replace(/\s+/g, '_')}_CV.docx"`);
    res.send(docxBuffer);
  } catch (error) {
    console.error('Error generating Word document:', error);
    res.status(500).json({ message: 'Error generating document' });
  }
});

// Test route to send crew registration email (for testing only)
router.post('/test-email', async (req, res) => {
  try {
    const { email, crewId } = req.body;

    if (!email) {
      return res.status(400).json({ message: 'Email is required' });
    }

    if (!crewId) {
      return res.status(400).json({ message: 'Crew ID is required' });
    }

    // Create test crew data
    const testCrewData = {
      _id: crewId,
      fullName: 'Test Crew Member',
      email: email,
      rank: 'Captain',
      nationality: 'India',
      availabilityDate: new Date()
    };

    console.log('[TEST EMAIL] Sending test registration email to:', email);
    console.log('[TEST EMAIL] Crew ID:', crewId);

    // Import the email function
    const { sendCrewRegistrationConfirmation } = require('../services/notificationService');

    // Send test email
    await sendCrewRegistrationConfirmation(testCrewData);

    res.json({
      success: true,
      message: 'Test email sent successfully',
      email: email,
      crewId: crewId
    });
  } catch (error) {
    console.error('[TEST EMAIL] Error:', error);
    res.status(500).json({
      success: false,
      message: 'Error sending test email',
      error: error.message
    });
  }
});

// Public route to track crew application status by Crew ID
router.get('/track/:crewId', async (req, res) => {
  try {
    const { crewId } = req.params;

    // Validate crewId format
    if (!mongoose.Types.ObjectId.isValid(crewId)) {
      return res.status(400).json({ message: 'Invalid Crew ID format' });
    }

    // Find crew by ID (public info only, no sensitive data)
    const crew = await Crew.findById(crewId)
      .select('fullName rank nationality status submittedAt availabilityDate')
      .lean();

    if (!crew) {
      return res.status(404).json({ message: 'Crew application not found. Please check your Crew ID.' });
    }

    // Fetch all client requests for this crew to determine process status
    const requests = await ClientRequest.find({ crew: crewId })
      .select('status requestType interviewScheduled interviewDate meetingLink meetingPlatform hiredAt onboardedAt contractDocument')
      .sort({ requestedAt: -1 })
      .lean();

    // Collect all unique statuses from requests
    const requestStatuses = requests.map(r => r.status).filter(Boolean);

    // Determine primary status based on request statuses (highest priority)
    const statusPriority = {
      'onboarded': 7,
      'hired': 6,
      'contract_uploaded': 5,
      'contract_requested': 4,
      'approved_to_view': 3,
      'interview_scheduled': 2,
      'hold': 1,
      'pending': 0,
      'rejected': -1
    };

    let primaryStatus = crew.status || 'pending';
    let primaryStatusLabel = 'Under Review';
    let primaryStatusColor = '#f59e0b';
    let primaryStatusDescription = 'Your application is being reviewed by our team.';

    if (requestStatuses.length > 0) {
      // Get highest priority status from requests
      const highestPriorityStatus = requestStatuses.reduce((prev, curr) => {
        const prevPriority = statusPriority[prev] || -1;
        const currPriority = statusPriority[curr] || -1;
        return currPriority > prevPriority ? curr : prev;
      }, requestStatuses[0]);

      primaryStatus = highestPriorityStatus;

      // Map status to user-friendly labels and descriptions
      const statusMap = {
        'pending': {
          label: 'Application Submitted',
          color: '#f59e0b',
          description: 'Your application has been submitted and is under review.'
        },
        'approved_to_view': {
          label: 'Approved for Viewing',
          color: '#3b82f6',
          description: 'Your profile has been approved. Clients can now view your details.'
        },
        'interview_scheduled': {
          label: 'Interview Scheduled',
          color: '#a855f7',
          description: 'An interview has been scheduled. Check details below.'
        },
        'hired': {
          label: 'Hired',
          color: '#10b981',
          description: 'Congratulations! You have been hired by a client.'
        },
        'contract_requested': {
          label: 'Contract Requested',
          color: '#f59e0b',
          description: 'A contract has been requested. Please wait for further instructions.'
        },
        'contract_uploaded': {
          label: 'Contract Uploaded',
          color: '#3b82f6',
          description: 'Contract has been uploaded. Processing your onboarding.'
        },
        'onboarded': {
          label: 'Onboarded',
          color: '#10b981',
          description: 'Congratulations! You have been successfully onboarded.'
        },
        'hold': {
          label: 'On Hold',
          color: '#f59e0b',
          description: 'Your application is currently on hold.'
        },
        'rejected': {
          label: 'Rejected',
          color: '#ef4444',
          description: 'Unfortunately, your application was not successful at this time.'
        }
      };

      const statusInfo = statusMap[primaryStatus] || statusMap['pending'];
      primaryStatusLabel = statusInfo.label;
      primaryStatusColor = statusInfo.color;
      primaryStatusDescription = statusInfo.description;
    } else {
      // Use crew status if no requests
      const crewStatusMap = {
        'pending': { label: 'Under Review', color: '#f59e0b', description: 'Your application is being reviewed by our team.' },
        'approved': { label: 'Approved', color: '#10b981', description: 'Your application has been approved. You will be contacted soon.' },
        'rejected': { label: 'Rejected', color: '#ef4444', description: 'Unfortunately, your application was not successful at this time.' },
        'missing_docs': { label: 'Missing Documents', color: '#f59e0b', description: 'Some required documents are missing. Please contact us.' }
      };

      const crewStatusInfo = crewStatusMap[crew.status] || crewStatusMap['pending'];
      primaryStatusLabel = crewStatusInfo.label;
      primaryStatusColor = crewStatusInfo.color;
      primaryStatusDescription = crewStatusInfo.description;
    }

    // Find latest interview details
    const latestInterview = requests.find(r => r.interviewScheduled || r.status === 'interview_scheduled');

    // Find latest booking/hiring details
    const latestBooking = requests.find(r =>
      ['hired', 'contract_requested', 'contract_uploaded', 'onboarded'].includes(r.status)
    );

    res.json({
      success: true,
      crew: {
        crewId: crew._id,
        fullName: crew.fullName,
        rank: crew.rank,
        nationality: crew.nationality,
        status: primaryStatus,
        statusLabel: primaryStatusLabel,
        statusColor: primaryStatusColor,
        statusDescription: primaryStatusDescription,
        submittedAt: crew.submittedAt,
        availabilityDate: crew.availabilityDate,
        // Process tracking data
        requestStatuses: requestStatuses,
        hasBooking: latestBooking ? true : false,
        hasInterview: latestInterview ? true : false,
        interviewDate: latestInterview?.interviewDate || null,
        meetingLink: latestInterview?.meetingLink || null,
        meetingPlatform: latestInterview?.meetingPlatform || null,
        hiredAt: latestBooking?.hiredAt || null,
        onboardedAt: latestBooking?.onboardedAt || null,
        contractUploaded: latestBooking?.contractDocument ? true : false
      }
    });
  } catch (error) {
    console.error('Error tracking crew application:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Upload single document to S3 (public endpoint for crew registration)
// Accepts: PDF or image files
// Returns: Standardized JSON response with S3 URL
router.post('/upload-document', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    // Get document type from request body or query
    const documentType = req.body.documentType || req.query.documentType || 'document';

    // Validate file type (PDF or image)
    const allowedMimeTypes = [
      'application/pdf',
      'image/jpeg',
      'image/jpg',
      'image/png',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ];

    if (!allowedMimeTypes.includes(req.file.mimetype)) {
      return res.status(400).json({
        message: 'Invalid file type. Only PDF, images (JPG/PNG), and Word documents (DOC/DOCX) are allowed.'
      });
    }

    // Validate file size (5MB limit)
    if (req.file.size > 5 * 1024 * 1024) {
      return res.status(400).json({ message: 'File size exceeds 5MB limit' });
    }

    // Upload to S3
    const uploadResult = await uploadDocument(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      documentType,
      'documents' // folder in S3
    );

    // Return standardized response
    res.json(uploadResult);
  } catch (error) {
    console.error('S3 upload error:', error);
    res.status(500).json({
      message: 'Failed to upload file',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// Upload document and save to crew record (for updating existing crew)
router.post('/:id/upload-document/:docType', auth, allowAdminOrClient, upload.single('file'), async (req, res) => {
  try {
    const crewId = req.params.id;
    const docType = req.params.docType;

    if (!DOCUMENT_TYPES.includes(docType)) {
      return res.status(400).json({ message: 'Invalid document type' });
    }

    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    // Validate file type
    const allowedMimeTypes = [
      'application/pdf',
      'image/jpeg',
      'image/jpg',
      'image/png',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ];

    if (!allowedMimeTypes.includes(req.file.mimetype)) {
      return res.status(400).json({
        message: 'Invalid file type. Only PDF, images (JPG/PNG), and Word documents (DOC/DOCX) are allowed.'
      });
    }

    // Validate file size (5MB limit)
    if (req.file.size > 5 * 1024 * 1024) {
      return res.status(400).json({ message: 'File size exceeds 5MB limit' });
    }

    // Check if crew exists
    const crew = await Crew.findById(crewId);
    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    // Upload to S3
    const uploadResult = await uploadDocument(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      docType,
      'documents'
    );

    // Save document info to MongoDB (without buffer, just metadata and S3 URL)
    const documentData = {
      fileName: uploadResult.fileName,
      url: uploadResult.fileUrl,
      fileType: uploadResult.fileType,
      fileSize: uploadResult.fileSize,
      status: uploadResult.status,
      uploadedAt: new Date()
    };

    // Update crew document
    crew.documents[docType] = documentData;
    await crew.save();

    // Return standardized response
    res.json(uploadResult);
  } catch (error) {
    console.error('Document upload error:', error);
    res.status(500).json({
      message: 'Failed to upload document',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

module.exports = router;
