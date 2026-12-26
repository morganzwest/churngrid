import { createSign } from 'node:crypto';
import { KeyProviderError, type Send } from './provider.ts';

/** Keeps a short-lived token until a minute before it ends, and asks only once when many need it together. */
export function kept(get: () => Promise<{ token: string; seconds: number }>, now = Date.now): () => Promise<string> {
  let current: Promise<{ token: string; until: number }> | undefined;
  const renew = () => {
    const asked = get().then(({ token, seconds }) => ({ token, until: now() + (seconds - 60) * 1000 }));
    current = asked;
    // A failure is not kept, so the next call tries again
    asked.catch(() => {
      if (current === asked) current = undefined;
    });
    return asked;
  };
  return async () => {
    const have = await (current ?? renew());
    return (have.until > now() ? have : await renew()).token;
  };
}

async function exchange(provider: string, send: Send, url: string, form: Record<string, string>) {
  const answer = await send({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  }).catch(() => {
    throw new KeyProviderError(provider, 'the sign-in address could not be reached');
  });
  if (answer.status !== 200) throw new KeyProviderError(provider, `signing in answered ${answer.status}`);
  const { access_token, expires_in } = JSON.parse(answer.body);
  if (typeof access_token !== 'string') throw new KeyProviderError(provider, 'signing in gave no token');
  return { token: access_token, seconds: Number(expires_in) || 300 };
}

const SCOPE = 'https://www.googleapis.com/auth/cloudkms';
const GOOGLE = 'https://oauth2.googleapis.com/token';
export function googleToken(account: { client_email: string; private_key: string }, send: Send, now = Date.now) {
  return kept(() => {
    const at = Math.floor(now() / 1000);
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const claims = { iss: account.client_email, scope: SCOPE, aud: GOOGLE, iat: at, exp: at + 3600 };
    const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}`;
    const assertion = `${text}.${createSign('RSA-SHA256').update(text).sign(account.private_key, 'base64url')}`;
    return exchange('google-kms', send, GOOGLE, {
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });
  }, now);
}

export function azureToken(app: { tenantId: string; clientId: string; clientSecret: string }, send: Send) {
  if (!/^[\w.-]+$/.test(app.tenantId)) throw new KeyProviderError('azure-key-vault', 'the tenant is not valid');
  return kept(() =>
    exchange('azure-key-vault', send, `https://login.microsoftonline.com/${app.tenantId}/oauth2/v2.0/token`, {
      grant_type: 'client_credentials',
      client_id: app.clientId,
      client_secret: app.clientSecret,
      scope: 'https://vault.azure.net/.default',
    }),
  );
}
