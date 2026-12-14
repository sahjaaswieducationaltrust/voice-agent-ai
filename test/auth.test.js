import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_USER = 'demo';
process.env.DEMO_PASSWORD = 'pw1';
process.env.DEMO_USERS = 'alice:pw2';
const { login, logout, currentUser, COOKIE } = await import('../src/auth.js');

function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.status = (c) => ((res.statusCode = c), res);
  res.json = (b) => ((res.body = b), res);
  res.append = (k, v) => (res.headers[k] = v);
  return res;
}
const req = (body, cookie, ip = '10.0.0.1') => ({ body, headers: { cookie, 'x-forwarded-for': ip }, socket: {} });
const sessionCookie = (res) => res.headers['Set-Cookie'].split(';')[0];

test('sign in, use the session, then log out ends it on the server', () => {
  const res = fakeRes();
  login(req({ user: 'alice', password: 'pw2' }), res);
  assert.equal(res.body.user, 'alice');
  assert.match(res.headers['Set-Cookie'], new RegExp(`^${COOKIE}=.+HttpOnly; SameSite=Lax`));
  const cookie = sessionCookie(res);
  assert.equal(currentUser(req(null, cookie)), 'alice');
  logout(req(null, cookie), fakeRes());
  assert.equal(currentUser(req(null, cookie)), null);
});

test('wrong password is refused and repeated failures lock out', () => {
  for (let i = 0; i < 5; i++) {
    const res = fakeRes();
    login(req({ user: 'demo', password: 'bad' }, '', '10.0.0.9'), res);
    assert.equal(res.statusCode, 401);
  }
  const res = fakeRes();
  login(req({ user: 'demo', password: 'pw1' }, '', '10.0.0.9'), res);
  assert.equal(res.statusCode, 429);
});
