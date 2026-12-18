
// THE FINAL SEMICOLON - MongoDB-backed game server.
// Node.js 20+. MongoDB Atlas stores persistent game and participant data.
//
// Server owns:
// question order, arrangement, timers, red/green phases,
// scoring, results, admin authentication and persistence.

import http from 'node:http';
import {
  existsSync,
  statSync,
  createReadStream
} from 'node:fs';
import {
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual
} from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import {
  SETS,
  TIERS,
  GAME_SECONDS,
  check
} from './questions.js';

// ---------- configuration

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 3001;
const DIST = path.join(ROOT, '..', 'public');

const NQ = 10;
const TS = +process.env.TIME_SCALE || 1;

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'VVIT2K26';

if (!process.env.ADMIN_PASSWORD) {
  console.warn(
    'WARNING: ADMIN_PASSWORD is not set. Set a strong password in your environment.'
  );
}

const salt = randomBytes(16);
const pwHash = scryptSync(ADMIN_PASSWORD, salt, 32);

const pwOk = s => {
  const h = scryptSync(String(s || ''), salt, 32);
  return timingSafeEqual(h, pwHash);
};

// ---------- MongoDB persistence

const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_DB = process.env.MONGODB_DB || 'finalsemicolon';

if (!MONGODB_URI) {
  console.error(
    'ERROR: MONGODB_URI is missing. Configure it in your environment.'
  );
  process.exit(1);
}

const mongoClient = new MongoClient(MONGODB_URI, {
  serverSelectionTimeoutMS: 15000
});

try {
  await mongoClient.connect();
  console.log('Connected to MongoDB Atlas.');
} catch (error) {
  console.error('MongoDB connection failed:', error.message);
  process.exit(1);
}

const mongoDB = mongoClient.db(MONGODB_DB);
const stateCollection = mongoDB.collection('game_state');

const defaultDB = {
  participants: {},
  game: {
    status: 'lobby',
    light: 'green',
    auto: true,
    greenSec: 20,
    redSec: 8,
    penaltySec: 5,
    lightSince: 0,
    lightEndsAt: 0,
    pausedAt: 0,
    pausedTotal: 0
  }
};

let db;

try {
  const storedState = await stateCollection.findOne({
    _id: 'main'
  });

  if (storedState) {
    db = {
      participants: storedState.participants || {},
      game: storedState.game || structuredClone(defaultDB.game)
    };

    console.log(
      `Loaded ${Object.keys(db.participants).length} participant records from MongoDB.`
    );
  } else {
    db = structuredClone(defaultDB);

    await stateCollection.insertOne({
      _id: 'main',
      participants: db.participants,
      game: db.game
    });

    console.log('Created a new game database in MongoDB.');
  }
} catch (error) {
  console.error('Could not load game data from MongoDB:', error.message);
  await mongoClient.close();
  process.exit(1);
}

// Serialize writes so an older snapshot cannot overwrite a newer one.
let writeChain = Promise.resolve();

function saveNow() {
  const snapshot = {
    participants: structuredClone(db.participants),
    game: structuredClone(db.game)
  };

  writeChain = writeChain
    .then(() =>
      stateCollection.replaceOne(
        { _id: 'main' },
        {
          _id: 'main',
          participants: snapshot.participants,
          game: snapshot.game
        },
        { upsert: true }
      )
    )
    .catch(error => {
      console.error('MongoDB save failed:', error.message);
    });

  return writeChain;
}

let saveT = null;

function save() {
  clearTimeout(saveT);

  saveT = setTimeout(() => {
    saveT = null;
    void saveNow();
  }, 100);
}

let lazyT = null;

function saveLazy() {
  if (!lazyT) {
    lazyT = setTimeout(() => {
      lazyT = null;
      void saveNow();
    }, 3000);
  }
}

const G = () => db.game;

const byToken = new Map(
  Object.values(db.participants).map(p => [p.token, p])
);

// If the server restarts during a running game, pause the game.
// Participant records and progress remain stored in MongoDB.
if (db.game.status === 'running') {
  db.game.status = 'paused';
  db.game.pausedAt = Date.now();

  await saveNow();

  console.log('Game was running during restart. Game has been paused.');
}

