import { sql } from 'drizzle-orm';
import { modelVersions } from './schema.ts';

/** The same as `isTested`, for a query that reads `modelVersions` and does not need the whole result. */
export const versionTested = sql<boolean>`${modelVersions.result} #>> '{methods,0,quality}' is distinct from 'too_few'`;
