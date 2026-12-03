const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);
const axios = require('axios');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
require('dotenv').config();

async function run() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected to MongoDB');

  const staffs = await mongoose.connection.collection('staffs').find({}).toArray();
  const dpaStaff = staffs.find(s => /dpa/i.test(s.designation || ''));
  console.log('DPA Staff found:', dpaStaff?.fullName, dpaStaff?.email, 'Client:', dpaStaff?.client);

  if (!dpaStaff) {
    console.log('No DPA staff found');
    process.exit(0);
  }

  const token = jwt.sign(
    {
      id: dpaStaff.client,
      staffId: dpaStaff._id,
      type: 'client',
      role: 'dpa',
      loginRole: 'dpa',
      loginPortal: 'administration'
    },
    process.env.JWT_SECRET,
    { expiresIn: '1d' }
  );

  try {
    const res = await axios.get('http://localhost:5000/api/approvals?status=pending&mineOnly=false', {
      headers: { Authorization: 'Bearer ' + token }
    });
    console.log('GET /api/approvals?status=pending&mineOnly=false:');
    console.log('Count:', res.data?.data?.length);
    console.log('Items:', JSON.stringify(res.data?.data, null, 2));
  } catch (err) {
    console.error('API Error:', err.response?.data || err.message);
  }

  process.exit(0);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
