const Admin = require('../models/Admin');
const VesselUser = require('../models/VesselUser');
const Client = require('../models/Client');
const Staff = require('../models/Staff');

const PORTAL_MODELS = {
  admin: Admin,
  vessel: VesselUser,
  client: Client,
  staff: Staff,
};

const VALID_PORTALS = Object.keys(PORTAL_MODELS);
const VALID_ASSETS = ['avatar', 'banner'];

function toBuffer(value) {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return value;

  if (value._bsontype === 'Binary' && value.buffer) {
    return Buffer.from(value.buffer);
  }

  if (value.buffer instanceof Uint8Array || Buffer.isBuffer(value.buffer)) {
    return Buffer.from(value.buffer);
  }

  if (value instanceof Uint8Array) {
    return Buffer.from(value);
  }

  if (value.type === 'Buffer' && Array.isArray(value.data)) {
    return Buffer.from(value.data);
  }

  try {
    const converted = Buffer.from(value);
    return converted.length ? converted : null;
  } catch {
    return null;
  }
}

function getModelForPortal(portal) {
  const Model = PORTAL_MODELS[portal];
  if (!Model) {
    throw new Error(`Unsupported profile portal: ${portal}`);
  }
  return Model;
}

function getProfileMediaFields(assetType) {
  if (assetType === 'banner') {
    return {
      urlField: 'profileBannerUrl',
      dataField: 'profileBannerData',
      mimeField: 'profileBannerMimeType',
      legacyKeyField: 'profileBannerS3Key',
    };
  }
  return {
    urlField: 'profileImageUrl',
    dataField: 'profileImageData',
    mimeField: 'profileImageMimeType',
    legacyKeyField: 'profileImageS3Key',
  };
}

function buildProfileMediaPath(portal, userId, assetType, version = Date.now()) {
  const asset = assetType === 'banner' ? 'banner' : 'avatar';
  const params = new URLSearchParams({
    portal: String(portal),
    userId: String(userId),
    asset,
    v: String(version),
  });
  return `/media/profile-image?${params.toString()}`;
}

function buildProfileMediaResponse(assetType, uploadResult) {
  const isBanner = assetType === 'banner';
  return {
    ...(isBanner
      ? { profileBannerUrl: uploadResult.fileUrl }
      : { profileImageUrl: uploadResult.fileUrl }),
  };
}

/**
 * Save profile avatar/banner bytes on the user document in MongoDB.
 * Replacing an image overwrites the previous buffer in the same document.
 */
async function replaceUserProfileMedia({
  Model,
  userId,
  portal = 'admin',
  assetType = 'avatar',
  fileBuffer,
  fileName,
  mimeType,
}) {
  if (!fileBuffer || !fileBuffer.length) {
    throw new Error('No image data to upload');
  }
  if (!userId) {
    throw new Error('Missing user id for profile media upload');
  }

  const { urlField, dataField, mimeField, legacyKeyField } = getProfileMediaFields(assetType);
  const version = Date.now();
  const apiPath = buildProfileMediaPath(portal, userId, assetType, version);
  const updatedAtField = assetType === 'banner' ? 'profileBannerUpdatedAt' : 'profileImageUpdatedAt';

  const normalizedBuffer = Buffer.isBuffer(fileBuffer) ? fileBuffer : Buffer.from(fileBuffer);

  await Model.updateOne(
    { _id: userId },
    {
      $set: {
        [dataField]: normalizedBuffer,
        [mimeField]: mimeType || 'image/jpeg',
        [urlField]: apiPath,
        [updatedAtField]: new Date(version),
      },
      $unset: {
        [legacyKeyField]: '',
      },
    }
  );

  const saved = await loadProfileMediaFromDb({ portal, userId, assetType });
  if (!saved?.buffer?.length) {
    throw new Error('Failed to persist profile image in database');
  }

  console.log(
    `[PROFILE MEDIA] ${portal} ${assetType} saved in MongoDB for user ${userId} (${saved.buffer.length} bytes)`
  );

  return {
    fileUrl: apiPath,
    mimeType: mimeType || 'image/jpeg',
    size: fileBuffer.length,
    fileName: fileName || `${assetType}-${userId}`,
  };
}

/**
 * Use an external/predefined banner URL and remove any stored banner bytes.
 */
async function replaceUserProfileBannerWithUrl({ Model, userId, bannerUrl }) {
  await Model.updateOne(
    { _id: userId },
    {
      $set: { profileBannerUrl: bannerUrl },
      $unset: {
        profileBannerData: '',
        profileBannerMimeType: '',
        profileBannerS3Key: '',
      },
    }
  );

  console.log(`[PROFILE MEDIA] External banner set for user ${userId}`);

  return { profileBannerUrl: bannerUrl };
}

/**
 * Load profile media bytes from MongoDB for streaming to the client.
 */
async function loadProfileMediaFromDb({ portal, userId, assetType }) {
  if (!VALID_PORTALS.includes(portal)) {
    throw new Error('Invalid profile portal');
  }
  if (!VALID_ASSETS.includes(assetType)) {
    throw new Error('Invalid profile asset type');
  }

  const Model = getModelForPortal(portal);
  const { dataField, mimeField } = getProfileMediaFields(assetType);
  const user = await Model.findById(userId).select(`+${dataField} +${mimeField}`);

  if (!user) {
    return null;
  }

  const buffer = toBuffer(user.get(dataField));
  if (!buffer?.length) {
    console.warn(`[PROFILE MEDIA] No ${assetType} bytes found for ${portal} user ${userId}`);
    return null;
  }

  return {
    buffer,
    contentType: user.get(mimeField) || 'image/jpeg',
    contentLength: buffer.length,
  };
}

module.exports = {
  replaceUserProfileMedia,
  replaceUserProfileBannerWithUrl,
  loadProfileMediaFromDb,
  buildProfileMediaResponse,
  buildProfileMediaPath,
  VALID_PORTALS,
  VALID_ASSETS,
};
