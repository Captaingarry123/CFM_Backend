const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { auth, vesselAuth } = require('../middleware/auth');
const DailyCrewList = require('../models/DailyCrewList');
const Timesheet = require('../models/Timesheet');
const CrewReport = require('../models/CrewReport');
const ProvisionsList = require('../models/ProvisionsList');
const UnlockRequest = require('../models/UnlockRequest');
const EngineLog = require('../models/EngineLog');
const CrewAssignment = require('../models/CrewAssignment');
const Crew = require('../models/Crew');
const Vessel = require('../models/Vessel');
const VesselUser = require('../models/VesselUser');
const VesselLoginSession = require('../models/VesselLoginSession');
const { uploadToS3, deleteFromS3 } = require('../services/s3Service');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const router = express.Router();

// Configure multer for file uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB limit
});

// All routes require vessel authentication
router.use(auth);
router.use(vesselAuth);

// Helper function to get vessel ID from user object
const getVesselId = (user) => {
  if (!user || !user.vessel) return null;
  // Handle different vessel ID formats
  if (user.vessel._id) return user.vessel._id;
  if (user.vessel.id) return user.vessel.id;
  if (typeof user.vessel === 'string') return user.vessel;
  return null;
};

const sameObjectId = (a, b) => String(a || '') === String(b || '');

const parseJsonSafely = (value, fallback = {}) => {
  try {
    if (!value) return fallback;
    if (typeof value === 'object') return value;
    return JSON.parse(value);
  } catch (error) {
    return fallback;
  }
};

const getNextIncidentReference = async (vesselId) => {
  const reports = await CrewReport.find({
    vessel: vesselId,
    reportType: { $in: ['Incident', 'Accident'] }
  })
    .select('incident.detailedIncidentForm.reportReferenceNo accident.detailedIncidentForm.reportReferenceNo')
    .lean();

  let maxNumber = 0;
  for (const report of reports) {
    const ref =
      report?.incident?.detailedIncidentForm?.reportReferenceNo ||
      report?.accident?.detailedIncidentForm?.reportReferenceNo ||
      '';
    const match = String(ref).match(/CDX-RPT-INC-(\d+)/i);
    if (!match) continue;
    const current = Number(match[1]);
    if (!Number.isNaN(current)) {
      maxNumber = Math.max(maxNumber, current);
    }
  }

  return `CDX-RPT-INC-${String(maxNumber + 1).padStart(3, '0')}`;
};

const getNextAppraisalReference = async (vesselId) => {
  const reports = await CrewReport.find({
    vessel: vesselId,
    reportType: 'Appraisal'
  })
    .select('appraisal.detailedAppraisalForm.reportReferenceNo')
    .lean();

  let maxNumber = 0;
  for (const report of reports) {
    const ref = report?.appraisal?.detailedAppraisalForm?.reportReferenceNo || '';
    const match = String(ref).match(/CDX-FRM-APR-(\d+)/i);
    if (!match) continue;
    const current = Number(match[1]);
    if (!Number.isNaN(current)) {
      maxNumber = Math.max(maxNumber, current);
    }
  }

  return `CDX-FRM-APR-${String(maxNumber + 1).padStart(3, '0')}`;
};

const buildDetailedIncidentForm = async (rawForm, vesselId, user) => {
  const nextRef = await getNextIncidentReference(vesselId);
  const parsed = parseJsonSafely(rawForm, {});
  return {
    ...parsed,
    reportReferenceNo: String(parsed.reportReferenceNo || '').trim() || nextRef,
    reportedByName: String(parsed.reportedByName || '').trim() || user?.fullName || 'N/A',
    severityLevel:
      String(parsed.severityLevel || '').trim() || 'MEDIUM — MTC / Minor Damage / Near-Miss',
    crewNamesText: String(parsed.crewNamesText || '').trim() || 'N/A'
  };
};

const buildDetailedAppraisalForm = async (rawForm, vesselId, user) => {
  const nextRef = await getNextAppraisalReference(vesselId);
  const parsed = parseJsonSafely(rawForm, {});
  return {
    ...parsed,
    reportReferenceNo: String(parsed.reportReferenceNo || '').trim() || nextRef,
    appraiserFullName: String(parsed.appraiserFullName || '').trim() || user?.fullName || 'N/A',
    appraiserRole: String(parsed.appraiserRole || '').trim() || 'Master',
    overallPerformanceRating: String(parsed.overallPerformanceRating || '').trim() || '3 — Satisfactory'
  };
};

const getFilesByField = (files, fieldName) =>
  (files || []).filter((file) => file.fieldname === fieldName);

const isImageFile = (file) => String(file?.mimetype || '').toLowerCase().startsWith('image/');

const validateImageFiles = (files, label) => {
  const invalid = (files || []).find((file) => !isImageFile(file));
  if (invalid) {
    return `${label} supports image files only`;
  }
  return null;
};

const splitMultiline = (text = '', maxChars = 95) => {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (!source) return ['N/A'];
  const words = source.split(' ');
  const lines = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars) {
      if (current) lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
};

