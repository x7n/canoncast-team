// Fresh synthetic trial, using the same v1 contract as core's waiting run.
export const launch = {
  version: 1, runId: 'run-2', decisionId: 'channel', revision: 1,
  reviewer: 'reviewer-2',
  question: 'Where should the launch team announce the beta?',
  options: ['newsletter', 'webinar'],
  evidence: [{ id: 'plan', revision: '4' }, { id: 'survey', revision: '1' }],
}
