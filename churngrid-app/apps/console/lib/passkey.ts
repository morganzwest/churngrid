import {
  browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import { ask, Refused } from './ask.ts';

const say = (detail: string) => new Refused({ status: 0, detail });
/** Runs the browser's own passkey window, and turns whatever goes wrong there into words. */
async function use<T>(work: () => Promise<T>): Promise<T> {
  if (!browserSupportsWebAuthn()) throw say('This browser cannot use passkeys. Use another way, or another browser.');
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refused) throw error;
    // A browser says the same for "cancelled", "took too long" and "none here", on purpose
    throw say(
      (error as Error).name === 'InvalidStateError'
        ? 'This device already has a passkey for your account.'
        : 'No passkey was used. Try again, or use another way.',
    );
  }
}
export const withPasskey = (path: string, token?: string) =>
  use(async () => {
    const optionsJSON = await ask<PublicKeyCredentialRequestOptionsJSON>(`${path}/begin`, {}, token);
    await ask(path, { answer: await startAuthentication({ optionsJSON }) }, token);
  });
export const makePasskey = (optionsJSON: PublicKeyCredentialCreationOptionsJSON) =>
  use(() => startRegistration({ optionsJSON }));