const vnow = () =>
  Date.now() -
  G().pausedTotal -
  (
    G().status === 'paused' && G().pausedAt
      ? Date.now() - G().pausedAt
      : 0
  );

// ---------- game state + SSE

const clients = new Set();

function gameView() {
  const g = G();

  return {
    status: g.status,
    light:
      g.status === 'running'
        ? g.light
        : g.status === 'paused'
          ? 'paused'
          : 'green',

    remainingMs:
      g.status === 'running' && g.auto && g.lightEndsAt
        ? Math.max(0, g.lightEndsAt - vnow())
        : null,

    greenSec: g.greenSec,
    redSec: g.redSec,
    penaltySec: g.penaltySec ?? 5,
    auto: g.auto,
    serverTime: Date.now()
  };
}

function broadcast() {
  const message =
    'data: ' + JSON.stringify(gameView()) + '\n\n';

  for (const response of clients) {
    response.write(message);
  }
}

const GRACE = 2000;

function setLight(light, seconds) {
  const g = G();

  g.light = light;
  g.lightSince = vnow();

  g.lightEndsAt =
    g.auto && seconds
      ? vnow() + seconds * 1000
      : 0;

  if (light === 'green') {
    for (const p of Object.values(db.participants)) {
      if (p.penaltyPending) {
        p.lockUntil = vnow() + p.penaltyPending;
        p.penaltyPending = 0;
      }
    }
  }
}

function tick() {
  const g = G();
  let changed = false;

  if (
    g.status === 'running' &&
    g.auto &&
    g.lightEndsAt &&
    vnow() >= g.lightEndsAt
  ) {
    const next = g.light === 'green' ? 'red' : 'green';

    setLight(
      next,
      next === 'green' ? g.greenSec : g.redSec
    );

    changed = true;
  }

  if (g.status === 'running') {
    for (const p of Object.values(db.participants)) {
      if (settle(p)) changed = true;
    }
  }

  if (changed) {
    save();
    broadcast();
  }
}

setInterval(tick, 250);

setInterval(() => {
  for (const response of clients) {
    response.write(': ping\n\n');
  }
}, 15000);

// ---------- participant logic

const clean = s =>
  String(s || '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim();

const qOf = p => SETS[p.set][p.qi];

function shuffled(q) {
  let a;

  for (let k = 0; k < 50; k++) {
    a = q.lines.slice();

    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }

    if (!check(a, q)) break;
  }

  return a;
}

const LIMIT = GAME_SECONDS * TS * 1000;

const elapsed = p => vnow() - p.startV;

const lastCum = p =>
  p.answers.length
    ? p.answers[p.answers.length - 1].cum
    : 0;

function grade(p, auto) {
  const q = qOf(p);
  const tier = TIERS[q.tier];

  const cum = Math.round(
    Math.min(LIMIT, elapsed(p)) / 1000
  );

  const ok = check(p.order, q);

  p.answers.push({
    id: q.id,
    tier: q.tier,
    ok,
    points: ok ? tier.points : 0,
    seconds: cum - lastCum(p),
    cum,
    auto: !!auto,
    at: Date.now()
  });
}

function finish(p, status, cum) {
  p.status = status;
  p.completedAt = Date.now();

  p.finishSec =
    cum != null
      ? cum
      : lastCum(p);

  p.order = [];

  save();
}

function submitCurrent(p) {
  grade(p, false);

  if (p.qi === NQ - 1) {
    finish(p, 'completed');
  } else {
    p.qi++;
    p.order = shuffled(qOf(p));
    save();
  }
}

function settle(p) {
  if (
    p.status !== 'active' ||
    elapsed(p) < LIMIT
  ) {
    return false;
  }

  grade(p, true);
  p.timedOut = true;

  finish(
    p,
    'completed',
    Math.round(LIMIT / 1000)
  );

  return true;
}

const totals = p => {
  const answers = p.answers;

  const score = answers.reduce(
    (sum, answer) => sum + answer.points,
    0
  );

  const correct = answers.filter(
    answer => answer.ok
  ).length;

  return {
    score,
    correct,
    accuracy: Math.round(correct / NQ * 100),
    seconds:
      p.finishSec != null
        ? p.finishSec
        : lastCum(p)
  };
};

