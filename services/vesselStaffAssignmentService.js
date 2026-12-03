/**
 * Vessel ↔ Staff assignment (Admin → Edit Staff → Assigned Vessels)
 * and crew vessel enrichment for directory screens.
 */
const mongoose = require('mongoose');
const Staff = require('../models/Staff');
const CrewContract = require('../models/CrewContract');
const CrewAssignment = require('../models/CrewAssignment');

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function normalizeVesselRefId(value) {
  if (!value) return '';
  if (typeof value === 'object') {
    return String(value._id || value.id || value.$oid || '').trim();
  }
  return String(value).trim();
}

function serializeStaffAssignmentMap(map) {
  const byVesselId = {};
  map.forEach((staffList, vesselId) => {
    byVesselId[vesselId] = {
      crewingManager: formatAssignedStaffLabel(staffList),
      assignedStaff: staffList,
    };
  });
  return byVesselId;
}

function formatContractEnd(date) {
  if (!date) return '';
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).replace(/ /g, '-');
}

/** vesselId → [{ fullName, designation, staffId }] */
async function buildVesselStaffAssignmentMap(clientId) {
  const clientOid = oid(clientId);
  if (!clientOid) return new Map();

  const staffRows = await Staff.find({
    client: clientOid,
    isActive: { $ne: false },
  })
    .select('fullName designation responsibilityVessel')
    .lean();

  const map = new Map();
  staffRows.forEach((staff) => {
    const vesselRefs = Array.isArray(staff.responsibilityVessel) ? staff.responsibilityVessel : [];
    vesselRefs.forEach((vesselRef) => {
      const key = normalizeVesselRefId(vesselRef);
      if (!key) return;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({
        staffId: String(staff._id),
        fullName: String(staff.fullName || '').trim(),
        designation: String(staff.designation || '').trim(),
      });
    });
  });
  return map;
}

function formatAssignedStaffLabel(staffList = []) {
  const names = staffList.map((s) => s.fullName).filter(Boolean);
  return names.length ? names.join(', ') : '';
}

/** Attach crewingManager + assignedStaff to fleet-vessels-stats rows. */
async function attachStaffAssignmentsToFleetVessels(clientId, vessels = []) {
  if (!Array.isArray(vessels) || !vessels.length) return vessels;
  const map = await buildVesselStaffAssignmentMap(clientId);
  return vessels.map((vessel) => {
    const vesselKey = normalizeVesselRefId(vessel._id || vessel.id);
    const staffList = map.get(vesselKey) || [];
    const crewingManager = formatAssignedStaffLabel(staffList);
    return {
      ...vessel,
      assignedStaff: staffList,
      crewingManager,
    };
  });
}

/** Lightweight map for portals when fleet payload lacks crewingManager (older builds). */
async function getVesselStaffAssignmentPayload(clientId) {
  const map = await buildVesselStaffAssignmentMap(clientId);
  return {
    byVesselId: serializeStaffAssignmentMap(map),
  };
}

/** Fill crew list vessel + contract end from contracts and active assignments. */
async function enrichCrewListWithVesselFields(clientId, crews = []) {
  if (!Array.isArray(crews) || !crews.length) return;

  try {
    const contracts = await CrewContract.find({
      client: clientId,
      status: { $in: ['Active', 'Upcoming', 'Pending Signature', 'Expiring'] },
    })
      .sort({ endDate: -1 })
      .lean();

    const byName = new Map();
    contracts.forEach((ct) => {
      const key = String(ct.crewMemberFull || ct.crewMember || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
      if (!key || byName.has(key)) return;
      byName.set(key, ct);
    });

    crews.forEach((crew) => {
      const key = String(crew.fullName || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const ct = byName.get(key);
      if (!ct) return;
      if (!crew.vessel && ct.vessel) crew.vessel = ct.vessel;
      if (!crew.contractEnd && ct.endDate) crew.contractEnd = formatContractEnd(ct.endDate);
      if (ct.vessel && (!crew.assignmentStatus || crew.assignmentStatus === 'Unassigned')) {
        crew.assignmentStatus = 'Assigned';
        if (crew.operationalStatus === 'available') crew.operationalStatus = 'onboard';
      }
    });
  } catch (err) {
    console.warn('[vessel-staff-assignment] contract enrich skipped', err.message);
  }

  try {
    const clientOid = oid(clientId);
    const crewIds = crews.map((crew) => oid(crew._id || crew.id)).filter(Boolean);
    if (!clientOid || !crewIds.length) return;

    const assignments = await CrewAssignment.find({
      client: clientOid,
      crew: { $in: crewIds },
      status: { $in: ['Active', 'Pending Joining', 'On Leave'] },
    })
      .populate('vessel', 'name registeredOwner')
      .sort({ updatedAt: -1 })
      .lean();

    const byCrewId = new Map();
    assignments.forEach((row) => {
      const cid = String(row.crew || '');
      if (!cid || byCrewId.has(cid)) return;
      byCrewId.set(cid, row);
    });

    crews.forEach((crew) => {
      const row = byCrewId.get(String(crew._id || crew.id));
      if (!row) return;

      const vesselObj = row.vessel && typeof row.vessel === 'object' ? row.vessel : null;
      const vesselName = String(row.vesselName || vesselObj?.name || '').trim();
      if (vesselName && !crew.vessel) crew.vessel = vesselName;
      if (vesselObj?._id) {
        crew.currentVessel = { _id: vesselObj._id, name: vesselName || vesselObj.name || '' };
        crew.vesselId = vesselObj._id;
      }
      if (vesselObj?.registeredOwner && !crew.vesselClient) {
        crew.vesselClient = vesselObj.registeredOwner;
      }
      if (!crew.contractEnd && row.expectedSignOffDate) {
        crew.contractEnd = formatContractEnd(row.expectedSignOffDate);
      }
      if (vesselName && crew.operationalStatus === 'available') {
        crew.operationalStatus = row.status === 'On Leave' ? 'on_leave' : 'onboard';
      }
    });
  } catch (err) {
    console.warn('[vessel-staff-assignment] assignment enrich skipped', err.message);
  }
}

module.exports = {
  buildVesselStaffAssignmentMap,
  formatAssignedStaffLabel,
  attachStaffAssignmentsToFleetVessels,
  getVesselStaffAssignmentPayload,
  enrichCrewListWithVesselFields,
};
