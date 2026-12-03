export const pipelineCheckNames = [
  'hourly_collection', 'evening_discovery', 'rss_archive', 'analysis_tasks', 'checker_pass_rate',
  'keyword_citations', 'daily_recap', 'monthly_spend', 'database_storage', 'filesystem_storage',
  'receipt_missing', 'receipt_unavailable',
] as const;

export type PipelineCheckName = typeof pipelineCheckNames[number];
export interface PipelineHealth {
  status: 'ok' | 'degraded';
  failingChecks: PipelineCheckName[];
}
