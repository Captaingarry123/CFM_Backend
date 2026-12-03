/**
 * Documents
 *
 * Admin Document Center (multipart upload, S3) stays on this router.
 * F10 — Document Registry (phase 1) uses the same collection with JSON:
 *
 *   GET  /api/documents
 *   GET  /api/documents?status=pending
 *   GET  /api/documents?status=completed&includeHistory=true
 *   POST /api/documents
 *   POST /api/documents/:id/submit
 *
 * Create: Crewing Coordinator. verified starts false and is server-set.
 * Approval chain: document_verification → Crewing Coordinator.
 */

const express = require('express');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Document = require('../models/Document');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole, ROLES } = require('../config/roles');
const { isVesselMaster, isHod, isCrewingOffice, isCrewingCoordinator } = require('../utils/crewChangeRoles');
const {
  uploadToS3,
  deleteFromS3,
  getObjectStream,
  parseS3KeyFromUrl,
} = require('../services/s3Service');
const { compressBuffer } = require('../services/fileCompressionService');
const {
  DOCUMENT_READ_ROLES,
  canReadDocuments,
  stripClientOwnedFields,
  listDocuments,
  getDocument,
  createDocument,
  submitDocument,
} = require('../services/documentService');

const router = express.Router();

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
});

const isMongoId = (value) => mongoose.Types.ObjectId.isValid(value);

const parseTags = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t || '').trim()).filter(Boolean);
  }
  return String(raw)
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
};

function notAuthenticated(res) {
  return res.status(401).json({
    ok: false,
    error: 'Not authenticated',
    message: 'Not authenticated',
  });
}

function documentsAuth(req, res, next) {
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

function forbidden(res, message = 'Role not permitted for this action') {
  return res.status(403).json({
    ok: false,
    error: message,
    message,
  });
}

function isMultipart(req) {
  return String(req.headers['content-type'] || '').toLowerCase().includes('multipart/form-data');
}

function isAdmin(req) {
  return req.userType === 'admin';
}

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client || null;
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
    /hr\s*director|human\s*resources/.test(d)
    || /\bdpa\b|designated\s*person/.test(d)
    || /crewing\s*manager|crew\s*manager/.test(d)
    || /crew(ing)?\s*sup(erintendent)?|crew\s*supt/.test(d)
    || /senior\s*crewing|sr\.?\s*crewing|senior\s*officer/.test(d)
    || /crewing\s*officer|crew\s*officer/.test(d)
    || /crewing\s*(asst|assistant|coordinator)|coordinator/.test(d)
    || /\bmaster\b/.test(d)
    || /\bhod\b|head of (department|dept)/.test(d)
  );
}

function listActor(req) {
  const role = getRole(req);
  const master = req.userType === 'vessel' && (
    isVesselMaster(req.user, req.userType) || role === ROLES.MASTER
  );
  const hod = isHod(req.user, req.userType) || role === ROLES.HOD;
  const ownVesselId = req.userType === 'vessel'
    ? (req.user?.vessel?._id || req.user?.vessel || null)
    : null;
  const assigned = Array.isArray(req.user?.assignedVesselIds)
    ? req.user.assignedVesselIds
    : [];

  let boundVesselIds = [];
  if (master) boundVesselIds = ownVesselId ? [String(ownVesselId)] : [];
  else if (hod) boundVesselIds = assigned.map((id) => String(id));

  return {
    role,
    userType: req.userType || '',
    user: req.user || {},
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || '',
    isCoordinator: role === ROLES.CREWING_COORDINATOR || isCrewingCoordinator(req.user),
    isCrewingOffice: isCrewingOffice(req.user),
    designationAllowsRead: designationAllowsRead(req),
    isVesselBound: Boolean(master || hod),
    boundVesselIds,
  };
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  const message = error.message || fallback;
  return res.status(status).json({ ok: false, error: message, message });
}

router.use(documentsAuth);
router.use(attachPortalRole);

function assertAdmin(req, res) {
  if (isAdmin(req)) return true;
  forbidden(res, 'Access denied. Admin privileges required.');
  return false;
}

// GET /api/documents/categories — admin Document Center filter
router.get('/categories', async (req, res) => {
  try {
    if (!assertAdmin(req, res)) return;
    const categories = await Document.distinct('category', { source: { $ne: 'registry' } });
    return res.json({ categories: categories.filter(Boolean).sort() });
  } catch (error) {
    console.error('[DOCUMENTS] Categories failed:', error);
    return res.status(500).json({ message: 'Failed to fetch categories' });
  }
});

