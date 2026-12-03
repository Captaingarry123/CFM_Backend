/**
 * STEP 24 — Recruitment & Talent (Phase 1)
 * Mounted at /api/recruitment
 *
 *   GET  /api/recruitment                      Pipeline Overview / Candidate Review / Onboarding
 *   GET  /api/recruitment?status=open          Open Positions
 *   POST /api/recruitment                      Add Candidate (existing Officer UI write)
 *
 * Write: Senior Officer, Officer, HR Director
 * Read:  + Crew Manager
 *
 * Same Candidate collection (nested Interview) for every portal — no local copies.
 * Response: { ok: true, data } | { ok: false, error }
 */

const express = require('express');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  RECRUITMENT_WRITE_ROLES,
  RECRUITMENT_READ_ROLES,
  PENDING_SCREENING_VIEW_ROLES,
  COMPLETED_VIEW_ROLES,
  INTERVIEW_SCHEDULE_VIEW_ROLES,
  SHARED_ACROSS,
  roleAllowed,
  canAccessRecruitment,
  canWriteRecruitment,
  createCandidate,
  updateCandidate,
  listRecruitment,
  moveCandidateStage,
  scheduleInterview,
  listInterviewSchedule,
  recordInterviewOutcome,
  rejectCandidate,
  acceptCandidate,
  getRejectionReports,
  listAcceptedCandidates,
  saveScreening,
} = require('../services/recruitmentService');

const router = express.Router();

function recruitmentAuth(req, res, next) {
  const token = String(req.header('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return res.status(401).json({
      ok: false,
      error: 'Not authenticated',
      message: 'Not authenticated',
    });
  }
  const origJson = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 401) {
      return origJson({
        ok: false,
        error: 'Not authenticated',
        message: 'Not authenticated',
      });
    }
    return origJson(body);
  };
  return auth(req, res, next);
}

