import { expect, it } from 'vitest';
import { companyNumber } from '../src/numbers.ts';

it.each([
  ['01234567', '01234567'],
  // A table that kept them as numbers has lost the zeros
  ['1234567', '01234567'],
  [' 12345 ', '00012345'],
  ['1234567.0', '01234567'],
  ['sc 123456', 'SC123456'],
  ['OC-12345', 'OC012345'],
  ['NI.654321', 'NI654321'],
  ['r0000042', 'R0000042'],
  ['IP12345R', 'IP12345R'],
])('reads %j as %s', (written, number) => expect(companyNumber(written)).toBe(number));

it.each([
  '',
  '1234',
  '123456789',
  'GB123456789',
  'AB123456',
  'Harbour Ltd',
  '07700 900123',
  'a@b.example',
  '1985-03-12',
  '12-34-56',
  '020 7946',
  '1/../2',
])('does not take %j for one, so it is never sent', (written) => expect(companyNumber(written)).toBeNull());
