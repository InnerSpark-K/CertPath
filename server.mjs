import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { starterListings, topics } from './catalog.mjs';

const dbPath = resolve(process.env.CERTPATH_DB || 'data/certpath.sqlite');
mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS listings (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    provider TEXT NOT NULL,
    topic TEXT NOT NULL,
    cost TEXT NOT NULL CHECK (cost IN ('Free', 'Paid')),
    url TEXT NOT NULL,
    description TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS user_certifications (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('saved', 'earned')),
    credential_url TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, listing_id)
  );
`);
const insertListing = db.prepare('INSERT INTO listings (title, provider, topic, cost, url, description) VALUES (?, ?, ?, ?, ?, ?) RETURNING *');
const allListings = db.prepare('SELECT * FROM listings ORDER BY id DESC');
db.exec('BEGIN IMMEDIATE');
try {
  if (db.prepare('INSERT OR IGNORE INTO migrations VALUES (?)').run('initial-catalog').changes) {
    for (const listing of starterListings.toReversed()) insertListing.get(...listing);
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}
db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']]
].map(([path, [file, type]]) => [path, [readFileSync(new URL('./public/' + file, import.meta.url)), type]]));

const SESSION_DAYS = 14;
const SESSION_COOKIE = 'certpath_session';
const cookieSecure = process.env.NODE_ENV === 'production' || process.env.CERTPATH_COOKIE_SECURE === '1';
const dummySalt = Buffer.alloc(16);
const dummyHash = scryptSync('not-a-real-password', dummySalt, 64);

function reply(response, status, body) {
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  response.end(JSON.stringify(body));
}

function setSessionCookie(response, token) {
  const secure = cookieSecure ? '; Secure' : '';
  response.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}

function clearSessionCookie(response) {
  const secure = cookieSecure ? '; Secure' : '';
  response.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

function sessionToken(request) {
  const cookie = request.headers.cookie || '';
  const item = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  return item ? item.slice(SESSION_COOKIE.length + 1) : '';
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function currentUser(request) {
  const token = sessionToken(request);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const row = db.prepare(`
    SELECT users.id, users.email, sessions.token_hash
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(tokenHash(token), Date.now());
  return row || null;
}

function requireUser(request, response) {
  const user = currentUser(request);
  if (!user) reply(response, 401, { message: 'Sign in to continue.' });
  return user;
}

async function readJson(request, response, maxSize = 16384) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    reply(response, 415, { message: 'Send the request as JSON.' });
    return null;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxSize) {
      reply(response, 413, { message: 'This request is too large.' });
      return null;
    }
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      reply(response, 400, { message: 'The request could not be read.' });
      return null;
    }
    return input;
  } catch {
    reply(response, 400, { message: 'The request could not be read.' });
    return null;
  }
}

