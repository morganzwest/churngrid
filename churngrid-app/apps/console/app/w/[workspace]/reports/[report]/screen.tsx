'use client';
import { capital, chanceOf, pounds, type ReportData, reportName, reportWords, short } from '@churngrid/contract';
import { addDays, Button, Card, Empty, Figures, Head, KeyValues, LineChart, Message, Table } from '@churngrid/ui';
import { CircleCheck, Download, Search } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { useAt } from '../../../../../lib/add-file.tsx';
import { Moment } from '../../../../../lib/frame.tsx';
import { useHere } from '../../../../../lib/inside.tsx';
import { useLive } from '../../../../../lib/live.ts';
import { ClientLink } from '../../../../../lib/scores.tsx';
import { ago, day, shortDay } from '../../../../../lib/time.ts';
import { type ReportRow, useDownload } from '../monthly.tsx';

type Top = ReportData['top'][number];

/** One monthly report, in the same words and figures as its PDF (FR-160, FR-161). */
export function Screen() {
  const { report } = useParams<{ report: string }>();
  const { to } = useHere();
  const { page, problem } = useLive<ReportRow & { data: ReportData }>(
    `${useAt()}/reports/one?id=${encodeURIComponent(report)}`,
  );
  const download = useDownload();
  const all = to('reports?tab=monthly');
  const above = <Link href={all}>Reports</Link>;
  if (!page)
    return problem ? (
      <>
        <Head title="Monthly report" above={above} />
        <Card>
          <Empty
            icon={Search}
            title="This report cannot be shown"
            actions={
              <Link className="btn" href={all}>
                All reports
              </Link>
            }
          >
            {problem}
          </Empty>
        </Card>
      </>
    ) : (
      <Moment />
    );
  const { data } = page;
  const { noun, nouns, past } = data.question;
  // A column where nothing is known says nothing
  const [knowsValue, knowsPaid] = [data.run.value !== null, data.left.some((r) => r.money !== null)];
  const words = reportWords(data);
  // Whoever was never scored has no page
  const who = ({ id, name }: { id: string; name: string | null }, scored = true) => {
    const said: ReactNode = name ?? <code>{id}</code>;
    return scored ? <ClientLink id={id}>{said}</ClientLink> : said;
  };
  const money = (amount: number | null) => (amount === null ? 'Not known' : pounds(amount));
  return (
    <>
      <Head
        title={words.title}
        above={above}
        actions={
          <Button kind="primary" icon={Download} busy={download.busy !== ''} onClick={() => download.start(page)}>
            Download PDF
          </Button>
        }
      >
        {data.workspace}. {reportName(page.number)}, made {ago(page.at)} by {page.person}.
      </Head>
      {page.changed && (
        <Message tone="info">
          Changed on {day(page.changed)}, because a record in it was erased. The fingerprint is new.
        </Message>
      )}
      <Card title="In short">
        <ul>
          {words.summary.map((sentence) => (
            <li key={sentence}>{sentence}</li>
          ))}
        </ul>
      </Card>
      <Figures items={words.figures} />
      {data.forecast && words.forecast && (
        <Card title={words.forecast.title} about={words.forecast.about}>
          {words.forecast.either ? (
            <Figures items={words.forecast.either} />
          ) : (
            <LineChart
              label={`Expected monthly revenue, from ${words.forecast.rows[0]?.[1]} to ${words.forecast.rows.at(-1)?.[1]}`}
              along={data.forecast.months.map((_, i) => shortDay(addDays(data.forecast?.day ?? data.made, 30 * i)))}
              alongName="Every 30 days"
              series={[{ name: 'Expected', colour: 'c1', values: data.forecast.months.map((m) => m.expected) }]}
              range={{
                name: 'Likely range',
                low: data.forecast.months.map((m) => m.low),
                high: data.forecast.months.map((m) => m.high),
              }}
              write={(amount) => short(amount, 4)}
              height={220}
              close
            />
          )}
          <p className="hint">{words.forecast.range}</p>
        </Card>
      )}
      <div className="cols">
        <Card title="How the month went" flush>
          <Table
            label="The month at its start and at its end"
            dense
            rows={words.month}
            rowKey={(r) => r[0]}
            columns={[
              { title: 'What', cell: (r) => <strong>{r[0]}</strong> },
              { title: 'Start', number: true, cell: (r) => r[1] },
              { title: 'End', number: true, cell: (r) => r[2] },
              { title: 'Change', number: true, cell: (r) => r[3] },
            ]}
          />
        </Card>
        <Card title={`${capital(nouns)} that ${past}`} about={data.left.length === 0 ? undefined : words.left} flush>
          {data.left.length === 0 ? (
            <Empty icon={CircleCheck} title="None">
              {words.left}
            </Empty>
          ) : (
            <Table
              label={`${capital(nouns)} that ${past}, each with its day`}
              dense
              rows={data.left}
              rowKey={(r) => r.id}
              columns={[
                { title: capital(noun), cell: (r) => who(r, r.chance !== null) },
                { title: 'Day', cell: (r) => shortDay(r.day) },
                ...(knowsPaid
                  ? [
                      {
                        title: 'Paid a month',
                        number: true,
                        cell: (r: ReportData['left'][number]) => money(r.money),
                      },
                    ]
                  : []),
                {
                  title: 'Chance given',
                  number: true,
                  cell: (r) => (r.chance === null ? 'Not scored' : `${chanceOf(r.chance, data.bands)}, ${r.band}`),
                },
              ]}
            />
          )}
        </Card>
      </div>
      <Card title={words.top.title} about={words.top.about} flush>
        <Table
          label={`${capital(nouns)} at risk`}
          dense
          rows={data.top}
          rowKey={(r) => r.id}
          columns={[
            { title: capital(noun), cell: (r) => who(r) },
            { title: 'Account manager', cell: (r) => r.owner ?? 'No account manager' },
            ...(knowsValue ? [{ title: 'Pays a month', number: true, cell: (r: Top) => money(r.money) }] : []),
            { title: 'Chance', number: true, cell: (r) => chanceOf(r.chance, data.bands) },
            ...(knowsValue ? [{ title: 'Value at risk', number: true, cell: (r: Top) => money(r.value) }] : []),
          ]}
        />
      </Card>
      <Card title="Notes">
        <div className="stack">
          {words.notes.map(({ title, text }) => (
            <div key={title}>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
          <KeyValues items={[['Fingerprint (SHA-256)', <code key="f">{page.fingerprint}</code>]]} />
        </div>
      </Card>
    </>
  );
}
