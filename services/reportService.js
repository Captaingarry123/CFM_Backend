/**
 * STEP 12 + STEP 29 — Reports (Phase 1)
 *
 * Spec:
 *   Report List
 *     → GET /api/reports  { ok: true, data: [...] }
 *   Analytics (STEP 12, optional)
 *     → GET /api/reports?section=dashboard|quick-reports|monthly-trends|vessel-performance
 *     → GET /api/reports?includeHistory=true
 *   Custom Report Builder
 *     → POST /api/reports/generate  (async: queued → generating → ready)
 *     → GET  /api/reports/:id       (poll)
 *     → GET  /api/reports/:id/download
 *
 * Categories: crew | compliance | financial | welfare | board | rest_hours
 * Formats:    pdf | xlsx | csv
 * Filters:    vesselId, rank, nationality, status
 * Statuses:   queued | generating | ready | failed
 *
 * Collections: Report + Document
 *
 * Security:
 *   - Preserve the caller's existing vessel scope (never widened)
 *   - Financial reports: MD, HR Director, Crewing Manager only
 *   - periodTo <= periodFrom → 400 invalid period
 *   - Unauthorized category → 403 category not permitted for the role
 * Response: { ok: true, data } | { ok: false, error }
 */

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const XLSX = require('xlsx-prototype-pollution-fixed');

const Report = require('../models/Report');
const {
  REPORT_CATEGORIES,
  REPORT_FORMATS,
  REPORT_STATUSES,
} = require('../models/Report');
const Document = require('../models/Document');
const Crew = require('../models/Crew');
const Vessel = require('../models/Vessel');
const CrewContract = require('../models/CrewContract');
const RestHours = require('../models/RestHours');
const { ROLES } = require('../config/roles');
const { listClientCertificates } = require('./certificateService');
const { listAssignments } = require('./assignmentService');
const { listRestHours } = require('./complianceService');

/** Spec: all portal roles may open Reports (same shared read data). */
const REPORT_ACCESS_ROLES = Object.values(ROLES);

/** Explicit portals named in STEP 12 cross-portal flow */
const REPORT_PRIMARY_ROLES = [
  ROLES.FLEET_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.DPA,
  ROLES.CREWING_MANAGER,
  ROLES.CREWING_SUPERINTENDENT,
  ROLES.SENIOR_CREWING_OFFICER,
  ROLES.CREWING_COORDINATOR,
];

/** Financial reports restricted to MD / HR Director / Crewing Manager */
const FINANCIAL_REPORT_ROLES = [
  ROLES.MD_DIRECTOR,
  ROLES.HR_DIRECTOR,
  ROLES.CREWING_MANAGER,
];

const CATEGORY_ALIASES = {
  crew: 'crew',
  crewing: 'crew',
  manning: 'crew',
  roster: 'crew',
  compliance: 'compliance',
  stcw: 'compliance',
  mlc: 'compliance',
  psc: 'compliance',
  flag: 'compliance',
  financial: 'financial',
  finance: 'financial',
  cost: 'financial',
  payroll: 'financial',
  welfare: 'welfare',
  medical: 'welfare',
  grievance: 'welfare',
  board: 'board',
  boardpack: 'board',
  rest_hours: 'rest_hours',
  resthours: 'rest_hours',
  resthour: 'rest_hours',
  rest: 'rest_hours',
};

const FORMAT_ALIASES = {
  pdf: 'pdf',
  xlsx: 'xlsx',
  csv: 'csv',
  excel: 'xlsx',
  spreadsheet: 'xlsx',
  xls: 'xlsx',
};

const MIME = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};

const CATEGORY_LABELS = {
  crew: 'Crew Report',
  compliance: 'Compliance Report',
  financial: 'Financial Report',
  welfare: 'Welfare Report',
  board: 'Board Report',
  rest_hours: 'Rest Hours Report',
};

function roleAllowed(role, list) {
  return Boolean(role && Array.isArray(list) && list.includes(role));
}

function canAccessReports(role) {
  return roleAllowed(role, REPORT_ACCESS_ROLES);
}

function canAccessFinancial(role) {
  return roleAllowed(role, FINANCIAL_REPORT_ROLES);
}

/** Financial is the only restricted generate category (STEP 29). */
function canAccessCategory(role, category) {
  if (!canAccessReports(role)) return false;
  if (category === 'financial') return canAccessFinancial(role);
  return true;
}

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.error = message;
  return err;
}

function normalizeCategory(raw) {
  if (raw == null || raw === '') return null;
  const key = String(raw)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  const compact = key.replace(/_/g, '');
  const mapped = CATEGORY_ALIASES[key] || CATEGORY_ALIASES[compact] || key;
  return REPORT_CATEGORIES.includes(mapped) ? mapped : null;
}

function normalizeFormat(raw) {
  if (raw == null || raw === '') return null;
  const key = String(raw)
    .trim()
    .toLowerCase()
    .replace(/^\./, '')
    .replace(/[^a-z0-9]+/g, '');
  const mapped = FORMAT_ALIASES[key] || key;
  return REPORT_FORMATS.includes(mapped) ? mapped : null;
}

