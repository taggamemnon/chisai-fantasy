// A small, reusable client for the Yahoo Fantasy Sports API (read-only).
//
// Credentials always come from environment variables, never from files in the repo:
//   YAHOO_CLIENT_ID       the app's Client ID (Consumer Key)
//   YAHOO_CLIENT_SECRET   the app's Client Secret (Consumer Secret)
//   YAHOO_REFRESH_TOKEN   long-lived token from a one-time sign-in (see scripts/yahoo-auth.mjs)
//   YAHOO_AUTH_CODE       or: a fresh one-time code from the sign-in page, used instead of a refresh token
//   YAHOO_REDIRECT_URI    must match the app's redirect URI (default https://localhost:8080)
//
// Usage:
//   const yahoo = await YahooClient.fromEnv();
//   const json = await yahoo.get('/league/461.l.522741/standings');

const API = 'https://fantasysports.yahooapis.com/fantasy/v2';
const AUTH = 'https://api.login.yahoo.com/oauth2';
export const DEFAULT_REDIRECT = 'https://localhost:8080';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The link a person opens to let this app read their Yahoo fantasy leagues. */
export function authorizeUrl(clientId, redirectUri = DEFAULT_REDIRECT) {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', language: 'en-us' });
  return `${AUTH}/request_auth?${q}`;
}

/** Accepts either the bare code or the whole https://localhost:8080/?code=... address. */
export function extractCode(input) {
  const s = String(input ?? '').trim();
  const m = s.match(/[?&]code=([^&#\s]+)/);
  return m ? decodeURIComponent(m[1]) : s;
}

async function tokenRequest(clientId, clientSecret, params) {
  const res = await fetch(`${AUTH}/get_token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    // Never print the response body: on success it holds tokens.
    throw new Error(`Yahoo sign-in failed (${res.status}): ${body.error ?? ''} ${body.error_description ?? ''}`.trim());
  }
  return body;
}

export class YahooClient {
  constructor({ clientId, clientSecret, refreshToken = null, redirectUri = DEFAULT_REDIRECT, pauseMs = 250 }) {
    if (!clientId || !clientSecret) throw new Error('YAHOO_CLIENT_ID and YAHOO_CLIENT_SECRET must be set.');
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.refreshToken = refreshToken;
    this.redirectUri = redirectUri;
    this.pauseMs = pauseMs;
    this.accessToken = null;
    this.expiresAt = 0;
    this.calls = 0;
  }

  /** Builds a client from env vars, trading a one-time auth code for tokens if that is what we have. */
  static async fromEnv(env = process.env) {
    const client = new YahooClient({
      clientId: env.YAHOO_CLIENT_ID,
      clientSecret: env.YAHOO_CLIENT_SECRET,
      refreshToken: env.YAHOO_REFRESH_TOKEN || null,
      redirectUri: env.YAHOO_REDIRECT_URI || DEFAULT_REDIRECT,
    });
    if (!client.refreshToken) {
      const code = extractCode(env.YAHOO_AUTH_CODE);
      if (!code) throw new Error('Set YAHOO_REFRESH_TOKEN, or YAHOO_AUTH_CODE from a fresh sign-in.');
      await client.exchangeCode(code);
    }
    return client;
  }

  /** Trades a one-time code (valid about 10 minutes) for an access token and a refresh token. */
  async exchangeCode(code) {
    const t = await tokenRequest(this.clientId, this.clientSecret, {
      grant_type: 'authorization_code',
      code: extractCode(code),
      redirect_uri: this.redirectUri,
    });
    this.#store(t);
    return t;
  }

  async refresh() {
    if (!this.refreshToken) throw new Error('No Yahoo refresh token.');
    const t = await tokenRequest(this.clientId, this.clientSecret, {
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken,
      redirect_uri: this.redirectUri,
    });
    this.#store(t);
  }

  #store(t) {
    this.accessToken = t.access_token;
    if (t.refresh_token) this.refreshToken = t.refresh_token;
    // Access tokens last an hour; renew a minute early.
    this.expiresAt = Date.now() + (Number(t.expires_in) || 3600) * 1000 - 60_000;
  }

  /**
   * GET a Fantasy API resource as JSON, e.g. '/league/461.l.522741/scoreboard;week=3'.
   * Retries rate limits (Yahoo uses 999 and 429) and server errors with backoff.
   * Returns null for 404.
   */
  async get(resource) {
    const url = `${API}${resource}${resource.includes('?') ? '&' : '?'}format=json`;
    for (let attempt = 1; attempt <= 6; attempt++) {
      if (!this.accessToken || Date.now() > this.expiresAt) await this.refresh();
      this.calls++;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${this.accessToken}`, Accept: 'application/json' } });
      if (res.ok) {
        await sleep(this.pauseMs);
        return res.json();
      }
      if (res.status === 404) return null;
      if (res.status === 401 && attempt === 1) {
        this.expiresAt = 0; // token expired early; refresh and try again
        continue;
      }
      if (res.status === 999 || res.status === 429 || res.status >= 500) {
        const wait = Math.min(60_000, 5000 * 2 ** (attempt - 1));
        console.warn(`  Yahoo ${res.status} on ${resource}, retrying in ${wait / 1000}s`);
        await sleep(wait);
        continue;
      }
      const text = await res.text().catch(() => '');
      throw new Error(`Yahoo API ${res.status} for ${resource}: ${text.slice(0, 300)}`);
    }
    throw new Error(`Yahoo API kept failing for ${resource}`);
  }

  /** The game key for an NFL season (Yahoo gives each season its own, e.g. 2025 -> 461). */
  async nflGameKey(season) {
    const json = await this.get(`/games;game_codes=nfl;seasons=${season}`);
    const games = list(json?.fantasy_content?.games).map((g) => merge(g.game));
    const key = games.find((g) => String(g.season) === String(season))?.game_key;
    if (!key) throw new Error(`Yahoo has no NFL game for ${season}.`);
    return String(key);
  }
}

// --- Helpers for Yahoo's JSON shape -------------------------------------------------------
// Yahoo's JSON is a direct translation of its XML: collections are objects with numeric keys
// plus "count", and one entity is an array of single-field objects and nested arrays.

/** { "0": a, "1": b, count: 2 } -> [a, b]. Arrays pass through. */
export function list(coll) {
  if (!coll) return [];
  if (Array.isArray(coll)) return coll;
  return Object.keys(coll)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => coll[k]);
}

/** [[{a}, {b}, []], {c}] -> { a, b, c }. Objects pass through. */
export function merge(parts) {
  if (parts && !Array.isArray(parts) && typeof parts === 'object') return parts;
  const out = {};
  const walk = (p) => {
    if (Array.isArray(p)) p.forEach(walk);
    else if (p && typeof p === 'object') Object.assign(out, p);
  };
  walk(parts);
  return out;
}