async function legacyList(req, res) {
  const search = String(req.query.search || '').trim();
  const category = String(req.query.category || '').trim();
  const dateFrom = String(req.query.dateFrom || '').trim();
  const dateTo = String(req.query.dateTo || '').trim();
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const skip = (page - 1) * limit;

  const filter = { source: { $ne: 'registry' } };
  if (category && category.toLowerCase() !== 'all') {
    filter.category = category;
  }

  if (dateFrom || dateTo) {
    const range = {};
    if (dateFrom) {
      const d = new Date(dateFrom);
      if (!Number.isNaN(d.getTime())) {
        d.setHours(0, 0, 0, 0);
        range.$gte = d;
      }
    }
    if (dateTo) {
      const d = new Date(dateTo);
      if (!Number.isNaN(d.getTime())) {
        d.setHours(23, 59, 59, 999);
        range.$lte = d;
      }
    }
    if (Object.keys(range).length > 0) {
      filter.createdAt = range;
    }
  }

  const sort = { createdAt: -1 };

  if (search) {
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(safe, 'i');
    const regexFilter = {
      ...filter,
      $or: [
        { title: regex },
        { description: regex },
        { fileName: regex },
        { tags: regex },
        { category: regex },
        { uploadedByName: regex },
      ],
    };
    const textFilter = { ...filter, $text: { $search: search } };

    const [textResults, textCount, regexResults, regexCount] = await Promise.all([
      Document.find(textFilter, { score: { $meta: 'textScore' } })
        .sort({ score: { $meta: 'textScore' } })
        .skip(skip)
        .limit(limit)
        .lean(),
      Document.countDocuments(textFilter),
      Document.find(regexFilter).sort(sort).skip(skip).limit(limit).lean(),
      Document.countDocuments(regexFilter),
    ]);

    const useText = textCount > 0;
    const documents = useText ? textResults : regexResults;
    const total = useText ? textCount : regexCount;
    return res.json({
      ok: true,
      data: documents,
      documents,
      total,
      page,
      limit,
      pages: Math.max(Math.ceil(total / limit), 1),
    });
  }

  const [documents, total] = await Promise.all([
    Document.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Document.countDocuments(filter),
  ]);

  return res.json({
    ok: true,
    data: documents,
    documents,
    total,
    page,
    limit,
    pages: Math.max(Math.ceil(total / limit), 1),
  });
}

router.get('/', async (req, res) => {
  try {
    if (isAdmin(req)) return legacyList(req, res);
    const actor = listActor(req);
    if (!canReadDocuments(actor.role) && !actor.designationAllowsRead) {
      return forbidden(res, 'Not authorized to view Documents');
    }
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }
    const result = await listDocuments(clientId, req.query || {}, actor);
    return res.json(result);
  } catch (error) {
    console.error('[DOCUMENTS] List failed:', error);
    return sendError(res, error, 'Failed to fetch documents');
  }
});

router.post('/', (req, res, next) => {
  if (!isMultipart(req)) return next();
  if (!isAdmin(req)) return forbidden(res);
  upload.single('file')(req, res, (err) => {
    if (err) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'File is too large. Maximum size is 25 MB.'
          : err.message || 'File upload failed';
      return res.status(400).json({ message });
    }
    return next();
  });
}, async (req, res) => {
  try {
    if (!isMultipart(req)) {
      stripClientOwnedFields(req.body || {});
      const clientId = getClientId(req);
      if (!clientId) {
        return res.status(400).json({
          ok: false,
          error: 'Client context required',
          message: 'Client context required',
        });
      }
      const result = await createDocument(clientId, req.body || {}, listActor(req));
      return res.status(result.duplicate ? 200 : 201).json({
        ...result,
        message: result.duplicate ? 'Existing document returned' : 'Document saved',
      });
    }

    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No file provided' });
    }

    const title = String(req.body.title || req.file.originalname || 'Untitled')
      .trim()
      .slice(0, 200);
    const description = String(req.body.description || '').trim().slice(0, 2000);
    const category = String(req.body.category || 'General').trim().slice(0, 80) || 'General';
    const tags = parseTags(req.body.tags);

    const compressed = await compressBuffer(
      req.file.buffer,
      req.file.mimetype,
      req.file.originalname
    );

    const uploadOptions = {};
    if (compressed.contentEncoding) {
      uploadOptions.contentEncoding = compressed.contentEncoding;
    }

    const uploadResult = await uploadToS3(
      compressed.buffer,
      req.file.originalname,
      req.file.mimetype,
      'crewdex-documents',
      uploadOptions
    );

    if (compressed.compression !== 'none') {
      const saved = compressed.originalSize - compressed.compressedSize;
      const pct = ((saved / compressed.originalSize) * 100).toFixed(1);
      console.log(
        `[DOCUMENTS] Compressed ${req.file.originalname} via ${compressed.compression}: ` +
          `${compressed.originalSize} → ${compressed.compressedSize} bytes (saved ${pct}%)`
      );
    }

    const doc = await Document.create({
      title,
      description,
      category,
      tags,
      fileName: req.file.originalname,
      fileUrl: uploadResult.fileUrl,
      fileType: req.file.mimetype,
      fileSize: compressed.compressedSize,
      originalFileSize: compressed.originalSize,
      compression: compressed.compression,
      s3Key: uploadResult.s3Key,
      uploadedBy: req.user?._id,
      uploadedByName: req.user?.fullName || req.user?.username || '',
      source: 'admin',
    });

    return res.status(201).json({ message: 'Document uploaded successfully', document: doc });
  } catch (error) {
    if (!error.status || error.status >= 500) {
      console.error('[DOCUMENTS] Upload failed:', error);
    }
    if (!isMultipart(req)) return sendError(res, error, 'Failed to save document');
    return res
      .status(error.status || 500)
      .json({ message: error.message || 'Failed to upload document' });
  }
});

