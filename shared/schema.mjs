import { checkIdsFor } from './checks.mjs';

const resourceTypes = ['web', 'wallet', 'agent', 'repo', 'backup'];

export function validateReport(report) {
  const checkIds = checkIdsFor(report?.resource?.type);
  if (!report || report.schemaVersion !== '0.1' || typeof report.id !== 'string' ||
      !Number.isFinite(Date.parse(report.createdAt)) ||
      !resourceTypes.includes(report.resource?.type) ||
      typeof report.resource?.value !== 'string' || !Array.isArray(report.checks) ||
      report.checks.length !== checkIds.length) throw new Error('invalid_report');
  const seen = new Set();
  for (const check of report.checks) {
    if (!checkIds.includes(check.id) || seen.has(check.id) ||
        !['pass', 'fail', 'not_observed', 'not_applicable'].includes(check.status) ||
        typeof check.reason !== 'string') throw new Error('invalid_check');
    seen.add(check.id);
  }
  if (report.recommendations !== undefined && (!Array.isArray(report.recommendations) || report.recommendations.some(item =>
    !item || !seen.has(item.checkId) || !['high', 'medium', 'low'].includes(item.priority) ||
    !['fix', 'review', 'verify'].includes(item.kind) || !resourceTypes.includes(item.target?.type) ||
    typeof item.target.value !== 'string' || !item.target.value ||
    [item.title, item.finding, item.action, item.verification].some(field => typeof field !== 'string' || !field.trim())))) {
    throw new Error('invalid_recommendations');
  }
  return report;
}
