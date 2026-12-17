// Sign in with Discord or Google (OAuth2 authorization-code flow) and keep the player signed in with a signed cookie.
// A provider shows up on the site only when its client id and secret are set in the environment:
//   DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
// SESSION_SECRET signs the cookie (without it a random one is made at start, so everyone is signed out on restart).
// PUBLIC_URL (e.g. https://lashagames.onrender.com) builds the redirect address; without it the request's own host is used.
import crypto from 'node:crypto';

const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET is not set: sign-ins will not survive a restart');

const COOKIE = 'cn_sess';
const STATE_COOKIE = 'cn_oauth';
const MAX_AGE = 180 * 24 * 3600; // seconds

// a value pasted into the host's settings with a stray space or line break would make the provider reject it
const env = (k) => (process.env[k] || '').trim();

const PROVIDERS = {
  discord: {
    id: env('DISCORD_CLIENT_ID'),
    secret: env('DISCORD_CLIENT_SECRET'),
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    scope: 'identify',
    async profile(token) {
      const u = await getJSON('https://discord.com/api/users/@me', token);
      const pic = u.avatar
        ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128`
        : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`;
      return { uid: 'discord:' + u.id, name: u.global_name || u.username, pic };
    },
  },
  google: {
    id: env('GOOGLE_CLIENT_ID'),
    secret: env('GOOGLE_CLIENT_SECRET'),
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid profile',
    async profile(token) {
      const u = await getJSON('https://openidconnect.googleapis.com/v1/userinfo', token);
      return { uid: 'google:' + u.sub, name: u.given_name || u.name || 'Player', pic: u.picture || '' };
    },
  },
};
const enabled = (p) => !!(PROVIDERS[p] && PROVIDERS[p].id && PROVIDERS[p].secret);

async function getJSON(url, token) {
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
}

const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// The signed-in account behind a request's (or a socket handshake's) cookie header, or null
export function userFromCookie(header) {
  const v = parseCookies(header)[COOKIE];
  if (!v) return null;
  const [body, mac] = v.split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const u = JSON.parse(Buffer.from(body, 'base64url').toString());
    return u && typeof u.uid === 'string' ? u : null;
  } catch {
    return null;
  }
}

const cleanName = (s) => String(s || '').trim().slice(0, 24) || 'Player';
const cleanPic = (s) => (/^https:\/\/[^\s"'<>]+$/.test(String(s || '')) ? String(s).slice(0, 300) : '');

export function mountAccounts(app, store) {
  app.set('trust proxy', 1);
  const base = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const secure = (req) => req.secure;
  const cookie = (res, req, name, value, maxAge) =>
    res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure(req) ? '; Secure' : ''}`);

  app.get('/api/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const u = userFromCookie(req.headers.cookie);
    res.json({ user: u ? { name: u.name, pic: u.pic, via: u.uid.split(':')[0] } : null, providers: { discord: enabled('discord'), google: enabled('google') } });
  });

  app.get('/api/leaderboard', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json({ top: await store.top(20) });
    } catch (e) {
      console.error('Leaderboard failed:', e.message);
      res.status(500).json({ top: [] });
    }
  });

  app.get('/auth/:provider', (req, res, next) => {
    const p = req.params.provider;
    if (!PROVIDERS[p]) return next();
    if (!enabled(p)) return res.status(404).send('Sign-in with ' + p + ' is not set up on this server.');
    const state = crypto.randomBytes(16).toString('hex');
    cookie(res, req, STATE_COOKIE, `${p}:${state}`, 600);
    const q = new URLSearchParams({
      client_id: PROVIDERS[p].id,
      redirect_uri: `${base(req)}/auth/${p}/callback`,
      response_type: 'code',
      scope: PROVIDERS[p].scope,
      state,
      prompt: p === 'google' ? 'select_account' : 'none',
    });
    res.redirect(`${PROVIDERS[p].authorize}?${q}`);
  });

  app.get('/auth/:provider/callback', async (req, res, next) => {
    const p = req.params.provider;
    if (!PROVIDERS[p]) return next();
    const back = (msg) => res.redirect('/?play=card' + (msg ? '&signin=' + encodeURIComponent(msg) : ''));
    const expected = parseCookies(req.headers.cookie)[STATE_COOKIE];
    cookie(res, req, STATE_COOKIE, '', 0);
    if (!enabled(p) || !req.query.code || expected !== `${p}:${req.query.state}`) return back('failed');
    try {
      const r = await fetch(PROVIDERS[p].token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          client_id: PROVIDERS[p].id,
          client_secret: PROVIDERS[p].secret,
          grant_type: 'authorization_code',
          code: String(req.query.code),
          redirect_uri: `${base(req)}/auth/${p}/callback`,
        }),
      });
      if (!r.ok) {
        // the provider says why (invalid_client: wrong id or secret; invalid_grant: bad redirect or code); it never echoes the secret
        const why = (await r.text().catch(() => '')).slice(0, 200);
        throw new Error(`token request answered ${r.status} ${why}`);
      }
      const { access_token } = await r.json();
      const prof = await PROVIDERS[p].profile(access_token);
      const user = { uid: prof.uid, name: cleanName(prof.name), pic: cleanPic(prof.pic) };
      await store.saveUser(user);
      const body = Buffer.from(JSON.stringify(user)).toString('base64url');
      cookie(res, req, COOKIE, `${body}.${sign(body)}`, MAX_AGE);
      back();
    } catch (e) {
      console.error(`Sign-in with ${p} failed:`, e.message);
      back('failed');
    }
  });

  app.post('/auth/logout', (req, res) => {
    cookie(res, req, COOKIE, '', 0);
    res.json({ ok: true });
  });
}
