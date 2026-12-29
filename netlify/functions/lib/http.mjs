import { SESSION_COOKIE_NAME, SESSION_MAX_AGE_SECONDS } from './config.mjs';

export const SECURITY_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Type': 'application/json; charset=utf-8',
};

export function jsonResponse(status, payload, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) {
    return cookies;
  }

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    cookies[name] = value;
  }

  return cookies;
}

export function getSessionCookie(request) {
  const cookies = parseCookies(request.headers.get('cookie'));
  return cookies[SESSION_COOKIE_NAME] || null;
}

export function createSessionCookie(token) {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
}

export function getExpectedOrigin(request) {
  const reqUrl = new URL(request.url);
  const forwardedHost = request.headers.get('x-forwarded-host');
  const host = (forwardedHost || request.headers.get('host') || reqUrl.host)
    .split(',')[0]
    .trim();
  const forwardedProto = request.headers.get('x-forwarded-proto');
  const proto = forwardedProto
    ? `${forwardedProto.split(',')[0].trim()}:`
    : reqUrl.protocol;
  return `${proto}//${host}`;
}

export function verifyOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }

  return parsed.origin === getExpectedOrigin(request);
}

export function getClientIp(request) {
  const netlifyIp = request.headers.get('x-nf-client-connection-ip');
  if (netlifyIp) {
    return netlifyIp.trim();
  }
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return 'unknown';
}

export async function readJsonBody(request) {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return { ok: false, error: 'Expected application/json body' };
  }

  let data;
  try {
    data = await request.json();
  } catch {
    return { ok: false, error: 'Invalid JSON body' };
  }

  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, error: 'Expected a JSON object' };
  }

  return { ok: true, data };
}

export function isMethod(request, method) {
  return request.method.toUpperCase() === method;
}
