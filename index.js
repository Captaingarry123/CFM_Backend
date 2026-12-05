const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const { verifyS3Connection } = require('./services/s3ConnectionService');
require('dotenv').config();

// Fix DNS resolution issue on Windows/VPNs where Node's DNS defaults to local loopback (127.0.0.1)
const dns = require('dns');
if (process.env.NODE_ENV === 'development') {
  try {
    const servers = dns.getServers();
    if (servers.length === 1 && servers[0] === '127.0.0.1') {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
      console.log('🔄 DNS servers overridden to [8.8.8.8, 1.1.1.1] to resolve local Windows loopback DNS issue');
    }
  } catch (err) {
    console.warn('Could not override DNS servers:', err.message);
  }
}

const app = express();
app.set('trust proxy', 1); // Trust the first proxy (Nginx/Cloudflare/etc.)


// Security middleware
// Configure Helmet to allow custom CSP headers for document viewing in iframes
// Routes will set their own frame-ancestors policy
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      'frame-ancestors': null, // Disable frame-ancestors in Helmet, let routes handle it
    },
  },
}));
app.use(cors({
  origin: [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    'https://crewdex.com.au',
    "https://dexcentral.net",
    "https://www.dexcentral.net"
  ],
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "Cache-Control",
    "Pragma",
    "Accept",
    "x-staff-vessel-id",
    "Idempotency-Key",
    "X-Product-Preview-Token",
    "X-Preview-Viewer-Name",
  ]
}));


// Body parsing middleware with increased limits for file uploads
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// STEP 31 — HTTP Audit Log (POST / PUT / PATCH / DELETE). Write errors are swallowed.
const { auditMiddleware } = require('./middleware/audit');
app.use(auditMiddleware);

// Global Website Maintenance Mode Middleware (503 Service Unavailable when Offline)
const { maintenanceMiddleware } = require('./middleware/maintenance');
app.use(maintenanceMiddleware);

// Static files for uploads - DEPRECATED: Files are now stored in database
// This route is kept ONLY for backward compatibility with old records that have url field
// New files should be served from database via API routes (e.g., /api/crew/:id/document/:docType)
// In production, this static route should ideally be removed or disabled
app.use('/uploads', (req, res, next) => {
  // Log warning that static file route is being used (should use database API instead)
  console.warn(`[DEPRECATED] Static file route accessed: ${req.path} - Files should be served from database via API`);

  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.header('Pragma', 'no-cache');
  res.header('Expires', '0');
  next();
}, express.static('uploads'));

// Admin profile avatar – explicit route so production always has this endpoint (before /api/admin mount)
const multer = require('multer');
const { auth, adminAuth } = require('./middleware/auth');
const Admin = require('./models/Admin');
const { replaceUserProfileMedia, buildProfileMediaResponse } = require('./services/profileMediaService');
const adminAvatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Invalid file type. Allowed: JPEG, PNG, GIF, WebP'), false);
  }
});
app.post('/api/admin/profile/avatar', auth, adminAuth, (req, res, next) => {
  adminAvatarUpload.single('avatar')(req, res, (err) => {
    if (err) return res.status(400).json({ message: err.message || 'File upload failed' });
    next();
  });
}, async (req, res) => {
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
});

