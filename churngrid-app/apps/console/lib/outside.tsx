import { many } from './sources.ts';

/** What the API says about the questions to a service outside. */
export type Lookups =
  | {
      problem: 'refused' | 'away' | 'broken' | 'limit' | null;
      answered: boolean;
      asking: boolean;
      left: number;
    }
  | 'off';
export const SERVICES = { companies: 'Companies House', jev: 'Jev' };
export type Service = keyof typeof SERVICES;
/** For a recipe that asks both, or neither, about what it says of itself. */
export const isAsking = (state: Lookups | null | undefined) => Boolean(state && state !== 'off' && state.asking);

/** Two questions for each company, and 500 in every five minutes. */
const minutes = (left: number) => Math.ceil(left / 250) * 5;
const howLong = (left: number) => (left > 3000 ? `${Math.ceil(minutes(left) / 60)} hours` : `${minutes(left)} minutes`);
/** For people who listen to the page: only what changes seldom, and not every number. */
export function LookupStatus({ of, state }: { of: Service; state: Lookups | null | undefined }) {
  const name = SERVICES[of];
  const said =
    !state || state === 'off'
      ? ''
      : state.problem === 'refused'
        ? `${name} refused the key`
        : state.problem === 'away'
          ? `${name} does not answer`
          : state.problem === 'limit'
            ? `The monthly limit for ${name} is reached`
            : state.problem === 'broken'
              ? `Asking ${name} was interrupted`
              : state.asking
                ? `Asking ${name}`
                : state.answered && !state.problem
                  ? `${name} has answered`
                  : '';
  return (
    <span className="sr" role="status">
      {said}
    </span>
  );
}

/** What somebody has to know about it, where a recipe asks. Undefined when every answer is there. */
export function lookupNews(of: Service, state: Lookups): { tone: 'warn' | 'info'; text: string } | undefined {
  const name = SERVICES[of];
  const warn = (text: string) => ({ tone: 'warn' as const, text });
  if (state === 'off')
    return warn(
      of === 'jev'
        ? 'Jev is not allowed, so its facts count as unknown. Allow it under Connections, or switch its questions off.'
        : 'Companies House is not connected, so these facts count as unknown. Connect it under Connections, or switch this step off.',
    );
  if (state.problem === 'refused')
    return warn(
      `${name} refused the key. What it had not answered yet counts as unknown. An Owner or Admin can replace the key under Connections.`,
    );
  if (state.problem === 'away')
    return warn(
      `${name} does not answer. ChurnGrid asks again every 15 minutes, and what is missing counts as unknown.`,
    );
  if (state.problem === 'broken')
    return warn(
      `Something went wrong on our side while asking ${name}. ChurnGrid tries again every 15 minutes, and what is missing counts as unknown.`,
    );
  if (state.problem === 'limit')
    return warn(
      `The monthly limit is reached, and ${many(state.left, 'answer')} ${state.left === 1 ? 'is' : 'are'} missing. What is missing counts as unknown until the next month begins. An Owner or Admin can raise the limit under Connections.`,
    );
  if (!state.asking) return undefined;
  const info = (text: string) => ({ tone: 'info' as const, text });
  if (of === 'jev')
    return info(
      state.left === 0
        ? 'ChurnGrid is checking which notes Jev has not read yet.'
        : `Jev still has to give ${many(state.left, 'answer')}. Training waits until it has.`,
    );
  if (state.left === 0) return info('ChurnGrid is checking which companies to ask about.');
  return info(
    `ChurnGrid is asking Companies House about ${many(state.left, 'company', 'companies')}. This takes up to ${howLong(state.left)}.`,
  );
}