router.post('/:id/submit', async (req, res) => {
  try {
    if (isAdmin(req)) {
      return forbidden(res, 'Role not permitted for this action');
    }
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }
    const result = await submitDocument(clientId, req.params.id, listActor(req));
    return res.json({
      ...result,
      message: result.alreadySubmitted
        ? 'Already submitted for approval'
        : 'Submitted for approval',
    });
  } catch (error) {
    console.error('[DOCUMENTS] Submit failed:', error);
    return sendError(res, error, 'Failed to submit document');
  }
});

router.get('/:id/file', async (req, res) => {
  try {
    if (!assertAdmin(req, res)) return;
    if (!isMongoId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid document id' });
    }

    const doc = await Document.findOne({
      _id: req.params.id,
      source: { $ne: 'registry' },
    }).lean();
    if (!doc) {
      return res.status(404).json({ message: 'Document not found' });
    }

    const s3Key = doc.s3Key || parseS3KeyFromUrl(doc.fileUrl);
    if (!s3Key) {
      return res.status(404).json({ message: 'Document file is not available' });
    }

    const { stream, contentType, contentLength } = await getObjectStream(s3Key);
    const fileName = doc.fileName || doc.title || 'document';

    res.setHeader('Content-Type', contentType || doc.fileType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(fileName)}"`);
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }
    res.setHeader('Cache-Control', 'private, max-age=300');

    stream.on('error', (err) => {
      console.error('[DOCUMENTS] Stream error:', err);
      if (!res.headersSent) {
        res.status(502).json({ message: 'Could not load document file' });
      } else {
        res.end();
      }
    });

    return stream.pipe(res);
  } catch (error) {
    console.error('[DOCUMENTS] File download failed:', error);
    return res.status(502).json({
      message:
        'We could not open this document. Please try again or re-upload the file.',
    });
  }
});

router.get('/:id', async (req, res) => {
  try {
    if (isAdmin(req)) {
      if (!isMongoId(req.params.id)) {
        return res.status(400).json({ message: 'Invalid document id' });
      }
      const doc = await Document.findOne({
        _id: req.params.id,
        source: { $ne: 'registry' },
      }).lean();
      if (!doc) return res.status(404).json({ message: 'Document not found' });
      return res.json({ document: doc, ok: true, data: doc });
    }

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({
        ok: false,
        error: 'Client context required',
        message: 'Client context required',
      });
    }
    const result = await getDocument(clientId, req.params.id, listActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[DOCUMENTS] Get failed:', error);
    if (isAdmin(req)) {
      return res.status(500).json({ message: 'Failed to fetch document' });
    }
    return sendError(res, error, 'Failed to fetch document');
  }
});

router.patch('/:id', async (req, res) => {
  try {
    if (!assertAdmin(req, res)) return;
    if (!isMongoId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid document id' });
    }
    const update = {};
    if (req.body.title !== undefined) {
      update.title = String(req.body.title).trim().slice(0, 200);
    }
    if (req.body.description !== undefined) {
      update.description = String(req.body.description).trim().slice(0, 2000);
    }
    if (req.body.category !== undefined) {
      update.category = String(req.body.category).trim().slice(0, 80) || 'General';
    }
    if (req.body.tags !== undefined) {
      update.tags = parseTags(req.body.tags);
    }

    const doc = await Document.findOneAndUpdate(
      { _id: req.params.id, source: { $ne: 'registry' } },
      { $set: update },
      { new: true }
    );
    if (!doc) return res.status(404).json({ message: 'Document not found' });
    return res.json({ message: 'Document updated', document: doc });
  } catch (error) {
    console.error('[DOCUMENTS] Update failed:', error);
    return res.status(500).json({ message: 'Failed to update document' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    if (!assertAdmin(req, res)) return;
    if (!isMongoId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid document id' });
    }
    const doc = await Document.findOneAndDelete({
      _id: req.params.id,
      source: { $ne: 'registry' },
    });
    if (!doc) return res.status(404).json({ message: 'Document not found' });

    if (doc.s3Key) {
      const result = await deleteFromS3(doc.s3Key);
      if (!result.ok) {
        console.warn('[DOCUMENTS] S3 cleanup failed for', doc.s3Key, result.error);
      }
    }

    return res.json({ message: 'Document deleted', id: doc._id });
  } catch (error) {
    console.error('[DOCUMENTS] Delete failed:', error);
    return res.status(500).json({ message: 'Failed to delete document' });
  }
});

module.exports = router;
module.exports.DOCUMENT_READ_ROLES = DOCUMENT_READ_ROLES;
