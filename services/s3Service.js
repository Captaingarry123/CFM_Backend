const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
require('dotenv').config();

// Initialize S3 client
const s3Client = new S3Client({
  region: process.env.AWS_REGION || 'eu-north-1',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

const BUCKET_NAME = process.env.AWS_BUCKET_NAME || 'cfm-bucket-files';

function toUserFriendlyUploadError(error) {
  const status = error?.$metadata?.httpStatusCode || error?.statusCode;
  const raw = String(error?.message || '');

  if (
    status === 403 ||
    /access denied|forbidden|not authorized|authorization/i.test(raw) ||
    /EntityReplacer|Deserialization error/i.test(raw)
  ) {
    return 'We could not save your file. File storage access is not set up correctly — please ask your administrator to check AWS S3 permissions.';
  }

  if (status === 404 || /NoSuchBucket|bucket does not exist/i.test(raw)) {
    return 'File storage is not available right now. Please ask your administrator to verify the storage bucket settings.';
  }

  if (/Credentials|credential|Access Key/i.test(raw)) {
    return 'File storage credentials are missing or invalid. Please contact your administrator.';
  }

  if (/Network|ECONNREFUSED|ETIMEDOUT|timeout|getaddrinfo/i.test(raw)) {
    return 'Could not connect to file storage. Please check your internet connection and try again.';
  }

  if (/EntityTooLarge|too large|MaxMessageSize/i.test(raw)) {
    return 'This file is too large to upload. Please use a smaller file (maximum 25 MB).';
  }

  return 'We could not upload your file right now. Please try again in a moment or contact support if this continues.';
}

function wrapS3UploadError(error) {
  const userMessage = toUserFriendlyUploadError(error);
  const wrapped = new Error(userMessage);
  wrapped.code = 'S3_UPLOAD_FAILED';
  wrapped.statusCode = error?.$metadata?.httpStatusCode === 403 ? 503 : 500;
  return wrapped;
}

/**
 * Upload file to S3
 * @param {Buffer} fileBuffer - File buffer data
 * @param {String} fileName - Original file name
 * @param {String} mimeType - File MIME type
 * @param {String} folder - Optional folder path in S3 (e.g., 'documents', 'crew')
 * @returns {Promise<Object>} - Returns { fileUrl, fileName, mimeType, size }
 */
const uploadToS3 = async (fileBuffer, fileName, mimeType, folder = '', options = {}) => {
  try {
    // Generate unique file name to avoid conflicts
    const timestamp = Date.now();
    const sanitizedFileName = fileName.replace(/[^a-zA-Z0-9.-]/g, '_');
    const uniqueFileName = `${timestamp}_${sanitizedFileName}`;
    
    // Construct S3 key (path)
    const s3Key = folder ? `${folder}/${uniqueFileName}` : uniqueFileName;
    
    // Upload to S3
    const uploadParams = {
      Bucket: BUCKET_NAME,
      Key: s3Key,
      Body: fileBuffer,
      ContentType: mimeType,
      // Note: ACL 'public-read' may not work with newer S3 buckets
      // If bucket has Block Public Access enabled, remove ACL and use bucket policy instead
      // ACL: 'public-read',
    };

    // Optional content metadata - used by the Document Center to upload
    // gzip-compressed text files. S3 stores the encoding and the browser
    // transparently decompresses on download.
    if (options.contentEncoding) {
      uploadParams.ContentEncoding = options.contentEncoding;
    }
    if (options.contentDisposition) {
      uploadParams.ContentDisposition = options.contentDisposition;
    }

    const command = new PutObjectCommand(uploadParams);
    await s3Client.send(command);
    
    // Construct public URL
    const fileUrl = `https://${BUCKET_NAME}.s3.${process.env.AWS_REGION || 'eu-north-1'}.amazonaws.com/${s3Key}`;
    
    return {
      fileName: fileName, // Original file name
      fileUrl: fileUrl,
      mimeType: mimeType,
      size: fileBuffer.length,
      s3Key,
    };
  } catch (error) {
    console.error('S3 Upload Error:', error);
    throw wrapS3UploadError(error);
  }
};

/**
 * Delete an object from S3 by key. Never throws - returns { ok, error } so
 * callers can decide whether a failed cleanup should block the request.
 */
function parseS3KeyFromUrl(fileUrl, bucketName = BUCKET_NAME) {
  const loc = parseS3LocationFromUrl(fileUrl, bucketName);
  return loc?.key || null;
}

function parseS3LocationFromUrl(fileUrl, defaultBucket = BUCKET_NAME) {
  if (!fileUrl || typeof fileUrl !== 'string') return null;
  try {
    const url = new URL(fileUrl);
    const host = url.hostname || '';
    const path = decodeURIComponent(url.pathname.replace(/^\//, ''));

    if (host.includes('amazonaws.com')) {
      const virtualHosted = host.match(/^(.+)\.s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/i);
      if (virtualHosted?.[1]) {
        return { bucket: virtualHosted[1], key: path || null };
      }
      if (host.startsWith('s3.') || host.startsWith('s3-')) {
        const parts = path.split('/');
        if (parts[0]) {
          return { bucket: parts[0], key: parts.slice(1).join('/') || null };
        }
      }
      const parts = path.split('/');
      if (parts[0] === defaultBucket) {
        return { bucket: defaultBucket, key: parts.slice(1).join('/') || null };
      }
      return { bucket: defaultBucket, key: path || null };
    }

    if (host.startsWith(`${defaultBucket}.`)) {
      return { bucket: defaultBucket, key: path || null };
    }
  } catch {
    return null;
  }
  return null;
}

async function getObjectStream(s3Key, bucket = BUCKET_NAME) {
  if (!s3Key) {
    throw new Error('Missing S3 object key');
  }
  const command = new GetObjectCommand({
    Bucket: bucket || BUCKET_NAME,
    Key: s3Key,
  });
  const response = await s3Client.send(command);
  if (!response.Body) {
    throw new Error('Empty S3 object body');
  }
  return {
    stream: response.Body,
    contentType: response.ContentType || 'application/octet-stream',
    contentLength: response.ContentLength,
  };
}

async function getObjectStreamFromUrl(fileUrl) {
  const loc = parseS3LocationFromUrl(fileUrl);
  if (!loc?.key) {
    throw new Error('Could not resolve S3 key from file URL');
  }
  return getObjectStream(loc.key, loc.bucket || BUCKET_NAME);
}

const deleteFromS3 = async (s3Key) => {
  if (!s3Key) return { ok: false, error: 'Missing s3Key' };
  try {
    await s3Client.send(
      new DeleteObjectCommand({ Bucket: BUCKET_NAME, Key: s3Key })
    );
    return { ok: true };
  } catch (error) {
    console.error('S3 Delete Error:', error);
    return { ok: false, error: error.message };
  }
};

/**
 * Upload file and return standardized response
 * @param {Buffer} fileBuffer - File buffer data
 * @param {String} fileName - Original file name
 * @param {String} mimeType - File MIME type
 * @param {String} documentType - Document type (e.g., 'cv', 'passport')
 * @param {String} folder - Optional folder path in S3
 * @returns {Promise<Object>} - Standardized response format
 */
const uploadDocument = async (fileBuffer, fileName, mimeType, documentType, folder = 'documents') => {
  const uploadResult = await uploadToS3(fileBuffer, fileName, mimeType, folder);
  
  return {
    documentType: documentType,
    fileName: uploadResult.fileName,
    fileUrl: uploadResult.fileUrl,
    fileType: uploadResult.mimeType,
    fileSize: uploadResult.size,
    s3Key: uploadResult.s3Key,
    status: 'available',
  };
};

module.exports = {
  uploadToS3,
  uploadDocument,
  deleteFromS3,
  parseS3KeyFromUrl,
  parseS3LocationFromUrl,
  getObjectStream,
  getObjectStreamFromUrl,
  toUserFriendlyUploadError,
  s3Client,
  BUCKET_NAME,
};

