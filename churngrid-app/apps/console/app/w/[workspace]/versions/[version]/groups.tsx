import { type GroupTested, pounds, type Question } from '@churngrid/contract';
import { Badge, Card, Table } from '@churngrid/ui';
import type { VersionPage } from '../../../../../lib/models.tsx';
import { capital } from '../../../../../lib/scores.tsx';
import { many, number } from '../../../../../lib/sources.ts';

type Finding = GroupTested['findings'][number];
const NAMES: Record<Finding, (question: Question) => string> = {
  harder_to_tell: () => 'Harder to tell apart',
  more_left: ({ past }) => `More ${past} than it said`,
  fewer_left: ({ past }) => `Fewer ${past} than it said`,
};
const FIRST = 2;

/** For whom the version is less good (FR-172 to FR-174): the clearest one or two, and all of them behind a control. */
export function Groups({ page, monthly }: { page: VersionPage; monthly: boolean }) {
  const { question } = page.goal;
  const { noun, nouns, past, will, stay } = question;
  const [best] = page.result.methods;
  const groups = page.result.by_group;
  if (!best || page.quality === 'guessing' || page.quality === 'too_few' || groups?.length === 0) return null;
  const title = 'Is it as good for everyone?';
  if (!groups)
    return (
      <Card title={title}>
        <p>This version was made before ChurnGrid looked at that. The next one you train will say.</p>
      </Card>
    );
  const standOut = groups.filter((g) => g.place !== null).sort((a, b) => (a.place ?? 0) - (b.place ?? 0));
  const more = standOut.length - FIRST;
  const enough = groups.filter((g) => g.enough).length;
  const few = groups.length - enough;
  const pairs = (ranking: number | null) => `${Math.round((ranking ?? 0) * 100)} times in 100`;
  const says = (group: GroupTested, finding: Finding) =>
    finding === 'harder_to_tell'
      ? `It is worse at telling who will ${will}. It puts a ${noun} who ${past} above one who ${stay} ${pairs(group.ranking)}, and ${pairs(best.ranking)} among everyone. Do not rely on the order here.`
      : `It expected ${number(Math.round(group.expected))} to ${will}, and ${number(group.yes)} did. Take its percentages here as too ${finding === 'more_left' ? 'low' : 'high'}.`;
  return (
    <Card title={title} about={standOut.length > 0 && 'Mostly. Take care with these.'}>
      {standOut.length > 0 ? (
        <>
          <ul className="list plain">
            {standOut.slice(0, FIRST).map((g) => (
              <li key={nameOf(g)}>
                <div className="grow wraps">
                  <span className="row">
                    <strong>{nameOf(g)}</strong>
                    <Found group={g} question={question} />
                  </span>
                  <div>{g.findings.map((f) => says(g, f)).join(' ')}</div>
                  <div className="muted small">
                    Based on {many(g.records, noun, nouns)} in the test, {number(g.yes_records)} of whom {past}.{' '}
                    {monthly && `Counting each once for every month of the test, that is ${number(g.yes)}, and `}
                    {number(g.found)} of them were in its riskiest tenth.
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {more > 0 && (
            <p>
              {number(more)} more {more === 1 ? 'stands' : 'stand'} out. The list below marks{' '}
              {more === 1 ? 'it' : 'them'}.
            </p>
          )}
        </>
      ) : (
        <p>
          {enough > 0
            ? `No group stands out. In the ${many(enough, 'group')} with enough ${nouns} to tell, there is no clear difference.`
            : `Too few to tell. No group has 10 ${nouns} who ${past} in the test.`}
          {enough > 0 && few > 0 && ` ${number(few)} more ${few === 1 ? 'has' : 'have'} too few to tell.`}
        </p>
      )}
      <details className="more">
        <summary>Show all {number(groups.length)} groups</summary>
        <p className="hint">
          {monthly && `A ${noun} counts once for every month of the test, except in the first column. `}
          Where fewer {will}, fewer are in the riskiest tenth, so that column alone says little.
        </p>
        <Table<GroupTested>
          label="How it did for each group"
          dense
          rows={groups}
          rowKey={nameOf}
          columns={[
            { title: 'Group', wide: true, cell: (g) => <strong className="wrap">{nameOf(g)}</strong> },
            { title: capital(nouns), number: true, cell: (g) => number(g.records) },
            { title: 'Expected', number: true, cell: (g) => number(Math.round(g.expected)) },
            { title: `Really ${past}`, number: true, cell: (g) => number(g.yes) },
            { title: 'In the riskiest tenth', number: true, cell: (g) => `${number(g.found)} of ${number(g.yes)}` },
            {
              title: 'Ranks a pair correctly',
              number: true,
              cell: (g) => (g.ranking === null ? '–' : `${Math.round(g.ranking * 100)} in 100`),
            },
            {
              title: 'Result',
              cell: (g) =>
                g.findings.length > 0 ? (
                  <Found group={g} question={question} />
                ) : (
                  <span className="muted">{g.enough ? 'No clear difference' : 'Too few to tell'}</span>
                ),
            },
          ]}
        />
        <p className="hint">
          The more groups are looked at, the clearer a difference has to be. Luck alone would name one in at most 1
          version of 20.
        </p>
      </details>
    </Card>
  );
}

function Found({ group, question }: { group: GroupTested; question: Question }) {
  return group.findings.map((f) => (
    <Badge key={f} tone="warn">
      {NAMES[f](question)}
    </Badge>
  ));
}

function nameOf({ label, unit, value, low, high }: GroupTested): string {
  const write = unit === 'money' ? pounds : number;
  const from = low === null ? null : write(low);
  const to = high === null ? null : write(high);
  const range = from && to ? `${from} to ${to}` : from ? `${from} or more` : to ? `under ${to}` : 'not known';
  return `${label}: ${value ?? range}`;
}
