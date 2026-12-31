// Tests that use Docker wait for their turn before they begin, and give it back after the last one
import { fetchImages, IMAGES } from '../packages/testing/src/images.ts';
import { turn } from './turn.mjs';

/** Whole packages, some files, and in any other package the folder with tests of plain functions. */
const WITHOUT_DOCKER =
  /^(\.\/)?(packages\/((contract|tokens|egress|books|mail|ui|testing)\b|[a-z-]+\/test\/plain\b|((digest|health|settings)\/test\/rules|scores\/test\/(hourly|rules|together)|models\/test\/words|maps\/test\/(change|records|suggest))\.test\.ts$)|apps\/(backup\b|api\/test\/(settings|first-run|post|installation|install)\.test\.ts$))/;

export default async () => {
  // `pnpm check` holds the turn for all the suites it runs
  if (process.env.CHURNGRID_TURN) return;
  const asked = process.argv.slice(2).filter((word) => /^(\.\/)?(packages|apps)\//.test(word.replaceAll('\\', '/')));
  if (asked.length > 0 && asked.every((word) => WITHOUT_DOCKER.test(word.replaceAll('\\', '/')))) return;
  const end = await turn();
  // Nearly every test needs these two. The others are fetched when a test asks for them
  await fetchImages([IMAGES.postgres, IMAGES.objects]);
  return end;
};
