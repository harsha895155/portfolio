const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const jwt = require('jsonwebtoken');

const secret = 'isolated-persistence-test-signing-secret';
const token = jwt.sign({ username: 'fixture-admin', role: 'admin' }, secret, {expiresIn: '5m'});
const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
const patch = (base, name) => fetch(base + '/api/cms/profile-hero', {
  method: 'PUT', headers, body: JSON.stringify({ headline: name })
});

async function listen(server) {
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return 'http://127.0.0.1:' + server.address().port;
}

async function appProcess(env) {
  const child = spawn(process.execPath, ['-e', "let s=require('./src/server/app').listen(0,'127.0.0.1',()=>console.log('READY:'+s.address().port));"], {
    env: { ...process.env, ...env, AUTH_SECRET: secret, NODE_ENV: 'test', PORTFOLIO_REQUIRE_CLOUD: '1' },
    stdio: ['ignore','pipe','pipe']
  });
  let output = '';
  child.stderr.on('data', d => output += d);
  const port = await new Promise((ok, err) => {
    const timer = setTimeout(() => err(new Error('App startup timed out: ' + output)), 12000);
    child.once('exit', code => { clearTimeout(timer); err(new Error('App exited ' + code + ': ' + output)); });
    child.stdout.on('data', d => {
      const match = String(d).match(/READY:(\d+)/);
      if (match) { clearTimeout(timer); ok(match[1]); }
    });
  });
  return { base: 'http://127.0.0.1:' + port, close: () => child.kill() };
}

test('admin saves are durable, publishing is explicit, and cloud errors cannot report false success', async (t) => {
  const profile = {name:'Fixture Profile', headline:'Before'};
  let row = { id: 'portfolio_main_db', data:{admin:{username:'fixture-admin'}, published:{ ...profile }, draft:{ ...profile }},
    updated_at:'2026-01-01T00:00:00.000Z' };
  let fail = false, failReads = false, pendingPatches = 0, barrier, released;
  function reply(res, data, status = 200) {
    res.writeHead(status, {'Content-Type':'application/json'});
    res.end(JSON.stringify(data));
  }
  const mock = http.createServer(async (req,res) => {
    const url = new URL(req.url, 'http://localhost');
    assert.equal(url.pathname, '/rest/v1/portfolio_store');
    if (req.method === 'GET') {
      if (failReads) return reply(res,{message:'fixture read refused'},500);
      return reply(res, [row]);
    }
    assert.equal(req.method, 'PATCH');
    let body = '';
    for await (const b of req) body += b;
    if (fail) return reply(res,{message:'fixture write refused'},500);
    if (barrier) {
      ++pendingPatches;
      if (pendingPatches === 2) released();
      await barrier;
    }
    if (url.searchParams.get('updated_at') !== 'eq.' + row.updated_at) return reply(res, []);
    row = {...row,...JSON.parse(body)};
    return reply(res,[{id:row.id,updated_at:row.updated_at}]);
  });
  const url = await listen(mock);
  t.after(() => mock.close());
  const env = { SUPABASE_URL:url, SUPABASE_SERVICE_ROLE_KEY:'fixture-key' };
  const first = await appProcess(env);
  t.after(first.close);
  let response = await patch(first.base, 'Durable edit');
  assert.equal(response.status,200,await response.text());
  assert.equal(row.data.draft.headline,'Durable edit');
  const publicBefore = await (await fetch(first.base+'/api/profile')).json();
  assert.equal(publicBefore.data.headline,'Before');
  const preview = await (await fetch(first.base+'/preview',{headers})).text();
  assert.match(preview,/Durable edit/);
  response = await fetch(first.base + '/api/profile/publish',{method:'POST',headers});
  assert.equal(response.status,200,await response.text());

  const second = await appProcess(env);
  t.after(second.close);
  const afterResponse = await fetch(second.base+'/api/profile');
  assert.equal(afterResponse.headers.get('x-portfolio-source'),'supabase');
  const publicAfter = await afterResponse.json();
  assert.equal(publicAfter.data.headline,'Durable edit');
  assert.match(await (await fetch(second.base+'/profile.js')).text(), /Durable edit/);
  assert.equal((await fetch(second.base+'/data/db.json')).status,404);

  fail=true;
  response=await patch(second.base,'Must not be accepted');
  assert.equal(response.status,503,await response.text());
  assert.equal(row.data.draft.headline,'Durable edit');
  fail=false;

  barrier=new Promise(ok=>released=ok);
  const results=await Promise.all([patch(first.base,'Concurrent first'),patch(second.base,'Concurrent second')]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.match(row.data.draft.headline,/^Concurrent /);
  assert.equal(row.data.published.headline,'Durable edit');

  failReads=true;
  response=await fetch(second.base+'/api/profile');
  assert.equal(response.status,503);
});

test('hosted admin does not pretend to save if Supabase is not configured', async (t) => {
  const app=await appProcess({SUPABASE_URL:'',NEXT_PUBLIC_SUPABASE_URL:'',SUPABASE_SERVICE_ROLE_KEY:'',SUPABASE_SECRET_KEY:'',SUPABASE_KEY:'',SUPABASE_ANON_KEY:''});
  t.after(app.close);
  const res=await patch(app.base,'Do not save temporarily');
  assert.equal(res.status,503,await res.text());
  const publicResponse = await fetch(app.base+'/api/profile');
  assert.equal(publicResponse.status,200);
  assert.equal(publicResponse.headers.get('x-portfolio-source'),'bundled');
});
