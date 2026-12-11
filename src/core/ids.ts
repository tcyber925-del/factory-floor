import { randomUUID } from 'node:crypto';
import { ulid } from 'ulid';

export function uuid(): string {
  return randomUUID();
}

const prefixed = (prefix: string) => () => `${prefix}${ulid()}`;

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function isPrefixedUlid(value: string, prefix: string): boolean {
  return value.startsWith(prefix) && ULID_PATTERN.test(value.slice(prefix.length));
}

export const newId = {
  team: prefixed('team_'),
  user: prefixed('usr_'),
  session: prefixed('ses_'),
  apiKey: prefixed('key_'),
  factory: prefixed('fac_'),
  workItem: prefixed('wi_'),
  run: prefixed('run_'),
  agent: prefixed('agt_'),
  automation: prefixed('auto_'),
  schedule: prefixed('sched_'),
  webhook: prefixed('wh_'),
  webhookDelivery: prefixed('del_'),
  factoryEvent: prefixed('evt_'),
  outboxMessage: prefixed('obx_'),
  pullRequest: prefixed('pr_'),
  scorer: prefixed('sc_'),
  scorerResult: prefixed('scr_'),
  benchmark: prefixed('bm_'),
  benchmarkTask: prefixed('bmt_'),
  benchmarkRun: prefixed('bmr_'),
  benchmarkTrial: prefixed('bmtl_'),
  selfImprovementProposal: prefixed('sip_'),
  metricsDaily: prefixed('md_'),
  router: prefixed('rt_'),
  audit: prefixed('aud_'),
  repository: prefixed('repo_'),
  runner: prefixed('rnr_'),
  environment: prefixed('env_'),
  secret: prefixed('sec_'),
  mcpServer: prefixed('mcp_'),
  skill: prefixed('skl_'),
  integration: prefixed('int_'),
  conversation: prefixed('conv_'),
  factoryFile: prefixed('ff_'),
  configCheck: prefixed('chk_'),
  runEvent: prefixed('rev_'),
  artifact: prefixed('art_'),
  question: prefixed('q_'),
  attention: prefixed('att_'),
  specReview: prefixed('srev_'),
};
