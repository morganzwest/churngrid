import { chanceOf, short } from '@churngrid/contract';
import { Card, Empty, KeyValues, Message } from '@churngrid/ui';
import { Meter } from '@churngrid/ui/icons';
import Link from 'next/link';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useHere } from '../../../../lib/inside.tsx';
import { AllOrTop, BandBadge, type OneScore, Pushes, type ScoreOnePage } from '../../../../lib/scores.tsx';
import { day } from '../../../../lib/time.ts';

/** One answer with everything that belongs to it (FR-82). */
export function Answer(props: {
  page: ScoreOnePage;
  answer: OneScore | undefined;
  title?: string;
  about?: ReactNode;
  entered?: boolean;
}) {
  const { answer, page } = props;
  const { to } = useHere();
  const { noun, will } = page.goal.question;
  const chance = useRef<HTMLDivElement>(null);
  const seen = useRef(answer?.id);
  // Whoever has just scored a long form, or holds a phone, would not see that an answer came
  useEffect(() => {
    if (answer?.id && answer.id !== seen.current) chance.current?.scrollIntoView({ block: 'nearest' });
    seen.current = answer?.id;
  }, [answer?.id]);
  const from = props.entered ? 'from what you entered' : `from data copied on ${day(answer?.day ?? '')}`;
  return (
    <Card
      title={answer ? (props.title ?? answer.name ?? answer.record ?? `New ${noun}`) : 'Answer'}
      about={
        answer &&
        (props.about ?? (
          <>
            <Link href={to(`versions/${answer.version}`)}>Version {answer.version}</Link> answered in{' '}
            {answer.took_ms.toLocaleString('en-GB')} ms, {from}.
          </>
        ))
      }
    >
      <div className="stack">
        {/* Always there, or a screen reader would not say what comes into it */}
        <div ref={chance} role="status">
          {answer ? (
            <div className="row">
              <span className="big">{chanceOf(answer.chance, page.bands)}</span>
              <span>
                <BandBadge band={answer.band} />
                <br />
                <span className="muted small">
                  chance to {will} within {answer.horizon} days
                  {answer.value === null ? '' : `, ${short(answer.value)} at risk`}
                </span>
              </span>
            </div>
          ) : (
            <Empty icon={Meter} title="Nothing asked yet">
              The chance shows here, with its reasons.
            </Empty>
          )}
        </div>
        {answer && <Why page={page} answer={answer} />}
      </div>
    </Card>
  );
}

function Why({ page, answer }: { page: ScoreOnePage; answer: OneScore }) {
  const [all, setAll] = useState(false);
  const { chances, warnings, reasons } = answer;
  return (
    <>
      {warnings.length > 0 && (
        <Message
          tone="warn"
          title="Take care with this one."
          below={
            <ul>
              {warnings.map((w) => (
                <li key={w.message}>{w.message}</li>
              ))}
            </ul>
          }
        />
      )}
      <div className="row apart">
        <h3>Why</h3>
        <AllOrTop count={reasons.length} all={all} onChange={setAll} />
      </div>
      <Pushes of={answer} noun={page.goal.question.noun} all={all} />
      {chances.length > 1 && (
        <>
          <h3>When</h3>
          <KeyValues items={chances.map((c) => [`Within ${c.days} days`, chanceOf(c.chance, page.bands)])} />
        </>
      )}
    </>
  );
}
