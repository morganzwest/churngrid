import type { SignOnFault } from '@churngrid/contract';
import {
  AuthorizationResponseError,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  type ClientAuth,
  ClientSecretBasic,
  ClientSecretPost,
  type Configuration,
  calculatePKCECodeChallenge,
  clockTolerance,
  customFetch,
  discovery,
  enableNonRepudiationChecks,
  fetchUserInfo,
  ResponseBodyError,
} from 'openid-client';
import { SignOnRefused, type Vouched } from './sign-on-types.ts';

/** One HTTPS request by way of the guard. Throws when there is no answer. */
export type Send = (request: {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
}) => Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>;

export interface OidcProvider {
  issuer: string;
  clientId: string;
  secret: string;
}
interface Asked {
  provider: OidcProvider;
  /** Where people come back to. One address for each organisation, so that no provider can pass for another's. */
  redirect: string;
  state: string;
  nonce: string;
  /** For PKCE: whoever steals the code cannot use it without this. */
  verifier: string;
  send: Send;
}

const GOOGLE = 'https://accounts.google.com';
/** Anybody can have an account at this one, under any address they like. */
const PERSONAL = 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0';

const isGoogle = (o: Asked) => o.provider.issuer === GOOGLE;

type Fetch = (
  url: string,
  options: { method: string; headers: Record<string, string>; body: unknown },
) => Promise<Response>;

/** Runs a few steps, and turns whatever goes wrong into one of our own faults. */
async function using<T>(send: Send, work: (fetch: Fetch) => Promise<T>): Promise<T> {
  let gone = false;
  const viaGuard: Fetch = async (url, { method, headers, body }) => {
    const sent = body instanceof URLSearchParams || typeof body === 'string' ? { body: body.toString() } : {};
    const answer = await send({ url, method, headers, ...sent }).catch((error) => {
      gone = true;
      throw error;
    });
    if (answer.status >= 500) gone = true;
    const type = answer.headers['content-type'];
    return new Response(answer.status === 204 ? null : answer.body, {
      status: answer.status,
      headers: { 'content-type': typeof type === 'string' ? type : 'application/octet-stream' },
    });
  };
  try {
    return await work(viaGuard);
  } catch (error) {
    if (error instanceof SignOnRefused) throw error;
    const fault: SignOnFault = gone
      ? 'unreachable'
      : error instanceof AuthorizationResponseError
        ? 'provider'
        : error instanceof ResponseBodyError
          ? 'secret'
          : 'token';
    throw new SignOnRefused(fault);
  }
}

/** In the way the provider says it takes a secret. Without a word about it, the standard means Basic. */
const withSecret =
  (secret: string): ClientAuth =>
  (server, ...rest) =>
    (server.token_endpoint_auth_methods_supported?.includes('client_secret_post')
      ? ClientSecretPost(secret)
      : ClientSecretBasic(secret))(server, ...rest);

const discover = async (p: OidcProvider, fetch: Fetch): Promise<Configuration> => {
  const found = await discovery(new URL(p.issuer), p.clientId, { [clockTolerance]: 120 }, withSecret(p.secret), {
    // Checks the signature too, although the token came straight from the provider
    execute: [enableNonRepudiationChecks],
    [customFetch]: fetch as never,
    timeout: 20,
  });
  // A provider that serves many organisations answers with a pattern, and would vouch for anybody in any of them
  const { issuer } = found.serverMetadata();
  if (new URL(issuer).href !== new URL(p.issuer).href || issuer.includes('{') || issuer === PERSONAL)
    throw new SignOnRefused('issuer');
  return found;
};

/** The provider's own spelling of its issuer, once it has answered and can do what is needed. */
export function findIssuer(provider: OidcProvider, send: Send): Promise<string> {
  return using(send, async (fetch) => {
    const { issuer, authorization_endpoint, token_endpoint, jwks_uri } = (
      await discover(provider, fetch)
    ).serverMetadata();
    for (const address of [authorization_endpoint, token_endpoint, jwks_uri])
      if (!address?.startsWith('https://')) throw new SignOnRefused('shape');
    return issuer;
  });
}

/** Where to send somebody. `again` asks the provider to have them sign in even if they already are. */
export function oidcAddress(o: Asked, again: boolean): Promise<string> {
  return using(o.send, async (fetch) => {
    const address = buildAuthorizationUrl(await discover(o.provider, fetch), {
      redirect_uri: o.redirect,
      scope: 'openid email profile',
      state: o.state,
      nonce: o.nonce,
      code_challenge: await calculatePKCECodeChallenge(o.verifier),
      code_challenge_method: 'S256',
      // Google takes no such prompt, and says when only if it is asked in this way
      ...(again ? { max_age: '0', claims: '{"id_token":{"auth_time":{"essential":true}}}' } : {}),
      ...(again && !isGoogle(o) ? { prompt: 'login' } : {}),
      // Only accounts of a Workspace, and to be told which
      ...(isGoogle(o) ? { hd: '*' } : {}),
    });
    if (address.protocol !== 'https:') throw new SignOnRefused('shape');
    return address.href;
  });
}

/** Checks what came back, swaps the code for a token, and reads who it is about. `query` begins with a question mark. */
export function readOidc(o: Asked, query: string): Promise<Vouched> {
  return using(o.send, async (fetch) => {
    const config = await discover(o.provider, fetch);
    const tokens = await authorizationCodeGrant(config, new URL(o.redirect + query), {
      expectedState: o.state,
      expectedNonce: o.nonce,
      pkceCodeVerifier: o.verifier,
      idTokenExpected: true,
    });
    const token = tokens.claims();
    if (!token) throw new SignOnRefused('token');
    const more = token.email ? token : await fetchUserInfo(config, tokens.access_token, token.sub);
    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    if (more.email_verified === false || more.email_verified === 'false') throw new SignOnRefused('unverified');
    const email = text(more.email);
    // At Google, only this says that the address belongs to a Workspace. Anybody else can have made an account with it
    const company = text(token.hd).toLowerCase();
    if (isGoogle(o) && !company) throw new SignOnRefused('domain');
    return {
      ...(isGoogle(o) ? { company } : {}),
      emails: [email],
      name: text(more.name) || [text(more.given_name), text(more.family_name)].filter(Boolean).join(' '),
      signedInAt: typeof token.auth_time === 'number' ? new Date(token.auth_time * 1000) : undefined,
    };
  });
}