function meView(p) {
  const view = {
    id: p.id,
    name: p.name,
    reg: p.reg,
    status: p.status,
    qi: p.qi,
    total: NQ,
    timedOut: !!p.timedOut,
    game: gameView(),

    answers: p.answers.map(a => ({
      id: a.id,
      ok: a.ok,
      points: a.points,
      seconds: a.seconds,
      auto: a.auto
    })),

    ...totals(p)
  };

  if (p.status === 'active') {
    const q = qOf(p);
    const tier = TIERS[q.tier];

    Object.assign(view, {
      question: {
        n: p.qi + 1,
        tier: q.tier,
        tierName: tier.name,
        points: tier.points,
        lang: q.lang,
        title: q.title,
        statement: q.statement,

        example: {
          input: q.input,
          output: q.output
        },

        lines: p.order
      },

      secondsLeft: Math.max(
        0,
        Math.ceil((LIMIT - elapsed(p)) / 1000)
      ),

      totalSeconds: Math.round(LIMIT / 1000),

      lockMs: Math.max(
        0,
        (p.lockUntil || 0) - vnow()
      ),

      penaltyPendingMs: p.penaltyPending || 0
    });
  }

  return view;
}

function adminRow(p) {
  const t = totals(p);

  return {
    id: p.id,
    name: p.name,
    reg: p.reg,
    set: p.set,
    status: p.status,
    qi: p.qi,
    finished: p.finishSec != null,
    penaltySec: p.penaltyTotal || 0,
    timedOut: !!p.timedOut,
    registeredAt: p.registeredAt,
    startedAt: p.startedAt || null,
    completedAt: p.completedAt || null,
    ...t,

    questions: p.answers.map(a => ({
      id: a.id,
      ok: a.ok,
      points: a.points,
      seconds: a.seconds,
      auto: a.auto
    }))
  };
}

const ranked = () =>
  Object.values(db.participants)
    .filter(p => p.status !== 'registered')
    .map(adminRow)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.finished - a.finished) ||
        a.seconds - b.seconds ||
        a.registeredAt - b.registeredAt
    )
    .map((row, i) => ({
      ...row,
      rank: i + 1
    }));

// ---------- HTTP helpers

const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer'
};

const CSP =
  "default-src 'self'; " +
  "script-src 'self' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src https://fonts.gstatic.com; " +
  "img-src 'self' data:; " +
  "connect-src 'self'; " +
  "frame-ancestors 'none'; " +
  "base-uri 'none'; " +
  "form-action 'self'";

const send = (res, code, obj, headers = {}) => {
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...SEC,
    ...headers
  });

  res.end(JSON.stringify(obj));
};

const body = req =>
  new Promise((resolve, reject) => {
    let data = '';

    req.on('data', chunk => {
      data += chunk;

      if (data.length > 10000) {
        reject(new Error('big'));
        req.destroy();
      }
    });

    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (error) {
        reject(error);
      }
    });

    req.on('error', reject);
  });

const sessions = new Map();
const fails = new Map();

const cookie = (req, name) =>
  (req.headers.cookie || '')
    .split(/;\s*/)
    .map(c => c.split('='))
    .find(c => c[0] === name)?.[1];

const isAdmin = req => {
  const token = cookie(req, 'fs_admin');
  const expiry = token && sessions.get(token);

  if (expiry && expiry > Date.now()) {
    return token;
  }

  if (token) sessions.delete(token);

  return null;
};

const participant = req => {
  const token = (req.headers.authorization || '')
    .replace(/^Bearer /, '');

  return token && byToken.get(token);
};

const CT = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2'
};