router.post('/location', async (req, res) => {
  try {
    const { latitude, longitude, place } = req.body || {};
    const lat = Number(latitude);
    const lng = Number(longitude);

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ message: 'Invalid location coordinates' });
    }

    const vesselUser = await VesselUser.findById(req.user._id).populate('vessel', 'name');
    if (!vesselUser || !vesselUser.isActive) {
      return res.status(404).json({ message: 'Vessel user not found' });
    }

    const { recordVesselFix } = require('../services/vesselPositionService');
    const position = await recordVesselFix({
      vesselUserId: req.user._id,
      sessionId: req.sessionId || null,
      latitude: lat,
      longitude: lng,
      place: place != null ? String(place).trim().slice(0, 200) : undefined,
    });

    res.json({
      message: 'Vessel location updated successfully',
      location: position
        ? {
          latitude: position.latitude,
          longitude: position.longitude,
          lastUpdated: position.lastUpdated,
        }
        : { latitude: lat, longitude: lng, lastUpdated: new Date() },
      vessel: {
        id: vesselUser.vessel?._id || vesselUser.vessel,
        name: vesselUser.vessel?.name || 'Vessel'
      }
    });
  } catch (error) {
    console.error('Update vessel location error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

const tryEmbedIncidentImage = async (pdfDoc, file) => {
  if (!file?.buffer || !file?.mimetype) return null;
  const mime = String(file.mimetype).toLowerCase();
  if (mime.includes('png')) return pdfDoc.embedPng(file.buffer);
  if (mime.includes('jpeg') || mime.includes('jpg')) return pdfDoc.embedJpg(file.buffer);
  return null;
};

const generateIncidentAccidentReportPdf = async ({
  reportType,
  detailedForm,
  eventDate,
  mainImageFile,
  injuryImageFiles = [],
  signatureFiles = {}
}) => {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontSemi = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const colors = {
    title: rgb(0.06, 0.18, 0.36),
    heading: rgb(0.12, 0.2, 0.32),
    text: rgb(0.18, 0.2, 0.26),
    subtle: rgb(0.42, 0.47, 0.55),
    border: rgb(0.82, 0.86, 0.92),
    panel: rgb(0.97, 0.985, 1),
    panelAlt: rgb(0.99, 0.995, 1),
    brandBlue: rgb(0.11, 0.47, 0.78),
    brandBlueSoft: rgb(0.9, 0.96, 1)
  };

  const toText = (value) => {
    if (value === null || value === undefined) return 'N/A';
    const text = String(value).trim();
    return text || 'N/A';
  };

  const formatDate = (value) => {
    if (!value) return 'N/A';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return toText(value);
    return parsed.toLocaleString('en-GB', { hour12: false });
  };

  const truncateText = (value, maxChars = 38) => {
    const text = toText(value);
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars - 1)}...`;
  };
  const asListText = (value) =>
    Array.isArray(value) ? value.filter(Boolean).join(', ') : toText(value);

  const tryLoadHeaderLogo = async () => {
    const candidatePaths = [
      process.env.CREWDEX_PDF_LOGO_PATH,
      path.resolve(
        'C:\\Users\\siddh\\.cursor\\projects\\c-Users-siddh-OneDrive-Desktop-CMF\\assets\\c__Users_siddh_AppData_Roaming_Cursor_User_workspaceStorage_b70859d2d009ed423a1b3d2b05aaf76a_images_image-29ee206b-7ce7-4ab3-b5e8-1b998884e4a9.png'
      ),
      path.resolve(
        'C:\\Users\\siddh\\.cursor\\projects\\c-Users-siddh-OneDrive-Desktop-CMF\\assets\\c__Users_siddh_AppData_Roaming_Cursor_User_workspaceStorage_b70859d2d009ed423a1b3d2b05aaf76a_images_image-d8ef5712-6b01-4e6e-a912-acf56f9831cf.png'
      ),
      path.resolve(
        __dirname,
        '../../.cursor/projects/c-Users-siddh-OneDrive-Desktop-CMF/assets/c__Users_siddh_AppData_Roaming_Cursor_User_workspaceStorage_b70859d2d009ed423a1b3d2b05aaf76a_images_image-d8ef5712-6b01-4e6e-a912-acf56f9831cf.png'
      ),
      path.resolve(__dirname, '../assets/crewdex-logo.png')
    ].filter(Boolean);

    for (const logoPath of candidatePaths) {
      try {
        const data = await fs.promises.readFile(logoPath);
        const ext = path.extname(logoPath).toLowerCase();
        if (ext === '.png') return pdfDoc.embedPng(data);
        if (ext === '.jpg' || ext === '.jpeg') return pdfDoc.embedJpg(data);
      } catch (error) {
        // Try next path
      }
    }
    return null;
  };

  const drawWrappedText = ({
    page,
    text,
    x,
    y,
    maxChars,
    maxLines,
    lineHeight = 11,
    size = 9,
    color = colors.text,
    font = fontRegular
  }) => {
    const lines = splitMultiline(text, maxChars);
    const effectiveLines =
      typeof maxLines === 'number' && maxLines > 0 ? lines.slice(0, maxLines) : lines;
    let cursorY = y;
    for (const line of effectiveLines) {
      page.drawText(line, { x, y: cursorY, size, font, color });
      cursorY -= lineHeight;
    }
    if (typeof maxLines === 'number' && maxLines > 0 && lines.length > maxLines) {
      page.drawText('...', { x, y: cursorY + 1, size, font, color });
      cursorY -= lineHeight;
    }
    return cursorY;
  };

  const logoImage = await tryLoadHeaderLogo();

  const drawPageHeader = (page, sectionTitle) => {
    const { width, height } = page.getSize();
    page.drawRectangle({
      x: 18,
      y: 18,
      width: width - 36,
      height: height - 36,
      color: rgb(1, 1, 1),
      borderColor: colors.border,
      borderWidth: 1
    });
    page.drawRectangle({
      x: 0,
      y: height - 104,
      width,
      height: 104,
      color: rgb(0.94, 0.97, 1)
    });
    page.drawRectangle({
      x: 0,
      y: height - 6,
      width,
      height: 6,
      color: colors.brandBlue
    });
    page.drawRectangle({
      x: 0,
      y: height - 104,
      width: 7,
      height: 104,
      color: colors.brandBlue
    });

    page.drawText('VESSEL ONBOARD INCIDENT & ACCIDENT REPORT', {
      x: 36,
      y: height - 38,
      size: 14,
      font: fontBold,
      color: colors.title
    });
    const headerMeta = `Ref: ${toText(detailedForm.reportReferenceNo)}  |  Type: ${reportType}  |  Generated: ${formatDate(
      new Date()
    )}`;
    page.drawText(headerMeta, {
      x: 36,
      y: height - 58,
      size: 9,
      font: fontRegular,
      color: colors.subtle
    });
    page.drawText(sectionTitle, {
      x: 36,
      y: height - 80,
      size: 10,
      font: fontSemi,
      color: colors.heading
    });
    page.drawRectangle({
      x: 138,
      y: height - 99,
      width: 86,
      height: 12,
      color: colors.brandBlueSoft,
      borderColor: colors.border,
      borderWidth: 0.6
    });
    page.drawText(`${reportType}`.toUpperCase(), {
      x: 160,
      y: height - 95,
      size: 7.2,
      font: fontSemi,
      color: colors.brandBlue
    });
    page.drawRectangle({
      x: 230,
      y: height - 99,
      width: 176,
      height: 12,
      color: colors.brandBlueSoft,
      borderColor: colors.border,
      borderWidth: 0.6
    });
    page.drawText(`Severity: ${truncateText(detailedForm.severityLevel, 26)}`, {
      x: 236,
      y: height - 95,
      size: 7.2,
      font: fontSemi,
      color: colors.brandBlue
    });
    page.drawRectangle({
      x: 36,
      y: height - 99,
      width: 92,
      height: 12,
      color: colors.brandBlueSoft,
      borderColor: colors.border,
      borderWidth: 0.6
    });
    page.drawText('CONFIDENTIAL', {
      x: 48,
      y: height - 95,
      size: 7.5,
      font: fontSemi,
      color: colors.brandBlue
    });
    page.drawLine({
      start: { x: 36, y: height - 106 },
      end: { x: width - 36, y: height - 106 },
      thickness: 1,
      color: colors.border
    });

    if (logoImage) {
      const dim = logoImage.scale(1);
      const maxWidth = 118;
      const maxHeight = 72;
      const scale = Math.min(maxWidth / dim.width, maxHeight / dim.height);
      const drawWidth = dim.width * scale;
      const drawHeight = dim.height * scale;
      page.drawImage(logoImage, {
        x: width - drawWidth - 30,
        y: height - drawHeight - 18,
        width: drawWidth,
        height: drawHeight
      });
      const markScale = Math.min(260 / dim.width, 180 / dim.height);
      page.drawImage(logoImage, {
        x: (width - dim.width * markScale) / 2,
        y: (height - dim.height * markScale) / 2 - 40,
        width: dim.width * markScale,
        height: dim.height * markScale,
        opacity: 0.05
      });
    }
  };

  const drawSectionTitle = (page, y, title) => {
    page.drawRectangle({
      x: 36,
      y: y - 22,
      width: 523,
      height: 26,
      color: colors.panel,
      borderColor: colors.border,
      borderWidth: 1
    });
    page.drawText(title, {
      x: 44,
      y: y - 11,
      size: 10,
      font: fontSemi,
      color: colors.heading
    });
    page.drawRectangle({
      x: 36,
      y: y - 22,
      width: 4,
      height: 26,
      color: colors.brandBlue
    });
    return y - 36;
  };

  const addInfoPage = (sectionTitle, twoColumnFields, longFields) => {
    let page = pdfDoc.addPage([595, 842]);
    let pageNumber = 1;
    drawPageHeader(page, sectionTitle);
    let y = 714;

    const startNewInfoPage = () => {
      pageNumber += 1;
      page = pdfDoc.addPage([595, 842]);
      drawPageHeader(page, `${sectionTitle} (Continued ${pageNumber})`);
      y = 714;
    };

    y = drawSectionTitle(page, y, 'Part A & B - Basic Details and Classification');

    for (let i = 0; i < twoColumnFields.length; i += 2) {
      if (y < 124) {
        startNewInfoPage();
        y = drawSectionTitle(page, y, 'Part A & B - Basic Details and Classification (Continued)');
      }

      const left = twoColumnFields[i];
      const right = twoColumnFields[i + 1];

      const rowY = y - 4;
      page.drawRectangle({
        x: 36,
        y: rowY - 12,
        width: 523,
        height: 24,
        color: i % 4 === 0 ? colors.panelAlt : rgb(1, 1, 1),
        borderColor: colors.border,
        borderWidth: 0.4
      });
      const leftLabel = `${left[0]}:`;
      const leftLabelX = 44;
      const leftLabelWidth = fontSemi.widthOfTextAtSize(leftLabel, 8.7);
      const leftValueX = Math.min(228, leftLabelX + leftLabelWidth + 10);
      page.drawText(leftLabel, { x: leftLabelX, y: rowY, size: 8.7, font: fontSemi, color: colors.heading });
      drawWrappedText({
        page,
        text: toText(left[1]),
        x: leftValueX,
        y: rowY,
        maxChars: leftValueX > 196 ? 22 : 30,
        size: 8.7,
        lineHeight: 10
      });

      if (right) {
        const rightLabel = `${right[0]}:`;
        const rightLabelX = 312;
        const rightLabelWidth = fontSemi.widthOfTextAtSize(rightLabel, 8.7);
        const rightValueX = Math.min(448, rightLabelX + rightLabelWidth + 10);
        page.drawText(rightLabel, { x: rightLabelX, y: rowY, size: 8.7, font: fontSemi, color: colors.heading });
        drawWrappedText({
          page,
          text: toText(right[1]),
          x: rightValueX,
          y: rowY,
          maxChars: rightValueX > 438 ? 18 : 22,
          size: 8.7,
          lineHeight: 10
        });
      }
      y -= 24;
    }

    y -= 12;
    for (const field of longFields) {
      const narrativeText = toText(field[1]);
      const narrativeLines = splitMultiline(narrativeText, 95);
      const renderedLineCount = Math.max(1, Math.min(narrativeLines.length, 4));
      const contentHeight = Math.max(32, renderedLineCount * 13 + 12);
      const requiredHeight = 36 + contentHeight + 14;

      if (y - requiredHeight < 74) {
        startNewInfoPage();
      }
      y = drawSectionTitle(page, y, field[0]);
      page.drawRectangle({
        x: 36,
        y: y - contentHeight,
        width: 523,
        height: contentHeight,
        color: rgb(1, 1, 1),
        borderColor: colors.border,
        borderWidth: 0.6
      });
      y = drawWrappedText({
        page,
        text: narrativeText,
        x: 46,
        y: y - 12,
        maxChars: 95,
        maxLines: 4,
        lineHeight: 13,
        size: 9.2
      });
      y -= 12;
    }
  };

  const addImagePage = async (title, file, subtitle = '') => {
    const embedded = await tryEmbedIncidentImage(pdfDoc, file);
    const page = pdfDoc.addPage([595, 842]);
    drawPageHeader(page, 'Part J - Photographs & Evidence');
    const { width, height } = page.getSize();

    page.drawText(title, {
      x: 40,
      y: height - 128,
      size: 12.5,
      font: fontSemi,
      color: colors.heading
    });
    if (subtitle) {
      page.drawText(subtitle, {
        x: 40,
        y: height - 145,
        size: 8.5,
        font: fontRegular,
        color: colors.subtle
      });
    }

    if (!embedded) {
      page.drawText('Image preview not available for this format.', {
        x: 40,
        y: height - 164,
        size: 10,
        font: fontRegular,
        color: rgb(0.5, 0.1, 0.1)
      });
      return;
    }

    const maxWidth = width - 80;
    const maxHeight = height - 250;
    const dim = embedded.scale(1);
    const scale = Math.min(maxWidth / dim.width, maxHeight / dim.height);
    const drawWidth = dim.width * scale;
    const drawHeight = dim.height * scale;
    page.drawRectangle({
      x: 36,
      y: 64,
      width: width - 72,
      height: height - 232,
      color: rgb(1, 1, 1),
      borderColor: colors.border,
      borderWidth: 1
    });
    page.drawImage(embedded, {
      x: (width - drawWidth) / 2,
      y: 90 + (height - 250 - drawHeight) / 2,
      width: drawWidth,
      height: drawHeight
    });
  };

  const addInjuryGalleryPages = async (files) => {
    const filtered = (files || []).filter(Boolean);
    if (!filtered.length) {
      return;
    }
    const perPage = 6;
    for (let start = 0; start < filtered.length; start += perPage) {
      const current = filtered.slice(start, start + perPage);
      const page = pdfDoc.addPage([595, 842]);
      drawPageHeader(page, 'Part J - Injury Image Gallery');
      const { width } = page.getSize();
      page.drawText(
        `Injury Images ${start + 1} - ${start + current.length} of ${filtered.length}`,
        {
          x: 40,
          y: 698,
          size: 9,
          font: fontRegular,
          color: colors.subtle
        }
      );

      const columns = 2;
      const cellWidth = 248;
      const cellHeight = 178;
      const gapX = 16;
      const gapY = 16;
      let index = 0;
      for (let row = 0; row < 3; row += 1) {
        for (let col = 0; col < columns; col += 1) {
          if (index >= current.length) break;
          const imageFile = current[index];
          const x = 40 + col * (cellWidth + gapX);
          const topY = 672 - row * (cellHeight + gapY);
          page.drawRectangle({
            x,
            y: topY - cellHeight,
            width: cellWidth,
            height: cellHeight,
            color: rgb(1, 1, 1),
            borderColor: colors.border,
            borderWidth: 0.9
          });
          page.drawText(`Image ${start + index + 1}`, {
            x: x + 8,
            y: topY - 16,
            size: 8.5,
            font: fontSemi,
            color: colors.heading
          });
          page.drawText(truncateText(imageFile?.originalname || ''), {
            x: x + 8,
            y: topY - 28,
            size: 7,
            font: fontRegular,
            color: colors.subtle
          });

          const embedded = await tryEmbedIncidentImage(pdfDoc, imageFile);
          if (embedded) {
            const dim = embedded.scale(1);
            const maxW = cellWidth - 16;
            const maxH = cellHeight - 34;
            const scale = Math.min(maxW / dim.width, maxH / dim.height);
            const drawW = dim.width * scale;
            const drawH = dim.height * scale;
            page.drawImage(embedded, {
              x: x + (cellWidth - drawW) / 2,
              y: topY - cellHeight + 8 + (maxH - drawH) / 2,
              width: drawW,
              height: drawH
            });
          } else {
            page.drawText('Preview unavailable', {
              x: x + 8,
              y: topY - 42,
              size: 8,
              font: fontRegular,
              color: colors.subtle
            });
          }
          index += 1;
        }
      }
      page.drawLine({
        start: { x: 40, y: 70 },
        end: { x: width - 40, y: 70 },
        thickness: 0.8,
        color: colors.border
      });
      page.drawText('Injury gallery generated from uploaded incident image files.', {
        x: 40,
        y: 56,
        size: 8,
        font: fontRegular,
        color: colors.subtle
      });
    }
  };

  const addSignaturePage = async () => {
    const page = pdfDoc.addPage([595, 842]);
    drawPageHeader(page, 'Part L - Signature & Date Uploads');

    const entries = [
      [
        'Person Reporting',
        signatureFiles.personReportingSignature,
        detailedForm.personReportingName,
        detailedForm.personReportingDate
      ],
      ['Master', signatureFiles.masterSignature, detailedForm.masterName, detailedForm.masterSignDate],
      ['DPA', signatureFiles.dpaSignature, detailedForm.dpaName, detailedForm.dpaSignDate]
    ];

    const cardWidth = 165;
    let x = 36;
    for (const [label, file, name, date] of entries) {
      const yTop = 700;
      page.drawRectangle({
        x,
        y: yTop - 190,
        width: cardWidth,
        height: 190,
        color: rgb(1, 1, 1),
        borderColor: colors.border,
        borderWidth: 1
      });
      page.drawRectangle({
        x,
        y: yTop - 24,
        width: cardWidth,
        height: 24,
        color: colors.panelAlt,
        borderColor: colors.border,
        borderWidth: 0.8
      });
      page.drawText(label, { x: x + 8, y: yTop - 18, size: 9, font: fontBold, color: colors.heading });
      page.drawText(`Name: ${toText(name)}`, {
        x: x + 8,
        y: yTop - 34,
        size: 8,
        font: fontRegular,
        color: colors.text
      });
      page.drawText(`Date: ${toText(date)}`, {
        x: x + 8,
        y: yTop - 48,
        size: 8,
        font: fontRegular,
        color: colors.text
      });

      const embedded = await tryEmbedIncidentImage(pdfDoc, file);
      if (embedded) {
        const dim = embedded.scale(1);
        const maxW = cardWidth - 20;
        const maxH = 105;
        const scale = Math.min(maxW / dim.width, maxH / dim.height);
        const drawW = dim.width * scale;
        const drawH = dim.height * scale;
        page.drawImage(embedded, {
          x: x + (cardWidth - drawW) / 2,
          y: yTop - 178,
          width: drawW,
          height: drawH
        });
      } else {
        page.drawText('Signature image not uploaded', {
          x: x + 8,
          y: yTop - 94,
          size: 8,
          font: fontRegular,
          color: colors.subtle
        });
      }
      x += 177;
    }

    page.drawText(
      'CREWDEX - ETHICAL | COMPLIANT | MODERN. Confidential report. Retain original on board for minimum 5 years.',
      {
        x: 36,
        y: 72,
        size: 8,
        font: fontRegular,
        color: colors.subtle
      }
    );
  };

  const sectionOneFields = [
    ['Report Reference No', detailedForm.reportReferenceNo],
    ['Date & Time of Report', formatDate(detailedForm.dateTimeOfReport)],
    ['Reported By', detailedForm.reportedByName],
    ['Rank / Position', detailedForm.reportedByRank],
    ['Date & Time of Incident', formatDate(detailedForm.incidentDateTime || eventDate)],
    ['Location on Vessel', detailedForm.locationOnVessel],
    ['Vessel Name', detailedForm.vesselName],
    ['IMO Number', detailedForm.imoNumber],
    ['Flag State', detailedForm.flagState],
    ['Position at Incident', detailedForm.positionAtIncident],
    ['Port / Sea Area', detailedForm.portSeaArea],
    ['Weather Conditions', detailedForm.weatherConditions],
    ['Sea State', detailedForm.seaState],
    ['Visibility', detailedForm.visibility],
    ['Vessel Speed', detailedForm.vesselSpeed],
    ['Vessel Activity', detailedForm.vesselActivity],
    ['Type of Incident', asListText(detailedForm.incidentTypes)],
    ['Incident Type - Other', detailedForm.incidentTypeOther],
    ['Severity Level', detailedForm.severityLevel],
    ['Notifications Required', asListText(detailedForm.notifications)],
    ['Crew Involved / Affected Crew', detailedForm.crewNamesText]
  ];

  const sectionOneNarratives = [
    ['Part C - Persons Involved Table', detailedForm.personsInvolvedTable],
    ['Part D - Nature of Injury', `${asListText(detailedForm.injuryNature)} | Other: ${toText(detailedForm.injuryNatureOther)}`],
    ['Part D - Body Part Affected', `${asListText(detailedForm.bodyPartAffected)} | Other: ${toText(detailedForm.bodyPartOther)}`],
    ['Part D - Treatment Provided', asListText(detailedForm.treatmentProvided)],
    ['Part D - Medic / Doctor Name', detailedForm.medicDoctorName],
    ['Part D - Hospital / Medical Facility', detailedForm.hospitalMedicalFacility],
    ['Part D - Return to Work Expected', detailedForm.returnToWorkExpected],
    ['Part D - Fit to Continue Duties', detailedForm.fitToContinueDuties],
    ['Part E - Detailed Description', detailedForm.detailedDescription],
    ['Part F - Unsafe Acts Checklist', asListText(detailedForm.unsafeActsChecklist)],
    ['Part F - Unsafe Acts', detailedForm.unsafeActs],
    ['Part F - Unsafe Conditions Checklist', asListText(detailedForm.unsafeConditionsChecklist)],
    ['Part F - Unsafe Conditions', detailedForm.unsafeConditions],
    ['Part G - Root Cause', detailedForm.rootCause],
    ['Part G - Contributing Factors', detailedForm.contributingFactors]
  ];

  const sectionTwoFields = [
    ['Why 1', detailedForm.why1],
    ['Why 2', detailedForm.why2],
    ['Why 3', detailedForm.why3],
    ['Why 4', detailedForm.why4],
    ['Why 5', detailedForm.why5],
    ['Master Assessment', detailedForm.mastersAssessment],
    ['Investigation Complete', detailedForm.investigationComplete],
    ['Report Submitted to DPA', detailedForm.reportSubmittedToDpa],
    ['Flag State Report Ref', detailedForm.flagStateReportReference],
    ['P&I Club Reference', detailedForm.piClubReference],
    ['DPA Submission Reason (if No)', detailedForm.reportSubmittedToDpaReason],
    ['Photographs Taken', detailedForm.photographsTaken],
    ['Number of Photographs', detailedForm.numberOfPhotographs],
    ['Video Footage Available', detailedForm.videoFootageAvailable],
    ['Stored Location / Reference', detailedForm.storedLocationReference],
    ['Physical Evidence Collected', detailedForm.physicalEvidenceCollected],
    ['Evidence Stored / Secured By', detailedForm.evidenceStoredBy]
  ];

  const sectionTwoNarratives = [
    ['Part H - Corrective & Preventive Actions Table', detailedForm.correctiveActionsTable],
    ['Part H - Corrective & Preventive Actions', detailedForm.correctiveActions],
    ['Part I - Witness Statements Table', detailedForm.witnessStatementsTable],
    ['Part I - Witness Statements', detailedForm.witnessStatements],
    ['Part J - Other Documentation Attached', detailedForm.otherDocumentationAttached],
    ['Part J - Evidence Summary', detailedForm.evidenceSummary],
    ['Part K - Notification Log Table', detailedForm.notificationLogTable],
    ['Part K - Notification Log', detailedForm.notificationLog],
    ['Part L - Master Summary / Comments', detailedForm.mastersSummary],
    ['Lessons Learned', detailedForm.lessonsLearned],
    ['Immediate Actions Taken', detailedForm.immediateActionsTaken]
  ];

  addInfoPage('Form Narrative - Page 1', sectionOneFields, sectionOneNarratives);
  addInfoPage('Form Narrative - Page 2', sectionTwoFields, sectionTwoNarratives);
  await addImagePage('Core Submission Image', mainImageFile, 'Primary incident/accident image');
  await addInjuryGalleryPages(injuryImageFiles);
  await addSignaturePage();

  const pages = pdfDoc.getPages();
  const totalPages = pages.length;
  pages.forEach((page, idx) => {
    const { width } = page.getSize();
    page.drawLine({
      start: { x: 36, y: 44 },
      end: { x: width - 36, y: 44 },
      thickness: 0.7,
      color: colors.border
    });
    page.drawText(`Ref: ${toText(detailedForm.reportReferenceNo)}`, {
      x: 36,
      y: 30,
      size: 8,
      font: fontRegular,
      color: colors.subtle
    });
    page.drawText(`Page ${idx + 1} of ${totalPages}`, {
      x: width - 110,
      y: 30,
      size: 8,
      font: fontSemi,
      color: colors.subtle
    });
  });

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
};

const generateAppraisalReportPdf = async ({
  detailedForm,
  appraisalDate,
  remarks,
  signatureFiles = {}
}) => {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const colors = {
    title: rgb(0.06, 0.18, 0.36),
    heading: rgb(0.12, 0.2, 0.32),
    text: rgb(0.18, 0.2, 0.26),
    subtle: rgb(0.42, 0.47, 0.55),
    border: rgb(0.82, 0.86, 0.92),
    panel: rgb(0.97, 0.985, 1),
    brandBlue: rgb(0.11, 0.47, 0.78)
  };

  const toText = (value) => {
    if (value === null || value === undefined) return 'N/A';
    const text = String(value).trim();
    return text || 'N/A';
  };
  const formatDate = (value) => {
    if (!value) return 'N/A';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return toText(value);
    return parsed.toLocaleString('en-GB', { hour12: false });
  };

  const tryLoadLogo = async () => {
    const candidatePaths = [
      process.env.CREWDEX_PDF_LOGO_PATH,
      path.resolve(
        'C:\\Users\\siddh\\.cursor\\projects\\c-Users-siddh-OneDrive-Desktop-CMF\\assets\\c__Users_siddh_AppData_Roaming_Cursor_User_workspaceStorage_b70859d2d009ed423a1b3d2b05aaf76a_images_image-29ee206b-7ce7-4ab3-b5e8-1b998884e4a9.png'
      ),
      path.resolve(
        'C:\\Users\\siddh\\.cursor\\projects\\c-Users-siddh-OneDrive-Desktop-CMF\\assets\\c__Users_siddh_AppData_Roaming_Cursor_User_workspaceStorage_b70859d2d009ed423a1b3d2b05aaf76a_images_image-d8ef5712-6b01-4e6e-a912-acf56f9831cf.png'
      ),
      path.resolve(__dirname, '../assets/crewdex-logo.png')
    ].filter(Boolean);
    for (const logoPath of candidatePaths) {
      try {
        const data = await fs.promises.readFile(logoPath);
        const ext = path.extname(logoPath).toLowerCase();
        if (ext === '.png') return pdfDoc.embedPng(data);
        if (ext === '.jpg' || ext === '.jpeg') return pdfDoc.embedJpg(data);
      } catch (error) {
        // try next
      }
    }
    return null;
  };

  const drawWrapped = (page, text, x, y, maxChars, lineHeight = 12) => {
    const lines = splitMultiline(text, maxChars);
    let cursor = y;
    lines.slice(0, 4).forEach((line) => {
      page.drawText(line, { x, y: cursor, size: 9, font: fontRegular, color: colors.text });
      cursor -= lineHeight;
    });
    return cursor;
  };

  const logo = await tryLoadLogo();
  const pageSize = [595, 842];
  const pageWidth = 595;
  let pageIndex = 1;
  let page = pdfDoc.addPage(pageSize);

  const drawAppraisalHeader = (targetPage, sectionTitle) => {
    const { width, height } = targetPage.getSize();
    targetPage.drawRectangle({
      x: 18,
      y: 18,
      width: width - 36,
      height: height - 36,
      color: rgb(1, 1, 1),
      borderColor: colors.border,
      borderWidth: 1
    });
    targetPage.drawRectangle({ x: 0, y: height - 104, width, height: 104, color: rgb(0.94, 0.97, 1) });
    targetPage.drawRectangle({ x: 0, y: height - 6, width, height: 6, color: colors.brandBlue });
    targetPage.drawText('RATED CREW PERFORMANCE APPRAISAL REPORT', {
      x: 36,
      y: height - 38,
      size: 14,
      font: fontBold,
      color: colors.title
    });
    targetPage.drawText(
      `Ref: ${toText(detailedForm.reportReferenceNo)}  |  Type: Appraisal  |  Generated: ${formatDate(
        new Date()
      )}`,
      {
        x: 36,
        y: height - 58,
        size: 9,
        font: fontRegular,
        color: colors.subtle
      }
    );
    targetPage.drawText(sectionTitle, {
      x: 36,
      y: height - 80,
      size: 10,
      font: fontBold,
      color: colors.heading
    });
    if (logo) {
      const dim = logo.scale(1);
      const scale = Math.min(110 / dim.width, 66 / dim.height);
      targetPage.drawImage(logo, {
        x: width - dim.width * scale - 30,
        y: height - dim.height * scale - 18,
        width: dim.width * scale,
        height: dim.height * scale
      });
    }
  };

  drawAppraisalHeader(page, 'Form Narrative - Appraisal');

  const rows = [
    ['Report Reference No', detailedForm.reportReferenceNo],
    ['Appraiser Role', detailedForm.appraiserRole],
    ['Crew Full Name', detailedForm.crewFullName],
    ['Crew Rank / Rating', detailedForm.crewRankRating],
    ['Nationality', detailedForm.crewNationality],
    ['Date of Birth', formatDate(detailedForm.crewDateOfBirth)],
    ['Passport No', detailedForm.crewPassportNo],
    ['CDC No', detailedForm.crewCdcNo],
    ['Vessel Name', detailedForm.appraisalVesselName],
    ['Flag State', detailedForm.appraisalFlagState],
    ['Sign On Date', detailedForm.signOnDate],
    ['Sign Off Date', detailedForm.signOffDate],
    ['Contract Duration', detailedForm.contractDuration],
    ['Appraisal Date', formatDate(appraisalDate || detailedForm.appraisalDate)],
    ['Appraiser Full Name', detailedForm.appraiserFullName],
    ['Appraiser Rank', detailedForm.appraiserRankDesignation],
    ['Appraiser Vessel', detailedForm.appraiserVessel],
    ['Date of Appraisal', formatDate(detailedForm.dateOfAppraisal)],
    ['Overall Rating', detailedForm.overallPerformanceRating],
    ['Recommendation', detailedForm.recommendation]
  ];

  let y = 706;
  const drawSectionHeader = (title) => {
    page.drawRectangle({
      x: 36,
      y: y - 20,
      width: 523,
      height: 24,
      color: colors.panel,
      borderColor: colors.border,
      borderWidth: 1
    });
    page.drawText(title, {
      x: 44,
      y: y - 7,
      size: 10,
      font: fontBold,
      color: colors.heading
    });
    y -= 34;
  };

  drawSectionHeader('Section A to D - Appraisal Details');

  rows.forEach((row, idx) => {
    if (y < 90) {
      pageIndex += 1;
      page = pdfDoc.addPage(pageSize);
      drawAppraisalHeader(page, `Form Narrative - Appraisal (Cont. ${pageIndex})`);
      y = 706;
      drawSectionHeader('Section A to D - Appraisal Details (Continued)');
    }

    const rowY = y - 2;
    page.drawRectangle({
      x: 36,
      y: rowY - 11,
      width: 523,
      height: 22,
      color: idx % 2 === 0 ? rgb(1, 1, 1) : rgb(0.99, 0.995, 1),
      borderColor: colors.border,
      borderWidth: 0.4
    });
    page.drawText(`${row[0]}:`, { x: 44, y: rowY, size: 8.5, font: fontBold, color: colors.heading });
    page.drawText(toText(row[1]), { x: 220, y: rowY, size: 8.5, font: fontRegular, color: colors.text });
    y -= 22;
  });

  const narrativeSections = [
    ['Performance Assessment Details', detailedForm.performanceAssessmentDetails],
    ['General Comments', detailedForm.generalComments],
    ['Appraiser Name & Date', detailedForm.appraiserNameDate],
    ['Crew Acknowledgement Name & Date', detailedForm.crewAcknowledgementNameDate],
    ['MLC HR Review Name & Date', detailedForm.hrReviewNameDate],
    ['Remarks', remarks]
  ];

  y -= 6;
  narrativeSections.forEach(([title, value]) => {
    const lines = splitMultiline(toText(value), 95).slice(0, 9);
    const bodyHeight = Math.max(56, lines.length * 12 + 18);
    const totalBlockHeight = 30 + bodyHeight + 10;
    if (y - totalBlockHeight < 72) {
      pageIndex += 1;
      page = pdfDoc.addPage(pageSize);
      drawAppraisalHeader(page, `Form Narrative - Appraisal (Cont. ${pageIndex})`);
      y = 706;
    }

    page.drawRectangle({
      x: 36,
      y: y - 20,
      width: 523,
      height: 24,
      color: colors.panel,
      borderColor: colors.border,
      borderWidth: 1
    });
    page.drawText(title, { x: 44, y: y - 7, size: 9.5, font: fontBold, color: colors.heading });
    y -= 30;
    page.drawRectangle({
      x: 36,
      y: y - bodyHeight + 2,
      width: 523,
      height: bodyHeight,
      color: rgb(1, 1, 1),
      borderColor: colors.border,
      borderWidth: 0.6
    });
    let lineY = y - 12;
    lines.forEach((line) => {
      page.drawText(line, { x: 46, y: lineY, size: 9, font: fontRegular, color: colors.text });
      lineY -= 12;
    });
    y -= bodyHeight + 10;
  });

  const signPage = pdfDoc.addPage(pageSize);
  const signHeight = signPage.getSize().height;
  signPage.drawRectangle({
    x: 36,
    y: signHeight - 106,
    width: 1,
    height: 1,
    color: rgb(1, 1, 1)
  });
  signPage.drawRectangle({
    x: 18,
    y: 18,
    width: pageWidth - 36,
    height: signHeight - 36,
    color: rgb(1, 1, 1),
    borderColor: colors.border,
    borderWidth: 1
  });
  signPage.drawRectangle({
    x: 0,
    y: signHeight - 104,
    width: pageWidth,
    height: 104,
    color: rgb(0.94, 0.97, 1)
  });
  signPage.drawRectangle({ x: 0, y: signHeight - 6, width: pageWidth, height: 6, color: colors.brandBlue });
  signPage.drawText('Section E - Signatures', {
    x: 36,
    y: signHeight - 56,
    size: 12,
    font: fontBold,
    color: colors.heading
  });

  const entries = [
    ['Appraiser', signatureFiles.appraiserSignatureFile, detailedForm.appraiserNameDate],
    ['Crew Acknowledgement', signatureFiles.crewAcknowledgementSignatureFile, detailedForm.crewAcknowledgementNameDate],
    ['MLC Compliance', signatureFiles.mlcComplianceSignatureFile, detailedForm.hrReviewNameDate]
  ];

  let sx = 36;
  for (const [label, file, nameDate] of entries) {
    signPage.drawRectangle({
      x: sx,
      y: 470,
      width: 165,
      height: 190,
      color: rgb(1, 1, 1),
      borderColor: colors.border,
      borderWidth: 1
    });
    signPage.drawText(label, { x: sx + 8, y: 642, size: 9, font: fontBold, color: colors.heading });
    signPage.drawText(`Name/Date: ${toText(nameDate)}`, {
      x: sx + 8,
      y: 628,
      size: 7.5,
      font: fontRegular,
      color: colors.subtle
    });
    const image = await tryEmbedIncidentImage(pdfDoc, file);
    if (image) {
      const dim = image.scale(1);
      const scale = Math.min((165 - 16) / dim.width, (190 - 44) / dim.height);
      signPage.drawImage(image, {
        x: sx + (165 - dim.width * scale) / 2,
        y: 482,
        width: dim.width * scale,
        height: dim.height * scale
      });
    } else {
      signPage.drawText('No signature uploaded', {
        x: sx + 8,
        y: 560,
        size: 8,
        font: fontRegular,
        color: colors.subtle
      });
    }
    sx += 177;
  }

  const pages = pdfDoc.getPages();
  const totalPages = pages.length;
  pages.forEach((p, idx) => {
    const pageWidth = p.getSize().width;
    p.drawLine({
      start: { x: 36, y: 44 },
      end: { x: pageWidth - 36, y: 44 },
      thickness: 0.7,
      color: colors.border
    });
    p.drawText(`Ref: ${toText(detailedForm.reportReferenceNo)}`, {
      x: 36,
      y: 30,
      size: 8,
      font: fontRegular,
      color: colors.subtle
    });
    p.drawText(`Page ${idx + 1} of ${totalPages}`, {
      x: pageWidth - 110,
      y: 30,
      size: 8,
      font: fontBold,
      color: colors.subtle
    });
  });

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
};

// Debug middleware to log vessel user info
router.use((req, res, next) => {
  const vesselId = getVesselId(req.user);
  console.log('[VESSEL ROUTE DEBUG] User:', {
    userId: req.user?._id || req.user?.id,
    vesselId: vesselId,
    vesselObject: req.user?.vessel,
    vesselIdType: typeof vesselId,
    userType: req.userType
  });
  next();
});

// ==================== OUTBOUND TABS ====================

// 1. Daily Crew List
// Get all saved dates for daily crew list
router.get('/daily-crew-list-dates', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    
    const savedDates = await DailyCrewList.find({ vessel: vesselId })
      .select('date formType isLocked createdAt updatedAt')
      .sort({ date: -1 })
      .lean();
    
    res.json({
      dates: savedDates.map(item => ({
        date: item.date,
        formType: item.formType,
        isLocked: item.isLocked,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt
      }))
    });
  } catch (error) {
    console.error('Get daily crew list dates error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Get daily crew list for a date
router.get('/daily-crew-list/:date', async (req, res) => {
  try {
    const { date } = req.params;
    const vesselId = getVesselId(req.user);

    console.log('[DAILY CREW LIST] Request received:', {
      date,
      vesselId: vesselId,
      vesselIdType: typeof vesselId
    });

    if (!vesselId) {
      console.error('[DAILY CREW LIST] Vessel ID not found');
      return res.status(400).json({ message: 'Vessel ID not found' });
    }

    // Get vessel information for IMO FAL Form 5
    const vessel = await Vessel.findById(vesselId).select('name imo mmsi');
    
    let dailyCrewList = await DailyCrewList.findOne({ 
      vessel: vesselId, 
      date: new Date(date) 
    }).populate('crewList.crew').populate('submittedBy', 'fullName');

    if (!dailyCrewList) {
      console.log('[DAILY CREW LIST] No existing list found, auto-loading from assignments');
      // Auto-load from vessel crew assignment (include both Active and Pending Joining)
      const assignments = await CrewAssignment.find({ 
        vessel: vesselId, 
        status: { $in: ['Active', 'Pending Joining'] }
      }).populate({
        path: 'crew',
        select: 'fullName rank nationality dateOfBirth documents.passport documents.seamanBook'
      });

      console.log('[DAILY CREW LIST] Found assignments:', assignments.length);

      // Helper function to split fullName into family name and given names
      const splitName = (fullName) => {
        if (!fullName) return { familyName: '', givenNames: '' };
        const parts = fullName.trim().split(' ');
        if (parts.length === 1) return { familyName: parts[0], givenNames: '' };
        return { familyName: parts[parts.length - 1], givenNames: parts.slice(0, -1).join(' ') };
      };

      // Helper function to get identity document info
      const getIdentityDocument = (crew) => {
        // Prefer passport, fallback to seaman book
        const passport = crew.documents?.passport;
        const seamanBook = crew.documents?.seamanBook;
        
        if (passport && passport.fileName) {
          return {
            nature: 'Passport',
            number: passport.fileName.split('.')[0] || '', // Extract number from filename if available
            issuingState: crew.nationality || '',
            expiryDate: passport.expiryDate || null
          };
        } else if (seamanBook && seamanBook.fileName) {
          return {
            nature: 'Seaman Book',
            number: seamanBook.fileName.split('.')[0] || '',
            issuingState: crew.nationality || '',
            expiryDate: seamanBook.expiryDate || null
          };
        }
        return {
          nature: '',
          number: '',
          issuingState: '',
          expiryDate: null
        };
      };

      // Return properly formatted data with IMO FAL Form 5 fields
      const crewListData = assignments.map((assignment, index) => {
        const crew = assignment.crew;
        if (!crew) return null;
        
        const { familyName, givenNames } = splitName(crew.fullName);
        const identityDoc = getIdentityDocument(crew);
        
        return {
          crew: {
            _id: crew._id,
            fullName: crew.fullName,
            rank: crew.rank
          },
          sequenceNumber: index + 1,
          familyName: familyName,
          givenNames: givenNames,
          rankOrRating: crew.rank || '',
          nationality: crew.nationality || '',
          dateOfBirth: crew.dateOfBirth || null,
          placeOfBirth: '', // Not in Crew model, will be filled manually
          gender: '', // Not in Crew model, will be filled manually
          identityDocument: identityDoc,
          onboardStatus: 'Onboard',
          workingHours: 0,
          remarks: ''
        };
      }).filter(item => item !== null);

      dailyCrewList = {
        vessel: vesselId,
        date: new Date(date),
        formType: 'Arrival',
        pageNumber: 1,
        vesselInfo: {
          name: vessel?.name || '',
          imoNumber: vessel?.imo || '',
          callSign: vessel?.mmsi || '', // Using MMSI as call sign if available
          voyageNumber: '',
          portOfArrivalDeparture: '',
          dateOfArrivalDeparture: new Date(date),
          flagState: '',
          lastPortOfCall: ''
        },
        crewList: crewListData,
        masterSignOff: { signed: false },
        isLocked: false,
        _id: null
      };
    } else {
      // Ensure crew is populated with full details for IMO FAL Form 5
      if (dailyCrewList.crewList && dailyCrewList.crewList.length > 0) {
        for (let i = 0; i < dailyCrewList.crewList.length; i++) {
          const item = dailyCrewList.crewList[i];
          if (item.crew) {
            let crew;
            if (typeof item.crew === 'object' && item.crew._id) {
              crew = await Crew.findById(item.crew._id).select('fullName rank nationality dateOfBirth documents.passport documents.seamanBook');
            } else if (typeof item.crew === 'string') {
              crew = await Crew.findById(item.crew).select('fullName rank nationality dateOfBirth documents.passport documents.seamanBook');
            }
            
            if (crew) {
              // Populate missing IMO FAL Form 5 fields if not already set
              if (!item.familyName || !item.givenNames) {
                const parts = crew.fullName.trim().split(' ');
                item.familyName = item.familyName || (parts.length > 0 ? parts[parts.length - 1] : '');
                item.givenNames = item.givenNames || (parts.length > 1 ? parts.slice(0, -1).join(' ') : '');
              }
              if (!item.rankOrRating) item.rankOrRating = crew.rank || '';
              if (!item.nationality) item.nationality = crew.nationality || '';
              if (!item.dateOfBirth) item.dateOfBirth = crew.dateOfBirth || null;
              
              // Set identity document if not already set
              if (!item.identityDocument || !item.identityDocument.number) {
                const passport = crew.documents?.passport;
                const seamanBook = crew.documents?.seamanBook;
                if (passport && passport.fileName) {
                  item.identityDocument = {
                    nature: 'Passport',
                    number: passport.fileName.split('.')[0] || '',
                    issuingState: crew.nationality || '',
                    expiryDate: passport.expiryDate || null
                  };
                } else if (seamanBook && seamanBook.fileName) {
                  item.identityDocument = {
                    nature: 'Seaman Book',
                    number: seamanBook.fileName.split('.')[0] || '',
                    issuingState: crew.nationality || '',
                    expiryDate: seamanBook.expiryDate || null
                  };
                }
              }
              
              if (!item.sequenceNumber) item.sequenceNumber = i + 1;
              
              // Update crew reference
              item.crew = {
                _id: crew._id,
                fullName: crew.fullName,
                rank: crew.rank
              };
            }
          }
        }
      }
      
      // Populate vessel info if not set
      if (!dailyCrewList.vesselInfo || !dailyCrewList.vesselInfo.name) {
        dailyCrewList.vesselInfo = {
          name: vessel?.name || '',
          imoNumber: vessel?.imo || '',
          callSign: vessel?.mmsi || '',
          voyageNumber: dailyCrewList.vesselInfo?.voyageNumber || '',
          portOfArrivalDeparture: dailyCrewList.vesselInfo?.portOfArrivalDeparture || '',
          dateOfArrivalDeparture: dailyCrewList.vesselInfo?.dateOfArrivalDeparture || new Date(date),
          flagState: dailyCrewList.vesselInfo?.flagState || '',
          lastPortOfCall: dailyCrewList.vesselInfo?.lastPortOfCall || ''
        };
      }
    }

    console.log('[DAILY CREW LIST] Returning:', JSON.stringify(dailyCrewList, null, 2));
    res.json(dailyCrewList);
  } catch (error) {
    console.error('[DAILY CREW LIST] Error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Submit/Update daily crew list
router.post('/daily-crew-list', async (req, res) => {
  try {
    const { date, crewList, formType, pageNumber, vesselInfo } = req.body;
    const vesselId = getVesselId(req.user);

    // Clean crewList data: convert empty strings to null/undefined for optional enum fields
    const cleanedCrewList = crewList.map(crew => {
      const cleaned = { ...crew };
      
      // Handle crew field: if null/undefined/empty, set to undefined (for manually added members)
      if (!cleaned.crew || cleaned.crew === null || cleaned.crew === '') {
        cleaned.crew = undefined;
      }
      
      // Convert empty gender string to undefined
      if (cleaned.gender === '' || cleaned.gender === null) {
        cleaned.gender = undefined;
      }
      
      // Convert date strings to Date objects or null
      if (cleaned.dateOfBirth) {
        cleaned.dateOfBirth = cleaned.dateOfBirth === '' ? null : new Date(cleaned.dateOfBirth);
      }
      if (cleaned.signingOnDate) {
        cleaned.signingOnDate = cleaned.signingOnDate === '' ? null : new Date(cleaned.signingOnDate);
      }
      if (cleaned.signingOffDate) {
        cleaned.signingOffDate = cleaned.signingOffDate === '' ? null : new Date(cleaned.signingOffDate);
      }
      if (cleaned.identityDocument) {
        if (!cleaned.identityDocument.expiryDate || cleaned.identityDocument.expiryDate === '') {
          cleaned.identityDocument.expiryDate = null;
        } else {
          cleaned.identityDocument.expiryDate = new Date(cleaned.identityDocument.expiryDate);
        }
      }
      return cleaned;
    });

    // Check for existing record for this date (prevent duplicates)
    const dateObj = new Date(date);
    dateObj.setHours(0, 0, 0, 0); // Normalize to start of day
    
    let dailyCrewList = await DailyCrewList.findOne({ 
      vessel: vesselId, 
      date: {
        $gte: new Date(dateObj),
        $lt: new Date(dateObj.getTime() + 24 * 60 * 60 * 1000)
      }
    });

    if (dailyCrewList && dailyCrewList.isLocked) {
      return res.status(400).json({ message: 'This record is locked and cannot be edited' });
    }

    if (dailyCrewList) {
      // Update existing record (prevents duplicates - same vessel + same date = one record)
      dailyCrewList.crewList = cleanedCrewList;
      if (formType) dailyCrewList.formType = formType;
      if (pageNumber) dailyCrewList.pageNumber = pageNumber;
      if (vesselInfo) dailyCrewList.vesselInfo = vesselInfo;
      dailyCrewList.updatedAt = new Date();
    } else {
      // Get vessel info if not provided
      const vessel = await Vessel.findById(vesselId).select('name imo mmsi');
      // Create new record (duplicate prevention: same vessel + same date = one record only)
      dailyCrewList = new DailyCrewList({
        vessel: vesselId,
        date: dateObj,
        formType: formType || 'Arrival',
        pageNumber: pageNumber || 1,
        vesselInfo: vesselInfo || {
          name: vessel?.name || '',
          imoNumber: vessel?.imo || '',
          callSign: vessel?.mmsi || '',
          voyageNumber: '',
          portOfArrivalDeparture: '',
          dateOfArrivalDeparture: new Date(date),
          flagState: '',
          lastPortOfCall: ''
        },
        crewList: cleanedCrewList,
        submittedBy: req.user._id || req.user.id
      });
    }

    await dailyCrewList.save();
    res.json(dailyCrewList);
  } catch (error) {
    console.error('Submit daily crew list error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Master sign-off
router.post('/daily-crew-list/:date/sign-off', async (req, res) => {
  try {
    const { date } = req.params;
    const vesselId = getVesselId(req.user);

    let dailyCrewList = await DailyCrewList.findOne({ 
      vessel: vesselId, 
      date: new Date(date) 
    });

    if (!dailyCrewList) {
      return res.status(404).json({ message: 'Daily crew list not found for this date' });
    }

    if (dailyCrewList.isLocked) {
      return res.status(400).json({ message: 'Already signed off and locked' });
    }

    dailyCrewList.masterSignOff = {
      signed: true,
      signedBy: req.user._id,
      signedAt: new Date()
    };
    dailyCrewList.isLocked = true;
    dailyCrewList.lockedAt = new Date();

    await dailyCrewList.save();
    res.json(dailyCrewList);
  } catch (error) {
    console.error('Sign-off error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// 2. Timesheet
// Get timesheets
router.get('/timesheets', async (req, res) => {
  try {
    const { crew, startDate, endDate } = req.query;
    const vesselId = getVesselId(req.user);

    const query = { vessel: vesselId };
    if (crew) query.crew = crew;
    if (startDate && endDate) {
      query['dateRange.startDate'] = { $gte: new Date(startDate) };
      query['dateRange.endDate'] = { $lte: new Date(endDate) };
    }

    const timesheets = await Timesheet.find(query)
      .populate('crew', 'fullName rank')
      .populate('submittedBy', 'fullName')
      .sort({ createdAt: -1 });

    res.json(timesheets);
  } catch (error) {
    console.error('Get timesheets error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Upload timesheet
router.post('/timesheets', upload.single('file'), async (req, res) => {
  try {
    const { crew, startDate, endDate, periodType } = req.body;
    const vesselId = getVesselId(req.user);

    if (!req.file) {
      return res.status(400).json({ message: 'File is required' });
    }

    // Upload to S3
    const uploadResult = await uploadToS3(req.file.buffer, req.file.originalname, req.file.mimetype);

    const timesheet = new Timesheet({
      vessel: vesselId,
      crew,
      dateRange: {
        startDate: new Date(startDate),
        endDate: new Date(endDate)
      },
      periodType,
      file: {
        fileName: uploadResult.fileName || req.file.originalname,
        url: uploadResult.fileUrl, // Extract fileUrl string from the object
        fileType: uploadResult.mimeType || req.file.mimetype,
        fileSize: uploadResult.size || req.file.size
      },
      submittedBy: req.user._id || req.user.id,
      isLocked: true,
      lockedAt: new Date()
    });

    await timesheet.save();
    res.json(timesheet);
  } catch (error) {
    console.error('Upload timesheet error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// 3. Crew Reports
// Get crew reports
router.get('/crew-reports', async (req, res) => {
  try {
    const { reportType } = req.query;
    const vesselId = getVesselId(req.user);

    const query = { vessel: vesselId };
    if (reportType) query.reportType = reportType;

    const reports = await CrewReport.find(query)
      .populate('appraisal.crew', 'fullName rank')
      .populate('incident.crewInvolved', 'fullName rank')
      .populate('accident.affectedCrew', 'fullName rank')
      .populate('submittedBy', 'fullName')
      .sort({ createdAt: -1 });

    res.json(reports);
  } catch (error) {
    console.error('Get crew reports error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Submit Appraisal Report
router.post('/crew-reports/appraisal', upload.any(), async (req, res) => {
  try {
    const { crew, appraisalDate, remarks, detailedAppraisalForm: detailedAppraisalFormRaw } = req.body;
    const vesselId = getVesselId(req.user);
    const appraiserSignatureList = getFilesByField(req.files, 'appraiserSignatureFile');
    const crewAcknowledgementSignatureList = getFilesByField(req.files, 'crewAcknowledgementSignatureFile');
    const mlcComplianceSignatureList = getFilesByField(req.files, 'mlcComplianceSignatureFile');

    const appraisalSignatureValidationError =
      validateImageFiles(appraiserSignatureList, 'Appraiser signature') ||
      validateImageFiles(crewAcknowledgementSignatureList, 'Crew acknowledgement signature') ||
      validateImageFiles(mlcComplianceSignatureList, 'MLC compliance signature');
    if (appraisalSignatureValidationError) {
      return res.status(400).json({ message: appraisalSignatureValidationError });
    }

    const detailedAppraisalForm = await buildDetailedAppraisalForm(
      detailedAppraisalFormRaw,
      vesselId,
      req.user
    );

    let appraiserSignature = undefined;
    if (appraiserSignatureList[0]) {
      const uploaded = await uploadToS3(
        appraiserSignatureList[0].buffer,
        appraiserSignatureList[0].originalname,
        appraiserSignatureList[0].mimetype
      );
      appraiserSignature = {
        fileName: uploaded.fileName || appraiserSignatureList[0].originalname,
        url: uploaded.fileUrl,
        fileType: uploaded.mimeType || appraiserSignatureList[0].mimetype,
        fileSize: uploaded.size || appraiserSignatureList[0].size
      };
    }

    let crewAcknowledgementSignature = undefined;
    if (crewAcknowledgementSignatureList[0]) {
      const uploaded = await uploadToS3(
        crewAcknowledgementSignatureList[0].buffer,
        crewAcknowledgementSignatureList[0].originalname,
        crewAcknowledgementSignatureList[0].mimetype
      );
      crewAcknowledgementSignature = {
        fileName: uploaded.fileName || crewAcknowledgementSignatureList[0].originalname,
        url: uploaded.fileUrl,
        fileType: uploaded.mimeType || crewAcknowledgementSignatureList[0].mimetype,
        fileSize: uploaded.size || crewAcknowledgementSignatureList[0].size
      };
    }

    let mlcComplianceSignature = undefined;
    if (mlcComplianceSignatureList[0]) {
      const uploaded = await uploadToS3(
        mlcComplianceSignatureList[0].buffer,
        mlcComplianceSignatureList[0].originalname,
        mlcComplianceSignatureList[0].mimetype
      );
      mlcComplianceSignature = {
        fileName: uploaded.fileName || mlcComplianceSignatureList[0].originalname,
        url: uploaded.fileUrl,
        fileType: uploaded.mimeType || mlcComplianceSignatureList[0].mimetype,
        fileSize: uploaded.size || mlcComplianceSignatureList[0].size
      };
    }

    const generatedPdfBuffer = await generateAppraisalReportPdf({
      detailedForm: detailedAppraisalForm,
      appraisalDate,
      remarks,
      signatureFiles: {
        appraiserSignatureFile: appraiserSignatureList[0],
        crewAcknowledgementSignatureFile: crewAcknowledgementSignatureList[0],
        mlcComplianceSignatureFile: mlcComplianceSignatureList[0]
      }
    });
    const generatedPdfName = `${detailedAppraisalForm.reportReferenceNo || 'appraisal-report'}.pdf`;
    const generatedPdfUpload = await uploadToS3(
      generatedPdfBuffer,
      generatedPdfName,
      'application/pdf'
    );
    const reportFileMeta = {
      fileName: generatedPdfUpload.fileName || generatedPdfName,
      url: generatedPdfUpload.fileUrl,
      fileType: generatedPdfUpload.mimeType || 'application/pdf',
      fileSize: generatedPdfUpload.size || generatedPdfBuffer.length
    };

    const report = new CrewReport({
      vessel: vesselId,
      reportType: 'Appraisal',
      appraisal: {
        crew: crew || undefined,
        appraisalDate: new Date(appraisalDate || detailedAppraisalForm.appraisalDate || new Date()),
        reportFile: reportFileMeta,
        remarks,
        appraiserSignature,
        crewAcknowledgementSignature,
        mlcComplianceSignature,
        detailedAppraisalForm
      },
      submittedBy: req.user._id || req.user.id,
      isLocked: true,
      lockedAt: new Date()
    });

    await report.save();
    res.json(report);
  } catch (error) {
    console.error('Submit appraisal report error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Preview Appraisal PDF (no database save)
router.post('/crew-reports/appraisal/pdf-preview', upload.any(), async (req, res) => {
  try {
    const { appraisalDate, remarks, detailedAppraisalForm: detailedAppraisalFormRaw } = req.body;
    const vesselId = getVesselId(req.user);
    const appraiserSignatureList = getFilesByField(req.files, 'appraiserSignatureFile');
    const crewAcknowledgementSignatureList = getFilesByField(req.files, 'crewAcknowledgementSignatureFile');
    const mlcComplianceSignatureList = getFilesByField(req.files, 'mlcComplianceSignatureFile');

    const appraisalSignatureValidationError =
      validateImageFiles(appraiserSignatureList, 'Appraiser signature') ||
      validateImageFiles(crewAcknowledgementSignatureList, 'Crew acknowledgement signature') ||
      validateImageFiles(mlcComplianceSignatureList, 'MLC compliance signature');
    if (appraisalSignatureValidationError) {
      return res.status(400).json({ message: appraisalSignatureValidationError });
    }

    const detailedAppraisalForm = await buildDetailedAppraisalForm(
      detailedAppraisalFormRaw,
      vesselId,
      req.user
    );
    const generatedPdfBuffer = await generateAppraisalReportPdf({
      detailedForm: detailedAppraisalForm,
      appraisalDate,
      remarks,
      signatureFiles: {
        appraiserSignatureFile: appraiserSignatureList[0],
        crewAcknowledgementSignatureFile: crewAcknowledgementSignatureList[0],
        mlcComplianceSignatureFile: mlcComplianceSignatureList[0]
      }
    });
    const fileName = `${detailedAppraisalForm.reportReferenceNo || 'appraisal-report'}-preview.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    return res.send(generatedPdfBuffer);
  } catch (error) {
    console.error('Preview appraisal report PDF error:', error);
    return res.status(500).json({ message: 'Failed to generate preview PDF' });
  }
});

