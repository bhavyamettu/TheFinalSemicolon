
import { spawn } from 'node:child_process';
import { MongoClient } from 'mongodb';

const PORT = 3911;
const BASE = `http://localhost:${PORT}`;
const TEST_DB = `finalsemicolon_test_${process.pid}`;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'VVIT2K26';
const REQUEST_TIMEOUT = 8000;

let server = null;
let cookie = '';
let passed = 0;
let failed = 0;

const players = [];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function check(condition, message) {
  if (condition) {
    passed++;
    console.log('PASS:', message);
  } else {
    failed++;
    console.log('FAIL:', message);
  }
}

async function request(method, path, data, token, admin = false) {
  const headers = {};

  if (data !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  if (admin && cookie) {
    headers.Cookie = cookie;
  }

  try {
    const response = await fetch(BASE + path, {
      method,
      headers,
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT)
    });

    const raw = await response.text();

    let result;

    try {
      result = JSON.parse(raw);
    } catch {
      result = raw;
    }

    return {
      status: response.status,
      data: result,
      headers: response.headers
    };
  } catch (error) {
    return {
      status: 0,
      data: { error: error.message }
    };
  }
}

const admin = (method, path, data) =>
  request(method, path, data, null, true);

async function stopServer() {
  if (!server) return;

  server.kill();

  await Promise.race([
    new Promise(resolve => server.once('exit', resolve)),
    sleep(3000)
  ]);

  server = null;
}

async function startServer() {
  await stopServer();

  server = spawn('node', ['server/server.js'], {
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGODB_DB: TEST_DB,
      TIME_SCALE: '0.02'
    },
    stdio: 'inherit'
  });

  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) {
      throw new Error('Server exited during startup');
    }

    const response = await request('GET', '/api/state');

    if (response.status === 200) {
      console.log('Test server is ready.');
      return;
    }

    await sleep(500);
  }

  throw new Error('Server startup timed out');
}