function serveStatic(req, res) {
  if (!existsSync(DIST)) {
    res.writeHead(200, {
      'Content-Type': 'text/plain'
    });

    return res.end(
      'THE FINAL SEMICOLON API is running. The public/ folder is missing.'
    );
  }

  let f = path.join(
    DIST,
    path.normalize(
      decodeURIComponent(req.url.split('?')[0])
    ).replace(/^(\.\.[/\\])+/,'')
  );

  if (
    !f.startsWith(DIST) ||
    !existsSync(f) ||
    statSync(f).isDirectory()
  ) {
    if (path.extname(req.url.split('?')[0])) {
      res.writeHead(404, SEC);
      return res.end('Not found');
    }

    f = path.join(DIST, 'index.html');
  }

  res.writeHead(200, {
    'Content-Type':
      CT[path.extname(f)] || 'application/octet-stream',

    'Cache-Control': 'no-cache',

    ...SEC,

    ...(
      path.extname(f) === '.html' && !process.env.CSP_OFF
        ? { 'Content-Security-Policy': CSP }
        : {}
    )
  });

  createReadStream(f).pipe(res);
}

const csvCell = value => {
  let s = String(value ?? '');

  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }

  return '"' + s.replace(/"/g, '""') + '"';
};

// ---------- routes

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const m = req.method;

  try {
    if (p === '/healthz') {
      return send(res, 200, {
        ok: true,
        database: 'connected'
      });
    }

    if (!p.startsWith('/api/')) {
      return serveStatic(req, res);
    }

    if (p === '/api/state' && m === 'GET') {
      return send(res, 200, gameView());
    }

    if (p === '/api/stream' && m === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...SEC
      });

      res.write(
        'data: ' + JSON.stringify(gameView()) + '\n\n'
      );

      clients.add(res);

      req.on('close', () => clients.delete(res));

      return;
    }

    // ---------- admin routes

    if (p === '/api/admin/login' && m === 'POST') {
      const ip =
        (
          process.env.TRUST_PROXY &&
          String(req.headers['x-forwarded-for'] || '')
            .split(',')[0]
            .trim()
        ) ||
        req.socket.remoteAddress;

      const f = fails.get(ip) || {
        n: 0,
        t: Date.now()
      };

      if (Date.now() - f.t > 300000) {
        f.n = 0;
        f.t = Date.now();
      }

      if (f.n >= 5) {
        return send(res, 429, {
          error: 'TOO_MANY_ATTEMPTS'
        });
      }

      const b = await body(req);

      if (!pwOk(b.password)) {
        f.n++;
        fails.set(ip, f);

        return send(res, 401, {
          error: 'BAD_PASSWORD'
        });
      }

      fails.delete(ip);

      const token = randomBytes(32).toString('hex');

      sessions.set(token, Date.now() + 8 * 3600e3);

      return send(
        res,
        200,
        { ok: true },
        {
          'Set-Cookie':
            `fs_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800` +
            (
              process.env.COOKIE_SECURE ||
              req.headers['x-forwarded-proto'] === 'https'
                ? '; Secure'
                : ''
            )
        }
      );
    }

    if (p.startsWith('/api/admin/')) {
      const tok = isAdmin(req);

      if (p === '/api/admin/logout' && m === 'POST') {
        if (tok) sessions.delete(tok);

        return send(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie':
              'fs_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
          }
        );
      }

      if (!tok) {
        return send(res, 401, {
          error: 'UNAUTHORIZED'
        });
      }

      if (p === '/api/admin/me') {
        return send(res, 200, {
          ok: true
        });
      }

      if (p === '/api/admin/overview') {
        const r = ranked();

        const done = r.filter(
          x => x.status === 'completed'
        );

        return send(res, 200, {
          game: gameView(),

          registered: Object.keys(db.participants).length,

          played: r.length,

          completed: done.length,

          active: r.filter(
            x => x.status === 'active'
          ).length,

          bySet: Object.fromEntries(
            Object.keys(SETS).map(k => [
              k,
              r.filter(x => x.set === k).length
            ])
          ),

          highest: r[0] ? r[0].score : 0,

          average: done.length
            ? Math.round(
                done.reduce((s, x) => s + x.score, 0) /
                done.length * 10
              ) / 10
            : 0,

          leaderboard: r.slice(0, 20)
        });
      }

      if (p === '/api/admin/participants' && m === 'GET') {
        let r = ranked();

        const q = (
          url.searchParams.get('q') || ''
        ).toLowerCase();

        const s = url.searchParams.get('set');

        if (q) {
          r = r.filter(x =>
            (x.name + ' ' + x.reg)
              .toLowerCase()
              .includes(q)
          );
        }

        if (s) {
          r = r.filter(x => x.set === s);
        }

        return send(res, 200, {
          participants: r
        });
      }

      const mm = p.match(
        /^\/api\/admin\/participants\/([\w-]+)$/
      );

      if (mm) {
        const x = db.participants[mm[1]];

        if (!x) {
          return send(res, 404, {
            error: 'NOT_FOUND'
          });
        }

        if (m === 'GET') {
          return send(res, 200, {
            participant: {
              ...(ranked().find(r => r.id === x.id) || adminRow(x)),

              questions: x.answers.map((a, i) => ({
                ...a,
                title: SETS[x.set][i].title,
                lang: SETS[x.set][i].lang,
                tierName: TIERS[a.tier].name
              }))
            }
          });
        }

        if (m === 'DELETE') {
          byToken.delete(x.token);

          delete db.participants[mm[1]];

          await saveNow();

          return send(res, 200, {
            ok: true
          });
        }
      }

      if (p === '/api/admin/export.csv') {
        const rows = [
          [
            'Rank',
            'Name',
            'Registration',
            'Set',
            'Status',
            'Score',
            'Correct',
            'Accuracy %',
            'Total seconds',
            'Penalty seconds',
            'Started',
            'Finished',
            ...Array.from(
              { length: NQ },
              (_, i) => 'Q' + (i + 1) + ' points'
            )
          ]
        ];

        for (const r of ranked()) {
          rows.push([
            r.rank,
            r.name,
            r.reg,
            r.set,
            r.status,
            r.score,
            r.correct,
            r.accuracy,
            r.seconds,
            r.penaltySec,

            r.startedAt
              ? new Date(r.startedAt).toISOString()
              : '',

            r.completedAt
              ? new Date(r.completedAt).toISOString()
              : '',

            ...Array.from(
              { length: NQ },
              (_, i) =>
                r.questions[i]
                  ? r.questions[i].points
                  : ''
            )
          ]);
        }

        res.writeHead(200, {
          ...SEC,
          'Content-Type': 'text/csv',
          'Content-Disposition':
            'attachment; filename="final_semicolon_results.csv"'
        });

        return res.end(
          rows
            .map(row => row.map(csvCell).join(','))
            .join('\n')
        );
      }

      if (p === '/api/admin/game' && m === 'POST') {
        const b = await body(req);
        const g = G();
        const a = b.action;

        if (a === 'start' && g.status === 'lobby') {
          g.status = 'running';
          setLight('green', g.greenSec);
        }

        else if (a === 'pause' && g.status === 'running') {
          g.status = 'paused';
          g.pausedAt = Date.now();
        }

        else if (a === 'resume' && g.status === 'paused') {
          g.pausedTotal += Date.now() - g.pausedAt;
          g.pausedAt = 0;
          g.status = 'running';
        }

        else if (
          a === 'light' &&
          g.status === 'running' &&
          ['green', 'red'].includes(b.light)
        ) {
          setLight(
            b.light,
            b.light === 'green'
              ? g.greenSec
              : g.redSec
          );
        }

        else if (a === 'config') {
          const n = x =>
            Math.min(600, Math.max(3, Math.round(+x)));

          if (b.greenSec != null) {
            g.greenSec = n(b.greenSec);
          }

          if (b.redSec != null) {
            g.redSec = n(b.redSec);
          }

          if (b.penaltySec != null) {
            g.penaltySec = Math.min(
              60,
              Math.max(0, Math.round(+b.penaltySec))
            );
          }

          if (b.auto != null) {
            g.auto = !!b.auto;

            g.lightEndsAt =
              g.auto && g.status === 'running'
                ? vnow() +
                  (
                    g.light === 'green'
                      ? g.greenSec
                      : g.redSec
                  ) * 1000
                : 0;
          }
        }

        else if (
  (a === 'open' || a === 'reopen') &&
  g.status === 'closed'
) {
  g.status = 'lobby';
  g.light = 'green';
  g.pausedTotal = 0;
  g.pausedAt = 0;
  g.lightEndsAt = 0;
  g.lightSince = 0;

  console.log('Event reopened. Registration is enabled.');
}

        else if (a === 'close' && g.status !== 'closed') {
          if (g.status === 'paused') {
            g.pausedTotal += Date.now() - g.pausedAt;
            g.pausedAt = 0;
          }

          g.status = 'closed';

          for (const x of Object.values(db.participants)) {
            if (x.status === 'active') {
              grade(x, true);
              finish(x, 'closed');
            }
          }
        }

        else {
          return send(res, 409, {
            error: 'INVALID_ACTION',
            game: gameView()
          });
        }

        await saveNow();
        broadcast();

        return send(res, 200, {
          game: gameView()
        });
      }

      return send(res, 404, {
        error: 'NOT_FOUND'
      });
    }

    // ---------- participant routes

    if (p === '/api/register' && m === 'POST') {
  if (G().status === 'closed') {
    return send(res, 423, {
      error: 'EVENT_CLOSED'
    });
  }

  const b = await body(req);
      const name = clean(b.name).slice(0, 60);

      const reg = clean(b.reg)
        .toUpperCase()
        .replace(/\s+/g, '');

      if (name.length < 2) {
        return send(res, 400, {
          error: 'INVALID_NAME'
        });
      }

      if (
        !/^[A-Z0-9_\-\/.]{3,30}$/.test(reg) ||
        reg.replace(/[^A-Z0-9]/g, '').length < 3
      ) {
        return send(res, 400, {
          error: 'INVALID_REG'
        });
      }

      const rk = t =>
        t.replace(/[^A-Z0-9]/g, '');

      const ex = Object.values(db.participants).find(
        x => rk(x.reg) === rk(reg)
      );

      if (ex) {
        const norm = t =>
          t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

        if (
          ex.status === 'completed' ||
          ex.status === 'closed'
        ) {
          return send(res, 409, {
            error: 'ALREADY_PLAYED'
          });
        }

        if (ex.status === 'registered') {
          ex.name = name;

          await saveNow();

          return send(res, 200, {
            token: ex.token,
            me: meView(ex),
            resumed: true
          });
        }

        if (norm(ex.name) === norm(name)) {
          settle(ex);

          if (ex.status === 'active') {
            return send(res, 200, {
              token: ex.token,
              me: meView(ex),
              resumed: true
            });
          }

          return send(res, 409, {
            error: 'ALREADY_PLAYED'
          });
        }

        return send(res, 409, {
          error: 'REG_ALREADY_REGISTERED'
        });
      }

      const cnt = Object.fromEntries(
        Object.keys(SETS).map(k => [k, 0])
      );

      for (const x of Object.values(db.participants)) {
        cnt[x.set]++;
      }

      const min = Math.min(...Object.values(cnt));

      const pool = Object.keys(cnt).filter(
        k => cnt[k] === min
      );

      const np = {
        id: randomUUID(),
        token: randomBytes(24).toString('hex'),
        name,
        reg,

        set: pool[
          Math.floor(Math.random() * pool.length)
        ],

        status: 'registered',
        registeredAt: Date.now(),
        qi: 0,
        answers: []
      };

      db.participants[np.id] = np;
      byToken.set(np.token, np);

      await saveNow();

      return send(res, 201, {
        token: np.token,
        me: meView(np)
      });
    }

    const me = participant(req);

    if (p.startsWith('/api/') && !me) {
      return send(res, 401, {
        error: 'UNAUTHORIZED'
      });
    }

    settle(me);

    if (p === '/api/me' && m === 'GET') {
      return send(res, 200, meView(me));
    }

    if (m !== 'POST') {
      return send(res, 404, {
        error: 'NOT_FOUND'
      });
    }

    const g = G();

    if (p === '/api/start') {
      if (me.status !== 'registered') {
        return send(res, 409, {
          error: 'ALREADY_STARTED'
        });
      }

      if (g.status !== 'running') {
        return send(res, 409, {
          error: 'EVENT_NOT_RUNNING'
        });
      }

      me.status = 'active';
      me.startedAt = Date.now();
      me.startV = vnow();
      me.qi = 0;
      me.order = shuffled(qOf(me));

      await saveNow();

      return send(res, 200, meView(me));
    }

    if (p === '/api/move' || p === '/api/submit') {
      if (g.status !== 'running') {
        return send(res, 423, {
          error:
            g.status === 'paused'
              ? 'EVENT_PAUSED'
              : 'EVENT_NOT_RUNNING'
        });
      }

      if (me.status !== 'active') {
        return send(res, 409, {
          error: 'NOT_PLAYING'
        });
      }

      if (g.light !== 'green') {
        const now = vnow();
        let pen = false;

        if (
          now - (g.lightSince || 0) > GRACE &&
          now - (me.lastViolation || 0) > 1000 &&
          (me.penaltyPending || 0) < 30000
        ) {
          const sec = g.penaltySec ?? 5;

          me.penaltyPending =
            (me.penaltyPending || 0) + sec * 1000;

          me.penaltyTotal =
            (me.penaltyTotal || 0) + sec;

          me.lastViolation = now;
          pen = sec > 0;

          save();
        }

        return send(res, 423, {
          error: 'RED_LIGHT',
          penalty: pen,
          penaltyMs: me.penaltyPending || 0
        });
      }

      if ((me.lockUntil || 0) > vnow()) {
        return send(res, 423, {
          error: 'PENALTY',
          lockMs: me.lockUntil - vnow()
        });
      }

      const b = await body(req);

      if (p === '/api/submit') {
        if (b.n !== me.qi) {
          return send(res, 409, {
            error: 'STALE_SUBMIT'
          });
        }

        submitCurrent(me);

        await saveNow();

        return send(res, 200, meView(me));
      }

      const n = me.order.length;
      const f = b.from;
      const t = b.to;

      if (
        !Number.isInteger(f) ||
        !Number.isInteger(t) ||
        f < 0 ||
        t < 0 ||
        f >= n ||
        t >= n
      ) {
        return send(res, 400, {
          error: 'BAD_MOVE'
        });
      }

      const [x] = me.order.splice(f, 1);
      me.order.splice(t, 0, x);

      saveLazy();

      return send(res, 200, meView(me));
    }

    return send(res, 404, {
      error: 'NOT_FOUND'
    });

  } catch (error) {
    console.error('Request error:', error);

    if (!res.headersSent) {
      send(
        res,
        error.message === 'big' ? 413 : 400,
        {
          error: 'BAD_REQUEST'
        }
      );
    }
  }
});

