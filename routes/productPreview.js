const express = require('express');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const ProductPreviewDocument = require('../models/ProductPreviewDocument');
const ProductPreviewAccessRequest = require('../models/ProductPreviewAccessRequest');
const ProductPreviewDemoRequest = require('../models/ProductPreviewDemoRequest');
const {
  ALL_PRODUCT_PREVIEW_RANKS,
  PUBLIC_PRODUCT_PREVIEW_RANKS,
  isValidProductPreviewRank,
  isPublicPreviewRank,
  resolveProductPreviewRank,
  rankLookupKeys,
} = require('../config/productPreviewRoles');
const {
  uploadToS3,
  deleteFromS3,
  parseS3KeyFromUrl,
  getObjectStream,
} = require('../services/s3Service');
const { auth, adminAuth } = require('../middleware/auth');
const { emitSocketEvent } = require('../services/socketService');
const {
  sendProductPreviewPasswordEmail,
  sendProductPreviewRankAccessEmail,
  sendProductPreviewAccessRequestNotification,
  sendProductPreviewDemoRequestNotification,
  sendProductPreviewDemoCustomEmail,
} = require('../services/notificationService');
const {
  getAccessStatus,
  getAccessForStaff,
  resetAccessPassword,
  setWalkthroughVisibility,
  issueRankAccessCode,
  verifyAccessPassword,
  assertPreviewAccessToken,
  assertRankAllowedForToken,
  trackPreviewView,
  endPreviewView,
  listLivePreviewViews,
  recordAccessEmail,
  ensureFreshAccess,
  serializeEmailHistory,
} = require('../services/productPreviewAccessService');

const router = express.Router();
const PRODUCT_PREVIEW_SOCKET_EVENT = 'product_preview:updated';
const PRODUCT_PREVIEW_ACCESS_REQUEST_EVENT = 'product_preview:access_request';
const PRODUCT_PREVIEW_DEMO_REQUEST_EVENT = 'product_preview:demo_request';

function isCrewingOfficerStaff(req) {
  const designation = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();
  return (
    /crewing\s*officer|crew\s*officer/.test(designation)
    || /senior\s*crewing|sr\.?\s*crewing|senior\s*officer/.test(designation)
  );
}

function officerOrAdminAuth(req, res, next) {
  if (req.userType === 'admin') return next();
  if (req.user?.isStaff && isCrewingOfficerStaff(req)) return next();
  return res.status(403).json({
    ok: false,
    message: 'Access denied. Admin or Crewing Officer privileges required.',
  });
}

function getPreviewAccessToken(req) {
  return (
    req.header('X-Product-Preview-Token')
    || req.body?.accessToken
    || req.query.accessToken
    || ''
  );
}

function isAdminBearer(req) {
  const header = req.header('Authorization');
  if (!header) return false;
  try {
    const decoded = jwt.verify(String(header).replace(/^Bearer\s+/i, ''), process.env.JWT_SECRET);
    return decoded?.type === 'admin';
  } catch {
    return false;
  }
}

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    const isPdf =
      file.mimetype === 'application/pdf' ||
      String(file.originalname || '').toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      cb(new Error('Only PDF files are allowed'));
      return;
    }
    cb(null, true);
  },
});

const DEMO_EMAIL_MAX_FILE_BYTES = 10 * 1024 * 1024;
const demoEmailUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DEMO_EMAIL_MAX_FILE_BYTES, files: 5 },
});

const buildPreviewPath = (rank) =>
  `/api/product-preview/document/${encodeURIComponent(rank)}/file`;

const serializeDocument = (doc) => ({
  id: doc._id,
  rank: doc.rank,
  fileName: doc.fileName,
  description: doc.description || '',
  previewUrl: buildPreviewPath(doc.rank),
  mimeType: doc.mimeType,
  size: doc.size,
  uploadedAt: doc.updatedAt || doc.createdAt,
  uploadedByName: doc.uploadedByName || '',
});