async function runTests() {
  console.log('\nTHE FINAL SEMICOLON - INTEGRATION TESTS\n');
  console.log('Test database:', TEST_DB);

  await startServer();

  // 1. Basic server checks

  let r = await request('GET', '/healthz');
  check(r.status === 200, 'Health endpoint works');

  r = await request('GET', '/');
  check(r.status === 200, 'Participant page loads');

  r = await request('GET', '/admin');
  check(r.status === 200, 'Admin page loads');

  r = await request('GET', '/api/admin/overview');
  check(r.status === 401, 'Admin overview requires authentication');

  r = await request('GET', '/api/admin/export.csv');
  check(r.status === 401, 'CSV export requires authentication');

  // 2. Admin login

  r = await request('POST', '/api/admin/login', {
    password: 'incorrect-password'
  });

  check(r.status === 401, 'Incorrect admin password rejected');

  r = await request('POST', '/api/admin/login', {
    password: ADMIN_PASSWORD
  });

  check(r.status === 200, 'Admin login succeeds');

  const setCookie = r.headers?.get('set-cookie') || '';

  cookie = setCookie.split(';')[0];

  check(cookie.startsWith('fs_admin='), 'Admin session cookie created');
  check(/httponly/i.test(setCookie), 'Admin cookie is HttpOnly');

  r = await admin('GET', '/api/admin/me');
  check(r.status === 200, 'Authenticated admin session works');

  // 3. Participant registration

  for (let i = 1; i <= 3; i++) {
    const reg = `22CS9${String(i).padStart(3, '0')}`;

    r = await request('POST', '/api/register', {
      name: `Test Player ${i}`,
      reg
    });

    check(
      r.status === 201 && !!r.data.token,
      `Participant ${reg} registers`
    );

    if (r.data?.token) {
      players.push({
        reg,
        token: r.data.token
      });
    }
  }

  check(players.length === 3, 'All test participants received tokens');

  if (players.length !== 3) {
    throw new Error('Registration tests failed; cannot continue safely');
  }

  // 4. Duplicate registration / resume

  r = await request('POST', '/api/register', {
    name: 'Test Player 1',
    reg: players[0].reg.toLowerCase()
  });

  check(
    r.status === 200 &&
    r.data.resumed === true &&
    r.data.token === players[0].token,
    'Unstarted participant can resume registration'
  );

  // 5. Event start

  r = await request('POST', '/api/start', undefined, players[0].token);

  check(r.status === 409, 'Participant cannot start before event opens');

  r = await admin('POST', '/api/admin/game', {
    action: 'start'
  });

  check(
    r.status === 200 && r.data.game?.status === 'running',
    'Admin can start event'
  );

  // 6. Participant game start

  r = await request('POST', '/api/start', undefined, players[0].token);

  check(
    r.status === 200 && !!r.data.question,
    'Participant receives first question'
  );

  const participantData = JSON.stringify(r.data);

  check(
    !participantData.includes('"set"'),
    'Participant response does not expose assigned set'
  );

  // 7. Admin overview and participant list

  r = await admin('GET', '/api/admin/overview');

  check(r.status === 200, 'Admin overview loads');

  check(
    r.data?.registered === 3,
    'Admin overview shows all registered participants'
  );

  r = await admin('GET', '/api/admin/participants');

  check(
    r.status === 200 && Array.isArray(r.data.participants),
    'Admin participant list loads'
  );

  r = await admin('GET', '/api/admin/participants?q=Test%20Player');

  check(
    r.status === 200 && Array.isArray(r.data.participants),
    'Admin participant search works'
  );

  // 8. Game configuration

  r = await admin('POST', '/api/admin/game', {
    action: 'config',
    auto: false,
    greenSec: 30,
    redSec: 10,
    penaltySec: 5
  });

  check(r.status === 200, 'Admin game configuration works');

  // 9. Pause and resume

  r = await admin('POST', '/api/admin/game', {
    action: 'pause'
  });

  check(
    r.status === 200 && r.data.game?.status === 'paused',
    'Admin can pause event'
  );

  r = await admin('POST', '/api/admin/game', {
    action: 'resume'
  });

  check(
    r.status === 200 && r.data.game?.status === 'running',
    'Admin can resume event'
  );

  // 10. Red and green light

  r = await admin('POST', '/api/admin/game', {
    action: 'light',
    light: 'red'
  });

  check(
    r.status === 200 && r.data.game?.light === 'red',
    'Admin can switch to red light'
  );

  r = await admin('POST', '/api/admin/game', {
    action: 'light',
    light: 'green'
  });

  check(
    r.status === 200 && r.data.game?.light === 'green',
    'Admin can switch to green light'
  );

  // 11. Participant status

  r = await request('GET', '/api/me', undefined, players[0].token);

  check(r.status === 200, 'Participant can retrieve own game status');

  // 12. Close event

  r = await admin('POST', '/api/admin/game', {
    action: 'close'
  });

  check(
    r.status === 200 && r.data.game?.status === 'closed',
    'Admin can close event'
  );

  r = await request('POST', '/api/register', {
    name: 'Late Participant',
    reg: '22CS9999'
  });

  check(
    r.status === 423 && r.data.error === 'EVENT_CLOSED',
    'Registration is blocked when event is closed'
  );

  // 13. Reopen event

  r = await admin('POST', '/api/admin/game', {
    action: 'open'
  });

  check(
    r.status === 200 && r.data.game?.status === 'lobby',
    'Admin can reopen event'
  );

  r = await request('POST', '/api/register', {
    name: 'Late Participant',
    reg: '22CS9999'
  });

  check(
    r.status === 201,
    'Registration works after reopening event'
  );

  // 14. CSV export

  r = await admin('GET', '/api/admin/export.csv');

  check(
    r.status === 200 &&
    String(r.data).includes('Registration'),
    'Admin CSV export works'
  );

  // 15. Restart persistence

  console.log('\nTesting MongoDB persistence...');

  await stopServer();
  await startServer();

  r = await request('GET', '/api/state');

  check(r.status === 200, 'Server restarts successfully');
  // Admin sessions are in memory, so login again after restart.
  r = await request('POST', '/api/admin/login', {
    password: ADMIN_PASSWORD
  });

  check(r.status === 200, 'Admin can log in again after restart');

  cookie = (r.headers?.get('set-cookie') || '').split(';')[0];

  r = await admin('GET', '/api/admin/overview');

  check(r.status === 200, 'Admin overview works after restart');

  // Participant authentication should survive restart.
  r = await request('GET', '/api/me', undefined, players[0].token);

  check(
    r.status === 200,
    'Participant token remains valid after server restart'
  );

  // Check the actual persisted records.
  r = await admin('GET', '/api/admin/overview');

  console.log(
    'Persisted participant count:',
    r.data?.registered
  );

  check(
    r.status === 200 && r.data?.registered >= 4,
    'Participant records persist in MongoDB after restart'
  );


  // 16. Admin logout

  r = await admin('POST', '/api/admin/logout');

  check(r.status === 200, 'Admin logout works');

  const oldCookie = cookie;
  cookie = '';

  r = await request('GET', '/api/admin/overview', undefined, null, true);

  check(r.status === 401, 'Admin routes reject logged-out sessions');

  cookie = oldCookie;
}

async function cleanup() {
  await stopServer();

  if (!process.env.MONGODB_URI) return;

  try {
    const client = new MongoClient(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000
    });

    await client.connect();
    await client.db(TEST_DB).dropDatabase();
    await client.close();

    console.log('Temporary test database cleaned up.');
  } catch (error) {
    console.log('Test database cleanup warning:', error.message);
  }
}

try {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is missing from environment variables');
  }

  await runTests();
} catch (error) {
  failed++;
  console.error('\nTEST ERROR:', error);
} finally {
  await cleanup();

  console.log('\n--------------------------------');
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log('--------------------------------');

  process.exitCode = failed ? 1 : 0;
}