// ---------- server startup

server.on('error', async error => {
  if (error.code !== 'EADDRINUSE') {
    console.error(error);
    return;
  }

  let ours = false;

  try {
    const r = await fetch(
      'http://localhost:' + PORT + '/healthz'
    );

    ours =
      r.ok &&
      (await r.json()).ok === true;
  } catch {}

  console.error(
    ours
      ? `\nTHE FINAL SEMICOLON is already running on port ${PORT} (an earlier window is still open).\nUse it at http://localhost:${PORT}/, or close that window (Ctrl+C) before starting again.`
      : `\nPort ${PORT} is already used by another program.`
  );

  console.error(
    `\nTo free the port on Windows (PowerShell):
  netstat -ano | findstr :${PORT}
  taskkill /PID <number shown in the last column> /F

Or start on another port:
  $env:PORT=3002; npm start

Run only ONE copy of the server per event.`
  );

  await mongoClient.close();
  process.exit(1);
});

server.listen(PORT, () => {
  console.log(
    `THE FINAL SEMICOLON server on http://localhost:${PORT}`
  );

  console.log(
    `MongoDB database: ${MONGODB_DB}`
  );
});

// ---------- graceful shutdown

let shuttingDown = false;

async function gracefulShutdown() {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log('Saving game data before shutdown...');

  clearTimeout(saveT);
  clearTimeout(lazyT);

  try {
    await saveNow();
    await mongoClient.close();

    console.log('MongoDB connection closed.');
  } catch (error) {
    console.error('Shutdown error:', error.message);
  }

  process.exit(0);
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
