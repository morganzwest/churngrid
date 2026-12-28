import { describe, expect, it } from 'vitest';
import { masked, namesOf } from '../src/masking.ts';

// Everybody and every company here is made up
const names = namesOf(
  [
    'Harbour Dental Ltd',
    'Tidewell Payroll',
    'Apex',
    'The Copper Kettle Limited',
    "O'Brien & Sons",
    'Harrow & Finch Ltd',
    'Dr Priya Dowerah',
    'Smith and Jones and Webb and Clarke Accountants',
  ],
  ['Oluwaseun Adeyemi-Clarke', 'Zofia Brzezinska', 'Sarah'],
);
const cases: [note: string, sent: string][] = [
  ['Write to s.whitfield+billing@harbour.example.co.uk today', 'Write to [email] today'],
  ['Rang 020 7946 0123 and +44 (0)7700 900123, no answer', 'Rang [phone] and [phone], no answer'],
  ['Card 4000 0000 0000 0002 was refused', 'Card [phone] was refused'],
  ['Due 2025-03-12, 14 seats at £1,250.00, ticket 48213', 'Due 2025-03-12, 14 seats at £1,250.00, ticket 48213'],
  ['Sarah Whitfield is unhappy. sarah wants to leave', '[name] is unhappy. [name] wants to leave'],
  ['Mrs Okonkwo-Hall said no; Dr. van Dyke agreed', 'Mrs [name] said no; Dr. [name] agreed'],
  ["Harbour Dental's server is down again", '[name] server is down again'],
  ['harbour dental called', '[name] called'],
  ['Apex called, at the apex of the season', '[name] called, at the apex of the season'],
  ['Spoke to oluwaseun, then to Adeyemi-Clarke', 'Spoke to oluwaseun, then to [name]'],
  ['Hi Brzezinska, thanks', 'Hi [name], thanks'],
  [
    'Will you call? May we wait? Mark called. I asked Will',
    'Will you call? May we wait? [name] called. I asked [name]',
  ],
  ['We will mark it in may, with grace', 'We will mark it in may, with grace'],
  ['Regards,\nPriya', 'Regards,\n[name]'],
  ['Joanna. The server is down', '[name]. The server is down'],
  ["O'Brien & Sons want a quote", '[name] want a quote'],
  ['Mr J. Okonkwo rang. The line is dead', 'Mr [name] rang. The line is dead'],
  ['Dear Mr van der Merwe, thanks', 'Dear Mr [name], thanks'],
  ['Harrow and Finch rang, and Copper Kettle too', '[name] rang, and [name] too'],
  ['Seán Murphy rang, then Chloë', '[name] rang, then [name]'],
  ['Ring 07700–900123', 'Ring [phone]'],
  ['Mr J.R. Okonkwo rang', 'Mr [name] rang'],
  ['Sea\u0301n rang', '[name] rang'],
  ['Sarah Okafor is waiting', '[name] is waiting'],
  ['Smith & Jones and Webb and Clarke Accountants rang', '[name] rang'],
  // A client can be a person
  ['Ms Dowerah rang. Dowerah is waiting', 'Ms [name] rang. [name] is waiting'],
  ['', ''],
];
describe('what leaves with a note', () => {
  it.each(cases)('%j', (note, sent) => expect(masked(note, names)).toBe(sent));
  it('takes no longer for a note that somebody made to be slow', () => {
    const started = performance.now();
    for (const piece of ['a.', '1 ', '1-', 'a@a.', 'Hi ', "a'", '+(']) masked(piece.repeat(20_000), names);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
