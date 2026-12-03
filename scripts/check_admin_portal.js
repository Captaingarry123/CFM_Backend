const mongoose = require('mongoose');
require('dotenv').config();

mongoose.connect(process.env.MONGODB_URI).then(async () => {
  const PortalConfig = require('../models/PortalConfig');
  const portals = await PortalConfig.find({}).select('portalId name path category sections').lean();
  console.log('All portals in DB:');
  for (const p of portals) {
    console.log(`- portalId: "${p.portalId}", name: "${p.name}", path: "${p.path}", sections: ${p.sections?.length}`);
  }

  const adminPortal = portals.find(p => p.portalId === 'admin' || p.portalId === 'admin-portal' || /admin/i.test(p.name));
  if (adminPortal) {
    console.log('\nAdmin Portal details:');
    console.log('portalId:', adminPortal.portalId);
    console.log('Sections:');
    for (const s of adminPortal.sections || []) {
      console.log(`  sectionId: "${s.sectionId}", name: "${s.name}", isRemoved: ${s.isRemoved}, isEnabled: ${s.isEnabled}, isHidden: ${s.isHidden}`);
    }
  }

  process.exit(0);
}).catch(err => {
  console.error(err);
  process.exit(1);
});

