import type { PublicAnswer } from '@churngrid/contract';
import type { OneScore } from './single.ts';
import { money, plain, rounded } from './words.ts';

const TOP = 5;
/** An answer as other systems get it (13.1 in the plan). The name of the record is left out: whoever asks has its ID. */
export function forOthers(one: OneScore, reasons: 'top' | 'all'): PublicAnswer<'POST /goals/{goal}/scores'> {
  if (!one.at) throw new Error('A what-if is for the console only');
  return {
    score_id: one.id,
    run_id: one.run,
    record_id: one.record,
    at: one.at.toISOString(),
    model_version: one.version,
    model_tested: one.tested,
    recipe_version: one.recipe,
    data_up_to: one.day,
    probability: rounded(one.chance, 4),
    band: one.band,
    ...(one.chances.length > 0
      ? { chances: Object.fromEntries(one.chances.map(({ days, chance }) => [days, rounded(chance, 4)])) }
      : {}),
    starting_point: rounded(one.starting_point, 4),
    ...money(one.value),
    reasons: one.reasons.slice(0, reasons === 'all' ? undefined : TOP).map(plain),
    warnings: one.warnings,
    ...(one.took_ms === null ? {} : { took_ms: one.took_ms }),
  };
}
