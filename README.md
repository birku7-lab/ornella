# Ornella

Ornella is a private, two-person messaging web app built with vanilla HTML/CSS/JS, Node Netlify Functions (ESM), and Turso (`@libsql/client`).

It is designed to be simple, mobile-first, and ready to push to GitHub and deploy to Netlify.

## Features

- **Exactly two seats**: One shared chat with no usernames or sign-up flow; each person's password hash identifies whether they are Person 1 or Person 2.
- **Disappearing messages**: Once the recipient views a message while the chat is visible and unlocked, the server records the timestamp and both screens display a 10-second countdown before the message is permanently deleted from Turso.
- **Scheduled cleanup**: A Netlify Scheduled Function (`netlify/functions/cleanup.mjs`) runs every minute to purge expired messages, expired sessions, and stale rate-limit records.
- **30-second auto-lock**: Sessions lock automatically after 30 seconds without explicit user activity, enforced on both client and server. Background 2-second polling never extends the session.
- **Manual controls**: Lock the session immediately, change your password (stored hashed in Turso, revoking other active sessions for your seat), or log out completely from Settings (or the desktop sidebar).
- **Status tracking**: Messages display timestamp, `Sent`, `Delivered`, and `Read` states, plus live connection status (`Connected`, `Reconnecting`, `Offline`).
- **Automatic schema setup**: Tables (`sessions`, `messages`, `login_attempts`, `user_credentials`) and indexes are created automatically on first database connection.

## Honest Security Note

**Ornella is NOT end-to-end encrypted.**

Messages are encrypted at rest with **AES-256-GCM** using `MESSAGE_ENCRYPTION_KEY` before being stored in Turso (with a unique random 12-byte IV and associated data binding message ID, sender, and recipient). Because the server holds `MESSAGE_ENCRYPTION_KEY` to encrypt on send and decrypt on read, anyone with access to the server environment variables (or server runtime) can decrypt stored messages while they exist.

## Security Safeguards

- `HttpOnly; Secure; SameSite=Strict` session cookies
- Session tokens are stored only as HMAC-SHA256 hashes (keyed with `SESSION_SECRET`)
- 12-hour maximum session lifetime
- Strict `Origin` validation on all state-changing routes (`POST`)
- Turso-backed rate limiting on login and unlock attempts (5 failed attempts per 15-minute window per HMAC-hashed IP)
- `scryptSync(password, salt, 64)` password verification using `timingSafeEqual`
- Parameterized SQL queries across all database calls
- Strict DOM rendering via `textContent` (no `innerHTML` with dynamic data)
- Strict security headers in `netlify.toml` (CSP, HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `no-store` on API responses)

## Environment Variables

Set these variables **on the server only** (Netlify Site configuration → Environment variables, or a local untracked `.env` file). Never commit real values to GitHub.

| Variable | Description |
| --- | --- |
| `TURSO_DATABASE_URL` | Turso libSQL URL (e.g. `libsql://your-db.turso.io`) |
| `TURSO_AUTH_TOKEN` | Turso database auth token |
| `USER1_PASSWORD_HASH` | Person 1 password hash in `salt:hex` format |
| `USER2_PASSWORD_HASH` | Person 2 password hash in `salt:hex` format |
| `SESSION_SECRET` | Random secret string for HMAC-hashing session tokens and IP keys |
| `MESSAGE_ENCRYPTION_KEY` | Exactly 64 hexadecimal characters (32 bytes) for AES-256-GCM |

### Generating secrets and password hashes

Password hashes use the exact format `salt:hex`, where `hex = scryptSync(password, salt, 64).toString("hex")` and `salt` is that literal string.

```bash
# Generate password hashes (run once per user)
npm run hash-password -- "first-strong-password"
npm run hash-password -- "second-strong-password"

# Generate SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Generate MESSAGE_ENCRYPTION_KEY (64 hex chars)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Project Structure

```text
public/
  index.html          Semantic shell for welcome, password, chat, lock, and settings screens
  styles.css          iOS-inspired white and royal blue mobile-first styles
  app.js              Vanilla ESM client (textContent-only rendering, 2s polling, 30s lock)
  favicon.svg         Simple royal blue "O" logo mark
netlify/functions/
  lib/                Config, crypto, database, HTTP, rate-limit, session, message, and runtime helpers
  login.mjs           POST /api/login
  logout.mjs          POST /api/logout
  session.mjs         GET  /api/session (read-only)
  activity.mjs        POST /api/activity (explicit user interaction)
  lock.mjs            POST /api/lock
  unlock.mjs          POST /api/unlock
  password.mjs        POST /api/password (change password, stores salt:hex hash in Turso)
  messages.mjs        GET/POST /api/messages (GET does not extend session)
  messages-read.mjs   POST /api/messages/read (starts 10s deletion timer, does not extend session)
  cleanup.mjs         Scheduled cleanup function (runs every minute)
scripts/
  dev-server.mjs      Local zero-dependency Node HTTP server on port 3000
  hash-password.mjs   CLI helper to generate salt:hex password hashes
  check.mjs           Verifies required files and JS syntax
tests/                Node test suite targeting 100% coverage
netlify.toml          Netlify publish/functions config, redirects, and security headers
```

## Local Development

Requires Node.js 22 or later.

```bash
npm install
cp .env.example .env
# Fill in all 6 environment variables in .env
npm run dev
```

Open `http://localhost:3000`. Note: cookies include the `Secure` attribute, which modern browsers allow on `http://localhost` and HTTPS origins.

## Tests and Coverage

Tests run against real SQLite/libSQL in-memory databases via `@libsql/client` (no mocked DB).

```bash
npm test
npm run test:coverage
npm run build
```

## Deploying to GitHub and Netlify

1. Push this repository to a GitHub repository (confirm `.env` is ignored and never committed).
2. In Netlify, choose **Add new site → Import an existing project** and select the GitHub repository.
3. Netlify reads `netlify.toml` automatically (`publish = "public"`, `functions = "netlify/functions"`, `command = "npm run build"`).
4. Add all six environment variables in **Site configuration → Environment variables**.
5. Trigger a deploy. The database tables are created automatically on the first request.
6. The scheduled cleanup function runs automatically every minute on Netlify once deployed.