function validateListing(input) {
  const fields = {};
  const errors = {};
  for (const [name, label, max] of [
    ['title', 'certification title', 120], ['provider', 'provider name', 100],
    ['topic', 'topic', 40], ['cost', 'credential cost', 4],
    ['url', 'official provider URL', 2048], ['description', 'short description', 400]
  ]) {
    const value = typeof input?.[name] === 'string' ? input[name].trim() : '';
    fields[name] = value;
    if (!value) errors[name] = `Enter the ${label}.`;
    else if (value.length > max) errors[name] = `Use ${max} characters or fewer.`;
  }
  if (!topics.includes(fields.topic)) errors.topic = 'Choose a topic.';
  if (!['Free', 'Paid'].includes(fields.cost)) errors.cost = 'Choose Free or Paid.';
  if (fields.url && !errors.url) {
    try {
      const url = new URL(fields.url);
      if (!/^https?:\/\//i.test(fields.url) || url.username || url.password) throw new Error('Invalid provider URL');
      fields.url = url.href;
    } catch {
      errors.url = 'Enter a full provider URL starting with https:// or http://.';
    }
  }
  return { fields, errors };
}

function validateEmail(value) {
  if (typeof value !== 'string') return '';
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function validateCredentialUrl(value) {
  if (value === '' || value === null || value === undefined) return { url: null, error: null };
  if (typeof value !== 'string' || value.trim().length > 2048) {
    return { url: null, error: 'Use a valid certificate or badge URL up to 2048 characters.' };
  }
  try {
    const url = new URL(value.trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('Invalid credential URL');
    return { url: url.href, error: null };
  } catch {
    return { url: null, error: 'Enter a full credential URL starting with https:// or http://.' };
  }
}

function createSession(request, userId, response) {
  const oldToken = sessionToken(request);
  if (/^[a-f0-9]{64}$/.test(oldToken)) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(oldToken));
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(tokenHash(token), userId, Date.now() + SESSION_DAYS * 86400000);
  setSessionCookie(response, token);
}

function authenticate(request, response, email, password) {
  const user = db.prepare('SELECT id, email, password_salt, password_hash FROM users WHERE email = ?').get(email);
  const salt = user ? Buffer.from(user.password_salt, 'hex') : dummySalt;
  const expected = user ? Buffer.from(user.password_hash, 'hex') : dummyHash;
  const actual = scryptSync(password, salt, 64);
  if (!user || expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  createSession(request, user.id, response);
  return { id: user.id, email: user.email };
}

async function accountAction(request, response, action) {
  const input = await readJson(request, response, 4096);
  if (input === null) return;
  const email = validateEmail(input?.email);
  const password = typeof input?.password === 'string' ? input.password : '';
  if (!email) return reply(response, 422, { errors: { email: 'Enter a valid email address.' } });
  if (password.length < 12 || password.length > 128) {
    return reply(response, 422, { errors: { password: 'Use a password between 12 and 128 characters.' } });
  }
  if (action === 'register') {
    const salt = randomBytes(16);
    const passwordHash = scryptSync(password, salt, 64);
    try {
      const result = db.prepare('INSERT INTO users (email, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?) RETURNING id, email')
        .get(email, salt.toString('hex'), passwordHash.toString('hex'), Date.now());
      createSession(request, result.id, response);
      return reply(response, 201, { user: { id: result.id, email: result.email } });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_ERROR' && /UNIQUE constraint failed/i.test(error.message)) {
        return reply(response, 409, { message: 'An account with that email already exists. Sign in instead.' });
      }
      throw error;
    }
  }
  const user = authenticate(request, response, email, password);
  if (!user) return reply(response, 401, { message: 'Email or password is incorrect.' });
  reply(response, 200, { user });
}

async function publish(request, response) {
  const input = await readJson(request, response);
  if (input === null) return;
  const { fields, errors } = validateListing(input);
  if (Object.keys(errors).length) return reply(response, 422, { errors });
  const { title, provider, topic, cost, url, description } = fields;
  reply(response, 201, insertListing.get(title, provider, topic, cost, url, description));
}

async function saveListing(request, response, user) {
  const input = await readJson(request, response, 4096);
  if (input === null) return;
  const listingId = Number(input?.listingId);
  if (!Number.isSafeInteger(listingId) || listingId < 1) return reply(response, 422, { message: 'Choose a valid listing.' });
  if (!db.prepare('SELECT 1 FROM listings WHERE id = ?').get(listingId)) return reply(response, 404, { message: 'That listing is no longer available.' });
  db.prepare(`
    INSERT INTO user_certifications (user_id, listing_id, status, credential_url, updated_at)
    VALUES (?, ?, 'saved', NULL, ?)
    ON CONFLICT (user_id, listing_id) DO NOTHING
  `).run(user.id, listingId, Date.now());
  reply(response, 200, { saved: true });
}

async function updateCredential(request, response, user, listingId) {
  const input = await readJson(request, response, 4096);
  if (input === null) return;
  const { url, error } = validateCredentialUrl(input?.credentialUrl);
  if (error) return reply(response, 422, { errors: { credentialUrl: error } });
  const result = db.prepare(`
    UPDATE user_certifications SET credential_url = ?, updated_at = ?
    WHERE user_id = ? AND listing_id = ? AND status = 'earned'
  `).run(url, Date.now(), user.id, listingId);
  if (!result.changes) return reply(response, 404, { message: 'Earn the certification before adding a credential link.' });
  reply(response, 200, { credentialUrl: url });
}

createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const path = new URL(request.url, 'http://localhost').pathname;
    const asset = assets.get(path);
    if (request.method === 'GET' && asset) {
      response.writeHead(200, {'Content-Type': asset[1] + '; charset=utf-8'});
      return response.end(asset[0]);
    }
    if (path === '/api/listings') {
      if (request.method === 'GET') return reply(response, 200, { listings: allListings.all(), topics });
      if (request.method === 'POST') return await publish(request, response);
      response.setHeader('Allow', 'GET, POST');
      return reply(response, 405, { message: 'Method not allowed.' });
    }
    if (path === '/api/auth/register' && request.method === 'POST') return await accountAction(request, response, 'register');
    if (path === '/api/auth/signin' && request.method === 'POST') return await accountAction(request, response, 'signin');
    if (path === '/api/auth/signout' && request.method === 'POST') {
      const token = sessionToken(request);
      if (/^[a-f0-9]{64}$/.test(token)) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
      clearSessionCookie(response);
      return reply(response, 200, { ok: true });
    }
    if (path === '/api/me' && request.method === 'GET') {
      const user = currentUser(request);
      if (!user) return reply(response, 200, { user: null });
      return reply(response, 200, { user: { id: user.id, email: user.email } });
    }
    if (path === '/api/dashboard' && request.method === 'GET') {
      const user = requireUser(request, response);
      if (!user) return;
      const certifications = db.prepare(`
        SELECT listings.id, listings.title, listings.provider, listings.topic, listings.cost,
          listings.url, listings.description, user_certifications.status, user_certifications.credential_url
        FROM user_certifications JOIN listings ON listings.id = user_certifications.listing_id
        WHERE user_certifications.user_id = ?
        ORDER BY user_certifications.updated_at DESC, listings.title COLLATE NOCASE
      `).all(user.id);
      return reply(response, 200, { certifications });
    }
    if (path === '/api/saved' && request.method === 'POST') {
      const user = requireUser(request, response);
      if (!user) return;
      return await saveListing(request, response, user);
    }
    const savedMatch = path.match(/^\/api\/saved\/(\d+)$/);
    if (savedMatch && request.method === 'DELETE') {
      const user = requireUser(request, response);
      if (!user) return;
      const result = db.prepare("DELETE FROM user_certifications WHERE user_id = ? AND listing_id = ? AND status = 'saved'")
        .run(user.id, Number(savedMatch[1]));
      if (!result.changes) return reply(response, 404, { message: 'Saved listing not found.' });
      return reply(response, 200, { removed: true });
    }
    const earnedMatch = path.match(/^\/api\/earned\/(\d+)$/);
    if (earnedMatch) {
      const user = requireUser(request, response);
      if (!user) return;
      const listingId = Number(earnedMatch[1]);
      if (!Number.isSafeInteger(listingId) || listingId < 1) return reply(response, 404, { message: 'Listing not found.' });
      if (request.method === 'POST') {
        if (!db.prepare('SELECT 1 FROM listings WHERE id = ?').get(listingId)) return reply(response, 404, { message: 'Listing not found.' });
        db.prepare(`
          INSERT INTO user_certifications (user_id, listing_id, status, credential_url, updated_at)
          VALUES (?, ?, 'earned', NULL, ?)
          ON CONFLICT (user_id, listing_id) DO UPDATE SET status = 'earned', updated_at = excluded.updated_at
        `).run(user.id, listingId, Date.now());
        return reply(response, 200, { earned: true });
      }
      if (request.method === 'PUT') return await updateCredential(request, response, user, listingId);
      response.setHeader('Allow', 'POST, PUT');
      return reply(response, 405, { message: 'Method not allowed.' });
    }
    reply(response, 404, { message: 'Page not found.' });
  } catch (error) {
    console.error(error);
    if (!response.headersSent) reply(response, 500, { message: 'Something went wrong. Please try again.' });
    else response.end();
  }
}).listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => {
  console.log(`CertPath listening at http://${process.env.HOST || '127.0.0.1'}:${process.env.PORT || 3000}`);
});
