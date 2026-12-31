const GOAL = 'goal_01JG0V7Q5M8X2B4D6F8H0K2M4P';
const RUN = 'run_01JG0V7Q5M8X2B4D6F8H0K2M4P';
/**
 * What ChurnGrid can tell another system about (13.3 in the plan), with an example of what each one sends, for a test
 * call. Later versions only add fields.
 */
export const WEBHOOK_EVENTS = {
  'score.high': {
    when: 'A record becomes high risk',
    // One call for all that a scoring run found, with where to ask for them
    example: {
      goal: GOAL,
      data: {
        run_id: RUN,
        became_high: 12,
        model_version: 2,
        model_tested: true,
        list: `https://churngrid.example/v1/goals/${GOAL}/runs/${RUN}/scores?became_high=true`,
      },
    },
    /** What a record that is scored by itself sends. */
    ofOne: {
      goal: GOAL,
      data: {
        score_id: 'scr_01JG0V7Q5M8X2B4D6F8H0K2M4P',
        record_id: 'C-1002',
        probability: 0.4312,
        band: 'high',
        main_reason: 'Months to renewal',
        model_version: 2,
        model_tested: true,
      },
    },
  },
  'run.finished': {
    when: 'A scoring run finishes',
    example: {
      goal: GOAL,
      data: { run_id: RUN, records: 620, high: 31, model_version: 2, model_tested: true },
    },
  },
  'model.live': {
    when: 'A version goes live',
    example: { goal: GOAL, data: { model_version: 2, model_tested: true } },
  },
  'source.drift': {
    when: 'A source changes shape',
    example: { goal: null, data: { source_id: 'src_01JG0V7Q5M8X2B4D6F8H0K2M4P', source: 'Clients' } },
  },
  'model.suggested': {
    when: 'A version that ChurnGrid suggests is trained',
    example: { goal: GOAL, data: { model_version: 3, model_tested: true } },
  },
} as const;
/** What may be wrong at an address that is called, in words. Anything else that goes wrong is our own fault. */
export const CALL_PROBLEMS: Readonly<Record<string, string>> = {
  'address-refused': 'It leads to a private network, where ChurnGrid does not go.',
  'name-not-found': 'Its name was not found. Check the spelling.',
  'connection-failed': 'Nothing answered there.',
  'timed-out': 'There was no answer within 10 seconds.',
  'redirect-refused': 'It redirects to another address. Use that one instead.',
  'certificate-refused': 'No secure connection could be made. Check its certificate and the port.',
  'answer-too-large': 'Its answer was over 256 KB. An empty answer is enough.',
};
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
type Plain<T> = { [K in keyof T]: T[K] extends number ? number : T[K] extends boolean ? boolean : string };
/** What belongs under `data` for each kind. */
export type WebhookData<E extends WebhookEvent> =
  Plain<(typeof WEBHOOK_EVENTS)[E]['example']['data']> | (E extends 'score.high' ? OfOne : never);
type OfOne = Omit<Plain<(typeof WEBHOOK_EVENTS)['score.high']['ofOne']['data']>, 'record_id'> & {
  /** Null for one that was sent without an ID. */
  record_id: string | null;
};
