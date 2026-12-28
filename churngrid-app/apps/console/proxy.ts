import { type NextRequest, NextResponse } from 'next/server';

/** A new nonce for every page. Scripts without it do not run, and nothing may put ChurnGrid in a frame (SEC-15). */
export function proxy(request: NextRequest) {
  // For development and tests only. In an installation the front door sends /api, /scim and /v1 straight to the API,
  // because this way would believe any address a person claims to have, and would show where the API is
  const { pathname, search } = request.nextUrl;
  if (/^\/(api|scim|v1)\//.test(pathname)) {
    const api = process.env.CHURNGRID_API;
    if (!api) return NextResponse.json({ detail: 'The API is not set up. Give CHURNGRID_API.' }, { status: 502 });
    return NextResponse.rewrite(new URL(`${pathname}${search}`, api));
  }
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString('base64');
  const developing = process.env.NODE_ENV === 'development';
  const policy = [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${developing ? " 'unsafe-eval'" : ''}`,
    // Style attributes only, for widths of bars and the like. A style sheet has to come from us
    `style-src-elem 'self'${developing ? " 'unsafe-inline'" : ` 'nonce-${nonce}'`}`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'same-origin');
  response.headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  response.headers.set('cross-origin-opener-policy', 'same-origin');
  if (!developing) response.headers.set('strict-transport-security', 'max-age=63072000; includeSubDomains');
  return response;
}
export const config = { matcher: [{ source: '/((?!_next/static|icon.svg).*)' }] };
