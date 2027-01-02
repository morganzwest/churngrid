import type { Item } from '@churngrid/storage';

/**
 * Every place that can hold something about a record, and what erasing one does there (FR-153). A new column, table or
 * kind of file fails the test beside this until somebody has decided about it.
 */
export type Rule =
  /** The row goes. */
  | 'delete'
  /** What is worked out from the record goes, and is worked out again when somebody asks. */
  | 'forget'
  /** The row stays, without the record. */
  | 'clean'
  /** People write what they like here. The name and the ID are taken out of it. */
  | 'words'
  /** Counts and fingerprints, which are made right again. */
  | 'count'
  /** The audit trail keeps the ID, which points to nobody any more (FR-155). */
  | 'keep';

interface Place {
  /** Columns that say nothing about any record: our own IDs, times, settings, and who works here. */
  plain: string;
  held?: Record<string, Rule>;
}

const OURS = 'org_id workspace_id';
export const TABLES: Record<string, Place> = {
  // The installation, and the people who work with it
  organisations: { plain: 'id name created_at trust_days session_hours first_role runs_installation' },
  workspaces: { plain: 'id org_id name created_at second_approval', held: { about: 'words' } },
  deletions: { plain: `${OURS} person asked_at due_at waited looked_at looked_by removing_since` },
  memberships: {
    plain: 'org_id user_id role status created_at source by_group external_id names changed_at no_mail',
  },
  scim_tokens: { plain: 'id org_id hash prefix created_at used_at held_at' },
  scim_groups: { plain: 'id org_id name external_id role created_at changed_at' },
  scim_group_members: { plain: 'org_id group_id user_id' },
  domains: { plain: 'org_id name record proved_at created_at' },
  sso_connections: {
    plain:
      'org_id protocol name issuer entry certificates client_id secret_id tested_at asks_again is_on required keeper',
  },
  sign_ons: { plain: 'hash org_id kind session_id expires_at' },
  invitations: { plain: 'id org_id email name role invited_by created_at expires_at' },
  org_keys: { plain: 'org_id version wrapped wrapped_by created_at destroyed_at' },
  sealed_values: { plain: `id ${OURS} purpose key_version nonce tag ciphertext created_at` },
  api_keys: {
    plain: `id ${OURS} person name start hash can addresses days created_at expires_at replaced_at revoked_at used_at refused`,
  },
  programs: { plain: 'name release since at told' },
  // `body` has the ID that an erasure is about, for the few seconds until it is written down outside (issue 3). In
  // `detail` it waits for an Owner who has to erase it by hand, because its question is no longer there
  notes_kept: { plain: 'one last line' },
  notes_waiting: { plain: `id seq ${OURS} kind ref at`, held: { body: 'keep' } },
  came_back: { plain: `${OURS} kind ref what found_at`, held: { detail: 'keep' } },
  schedules: { plain: 'name due_at lease lease_until last_ok_at' },
  // An entry has no name of a client in it, and only the ID in `ref` or `detail` (FR-112)
  ledger_entries: {
    plain: 'org_id chain seq at type actor goal text detail_hash detail_removed prev hash',
    held: { ref: 'keep', detail: 'keep' },
  },
  // `refs` has the note of a training that waits, and `result` who would move furthest with another version (FR-99)
  jobs: {
    plain: `id ${OURS} kind request_key actor status stage progress stages problem tries most_tries cancel_asked run_after lease lease_until created_at started_at finished_at doing`,
    held: { refs: 'words', result: 'delete' },
  },

  ledger_starts: { plain: 'chain org_id seq hash key_version signature' },

  // Where rows come from
  uploads: {
    plain: `id ${OURS} person size modified piece storage key_version salt status look choices job_id problem created_at expires_at`,
    held: { name: 'delete' },
  },
  upload_pieces: { plain: `${OURS} upload_id number receipt`, held: { fingerprint: 'delete' } },
  connections: {
    plain: `id ${OURS} person kind host port database username region folder authority credential status problem job_id created_at expires_at check_at account choices`,
  },
  approval_trips: { plain: `hash ${OURS} person kind created_at` },
  connection_tries: { plain: 'org_id what count until' },
  sources: {
    plain: `id ${OURS} kind name detail settings status problem job_id created_at synced_at removed_at cleared_at connection_id every due_at changed`,
  },
  source_tables: { plain: `id ${OURS} source_id position name label key synced added sight partly` },
  schema_versions: { plain: `${OURS} source_id number tables change person created_at` },
  snapshots: {
    plain: `id ${OURS} source_id number shape taken_at erased`,
    held: { rows: 'count', fingerprint: 'count', tables: 'count' },
  },

  record_changes: {
    plain: `${OURS} table_id key size at times fresh`,
    held: { record_id: 'delete', given: 'delete' },
  },

  // Questions, and what people decided about them. What a question is called is like the name of a workspace or a source:
  // it is about many records, and the audit trail repeats it
  goals: { plain: `id ${OURS} setup created_at` },
  setting_versions: {
    plain: `${OURS} goal_id kind number map_number person created_at`,
    held: { body: 'clean', note: 'words', fingerprint: 'count' },
  },
  setting_drafts: { plain: `${OURS} goal_id kind person changed_at`, held: { body: 'clean' } },
  name_links: {
    plain: `id ${OURS} goal_id main_id table_id about person decided_at since until dropped`,
    held: { name: 'delete', record: 'delete' },
  },
  name_guesses: {
    plain: `${OURS} what position rows close`,
    held: { name: 'forget', records: 'forget' },
  },
  match_counts: { plain: `${OURS} what copies main_id table_id counted_at`, held: { result: 'forget' } },
  recipe_answers: { plain: `${OURS} goal_id look what day`, held: { result: 'forget' } },
  data_checks: { plain: `${OURS} goal_id what day`, held: { result: 'forget' } },

  // Versions. Their files hold patterns, and a category only where ten records share it (FR-154)
  datasets: {
    plain: `id ${OURS} goal_id question_number map_number recipe_number copies created_at`,
    held: { result: 'count' },
  },
  model_versions: {
    plain: `id ${OURS} goal_id dataset_id number stage result person created_at replace_by`,
    held: { note: 'words' },
  },
  promotions: {
    plain: `id ${OURS} goal_id version_id state requested_by requested_at was decided_by decided_at`,
    held: { reason: 'words', refusal: 'words' },
  },

  // Scores
  runs: {
    plain: `id ${OURS} goal_id version_id at why person day copied horizon high medium starting_point facts windows rows copies tables before`,
    held: {
      records: 'count',
      high_records: 'count',
      medium_records: 'count',
      value: 'count',
      unvalued: 'count',
      results: 'count',
    },
  },
  scores: {
    plain: `${OURS} goal_id run_id at rank chance soon was money term value newly_high`,
    held: { record_id: 'delete', record_like: 'delete', name: 'delete', owner: 'delete', reasons: 'delete' },
  },
  single_scores: {
    plain: `id ${OURS} goal_id version_id at person route sent chance`,
    held: { record_id: 'delete', record_like: 'delete', answer: 'delete' },
  },
  // One that somebody was in goes whole. It would only have been there for a week
  batches: {
    plain: `id ${OURS} goal_id at person route upload_id job_id records problem until`,
    held: { name: 'delete', result: 'delete' },
  },
  retries: { plain: `${OURS} person retry at asked made` },

  // What people do about a score, and what was seen by looking back and ahead
  actions: {
    plain: `id ${OURS} goal_id kind owner due status outcome done_on chance version_id changes person created_at`,
    held: { record_id: 'delete', note: 'words' },
  },
  watches: { plain: `${OURS} goal_id look version_id run_id run_at day at`, held: { result: 'forget' } },

  // What a report says is in its files
  report_settings: { plain: `${OURS} goal_id names done` },
  report_people: { plain: `${OURS} goal_id user_id` },
  reports: {
    plain: `id ${OURS} goal_id number month version person made_at changed_at contact_day contact`,
    held: { fingerprint: 'count' },
  },

  // Telling people and other systems
  notifications: { plain: `id ${OURS} user_id kind ref goal_id person created_at read_at over_at mail_at mail_tries` },
  digests: { plain: `${OURS} goal_id day time many band skip names next_at` },
  digest_people: { plain: `${OURS} goal_id manager user_id off` },
  digest_sends: {
    plain: `id ${OURS} goal_id user_id due_at test test_of mail_at mail_tries sent_at records problem`,
  },
  webhooks: { plain: `id ${OURS} url address events secret created_at paused_at paused_by failures hold_until` },
  webhook_calls: {
    plain: `webhook_id event_id ${OURS} type test status tries created_at run_at lease_until tried_at answer problem`,
    held: { body: 'delete' },
  },
  hubspot_trips: { plain: `hash ${OURS} person created_at` },
  hubspot_connections: {
    plain: `${OURS} portal_id account person connected_at access_token refresh_token access_until renew_at ended_at save`,
  },
  hubspot_maps: { plain: `${OURS} record goal_id property` },
  hubspot_calls: {
    plain: `portal_id callback_id ${OURS} at goal_id record problem waiting saving missed run_at`,
    held: { object_id: 'delete', record_id: 'delete', answer: 'delete' },
  },

  // What others said about a record
  outside_services: {
    plain: `${OURS} kind key person created_at problem left_over rest_until answered_at told_at monthly_limit`,
  },
  jev_answers: { plain: `${OURS} question asked_at`, held: { note: 'delete', value: 'delete', sure: 'delete' } },
  jev_spend: { plain: `${OURS} month tokens` },
  company_answers: { plain: `${OURS} asked_at again_at`, held: { number: 'delete', answer: 'delete' } },

  // What was asked for here
  privacy_rules: { plain: `${OURS} single_days run_months copy_months trail_months blocked done` },
  record_requests: {
    plain: `id ${OURS} goal_id kind state number counts problem person job_id created_at confirmed_at ended_at`,
    held: { record_id: 'delete', alike: 'delete', found: 'delete' },
  },
  // Its hashes say nothing without the key
  suppressed_ids: { plain: `${OURS} request_id table_id column_name own tidied near allowed hash` },
  old_copies: { plain: `id ${OURS} tables` },
};

/** The same for every kind of file. `temporary`: only there while a job runs, and none runs beside an erasure. */
export const FILES: Record<Item['kind'], Rule | 'plain' | 'temporary'> = {
  snapshot: 'clean',
  manifest: 'count',
  dataset: 'clean',
  model: 'plain',
  run: 'clean',
  batch: 'delete',
  report: 'clean',
  upload: 'delete',
  look: 'clean',
  fetched: 'temporary',
  names: 'temporary',
  export: 'delete',
};
