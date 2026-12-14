// Sign-in page. On success, goes back to the page that was asked for (same site only).

const form = document.querySelector('#login-form');
const msg = document.querySelector('#login-msg');

const params = new URLSearchParams(location.search);
const next = params.get('next');
// A redirect keeps the page's #hash (e.g. #/voices), so go back to it.
const target = next && next.startsWith('/') && !next.startsWith('//') ? next : `/${location.hash}`;
if (params.get('signedout')) {
  msg.className = 'msg ok';
  msg.textContent = 'You have signed out.';
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = form.querySelector('button');
  btn.disabled = true;
  msg.className = 'msg';
  msg.textContent = 'Signing in…';
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: form.user.value, password: form.password.value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Sign-in failed (${res.status})`);
    location.replace(target);
  } catch (err) {
    msg.className = 'msg err';
    msg.textContent = err.message;
    form.password.value = '';
    form.password.focus();
  } finally {
    btn.disabled = false;
  }
});