function getClientId(req) {
  if (req.userType === 'vessel') {
    const vessel = req.user?.vessel;
    if (vessel && typeof vessel === 'object') return vessel.client || null;
    return req.user?.client || null;
  }
  return req.user?._id || req.user?.client || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function getActor(req) {
  const vessel = req.user?.vessel;
  const vesselId = req.user?.vesselId
    || (vessel && typeof vessel === 'object' ? vessel._id || vessel.id : vessel)
    || req.user?.activeStaffVesselId
    || null;

  return {
    role: getRole(req),
    userType: req.userType || '',
    userId: req.user?._id || null,
    staffId: req.user?.staffId || null,
    staffName: req.user?.staffName || req.user?.fullName || req.user?.name || '',
    vesselId,
  };
}

function sendError(res, error, fallback) {
  const status = error.status || 500;
  const message = error.message || fallback;
  return res.status(status).json({
    ok: false,
    error: message,
    message,
  });
}

function wrapCandidate(candidate, extras = {}) {
  const cid = candidate?.candidateId || candidate?.id || candidate?._id;
  return {
    ok: true,
    data: {
      source: 'recruitment',
      collections: ['Candidate'],
      sharedCollection: true,
      sharedAcross: SHARED_ACROSS,
      candidate,
      candidateId: cid,
      interview: candidate?.interview || null,
      records: candidate ? [candidate] : [],
      ids: cid ? [cid] : [],
      ...candidate,
      ...extras.data,
    },
    candidate,
    candidateId: cid,
    ...extras.top,
  };
}

function designationAllows(req, kind) {
  const d = String(
    req.user?.staffDesignation || req.user?.designation || req.user?.role || ''
  ).toLowerCase();

  if (kind === 'write') {
    return (
      /senior\s*crewing|sr\.?\s*crewing|senior\s*officer/.test(d)
      || /crewing\s*officer|crew\s*officer/.test(d)
      || /hr\s*director|human\s*resources/.test(d)
    );
  }
  if (kind === 'read') {
    return (
      designationAllows(req, 'write')
      || /crewing\s*manager|crew\s*manager/.test(d)
      || /crew(ing)?\s*sup/.test(d)
      || /master|chief|hod/.test(d)
    );
  }
  if (kind === 'pending') {
    return (
      /senior\s*crewing|sr\.?\s*crewing|senior\s*officer/.test(d)
      || /crewing\s*officer|crew\s*officer/.test(d)
    );
  }
  if (kind === 'completed') {
    return (
      /senior\s*crewing|sr\.?\s*crewing|senior\s*officer/.test(d)
      || /crewing\s*officer|crew\s*officer/.test(d)
      || /hr\s*director|human\s*resources/.test(d)
      || /crewing\s*manager|crew\s*manager/.test(d)
    );
  }
  if (kind === 'interview') {
    return (
      /hr\s*director|human\s*resources/.test(d)
      || /crewing\s*manager|crew\s*manager/.test(d)
      || /crew(ing)?\s*sup/.test(d)
      || /senior\s*crewing|sr\.?\s*crewing|senior\s*officer/.test(d)
      || /crewing\s*officer|crew\s*officer/.test(d)
    );
  }
  return false;
}

function assertWrite(req, res) {
  const role = getRole(req);
  if (req.userType === 'admin') return true;
  if (
    canWriteRecruitment(role)
    || roleAllowed(role, RECRUITMENT_WRITE_ROLES)
    || designationAllows(req, 'write')
  ) {
    return true;
  }
  res.status(403).json({
    ok: false,
    error: 'Role not permitted for this action',
    message: 'Role not permitted for this action',
    requiredRoles: RECRUITMENT_WRITE_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertRead(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (
    canAccessRecruitment(role)
    || roleAllowed(role, RECRUITMENT_READ_ROLES)
    || designationAllows(req, 'read')
    || req.userType === 'vessel'
  ) {
    return true;
  }
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Recruitment & Talent data',
    message: 'Not authorized to view Recruitment & Talent data',
    requiredRoles: RECRUITMENT_READ_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertPendingScreeningView(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (
    roleAllowed(role, PENDING_SCREENING_VIEW_ROLES)
    || designationAllows(req, 'pending')
  ) {
    return true;
  }
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Pending Screening',
    message: 'Not authorized to view Pending Screening',
    requiredRoles: PENDING_SCREENING_VIEW_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertCompletedView(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (
    roleAllowed(role, COMPLETED_VIEW_ROLES)
    || designationAllows(req, 'completed')
  ) {
    return true;
  }
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Completed / History records',
    message: 'Not authorized to view Completed / History records',
    requiredRoles: COMPLETED_VIEW_ROLES,
    yourRole: role || null,
  });
  return null;
}

function assertInterviewScheduleView(req, res) {
  if (req.userType === 'admin') return true;
  const role = getRole(req);
  if (
    roleAllowed(role, INTERVIEW_SCHEDULE_VIEW_ROLES)
    || designationAllows(req, 'interview')
  ) {
    return true;
  }
  res.status(403).json({
    ok: false,
    error: 'Not authorized to view Interview Schedule',
    message: 'Not authorized to view Interview Schedule',
    requiredRoles: INTERVIEW_SCHEDULE_VIEW_ROLES,
    yourRole: role || null,
  });
  return null;
}

router.use(recruitmentAuth);
router.use(attachPortalRole);

/**
 * GET /api/recruitment/interviews — Interview Schedule
 * (registered before /:id to avoid collision)
 */
router.get('/interviews', async (req, res) => {
  try {
    if (assertInterviewScheduleView(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const result = await listInterviewSchedule(clientId, req.query || {});
    res.json({ ok: true, data: result, ...result });
  } catch (error) {
    console.error('[recruitment] GET /interviews error:', error);
    return sendError(res, error, 'Failed to load interview schedule');
  }
});

/**
 * GET /api/recruitment/rejections — Rejection Reports
 */
router.get('/rejections', async (req, res) => {
  try {
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const result = await getRejectionReports(clientId, req.query || {});
    res.json({ ok: true, data: result, ...result });
  } catch (error) {
    console.error('[recruitment] GET /rejections error:', error);
    return sendError(res, error, 'Failed to load rejection reports');
  }
});

/**
 * GET /api/recruitment/accepted — Accepted Candidates → Crew Database link
 */
router.get('/accepted', async (req, res) => {
  try {
    if (assertRead(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const result = await listAcceptedCandidates(clientId, req.query || {});
    res.json({ ok: true, data: result, ...result });
  } catch (error) {
    console.error('[recruitment] GET /accepted error:', error);
    return sendError(res, error, 'Failed to load accepted candidates');
  }
});

/**
 * GET /api/recruitment
 * Pipeline Overview / Candidate Review / Onboarding
 * ?status=open → Open Positions only
 */
router.get('/', async (req, res) => {
  try {
    const statusRaw = String(req.query?.status || '').trim().toLowerCase();
    const isPending =
      statusRaw === 'pending' || statusRaw === 'pending_screening';
    const isCompleted =
      statusRaw === 'completed' || req.query?.includeHistory === 'true' || req.query?.includeHistory === '1';

    if (isPending) {
      if (assertPendingScreeningView(req, res) !== true) return;
    } else if (isCompleted) {
      if (assertCompletedView(req, res) !== true) return;
    } else if (assertRead(req, res) !== true) {
      return;
    }

    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const result = await listRecruitment(clientId, req.query || {}, getActor(req));
    return res.json(result);
  } catch (error) {
    console.error('[recruitment] GET / error:', error);
    return sendError(res, error, 'Failed to load recruitment data');
  }
});

/**
 * POST /api/recruitment — Add Candidate (stage=applied)
 * Also supports update when body.id present.
 */
router.post('/', async (req, res) => {
  try {
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const body = req.body || {};
    const existingId = body.id || body.candidateId || body._id;

    if (existingId) {
      const candidate = await updateCandidate(clientId, body, getActor(req));
      return res.json(wrapCandidate(candidate, {
        top: { message: 'Candidate updated', sharedAcross: SHARED_ACROSS },
      }));
    }

    const { candidate, duplicate } = await createCandidate(clientId, body, getActor(req));
    const status = duplicate ? 200 : 201;
    return res.status(status).json(wrapCandidate(candidate, {
      top: {
        message: duplicate ? 'Candidate already exists' : 'Candidate created',
        sharedAcross: SHARED_ACROSS,
        candidateId: candidate?.candidateId || candidate?.id,
      },
      data: {
        candidateId: candidate?.candidateId || candidate?.id,
      },
    }));
  } catch (error) {
    console.error('[recruitment] POST / error:', error);
    return sendError(res, error, 'Failed to create candidate');
  }
});

/**
 * PUT /api/recruitment — Update candidate (body.id)
 */
router.put('/', async (req, res) => {
  try {
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const body = req.body || {};
    if (!(body.id || body.candidateId || body._id)) {
      return res.status(400).json({ ok: false, error: 'Candidate id is required (body.id)', message: 'Candidate id is required (body.id)' });
    }

    const candidate = await updateCandidate(clientId, body, getActor(req));
    return res.json(wrapCandidate(candidate, {
      top: { message: 'Candidate updated', sharedAcross: SHARED_ACROSS },
    }));
  } catch (error) {
    console.error('[recruitment] PUT / error:', error);
    return sendError(res, error, 'Failed to update candidate');
  }
});

/**
 * POST /api/recruitment/screening
 * Save Screening Evaluation Form (candidateId optional — can resolve/create by label).
 * Body.action: save | shortlist | reject
 */
router.post('/screening', async (req, res) => {
  try {
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const result = await saveScreening(clientId, req.body || {}, getActor(req));
    return res.json(wrapCandidate(result.candidate, {
      top: {
        message: result.message,
        processResult: result.processResult,
        sharedAcross: SHARED_ACROSS,
      },
      data: { processResult: result.processResult },
    }));
  } catch (error) {
    console.error('[recruitment] POST /screening error:', error);
    return sendError(res, error, 'Failed to save screening');
  }
});

/**
 * POST /api/recruitment/:id/screening
 * Save screening for a known candidate id.
 */
router.post('/:id/screening', async (req, res) => {
  try {
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const result = await saveScreening(
      clientId,
      { ...(req.body || {}), candidateId: req.params.id },
      getActor(req)
    );
    return res.json(wrapCandidate(result.candidate, {
      top: {
        message: result.message,
        processResult: result.processResult,
        sharedAcross: SHARED_ACROSS,
      },
      data: { processResult: result.processResult },
    }));
  } catch (error) {
    console.error('[recruitment] POST /:id/screening error:', error);
    return sendError(res, error, 'Failed to save screening');
  }
});

/**
 * POST /api/recruitment/:id/stage
 * Body: { stage: 'screening' | 'interview' | 'offer' | 'pooled', ...interview fields }
 */
router.post('/:id/stage', async (req, res) => {
  try {
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const target = req.body?.stage || req.body?.targetStage || req.query?.stage;
    if (!target) {
      return res.status(400).json({ ok: false, error: 'Target stage is required (body.stage)', message: 'Target stage is required (body.stage)' });
    }

    const candidate = await moveCandidateStage(
      clientId,
      req.params.id,
      target,
      req.body || {},
      getActor(req)
    );
    return res.json(wrapCandidate(candidate, {
      top: { message: `Candidate moved to ${candidate.stage}`, sharedAcross: SHARED_ACROSS },
    }));
  } catch (error) {
    console.error('[recruitment] POST /:id/stage error:', error);
    return sendError(res, error, 'Failed to move candidate stage');
  }
});

/**
 * POST /api/recruitment/:id/interview — schedule interview
 */
router.post('/:id/interview', async (req, res) => {
  try {
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const candidate = await scheduleInterview(
      clientId,
      req.params.id,
      req.body || {},
      getActor(req)
    );
    return res.json(wrapCandidate(candidate, {
      top: {
        message: 'Interview scheduled',
        sharedAcross: SHARED_ACROSS,
      },
    }));
  } catch (error) {
    console.error('[recruitment] POST /:id/interview error:', error);
    return sendError(res, error, 'Failed to schedule interview');
  }
});

/**
 * POST /api/recruitment/:id/interview/outcome
 * Interviewer only; actedBy captured; admin cannot act on behalf.
 */
router.post('/:id/interview/outcome', async (req, res) => {
  try {
    // Do not use assertWrite — interviewer may be any assigned staff;
    // service enforces interviewerId === actor.staffId and blocks admin.
    if (req.userType === 'admin') {
      return res.status(403).json({
        ok: false,
        error: 'Administrator cannot record interview outcome on behalf of the interviewer',
        message: 'Administrator cannot record interview outcome on behalf of the interviewer',
      });
    }
    if (!req.user?.staffId) {
      return res.status(403).json({
        ok: false,
        error: 'Staff identity required to record interview outcome',
        message: 'Staff identity required to record interview outcome',
      });
    }

    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const candidate = await recordInterviewOutcome(
      clientId,
      req.params.id,
      req.body || {},
      getActor(req)
    );

    // acceptCandidate returns { candidate, crewMember }
    if (candidate && candidate.candidate && candidate.crewMember) {
      return res.json(wrapCandidate(candidate.candidate, {
        top: {
          message: 'Interview outcome recorded; candidate accepted and CrewMember created',
          crewMember: candidate.crewMember,
        },
        data: { crewMember: candidate.crewMember },
      }));
    }

    return res.json(wrapCandidate(candidate, {
      top: { message: 'Interview outcome recorded' },
    }));
  } catch (error) {
    console.error('[recruitment] POST /:id/interview/outcome error:', error);
    return sendError(res, error, 'Failed to record interview outcome');
  }
});

/**
 * POST /api/recruitment/:id/reject
 * Body: { rejectionReason } — REQUIRED → HTTP 400 if missing
 */
router.post('/:id/reject', async (req, res) => {
  try {
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const candidate = await rejectCandidate(
      clientId,
      req.params.id,
      req.body || {},
      getActor(req)
    );
    return res.json(wrapCandidate(candidate, {
      top: { message: 'Candidate rejected' },
    }));
  } catch (error) {
    console.error('[recruitment] POST /:id/reject error:', error);
    return sendError(res, error, 'Failed to reject candidate');
  }
});

/**
 * POST /api/recruitment/:id/accept
 * Creates CrewMember (available), archives candidate.
 */
router.post('/:id/accept', async (req, res) => {
  try {
    if (assertWrite(req, res) !== true) return;
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required', message: 'Client context required' });

    const result = await acceptCandidate(
      clientId,
      req.params.id,
      req.body || {},
      getActor(req)
    );
    return res.json(wrapCandidate(result.candidate, {
      top: {
        message: 'Candidate accepted and archived',
        crewMember: result.crewMember,
      },
      data: { crewMember: result.crewMember },
    }));
  } catch (error) {
    console.error('[recruitment] POST /:id/accept error:', error);
    return sendError(res, error, 'Failed to accept candidate');
  }
});

module.exports = router;