// Submit Incident Report
router.post('/crew-reports/incident', upload.any(), async (req, res) => {
  try {
    const { incidentDate, crewInvolved, detailedIncidentForm: detailedIncidentFormRaw } = req.body;
    const vesselId = getVesselId(req.user);
    const reportFileList = getFilesByField(req.files, 'reportFile');
    const supportingDocumentFiles = getFilesByField(req.files, 'supportingDocuments');
    const personReportingSignatureFiles = getFilesByField(req.files, 'personReportingSignature');
    const masterSignatureFiles = getFilesByField(req.files, 'masterSignature');
    const dpaSignatureFiles = getFilesByField(req.files, 'dpaSignature');

    const coreSubmissionFile = reportFileList[0] || supportingDocumentFiles[0];
    const remainingSupportingFiles = reportFileList[0]
      ? supportingDocumentFiles
      : supportingDocumentFiles.slice(1);

    if (!coreSubmissionFile) {
      return res.status(400).json({ message: 'At least one injury image is required' });
    }

    const incidentFileValidationError =
      validateImageFiles(reportFileList, 'Core submission file') ||
      validateImageFiles(supportingDocumentFiles, 'Injury images') ||
      validateImageFiles(personReportingSignatureFiles, 'Person reporting signature') ||
      validateImageFiles(masterSignatureFiles, 'Master signature') ||
      validateImageFiles(dpaSignatureFiles, 'DPA signature');
    if (incidentFileValidationError) {
      return res.status(400).json({ message: incidentFileValidationError });
    }

    const uploadImageMeta = async (file) => {
      if (!file) return null;
      const uploadResult = await uploadToS3(file.buffer, file.originalname, file.mimetype);
      return {
        fileName: uploadResult.fileName || file.originalname,
        url: uploadResult.fileUrl,
        fileType: uploadResult.mimeType || file.mimetype,
        fileSize: uploadResult.size || file.size
      };
    };

    const coreSubmissionImageMeta = await uploadImageMeta(coreSubmissionFile);

    const supportingDocuments = [];
    if (coreSubmissionImageMeta) {
      supportingDocuments.push(coreSubmissionImageMeta);
    }
    for (const file of remainingSupportingFiles) {
      const imageMeta = await uploadImageMeta(file);
      if (imageMeta) {
        supportingDocuments.push(imageMeta);
      }
    }

    const detailedIncidentFormBase = await buildDetailedIncidentForm(
      detailedIncidentFormRaw,
      vesselId,
      req.user
    );
    const personReportingSignatureMeta = await uploadImageMeta(personReportingSignatureFiles[0]);
    const masterSignatureMeta = await uploadImageMeta(masterSignatureFiles[0]);
    const dpaSignatureMeta = await uploadImageMeta(dpaSignatureFiles[0]);

    const detailedIncidentForm = {
      ...detailedIncidentFormBase,
      coreSubmissionImage: coreSubmissionImageMeta,
      signatureUploads: {
        personReportingSignature: personReportingSignatureMeta,
        masterSignature: masterSignatureMeta,
        dpaSignature: dpaSignatureMeta
      }
    };

    const generatedPdfBuffer = await generateIncidentAccidentReportPdf({
      reportType: 'Incident',
      detailedForm: detailedIncidentForm,
      eventDate: incidentDate,
      mainImageFile: coreSubmissionFile,
      injuryImageFiles: remainingSupportingFiles,
      signatureFiles: {
        personReportingSignature: personReportingSignatureFiles[0],
        masterSignature: masterSignatureFiles[0],
        dpaSignature: dpaSignatureFiles[0]
      }
    });

    const generatedPdfName = `${detailedIncidentForm.reportReferenceNo || 'incident-report'}.pdf`;
    const reportFileResult = await uploadToS3(
      generatedPdfBuffer,
      generatedPdfName,
      'application/pdf'
    );

    const report = new CrewReport({
      vessel: vesselId,
      reportType: 'Incident',
      incident: {
        incidentDate: new Date(incidentDate),
        crewInvolved: JSON.parse(crewInvolved || '[]'),
        reportFile: {
          fileName: reportFileResult.fileName || generatedPdfName,
          url: reportFileResult.fileUrl,
          fileType: reportFileResult.mimeType || 'application/pdf',
          fileSize: reportFileResult.size || generatedPdfBuffer.length
        },
        supportingDocuments,
        detailedIncidentForm
      },
      submittedBy: req.user._id || req.user.id,
      isLocked: true,
      lockedAt: new Date()
    });

    await report.save();
    res.json(report);
  } catch (error) {
    console.error('Submit incident report error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Submit Accident Report
router.post('/crew-reports/accident', upload.any(), async (req, res) => {
  try {
    const { accidentDate, affectedCrew, detailedIncidentForm: detailedIncidentFormRaw } = req.body;
    const vesselId = getVesselId(req.user);
    const reportFileList = getFilesByField(req.files, 'reportFile');
    const evidenceFiles = getFilesByField(req.files, 'evidence');
    const personReportingSignatureFiles = getFilesByField(req.files, 'personReportingSignature');
    const masterSignatureFiles = getFilesByField(req.files, 'masterSignature');
    const dpaSignatureFiles = getFilesByField(req.files, 'dpaSignature');

    const coreSubmissionFile = reportFileList[0] || evidenceFiles[0];
    const remainingEvidenceFiles = reportFileList[0] ? evidenceFiles : evidenceFiles.slice(1);

    if (!coreSubmissionFile) {
      return res.status(400).json({ message: 'At least one injury image is required' });
    }

    const accidentFileValidationError =
      validateImageFiles(reportFileList, 'Core submission file') ||
      validateImageFiles(evidenceFiles, 'Injury images') ||
      validateImageFiles(personReportingSignatureFiles, 'Person reporting signature') ||
      validateImageFiles(masterSignatureFiles, 'Master signature') ||
      validateImageFiles(dpaSignatureFiles, 'DPA signature');
    if (accidentFileValidationError) {
      return res.status(400).json({ message: accidentFileValidationError });
    }

    const uploadImageMeta = async (file) => {
      if (!file) return null;
      const uploadResult = await uploadToS3(file.buffer, file.originalname, file.mimetype);
      return {
        fileName: uploadResult.fileName || file.originalname,
        url: uploadResult.fileUrl,
        fileType: uploadResult.mimeType || file.mimetype,
        fileSize: uploadResult.size || file.size
      };
    };

    const coreSubmissionImageMeta = await uploadImageMeta(coreSubmissionFile);

    const evidence = [];
    if (coreSubmissionImageMeta) {
      evidence.push(coreSubmissionImageMeta);
    }
    for (const file of remainingEvidenceFiles) {
      const imageMeta = await uploadImageMeta(file);
      if (imageMeta) {
        evidence.push(imageMeta);
      }
    }

    const detailedIncidentFormBase = await buildDetailedIncidentForm(
      detailedIncidentFormRaw,
      vesselId,
      req.user
    );
    const personReportingSignatureMeta = await uploadImageMeta(personReportingSignatureFiles[0]);
    const masterSignatureMeta = await uploadImageMeta(masterSignatureFiles[0]);
    const dpaSignatureMeta = await uploadImageMeta(dpaSignatureFiles[0]);

    const detailedIncidentForm = {
      ...detailedIncidentFormBase,
      coreSubmissionImage: coreSubmissionImageMeta,
      signatureUploads: {
        personReportingSignature: personReportingSignatureMeta,
        masterSignature: masterSignatureMeta,
        dpaSignature: dpaSignatureMeta
      }
    };

    const generatedPdfBuffer = await generateIncidentAccidentReportPdf({
      reportType: 'Accident',
      detailedForm: detailedIncidentForm,
      eventDate: accidentDate,
      mainImageFile: coreSubmissionFile,
      injuryImageFiles: remainingEvidenceFiles,
      signatureFiles: {
        personReportingSignature: personReportingSignatureFiles[0],
        masterSignature: masterSignatureFiles[0],
        dpaSignature: dpaSignatureFiles[0]
      }
    });

    const generatedPdfName = `${detailedIncidentForm.reportReferenceNo || 'accident-report'}.pdf`;
    const reportFileResult = await uploadToS3(
      generatedPdfBuffer,
      generatedPdfName,
      'application/pdf'
    );

    const report = new CrewReport({
      vessel: vesselId,
      reportType: 'Accident',
      accident: {
        accidentDate: new Date(accidentDate),
        affectedCrew: JSON.parse(affectedCrew || '[]'),
        reportFile: {
          fileName: reportFileResult.fileName || generatedPdfName,
          url: reportFileResult.fileUrl,
          fileType: reportFileResult.mimeType || 'application/pdf',
          fileSize: reportFileResult.size || generatedPdfBuffer.length
        },
        evidence,
        detailedIncidentForm
      },
      submittedBy: req.user._id || req.user.id,
      isLocked: true,
      lockedAt: new Date()
    });

    await report.save();
    res.json(report);
  } catch (error) {
    console.error('Submit accident report error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Preview Incident PDF (no database save)
router.post('/crew-reports/incident/pdf-preview', upload.any(), async (req, res) => {
  try {
    const { incidentDate, detailedIncidentForm: detailedIncidentFormRaw } = req.body;
    const vesselId = getVesselId(req.user);
    const reportFileList = getFilesByField(req.files, 'reportFile');
    const supportingDocumentFiles = getFilesByField(req.files, 'supportingDocuments');
    const personReportingSignatureFiles = getFilesByField(req.files, 'personReportingSignature');
    const masterSignatureFiles = getFilesByField(req.files, 'masterSignature');
    const dpaSignatureFiles = getFilesByField(req.files, 'dpaSignature');

    const validationError =
      validateImageFiles(reportFileList, 'Core submission file') ||
      validateImageFiles(supportingDocumentFiles, 'Injury images') ||
      validateImageFiles(personReportingSignatureFiles, 'Person reporting signature') ||
      validateImageFiles(masterSignatureFiles, 'Master signature') ||
      validateImageFiles(dpaSignatureFiles, 'DPA signature');
    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    const coreSubmissionFile = reportFileList[0] || supportingDocumentFiles[0] || null;
    const remainingSupportingFiles = reportFileList[0]
      ? supportingDocumentFiles
      : supportingDocumentFiles.slice(1);

    const detailedIncidentForm = await buildDetailedIncidentForm(
      detailedIncidentFormRaw,
      vesselId,
      req.user
    );

    const generatedPdfBuffer = await generateIncidentAccidentReportPdf({
      reportType: 'Incident',
      detailedForm: detailedIncidentForm,
      eventDate: incidentDate,
      mainImageFile: coreSubmissionFile,
      injuryImageFiles: remainingSupportingFiles,
      signatureFiles: {
        personReportingSignature: personReportingSignatureFiles[0],
        masterSignature: masterSignatureFiles[0],
        dpaSignature: dpaSignatureFiles[0]
      }
    });

    const fileName = `${detailedIncidentForm.reportReferenceNo || 'incident-report'}-preview.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    return res.send(generatedPdfBuffer);
  } catch (error) {
    console.error('Preview incident report PDF error:', error);
    return res.status(500).json({ message: 'Failed to generate preview PDF' });
  }
});

// Preview Accident PDF (no database save)
router.post('/crew-reports/accident/pdf-preview', upload.any(), async (req, res) => {
  try {
    const { accidentDate, detailedIncidentForm: detailedIncidentFormRaw } = req.body;
    const vesselId = getVesselId(req.user);
    const reportFileList = getFilesByField(req.files, 'reportFile');
    const evidenceFiles = getFilesByField(req.files, 'evidence');
    const personReportingSignatureFiles = getFilesByField(req.files, 'personReportingSignature');
    const masterSignatureFiles = getFilesByField(req.files, 'masterSignature');
    const dpaSignatureFiles = getFilesByField(req.files, 'dpaSignature');

    const validationError =
      validateImageFiles(reportFileList, 'Core submission file') ||
      validateImageFiles(evidenceFiles, 'Injury images') ||
      validateImageFiles(personReportingSignatureFiles, 'Person reporting signature') ||
      validateImageFiles(masterSignatureFiles, 'Master signature') ||
      validateImageFiles(dpaSignatureFiles, 'DPA signature');
    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    const coreSubmissionFile = reportFileList[0] || evidenceFiles[0] || null;
    const remainingEvidenceFiles = reportFileList[0] ? evidenceFiles : evidenceFiles.slice(1);

    const detailedIncidentForm = await buildDetailedIncidentForm(
      detailedIncidentFormRaw,
      vesselId,
      req.user
    );

    const generatedPdfBuffer = await generateIncidentAccidentReportPdf({
      reportType: 'Accident',
      detailedForm: detailedIncidentForm,
      eventDate: accidentDate,
      mainImageFile: coreSubmissionFile,
      injuryImageFiles: remainingEvidenceFiles,
      signatureFiles: {
        personReportingSignature: personReportingSignatureFiles[0],
        masterSignature: masterSignatureFiles[0],
        dpaSignature: dpaSignatureFiles[0]
      }
    });

    const fileName = `${detailedIncidentForm.reportReferenceNo || 'accident-report'}-preview.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    return res.send(generatedPdfBuffer);
  } catch (error) {
    console.error('Preview accident report PDF error:', error);
    return res.status(500).json({ message: 'Failed to generate preview PDF' });
  }
});

// 4. Provisions List
// Get provisions list
router.get('/provisions', async (req, res) => {
  try {
    const { month, year } = req.query;
    const vesselId = getVesselId(req.user);

    const query = { vessel: vesselId };
    if (month) query.month = parseInt(month);
    if (year) query.year = parseInt(year);

    const provisionsList = await ProvisionsList.findOne(query)
      .populate('submittedBy', 'fullName');

    // Auto-lock if submission period has ended
    if (provisionsList && !provisionsList.isLocked && provisionsList.submissionPeriod?.endDate) {
      const now = new Date();
      const endDate = new Date(provisionsList.submissionPeriod.endDate);
      
      if (endDate < now) {
        provisionsList.isLocked = true;
        provisionsList.lockedAt = new Date();
        await provisionsList.save();
      }
    }

    res.json(provisionsList);
  } catch (error) {
    console.error('Get provisions list error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Submit/Update provisions list
router.post('/provisions', async (req, res) => {
  try {
    const { month, year, items, submissionPeriod } = req.body;
    const vesselId = getVesselId(req.user);

    let provisionsList = await ProvisionsList.findOne({ 
      vessel: vesselId, 
      month: parseInt(month), 
      year: parseInt(year) 
    });

    if (provisionsList && provisionsList.isLocked) {
      return res.status(400).json({ message: 'This record is locked and cannot be edited' });
    }

    if (provisionsList) {
      provisionsList.items = items;
      provisionsList.submissionPeriod = submissionPeriod;
      provisionsList.updatedAt = new Date();
    } else {
      provisionsList = new ProvisionsList({
        vessel: vesselId,
        month: parseInt(month),
        year: parseInt(year),
        items,
        submissionPeriod,
        submittedBy: req.user._id
      });
    }

    await provisionsList.save();
    res.json(provisionsList);
  } catch (error) {
    console.error('Submit provisions list error:', error);
    if (error.name === 'ValidationError') {
      const validationErrors = Object.values(error.errors).map(err => err.message);
      return res.status(400).json({ 
        message: 'Validation error', 
        errors: validationErrors 
      });
    }
    res.status(500).json({ message: error.message || 'Server error' });
  }
});

// Lock provisions list
router.post('/provisions/:id/lock', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    const provisionsList = await ProvisionsList.findById(req.params.id);
    if (!provisionsList) {
      return res.status(404).json({ message: 'Provisions list not found' });
    }
    if (!sameObjectId(provisionsList.vessel, vesselId)) {
      return res.status(403).json({ message: 'Access denied for this vessel record' });
    }

    provisionsList.isLocked = true;
    provisionsList.lockedAt = new Date();
    await provisionsList.save();
    res.json(provisionsList);
  } catch (error) {
    console.error('Lock provisions list error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Export provisions list
router.get('/provisions/:id/export', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    const provisionsList = await ProvisionsList.findById(req.params.id)
      .populate('vessel', 'name');
    
    if (!provisionsList) {
      return res.status(404).json({ message: 'Provisions list not found' });
    }
    if (!sameObjectId(provisionsList.vessel?._id || provisionsList.vessel, vesselId)) {
      return res.status(403).json({ message: 'Access denied for this vessel record' });
    }

    // Return JSON for now, can be extended to Excel export
    res.json(provisionsList);
  } catch (error) {
    console.error('Export provisions list error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// ==================== INBOUND TABS ====================

// Test endpoint to check vessel info
router.get('/test', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    const Vessel = require('../models/Vessel');
    const vessel = await Vessel.findById(vesselId);
    
    // Check total crew assignments
    const totalAssignments = await CrewAssignment.countDocuments({ vessel: vesselId });
    const activeAssignments = await CrewAssignment.countDocuments({ 
      vessel: vesselId, 
      status: { $in: ['Active', 'Pending Joining'] } 
    });
    
    res.json({
      vesselId,
      vesselName: vessel?.name,
      totalAssignments,
      activeAssignments,
      user: {
        id: req.user._id || req.user.id,
        email: req.user.email,
        vessel: req.user.vessel
      }
    });
  } catch (error) {
    console.error('[VESSEL TEST] Error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Update live vessel location (used for admin/client live maps)
router.post('/location', async (req, res) => {
  try {
    const { latitude, longitude, place } = req.body || {};
    const lat = Number(latitude);
    const lng = Number(longitude);

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ message: 'Invalid location coordinates' });
    }

    const vesselUserId = req.user?._id || req.user?.id;
    if (!vesselUserId) {
      return res.status(401).json({ message: 'Unauthorized vessel user' });
    }

    const { recordVesselFix } = require('../services/vesselPositionService');
    const position = await recordVesselFix({
      vesselUserId,
      sessionId: req.sessionId || null,
      latitude: lat,
      longitude: lng,
      place: place != null ? String(place).trim().slice(0, 200) : undefined,
    });

    res.json({
      message: 'Location updated',
      location: position
        ? {
          latitude: position.latitude,
          longitude: position.longitude,
          place: position.place || null,
          lastUpdated: position.lastUpdated,
        }
        : {
          latitude: lat,
          longitude: lng,
          place: place != null ? String(place).trim().slice(0, 200) : null,
          lastUpdated: new Date().toISOString(),
        }
    });
  } catch (error) {
    console.error('Update vessel location error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// End the current login session and clear its live location from admin maps.
router.post('/logout', async (req, res) => {
  try {
    const vesselUserId = req.user?._id || req.user?.id;
    if (!vesselUserId) {
      return res.status(401).json({ message: 'Unauthorized vessel user' });
    }

    if (req.sessionId) {
      await VesselLoginSession.findOneAndUpdate(
        { _id: req.sessionId, vesselUser: vesselUserId },
        { isActive: false, $unset: { location: '' } }
      );
    }

    if (req.tokenJti) {
      const { revokeSessionByJti } = require('../services/authSessionService');
      await revokeSessionByJti(req.tokenJti, 'logout');
    }

    res.json({ message: 'Logged out' });
  } catch (error) {
    console.error('Vessel logout error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all OTHER active login sessions currently sharing live location.
// Each device/browser login is a separate session, so the same vessel can
// appear at multiple coordinates when logged in from multiple places.
router.get('/active-locations', async (req, res) => {
  try {
    const selfSessionId = req.sessionId ? String(req.sessionId) : null;
    const windowMinutes = Math.max(1, Math.min(60, Number(req.query.windowMinutes) || 10));
    const since = new Date(Date.now() - windowMinutes * 60 * 1000);

    const sessionQuery = {
      isActive: true,
      'location.latitude': { $type: 'number' },
      'location.longitude': { $type: 'number' },
      'location.lastUpdated': { $gte: since }
    };

    if (selfSessionId) {
      sessionQuery._id = { $ne: req.sessionId };
    }

    const sessions = await VesselLoginSession.find(sessionQuery)
      .select('vesselUser vessel location lastLogin')
      .populate('vessel', 'name imoNumber callSign')
      .populate('vesselUser', 'fullName role profileImageUrl')
      .lean();

    const mappedSessions = sessions
      .filter((s) => s?.location?.latitude != null && s?.location?.longitude != null)
      .map((s) => ({
        id: String(s._id),
        sessionId: String(s._id),
        fullName: s.vesselUser?.fullName || 'Vessel User',
        role: s.vesselUser?.role || '',
        profileImageUrl: s.vesselUser?.profileImageUrl || null,
        vessel: s.vessel
          ? {
              id: String(s.vessel._id),
              name: s.vessel.name || '',
              imoNumber: s.vessel.imoNumber || '',
              callSign: s.vessel.callSign || ''
            }
          : null,
        location: {
          latitude: s.location.latitude,
          longitude: s.location.longitude,
          place: s.location.place || null,
          lastUpdated: s.location.lastUpdated || null
        },
        lastLogin: s.lastLogin || null
      }))
      .sort((a, b) => {
        const ta = new Date(a.location.lastUpdated || 0).getTime();
        const tb = new Date(b.location.lastUpdated || 0).getTime();
        return tb - ta;
      });

    // Legacy fallback for tokens without sessionId.
    if (!selfSessionId) {
      const selfId = req.user?._id || req.user?.id;
      const users = await VesselUser.find({
        _id: { $ne: selfId },
        isActive: true,
        'location.latitude': { $type: 'number' },
        'location.longitude': { $type: 'number' },
        'location.lastUpdated': { $gte: since }
      })
        .select('fullName role vessel location lastLogin profileImageUrl')
        .populate('vessel', 'name imoNumber callSign')
        .lean();

      const legacySessions = users
        .filter((u) => u?.location?.latitude != null && u?.location?.longitude != null)
        .map((u) => ({
          id: String(u._id),
          sessionId: null,
          fullName: u.fullName || 'Vessel User',
          role: u.role || '',
          profileImageUrl: u.profileImageUrl || null,
          vessel: u.vessel
            ? {
                id: String(u.vessel._id),
                name: u.vessel.name || '',
                imoNumber: u.vessel.imoNumber || '',
                callSign: u.vessel.callSign || ''
              }
            : null,
          location: {
            latitude: u.location.latitude,
            longitude: u.location.longitude,
            place: u.location.place || null,
            lastUpdated: u.location.lastUpdated || null
          },
          lastLogin: u.lastLogin || null
        }));

      return res.json({
        sessions: [...mappedSessions, ...legacySessions].sort((a, b) => {
          const ta = new Date(a.location.lastUpdated || 0).getTime();
          const tb = new Date(b.location.lastUpdated || 0).getTime();
          return tb - ta;
        }),
        windowMinutes
      });
    }

    res.json({ sessions: mappedSessions, windowMinutes });
  } catch (error) {
    console.error('[VESSEL ACTIVE LOCATIONS] Error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// 1. Vessel Crew List
router.get('/crew-list', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);

    console.log('[VESSEL CREW LIST] Request received:', {
      userId: req.user?._id,
      vesselId: vesselId,
      vesselIdType: typeof vesselId,
      vesselObject: req.user?.vessel
    });

    if (!vesselId) {
      console.error('[VESSEL CREW LIST] Vessel ID not found in req.user:', req.user);
      return res.status(400).json({ message: 'Vessel ID not found' });
    }

    const assignments = await CrewAssignment.find({ 
      vessel: vesselId, 
      status: { $in: ['Active', 'Pending Joining'] } 
    })
      .populate('crew', 'fullName rank nationality email documents certifications employeePosition')
      .populate('relieverCrew', 'fullName rank nationality email')
      .sort({ joiningDate: -1 });

    console.log('[VESSEL CREW LIST] Found assignments:', assignments.length);
    console.log('[VESSEL CREW LIST] Assignments:', JSON.stringify(assignments, null, 2));

    res.json(assignments);
  } catch (error) {
    console.error('[VESSEL CREW LIST] Error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// 2. Relievers Update
router.get('/relievers', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);

    console.log('[VESSEL RELIEVERS] Request received:', {
      userId: req.user?._id,
      vesselId: vesselId,
      vesselIdType: typeof vesselId
    });

    if (!vesselId) {
      console.error('[VESSEL RELIEVERS] Vessel ID not found');
      return res.status(400).json({ message: 'Vessel ID not found' });
    }

    // Get assignments where relieverName is set OR where signOffDate exists (upcoming sign-offs)
    const query = { 
      vessel: vesselId,
      $or: [
        { relieverName: { $exists: true, $ne: '' } },
        { signOffDate: { $exists: true, $ne: null } }
      ]
    };
    console.log('[VESSEL RELIEVERS] Query:', JSON.stringify(query, null, 2));

    const assignments = await CrewAssignment.find(query)
      .populate('crew', 'fullName rank nationality email')
      .populate('relieverCrew', 'fullName rank nationality email')
      .populate('previousAssignment')
      .sort({ signOffDate: -1 });

    console.log('[VESSEL RELIEVERS] Found assignments:', assignments.length);
    console.log('[VESSEL RELIEVERS] Assignments:', JSON.stringify(assignments, null, 2));

    res.json(assignments);
  } catch (error) {
    console.error('[VESSEL RELIEVERS] Error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// 3. Reliever Crew Profile
router.get('/relievers/:crewId/profile', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    if (!vesselId) {
      return res.status(400).json({ message: 'Vessel ID not found' });
    }

    const assignment = await CrewAssignment.findOne({
      crew: req.params.crewId,
      vessel: vesselId,
      $or: [
        { relieverName: { $exists: true, $ne: '' } },
        { signOffDate: { $exists: true, $ne: null } }
      ]
    }).select('_id');

    if (!assignment) {
      return res.status(403).json({ message: 'Crew is not related to this vessel' });
    }

    const crew = await Crew.findById(req.params.crewId)
      .select('-password')
      .populate('currentVessel', 'name');

    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    res.json(crew);
  } catch (error) {
    console.error('Get reliever profile error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// 4. Current Onboard Crew Profile
router.get('/crew/:crewId/profile', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    
    if (!vesselId) {
      return res.status(400).json({ message: 'Vessel ID not found' });
    }

    const crew = await Crew.findById(req.params.crewId)
      .select('-password')
      .populate('currentVessel', 'name');

    if (!crew) {
      return res.status(404).json({ message: 'Crew not found' });
    }

    // Verify crew is assigned to this vessel (check both Active and Pending Joining)
    const assignment = await CrewAssignment.findOne({
      crew: crew._id,
      vessel: vesselId,
      status: { $in: ['Active', 'Pending Joining'] }
    });

    if (!assignment) {
      return res.status(403).json({ message: 'Crew is not assigned to this vessel' });
    }

    res.json(crew);
  } catch (error) {
    console.error('Get crew profile error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// 5. Payslips
router.get('/payslips', async (req, res) => {
  try {
    const { crew, month, year } = req.query;
    const vesselId = getVesselId(req.user);

    if (!vesselId) {
      return res.status(400).json({ message: 'Vessel ID not found' });
    }

    // Get crew assignments for this vessel
    const assignments = await CrewAssignment.find({ 
      vessel: vesselId,
      status: { $in: ['Active', 'Pending Joining'] }
    }).populate('crew', '_id fullName rank');

    const crewIds = assignments.map(a => a.crew?._id || a.crew).filter(Boolean);

    if (crewIds.length === 0) {
      return res.json([]);
    }

    // Query payslips from payroll module
    const { PayrollPayslip, PayrollEmployeeProfile } = require('../modules/payroll/models');
    
    // Find employee profiles for these crew members
    const employeeProfiles = await PayrollEmployeeProfile.find({
      crew: { $in: crewIds }
    }).select('_id crew');

    const profileIds = employeeProfiles.map(p => p._id);

    if (profileIds.length === 0) {
      return res.json([]);
    }

    // Build query for payslips
    const query = {
      employeeProfile: { $in: profileIds }
    };

    // Filter by crew if specified
    if (crew) {
      const profile = employeeProfiles.find(p => 
        (p.crew?._id || p.crew)?.toString() === crew.toString()
      );
      if (profile) {
        query.employeeProfile = profile._id;
      } else {
        return res.json([]);
      }
    }

    // Get payslips and populate required fields
    const payslips = await PayrollPayslip.find(query)
      .populate({
        path: 'employeeProfile',
        populate: {
          path: 'crew',
          select: 'fullName rank'
        }
      })
      .populate({
        path: 'payrollRunEmployee',
        select: 'basicSalary allowances grossSalary deductions netSalary',
        populate: {
          path: 'payrollRun',
          select: 'periodMonth periodYear status'
        }
      })
      .sort({ generatedAt: -1 });

    // Filter by month/year if specified
    let filteredPayslips = payslips;
    if (month || year) {
      filteredPayslips = payslips.filter(payslip => {
        const run = payslip.payrollRunEmployee?.payrollRun;
        if (!run) return false;
        if (month && run.periodMonth !== parseInt(month)) return false;
        if (year && run.periodYear !== parseInt(year)) return false;
        return true;
      });
    }

    // Format response
    const formattedPayslips = filteredPayslips.map(payslip => ({
      _id: payslip._id,
      crew: payslip.employeeProfile?.crew,
      month: payslip.payrollRunEmployee?.payrollRun?.periodMonth,
      year: payslip.payrollRunEmployee?.payrollRun?.periodYear,
      fileUrl: payslip.pdfUrl,
      netSalary: payslip.payrollRunEmployee?.netSalary,
      generatedAt: payslip.generatedAt
    }));

    res.json(formattedPayslips);
  } catch (error) {
    console.error('Get payslips error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// ==================== UNLOCK REQUESTS ====================

// Create unlock request
router.post('/unlock-request', async (req, res) => {
  try {
    const { documentType, documentId, reason } = req.body;
    const vesselId = getVesselId(req.user);

    console.log('[UNLOCK REQUEST] Request received:', {
      documentType,
      documentId,
      reason: reason ? 'provided' : 'missing',
      vesselId,
      userId: req.user._id
    });

    if (!documentType || !documentId || !reason) {
      return res.status(400).json({ 
        message: 'Missing required fields: documentType, documentId, and reason are required' 
      });
    }

    if (!vesselId) {
      return res.status(400).json({ message: 'Vessel ID not found' });
    }

    // Validate documentType matches enum
    const validTypes = ['DailyCrewList', 'Timesheet', 'CrewReport', 'ProvisionsList', 'EngineLog'];
    if (!validTypes.includes(documentType)) {
      return res.status(400).json({ 
        message: `Invalid documentType. Must be one of: ${validTypes.join(', ')}` 
      });
    }

    if (documentType === 'EngineLog') {
      const log = await EngineLog.findById(documentId);
      if (!log) {
        return res.status(404).json({ message: 'Engine log not found' });
      }
      if (String(log.vessel) !== String(vesselId)) {
        return res.status(403).json({ message: 'You can only request unlock for your own vessel logs' });
      }
      // Mark engine log as having an edit request (allow re-request with updated note).
      log.editRequested = true;
      log.editRequestedAt = new Date();
      log.editRequestedBy = req.user._id;
      log.editRequestNote = reason.trim();
      await log.save();

      // If an active request already exists, refresh it instead of blocking user.
      const activeRequest = await UnlockRequest.findOne({
        vessel: vesselId,
        documentType,
        documentId,
        status: { $in: ['Pending', 'ClientApproved'] }
      });

      if (activeRequest) {
        activeRequest.reason = reason.trim();
        activeRequest.requestedBy = req.user._id;
        activeRequest.status = 'Pending';
        activeRequest.clientReviewedBy = undefined;
        activeRequest.clientReviewedAt = undefined;
        activeRequest.clientReviewComments = '';
        activeRequest.reviewedBy = undefined;
        activeRequest.reviewedByModel = 'Admin';
        activeRequest.reviewedAt = undefined;
        activeRequest.reviewComments = '';
        await activeRequest.save();
        return res.json({
          ...activeRequest.toObject(),
          message: 'Unlock request updated and sent to client.'
        });
      }
    } else {
      const activeRequest = await UnlockRequest.findOne({
        vessel: vesselId,
        documentType,
        documentId,
        status: { $in: ['Pending', 'ClientApproved'] }
      }).select('_id status').lean();

      if (activeRequest) {
        return res.status(400).json({
          message: activeRequest.status === 'Pending'
            ? 'Unlock request already pending for this document.'
            : 'Unlock request already approved by client and waiting for admin approval.'
        });
      }
    }

    const unlockRequest = new UnlockRequest({
      vessel: vesselId,
      documentType,
      documentId,
      reason: reason.trim(),
      requestedBy: req.user._id,
      status: 'Pending'
    });

    await unlockRequest.save();
    console.log('[UNLOCK REQUEST] Request saved successfully:', unlockRequest._id);

    // Audit logging
    try {
      const AuditLog = require('../models/AuditLog');
      const auditLog = new AuditLog({
        userId: req.user._id,
        userType: 'vessel',
        userName: req.user.fullName || 'Vessel User',
        action: 'unlock_request',
        entityType: documentType,
        entityId: documentId,
        oldValues: { isLocked: true },
        newValues: { unlockRequestStatus: 'Pending', unlockRequestId: unlockRequest._id },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        timestamp: new Date()
      });
      await auditLog.save();
    } catch (auditError) {
      console.error('Audit logging error:', auditError);
      // Don't fail the request if audit logging fails
    }

    res.json(unlockRequest);
  } catch (error) {
    console.error('Create unlock request error:', error);
    console.error('Error details:', {
      message: error.message,
      name: error.name,
      stack: error.stack
    });
    
    // Provide more specific error messages
    if (error.name === 'ValidationError') {
      return res.status(400).json({ 
        message: 'Validation error', 
        errors: Object.keys(error.errors).map(key => ({
          field: key,
          message: error.errors[key].message
        }))
      });
    }
    
    res.status(500).json({ 
      message: 'Server error', 
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Get unlock requests
router.get('/unlock-requests', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);

    const requests = await UnlockRequest.find({ vessel: vesselId })
      .populate('requestedBy', 'fullName')
      .populate('reviewedBy', 'fullName')
      .sort({ createdAt: -1 });

    res.json(requests);
  } catch (error) {
    console.error('Get unlock requests error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// ==================== VESSEL PARTICULARS (portal extras + documents) ====================

const buildVesselCoreUpdateFromParticulars = (p) => {
  if (!p || typeof p !== 'object') return {};
  const u = {};
  if (p.vesselName != null) u.name = String(p.vesselName).trim();
  if (p.imoNumber != null) u.imo = String(p.imoNumber).replace(/\D/g, '').slice(0, 7);
  if (p.mmsi != null) u.mmsi = String(p.mmsi).replace(/\D/g, '').slice(0, 9);
  if (p.callSign != null) u.callSign = String(p.callSign).trim();
  if (p.flagState != null) u.flagState = String(p.flagState).trim();
  if (p.portOfRegistry != null) u.portOfRegistry = String(p.portOfRegistry).trim();
  if (p.vesselType != null) u.vesselType = String(p.vesselType).trim();
  if (p.classSociety != null) u.classSociety = String(p.classSociety).trim();
  if (p.yearBuilt != null && p.yearBuilt !== '') {
    const y = parseInt(String(p.yearBuilt), 10);
    if (!Number.isNaN(y)) u.yearBuilt = y;
  }
  if (p.placeBuilt != null) u.placeBuilt = String(p.placeBuilt).trim();
  if (p.registeredOwner != null) u.registeredOwner = String(p.registeredOwner).trim();
  return u;
};

const mergeParticularsFromVessel = (vessel, extras) => {
  const base = extras?.particulars && typeof extras.particulars === 'object' ? { ...extras.particulars } : {};
  if (!vessel) return base;
  if (vessel.name != null) base.vesselName = vessel.name;
  if (vessel.imo != null) base.imoNumber = vessel.imo;
  if (vessel.mmsi != null) base.mmsi = vessel.mmsi;
  if (vessel.callSign != null) base.callSign = vessel.callSign;
  if (vessel.flagState != null) base.flagState = vessel.flagState;
  if (vessel.portOfRegistry != null) base.portOfRegistry = vessel.portOfRegistry;
  if (vessel.vesselType != null) base.vesselType = vessel.vesselType;
  if (vessel.classSociety != null) base.classSociety = vessel.classSociety;
  if (vessel.yearBuilt != null) base.yearBuilt = String(vessel.yearBuilt);
  if (vessel.placeBuilt != null) base.placeBuilt = vessel.placeBuilt;
  if (vessel.registeredOwner != null) base.registeredOwner = vessel.registeredOwner;
  return base;
};

// GET extended particulars + lists (vessel portal)
router.get('/particulars', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    if (!vesselId) {
      return res.status(400).json({ message: 'Vessel not linked to user' });
    }
    const vessel = await Vessel.findById(vesselId).lean();
    if (!vessel) {
      return res.status(404).json({ message: 'Vessel not found' });
    }
    const extras = vessel.vesselPortalExtras && typeof vessel.vesselPortalExtras === 'object' ? vessel.vesselPortalExtras : {};
    res.json({
      particulars: mergeParticularsFromVessel(vessel, extras),
      documents: Array.isArray(extras.documents) ? extras.documents : [],
      certificates: Array.isArray(extras.certificates) ? extras.certificates : [],
      equipment: Array.isArray(extras.equipment) ? extras.equipment : [],
      portCalls: Array.isArray(extras.portCalls) ? extras.portCalls : []
    });
  } catch (error) {
    console.error('Get vessel particulars error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT save particulars + optional lists (full replace for arrays when provided)
router.put('/particulars', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    if (!vesselId) {
      return res.status(400).json({ message: 'Vessel not linked to user' });
    }
    const { particulars, documents, certificates, equipment, portCalls } = req.body || {};
    const vessel = await Vessel.findById(vesselId);
    if (!vessel) {
      return res.status(404).json({ message: 'Vessel not found' });
    }

    const core = buildVesselCoreUpdateFromParticulars(particulars);
    Object.assign(vessel, core);

    const prev = vessel.vesselPortalExtras && typeof vessel.vesselPortalExtras === 'object' ? vessel.vesselPortalExtras : {};
    const next = { ...prev, particulars: particulars && typeof particulars === 'object' ? particulars : prev.particulars || {} };
    if (documents !== undefined) next.documents = Array.isArray(documents) ? documents : [];
    if (certificates !== undefined) next.certificates = Array.isArray(certificates) ? certificates : [];
    if (equipment !== undefined) next.equipment = Array.isArray(equipment) ? equipment : [];
    if (portCalls !== undefined) next.portCalls = Array.isArray(portCalls) ? portCalls : [];
    vessel.vesselPortalExtras = next;

    await vessel.save();
    res.json({
      message: 'Vessel particulars saved',
      particulars: mergeParticularsFromVessel(vessel.toObject(), vessel.vesselPortalExtras),
      documents: vessel.vesselPortalExtras.documents || [],
      certificates: vessel.vesselPortalExtras.certificates || [],
      equipment: vessel.vesselPortalExtras.equipment || [],
      portCalls: vessel.vesselPortalExtras.portCalls || []
    });
  } catch (error) {
    console.error('Put vessel particulars error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST document file + metadata (S3); appends to documents list
router.post('/particulars/documents', upload.single('file'), async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    if (!vesselId) {
      return res.status(400).json({ message: 'Vessel not linked to user' });
    }
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No file uploaded' });
    }
    const docName = String(req.body.docName || '').trim();
    if (!docName) {
      return res.status(400).json({ message: 'Document name is required' });
    }
    const category = String(req.body.category || 'Technical').trim() || 'Technical';
    const version = String(req.body.version || '').trim() || 'v1.0';
    const uploadedBy = String(req.body.uploadedBy || '').trim() || req.user?.fullName || 'Master';
    const dateRaw = String(req.body.date || '').trim();
    const displayDate = dateRaw
      ? (() => {
          try {
            const d = new Date(dateRaw + 'T12:00:00');
            return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
          } catch {
            return dateRaw;
          }
        })()
      : new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

    const folder = `vessel-documents/${vesselId}`;
    const uploadResult = await uploadToS3(
      req.file.buffer,
      req.file.originalname || docName,
      req.file.mimetype || 'application/octet-stream',
      folder
    );

    const sizeLabel = (() => {
      const bytes = uploadResult.size || req.file.size;
      if (bytes == null) return '—';
      if (bytes === 0) return '0 B';
      const u = ['B', 'KB', 'MB', 'GB'];
      let i = 0;
      let n = bytes;
      while (n >= 1024 && i < u.length - 1) {
        n /= 1024;
        i += 1;
      }
      return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
    })();

    const docRow = {
      id: `doc-${Date.now()}`,
      name: docName,
      category,
      version,
      uploadedBy,
      date: displayDate,
      size: sizeLabel,
      fileUrl: uploadResult.fileUrl,
      mimeType: uploadResult.mimeType || req.file.mimetype,
      uploadedAt: new Date().toISOString()
    };

    const vessel = await Vessel.findById(vesselId);
    if (!vessel) {
      return res.status(404).json({ message: 'Vessel not found' });
    }
    const prev = vessel.vesselPortalExtras && typeof vessel.vesselPortalExtras === 'object' ? vessel.vesselPortalExtras : {};
    const docs = Array.isArray(prev.documents) ? [...prev.documents] : [];
    docs.push(docRow);
    vessel.vesselPortalExtras = { ...prev, documents: docs };
    await vessel.save();

    res.status(201).json({ message: 'Document uploaded', document: docRow, documents: docs });
  } catch (error) {
    console.error('Upload vessel document error:', error);
    res.status(500).json({ message: error.message || 'Failed to upload document' });
  }
});

const CERT_FILE_MIME_OK = (mime) => {
  const m = String(mime || '').toLowerCase();
  if (m === 'application/pdf') return true;
  return /^image\/(jpeg|png|gif|webp)$/.test(m);
};

// POST multiple certificate scans (PDF + images) — S3 only; client merges URLs into certificate rows via PUT
router.post('/particulars/certificate-files', upload.array('files', 25), async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    if (!vesselId) {
      return res.status(400).json({ message: 'Vessel not linked to user' });
    }
    const files = req.files || [];
    if (!files.length) {
      return res.status(400).json({ message: 'No files uploaded' });
    }
    const bad = files.find((f) => !CERT_FILE_MIME_OK(f.mimetype));
    if (bad) {
      return res.status(400).json({
        message: 'Only PDF and images (JPEG, PNG, GIF, WebP) are allowed for certificate uploads'
      });
    }
    const folder = `vessel-certificates/${vesselId}`;
    const out = [];
    for (const file of files) {
      const uploadResult = await uploadToS3(
        file.buffer,
        file.originalname || 'certificate',
        file.mimetype || 'application/octet-stream',
        folder
      );
      out.push({
        originalName: file.originalname || uploadResult.fileName,
        fileName: uploadResult.fileName,
        fileUrl: uploadResult.fileUrl,
        mimeType: uploadResult.mimeType || file.mimetype,
        size: uploadResult.size ?? file.size
      });
    }
    res.status(201).json({ message: 'Files uploaded', files: out });
  } catch (error) {
    console.error('Upload certificate files error:', error);
    res.status(500).json({ message: error.message || 'Failed to upload certificate files' });
  }
});

// ==================== VESSEL USER PROFILE ====================

// Get current vessel user profile (includes profileImageUrl)
router.get('/profile', async (req, res) => {
  try {
    const vesselUser = await VesselUser.findById(req.user._id)
      .select('-password')
      .populate('vessel', 'name');
    if (!vesselUser) {
      return res.status(404).json({ message: 'Profile not found' });
    }
    res.json({
      _id: vesselUser._id,
      email: vesselUser.email,
      fullName: vesselUser.fullName,
      role: vesselUser.role,
      vessel: vesselUser.vessel,
      profileImageUrl: vesselUser.profileImageUrl || null,
      profileBannerUrl: vesselUser.profileBannerUrl || null,
      lastLogin: vesselUser.lastLogin,
      createdAt: vesselUser.createdAt
    });
  } catch (error) {
    console.error('Get vessel profile error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Upload profile image (avatar) - saves to S3 and updates VesselUser.profileImageUrl
router.post('/profile/avatar', upload.single('avatar'), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No image file uploaded' });
    }
    const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowedTypes.includes(req.file.mimetype)) {
      return res.status(400).json({ message: 'Invalid file type. Allowed: JPEG, PNG, GIF, WebP' });
    }
    const { replaceUserProfileMedia, buildProfileMediaResponse } = require('../services/profileMediaService');
    const uploadResult = await replaceUserProfileMedia({
      Model: VesselUser,
      userId: req.user._id,
      portal: 'vessel',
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
    console.error('Upload vessel profile avatar error:', error);
    res.status(500).json({ message: error.message || 'Failed to upload profile image' });
  }
});

router.post('/profile/banner', upload.single('banner'), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No image file uploaded' });
    }

    const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowedTypes.includes(req.file.mimetype)) {
      return res.status(400).json({ message: 'Invalid file type. Allowed: JPEG, PNG, GIF, WebP' });
    }

    const { replaceUserProfileMedia, buildProfileMediaResponse } = require('../services/profileMediaService');
    const uploadResult = await replaceUserProfileMedia({
      Model: VesselUser,
      userId: req.user._id,
      portal: 'vessel',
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
    console.error('Upload vessel profile banner error:', error);
    res.status(500).json({ message: error.message || 'Failed to upload profile banner' });
  }
});

router.post('/profile/banner-predefined', async (req, res) => {
  try {
    const { bannerUrl } = req.body;

    if (!bannerUrl) {
      return res.status(400).json({ message: 'Banner URL is required' });
    }

    const { replaceUserProfileBannerWithUrl } = require('../services/profileMediaService');
    const result = await replaceUserProfileBannerWithUrl({
      Model: VesselUser,
      userId: req.user._id,
      bannerUrl,
    });

    res.json({
      message: 'Profile banner updated successfully',
      ...result,
    });
  } catch (error) {
    console.error('Update vessel predefined banner error:', error);
    res.status(500).json({ message: 'Failed to update banner' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Crew Contract login lookup — used by the vessel "Login as Crew" modal.
// The crew member enters the contract ID their crewing officer generated,
// and we return the contract record (or 404) for the frontend to grant access.
// Optional ?rank=&vessel= query params enforce that only the contract's rank
// on the matching vessel may sign in.
// ─────────────────────────────────────────────────────────────────────────────
const CrewContract = require('../models/CrewContract');
const PmsSession = require('../models/PmsSession');

const normalizeCrewRankKey = (rank) => {
  const key = String(rank || '')
    .trim()
    .toLowerCase()
    .replace(/[_-]/g, ' ')
    .replace(/\s+/g, ' ');
  const aliases = {
    master: 'master',
    captain: 'master',
    'master (captain)': 'master',
    'chief engineer': 'chief engineer',
    'c/e': 'chief engineer',
    'chief officer': 'chief officer',
    'c/o': 'chief officer',
    'chief mate': 'chief officer',
    '2nd engineer': '2nd engineer',
    'second engineer': '2nd engineer',
    '2/e': '2nd engineer',
    '3rd engineer': '3rd engineer',
    'third engineer': '3rd engineer',
    '3/e': '3rd engineer',
    '2nd officer': '2nd officer',
    'second officer': '2nd officer',
    '2/o': '2nd officer',
    '2nd mate': '2nd officer',
    '3rd officer': '3rd officer',
    'third officer': '3rd officer',
    '3/o': '3rd officer',
    '3rd mate': '3rd officer',
    eto: 'eto',
    bosun: 'bosun',
    'ab/os': 'ab/os',
    ab: 'ab/os',
    os: 'ab/os',
    'able seaman': 'ab/os',
    'oiler/wiper': 'oiler/wiper',
    oiler: 'oiler/wiper',
    wiper: 'oiler/wiper',
    'cook/steward': 'cook/steward',
    cook: 'cook/steward',
    steward: 'cook/steward',
  };
  return aliases[key] || key;
};

const ranksMatch = (a, b) => normalizeCrewRankKey(a) === normalizeCrewRankKey(b);

const vesselsMatch = (a, b) => {
  const left = String(a || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const right = String(b || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!left || !right) return false;
  return left === right;
};

async function findLoginContract(contractId) {
  const id = String(contractId || '').trim().toUpperCase();
  if (!id) return null;

  const [doc, assignment] = await Promise.all([
    CrewContract.findOne({ contractId: id }).lean(),
    CrewAssignment.findOne({ contractReference: id }).populate('vessel', 'name').lean(),
  ]);
  if (!doc && !assignment) return null;

  const vesselRef = assignment?.vessel;
  const vesselId = vesselRef && typeof vesselRef === 'object'
    ? vesselRef._id
    : vesselRef;

  return {
    contractId: id,
    crewMember: assignment?.crewMember || doc?.crewMember || '',
    crewMemberFull: assignment?.crewMember || doc?.crewMemberFull || doc?.crewMember || '',
    rank: assignment?.rank || doc?.rank || '',
    vessel: assignment?.vesselName || vesselRef?.name || doc?.vessel || '',
    vesselId: vesselId ? String(vesselId) : '',
    startDate: doc?.startDate || assignment?.joiningDate || null,
    endDate: doc?.endDate || assignment?.expectedSignOffDate || null,
    status: doc?.status || assignment?.status || '',
  };
}

const formatPmsSession = (doc) => ({
  id: doc._id,
  sessionToken: doc.sessionToken,
  contractId: doc.contractId || '',
  crewMember: doc.crewMemberFull || doc.crewMember || '',
  crewMemberFull: doc.crewMemberFull || doc.crewMember || '',
  rank: doc.rank || '',
  vessel: doc.vessel || '',
  vesselId: doc.vesselId || null,
  status: doc.status,
  loginAt: doc.loginAt,
  logoutAt: doc.logoutAt,
  loginType: doc.loginType,
  lastActivityAt: doc.lastActivityAt,
  ipAddress: doc.ipAddress || null,
  userAgent: doc.userAgent || null,
  contractStatus: doc.contractStatus || '',
  contractStartDate: doc.contractStartDate || null,
  contractEndDate: doc.contractEndDate || null,
  activities: Array.isArray(doc.activities)
    ? doc.activities.map((row) => ({
        action: row.action || '',
        label: row.label || '',
        details: row.details || '',
        at: row.at,
      }))
    : [],
});

const formatPmsVesselProfile = (doc) => {
  if (!doc) return null;
  return {
    id: doc._id,
    name: doc.name || '',
    imo: doc.imo || '',
    mmsi: doc.mmsi || '',
    callSign: doc.callSign || '',
    flagState: doc.flagState || '',
    portOfRegistry: doc.portOfRegistry || '',
    vesselType: doc.vesselType || '',
    classSociety: doc.classSociety || '',
    yearBuilt: doc.yearBuilt || null,
    status: doc.status || '',
  };
};

const buildLoginActivity = (at = new Date()) => ({
  action: 'pms_login',
  label: 'PMS Login',
  details: 'Launched TechDex PMS via OPEN PMS',
  at,
});

const buildLogoutActivity = (at = new Date()) => ({
  action: 'pms_logout',
  label: 'PMS Logout',
  details: 'PMS session ended',
  at,
});

router.post('/pms-sessions', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    if (!vesselId) {
      return res.status(400).json({ ok: false, message: 'Vessel context is required.' });
    }

    const {
      contractId = '',
      crewMember = '',
      crewMemberFull = '',
      rank = '',
      vessel = '',
      loginType = 'pms_launch',
    } = req.body || {};

    const vesselDoc = await Vessel.findById(vesselId).select('name').lean();
    const sessionToken = crypto.randomUUID();
    const loginAt = new Date();
    const normalizedContractId = String(contractId || '').trim().toUpperCase();
    const contractDoc = normalizedContractId
      ? await CrewContract.findOne({ contractId: normalizedContractId }).lean()
      : null;

    const session = await PmsSession.create({
      sessionToken,
      contractId: normalizedContractId,
      crewMember: String(crewMember || '').trim(),
      crewMemberFull: String(crewMemberFull || crewMember || '').trim(),
      rank: String(rank || '').trim(),
      vessel: String(vessel || vesselDoc?.name || '').trim(),
      vesselId,
      loginType: loginType === 'crew_portal' ? 'crew_portal' : 'pms_launch',
      status: 'online',
      loginSuccess: true,
      loginAt,
      lastActivityAt: loginAt,
      ipAddress: req.ip || req.connection?.remoteAddress || null,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 500) || null,
      contractStatus: contractDoc?.status || '',
      contractStartDate: contractDoc?.startDate || null,
      contractEndDate: contractDoc?.endDate || null,
      activities: [buildLoginActivity(loginAt)],
    });

    res.status(201).json({ ok: true, session: formatPmsSession(session) });
  } catch (error) {
    console.error('PMS session create error:', error);
    res.status(500).json({ ok: false, message: 'Unable to record PMS login.' });
  }
});

router.patch('/pms-sessions/:sessionToken/logout', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    const sessionToken = String(req.params.sessionToken || '').trim();
    if (!sessionToken) {
      return res.status(400).json({ ok: false, message: 'Session token is required.' });
    }

    const query = { sessionToken };
    if (vesselId) query.vesselId = vesselId;

    const logoutAt = new Date();
    const session = await PmsSession.findOneAndUpdate(
      query,
      {
        $set: {
          status: 'offline',
          logoutAt,
          lastActivityAt: logoutAt,
        },
        $push: { activities: buildLogoutActivity(logoutAt) },
      },
      { new: true }
    );

    if (!session) {
      return res.status(404).json({ ok: false, message: 'PMS session not found.' });
    }

    res.json({ ok: true, session: formatPmsSession(session) });
  } catch (error) {
    console.error('PMS session logout error:', error);
    res.status(500).json({ ok: false, message: 'Unable to record PMS logout.' });
  }
});

router.get('/pms-sessions/stats', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    if (!vesselId) {
      return res.status(400).json({ ok: false, message: 'Vessel context is required.' });
    }

    const baseQuery = { vesselId, loginType: 'pms_launch' };
    const [totalLogins, activeSessions, vesselRows] = await Promise.all([
      PmsSession.countDocuments(baseQuery),
      PmsSession.countDocuments({ ...baseQuery, status: 'online' }),
      PmsSession.distinct('vessel', baseQuery),
    ]);

    res.json({
      ok: true,
      stats: {
        totalLogins,
        activeSessions,
        totalVessels: vesselRows.filter(Boolean).length,
      },
    });
  } catch (error) {
    console.error('PMS session stats error:', error);
    res.status(500).json({ ok: false, message: 'Unable to load PMS session stats.' });
  }
});

router.get('/pms-sessions/:sessionToken', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    const sessionToken = String(req.params.sessionToken || '').trim();
    if (!sessionToken) {
      return res.status(400).json({ ok: false, message: 'Session token is required.' });
    }

    const query = { sessionToken, loginType: 'pms_launch' };
    if (vesselId) query.vesselId = vesselId;

    const session = await PmsSession.findOne(query).lean();
    if (!session) {
      return res.status(404).json({ ok: false, message: 'PMS session not found.' });
    }

    const vesselDoc = session.vesselId
      ? await Vessel.findById(session.vesselId)
          .select('name imo mmsi callSign flagState portOfRegistry vesselType classSociety yearBuilt status')
          .lean()
      : null;

    let contract = null;
    if (session.contractId) {
      const contractDoc = await CrewContract.findOne({ contractId: session.contractId }).lean();
      if (contractDoc) {
        contract = {
          contractId: contractDoc.contractId,
          crewMember: contractDoc.crewMember,
          crewMemberFull: contractDoc.crewMemberFull,
          rank: contractDoc.rank,
          vessel: contractDoc.vessel,
          status: contractDoc.status,
          startDate: contractDoc.startDate,
          endDate: contractDoc.endDate,
        };
      }
    }

    const formatted = formatPmsSession(session);
    if (!formatted.activities.length) {
      formatted.activities = [
        buildLoginActivity(session.loginAt),
        ...(session.logoutAt ? [buildLogoutActivity(session.logoutAt)] : []),
      ];
    }

    res.json({
      ok: true,
      session: formatted,
      vesselProfile: formatPmsVesselProfile(vesselDoc),
      contract,
    });
  } catch (error) {
    console.error('PMS session detail error:', error);
    res.status(500).json({ ok: false, message: 'Unable to load PMS session details.' });
  }
});

router.delete('/pms-sessions/:sessionToken', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    const sessionToken = String(req.params.sessionToken || '').trim();
    if (!sessionToken) {
      return res.status(400).json({ ok: false, message: 'Session token is required.' });
    }

    const query = { sessionToken, loginType: 'pms_launch' };
    if (vesselId) query.vesselId = vesselId;

    const session = await PmsSession.findOneAndDelete(query);
    if (!session) {
      return res.status(404).json({ ok: false, message: 'PMS session not found.' });
    }

    res.json({ ok: true, sessionToken });
  } catch (error) {
    console.error('PMS session delete error:', error);
    res.status(500).json({ ok: false, message: 'Unable to delete PMS session.' });
  }
});

router.get('/pms-sessions', async (req, res) => {
  try {
    const vesselId = getVesselId(req.user);
    if (!vesselId) {
      return res.status(400).json({ ok: false, message: 'Vessel context is required.' });
    }

    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const sessions = await PmsSession.find({ vesselId, loginType: 'pms_launch' })
      .sort({ loginAt: -1 })
      .limit(limit)
      .lean();

    const vesselNames = new Set(sessions.map((row) => row.vessel).filter(Boolean));
    const activeSessions = sessions.filter((row) => row.status === 'online').length;

    res.json({
      ok: true,
      sessions: sessions.map(formatPmsSession),
      stats: {
        totalLogins: sessions.length,
        activeSessions,
        totalVessels: vesselNames.size,
      },
    });
  } catch (error) {
    console.error('PMS session list error:', error);
    res.status(500).json({ ok: false, message: 'Unable to load PMS login history.' });
  }
});

router.get('/crew-contracts/lookup/:contractId', async (req, res) => {
  try {
    const id = String(req.params.contractId || '').trim().toUpperCase();
    if (!id) {
      return res.status(400).json({ ok: false, message: 'Contract ID is required.' });
    }
    const contract = await findLoginContract(id);
    if (!contract) {
      return res.status(404).json({ ok: false, message: 'Invalid credentials' });
    }

    const selectedRank = String(req.query.rank || '').trim();
    const vesselName = String(req.query.vessel || req.user?.vessel?.name || '').trim();
    const portalVesselId = String(getVesselId(req.user) || req.query.vesselId || '');

    if (!selectedRank || !contract.rank || !ranksMatch(contract.rank, selectedRank)) {
      return res.status(403).json({
        ok: false,
        code: 'rank-mismatch',
        message: contract.rank
          ? `This Contract ID is assigned to "${contract.rank}" on ${contract.vessel || 'the selected vessel'}. You selected "${selectedRank || 'no rank'}". Please choose the correct rank and try again.`
          : 'This contract has no rank. Open the contract and choose the rank before signing in.',
      });
    }

    const sameVessel = (
      (contract.vesselId && portalVesselId && contract.vesselId === portalVesselId)
      || vesselsMatch(contract.vessel, vesselName)
    );
    if (!sameVessel) {
      return res.status(403).json({
        ok: false,
        code: 'vessel-mismatch',
        message: contract.vessel
          ? `This Contract ID belongs to vessel "${contract.vessel}", not "${vesselName || 'this vessel'}". Sign in from that vessel.`
          : 'This contract is not linked to a vessel. Choose the vessel on the contract before signing in.',
      });
    }

    res.json({
      ok: true,
      contract: {
        id: contract.contractId,
        contractId: contract.contractId,
        crewMember: contract.crewMember,
        crewMemberFull: contract.crewMemberFull,
        rank: contract.rank,
        vessel: contract.vessel,
        vesselId: contract.vesselId,
        startDate: contract.startDate
          ? new Date(contract.startDate).toISOString().slice(0, 10)
          : '',
        endDate: contract.endDate
          ? new Date(contract.endDate).toISOString().slice(0, 10)
          : '',
        status: contract.status,
      },
    });
  } catch (error) {
    console.error('Crew contract lookup error:', error);
    res.status(500).json({ ok: false, message: 'Server error' });
  }
});

module.exports = router;
