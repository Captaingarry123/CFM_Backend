const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');
const {
  crewSuptSections,
  crewingOfficerSections,
  crewingAssistantSections,
  crewingManagerSections,
  mdDirectorSections,
  hrDirectorSections,
  fleetDirectorSections
} = require('./generate_portal_sections');

dotenv.config({ path: path.join(__dirname, '../.env') });

const PortalConfig = require('../models/PortalConfig');

// Add order index sequentially to each section
function indexSections(list) {
  return list.map((sec, idx) => ({
    ...sec,
    order: idx + 1,
    isEnabled: sec.isEnabled !== false,
    isHidden: Boolean(sec.isHidden),
    isRemoved: Boolean(sec.isRemoved),
    features: sec.features || []
  }));
}

const PORTAL_UPDATES = {
  'crew-supt': indexSections(crewSuptSections),
  'crewing-officer': indexSections(crewingOfficerSections),
  'crewing-asst': indexSections(crewingAssistantSections),
  'crewing-manager': indexSections(crewingManagerSections),
  'md-director': indexSections(mdDirectorSections),
  'hr-director': indexSections(hrDirectorSections),
  'fleet-director': indexSections(fleetDirectorSections)
};

async function sync() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI missing');
    process.exit(1);
  }

  console.log('Connecting to MongoDB Atlas...');
  await mongoose.connect(uri);
  console.log('Connected to MongoDB Atlas.');

  for (const [portalId, newSections] of Object.entries(PORTAL_UPDATES)) {
    const portal = await PortalConfig.findOne({ portalId });
    if (!portal) {
      console.log(`Portal ${portalId} not found in DB! Skipping...`);
      continue;
    }

    // Preserve existing status for any section that was already toggled/removed
    const existingMap = new Map();
    (portal.sections || []).forEach(s => {
      existingMap.set(String(s.sectionId).toLowerCase(), s);
    });

    const mergedSections = newSections.map((s, idx) => {
      const existing = existingMap.get(String(s.sectionId).toLowerCase());
      if (existing) {
        return {
          sectionId: s.sectionId,
          name: s.name,
          path: s.path,
          category: s.category,
          icon: s.icon || existing.icon,
          order: idx + 1,
          isEnabled: existing.isEnabled !== undefined ? existing.isEnabled : true,
          isHidden: existing.isHidden !== undefined ? existing.isHidden : false,
          isRemoved: existing.isRemoved !== undefined ? existing.isRemoved : false,
          features: existing.features && existing.features.length > 0 ? existing.features : s.features
        };
      }
      return {
        ...s,
        order: idx + 1
      };
    });

    portal.sections = mergedSections;
    portal.markModified('sections');
    await portal.save();
    console.log(`Synced portal ${portalId} -> ${mergedSections.length} sections in sequence.`);
  }

  console.log('All HR & Crewing portal sections successfully synced to MongoDB Atlas!');
  await mongoose.disconnect();
}

sync().catch(err => {
  console.error('Sync failed:', err);
  process.exit(1);
});

