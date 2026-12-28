import { readFileSync } from 'node:fs';
import { HUBSPOT_SCOPES } from '@churngrid/contract';
import { expect, test } from 'vitest';

test('the app at HubSpot asks for the same permissions as ChurnGrid does', () => {
  const file = new URL('../../../hubspot-app/src/app/app-hsmeta.json', import.meta.url);
  const { auth } = JSON.parse(readFileSync(file, 'utf8')).config;
  expect(auth.requiredScopes).toEqual(Object.keys(HUBSPOT_SCOPES));
  expect(auth.redirectUrls).toEqual(['https://churngrid.example/hubspot/connected']);
});
