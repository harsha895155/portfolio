const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

const renderer = fs.readFileSync(require.resolve('../render.js'), 'utf8');
const bootstrap = renderer.slice(renderer.indexOf('  function loadAndInit()'), renderer.indexOf("  if (document.readyState === 'loading')"));
const settle = () => new Promise(resolve => setImmediate(resolve));

function start(hostname, { preview = false } = {}) {
  const events = {};
  const responses = [];
  const requests = [];
  const renders = [];
  const notice = { hidden: true };
  const window = {
    PROFILE: { name: 'Bundled' }, __PREVIEW_MODE__: preview, location: { hostname },
    addEventListener: (name, callback) => { events[name] = callback; }
  };
  const document = {
    hidden: false, getElementById: () => notice,
    addEventListener: (name, callback) => { events[name] = callback; }
  };
  vm.runInNewContext(bootstrap + '\nloadAndInit();', {
    window, document, init: () => renders.push(window.PROFILE.name),
    fetch: async (url, options) => { requests.push([url, options]); return responses.shift(); }
  });
  return { events, responses, requests, renders, notice, window };
}
function response(name, source = 'supabase') {
  return {
    ok: true, headers: { get: () => source },
    json: async () => ({ success: true, data: { name } })
  };
}

test('never replaces verified content with a bundled response or failed fetch; updates on tab return', async () => {
  const s = start('harsha10003-portfolio.vercel.app');
  assert.deepEqual(s.renders, []);
  await settle(); // initial outage
  assert.equal(s.notice.hidden, false);
  s.responses.push(response('Published'));
  s.events.online();
  await settle();
  s.responses.push(response('Bundled', 'bundled'));
  s.events.visibilitychange();
  await settle();
  assert.equal(s.window.PROFILE.name, 'Published');
  assert.equal(s.notice.hidden, false);
  s.responses.push(response('New publication'));
  s.events.pageshow({ persisted: true });
  await settle();
  assert.deepEqual(s.renders, ['Bundled', 'Published', 'New publication']);
  assert.equal(s.notice.hidden, true);
  assert.equal(s.requests[0][1].cache, 'no-store');
});

test('the mirror fetches canonical production; preview never fetches published content', async () => {
  const mirror = start('harsha895155.github.io');
  assert.equal(mirror.requests[0][0], 'https://harsha10003-portfolio.vercel.app/api/profile');
  const preview = start('harsha10003-portfolio.vercel.app', { preview: true });
  await settle();
  assert.deepEqual(preview.requests, []);
  assert.deepEqual(preview.renders, ['Bundled']);
});
