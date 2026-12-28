import { readFileSync } from 'node:fs';
import { HUBSPOT_ANSWERS, HUBSPOT_KINDS, HUBSPOT_RECORDS, HUBSPOT_SCOPES } from '@churngrid/contract';
import { expect, test } from 'vitest';

const read = (file: string) =>
  JSON.parse(readFileSync(new URL(`../../../hubspot-app/src/app/${file}`, import.meta.url), 'utf8')).config;

test('the app at HubSpot asks for the same permissions as ChurnGrid does', () => {
  const { auth } = read('app-hsmeta.json');
  expect(auth.requiredScopes).toEqual(Object.keys(HUBSPOT_SCOPES));
  expect(auth.redirectUrls).toEqual(['https://churngrid.example/hubspot/connected']);
});

test('the workflow action names every record type, every answer and our two addresses', () => {
  const action = read('workflow-actions/evaluate-hsmeta.json');
  expect(action.actionUrl).toBe('https://churngrid.example/api/hubspot/evaluate');
  const [question] = action.inputFields;
  expect(question.typeDefinition.optionsUrl).toBe('https://churngrid.example/api/hubspot/questions');
  expect(action.objectTypes.toSorted()).toEqual(HUBSPOT_KINDS.map((k) => HUBSPOT_RECORDS[k].type).toSorted());
  const outputs = action.outputFields.map((o: { typeDefinition: { name: string; type: string } }) => [
    o.typeDefinition.name,
    { type: o.typeDefinition.type, label: action.labels.en.outputFieldLabels[o.typeDefinition.name] },
  ]);
  expect(Object.fromEntries(outputs)).toEqual(HUBSPOT_ANSWERS);
});
