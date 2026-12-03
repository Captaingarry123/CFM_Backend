const zlib = require('zlib');
const { PDFDocument } = require('pdf-lib');

/**
 * Lightweight compression layer used by the Document Center before files hit
 * S3. Goal: shrink storage (and therefore S3 cost) without adding heavy
 * native deps. We rely on two cheap, dependency-free techniques:
 *
 *   1. gzip for text-based files (HTML, JSON, CSV, XML, SVG, source code, …)
 *      Typical savings: 70–90%. S3 stores `Content-Encoding: gzip` so the
 *      browser transparently decompresses on download.
 *   2. PDF re-save through pdf-lib with object streams enabled. Typical
 *      savings: 5–25% on PDFs that haven't already been linearised.
 *
 * Already-compressed binary files (images, office docs, zip, mp4, …) are
 * passed through untouched - re-gzipping them just wastes CPU.
 */

const TEXT_MIME_RE = /^(text\/|application\/(json|xml|javascript|x-javascript|ecmascript|rtf|x-yaml|sql|x-sh|atom\+xml|rss\+xml|xhtml\+xml|svg\+xml))/i;
const TEXT_EXT_RE = /\.(html?|htm|txt|csv|tsv|json|jsonl|xml|js|mjs|cjs|ts|tsx|jsx|css|scss|less|svg|log|md|markdown|yaml|yml|ini|conf|cfg|sql|sh|bat|ps1|env|gitignore)$/i;

const PDF_MIME = 'application/pdf';

const MIN_BYTES_FOR_GZIP = 1024; // <1 KB files: gzip overhead usually wins
const MIN_BYTES_FOR_PDF = 50 * 1024;
const ACCEPTABLE_RATIO = 0.95; // only keep compressed copy if ≥5% smaller

const isTextFile = (mimeType = '', fileName = '') =>
  TEXT_MIME_RE.test(mimeType) || TEXT_EXT_RE.test(fileName);

const isPdfFile = (mimeType = '', fileName = '') =>
  mimeType === PDF_MIME || /\.pdf$/i.test(fileName);

/**
 * @param {Buffer} buffer Original file bytes.
 * @param {String} mimeType MIME type (from multer).
 * @param {String} fileName Original file name (used for extension sniffing).
 * @returns {Promise<{
 *   buffer: Buffer,
 *   contentEncoding: ?String,
 *   originalSize: Number,
 *   compressedSize: Number,
 *   compression: 'none'|'gzip'|'pdf-restream',
 * }>}
 */
const compressBuffer = async (buffer, mimeType = '', fileName = '') => {
  const originalSize = buffer.length;
  const baseResult = {
    buffer,
    contentEncoding: null,
    originalSize,
    compressedSize: originalSize,
    compression: 'none',
  };

  if (!Buffer.isBuffer(buffer) || originalSize === 0) {
    return baseResult;
  }

  // PDF: try to re-stream via pdf-lib (modest gains, but cheap).
  if (isPdfFile(mimeType, fileName) && originalSize > MIN_BYTES_FOR_PDF) {
    try {
      const pdfDoc = await PDFDocument.load(buffer, {
        updateMetadata: false,
        ignoreEncryption: true,
      });
      const saved = await pdfDoc.save({
        useObjectStreams: true,
        addDefaultPage: false,
      });
      const newBuf = Buffer.from(saved);
      if (newBuf.length < originalSize * ACCEPTABLE_RATIO) {
        return {
          buffer: newBuf,
          contentEncoding: null,
          originalSize,
          compressedSize: newBuf.length,
          compression: 'pdf-restream',
        };
      }
    } catch (err) {
      // Encrypted / malformed PDFs - just store as-is.
      console.warn('[Compression] PDF re-save skipped:', err.message);
    }
    return baseResult;
  }

  // Text-ish files: gzip with max compression.
  if (isTextFile(mimeType, fileName) && originalSize >= MIN_BYTES_FOR_GZIP) {
    try {
      const gz = zlib.gzipSync(buffer, { level: zlib.constants.Z_BEST_COMPRESSION });
      if (gz.length < originalSize * ACCEPTABLE_RATIO) {
        return {
          buffer: gz,
          contentEncoding: 'gzip',
          originalSize,
          compressedSize: gz.length,
          compression: 'gzip',
        };
      }
    } catch (err) {
      console.warn('[Compression] gzip failed:', err.message);
    }
  }

  return baseResult;
};

module.exports = { compressBuffer };
