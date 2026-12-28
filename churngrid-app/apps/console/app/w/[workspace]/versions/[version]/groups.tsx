import { type GroupTested, percent, pounds, type Question } from '@churngrid/contract';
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
  const { noun, nouns, past, stay } = question;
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
  const those = `${capital(nouns)} that ${past}`;
  const all = `Show all ${number(groups.length)} groups`;
  const says = (group: GroupTested, finding: Finding) =>
    finding === 'harder_to_tell'
      ? `Of one from the ${nouns} that ${past} and one from those that ${stay}, it puts the right one first ${inAHundred(group.ranking)} times in 100. In the other groups it is ${inAHundred(group.others)}. Do not choose among these ${nouns} by score alone.`
      : `It gave these ${nouns} a chance of ${share(group.expected, group)} on average, and ${share(group.yes, group)} really ${past}. ${finding === 'more_left' ? 'The score may be too low for them, so check them even when it is low.' : 'The score may be too high for them, so check before you act on a high one.'}`;
  return (
    <Card
      title={title}
      about={standOut.length > 0 && `Not for ${many(standOut.length, 'group')}. Take care with the scores there.`}
    >
      {standOut.length > 0 ? (
        <>
          <ul className="list plain">
            {standOut.slice(0, FIRST).map((g) => (
              <li key={keyOf(g)}>
                <div className="grow wraps">
                  <span className="row">
                    <strong>{nameOf(g)}</strong>
                    <Found group={g} question={question} />
                  </span>
                  <div>{g.findings.map((f) => says(g, f)).join(' ')}</div>
                  <div className="muted small">
                    Based on {many(g.records, noun, nouns)} in the test, and {number(g.yes_records)} of them {past}.
                    {monthly && ' The numbers above count each of them once for every month of the test.'}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {more > 0 && (
            <p>
              {number(more)} more {more === 1 ? 'stands' : 'stand'} out. All {number(standOut.length)} come first under
              “{all}”.
            </p>
          )}
        </>
      ) : (
        <p>
          {enough > 0
            ? `No group stands out. In the ${many(enough, 'group')} with enough to go by, there is no clear difference.`
            : `Too few to tell. No group has 10 ${nouns} that ${past} in the test.`}
          {enough > 0 && few > 0 && ` ${number(few)} more ${few === 1 ? 'has' : 'have'} too few to tell.`}
        </p>
      )}
      <details className="more">
        <summary>{all}</summary>
        <p className="hint">
          {monthly && `Each ${noun} counts once for every month of the test, except under “${those}”. `}
          “Too few to tell” means that fewer than 10 different {nouns} {past}, and fewer than 10 were expected to. A
          group with few of them has few in the riskiest tenth too, which does not mean that the version is worse for
          it. Of facts with many values, only the 10 most common are looked at.
        </p>
        <Table<GroupTested>
          label="How it did for each group"
          dense
          rows={[...standOut, ...groups.filter((g) => g.place === null)]}
          rowKey={keyOf}
          columns={[
            { title: 'Group', wide: true, cell: (g) => <strong className="wrap">{nameOf(g)}</strong> },
            { title: those, number: true, cell: (g) => `${number(g.yes_records)} of ${number(g.records)}` },
            { title: 'Expected', number: true, cell: (g) => number(g.expected) },
            { title: `Really ${past}`, number: true, cell: (g) => number(g.yes) },
            { title: 'In the riskiest tenth', number: true, cell: (g) => `${number(g.found)} of ${number(g.yes)}` },
            {
              title: 'Right one first',
              number: true,
              cell: (g) => (g.ranking === null ? 'Too few' : `${inAHundred(g.ranking)} in 100`),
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
          The more groups are looked at, the clearer a difference has to be. By luck alone, at most 1 version in 20
          would have any group marked.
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

const inAHundred = (ranking: number | null) => Math.round((ranking ?? 0) * 100);

function share(some: number, { rows }: GroupTested): string {
  return percent(some / rows, some / rows < 0.1 ? 1 : 0);
}

/** Two facts can have one name, and a value can read "not known". */
const keyOf = ({ fact, value, low, high }: GroupTested) => JSON.stringify([fact, value, low, high]);

function nameOf({ label, unit, value, low, high }: GroupTested): string {
  const write = unit === 'money' ? pounds : number;
  const from = low === null ? null : write(low);
  const to = high === null ? null : write(high);
  const range = from && to ? `${from} to ${to}` : from ? `${from} or more` : to ? `under ${to}` : 'not known';
  return `${label}: ${value ?? range}`;
}
