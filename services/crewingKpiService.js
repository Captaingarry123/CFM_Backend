/**
 * Live KPI + dashboard metrics for Crewing Officer / shared crewing portals.
 */
const mongoose = require('mongoose');
const Vessel = require('../models/Vessel');
const Crew = require('../models/Crew');
const CrewChange = require('../models/CrewChange');
const CrewAssignment = require('../models/CrewAssignment');
const Task = require('../models/Task');
const Notification = require('../models/Notification');
const Travel = require('../models/Travel');
const Approval = require('../models/Approval');
const Training = require('../models/Training');
const CrewContract = require('../models/CrewContract');
const { listClientCertificates } = require('./certificateService');
const { listApprovalInbox } = require('./approvalService');
const { listTasks } = require('./taskService');

const KPI_TARGETS = {
  crewChangesMonthly: 30,
  avgCrewChangeTimeDays: 5,
  certCompliancePct: 95,
  taskCompletionPct: 90,
  escalationRatePct: 10,
  agentFillRatePct: 85,
  budgetVariancePct: 5,
  crewSatisfaction: 4.0,
};

function oid(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  try {
    return new mongoose.Types.ObjectId(String(id));
  } catch {
    return null;
  }
}

function startOfDay(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function addDays(d, days) {
  const x = new Date(d);
  x.setDate(x.getDate() + days);
  return x;
}

function startOfMonth(d = new Date()) {
  const x = new Date(d);
  x.setDate(1);
  x.setHours(0, 0, 0, 0);
  return x;
}

function monthKey(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(key) {
  const [y, m] = String(key).split('-');
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${names[Number(m) - 1] || m} ${y}`;
}

function daysBetween(a, b) {
  if (!a || !b) return null;
  const ms = new Date(b).getTime() - new Date(a).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.round((ms / 86400000) * 10) / 10;
}

function pct(num, den, digits = 1) {
  if (!den) return 0;
  return Math.round((num / den) * 1000) / (10 ** (digits - 1)) / (10 ** (3 - digits + 1));
}

function overallRating(score) {
  if (score >= 95) return { label: 'Excellent', tone: 'gn' };
  if (score >= 85) return { label: 'Good', tone: 'gn' };
  if (score >= 70) return { label: 'Fair', tone: 'yl' };
  return { label: 'Poor', tone: 'rd' };
}

function targetStatus(current, target, higherIsBetter = true, tolerance = 0) {
  if (current == null || target == null) return { label: '—', tone: 'gy' };
  const met = higherIsBetter ? current >= target - tolerance : current <= target + tolerance;
  const close = higherIsBetter
    ? current >= target * 0.9 - tolerance
    : current <= target * 1.1 + tolerance;
  if (met) return { label: 'Met', tone: 'gn' };
  if (close) return { label: 'Close', tone: 'yl' };
  return { label: 'Below', tone: 'rd' };
}

function formatDateShort(d) {
  if (!d) return '—';
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return '—';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(x.getDate()).padStart(2, '0')}-${months[x.getMonth()]}`;
}

function isOverdue(task, today = startOfDay()) {
  if (!task?.dueDate || task.status === 'completed') return false;
  return new Date(task.dueDate) < today;
}

function isDueToday(task, today = startOfDay()) {
  if (!task?.dueDate || task.status === 'completed') return false;
  const due = startOfDay(new Date(task.dueDate));
  return due.getTime() === today.getTime();
}

function resolveChangeCompletedAt(change) {
  if (String(change?.status || '').toLowerCase() !== 'completed') return null;
  return change.completedAt || change.updatedAt || change.targetDate || change.createdAt || null;
}

function computeCertCompliance(certificates, today = startOfDay()) {
  const total = certificates.length;
  if (!total) return 100;
  const expired = certificates.filter((c) => c.expiryDate && new Date(c.expiryDate) < today).length;
  return Math.round(((total - expired) / total) * 1000) / 10;
}

/**
 * Compute task completion percentage over a task slice.
 * Rule:
 *  - 0 tasks in window -> returns `null` (not applicable, UI renders "—", not "0%").
 *  - Tasks exist without due dates -> completed / total tasks.
 *  - Tasks with due dates exist -> on-time completed / due tasks (0% if due > 0 and none completed on time).
 */
function computeTaskCompletionRate(tasks, today = startOfDay()) {
  if (!Array.isArray(tasks) || !tasks.length) return null;
  const withDue = tasks.filter((t) => t.dueDate);
  if (!withDue.length) {
    const completed = tasks.filter((t) => t.status === 'completed').length;
    return tasks.length ? Math.round((completed / tasks.length) * 1000) / 10 : null;
  }
  const completedOnTime = withDue.filter((t) => {
    if (t.status !== 'completed') return false;
    const done = t.completedAt || t.updatedAt;
    return done && new Date(done) <= new Date(t.dueDate);
  }).length;
  return Math.round((completedOnTime / withDue.length) * 1000) / 10;
}

function computeEscalationRate(tasks, escalations) {
  if (!tasks.length) return 0;
  return Math.round((escalations.length / tasks.length) * 1000) / 10;
}

function computeAvgChangeTime(changes) {
  const completed = changes.filter((c) => String(c.status || '').toLowerCase() === 'completed');
  if (!completed.length) return null;
  const days = completed
    .map((c) => {
      const end = resolveChangeCompletedAt(c);
      const start = c.submittedAt || c.createdAt;
      return daysBetween(start, end);
    })
    .filter((d) => d != null && d >= 0);
  if (!days.length) return null;
  return Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10;
}

function computeAgentFillRate(changes) {
  const relevant = changes.filter((c) => !['cancelled', 'rejected'].includes(c.status));
  if (!relevant.length) return 100;
  const filled = relevant.filter((c) => c.status === 'completed').length;
  return Math.round((filled / relevant.length) * 1000) / 10;
}

function computeBudgetVariance(changes) {
  const withBudget = changes.filter(
    (c) => Number(c.estimatedCostUSD) > 0 && Number(c.actualCostUSD) >= 0
  );
  if (!withBudget.length) return 0;
  const variances = withBudget.map((c) => {
    const est = Number(c.estimatedCostUSD);
    const act = Number(c.actualCostUSD);
    return ((act - est) / est) * 100;
  });
  return Math.round((variances.reduce((a, b) => a + b, 0) / variances.length) * 10) / 10;
}

function buildTrendMonth(monthStart, changes, tasks, certificates, escalations, today) {
  const monthEnd = new Date(monthStart);
  monthEnd.setMonth(monthEnd.getMonth() + 1);
  const monthChanges = changes.filter((c) => {
    const d = c.completedAt || c.targetDate || c.createdAt;
    return d && new Date(d) >= monthStart && new Date(d) < monthEnd;
  });
  const completedInMonth = monthChanges.filter((c) => c.status === 'completed');
  const monthTasks = tasks.filter((t) => {
    const d = t.completedAt || t.createdAt;
    return d && new Date(d) >= monthStart && new Date(d) < monthEnd;
  });
  const monthEsc = escalations.filter((n) => {
    const d = n.createdAt;
    return d && new Date(d) >= monthStart && new Date(d) < monthEnd;
  });
  const avgTime = computeAvgChangeTime(completedInMonth);
  const certCompliance = computeCertCompliance(certificates, today);
  const taskRate = computeTaskCompletionRate(monthTasks, today);
  const escRate = computeEscalationRate(monthTasks, monthEsc);
  const budgetVar = computeBudgetVariance(monthChanges);
  const taskScore = taskRate != null ? (taskRate / 100) * 15 : 7;
  const overallScore =
    (Math.min(completedInMonth.length / KPI_TARGETS.crewChangesMonthly, 1) * 20 +
      (avgTime != null && avgTime <= KPI_TARGETS.avgCrewChangeTimeDays ? 15 : 8) +
      (certCompliance / 100) * 20 +
      taskScore +
      (escRate <= KPI_TARGETS.escalationRatePct ? 10 : 5) +
      (Math.abs(budgetVar) <= KPI_TARGETS.budgetVariancePct ? 10 : 5)) /
    0.9;
  const overall = overallRating(overallScore);
  return {
    month: monthKey(monthStart),
    label: monthLabel(monthKey(monthStart)),
    crewChanges: `${completedInMonth.length}/${KPI_TARGETS.crewChangesMonthly}`,
    avgTimeDays: avgTime != null ? `${avgTime} days` : '—',
    certCompliance: `${certCompliance}%`,
    taskRate: taskRate != null ? `${taskRate}%` : '—',
    escalationRate: `${escRate}%`,
    budgetVariance: `${budgetVar > 0 ? '+' : ''}${budgetVar}%`,
    overall: overall.label,
    overallTone: overall.tone,
  };
}

function computeManningLevelPct(vesselManning) {
  const withReq = (vesselManning || []).filter((r) => typeof r.required === 'number' && r.required > 0);
  if (!withReq.length) return 100;
  const avg =
    withReq.reduce((sum, r) => sum + Math.min(r.onboard / r.required, 1), 0) / withReq.length;
  return Math.round(avg * 1000) / 10;
}

function computeOnTimeCrewChangePct(crewChanges) {
  const completed = crewChanges.filter(
    (c) => c.status === 'completed' && c.completedAt && c.targetDate
  );
  if (!completed.length) return 0;
  const onTime = completed.filter((c) => new Date(c.completedAt) <= new Date(c.targetDate)).length;
  return Math.round((onTime / completed.length) * 1000) / 10;
}

function computeRetentionRatePct(assignments, crewCount) {
  const yearAgo = addDays(startOfDay(), -365);
  const leavers = assignments.filter(
    (a) => a.signOffDate && new Date(a.signOffDate) >= yearAgo
  ).length;
  const base = Math.max(crewCount + leavers, 1);
  return Math.round(((base - leavers) / base) * 1000) / 10;
}

function computeTrainingCompletionPct(trainingRecords) {
  if (!trainingRecords.length) return 100;
  const completed = trainingRecords.filter((t) => t.status === 'completed').length;
  return Math.round((completed / trainingRecords.length) * 1000) / 10;
}

function buildNationalityMix(nationalityAgg, total) {
  if (!total) return [];
  return nationalityAgg
    .filter((row) => row._id)
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((row) => ({
      nationality: row._id,
      count: row.count,
      pct: Math.round((row.count / total) * 1000) / 10,
    }));
}

function buildAttritionReasons(assignments, crewChanges) {
  const reasonMap = new Map();
  assignments
    .filter((a) => a.signOffDate && a.signOffReason)
    .forEach((a) => {
      const key = a.signOffReason;
      reasonMap.set(key, (reasonMap.get(key) || 0) + 1);
    });
  crewChanges
    .filter((c) => {
      const type = String(c.changeType || '').toLowerCase();
      return type.includes('sign off') || type === 'contract completion';
    })
    .forEach((c) => {
      const key = c.reason || c.changeType || 'Other';
      reasonMap.set(key, (reasonMap.get(key) || 0) + 1);
    });
  const total = [...reasonMap.values()].reduce((a, b) => a + b, 0) || 1;
  return [...reasonMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([reason, count]) => ({
      reason,
      count,
      pct: Math.round((count / total) * 1000) / 10,
    }));
}

function buildMonthlyTurnover(assignments, months = 6) {
  const today = startOfDay();
  const rows = [];
  for (let i = months - 1; i >= 0; i -= 1) {
    const monthStart = startOfMonth(addDays(today, -i * 30));
    const monthEnd = new Date(monthStart);
    monthEnd.setMonth(monthEnd.getMonth() + 1);
    const leavers = assignments.filter((a) => {
      if (!a.signOffDate) return false;
      const d = new Date(a.signOffDate);
      return d >= monthStart && d < monthEnd;
    }).length;
    const joiners = assignments.filter((a) => {
      if (!a.joiningDate) return false;
      const d = new Date(a.joiningDate);
      return d >= monthStart && d < monthEnd;
    }).length;
    rows.push({
      month: monthKey(monthStart),
      label: monthLabel(monthKey(monthStart)),
      leavers,
      joiners,
    });
  }
  return rows;
}

function rankCategory(rank) {
  const r = String(rank || '').toLowerCase();
  if (/master|chief officer|c\/o|chief engineer|c\/e|2nd engineer|3rd engineer|4th engineer/.test(r)) {
    return 'Senior Officers';
  }
  if (/officer|engineer/.test(r)) return 'Junior Officers';
  return 'Ratings';
}

function buildRetentionByCategory(assignments, yearAgo) {
  return ['Senior Officers', 'Junior Officers', 'Ratings'].map((category) => {
    const pool = assignments.filter((a) => rankCategory(a.rank) === category);
    const left = pool.filter((a) => a.signOffDate && new Date(a.signOffDate) >= yearAgo).length;
    const total = pool.length;
    const retained = Math.max(total - left, 0);
    const retentionPct = total ? Math.round((retained / total) * 1000) / 10 : 100;
    return {
      category,
      total,
      retained,
      left,
      retentionPct,
      trend: retentionPct >= 85 ? '↑' : '↓',
      industryAvg: category === 'Senior Officers' ? '88%' : category === 'Junior Officers' ? '82%' : '75%',
      status: targetStatus(retentionPct, 85),
    };
  });
}

function computeAvgTenureYears(assignments, today = startOfDay()) {
  const active = assignments.filter((a) => a.status === 'Active' && a.joiningDate);
  if (!active.length) return null;
  const totalDays = active.reduce((sum, a) => sum + (daysBetween(a.joiningDate, today) || 0), 0);
  return Math.round((totalDays / active.length / 365) * 10) / 10;
}

function computeRehireRatePct(assignments) {
  const byName = new Map();
  assignments.forEach((a) => {
    if (!a.crewMember) return;
    byName.set(a.crewMember, (byName.get(a.crewMember) || 0) + 1);
  });
  const names = [...byName.keys()];
  if (!names.length) return 0;
  const rehires = names.filter((n) => byName.get(n) > 1).length;
  return Math.round((rehires / names.length) * 1000) / 10;
}

function buildExitInterviews(assignments) {
  return assignments
    .filter((a) => a.signOffDate)
    .sort((a, b) => new Date(b.signOffDate) - new Date(a.signOffDate))
    .slice(0, 20)
    .map((a) => ({
      crewMember: a.crewMember || '—',
      rank: a.rank || '—',
      vessel: a.vesselName || '—',
      signOffDate: formatDateShort(a.signOffDate),
      reason: a.signOffReason || 'Not recorded',
      notes: a.signOffNote || '—',
    }));
}

function buildRetentionPrograms(atRiskCrew, expiringContracts60) {
  const programs = [];
  if (atRiskCrew.length) {
    programs.push({
      name: 'Certificate & Contract Renewal Watch',
      target: `${atRiskCrew.length} at-risk crew`,
      status: 'Active',
      owner: 'Crewing Superintendent',
      tone: 'yl',
    });
  }
  if (expiringContracts60 > 0) {
    programs.push({
      name: 'Contract Extension Pipeline',
      target: `${expiringContracts60} contracts expiring in 60 days`,
      status: 'In Progress',
      owner: 'Crewing Manager',
      tone: 'bl',
    });
  }
  if (!programs.length) {
    programs.push({
      name: 'Fleet Retention Monitoring',
      target: 'All active assignments',
      status: 'Active',
      owner: 'Crewing Superintendent',
      tone: 'gn',
    });
  }
  return programs;
}

function buildAtRiskCrew(assignments, certificates, contracts) {
  const today = startOfDay();
  const in60 = addDays(today, 60);
  const certByCrew = new Map();
  certificates.forEach((c) => {
    const key = c.crewMember || c.holderName || c.seafarerName;
    if (!key) return;
    if (!certByCrew.has(key)) certByCrew.set(key, []);
    certByCrew.get(key).push(c);
  });
  const contractByName = new Map();
  contracts.forEach((c) => {
    const key = c.crewMemberFull || c.crewMember;
    if (key) contractByName.set(key, c);
  });

  return assignments
    .filter((a) => a.status === 'Active')
    .map((a) => {
      const name = a.crewMember || '—';
      const certs = certByCrew.get(name) || [];
      const expiredCerts = certs.filter((c) => c.expiryDate && new Date(c.expiryDate) < today).length;
      const expiringCerts = certs.filter((c) => {
        if (!c.expiryDate) return false;
        const d = new Date(c.expiryDate);
        return d >= today && d <= in60;
      }).length;
      const contract = contractByName.get(name);
      const contractEnding =
        contract?.endDate && new Date(contract.endDate) <= in60 && new Date(contract.endDate) >= today;
      let riskScore = 20;
      let factor = 'Routine monitoring';
      if (expiredCerts > 0) {
        riskScore += 35;
        factor = `${expiredCerts} expired certificate(s)`;
      }
      if (expiringCerts > 0) {
        riskScore += 20;
        factor = factor === 'Routine monitoring' ? `${expiringCerts} cert(s) expiring soon` : factor;
      }
      if (contractEnding) {
        riskScore += 25;
        factor = 'Contract ending within 60 days';
      }
      if (a.signOffDate && new Date(a.signOffDate) <= in60) {
        riskScore += 15;
        factor = 'Planned sign-off within 60 days';
      }
      return {
        name,
        rank: a.rank || '—',
        vessel: a.vesselName || '—',
        riskScore: Math.min(riskScore, 99),
        factor,
      };
    })
    .filter((r) => r.riskScore >= 50)
    .sort((a, b) => b.riskScore - a.riskScore)
    .slice(0, 10);
}

function varianceLabel(actualNum, targetNum, higherIsBetter = true) {
  if (actualNum == null || targetNum == null) return '—';
  const diff = actualNum - targetNum;
  const sign = diff > 0 ? '+' : '';
  if (!higherIsBetter) {
    return `${sign}${Math.round(diff * 10) / 10}%`;
  }
  return `${sign}${Math.round(diff * 10) / 10}%`;
}

function trendArrow(actualNum, targetNum, higherIsBetter = true) {
  if (actualNum == null || targetNum == null) return '→';
  const good = higherIsBetter ? actualNum >= targetNum : actualNum <= targetNum;
  if (Math.abs(actualNum - targetNum) < 0.5) return '→';
  return good ? '↑' : '↓';
}

function buildStrategicRows(metrics) {
  return [
    {
      kpi: 'Manning Level',
      target: '98%',
      actual: `${metrics.manningLevelPct}%`,
      variance: varianceLabel(metrics.manningLevelPct, 98),
      trend: trendArrow(metrics.manningLevelPct, 98),
      status: targetStatus(metrics.manningLevelPct, 98),
      owner: 'Fleet Director',
    },
    {
      kpi: 'Crew Retention',
      target: '85%',
      actual: `${metrics.retentionRatePct}%`,
      variance: varianceLabel(metrics.retentionRatePct, 85),
      trend: trendArrow(metrics.retentionRatePct, 85),
      status: targetStatus(metrics.retentionRatePct, 85),
      owner: 'HR Director',
    },
    {
      kpi: 'Certificate Compliance',
      target: '100%',
      actual: `${metrics.certCompliancePct}%`,
      variance: varianceLabel(metrics.certCompliancePct, 100),
      trend: trendArrow(metrics.certCompliancePct, 100),
      status: targetStatus(metrics.certCompliancePct, 95),
      owner: 'Crewing Manager',
    },
    {
      kpi: 'Training Completion',
      target: '95%',
      actual: `${metrics.trainingCompletionPct}%`,
      variance: varianceLabel(metrics.trainingCompletionPct, 95),
      trend: trendArrow(metrics.trainingCompletionPct, 95),
      status: targetStatus(metrics.trainingCompletionPct, 95),
      owner: 'HR Director',
    },
    {
      kpi: 'On-time Crew Change',
      target: '95%',
      actual: `${metrics.onTimeCrewChangePct}%`,
      variance: varianceLabel(metrics.onTimeCrewChangePct, 95),
      trend: trendArrow(metrics.onTimeCrewChangePct, 95),
      status: targetStatus(metrics.onTimeCrewChangePct, 95),
      owner: 'Fleet Director',
    },
    {
      kpi: 'Task Completion',
      target: '90%',
      actual: metrics.taskCompletionPct != null ? `${metrics.taskCompletionPct}%` : '—',
      variance: varianceLabel(metrics.taskCompletionPct, 90),
      trend: trendArrow(metrics.taskCompletionPct, 90),
      status: targetStatus(metrics.taskCompletionPct, 90),
      owner: 'Crewing Superintendent',
    },
    {
      kpi: 'Open Crew Changes',
      target: '<20',
      actual: String(metrics.openCrewChanges),
      variance: varianceLabel(metrics.openCrewChanges, 20, false),
      trend: trendArrow(metrics.openCrewChanges, 20, false),
      status: targetStatus(metrics.openCrewChanges, 20, false),
      owner: 'Crewing Manager',
    },
    {
      kpi: 'Pending Approvals',
      target: '<10',
      actual: String(metrics.pendingApprovals),
      variance: varianceLabel(metrics.pendingApprovals, 10, false),
      trend: trendArrow(metrics.pendingApprovals, 10, false),
      status: targetStatus(metrics.pendingApprovals, 10, false),
      owner: 'MD Director',
    },
    {
      kpi: 'Escalation Rate',
      target: '<10%',
      actual: `${metrics.escalationRatePct}%`,
      variance: varianceLabel(metrics.escalationRatePct, 10, false),
      trend: trendArrow(metrics.escalationRatePct, 10, false),
      status: targetStatus(metrics.escalationRatePct, 10, false),
      owner: 'DPA',
    },
    {
      kpi: 'Budget Variance',
      target: '±5%',
      actual: `${metrics.budgetVariancePct > 0 ? '+' : ''}${metrics.budgetVariancePct}%`,
      variance: `${metrics.budgetVariancePct > 0 ? '+' : ''}${metrics.budgetVariancePct}%`,
      trend: Math.abs(metrics.budgetVariancePct) <= 5 ? '→' : '↓',
      status: targetStatus(Math.abs(metrics.budgetVariancePct), 5, false),
      owner: 'Fleet Director',
    },
  ];
}

function buildFleetRows(metrics) {
  return [
    {
      kpi: 'Manning Level',
      target: '98%',
      actual: `${metrics.manningLevelPct}%`,
      variance: varianceLabel(metrics.manningLevelPct, 98),
      trend: trendArrow(metrics.manningLevelPct, 98),
      status: targetStatus(metrics.manningLevelPct, 98),
      owner: 'Crewing Manager',
    },
    {
      kpi: 'On-time Crew Changes',
      target: '95%',
      actual: `${metrics.onTimeCrewChangePct}%`,
      variance: varianceLabel(metrics.onTimeCrewChangePct, 95),
      trend: trendArrow(metrics.onTimeCrewChangePct, 95),
      status: targetStatus(metrics.onTimeCrewChangePct, 95),
      owner: 'Crewing Manager',
    },
    {
      kpi: 'Certificate Compliance',
      target: '100%',
      actual: `${metrics.certCompliancePct}%`,
      variance: varianceLabel(metrics.certCompliancePct, 100),
      trend: trendArrow(metrics.certCompliancePct, 100),
      status: targetStatus(metrics.certCompliancePct, 95),
      owner: 'Crewing Manager',
    },
    {
      kpi: 'Open Crew Changes',
      target: '<20',
      actual: String(metrics.openCrewChanges),
      variance: varianceLabel(metrics.openCrewChanges, 20, false),
      trend: trendArrow(metrics.openCrewChanges, 20, false),
      status: targetStatus(metrics.openCrewChanges, 20, false),
      owner: 'Crewing Superintendent',
    },
    {
      kpi: 'Task Completion',
      target: '90%',
      actual: metrics.taskCompletionPct != null ? `${metrics.taskCompletionPct}%` : '—',
      variance: varianceLabel(metrics.taskCompletionPct, 90),
      trend: trendArrow(metrics.taskCompletionPct, 90),
      status: targetStatus(metrics.taskCompletionPct, 90),
      owner: 'Crewing Officer',
    },
    {
      kpi: 'Agent Fill Rate',
      target: '85%',
      actual: `${metrics.agentFillRatePct}%`,
      variance: varianceLabel(metrics.agentFillRatePct, 85),
      trend: trendArrow(metrics.agentFillRatePct, 85),
      status: targetStatus(metrics.agentFillRatePct, 85),
      owner: 'Crewing Manager',
    },
    {
      kpi: 'Budget Variance',
      target: '±5%',
      actual: `${metrics.budgetVariancePct > 0 ? '+' : ''}${metrics.budgetVariancePct}%`,
      variance: `${metrics.budgetVariancePct > 0 ? '+' : ''}${metrics.budgetVariancePct}%`,
      trend: Math.abs(metrics.budgetVariancePct) <= 5 ? '→' : '↓',
      status: targetStatus(Math.abs(metrics.budgetVariancePct), 5, false),
      owner: 'Fleet Director',
    },
    {
      kpi: 'Certs Expiring (30d)',
      target: '0',
      actual: String(metrics.certsExpiringSoon),
      variance: varianceLabel(metrics.certsExpiringSoon, 0, false),
      trend: metrics.certsExpiringSoon > 0 ? '↑' : '→',
      status: targetStatus(metrics.certsExpiringSoon, 0, false),
      owner: 'Crewing Officer',
    },
  ];
}

function buildSafetyMetrics({
  tasks,
  escalations,
  trainingRecords,
  certCompliance,
  vesselCount,
  tasksOverdue,
}) {
  const today = startOfDay();
  const monthStart = startOfMonth();
  const safetyKeywords = /safety|incident|near.?miss|drill|hazard|injury|ism|audit/i;
  const safetyTasks = tasks.filter((t) => safetyKeywords.test(String(t.title || '')));
  const openSafetyTasks = safetyTasks.filter((t) => t.status === 'active').length;
  const monthSafetyTasks = safetyTasks.filter((t) => {
    const d = t.createdAt;
    return d && new Date(d) >= monthStart;
  }).length;
  const monthEscalations = escalations.filter((n) => {
    const d = n.createdAt;
    return d && new Date(d) >= monthStart;
  }).length;
  const trainingLabel = (t) => `${t.course || ''} ${t.trainingCategory || ''}`;
  const drillCompleted = trainingRecords.filter(
    (t) => t.status === 'completed' && /drill|emergency|safety/i.test(trainingLabel(t))
  ).length;
  const drillTotal = trainingRecords.filter((t) =>
    /drill|emergency|safety/i.test(trainingLabel(t))
  ).length;
  const drillRate = drillTotal ? Math.round((drillCompleted / drillTotal) * 1000) / 10 : 100;
  const trainingHours =
    trainingRecords.filter((t) => t.status === 'completed' && new Date(t.updatedAt || t.createdAt) >= monthStart)
      .length * 4;
  const observationsPerVessel = vesselCount ? Math.round((monthSafetyTasks / vesselCount) * 10) / 10 : 0;

  const incidentTrend = [];
  for (let i = 11; i >= 0; i -= 1) {
    const m = startOfMonth(addDays(today, -i * 30));
    const mEnd = new Date(m);
    mEnd.setMonth(mEnd.getMonth() + 1);
    const count = safetyTasks.filter((t) => {
      const d = t.createdAt;
      return d && new Date(d) >= m && new Date(d) < mEnd;
    }).length;
    incidentTrend.push({ month: monthKey(m), label: monthLabel(monthKey(m)), count });
  }

  const leading = [
    {
      kpi: 'Safety observations/vessel/month',
      target: '≥10',
      actual: String(observationsPerVessel),
      trend: observationsPerVessel >= 10 ? 'Above' : 'Below',
      status: targetStatus(observationsPerVessel, 10),
    },
    {
      kpi: 'Drill completion rate',
      target: '100%',
      actual: `${drillRate}%`,
      trend: drillRate >= 90 ? 'On Track' : 'Below',
      status: targetStatus(drillRate, 90),
    },
    {
      kpi: 'Safety training hours/crew/month',
      target: '≥4h',
      actual: `${trainingHours}h`,
      trend: trainingHours >= 4 ? 'Above' : 'Below',
      status: targetStatus(trainingHours, 4),
    },
    {
      kpi: 'Open safety tasks',
      target: '0',
      actual: String(openSafetyTasks),
      trend: openSafetyTasks === 0 ? 'Good' : 'Monitor',
      status: targetStatus(openSafetyTasks, 0, false),
    },
    {
      kpi: 'Overdue tasks (all)',
      target: '0',
      actual: String(tasksOverdue),
      trend: tasksOverdue === 0 ? 'Good' : 'Action',
      status: targetStatus(tasksOverdue, 0, false),
    },
  ];

  const lagging = [
    {
      kpi: 'Certificate compliance',
      target: '100%',
      actual: `${certCompliance}%`,
      trend: certCompliance >= 95 ? 'Good' : 'Monitor',
      status: targetStatus(certCompliance, 95),
    },
    {
      kpi: 'Escalations (month)',
      target: '<5',
      actual: String(monthEscalations),
      trend: monthEscalations <= 5 ? 'Good' : 'Monitor',
      status: targetStatus(monthEscalations, 5, false),
    },
    {
      kpi: 'Safety task backlog',
      target: '<10',
      actual: String(openSafetyTasks),
      trend: openSafetyTasks < 10 ? 'Good' : 'Monitor',
      status: targetStatus(openSafetyTasks, 10, false),
    },
    {
      kpi: 'Fleet safety score',
      target: '85%',
      actual: `${Math.round((certCompliance * 0.4 + drillRate * 0.3 + (100 - Math.min(openSafetyTasks * 5, 50)) * 0.3))}%`,
      trend: 'Live',
      status: targetStatus(certCompliance, 85),
    },
    {
      kpi: 'Environmental incidents',
      target: '0',
      actual: String(
        safetyTasks.filter((t) => /environment|spill|marpol/i.test(String(t.title || ''))).length
      ),
      trend: 'Monitor',
      status: targetStatus(
        safetyTasks.filter((t) => /environment|spill|marpol/i.test(String(t.title || ''))).length,
        0,
        false
      ),
    },
  ];

  return {
    fleetSafetyScore: Math.round(certCompliance * 0.5 + drillRate * 0.5),
    openIncidents: openSafetyTasks,
    openEscalations: monthEscalations,
    drillCompletionPct: drillRate,
    leading,
    lagging,
    incidentTrend,
  };
}

async function loadVesselManning(clientOid) {
  const vessels = await Vessel.find({ client: clientOid, status: { $ne: 'Archived' } })
    .select('name crewMatrix')
    .sort({ name: 1 })
    .lean();
  const vesselIds = vessels.map((v) => v._id);
  const onboardAgg = vesselIds.length
    ? await CrewAssignment.aggregate([
      {
        $match: {
          vessel: { $in: vesselIds },
          status: { $in: ['Active', 'Pending Joining'] },
        },
      },
      { $group: { _id: '$vessel', count: { $sum: 1 } } },
    ])
    : [];
  const onboardMap = new Map(onboardAgg.map((r) => [String(r._id), r.count]));

  const nextChanges = vesselIds.length
    ? await CrewChange.find({
      client: clientOid,
      vessel: { $in: vesselIds },
      status: { $in: ['draft', 'pending_approval', 'approved'] },
      targetDate: { $gte: startOfDay() },
    })
      .select('vessel targetDate')
      .sort({ targetDate: 1 })
      .lean()
    : [];
  const nextChangeMap = new Map();
  nextChanges.forEach((c) => {
    const vid = String(c.vessel);
    if (!nextChangeMap.has(vid)) nextChangeMap.set(vid, c.targetDate);
  });

  return vessels.map((v) => {
    const matrix = v.crewMatrix || {};
    const required =
      (Number(matrix.officersRequired) || 0) + (Number(matrix.ratingsRequired) || 0) || null;
    const onboard = onboardMap.get(String(v._id)) || 0;
    const shortfall = required != null ? Math.max(required - onboard, 0) : 0;
    let statusLabel = 'Fully Manned';
    let statusTone = 'gn';
    if (shortfall > 0) {
      statusLabel = shortfall >= 2 ? 'Undermanned' : 'Relief Pending';
      statusTone = shortfall >= 2 ? 'rd' : 'yl';
    } else if (required == null) {
      statusLabel = 'No Matrix';
      statusTone = 'gy';
    }
    return {
      vessel: v.name,
      required: required ?? '—',
      onboard,
      shortfall,
      nextChange: formatDateShort(nextChangeMap.get(String(v._id))),
      statusLabel,
      statusTone,
    };
  });
}

async function buildCrewingKpis(clientId, actor = null) {
  const clientOid = oid(clientId);
  if (!clientOid) throw new Error('Client context required');

  const today = startOfDay();
  const in30 = addDays(today, 30);
  const monthStart = startOfMonth();
  const trendStart = startOfMonth(addDays(today, -120));

  const [
    crewCount,
    vesselCount,
    pendingApprovalsCount,
    crewChanges,
    tasks,
    certificates,
    escalations,
    travelPending,
    vesselManning,
    assignments,
    trainingRecords,
    contracts,
    nationalityAgg,
    crewBreakdownAgg,
    roleInboxRes,
  ] = await Promise.all([
    Crew.countDocuments({
      $or: [{ clientShortlists: clientOid }, { clientCreated: true, clientShortlists: clientOid }],
    }),
    Vessel.countDocuments({ client: clientId, status: { $ne: 'Archived' } }),
    Approval.countDocuments({ client: clientOid, status: 'pending' }),
    CrewChange.find({ client: clientId })
      .select(
        'status targetDate createdAt submittedAt completedAt estimatedCostUSD actualCostUSD travelCostUSD vessel changeType referenceCode port'
      )
      .populate('vessel', 'name')
      .lean(),
    Task.find({ client: clientId })
      .select('title status priority dueDate completedAt createdAt updatedAt assignedToName createdByName progressStatus vessel')
      .populate('vessel', 'name')
      .sort({ updatedAt: -1 })
      .limit(500)
      .lean(),
    listClientCertificates(clientId, {}),
    Notification.find({
      client: clientOid,
      channel: 'escalation',
      createdAt: { $gte: trendStart },
    })
      .select('createdAt title')
      .lean(),
    Travel.countDocuments({
      client: clientOid,
      status: { $in: ['pending', 'draft'] },
    }),
    loadVesselManning(clientOid),
    CrewAssignment.find({ client: clientOid })
      .select('status crewMember rank vesselName joiningDate signOffDate signOffReason signOffNote')
      .lean(),
    Training.find({ client: clientOid })
      .select('status course trainingCategory createdAt updatedAt')
      .lean(),
    CrewContract.find({ client: clientOid })
      .select('crewMember crewMemberFull endDate status')
      .lean(),
    Crew.aggregate([
      {
        $match: {
          $or: [{ clientShortlists: clientOid }, { clientCreated: true, clientShortlists: clientOid }],
        },
      },
      { $group: { _id: '$nationality', count: { $sum: 1 } } },
    ]),
    Crew.aggregate([
      {
        $match: {
          $or: [{ clientShortlists: clientOid }, { clientCreated: true, clientShortlists: clientOid }],
        },
      },
      {
        $group: {
          _id: {
            op: { $ifNull: ['$operationalStatus', ''] },
            asg: { $ifNull: ['$assignmentStatus', ''] },
          },
          count: { $sum: 1 },
        },
      },
    ]),
    actor && (actor.role || actor.userType)
      ? listApprovalInbox(clientId, { limit: 100 }, actor).catch(() => null)
      : Promise.resolve(null),
  ]);

  const certsExpiring30 = certificates.filter((c) => {
    if (!c.expiryDate) return false;
    const d = new Date(c.expiryDate);
    return d >= today && d <= in30;
  }).length;
  const certsExpired = certificates.filter((c) => c.expiryDate && new Date(c.expiryDate) < today).length;

  const activeTasks = tasks.filter((t) => t.status === 'active');
  const tasksDueToday = activeTasks.filter((t) => isDueToday(t, today)).length;
  const tasksOverdue = activeTasks.filter((t) => isOverdue(t, today)).length;

  const openCrewChangesCount = crewChanges.filter((c) =>
    ['draft', 'pending_approval', 'approved'].includes(c.status)
  ).length;

  const crewChangesDue30 = crewChanges.filter((c) => {
    if (!c.targetDate || c.status === 'completed' || c.status === 'cancelled') return false;
    const d = new Date(c.targetDate);
    return d >= today && d <= in30;
  }).length;

  const completedMtd = crewChanges.filter((c) => {
    if (String(c.status || '').toLowerCase() !== 'completed') return false;
    const d = resolveChangeCompletedAt(c);
    return d && new Date(d) >= monthStart;
  }).length;

  const avgChangeTime = computeAvgChangeTime(
    crewChanges.filter((c) => {
      if (String(c.status || '').toLowerCase() !== 'completed') return false;
      const d = resolveChangeCompletedAt(c);
      return d && new Date(d) >= addDays(today, -90);
    })
  );
  const certCompliance = computeCertCompliance(certificates, today);
  const tasks90d = tasks.filter((t) => new Date(t.createdAt) >= addDays(today, -90));
  const taskCompletion = computeTaskCompletionRate(tasks90d, today);
  const myPendingApprovalsCount = roleInboxRes?.pagination?.total != null
    ? roleInboxRes.pagination.total
    : (Array.isArray(roleInboxRes?.data) ? roleInboxRes.data.length : pendingApprovalsCount);

  let onBoardCrewCount = 0;
  let onLeaveCrewCount = 0;
  let inPoolCrewCount = 0;
  for (const row of crewBreakdownAgg || []) {
    const op = String(row?._id?.op || '').toLowerCase();
    const asg = String(row?._id?.asg || '').toLowerCase();
    const c = Number(row?.count || 0);
    if (op === 'onboard' || asg === 'assigned') onBoardCrewCount += c;
    else if (op === 'on_leave' || asg === 'on leave') onLeaveCrewCount += c;
    else inPoolCrewCount += c;
  }
  const escalationRate = computeEscalationRate(
    tasks.filter((t) => new Date(t.createdAt) >= addDays(today, -90)),
    escalations.filter((n) => new Date(n.createdAt) >= addDays(today, -90))
  );
  const agentFillRate = computeAgentFillRate(
    crewChanges.filter((c) => {
      const d = c.targetDate || c.createdAt;
      return d && new Date(d) >= monthStart;
    })
  );
  const budgetVariance = computeBudgetVariance(
    crewChanges.filter((c) => {
      const d = resolveChangeCompletedAt(c);
      return d && new Date(d) >= monthStart;
    })
  );

  const current = {
    crewChangesCompleted: completedMtd,
    crewChangesTarget: KPI_TARGETS.crewChangesMonthly,
    avgCrewChangeTimeDays: avgChangeTime,
    certCompliancePct: certCompliance,
    taskCompletionPct: taskCompletion,
    escalationRatePct: escalationRate,
    agentFillRatePct: agentFillRate,
    budgetVariancePct: budgetVariance,
    crewSatisfaction: null,
  };

  const trend = [];
  for (let i = 11; i >= 0; i -= 1) {
    const m = startOfMonth(addDays(today, -i * 30));
    trend.push(buildTrendMonth(m, crewChanges, tasks, certificates, escalations, today));
  }

  const targets = [
    {
      id: 'crewChanges',
      name: 'Crew Changes',
      description: 'Monthly crew changes completed on time',
      target: String(KPI_TARGETS.crewChangesMonthly),
      weight: '20%',
      current: String(completedMtd),
      currentDisplay: `${Math.round((completedMtd / KPI_TARGETS.crewChangesMonthly) * 100)}%`,
      status: targetStatus(completedMtd, KPI_TARGETS.crewChangesMonthly),
    },
    {
      id: 'avgTime',
      name: 'Avg Crew Change Time',
      description: 'Days from request to crew onboard',
      target: `<${KPI_TARGETS.avgCrewChangeTimeDays} days`,
      weight: '15%',
      current: avgChangeTime != null ? `${avgChangeTime} days` : '—',
      currentDisplay: avgChangeTime != null ? `${avgChangeTime} days` : '—',
      status: avgChangeTime != null
        ? targetStatus(avgChangeTime, KPI_TARGETS.avgCrewChangeTimeDays, false)
        : { label: '—', tone: 'gy' },
    },
    {
      id: 'certCompliance',
      name: 'Certificate Compliance',
      description: '% of crew with valid certificates',
      target: `>${KPI_TARGETS.certCompliancePct}%`,
      weight: '20%',
      current: `${certCompliance}%`,
      currentDisplay: `${certCompliance}%`,
      status: targetStatus(certCompliance, KPI_TARGETS.certCompliancePct),
    },
    {
      id: 'taskCompletion',
      name: 'Task Completion',
      description: '% of assigned tasks completed on time',
      target: `>${KPI_TARGETS.taskCompletionPct}%`,
      weight: '15%',
      current: taskCompletion != null ? `${taskCompletion}%` : '—',
      currentDisplay: taskCompletion != null ? `${taskCompletion}%` : '—',
      status: taskCompletion != null
        ? targetStatus(taskCompletion, KPI_TARGETS.taskCompletionPct)
        : { label: '—', tone: 'gy' },
    },
    {
      id: 'escalation',
      name: 'Escalation Rate',
      description: '% of tasks escalated vs total',
      target: `<${KPI_TARGETS.escalationRatePct}%`,
      weight: '10%',
      current: `${escalationRate}%`,
      currentDisplay: `${escalationRate}%`,
      status: targetStatus(escalationRate, KPI_TARGETS.escalationRatePct, false),
    },
    {
      id: 'agentFill',
      name: 'Agent Fill Rate',
      description: '% of manning requests filled on time',
      target: `>${KPI_TARGETS.agentFillRatePct}%`,
      weight: '10%',
      current: `${agentFillRate}%`,
      currentDisplay: `${agentFillRate}%`,
      status: targetStatus(agentFillRate, KPI_TARGETS.agentFillRatePct),
    },
    {
      id: 'budget',
      name: 'Budget Variance',
      description: 'Deviation from crew budget',
      target: `±${KPI_TARGETS.budgetVariancePct}%`,
      weight: '5%',
      current: `${budgetVariance > 0 ? '+' : ''}${budgetVariance}%`,
      currentDisplay: `${budgetVariance > 0 ? '+' : ''}${budgetVariance}%`,
      status: targetStatus(Math.abs(budgetVariance), KPI_TARGETS.budgetVariancePct, false),
    },
    {
      id: 'satisfaction',
      name: 'Crew Satisfaction',
      description: 'Average crew feedback score',
      target: `>${KPI_TARGETS.crewSatisfaction}/5`,
      weight: '5%',
      current: '—',
      currentDisplay: '—',
      status: { label: 'N/A', tone: 'gy' },
    },
  ];

  const expiryAlerts = certificates
    .filter((c) => c.expiryDate)
    .map((c) => ({
      crew: c.crewMember || c.holderName || c.seafarerName || '—',
      vessel: c.vesselName || '—',
      certificate: c.name || c.certificateType || c.type || 'Certificate',
      expiryDate: c.expiryDate,
      expiryLabel: formatDateShort(c.expiryDate),
      tone: new Date(c.expiryDate) < today ? 'rd' : new Date(c.expiryDate) <= in30 ? 'yl' : 'gn',
    }))
    .sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate))
    .slice(0, 8);

  const actionItems = [
    ...activeTasks
      .filter((t) => isOverdue(t, today) || isDueToday(t, today) || ['urgent', 'critical', 'high'].includes(t.priority))
      .slice(0, 5)
      .map((t) => ({
        type: 'task',
        priority: t.priority || 'normal',
        action: t.title,
        vessel: t.vessel?.name || '—',
        due: isOverdue(t, today) ? 'OVERDUE' : isDueToday(t, today) ? 'TODAY' : formatDateShort(t.dueDate),
        tone: isOverdue(t, today) ? 'rd' : isDueToday(t, today) ? 'yl' : 'bl',
      })),
    ...crewChanges
      .filter((c) => {
        if (!c.targetDate || c.status === 'completed') return false;
        const d = new Date(c.targetDate);
        return d <= in30;
      })
      .slice(0, 3)
      .map((c) => ({
        type: 'crew_change',
        priority: 'high',
        action: `Crew change — ${c.referenceCode || c.changeType || 'Change'}`,
        vessel: c.vessel?.name || '—',
        due: formatDateShort(c.targetDate),
        tone: new Date(c.targetDate) <= today ? 'rd' : 'yl',
      })),
  ].slice(0, 6);

  const superintendentTasks = activeTasks.slice(0, 8).map((t) => ({
    title: t.title,
    assignedBy: t.createdByName || 'Superintendent',
    due: isOverdue(t, today) ? 'OVERDUE' : isDueToday(t, today) ? 'TODAY' : formatDateShort(t.dueDate),
    status: isOverdue(t, today) ? 'Overdue' : t.progressStatus || 'In Progress',
    tone: isOverdue(t, today) ? 'rd' : isDueToday(t, today) ? 'yl' : 'bl',
  }));

  const signOnOffCount = crewChanges.filter((c) => {
    const type = String(c.changeType || '').toLowerCase();
    return type.includes('sign on') || type.includes('sign off');
  }).length;

  const manningLevelPct = computeManningLevelPct(vesselManning);
  const onTimeCrewChangePct = computeOnTimeCrewChangePct(crewChanges);
  const retentionRatePct = computeRetentionRatePct(assignments, crewCount);
  const trainingCompletionPct = computeTrainingCompletionPct(trainingRecords);
  const nationalityMix = buildNationalityMix(nationalityAgg, crewCount);
  const attritionReasons = buildAttritionReasons(assignments, crewChanges);
  const monthlyTurnover = buildMonthlyTurnover(assignments);
  const atRiskCrew = buildAtRiskCrew(assignments, certificates, contracts);
  const undermannedVessels = vesselManning.filter((v) => v.shortfall > 0).length;
  const yearAgo = addDays(today, -365);
  const signOffsYtd = assignments.filter(
    (a) => a.signOffDate && new Date(a.signOffDate) >= yearAgo
  ).length;
  const joiningsYtd = assignments.filter(
    (a) => a.joiningDate && new Date(a.joiningDate) >= yearAgo
  ).length;
  const activeAssignments = assignments.filter((a) => a.status === 'Active').length;
  const expiringContracts60 = contracts.filter((c) => {
    if (!c.endDate) return false;
    const d = new Date(c.endDate);
    return d >= today && d <= addDays(today, 60);
  }).length;

  const sharedMetrics = {
    manningLevelPct,
    onTimeCrewChangePct,
    retentionRatePct,
    trainingCompletionPct,
    certCompliancePct: certCompliance,
    taskCompletionPct: taskCompletion,
    escalationRatePct: escalationRate,
    agentFillRatePct: agentFillRate,
    budgetVariancePct: budgetVariance,
    openCrewChanges: openCrewChangesCount,
    pendingApprovals: pendingApprovalsCount,
    certsExpiringSoon: certsExpiring30,
    certsExpired,
    managedCrew: crewCount,
    vesselCount,
  };

  const safety = buildSafetyMetrics({
    tasks,
    escalations,
    trainingRecords,
    certCompliance,
    vesselCount,
    tasksOverdue,
  });

  const avgTenureYears = computeAvgTenureYears(assignments, today);
  const rehireRatePct = computeRehireRatePct(assignments);
  const retentionByCategory = buildRetentionByCategory(assignments, yearAgo);
  const exitInterviews = buildExitInterviews(assignments);

  const retention = {
    ratePct: retentionRatePct,
    turnoverPct: Math.round((100 - retentionRatePct) * 10) / 10,
    avgTenureYears,
    rehireRatePct,
    signOffsYtd,
    joiningsYtd,
    activeAssignments,
    undermannedVessels,
    expiringContracts60,
    attritionReasons,
    monthlyTurnover,
    atRiskCrew,
    retentionByCategory,
    exitInterviews,
    retentionPrograms: buildRetentionPrograms(atRiskCrew, expiringContracts60),
  };

  const workforce = {
    retentionRatePct,
    activeCrew: crewCount,
    certExpiring60d: certificates.filter((c) => {
      if (!c.expiryDate) return false;
      const d = new Date(c.expiryDate);
      return d >= today && d <= addDays(today, 60);
    }).length,
    certCritical30d: certsExpiring30 + certsExpired,
    openRequisitions: openCrewChangesCount,
    manningCompliancePct: manningLevelPct,
    trainingCompletionPct,
    taskCompletionPct: taskCompletion,
    costEfficiencyPct: Math.max(0, Math.round((100 - Math.abs(budgetVariance)) * 10) / 10),
    nationalityMix,
    attritionReasons,
    manningUtilizationPct: manningLevelPct,
    vesselsBelowMin: undermannedVessels,
    pendingApprovals: pendingApprovalsCount,
    activeTasks: activeTasks.length,
    expiringContracts60,
  };

  let myTasksActiveCount = null;
  if (actor && (actor.role || actor.userType)) {
    try {
      const myTasksRes = await listTasks(clientId, { status: 'active', view: 'mine' }, actor);
      const myRows = myTasksRes?.data || myTasksRes || [];
      myTasksActiveCount = Array.isArray(myRows) ? myRows.length : null;
    } catch {
      myTasksActiveCount = null;
    }
  }

  return {
    overview: {
      managedCrew: crewCount,
      crewScopeLabel: 'Tenant Managed Crew Pool',
      crewStatusCounts: {
        total: crewCount,
        onBoard: onBoardCrewCount,
        onLeave: onLeaveCrewCount,
        inPool: inPoolCrewCount,
      },
      vesselCount,
      crewChangesDue30,
      openCrewChanges: openCrewChangesCount,
      pendingApprovals: pendingApprovalsCount,
      departmentPendingApprovals: pendingApprovalsCount,
      myPendingApprovals: myPendingApprovalsCount,
      pendingApprovalsScope: 'tenant_all_roles',
      myPendingApprovalsScope: 'role_inbox',
      certsExpiringSoon: certsExpiring30,
      certsExpired,
      tasksActive: activeTasks.length,
      myTasksActive: myTasksActiveCount,
      tasksTotal90d: tasks90d.length,
      tasksDueToday,
      tasksOverdue,
      travelBookingsPending: travelPending,
      certCompliancePct: certCompliance,
      taskCompletionPct: taskCompletion,
      actionItems,
      vesselManning,
      expiryAlerts,
      superintendentTasks,
    },
    current,
    trend,
    targets,
    strategic: buildStrategicRows(sharedMetrics),
    fleet: buildFleetRows(sharedMetrics),
    workforce,
    safety,
    retention,
    sidebar: {
      's-crewdb': crewCount,
      's-mytasks': myTasksActiveCount != null ? myTasksActiveCount : activeTasks.length,
      's-tasks': activeTasks.length,
      's-crewchange': openCrewChangesCount,
      's-signonoff': signOnOffCount,
      's-signon': signOnOffCount,
      's-expiry': certsExpiring30 + certsExpired,
      's-certexpiry': certsExpiring30 + certsExpired,
      's-kpi': completedMtd,
      's-fleet-vessels': vesselCount,
      's-approvals': myPendingApprovalsCount != null ? myPendingApprovalsCount : pendingApprovalsCount,
      's-dashboard': activeTasks.length,
      's-retention': signOffsYtd,
      'kpi-targets': myPendingApprovalsCount != null ? myPendingApprovalsCount : pendingApprovalsCount,
      kpi: completedMtd,
      analytics: crewCount,
      'kpi-analytics': safety.openIncidents,
    },
    generatedAt: new Date().toISOString(),
  };
}

module.exports = {
  KPI_TARGETS,
  buildCrewingKpis,
};