// Routes — Login + Admin Management sections only
app.use('/api/media', require('./routes/media'));
// SECURITY: brute-force protection on login and password endpoints.
// 10 attempts per 15 minutes per IP and login name; successful logins do not count.
const rateLimit = require('express-rate-limit');
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const who = String(req.body?.email || req.body?.username || req.body?.vesselName || '').toLowerCase().slice(0, 200);
    return `${rateLimit.ipKeyGenerator ? rateLimit.ipKeyGenerator(req.ip) : req.ip}|${who}`;
  },
  message: { message: 'Too many attempts. Please wait 15 minutes and try again.' },
});
app.use(
  ['/api/auth/admin/login', '/api/auth/superadmin/login', '/api/auth/client/login',
    '/api/auth/operation/login', '/api/auth/vessel/login', '/api/auth/staff/change-password'],
  loginLimiter
);
app.use('/api/auth', require('./routes/auth'));
// STEP 6 — shared Crew Database for shore portals (GET/POST/PUT /api/crew)
// Admin / register / document routes fall through to routes/crew.js
app.use('/api/crew', require('./routes/sharedCrewDatabase'));
app.use('/api/crew', require('./routes/crew'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/superadmin', require('./routes/superadmin'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/team', require('./routes/team'));
app.use('/api/documents', require('./routes/documents'));
app.use('/api/product-preview', require('./routes/productPreview'));

// Vessel portal (daily crew list, locations, timesheets, etc.)
app.use('/api/vessel', require('./routes/vessel'));

// Crewing Officer CRUD for crew contracts (lookup also lives on /api/vessel)
const { clientRouter: crewContractClientRouter } = require('./routes/crewContracts');
app.use('/api/client/crewing', crewContractClientRouter);
app.use('/api/client/profile', require('./routes/clientProfile'));
app.use('/api/client/technical-portal-logins', require('./routes/technicalPortalLogins'));

// Crew Change workflow + multi-step approvals (Officer → Supt → Manager → Master complete)
app.use('/api/crew-changes', require('./routes/crewChanges'));
app.use('/api/approvals', require('./routes/approvals'));

// F35 — Appraisals & Performance (Shared collection across shore & vessel portals)
app.use('/api/appraisals', require('./routes/appraisals'));
// FLOW F38 — Insurance & P&I
app.use('/api/insurance', require('./routes/insurance'));
// FLOW F39 — Medical, Provisions & Pharmacy
app.use('/api/medical', require('./routes/medical'));

// STEP 21 — Contracts, Rotation & Planner — GET/POST/PUT /api/assignments
app.use('/api/assignments', require('./routes/assignments'));
// STEP 23 — Certificates & Expiry (Phase 1) — GET/POST /api/certificates
app.use('/api/certificates', require('./routes/certificates'));
app.use('/api/client/assignments', require('./routes/assignments'));

// STEP 7 — Manning Agents / Port Agents / Vendors (shared across portals)
app.use('/api/agents', require('./routes/agents'));

// Phase 1 — client crew list/quick-add + shared dashboard KPIs
app.use('/api/client/crew', require('./routes/clientCrew'));
app.use('/api/crewing-phase1', require('./routes/crewingPhase1'));

// F09 — Dashboard & KPI (Phase 1) — GET /api/dashboard (computed, read-only)
app.use('/api/dashboard', require('./routes/dashboard'));

// F12 — Fleet Map / Positions (computed, read-only, live via Socket.IO /positions)
app.use('/api/vessels', require('./routes/vessels'));

// STEP 9 — Onboarding & Joining Formalities (Phase 1)
app.use('/api/onboarding', require('./routes/onboarding'));

// Communications & Inbox (Phase 1) — GET /api/messages only
// Shared by Communication Hub (Messages/Compose/Sent), Master Requests, Crew Communication
app.use('/api/messages', require('./routes/messages'));

// STEP 11 — STCW / MLC / Flag / PSC Compliance (Phase 1) — GET /api/compliance only
app.use('/api/compliance', require('./routes/compliance'));

// STEP 12 + STEP 29 — Reports (Phase 1) — GET /api/reports + POST /api/reports/generate + GET /api/reports/:id/download
app.use('/api/reports', require('./routes/reports'));

// STEP 33 — Tasks & Delegation — GET/POST/PUT /api/tasks
app.use('/api/tasks', require('./routes/tasks'));

// STEP 19 — Manning Plan & Pool (Phase 1) — GET /api/manning + PUT/POST Update Manning Scale
app.use('/api/manning', require('./routes/manning'));

// STEP 20 — Travel, Visa & Logistics (Phase 1) — GET/POST /api/travel
app.use('/api/travel', require('./routes/travel'));

// F25 — Accommodation & Cabins — GET/POST /api/accommodations
app.use('/api/accommodations', require('./routes/accommodations'));

// STEP 22 — Training & Competency (Phase 1) — GET/POST /api/training
app.use('/api/training', require('./routes/training'));

// STEP 24 — Recruitment & Talent (Phase 1) — GET/POST /api/recruitment
app.use('/api/recruitment', require('./routes/recruitment'));

// Phase 4 — Payroll, Wages & Allotments — GET/POST /api/payroll
app.use('/api/payroll', require('./routes/payroll'));

// STEP 30 — Budget, Cost & Expenses (Phase 2) — GET/POST /api/budget
app.use('/api/budget', require('./routes/budget'));
app.use('/api/grievances', require('./routes/grievances'));

// F28 — Leave & Vacation — GET/POST /api/leave
app.use('/api/leave', require('./routes/leave'));

// F29 — Meetings & Management Review — GET/POST /api/meetings
app.use('/api/meetings', require('./routes/meetings'));

// F30 — Policy, SOP & Circulars — GET/POST /api/policies
app.use('/api/policies', require('./routes/policies'));

// STEP 31 — Audit Log / Activity History — GET /api/audit (writes via middleware)
app.use('/api/audit', require('./routes/audit'));

// F32 — Strategic Planning & Board — GET/POST /api/strategy
app.use('/api/strategy', require('./routes/strategy'));

// FLOW F22 — Users, Roles & Hierarchy — GET/POST /api/users
app.use('/api/users', require('./routes/users'));

// Admin demo-login ON/OFF (public status for login pages, PATCH is admin-only)
app.use('/api/demo-login', require('./routes/demoLogin'));

// FLOW F33 — Technical Department Link — GET/POST /api/technical
app.use('/api/technical', require('./routes/technical'));

// FLOW F34 — Environmental & MARPOL — GET/POST /api/marpol
app.use('/api/marpol', require('./routes/marpol'));

// Health check endpoint to prevent sleep
app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    msg: 'Server is working fine!!!',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});


// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    message: 'Something went wrong!',
    error: process.env.NODE_ENV === 'development' ? err.message : 'Internal server error'
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

// Database connection
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/captain-cary')
  .then(async () => {
    console.log('✅ Connected to MongoDB');

    try {
      const { ensureSuperAdminExists, ensurePortalsAndSectionsSeeded } = require('./services/superAdminInitService');
      await ensureSuperAdminExists();
      await ensurePortalsAndSectionsSeeded();
    } catch (initErr) {
      console.warn('Super Admin init skipped:', initErr.message);
    }

    try {
      const { loadDemoLoginSettings } = require('./services/demoLoginService');
      await loadDemoLoginSettings();
    } catch (demoErr) {
      console.warn('Demo login settings load skipped:', demoErr.message);
    }

    try {
      const Expense = require('./models/Expense');
      await Expense.collection.dropIndex('client_1_sourceKey_1').catch(() => {});
      await Expense.collection.dropIndex('client_1_idempotencyKey_1').catch(() => {});
      await Expense.syncIndexes();
    } catch (indexErr) {
      console.warn('Expense index sync skipped:', indexErr.message);
    }

    // Test AWS S3 connection
    await verifyS3Connection();

    const cron = require('node-cron');
    const { rotateProductPreviewPasswordIfDue } = require('./services/productPreviewAccessService');
    cron.schedule('0 * * * *', async () => {
      try {
        await rotateProductPreviewPasswordIfDue();
      } catch (cronError) {
        console.error('[CRON] Product preview password rotation failed:', cronError.message);
      }
    });
    rotateProductPreviewPasswordIfDue().catch((error) => {
      console.warn('[Product Preview Access] Initial password ensure skipped:', error.message);
    });
  })
  .catch((error) => {
    console.error('MongoDB connection error:', error);
    process.exit(1);
  });

const http = require('http');
const { initSocket } = require('./services/socketService');

const PORT = process.env.PORT || 5000;
const server = http.createServer(app);
initSocket(server);

server.listen(PORT, () => {
  console.log(`Server running on ${PORT} (with Socket.IO enabled)`);
});

const shutdown = () => {
  server.close(() => {
    mongoose.connection.close(false).then(() => process.exit(0));
  });
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.once('SIGUSR2', () => {
  server.close(() => process.kill(process.pid, 'SIGUSR2'));
});