const sendPreviewFileError = (req, res, statusCode, message) => {
  if (req.accepts(['html', 'json']) === 'html') {
    return res
      .status(statusCode)
      .type('html')
      .send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Preview unavailable</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; }
    .wrap { max-width: 520px; margin: 10vh auto; padding: 32px; background: #fff; border-radius: 16px; box-shadow: 0 10px 30px rgba(15,23,42,.08); }
    h1 { font-size: 1.25rem; margin: 0 0 12px; }
    p { margin: 0; line-height: 1.6; color: #475569; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Preview unavailable</h1>
    <p>${message}</p>
  </div>
</body>
</html>`);
  }
  return res.status(statusCode).json({ ok: false, message });
};

const buildStats = (documents) => {
  const totalBytes = documents.reduce((sum, doc) => sum + (doc.size || 0), 0);
  return {
    totalDocuments: documents.length,
    totalBytes,
    totalMb: Number((totalBytes / (1024 * 1024)).toFixed(2)),
    ranksWithDocuments: documents.length,
    totalRanks: ALL_PRODUCT_PREVIEW_RANKS.length,
  };
};

const documentForRank = (rank, byRank) => {
  const keys = rankLookupKeys(rank);
  for (const key of keys) {
    const doc = byRank.get(key);
    if (doc) return doc;
  }
  return null;
};

const findDocumentForRank = async (rank) => {
  const keys = rankLookupKeys(rank);
  return ProductPreviewDocument.findOne({ rank: { $in: keys } }).lean();
};

const collectS3KeysFromDocuments = (documents = []) => {
  const keys = new Set();
  documents.forEach((doc) => {
    if (doc?.s3Key) keys.add(String(doc.s3Key).trim());
    const parsed = parseS3KeyFromUrl(doc?.fileUrl);
    if (parsed) keys.add(parsed);
  });
  return [...keys];
};

const purgeS3Keys = async (keys = []) => {
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  const results = [];
  for (const key of uniqueKeys) {
    results.push({ key, ...(await deleteFromS3(key)) });
  }
  return results;
};

const emitProductPreviewUpdate = (action, rank, extra = {}) => {
  emitSocketEvent(PRODUCT_PREVIEW_SOCKET_EVENT, {
    action,
    rank: resolveProductPreviewRank(rank),
    ...extra,
  });
};

const emitAccessRequestUpdate = (action, requestId, extra = {}) => {
  emitSocketEvent(PRODUCT_PREVIEW_ACCESS_REQUEST_EVENT, {
    action,
    requestId: String(requestId),
    ...extra,
  });
};

const emitDemoRequestUpdate = (action, requestId, extra = {}) => {
  emitSocketEvent(PRODUCT_PREVIEW_DEMO_REQUEST_EVENT, {
    action,
    requestId: String(requestId),
    ...extra,
  });
};

const resolveDemoRequestStatus = (doc) => {
  const stored = doc?.status || 'pending';
  if (stored === 'scheduled' || stored === 'declined') return stored;
  if ((doc?.emailCount || 0) > 0 && stored === 'pending') return 'contacted';
  return stored;
};

const serializeDemoRequest = (doc) => ({
  id: String(doc._id),
  fullName: doc.fullName,
  jobTitle: doc.jobTitle,
  company: doc.company,
  fleetSize: doc.fleetSize || '',
  workEmail: doc.workEmail,
  departments: Array.isArray(doc.departments) ? doc.departments : [],
  notes: doc.notes || '',
  status: resolveDemoRequestStatus(doc),
  adminNotes: doc.adminNotes || '',
  lastEmailedAt: doc.lastEmailedAt || null,
  lastEmailedByName: doc.lastEmailedByName || '',
  emailCount: doc.emailCount || 0,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

const DEMO_REQUEST_STATUSES = ['pending', 'contacted', 'scheduled', 'declined'];

const serializeAccessRequest = (doc) => ({
  id: String(doc._id),
  fullName: doc.fullName,
  positionRank: doc.positionRank,
  company: doc.company,
  country: doc.country,
  workEmail: doc.workEmail,
  requestedRank: doc.requestedRank,
  note: doc.note || '',
  status: doc.status,
  adminNotes: doc.adminNotes || '',
  lastEmailedAt: doc.lastEmailedAt || null,
  lastEmailedByName: doc.lastEmailedByName || '',
  emailCount: doc.emailCount || 0,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

const autoDetectAccessRequestGranted = async (rank, requestId) => {
  const canonicalRank = resolveProductPreviewRank(rank);
  if (isPublicPreviewRank(canonicalRank)) return null;

  let request = null;
  if (requestId) {
    request = await ProductPreviewAccessRequest.findOne({
      _id: requestId,
      requestedRank: canonicalRank,
      status: { $in: ['pending', 'contacted'] },
    });
  }

  if (!request) {
    request = await ProductPreviewAccessRequest.findOne({
      requestedRank: canonicalRank,
      status: 'contacted',
      lastEmailedAt: { $ne: null },
    }).sort({ lastEmailedAt: -1 });
  }

  if (!request) return null;

  const updated = await ProductPreviewAccessRequest.findByIdAndUpdate(
    request._id,
    { status: 'granted' },
    { new: true }
  );

  emitAccessRequestUpdate('updated', updated._id, {
    request: serializeAccessRequest(updated),
    autoDetected: true,
  });

  return updated;
};

const removeAllProductPreviewForRank = async (rank) => {
  const lookupKeys = rankLookupKeys(rank);
  const canonicalRank = resolveProductPreviewRank(rank);
  const documents = await ProductPreviewDocument.find({ rank: { $in: lookupKeys } }).lean();

  if (!documents.length) {
    return { found: false, canonicalRank, documents: [], s3Results: [] };
  }

  const s3Results = await purgeS3Keys(collectS3KeysFromDocuments(documents));
  await ProductPreviewDocument.deleteMany({ rank: { $in: lookupKeys } });

  return {
    found: true,
    canonicalRank,
    documents,
    s3Results,
    s3Failures: s3Results.filter((result) => !result.ok),
  };
};

router.get('/ranks', async (_req, res) => {
  try {
    const documents = await ProductPreviewDocument.find()
      .select('rank fileName size updatedAt description')
      .lean();
    const byRank = new Map(documents.map((doc) => [doc.rank, doc]));

    res.json({
      ok: true,
      ranks: ALL_PRODUCT_PREVIEW_RANKS.map((rank) => {
        const doc = documentForRank(rank, byRank);
        return {
          rank,
          hasDocument: Boolean(doc),
          isPublicAccess: isPublicPreviewRank(rank),
          description: doc?.description || '',
          fileName: doc?.fileName || null,
          size: doc?.size || 0,
          updatedAt: doc?.updatedAt || null,
        };
      }),
      publicRanks: PUBLIC_PRODUCT_PREVIEW_RANKS,
    });
  } catch (error) {
    console.error('Product preview ranks error:', error);
    res.status(500).json({ ok: false, message: 'Failed to load product preview ranks' });
  }
});

router.get('/visibility', async (_req, res) => {
  try {
    const doc = await ensureFreshAccess();
    res.json({
      ok: true,
      isWalkthroughVisible: doc?.isWalkthroughVisible !== false,
    });
  } catch (error) {
    console.error('Product preview visibility error:', error);
    res.json({ ok: true, isWalkthroughVisible: true });
  }
});

router.get('/access/status', async (_req, res) => {
  try {
    const access = await getAccessStatus();
    res.json({
      ok: true,
      access,
      requiresPassword: true,
      publicRanks: PUBLIC_PRODUCT_PREVIEW_RANKS,
    });
  } catch (error) {
    console.error('Product preview access status error:', error);
    res.status(500).json({ ok: false, message: 'Failed to load preview access status' });
  }
});

router.post('/access/verify', async (req, res) => {
  try {
    const result = await verifyAccessPassword(req.body?.password, {
      rank: String(req.body?.rank || '').trim(),
    });
    res.json({
      ok: true,
      accessToken: result.accessToken,
      sessionId: result.sessionId,
      expiresAt: result.expiresAt,
      scoped: Boolean(result.scoped),
      allowedRank: result.allowedRank || null,
    });
  } catch (error) {
    const status = error.statusCode || 401;
    res.status(status).json({
      ok: false,
      message: error.message || 'Incorrect preview password',
    });
  }
});

router.post('/access/track', async (req, res) => {
  try {
    const rank = resolveProductPreviewRank(String(req.body?.rank || '').trim());
    if (!isValidProductPreviewRank(rank)) {
      return res.status(400).json({ ok: false, message: 'Invalid rank' });
    }

    const publicSessionId = String(req.body?.sessionId || '').trim();
    if (isPublicPreviewRank(rank) && publicSessionId) {
      const session = await trackPreviewView({
        sessionId: publicSessionId,
        rank,
        viewerName: req.body?.viewerName || 'Public visitor',
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });
      return res.json({ ok: true, session });
    }

    const token = getPreviewAccessToken(req);
    const { decoded } = await assertPreviewAccessToken(token);
    assertRankAllowedForToken(decoded, rank);

    const session = await trackPreviewView({
      sessionId: decoded.sessionId,
      rank,
      viewerName: req.body?.viewerName,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json({ ok: true, session });
  } catch (error) {
    const status = error.statusCode || 401;
    res.status(status).json({
      ok: false,
      message: error.message || 'Preview access expired',
    });
  }
});

router.post('/access/end', async (req, res) => {
  try {
    const publicSessionId = String(req.body?.sessionId || '').trim();
    if (publicSessionId) {
      await endPreviewView(publicSessionId);
      return res.json({ ok: true, message: 'Preview session ended' });
    }

    const token = getPreviewAccessToken(req);
    const { decoded } = await assertPreviewAccessToken(token);
    await endPreviewView(decoded.sessionId);
    res.json({ ok: true, message: 'Preview session ended' });
  } catch (error) {
    const status = error.statusCode || 401;
    res.status(status).json({
      ok: false,
      message: error.message || 'Preview access expired',
    });
  }
});

router.get('/document/:rank/file', async (req, res) => {
  try {
    const rank = decodeURIComponent(req.params.rank || '').trim();
    if (!isValidProductPreviewRank(rank)) {
      return sendPreviewFileError(req, res, 400, 'This preview link is not valid.');
    }

    const canonicalRank = resolveProductPreviewRank(rank);
    const adminPreview = isAdminBearer(req);
    const publicPreview = isPublicPreviewRank(canonicalRank);

    if (adminPreview) {
      await trackPreviewView({
        sessionId: `admin-${req.ip || 'local'}-${Date.now()}`,
        rank: canonicalRank,
        viewerName: 'Admin Preview',
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });
    } else if (publicPreview) {
      await trackPreviewView({
        sessionId: `public-${req.ip || 'anon'}-${Date.now()}`,
        rank: canonicalRank,
        viewerName: req.query.viewerName || req.header('X-Preview-Viewer-Name') || 'Public visitor',
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });
    } else {
      const token = getPreviewAccessToken(req);
      const { decoded } = await assertPreviewAccessToken(token);
      assertRankAllowedForToken(decoded, canonicalRank);
      await trackPreviewView({
        sessionId: decoded.sessionId,
        rank: canonicalRank,
        viewerName: req.query.viewerName || req.header('X-Preview-Viewer-Name') || 'Guest',
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });
      await autoDetectAccessRequestGranted(canonicalRank, decoded.requestId).catch((err) => {
        console.warn('Access request auto-grant skipped:', err?.message || err);
      });
    }

    const doc = await findDocumentForRank(rank);
    if (!doc) {
      return sendPreviewFileError(
        req,
        res,
        404,
        'No product preview has been uploaded for this rank yet.'
      );
    }

    const s3Key = doc.s3Key || parseS3KeyFromUrl(doc.fileUrl);
    if (!s3Key) {
      return sendPreviewFileError(
        req,
        res,
        404,
        'The preview file could not be found. Please re-upload the PDF from the admin panel.'
      );
    }

    const { stream, contentType, contentLength } = await getObjectStream(s3Key);
    const fileName = doc.fileName || 'product-preview.pdf';

    res.setHeader('Content-Type', contentType || doc.mimeType || 'application/pdf');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }

    stream.on('error', (err) => {
      console.error('Product preview stream error:', err);
      if (!res.headersSent) {
        sendPreviewFileError(
          req,
          res,
          502,
          'We could not load this preview. Please try again or re-upload the PDF.'
        );
      } else {
        res.end();
      }
    });

    return stream.pipe(res);
  } catch (error) {
    console.error('Product preview file error:', error);
    if (error.statusCode === 401 || error.statusCode === 403) {
      return sendPreviewFileError(req, res, error.statusCode, error.message);
    }
    const status = error?.$metadata?.httpStatusCode;
    const friendly =
      status === 403 || /access denied|not authorized|forbidden/i.test(String(error?.message || ''))
        ? 'This preview file cannot be accessed right now. Please ask your administrator to check file storage permissions, or re-upload the PDF.'
        : 'We could not open this preview. Please try again or re-upload the PDF.';
    return sendPreviewFileError(req, res, 502, friendly);
  }
});

router.get('/document/:rank', async (req, res) => {
  try {
    const rank = decodeURIComponent(req.params.rank || '').trim();
    if (!isValidProductPreviewRank(rank)) {
      return res.status(400).json({ ok: false, message: 'Invalid rank' });
    }

    const doc = await findDocumentForRank(rank);
    if (!doc) {
      return res.status(404).json({ ok: false, message: 'No product preview uploaded for this rank yet' });
    }

    return res.json({
      ok: true,
      rank: doc.rank,
      fileName: doc.fileName,
      previewUrl: buildPreviewPath(doc.rank),
      mimeType: doc.mimeType,
      size: doc.size,
    });
  } catch (error) {
    console.error('Product preview document error:', error);
    res.status(500).json({ ok: false, message: 'Failed to load product preview document' });
  }
});

const accessManageRouter = express.Router();
accessManageRouter.use(auth, officerOrAdminAuth);

accessManageRouter.get('/', async (req, res) => {
  try {
    const doc = await ensureFreshAccess();
    const access = await getAccessForStaff();
    const liveViews = await listLivePreviewViews();
    res.json({
      ok: true,
      access,
      emailHistory: serializeEmailHistory(doc),
      liveViews,
      canManage: req.userType === 'admin',
    });
  } catch (error) {
    console.error('Product preview access manage error:', error);
    res.status(500).json({ ok: false, message: 'Failed to load preview access settings' });
  }
});

router.post('/access-requests', async (req, res) => {
  try {
    const fullName = String(req.body?.fullName || '').trim();
    const positionRank = String(req.body?.positionRank || '').trim();
    const company = String(req.body?.company || '').trim();
    const country = String(req.body?.country || '').trim();
    const workEmail = String(req.body?.workEmail || '').trim().toLowerCase();
    const note = String(req.body?.note || '').trim().slice(0, 1000);
    const requestedRankRaw = String(req.body?.requestedRank || '').trim();
    if (!requestedRankRaw) {
      return res.status(400).json({ ok: false, message: 'Please select which product preview you want to access.' });
    }
    const requestedRank = resolveProductPreviewRank(requestedRankRaw);

    if (!fullName || !positionRank || !company || !country || !workEmail) {
      return res.status(400).json({ ok: false, message: 'All fields are required.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(workEmail)) {
      return res.status(400).json({ ok: false, message: 'Please enter a valid work email address.' });
    }
    if (!isValidProductPreviewRank(requestedRank)) {
      return res.status(400).json({ ok: false, message: 'Invalid preview role selected.' });
    }
    if (isPublicPreviewRank(requestedRank)) {
      return res.status(400).json({
        ok: false,
        message: 'This preview is publicly available — no access request is needed.',
      });
    }

    const saved = await ProductPreviewAccessRequest.create({
      fullName,
      positionRank,
      company,
      country,
      workEmail,
      requestedRank,
      note,
      ipAddress: req.ip || '',
      userAgent: req.get('user-agent') || '',
    });

    try {
      await sendProductPreviewAccessRequestNotification(serializeAccessRequest(saved));
    } catch (emailError) {
      console.error('Product preview access request email failed:', emailError);
    }

    emitAccessRequestUpdate('created', saved._id, {
      request: serializeAccessRequest(saved),
    });

    res.status(201).json({
      ok: true,
      message: 'Thank you. Our team will review your request and contact you shortly.',
      request: serializeAccessRequest(saved),
    });
  } catch (error) {
    console.error('Product preview access request error:', error);
    res.status(500).json({ ok: false, message: 'Could not submit your request. Please try again.' });
  }
});

router.post('/demo-requests', async (req, res) => {
  try {
    const fullName = String(req.body?.fullName || '').trim();
    const jobTitle = String(req.body?.jobTitle || '').trim();
    const company = String(req.body?.company || '').trim();
    const fleetSize = String(req.body?.fleetSize || '').trim();
    const workEmail = String(req.body?.workEmail || '').trim().toLowerCase();
    const notes = String(req.body?.notes || '').trim().slice(0, 2000);
    const departments = Array.isArray(req.body?.departments)
      ? req.body.departments.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 20)
      : [];

    if (!fullName || !jobTitle || !company || !workEmail) {
      return res.status(400).json({ ok: false, message: 'Full name, job title, company and work email are required.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(workEmail)) {
      return res.status(400).json({ ok: false, message: 'Please enter a valid work email address.' });
    }

    const saved = await ProductPreviewDemoRequest.create({
      fullName,
      jobTitle,
      company,
      fleetSize,
      workEmail,
      departments,
      notes,
      ipAddress: req.ip || '',
      userAgent: req.get('user-agent') || '',
    });

    try {
      await sendProductPreviewDemoRequestNotification(serializeDemoRequest(saved));
    } catch (emailError) {
      console.error('Product preview demo request email failed:', emailError);
    }

    emitDemoRequestUpdate('created', saved._id, {
      request: serializeDemoRequest(saved),
    });

    res.status(201).json({
      ok: true,
      message: 'Thank you. A DexCentral maritime specialist will contact you within one business day.',
      request: serializeDemoRequest(saved),
    });
  } catch (error) {
    console.error('Product preview demo request error:', error);
    res.status(500).json({ ok: false, message: 'Could not submit your demo request. Please try again.' });
  }
});

router.use('/access/manage', accessManageRouter);

const adminRouter = express.Router();
adminRouter.use(auth, adminAuth);

adminRouter.post('/access/reset', async (req, res) => {
  try {
    const access = await resetAccessPassword(req.user);
    const liveViews = await listLivePreviewViews();
    res.json({
      ok: true,
      message: 'Preview password reset. The new password is active for 24 hours.',
      access,
      liveViews,
    });
  } catch (error) {
    console.error('Product preview access reset error:', error);
    res.status(500).json({ ok: false, message: 'Failed to reset preview password' });
  }
});

adminRouter.post('/access/email', async (req, res) => {
  try {
    const to = String(req.body?.to || '').trim();
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return res.status(400).json({ ok: false, message: 'A valid recipient email is required' });
    }

    const doc = await ensureFreshAccess();
    await sendProductPreviewPasswordEmail({
      to,
      password: doc.password,
      expiresAt: doc.expiresAt,
      note: String(req.body?.note || '').trim(),
      sentByName: req.user?.name || req.user?.email || 'DexCentral Admin',
    });

    await recordAccessEmail(doc, {
      to,
      byName: req.user?.name || req.user?.email || 'Admin',
      note: String(req.body?.note || '').trim(),
    });

    res.json({
      ok: true,
      message: `Preview password emailed to ${to}`,
      access: {
        lastEmailedAt: doc.lastEmailedAt,
        lastEmailedTo: doc.lastEmailedTo,
        lastEmailedByName: doc.lastEmailedByName,
      },
    });
  } catch (error) {
    console.error('Product preview access email error:', error);
    res.status(500).json({
      ok: false,
      message: error.message || 'Failed to email preview password',
    });
  }
});

accessManageRouter.get('/requests', async (_req, res) => {
  try {
    const requests = await ProductPreviewAccessRequest.find()
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    res.json({
      ok: true,
      requests: requests.map(serializeAccessRequest),
    });
  } catch (error) {
    console.error('Product preview access requests list error:', error);
    res.status(500).json({ ok: false, message: 'Failed to load access requests' });
  }
});

accessManageRouter.get('/demo-requests', async (_req, res) => {
  try {
    const requests = await ProductPreviewDemoRequest.find()
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    res.json({
      ok: true,
      requests: requests.map(serializeDemoRequest),
    });
  } catch (error) {
    console.error('Product preview demo requests list error:', error);
    res.status(500).json({ ok: false, message: 'Failed to load demo requests' });
  }
});

accessManageRouter.patch('/demo-requests/:id', async (req, res) => {
  try {
    const status = String(req.body?.status || '').trim();
    if (!DEMO_REQUEST_STATUSES.includes(status)) {
      return res.status(400).json({ ok: false, message: 'Invalid status' });
    }

    const updated = await ProductPreviewDemoRequest.findByIdAndUpdate(
      req.params.id,
      {
        status,
        adminNotes: String(req.body?.adminNotes ?? '').trim(),
      },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ ok: false, message: 'Demo request not found' });
    }

    emitDemoRequestUpdate('updated', updated._id, {
      request: serializeDemoRequest(updated),
    });

    res.json({
      ok: true,
      message: 'Demo request updated',
      request: serializeDemoRequest(updated),
    });
  } catch (error) {
    console.error('Product preview demo request update error:', error);
    res.status(500).json({ ok: false, message: 'Failed to update demo request' });
  }
});

accessManageRouter.post('/demo-requests/:id/send-email', (req, res, next) => {
  demoEmailUpload.array('attachments', 5)(req, res, (err) => {
    if (err) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Attachment is too large. Maximum size is 10 MB per file.'
          : err.message || 'Attachment upload failed';
      return res.status(400).json({ ok: false, message });
    }
    next();
  });
}, async (req, res) => {
  try {
    const request = await ProductPreviewDemoRequest.findById(req.params.id);
    if (!request) {
      return res.status(404).json({ ok: false, message: 'Demo request not found' });
    }

    const subject = String(req.body?.subject || '').trim();
    const note = String(req.body?.note || '').trim().slice(0, 12000);
    if (!subject || !note) {
      return res.status(400).json({ ok: false, message: 'Subject and message are required.' });
    }

    const sentByName = req.user?.name || req.user?.email || 'DexCentral Admin';
    const files = Array.isArray(req.files) ? req.files : [];

    await sendProductPreviewDemoCustomEmail({
      to: request.workEmail,
      subject,
      note,
      attachments: files,
      sentByName,
    });

    if (request.status === 'pending') {
      request.status = 'contacted';
    }
    request.lastEmailedAt = new Date();
    request.lastEmailedByName = sentByName;
    request.emailCount = (request.emailCount || 0) + 1;
    await request.save();

    emitDemoRequestUpdate('updated', request._id, {
      request: serializeDemoRequest(request),
    });

    res.json({
      ok: true,
      message: `Email sent to ${request.workEmail}`,
      request: serializeDemoRequest(request),
    });
  } catch (error) {
    console.error('Product preview demo send-email error:', error);
    res.status(500).json({
      ok: false,
      message: error.message || 'Failed to send email',
    });
  }
});

accessManageRouter.post('/demo-requests/:id/re-email', async (req, res) => {
  try {
    const request = await ProductPreviewDemoRequest.findById(req.params.id);
    if (!request) {
      return res.status(404).json({ ok: false, message: 'Demo request not found' });
    }

    const sentByName = req.user?.name || req.user?.email || 'DexCentral Admin';

    if (request.status === 'pending') {
      request.status = 'contacted';
    }
    request.lastEmailedAt = new Date();
    request.lastEmailedByName = sentByName;
    request.emailCount = (request.emailCount || 0) + 1;
    await request.save();

    emitDemoRequestUpdate('updated', request._id, {
      request: serializeDemoRequest(request),
    });

    res.json({
      ok: true,
      message: `Marked as contacted — compose your email to ${request.workEmail} in your mail app.`,
      request: serializeDemoRequest(request),
    });
  } catch (error) {
    console.error('Product preview demo request contact error:', error);
    res.status(500).json({
      ok: false,
      message: error.message || 'Failed to update demo request',
    });
  }
});

accessManageRouter.delete('/demo-requests/:id', async (req, res) => {
  try {
    const deleted = await ProductPreviewDemoRequest.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, message: 'Demo request not found' });
    }

    emitDemoRequestUpdate('deleted', deleted._id, {
      requestId: String(deleted._id),
    });

    res.json({
      ok: true,
      message: 'Demo request deleted',
      requestId: String(deleted._id),
    });
  } catch (error) {
    console.error('Product preview demo request delete error:', error);
    res.status(500).json({ ok: false, message: 'Failed to delete demo request' });
  }
});

accessManageRouter.post('/requests/:id/re-email', async (req, res) => {
  try {
    const request = await ProductPreviewAccessRequest.findById(req.params.id).select('+accessCode');
    if (!request) {
      return res.status(404).json({ ok: false, message: 'Access request not found' });
    }

    const sentByName = req.user?.name || req.user?.email || 'DexCentral Admin';
    const { code, expiresAt, allowedRank } = await issueRankAccessCode(request);

    await sendProductPreviewRankAccessEmail({
      to: request.workEmail,
      fullName: request.fullName,
      rank: allowedRank,
      accessCode: code,
      expiresAt,
      sentByName,
    });

    const nextStatus = request.status === 'granted' ? 'granted' : 'contacted';
    request.status = nextStatus;
    request.lastEmailedAt = new Date();
    request.lastEmailedByName = sentByName;
    request.emailCount = (request.emailCount || 0) + 1;
    await request.save();

    emitAccessRequestUpdate('updated', request._id, {
      request: serializeAccessRequest(request),
    });

    res.json({
      ok: true,
      message: `${allowedRank} preview access code sent to ${request.workEmail}`,
      request: serializeAccessRequest(request),
    });
  } catch (error) {
    console.error('Product preview access request re-email error:', error);
    res.status(500).json({
      ok: false,
      message: error.message || 'Failed to send preview password email',
    });
  }
});

adminRouter.patch('/access-requests/:id', async (req, res) => {
  try {
    const status = String(req.body?.status || '').trim();
    const allowed = ['pending', 'contacted', 'granted', 'declined'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ ok: false, message: 'Invalid status' });
    }

    const updated = await ProductPreviewAccessRequest.findByIdAndUpdate(
      req.params.id,
      {
        status,
        adminNotes: String(req.body?.adminNotes ?? '').trim(),
      },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ ok: false, message: 'Access request not found' });
    }

    emitAccessRequestUpdate('updated', updated._id, {
      request: serializeAccessRequest(updated),
    });

    res.json({
      ok: true,
      message: 'Access request updated',
      request: serializeAccessRequest(updated),
    });
  } catch (error) {
    console.error('Product preview access request update error:', error);
    res.status(500).json({ ok: false, message: 'Failed to update access request' });
  }
});

adminRouter.patch('/visibility', async (req, res) => {
  try {
    const isVisible = req.body?.isWalkthroughVisible;
    if (typeof isVisible !== 'boolean') {
      return res.status(400).json({ ok: false, message: 'isWalkthroughVisible must be a boolean' });
    }
    const access = await setWalkthroughVisibility(isVisible, req.user);
    res.json({
      ok: true,
      isWalkthroughVisible: access.isWalkthroughVisible,
      message: access.isWalkthroughVisible
        ? 'Product walkthrough button is now visible on home page'
        : 'Product walkthrough button is now hidden from home page',
      access,
    });
  } catch (error) {
    console.error('Walkthrough visibility update error:', error);
    res.status(500).json({ ok: false, message: 'Failed to update walkthrough visibility' });
  }
});

adminRouter.get('/', async (_req, res) => {
  try {
    const accessDoc = await ensureFreshAccess();
    const documents = await ProductPreviewDocument.find()
      .sort({ rank: 1 })
      .lean();
    const byRank = new Map(documents.map((doc) => [doc.rank, doc]));

    res.json({
      ok: true,
      isWalkthroughVisible: accessDoc?.isWalkthroughVisible !== false,
      stats: buildStats(documents),
      documents: documents.map(serializeDocument),
      ranks: ALL_PRODUCT_PREVIEW_RANKS.map((rank) => {
        const doc = documentForRank(rank, byRank);
        return {
          rank,
          hasDocument: Boolean(doc),
          document: doc ? serializeDocument(doc) : null,
        };
      }),
    });
  } catch (error) {
    console.error('Admin product preview list error:', error);
    res.status(500).json({ ok: false, message: 'Failed to load product preview documents' });
  }
});

adminRouter.patch('/:rank/description', async (req, res) => {
  try {
    const rank = resolveProductPreviewRank(decodeURIComponent(req.params.rank || '').trim());
    if (!isValidProductPreviewRank(rank)) {
      return res.status(400).json({ ok: false, message: 'Invalid rank' });
    }

    const existing = await findDocumentForRank(rank);
    if (!existing) {
      return res.status(404).json({ ok: false, message: 'Upload a PDF for this rank before adding a description.' });
    }

    const saved = await ProductPreviewDocument.findByIdAndUpdate(
      existing._id,
      { description: String(req.body?.description || '').trim() },
      { new: true }
    );

    emitProductPreviewUpdate('updated', rank, {
      documentId: String(saved._id),
      fileName: saved.fileName,
    });

    res.json({
      ok: true,
      message: 'Preview description saved',
      document: serializeDocument(saved),
    });
  } catch (error) {
    console.error('Product preview description update error:', error);
    res.status(500).json({ ok: false, message: 'Failed to save preview description' });
  }
});

adminRouter.post('/:rank', upload.single('file'), async (req, res) => {
  try {
    const rank = resolveProductPreviewRank(decodeURIComponent(req.params.rank || '').trim());
    if (!isValidProductPreviewRank(rank)) {
      return res.status(400).json({ ok: false, message: 'Invalid rank' });
    }
    if (!req.file) {
      return res.status(400).json({ ok: false, message: 'PDF file is required' });
    }

    const existing = await findDocumentForRank(rank);
    const uploadResult = await uploadToS3(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype || 'application/pdf',
      'product-preview'
    );

    const payload = {
      rank,
      fileName: uploadResult.fileName,
      fileUrl: uploadResult.fileUrl,
      mimeType: uploadResult.mimeType,
      size: uploadResult.size,
      s3Key: uploadResult.s3Key,
      description: String(req.body?.description ?? existing?.description ?? '').trim(),
      uploadedBy: req.user._id,
      uploadedByName: req.user.name || req.user.email || 'Admin',
    };

    let saved;
    if (existing) {
      if (existing.s3Key || existing.fileUrl) {
        const oldKey = existing.s3Key || parseS3KeyFromUrl(existing.fileUrl);
        if (oldKey) await deleteFromS3(oldKey);
      }
      saved = await ProductPreviewDocument.findByIdAndUpdate(existing._id, payload, { new: true });
    } else {
      saved = await ProductPreviewDocument.create(payload);
    }

    const allDocuments = await ProductPreviewDocument.find().lean();

    emitProductPreviewUpdate(existing ? 'updated' : 'created', rank, {
      documentId: String(saved._id),
      fileName: saved.fileName,
    });

    res.json({
      ok: true,
      message: existing ? 'Product preview updated' : 'Product preview uploaded',
      document: serializeDocument(saved),
      stats: buildStats(allDocuments),
    });
  } catch (error) {
    console.error('Admin product preview upload error:', error);
    if (error instanceof multer.MulterError) {
      const multerMessage =
        error.code === 'LIMIT_FILE_SIZE'
          ? 'This PDF is too large. Maximum upload size is 25 MB.'
          : 'Could not read the uploaded file. Please choose a PDF and try again.';
      return res.status(400).json({ ok: false, message: multerMessage });
    }
    const status = error.statusCode || 500;
    res.status(status).json({
      ok: false,
      message: error.message || 'Could not upload the product preview. Please try again.',
    });
  }
});

adminRouter.delete('/:rank', async (req, res) => {
  try {
    const rank = resolveProductPreviewRank(decodeURIComponent(req.params.rank || '').trim());
    if (!isValidProductPreviewRank(rank)) {
      return res.status(400).json({ ok: false, message: 'Invalid rank' });
    }

    const removal = await removeAllProductPreviewForRank(rank);
    if (!removal.found) {
      return res.status(404).json({ ok: false, message: 'No document found for this rank' });
    }

    const allDocuments = await ProductPreviewDocument.find().lean();

    emitProductPreviewUpdate('deleted', removal.canonicalRank, {
      removedCount: removal.documents.length,
    });

    const message =
      removal.s3Failures.length > 0
        ? 'Product preview removed from the app, but one or more storage files could not be deleted. Please ask your administrator to check AWS S3 permissions.'
        : 'Product preview deleted everywhere — admin, landing page, and file storage.';

    res.json({
      ok: true,
      message,
      rank: removal.canonicalRank,
      removedCount: removal.documents.length,
      storageCleanupFailed: removal.s3Failures.length > 0,
      stats: buildStats(allDocuments),
    });
  } catch (error) {
    console.error('Admin product preview delete error:', error);
    res.status(500).json({ ok: false, message: 'Failed to delete product preview' });
  }
});

router.use('/admin', adminRouter);

module.exports = router;