function parseDate(raw) {
  if (raw == null || raw === '') return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function truthy(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function crewNameOf(crew) {
  if (!crew) return '';
  if (crew.fullName) return String(crew.fullName).trim();
  const parts = [crew.personalInfo?.firstName, crew.personalInfo?.lastName].filter(Boolean);
  return parts.join(' ').trim();
}

function vesselNameOf(vessel) {
  if (!vessel) return '';
  if (typeof vessel === 'object') return vessel.name || '';
  return String(vessel);
}

function monthKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(key) {
  if (!key) return '';
  const [y, m] = key.split('-');
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${names[Number(m) - 1] || m} ${y}`;
}

/**
 * Resolve vessel scope. Existing scope is preserved and never widened.
 * A Master / vessel user requesting another vessel still only sees their vessel.
 */
function resolveVesselScope(scope = {}, filters = {}) {
  const forced = [];
  if (scope.vesselId) forced.push(String(scope.vesselId));
  if (Array.isArray(scope.assignedVesselIds)) {
    scope.assignedVesselIds.forEach((id) => {
      if (id) forced.push(String(id));
    });
  }

  const uniqueForced = [...new Set(forced)].filter((id) => mongoose.Types.ObjectId.isValid(id));
  if (uniqueForced.length) {
    return uniqueForced.map((id) => new mongoose.Types.ObjectId(id));
  }

  const requested = filters.vesselId || filters.vessel || filters.vesselIds;
  if (!requested) return [];
  const list = Array.isArray(requested) ? requested : String(requested).split(',');
  return list.map((id) => oid(id)).filter(Boolean);
}

/**
 * Vessel-scoped callers may only see reports whose vesselScope is a subset of
 * their own. Fleet-wide reports (empty vesselScope) are hidden from them so a
 * download cannot become a privilege-escalation path.
 */
function reportVisibleToScope(report, vesselScope) {
  if (!vesselScope || !vesselScope.length) return true;
  const reportScope = (report.vesselScope || []).map((v) => String(v));
  if (!reportScope.length) return false;
  const allowed = new Set(vesselScope.map((v) => String(v)));
  return reportScope.every((v) => allowed.has(v));
}

const FILTER_KEYS = ['vesselId', 'vessel', 'vesselIds', 'rank', 'nationality', 'status', 'department', 'crewId'];
const PROTECTED_FIELDS = [
  'reportId',
  'requesterId',
  'createdBy',
  'status',
  'generatedAt',
  'documentId',
  'document',
  'verified',
  'verifiedBy',
  'completedAt',
  'readyAt',
  'requestKey',
  'fileBuffer',
  'client',
  '_id',
];

function stripProtectedFields(body = {}) {
  const clean = { ...body };
  PROTECTED_FIELDS.forEach((key) => {
    delete clean[key];
  });
  if (clean.filters && typeof clean.filters === 'object') {
    const filters = { ...clean.filters };
    PROTECTED_FIELDS.forEach((key) => {
      delete filters[key];
    });
    delete filters.__forceFail;
    clean.filters = filters;
  }
  return clean;
}

function extractFilters(body = {}) {
  const nested =
    body.filters && typeof body.filters === 'object' && !Array.isArray(body.filters)
      ? { ...body.filters }
      : {};
  const unknown = Object.keys(nested).filter((key) => !FILTER_KEYS.includes(key));
  if (unknown.length) {
    throw httpError(`Unsupported filter: ${unknown[0]}`, 400);
  }
  FILTER_KEYS.forEach((key) => {
    if (body[key] != null && body[key] !== '') nested[key] = body[key];
  });
  ['rank', 'nationality', 'status', 'department'].forEach((key) => {
    if (nested[key] != null && typeof nested[key] !== 'string') {
      throw httpError(`Invalid filter value for ${key}`, 400);
    }
  });
  if (nested.vesselId && !mongoose.Types.ObjectId.isValid(String(nested.vesselId))) {
    throw httpError('Invalid filter value for vesselId', 400);
  }
  if (nested.crewId && !mongoose.Types.ObjectId.isValid(String(nested.crewId))) {
    throw httpError('Invalid filter value for crewId', 400);
  }
  return nested;
}

function stableFilters(filters = {}) {
  const keys = Object.keys(filters).sort();
  const out = {};
  keys.forEach((key) => {
    out[key] = filters[key];
  });
  return JSON.stringify(out);
}

function buildRequestKey({ clientId, category, format, periodFrom, periodTo, filters, vesselScope, actorId }) {
  const vessels = (vesselScope || []).map((id) => String(id)).sort().join(',');
  return [
    String(clientId),
    category,
    format,
    periodFrom.toISOString(),
    periodTo.toISOString(),
    stableFilters(filters),
    vessels,
    String(actorId || ''),
  ].join('|');
}

let failNextGeneration = false;

function armGenerationFailure() {
  failNextGeneration = true;
}

function publishReport(event, report) {
  try {
    const { emitReportEvent } = require('./socketService');
    emitReportEvent(event, {
      reportId: String(report._id),
      status: report.status,
      category: report.category,
      format: report.format,
      title: report.title || '',
      periodFrom: report.periodFrom || null,
      periodTo: report.periodTo || null,
      clientId: String(report.client),
      financial: report.category === 'financial',
      vesselIds: (report.vesselScope || []).map((id) => String(id)),
      documentId: report.document ? String(report.document) : null,
      errorMessage: report.status === 'failed' ? (report.errorMessage || '') : '',
    });
  } catch (err) {
    console.warn('[reports] socket publish failed:', err.message);
  }
}

function sameText(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

function rowMatchesFilters(row = {}, filters = {}) {
  if (filters.department) {
    const val = row.Department ?? row.department ?? '';
    if (!sameText(val, filters.department)) return false;
  }
  if (filters.crewId) {
    const val = row.CrewId ?? row.crewId ?? '';
    if (String(val) !== String(filters.crewId)) return false;
  }
  if (filters.rank) {
    const val = row.Rank ?? row.rank ?? '';
    if (!sameText(val, filters.rank)) return false;
  }
  if (filters.nationality) {
    const val = row.Nationality ?? row.nationality ?? '';
    if (!sameText(val, filters.nationality)) return false;
  }
  if (filters.status) {
    const candidates = [
      row.OperationalStatus,
      row.operationalStatus,
      row.Status,
      row.status,
    ].filter((v) => v != null && String(v).trim() !== '');
    if (!candidates.some((v) => sameText(v, filters.status))) return false;
  }
  return true;
}

function applyOptionalFilters(dataset, filters = {}) {
  if (!dataset || !Array.isArray(dataset.rows)) return dataset;
  if (!filters.rank && !filters.nationality && !filters.status && !filters.department && !filters.crewId) return dataset;
  return {
    ...dataset,
    rows: dataset.rows.filter((row) => rowMatchesFilters(row, filters)),
  };
}

function inVesselScope(vesselId, vesselScope) {
  if (!vesselScope || !vesselScope.length) return true;
  if (!vesselId) return false;
  const id = String(vesselId);
  return vesselScope.some((v) => String(v) === id);
}

function serializeReport(doc, extras = {}) {
  if (!doc) return null;
  const r = doc.toObject ? doc.toObject() : doc;
  return {
    id: String(r._id),
    reportId: String(r._id),
    category: r.category,
    format: r.format,
    status: r.status,
    title: r.title || CATEGORY_LABELS[r.category] || 'Report',
    periodFrom: r.periodFrom || null,
    periodTo: r.periodTo || null,
    filters: r.filters || {},
    vesselScope: (r.vesselScope || []).map((v) => String(v)),
    rowCount: r.rowCount || 0,
    headers: r.headers || [],
    preview: r.preview || [],
    documentId: r.document ? String(r.document) : null,
    fileName: r.fileName || '',
    fileType: r.fileType || '',
    fileSize: r.fileSize || 0,
    errorMessage: r.errorMessage || '',
    generatedByName: r.generatedByName || '',
    generatedByRole: r.generatedByRole || '',
    createdAt: r.createdAt || null,
    readyAt: r.readyAt || null,
    downloadUrl: r.status === 'ready' ? `/api/reports/${r._id}/download` : null,
    ...extras,
  };
}

function clientCrewQuery(clientOid) {
  return {
    $or: [
      { clientShortlists: clientOid },
      { clientCreated: true, clientShortlists: clientOid },
    ],
  };
}

async function loadCrew(clientOid, vesselScope) {
  const query = clientCrewQuery(clientOid);
  if (vesselScope.length) query.currentVessel = { $in: vesselScope };
  return Crew.find(query)
    .populate('currentVessel', 'name')
    .sort({ fullName: 1 })
    .lean();
}

async function loadVessels(clientOid, vesselScope) {
  const query = { client: clientOid };
  if (vesselScope.length) query._id = { $in: vesselScope };
  return Vessel.find(query).select('_id name flagState vesselType status').sort({ name: 1 }).lean();
}

function contractMatchesVessel(contract, vesselNames, vesselScope) {
  if (!vesselScope.length) return true;
  const name = String(contract.vessel || '').trim().toLowerCase();
  if (name && vesselNames.has(name)) return true;
  return false;
}

async function loadContracts(clientOid, vesselScope, vessels) {
  const rows = await CrewContract.find({ client: clientOid }).sort({ updatedAt: -1 }).lean();
  if (!vesselScope.length) return rows;
  const names = new Set(
    vessels.map((v) => String(v.name || '').trim().toLowerCase()).filter(Boolean)
  );
  return rows.filter((c) => contractMatchesVessel(c, names, vesselScope));
}

function endOfStoredDay(date) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return d;
  if (
    d.getUTCHours() === 0
    && d.getUTCMinutes() === 0
    && d.getUTCSeconds() === 0
    && d.getUTCMilliseconds() === 0
  ) {
    d.setUTCHours(23, 59, 59, 999);
  }
  return d;
}

function inPeriod(date, periodFrom, periodTo) {
  if (!date) return !periodFrom && !periodTo;
  const t = new Date(date).getTime();
  if (Number.isNaN(t)) return false;
  if (periodFrom && t < new Date(periodFrom).getTime()) return false;
  if (periodTo && t > endOfStoredDay(periodTo).getTime()) return false;
  return true;
}

function crewOnBooksDuringPeriod(crew, periodFrom, periodTo) {
  if (!periodFrom && !periodTo) return true;
  const joined = crew.submittedAt || crew.createdAt || crew.lastUpdated || crew.availabilityDate;
  if (!joined) return true;
  const t = new Date(joined).getTime();
  if (Number.isNaN(t)) return true;
  if (periodTo && t > endOfStoredDay(periodTo).getTime()) return false;
  return true;
}

function csvEscape(value) {
  const s = value == null ? '' : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function pdfSafe(value) {
  return String(value == null ? '' : value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function fitText(text, font, size, maxWidth) {
  const raw = pdfSafe(text);
  if (!raw || maxWidth <= 4) return '';
  if (font.widthOfTextAtSize(raw, size) <= maxWidth) return raw;
  let lo = 0;
  let hi = raw.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const slice = `${raw.slice(0, mid)}...`;
    if (font.widthOfTextAtSize(slice, size) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo ? `${raw.slice(0, lo)}...` : '';
}

function formatGenerated(date) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${dd} ${months[date.getMonth()]} ${date.getFullYear()}, ${hh}:${mm}`;
}

function columnWidths(headers, font, totalWidth) {
  const labels = headers.map((h) => pdfSafe(h) || ' ');
  const natural = labels.map((label) => Math.max(font.widthOfTextAtSize(label, 8) + 18, 68));
  const sum = natural.reduce((acc, w) => acc + w, 0);
  if (sum <= totalWidth) {
    const extra = (totalWidth - sum) / labels.length;
    return natural.map((w) => w + extra);
  }
  const scale = totalWidth / sum;
  return natural.map((w) => w * scale);
}

async function buildPdf(title, headers, rows) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const safeHeaders = (Array.isArray(headers) ? headers : []).map((h) => pdfSafe(h) || ' ');
  const safeRows = Array.isArray(rows) ? rows : [];
  const reportTitle = pdfSafe(title) || 'Report';
  const generatedAt = formatGenerated(new Date());
  const recordLabel = `${safeRows.length} record${safeRows.length === 1 ? '' : 's'}`;

  const pageWidth = 842;
  const pageHeight = 595;
  const marginX = 28;
  const tableWidth = pageWidth - marginX * 2;
  const colWidths = columnWidths(safeHeaders.length ? safeHeaders : [' '], font, tableWidth);
  const contentBottom = 40;
  const headerBlock = 86;
  const tableStart = pageHeight - headerBlock;

  const navy = rgb(0, 0.145, 0.345);
  const blue = rgb(0, 0.4, 0.72);
  const ink = rgb(0.1, 0.14, 0.2);
  const muted = rgb(0.35, 0.42, 0.5);
  const line = rgb(0.8, 0.84, 0.89);
  const alt = rgb(0.945, 0.968, 0.99);
  const white = rgb(1, 1, 1);
  const emptyBg = rgb(0.96, 0.98, 1);

  let logo = null;
  try {
    const logoBytes = fs.readFileSync(path.join(__dirname, '../assets/cfm-logo.png'));
    logo = await pdf.embedPng(logoBytes);
  } catch (err) {
    console.error('[Reports] CFM logo could not be embedded', err.message);
  }

  const pages = [];

  const drawChrome = (page) => {
    page.drawRectangle({ x: 0, y: pageHeight - 8, width: pageWidth, height: 8, color: navy });
    page.drawRectangle({ x: 0, y: pageHeight - 11, width: pageWidth, height: 3, color: blue });

    let textX = marginX;
    if (logo) {
      const logoH = 40;
      const logoW = logo.width * (logoH / logo.height);
      const logoY = pageHeight - 18 - logoH;
      page.drawImage(logo, { x: marginX, y: logoY, width: logoW, height: logoH });
      textX = marginX + logoW + 12;
    }

    page.drawText('CFM Group', {
      x: textX,
      y: pageHeight - 36,
      size: 13,
      font: fontBold,
      color: navy,
    });
    page.drawText('Maritime Services', {
      x: textX,
      y: pageHeight - 50,
      size: 8.5,
      font,
      color: blue,
    });

    const titleSize = reportTitle.length > 28 ? 13 : 16;
    const fittedTitle = fitText(reportTitle, fontBold, titleSize, 280);
    const titleW = fontBold.widthOfTextAtSize(fittedTitle, titleSize);
    page.drawText(fittedTitle, {
      x: pageWidth - marginX - titleW,
      y: pageHeight - 36,
      size: titleSize,
      font: fontBold,
      color: navy,
    });

    const meta = `Generated ${generatedAt}   |   ${recordLabel}`;
    const metaW = font.widthOfTextAtSize(meta, 8);
    page.drawText(meta, {
      x: pageWidth - marginX - metaW,
      y: pageHeight - 52,
      size: 8,
      font,
      color: muted,
    });

    page.drawLine({
      start: { x: marginX, y: pageHeight - 70 },
      end: { x: pageWidth - marginX, y: pageHeight - 70 },
      thickness: 1.2,
      color: navy,
    });
  };

  const drawFooter = (page, pageNumber, pageCount) => {
    page.drawRectangle({ x: 0, y: 0, width: pageWidth, height: 24, color: rgb(0.965, 0.978, 0.99) });
    page.drawRectangle({ x: 0, y: 24, width: pageWidth, height: 2, color: navy });
    page.drawText('CFM Group   |   Confidential', {
      x: marginX,
      y: 9,
      size: 8,
      font,
      color: muted,
    });
    const label = `Page ${pageNumber} of ${pageCount}`;
    const labelW = font.widthOfTextAtSize(label, 8);
    page.drawText(label, {
      x: pageWidth - marginX - labelW,
      y: 9,
      size: 8,
      font,
      color: muted,
    });
  };

  const drawTableHeader = (page, top) => {
    const height = 22;
    const bottom = top - height;
    page.drawRectangle({ x: marginX, y: bottom, width: tableWidth, height, color: navy });
    let x = marginX;
    safeHeaders.forEach((header, i) => {
      const label = fitText(header, fontBold, 8, colWidths[i] - 10);
      page.drawText(label, {
        x: x + 6,
        y: bottom + 7,
        size: 8,
        font: fontBold,
        color: white,
      });
      if (i > 0) {
        page.drawLine({
          start: { x, y: bottom },
          end: { x, y: top },
          thickness: 0.4,
          color: rgb(1, 1, 1),
        });
      }
      x += colWidths[i];
    });
    return bottom;
  };

  let page = pdf.addPage([pageWidth, pageHeight]);
  pages.push(page);
  drawChrome(page);
  let cursor = tableStart;

  const nextPage = () => {
    page = pdf.addPage([pageWidth, pageHeight]);
    pages.push(page);
    drawChrome(page);
    cursor = drawTableHeader(page, tableStart);
  };

  if (safeHeaders.length) cursor = drawTableHeader(page, cursor);

  if (!safeRows.length) {
    const height = 52;
    if (cursor - height < contentBottom) nextPage();
    const bottom = cursor - height;
    page.drawRectangle({
      x: marginX,
      y: bottom,
      width: tableWidth,
      height,
      color: emptyBg,
      borderColor: line,
      borderWidth: 0.6,
    });
    const message = 'No rows in scope for this period.';
    const messageW = font.widthOfTextAtSize(message, 11);
    page.drawText(message, {
      x: marginX + (tableWidth - messageW) / 2,
      y: bottom + 20,
      size: 11,
      font,
      color: muted,
    });
  } else {
    safeRows.forEach((row, index) => {
      const height = 18;
      if (cursor - height < contentBottom) nextPage();
      const top = cursor;
      const bottom = top - height;
      page.drawRectangle({
        x: marginX,
        y: bottom,
        width: tableWidth,
        height,
        color: index % 2 === 0 ? white : alt,
      });
      let x = marginX;
      safeHeaders.forEach((header, i) => {
        const value = fitText(row[header] ?? row[headers[i]] ?? '', font, 8, colWidths[i] - 10);
        page.drawText(value, {
          x: x + 6,
          y: bottom + 5,
          size: 8,
          font,
          color: ink,
        });
        if (i > 0) {
          page.drawLine({
            start: { x, y: bottom },
            end: { x, y: top },
            thickness: 0.3,
            color: line,
          });
        }
        x += colWidths[i];
      });
      page.drawLine({
        start: { x: marginX, y: bottom },
        end: { x: marginX + tableWidth, y: bottom },
        thickness: 0.3,
        color: line,
      });
      cursor = bottom;
    });
  }

  pages.forEach((p, i) => drawFooter(p, i + 1, pages.length));
  return Buffer.from(await pdf.save());
}

function buildXlsx(sheetName, headers, rows) {
  const data = rows.map((row) => {
    const obj = {};
    headers.forEach((h) => {
      obj[h] = row[h] ?? '';
    });
    return obj;
  });
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(data.length ? data : [{}], { header: headers });
  XLSX.utils.book_append_sheet(workbook, worksheet, (sheetName || 'Report').slice(0, 31));
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

function buildCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  rows.forEach((row) => {
    lines.push(headers.map((h) => csvEscape(row[h])).join(','));
  });
  return Buffer.from(lines.join('\r\n'), 'utf8');
}

async function renderFile(format, title, headers, rows) {
  if (format === 'pdf') return buildPdf(title, headers, rows);
  if (format === 'xlsx') return buildXlsx(title, headers, rows);
  return buildCsv(headers, rows);
}

function datasetFromRows(headers, objects) {
  const rows = objects.map((obj) => {
    const row = {};
    headers.forEach((h) => {
      row[h] = obj[h] == null ? '' : obj[h];
    });
    return row;
  });
  return { headers, rows };
}

async function buildCategoryDataset(category, clientOid, vesselScope, periodFrom, periodTo, filters = {}) {
  const vessels = await loadVessels(clientOid, vesselScope);
  const vesselNameById = new Map(vessels.map((v) => [String(v._id), v.name || '']));

  if (category === 'crew') {
    const crew = await loadCrew(clientOid, vesselScope);
    const headers = ['Name', 'Rank', 'Vessel', 'Status', 'Nationality', 'OperationalStatus'];
    const rows = crew
      .filter((c) => crewOnBooksDuringPeriod(c, periodFrom, periodTo))
      .map((c) => ({
        Name: crewNameOf(c),
        Rank: c.rank || '',
        Vessel: vesselNameOf(c.currentVessel) || vesselNameById.get(String(c.currentVessel || '')) || '',
        Status: c.status || c.operationalStatus || c.assignmentStatus || '',
        Nationality: c.nationality || '',
        OperationalStatus: c.operationalStatus || c.assignmentStatus || '',
      }));
    return applyOptionalFilters(datasetFromRows(headers, rows), filters);
  }

  if (category === 'compliance') {
    const [certificates, assignments, restHours] = await Promise.all([
      listClientCertificates(clientOid, {}),
      listAssignments(clientOid, { includeDeployments: true }),
      listRestHours(clientOid),
    ]);
    const headers = ['Source', 'Crew', 'Rank', 'Vessel', 'Item', 'Status', 'Impact'];
    const rows = [];
    certificates.forEach((cert) => {
      const vessel = cert.vessel || '';
      if (vesselScope.length) {
        const match = vessels.some((v) => String(v.name).toLowerCase() === String(vessel).toLowerCase());
        if (vessel && !match) return;
        if (!vessel) return;
      }
      rows.push({
        Source: 'Certificate',
        Crew: cert.crewMember || '',
        Rank: cert.rank || '',
        Vessel: vessel,
        Item: cert.certificateTypeLabel || cert.certificateType || 'Certificate',
        Status: cert.status || '',
        Impact: cert.daysLeft != null && cert.daysLeft < 0 ? 'expired' : cert.status || '',
      });
    });
    assignments.forEach((a) => {
      if (vesselScope.length) {
        const match = vessels.some((v) => String(v.name).toLowerCase() === String(a.vessel || '').toLowerCase());
        if (!match) return;
      }
      rows.push({
        Source: 'Assignment',
        Crew: a.crewMember || a.crewMemberFull || '',
        Rank: a.rank || '',
        Vessel: a.vessel || '',
        Item: 'SEA / Assignment',
        Status: a.status || '',
        Impact: '',
      });
    });
    restHours.forEach((r) => {
      if (vesselScope.length && !inVesselScope(r.vessel, vesselScope) && r.vesselName) {
        const match = vessels.some((v) => String(v.name).toLowerCase() === String(r.vesselName).toLowerCase());
        if (!match) return;
      } else if (vesselScope.length && r.vessel && !inVesselScope(r.vessel, vesselScope)) {
        return;
      }
      rows.push({
        Source: 'RestHours',
        Crew: r.crewName || '',
        Rank: r.rank || '',
        Vessel: r.vesselName || '',
        Item: 'MLC rest hours',
        Status: r.status || '',
        Impact: r.status === 'non_compliant' ? 'critical' : '',
      });
    });
    return applyOptionalFilters(datasetFromRows(headers, rows), filters);
  }

  if (category === 'financial') {
    const contracts = await loadContracts(clientOid, vesselScope, vessels);
    const headers = ['Crew', 'Rank', 'Vessel', 'Contract', 'BasicWage', 'LeavePay', 'Overtime', 'Allotment', 'Total', 'Status'];
    const rows = contracts
      .filter((c) => inPeriod(c.startDate || c.createdAt, periodFrom, periodTo) || !periodFrom)
      .map((c) => {
        const basic = Number(c.basicWage) || 0;
        const leave = Number(c.leavePay) || 0;
        const ot = Number(c.fixedOvertime) || 0;
        const allot = Number(c.allotment) || 0;
        return {
          Crew: c.crewMemberFull || c.crewMember || '',
          Rank: c.rank || '',
          Vessel: c.vessel || '',
          Contract: c.contractId || '',
          BasicWage: basic,
          LeavePay: leave,
          Overtime: ot,
          Allotment: allot,
          Total: basic + leave + ot,
          Status: c.status || '',
        };
      });
    return applyOptionalFilters(datasetFromRows(headers, rows), filters);
  }

  if (category === 'welfare') {
    const crew = await loadCrew(clientOid, vesselScope);
    const headers = ['Crew', 'Rank', 'Vessel', 'Date', 'Category', 'Complaint', 'Fitness'];
    const rows = [];
    crew.forEach((c) => {
      const vessel = vesselNameOf(c.currentVessel) || '';
      const records = Array.isArray(c.medicalRecords) ? c.medicalRecords : [];
      if (!records.length) {
        rows.push({
          Crew: crewNameOf(c),
          Rank: c.rank || '',
          Vessel: vessel,
          Date: '',
          Category: 'none',
          Complaint: '',
          Fitness: '',
        });
        return;
      }
      records.forEach((m) => {
        if (periodFrom && !inPeriod(m.dateTime, periodFrom, periodTo)) return;
        rows.push({
          Crew: crewNameOf(c),
          Rank: c.rank || '',
          Vessel: vessel,
          Date: m.dateTime ? new Date(m.dateTime).toISOString().slice(0, 10) : '',
          Category: m.category || 'medical',
          Complaint: m.complaint || '',
          Fitness: m.fitnessForDuty || '',
        });
      });
    });
    return applyOptionalFilters(datasetFromRows(headers, rows), filters);
  }

  if (category === 'board') {
    const [crew, restHours, contracts] = await Promise.all([
      loadCrew(clientOid, vesselScope),
      listRestHours(clientOid),
      loadContracts(clientOid, vesselScope, vessels),
    ]);
    const restInScope = restHours.filter((r) => {
      if (!vesselScope.length) return true;
      if (r.vessel && inVesselScope(r.vessel, vesselScope)) return true;
      return vessels.some((v) => String(v.name).toLowerCase() === String(r.vesselName || '').toLowerCase());
    });
    const totalCost = contracts.reduce(
      (sum, c) => sum + (Number(c.basicWage) || 0) + (Number(c.leavePay) || 0) + (Number(c.fixedOvertime) || 0),
      0
    );
    const headers = ['Metric', 'Value'];
    const rows = [
      { Metric: 'Vessels', Value: vessels.length },
      { Metric: 'Crew in scope', Value: crew.length },
      { Metric: 'Onboard', Value: crew.filter((c) => c.operationalStatus === 'onboard').length },
      { Metric: 'Rest-hour records', Value: restInScope.length },
      { Metric: 'Rest-hour non-compliance', Value: restInScope.filter((r) => r.status === 'non_compliant').length },
      { Metric: 'Active contracts', Value: contracts.filter((c) => String(c.status).toLowerCase() === 'active').length },
      { Metric: 'Crew cost (basic+leave+OT)', Value: totalCost },
    ];
    return applyOptionalFilters(datasetFromRows(headers, rows), filters);
  }

  // rest_hours
  const restHours = await RestHours.find({
    client: clientOid,
    ...(vesselScope.length ? { vessel: { $in: vesselScope } } : {}),
  })
    .sort({ updatedAt: -1 })
    .lean();

  const extra = (await listRestHours(clientOid)).filter((r) => {
    if (vesselScope.length) {
      if (r.vessel && inVesselScope(r.vessel, vesselScope)) return true;
      return vessels.some((v) => String(v.name).toLowerCase() === String(r.vesselName || '').toLowerCase());
    }
    return true;
  });

  const seen = new Set(restHours.map((r) => String(r._id)));
  const merged = [
    ...restHours.map((r) => ({
      Crew: r.crewName || '',
      Rank: r.rank || '',
      Vessel: r.vesselName || vesselNameById.get(String(r.vessel || '')) || '',
      PeriodStart: r.periodStart ? new Date(r.periodStart).toISOString().slice(0, 10) : '',
      PeriodEnd: r.periodEnd ? new Date(r.periodEnd).toISOString().slice(0, 10) : '',
      HoursWorked: r.hoursWorked ?? '',
      HoursRest: r.hoursRest ?? '',
      Status: r.status || '',
    })),
    ...extra
      .filter((r) => !seen.has(String(r.id)))
      .filter((r) => inPeriod(r.periodEnd || r.periodStart, periodFrom, periodTo) || !periodFrom)
      .map((r) => ({
        Crew: r.crewName || '',
        Rank: r.rank || '',
        Vessel: r.vesselName || '',
        PeriodStart: r.periodStart ? new Date(r.periodStart).toISOString().slice(0, 10) : '',
        PeriodEnd: r.periodEnd ? new Date(r.periodEnd).toISOString().slice(0, 10) : '',
        HoursWorked: r.hoursWorked ?? '',
        HoursRest: r.hoursRest ?? '',
        Status: r.status || '',
      })),
  ];

  const headers = ['Crew', 'Rank', 'Vessel', 'PeriodStart', 'PeriodEnd', 'HoursWorked', 'HoursRest', 'Status'];
  const filtered = merged.filter((row) => {
    if (!periodFrom) return true;
    return inPeriod(row.PeriodEnd || row.PeriodStart, periodFrom, periodTo);
  });
  return applyOptionalFilters(datasetFromRows(headers, filtered), filters);
}

async function buildAnalytics(clientOid, vesselScope, { includeFinancial }) {
  const [crew, vessels, restHours] = await Promise.all([
    loadCrew(clientOid, vesselScope),
    loadVessels(clientOid, vesselScope),
    listRestHours(clientOid),
  ]);
  const contracts = await loadContracts(clientOid, vesselScope, vessels);

  const restInScope = restHours.filter((r) => {
    if (!vesselScope.length) return true;
    if (r.vessel && inVesselScope(r.vessel, vesselScope)) return true;
    return vessels.some((v) => String(v.name).toLowerCase() === String(r.vesselName || '').toLowerCase());
  });

  const onboard = crew.filter((c) => String(c.operationalStatus || '').toLowerCase() === 'onboard').length;
  const restAlerts = restInScope.filter((r) => r.status === 'non_compliant' || r.status === 'warning').length;
  const totalCost = contracts.reduce(
    (sum, c) => sum + (Number(c.basicWage) || 0) + (Number(c.leavePay) || 0) + (Number(c.fixedOvertime) || 0),
    0
  );

  const dashboard = {
    kpis: {
      totalCrew: crew.length,
      onboard,
      vessels: vessels.length,
      restHourAlerts: restAlerts,
      restHourRecords: restInScope.length,
      ...(includeFinancial ? { crewCost: totalCost } : {}),
    },
  };

  const buckets = new Map();
  const bump = (key, field, amount = 1) => {
    if (!key) return;
    if (!buckets.has(key)) {
      buckets.set(key, { month: key, label: monthLabel(key), crew: 0, restHours: 0, cost: 0 });
    }
    buckets.get(key)[field] += amount;
  };
  crew.forEach((c) => bump(monthKey(c.submittedAt || c.createdAt), 'crew'));
  restInScope.forEach((r) => bump(monthKey(r.periodEnd || r.periodStart || r.updatedAt), 'restHours'));
  if (includeFinancial) {
    contracts.forEach((c) => {
      bump(
        monthKey(c.startDate || c.createdAt),
        'cost',
        (Number(c.basicWage) || 0) + (Number(c.leavePay) || 0) + (Number(c.fixedOvertime) || 0)
      );
    });
  }
  const monthlyTrends = [...buckets.values()].sort((a, b) => String(a.month).localeCompare(String(b.month)));

  const crewByVessel = new Map();
  crew.forEach((c) => {
    const vid = c.currentVessel && c.currentVessel._id ? String(c.currentVessel._id) : String(c.currentVessel || '');
    if (!vid) return;
    crewByVessel.set(vid, (crewByVessel.get(vid) || 0) + 1);
  });
  const restByVessel = new Map();
  restInScope.forEach((r) => {
    const vid = r.vessel ? String(r.vessel) : '';
    const name = String(r.vesselName || '').toLowerCase();
    const vessel = vid
      ? vessels.find((v) => String(v._id) === vid)
      : vessels.find((v) => String(v.name || '').toLowerCase() === name);
    if (!vessel) return;
    const id = String(vessel._id);
    const rec = restByVessel.get(id) || { total: 0, alerts: 0 };
    rec.total += 1;
    if (r.status === 'non_compliant' || r.status === 'warning') rec.alerts += 1;
    restByVessel.set(id, rec);
  });
  const costByVessel = new Map();
  if (includeFinancial) {
    contracts.forEach((c) => {
      const name = String(c.vessel || '').toLowerCase();
      const vessel = vessels.find((v) => String(v.name || '').toLowerCase() === name);
      if (!vessel) return;
      const id = String(vessel._id);
      const add = (Number(c.basicWage) || 0) + (Number(c.leavePay) || 0) + (Number(c.fixedOvertime) || 0);
      costByVessel.set(id, (costByVessel.get(id) || 0) + add);
    });
  }

  const vesselPerformance = vessels.map((v) => {
    const id = String(v._id);
    const rest = restByVessel.get(id) || { total: 0, alerts: 0 };
    const row = {
      vesselId: id,
      vesselName: v.name || '',
      flagState: v.flagState || '',
      crewCount: crewByVessel.get(id) || 0,
      restHourRecords: rest.total,
      restHourAlerts: rest.alerts,
      restHourStatus: rest.alerts ? 'attention' : 'ok',
    };
    if (includeFinancial) row.crewCost = costByVessel.get(id) || 0;
    return row;
  });

  return { dashboard, monthlyTrends, vesselPerformance };
}

function viewFromQuery(query = {}) {
  const raw = String(query.section || query.view || '').toLowerCase().replace(/[^a-z]+/g, '');
  if (['dashboard'].includes(raw)) return 'dashboard';
  if (['monthlytrends', 'trends', 'monthly'].includes(raw)) return 'monthly_trends';
  if (['vesselperformance', 'performance', 'vessels'].includes(raw)) return 'vessel_performance';
  if (['builder', 'custom', 'customreportbuilder', 'generate'].includes(raw)) return 'builder';
  if (['quickreports', 'quick'].includes(raw)) return 'quick_reports';
  if (['history', 'reporthistory'].includes(raw) || truthy(query.includeHistory)) return 'history';
  // STEP 29 default: Report List → { ok: true, data: [...] }
  return 'list';
}

function validateGenerateInput(body = {}, role) {
  const categoryRaw = body.category;
  if (categoryRaw == null || categoryRaw === '') {
    throw httpError('category is required', 400);
  }
  const category = normalizeCategory(categoryRaw);
  if (!category) {
    throw httpError(`Invalid category. Supported: ${REPORT_CATEGORIES.join(', ')}`, 400);
  }

  const formatRaw = body.format;
  if (formatRaw == null || formatRaw === '') {
    throw httpError('format is required', 400);
  }
  const format = normalizeFormat(formatRaw);
  if (!format) {
    throw httpError(`Invalid format. Supported: ${REPORT_FORMATS.join(', ')}`, 400);
  }

  const periodFrom = parseDate(body.periodFrom);
  const periodTo = parseDate(body.periodTo);
  if (!periodFrom || !periodTo) {
    throw httpError('periodFrom and periodTo are required', 400);
  }
  if (periodTo.getTime() <= periodFrom.getTime()) {
    throw httpError('invalid period', 400);
  }

  if (!canAccessCategory(role, category)) {
    throw httpError('category not permitted for the role', 403);
  }

  return { category, format, periodFrom, periodTo, filters: extractFilters(body) };
}

async function listGeneratedReports(clientOid, query = {}, scope = {}) {
  const vesselScope = resolveVesselScope(scope, query);
  const includeFinancial = canAccessFinancial(scope.role);
  const histQuery = { client: clientOid };
  if (!includeFinancial) histQuery.category = { $ne: 'financial' };
  const requestedCategory = normalizeCategory(query.category);
  if (requestedCategory) {
    if (requestedCategory === 'financial' && !includeFinancial) {
      return { ok: true, data: [] };
    }
    histQuery.category = requestedCategory;
  }
  const statusRaw = String(query.status || '').trim().toLowerCase();
  if (statusRaw === 'pending') {
    histQuery.status = { $in: ['queued', 'generating'] };
  } else if (statusRaw === 'completed' || statusRaw === 'ready') {
    histQuery.status = 'ready';
  } else if (statusRaw && REPORT_STATUSES.includes(statusRaw)) {
    histQuery.status = statusRaw;
  }
  const search = String(query.reportId || query.search || query.q || '').trim();
  const rows = await Report.find(histQuery).sort({ createdAt: -1 }).limit(200).lean();
  let visible = rows
    .filter((r) => reportVisibleToScope(r, vesselScope))
    .map((r) => serializeReport(r));
  if (search) {
    const needle = search.toLowerCase();
    visible = visible.filter((r) => (
      String(r.reportId).toLowerCase().includes(needle)
      || String(r.category).toLowerCase().includes(needle)
      || String(r.status).toLowerCase().includes(needle)
      || String(r.title || '').toLowerCase().includes(needle)
    ));
  }
  const page = Number(query.page);
  const limit = Number(query.limit);
  if (Number.isFinite(page) && page > 0 && Number.isFinite(limit) && limit > 0) {
    const start = (page - 1) * limit;
    visible = visible.slice(start, start + limit);
  }
  return {
    ok: true,
    data: visible,
    meta: {
      categories: REPORT_CATEGORIES,
      formats: REPORT_FORMATS,
      statuses: REPORT_STATUSES,
      generateEndpoint: 'POST /api/reports/generate',
      pollEndpoint: 'GET /api/reports/:id',
      downloadEndpoint: 'GET /api/reports/:id/download',
    },
  };
}

/**
 * GET /api/reports
 * Default (STEP 29): Report List → { ok: true, data: [...] }
 * Optional (STEP 12): ?section=dashboard|quick-reports|... analytics object
 */
async function getReports(clientId, query = {}, scope = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const view = viewFromQuery(query);
  if (view === 'list') {
    return listGeneratedReports(clientOid, query, scope);
  }

  const vesselScope = resolveVesselScope(scope, query);
  const includeFinancial = canAccessFinancial(scope.role);
  const includeHistory = view === 'history' || truthy(query.includeHistory);

  const analytics = await buildAnalytics(clientOid, vesselScope, { includeFinancial });

  const quickReports = REPORT_CATEGORIES.map((category) => ({
    key: category,
    label: CATEGORY_LABELS[category],
    category,
    restricted: category === 'financial' && !includeFinancial,
  }));

  let history = [];
  if (includeHistory) {
    const histQuery = { client: clientOid };
    if (!includeFinancial) histQuery.category = { $ne: 'financial' };
    const rows = await Report.find(histQuery).sort({ createdAt: -1 }).limit(100).lean();
    history = rows
      .filter((r) => reportVisibleToScope(r, vesselScope))
      .map((r) => serializeReport(r));
  }

  return {
    ok: true,
    data: {
      view,
      sections: [
        'quick_reports',
        'custom_report_builder',
        'report_history',
        'dashboard',
        'monthly_trends',
        'vessel_performance',
      ],
      dashboard: analytics.dashboard,
      monthlyTrends: analytics.monthlyTrends,
      vesselPerformance: analytics.vesselPerformance,
      quickReports,
      builder: {
        categories: REPORT_CATEGORIES,
        formats: REPORT_FORMATS,
        generateEndpoint: 'POST /api/reports/generate',
        pollEndpoint: 'GET /api/reports/:id',
        downloadEndpoint: 'GET /api/reports/:id/download',
      },
      history,
      financialVisible: includeFinancial,
      vesselScoped: vesselScope.length > 0,
    },
    sources: ['report', 'document'],
  };
}

async function listHistory(clientId, query = {}, scope = {}) {
  return getReports(clientId, { ...query, includeHistory: true, section: 'history' }, scope);
}

async function getReportById(clientId, reportId, scope = {}) {
  const clientOid = oid(clientId);
  const id = oid(reportId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!id) throw httpError('Invalid report id', 400);

  const report = await Report.findOne({ _id: id, client: clientOid }).lean();
  if (!report) throw httpError('Report not found', 404);

  const vesselScope = resolveVesselScope(scope, {});
  if (!reportVisibleToScope(report, vesselScope)) {
    throw httpError('Report not found', 404);
  }
  if (report.category === 'financial' && !canAccessFinancial(scope.role)) {
    throw httpError('category not permitted for the role', 403);
  }

  return { ok: true, data: serializeReport(report) };
}

async function getReportDownload(clientId, reportId, scope = {}) {
  const clientOid = oid(clientId);
  const id = oid(reportId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!id) throw httpError('Invalid report id', 400);

  const report = await Report.findOne({ _id: id, client: clientOid }).select('+fileBuffer');
  if (!report) throw httpError('Report not found', 404);

  const vesselScope = resolveVesselScope(scope, {});
  if (!reportVisibleToScope(report, vesselScope)) {
    throw httpError('Report not found', 404);
  }
  if (report.category === 'financial' && !canAccessFinancial(scope.role)) {
    throw httpError('category not permitted for the role', 403);
  }
  if (report.status !== 'ready' || !report.fileBuffer) {
    const err = httpError('Report is not ready for download', 409);
    err.statusCode = 409;
    err.reportStatus = report.status;
    throw err;
  }

  return {
    buffer: report.fileBuffer,
    fileName: report.fileName || `report.${report.format}`,
    fileType: report.fileType || MIME[report.format] || 'application/octet-stream',
    report: serializeReport(report),
  };
}

async function persistGeneratedFile(report, buffer, headers, rows) {
  const fileName = `${(report.title || report.category || 'report').replace(/\s+/g, '-').toLowerCase()}-${report._id}.${report.format}`;
  const fileType = MIME[report.format] || 'application/octet-stream';

  const doc = await Document.create({
    title: report.title || CATEGORY_LABELS[report.category] || 'Report',
    description: `Generated ${report.category} report (${report.format})`,
    category: report.category,
    tags: ['report', report.category, report.format],
    fileName,
    fileUrl: `/api/reports/${report._id}/download`,
    fileType,
    fileSize: buffer.length,
    originalFileSize: buffer.length,
    compression: 'none',
    s3Key: '',
    uploadedByName: report.generatedByName || '',
    source: 'report',
    client: report.client,
    report: report._id,
  });

  report.status = 'ready';
  report.document = doc._id;
  report.fileName = fileName;
  report.fileType = fileType;
  report.fileSize = buffer.length;
  report.fileBuffer = buffer;
  report.headers = headers;
  report.rowCount = rows.length;
  report.preview = rows.slice(0, 20);
  report.readyAt = new Date();
  report.errorMessage = '';
  await report.save();
  publishReport('report:ready', report);
  return report;
}

async function runGeneration(reportId) {
  const report = await Report.findById(reportId).select('+fileBuffer');
  if (!report) return null;
  if (report.status === 'ready') return report;

  report.status = 'generating';
  await report.save();
  publishReport('report:generating', report);

  try {
    if (failNextGeneration) {
      failNextGeneration = false;
      throw new Error('Report generation failed');
    }
    const dataset = await buildCategoryDataset(
      report.category,
      report.client,
      report.vesselScope || [],
      report.periodFrom,
      report.periodTo,
      report.filters || {}
    );
    publishReport('report:progress', report);
    const buffer = await renderFile(report.format, report.title, dataset.headers, dataset.rows);
    return persistGeneratedFile(report, buffer, dataset.headers, dataset.rows);
  } catch (err) {
    report.status = 'failed';
    report.errorMessage = err.message || 'Report generation failed';
    await report.save();
    publishReport('report:failed', report);
    throw err;
  }
}

function scheduleGeneration(reportId) {
  setImmediate(() => {
    runGeneration(reportId).catch((err) => {
      console.error('[reports] generation failed:', err.message);
    });
  });
}

async function waitUntilReady(clientId, reportId, scope = {}, { timeoutMs = 15000, intervalMs = 40 } = {}) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await getReportById(clientId, reportId, scope);
    if (last.data.status === 'ready') return last;
    if (last.data.status === 'failed') {
      throw httpError(last.data.errorMessage || 'Report generation failed', 500);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw httpError(`Report did not become ready within ${timeoutMs}ms (last status: ${last?.data?.status})`, 504);
}

/**
 * POST /api/reports/generate — enqueue async generation.
 * Returns reportId + status queued/generating. File is not returned immediately.
 */
async function generateReport(clientId, body = {}, actor = {}, scope = {}) {
  const clientOid = oid(clientId);
  if (!clientOid) throw httpError('Client context required', 400);

  const clean = stripProtectedFields(body);
  const { category, format, periodFrom, periodTo, filters } = validateGenerateInput(clean, scope.role);
  const vesselScope = resolveVesselScope(scope, filters);
  const actorId = actor.staffId || actor.userId || null;
  const requestKey = buildRequestKey({
    clientId: clientOid,
    category,
    format,
    periodFrom,
    periodTo,
    filters,
    vesselScope,
    actorId,
  });

  const inflight = await Report.findOne({
    client: clientOid,
    requestKey,
    status: { $in: ['queued', 'generating'] },
  }).lean();
  if (inflight) {
    return {
      ok: true,
      duplicate: true,
      data: {
        reportId: String(inflight._id),
        status: inflight.status,
        duplicate: true,
        ...serializeReport(inflight),
      },
    };
  }

  const title = clean.title || CATEGORY_LABELS[category] || 'Report';
  let report;
  try {
    report = await Report.create({
      client: clientOid,
      category,
      format,
      status: 'queued',
      title,
      periodFrom,
      periodTo,
      filters,
      vesselScope,
      requestKey,
      generatedBy: actorId,
      generatedByName: actor.staffName || actor.name || '',
      generatedByRole: scope.role || '',
    });
  } catch (err) {
    if (err && err.code === 11000) {
      const existing = await Report.findOne({
        client: clientOid,
        requestKey,
        status: { $in: ['queued', 'generating'] },
      }).lean();
      if (existing) {
        return {
          ok: true,
          duplicate: true,
          data: {
            reportId: String(existing._id),
            status: existing.status,
            duplicate: true,
            ...serializeReport(existing),
          },
        };
      }
    }
    throw err;
  }

  publishReport('report:queued', report);
  scheduleGeneration(report._id);

  return {
    ok: true,
    data: {
      reportId: String(report._id),
      status: report.status,
      ...serializeReport(report),
    },
  };
}

async function retryReport(clientId, reportId, scope = {}) {
  const clientOid = oid(clientId);
  const id = oid(reportId);
  if (!clientOid) throw httpError('Client context required', 400);
  if (!id) throw httpError('Invalid report id', 400);

  const report = await Report.findOne({ _id: id, client: clientOid });
  if (!report) throw httpError('Report not found', 404);
  const vesselScope = resolveVesselScope(scope, {});
  if (!reportVisibleToScope(report, vesselScope)) throw httpError('Report not found', 404);
  if (report.category === 'financial' && !canAccessFinancial(scope.role)) {
    throw httpError('category not permitted for the role', 403);
  }
  if (report.status !== 'failed') throw httpError('Only a failed report can be retried', 409);

  report.status = 'queued';
  report.errorMessage = '';
  report.document = null;
  await report.save();
  publishReport('report:queued', report);
  scheduleGeneration(report._id);
  return { ok: true, data: serializeReport(report) };
}

module.exports = {
  REPORT_ACCESS_ROLES,
  REPORT_PRIMARY_ROLES,
  FINANCIAL_REPORT_ROLES,
  REPORT_CATEGORIES,
  REPORT_FORMATS,
  REPORT_STATUSES,
  CATEGORY_LABELS,
  roleAllowed,
  canAccessReports,
  canAccessFinancial,
  canAccessCategory,
  normalizeCategory,
  normalizeFormat,
  resolveVesselScope,
  reportVisibleToScope,
  extractFilters,
  validateGenerateInput,
  getReports,
  listHistory,
  getReportById,
  getReportDownload,
  generateReport,
  retryReport,
  armGenerationFailure,
  runGeneration,
  waitUntilReady,
};
