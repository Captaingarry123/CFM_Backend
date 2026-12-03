/**
 * F13 — Manning Agents / Port Agents / Vendors
 * Mounted at /api/agents
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const { auth } = require('../middleware/auth');
const { attachPortalRole } = require('../middleware/rbac');
const { resolvePortalRole } = require('../config/roles');
const {
  AGENT_VIEW_ROLES,
  AGENT_WRITE_ROLES,
  listAgents,
  createAgent,
  updateAgent,
  listCompanies,
  roleAllowed,
} = require('../services/agentService');

const router = express.Router();

function notAuthenticated(res) {
  return res.status(401).json({
    ok: false,
    error: 'Not authenticated',
    message: 'Not authenticated',
  });
}

function agentsAuth(req, res, next) {
  const header = req.header('Authorization');
  const token = header ? String(header).replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) return notAuthenticated(res);
  try {
    jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return notAuthenticated(res);
  }
  return auth(req, res, next);
}

function getClientId(req) {
  return req.user?._id || null;
}

function getRole(req) {
  return req.portalRole || resolvePortalRole(req.user || {}, req.userType || '');
}

function forbidden(res) {
  return res.status(403).json({
    ok: false,
    error: 'Role not permitted for this action',
    message: 'Role not permitted for this action',
  });
}

function designationAllows(req, kind) {
  const d = String(req.user?.staffDesignation || req.user?.designation || req.user?.role || '').toLowerCase();
  if (kind === 'view') {
    return (
      /crewing\s*manager|crew\s*manager/.test(d)
      || /crew(ing)?\s*sup/.test(d)
      || /senior\s*crewing|sr\.?\s*crewing/.test(d)
      || /crewing\s*officer/.test(d)
    );
  }
  if (kind === 'write') {
    return /crewing\s*manager|crew\s*manager/.test(d) || /crew(ing)?\s*sup/.test(d);
  }
  return false;
}

function canView(req) {
  if (req.userType === 'admin') return true;
  return roleAllowed(getRole(req), AGENT_VIEW_ROLES) || designationAllows(req, 'view');
}

function canWrite(req) {
  if (req.userType === 'admin') return true;
  return roleAllowed(getRole(req), AGENT_WRITE_ROLES) || designationAllows(req, 'write');
}

router.use(agentsAuth);
router.use(attachPortalRole);

router.get('/companies', async (req, res) => {
  try {
    if (!canView(req)) return forbidden(res);
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listCompanies(clientId);
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message || 'Failed to load companies' });
  }
});

router.get('/', async (req, res) => {
  try {
    if (!canView(req)) return forbidden(res);
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const result = await listAgents(clientId, req.query || {}, getRole(req));
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({
      ok: false,
      error: error.message || 'Failed to load agents',
      message: error.message || 'Failed to load agents',
    });
  }
});

router.post('/', async (req, res) => {
  try {
    if (!canWrite(req)) return forbidden(res);
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });

    const body = req.body || {};
    const existingId = body.id || body._id;
    if (existingId && !body.name && !body.type) {
      const agent = await updateAgent(clientId, body, req.query || {}, req.user?.staffId, getRole(req));
      return res.json({ ok: true, data: agent, agent });
    }
    if (body.agentId && (body.id || body._id)) {
      const agent = await updateAgent(clientId, body, req.query || {}, req.user?.staffId, getRole(req));
      return res.json({ ok: true, data: agent, agent });
    }

    const result = await createAgent(clientId, body, req.user?.staffId);
    if (result.duplicate) {
      return res.status(200).json({
        ok: true,
        duplicate: true,
        data: result.agent,
        agent: result.agent,
      });
    }
    return res.status(201).json({ ok: true, data: result.agent, agent: result.agent });
  } catch (error) {
    res.status(error.status || 500).json({
      ok: false,
      error: error.message || 'Failed to create agent',
      message: error.message || 'Failed to create agent',
    });
  }
});

router.put('/', async (req, res) => {
  try {
    if (!canWrite(req)) return forbidden(res);
    const clientId = getClientId(req);
    if (!clientId) return res.status(400).json({ ok: false, error: 'Client context required' });
    const body = req.body || {};
    if (!body.id && !body.agentId && !body._id) {
      return res.status(400).json({ ok: false, error: 'Agent id is required' });
    }
    const agent = await updateAgent(clientId, body, req.query || {}, req.user?.staffId, getRole(req));
    res.json({ ok: true, data: agent, agent });
  } catch (error) {
    res.status(error.status || 500).json({
      ok: false,
      error: error.message || 'Failed to update agent',
      message: error.message || 'Failed to update agent',
    });
  }
});

module.exports = router;
