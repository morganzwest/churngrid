import { number } from './sources.ts';

/** What the API says about the questions to Companies House. */
export type Lookups =
  | {
      problem: 'refused' | 'away' | 'broken' | null;
      answered: boolean;
      asking: boolean;
      left: number;
    }
  | 'off';

/** Two questions for each company, and 500 in every five minutes. */
const minutes = (left: number) => Math.ceil(left / 250) * 5;
const howLong = (left: number) => (left > 3000 ? `${Math.ceil(minutes(left) / 60)} hours` : `${minutes(left)} minutes`);
/** For people who listen to the page: only what changes seldom, and not every number. */
export function LookupStatus({ state }: { state: Lookups | null | undefined }) {
  const said =
    !state || state === 'off'
      ? ''
      : state.problem === 'refused'
        ? 'Companies House refused the key'
        : state.problem === 'away'
          ? 'Companies House does not answer'
          : state.asking
            ? 'Asking Companies House'
            : state.answered && !state.problem
              ? 'Companies House has answered'
              : '';
  return (
    <span className="sr" role="status">
      {said}
    </span>
  );
}

/** What somebody has to know about it, where a recipe asks. Undefined when every answer is there. */
export function lookupNews(state: Lookups): { tone: 'warn' | 'info'; text: string } | undefined {
  if (state === 'off')
    return {
      tone: 'warn',
      text: 'Companies House is not connected, so these facts count as unknown. Connect it under Connections, or switch this step off.',
    };
  if (state.problem === 'refused')
    return {
      tone: 'warn',
      text: 'Companies House refused the key. What it had not answered yet counts as unknown. An Owner or Admin can replace the key under Connections.',
    };
  if (state.problem === 'away')
    return {
      tone: 'warn',
      text: 'Companies House does not answer. ChurnGrid asks again every 15 minutes, and what is missing counts as unknown.',
    };
  if (state.problem === 'broken')
    return {
      tone: 'warn',
      text: 'Something went wrong on our side while asking Companies House. ChurnGrid tries again every 15 minutes, and what is missing counts as unknown.',
    };
  if (!state.asking) return undefined;
  if (state.left === 0) return { tone: 'info', text: 'ChurnGrid is checking which companies to ask about.' };
  const companies = state.left === 1 ? '1 company' : `${number(state.left)} companies`;
  return {
    tone: 'info',
    text: `ChurnGrid is asking Companies House about ${companies}. This takes up to ${howLong(state.left)}.`,
  };
}
