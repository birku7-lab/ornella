import { readFileSync, existsSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import activityHandler from '../netlify/functions/activity.mjs';
import cleanupHandler from '../netlify/functions/cleanup.mjs';
import lockHandler from '../netlify/functions/lock.mjs';
import loginHandler from '../netlify/functions/login.mjs';
import logoutHandler from '../netlify/functions/logout.mjs';
import messagesReadHandler from '../netlify/functions/messages-read.mjs';
import messagesHandler from '../netlify/functions/messages.mjs';
import passwordHandler from '../netlify/functions/password.mjs';
import sessionHandler from '../netlify/functions/session.mjs';
import unlockHandler from '../netlify/functions/unlock.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

function loadLocalEnvFile() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!existsSync(envPath)) {
    return;
  }
  const lines = readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const idx = trimmed.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, idx).trim();
    if (process.env[key] !== undefined) {
      continue;
    }
    let value = trimmed.slice(idx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadLocalEnvFile();

const API_ROUTES = new Map([
  ['/api/login', loginHandler],
  ['/.netlify/functions/login', loginHandler],
  ['/api/logout', logoutHandler],
  ['/.netlify/functions/logout', logoutHandler],
  ['/api/session', sessionHandler],
  ['/.netlify/functions/session', sessionHandler],
  ['/api/activity', activityHandler],
  ['/.netlify/functions/activity', activityHandler],
  ['/api/lock', lockHandler],
  ['/.netlify/functions/lock', lockHandler],
  ['/api/unlock', unlockHandler],
  ['/.netlify/functions/unlock', unlockHandler],
  ['/api/password', passwordHandler],
  ['/.netlify/functions/password', passwordHandler],
  ['/api/messages', messagesHandler],
  ['/.netlify/functions/messages', messagesHandler],
  ['/api/messages/read', messagesReadHandler],
  ['/.netlify/functions/messages-read', messagesReadHandler],
  ['/.netlify/functions/cleanup', cleanupHandler],
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const STATIC_SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

async function readNodeRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

function toWebRequest(req) {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' ? protoHeader.split(',')[0].trim() : 'http';
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`;
  const host = typeof hostHeader === 'string' ? hostHeader.split(',')[0].trim() : `127.0.0.1:${PORT}`;
  const url = `${proto}://${host}${req.url || '/'}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, value);
    }
  }

  return { url, headers };
}

async function handleApiRequest(req, res, fnHandler) {
  const { url, headers } = toWebRequest(req);
  const method = (req.method || 'GET').toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body = hasBody ? await readNodeRequestBody(req) : undefined;

  const request = new Request(url, {
    method,
    headers,
    body,
  });

  const response = await fnHandler(request);
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });

  const setCookies = response.headers.getSetCookie?.() || [];
  if (setCookies.length > 0) {
    res.setHeader('set-cookie', setCookies);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  res.end(buffer);
}

function serveStaticFile(req, res, pathname) {
  const target = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${target}`);

  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    res.writeHead(403, STATIC_SECURITY_HEADERS);
    res.end('Forbidden');
    return;
  }

  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    const fallback = path.join(PUBLIC_DIR, 'index.html');
    const html = readFileSync(fallback);
    res.writeHead(200, {
      ...STATIC_SECURITY_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
    });
    res.end(html);
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = readFileSync(resolved);
  res.writeHead(200, {
    ...STATIC_SECURITY_HEADERS,
    'Content-Type': contentType,
  });
  res.end(content);
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    const fnHandler = API_ROUTES.get(parsedUrl.pathname);

    if (fnHandler) {
      await handleApiRequest(req, res, fnHandler);
      return;
    }

    serveStaticFile(req, res, parsedUrl.pathname);
  } catch {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Internal server error' }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Ornella dev server listening on http://${HOST}:${PORT}`);
});
