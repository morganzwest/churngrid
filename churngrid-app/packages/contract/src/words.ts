/** One word for each thing, in the console, the API and the code. Section 3 of the plan is the source. */
export const WORDS = {
  organisation: 'A customer of ChurnGrid. Holds people, sign-in rules and workspaces.',
  workspace: 'A separate set of sources, questions, keys and history inside an organisation.',
  question: 'What is being predicted, for whom and how far ahead.',
  record: 'One thing being scored: a client, an account, a deal.',
  outcome: 'The yes-or-no answer being predicted.',
  source: 'A place data comes from: a database, a bucket, a file, HubSpot.',
  copy: "A dated, unchangeable copy of a source's rows.",
  shape: 'The columns and types a source had at a moment.',
  'data map': 'What the columns mean.',
  match: 'A person’s decision that a name in another table is a certain record.',
  recipe: 'The ordered steps that turn raw tables into facts.',
  fact: 'One thing the model may look at.',
  'reference date': 'The day a fact is worked out as of.',
  dataset: 'A frozen copy of the exact rows a version learned from.',
  version: 'A trained model. It never changes once made.',
  score: 'The chance of the outcome for one record, with its reasons.',
  reason: 'How far one fact moved this score up or down, in points out of 100.',
  window: 'A number of days ahead: 30, 60, 90 or 180.',
  forecast: "Expected monthly revenue from today's clients, with a likely range.",
  digest: "The weekly email that lists one manager's own riskiest clients.",
  report: 'A frozen summary of one month.',
  action: 'A thing a person will do about a score.',
} as const;

/** Words that never appear on a screen, except on the Technical detail tab. */
export const AVOID = [
  'feature',
  'inference',
  'endpoint',
  'artefact',
  'artifact',
  'AUC',
  'precision',
  'recall',
  'hyperparameter',
] as const;

const avoid = new RegExp(`\\b(${AVOID.join('|')})s?\\b`, 'gi');
export const wordsToAvoid = (text: string): string[] => text.match(avoid) ?? [];
