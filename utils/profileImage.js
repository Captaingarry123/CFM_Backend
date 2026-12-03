/**
 * Brand / legacy Crewdex logos must never be returned as a user profile photo.
 */
const BRAND_PROFILE_IMAGE_PATTERNS = [
  /logoo(\.|$)/i,
  /crewdex[-_.]?logo/i,
  /\/crewdex\.png(?:\?|$)/i,
  /\/logo_dex\.png(?:\?|$)/i,
  /\/logo-main1\.png(?:\?|$)/i,
  /\/logo\.png(?:\?|$)/i,
  /\/dexcentral\.png(?:\?|$)/i,
  /\/images\/logo\.png(?:\?|$)/i,
  /\/favicon\.ico(?:\?|$)/i,
  /\/darkml\.jpe?g(?:\?|$)/i,
  /powered[-_\s]?by[-_\s]?charter/i,
];

function sanitizeProfileImageUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (BRAND_PROFILE_IMAGE_PATTERNS.some((re) => re.test(trimmed))) {
    return null;
  }
  return trimmed;
}

module.exports = { sanitizeProfileImageUrl };
