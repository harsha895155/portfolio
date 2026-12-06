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
  let bucket = null, rejectObjects = false;
  const objects = new Map();
  let fail = false, failReads = false, pendingPatches = 0, barrier, released;
  function reply(res, data, status = 200) {
    res.writeHead(status, {'Content-Type':'application/json'});
    res.end(JSON.stringify(data));
  }
  const mock = http.createServer(async (req,res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/storage/v1/bucket/portfolio-private-documents') {
      return bucket ? reply(res, bucket) : reply(res, { message: 'Bucket not found' }, 404);
    }
    if (url.pathname === '/storage/v1/bucket' && req.method === 'POST') {
      let body = '';
      for await (const b of req) body += b;
      bucket = JSON.parse(body);
      assert.equal(bucket.public, false);
      return reply(res, { name: bucket.name });
    }
    if (url.pathname.startsWith('/storage/v1/object/')) {
      const key = url.pathname.split('/').pop();
      if (req.method === 'POST') {
        if (rejectObjects) return reply(res, { message: 'fixture object write failed' }, 503);
        const parts = [];
        for await (const part of req) parts.push(part);
        objects.set(key, Buffer.concat(parts));
        return reply(res, { Key: key, Id: 'fixture-object' });
      }
      if (!objects.has(key)) return reply(res, { message: 'missing object' }, 404);
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(objects.get(key));
    }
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

  const codingUrl = '/api/cms/coding-profiles';
  const coding = { platform:'LeetCode', username:'fixture-learner', url:'https://leetcode.com/u/fixture-learner/', problemsSolved:50 };
  response = await fetch(second.base+codingUrl,{method:'POST',headers,body:JSON.stringify(coding)});
  const created = await response.json();
  assert.equal(response.status,201,JSON.stringify(created));
  const codingId = created.data.id;
  assert.equal(row.data.draft.codingProfiles[0].problemsSolved,50);
  assert.equal(row.data.published.codingProfiles,undefined);
  response = await fetch(first.base+codingUrl+'/'+codingId,{method:'PUT',headers,body:JSON.stringify({problemsSolved:51})});
  assert.equal(response.status,200,await response.text());
  assert.equal(row.data.draft.codingProfiles[0].problemsSolved,51);
  response = await fetch(first.base+codingUrl+'/'+codingId,{method:'DELETE',headers});
  assert.equal(response.status,200,await response.text());
  assert.equal(row.data.draft.codingProfiles.length,0);
  response = await fetch(first.base+'/api/cms/telemetry-stats',{method:'PUT',headers,body:JSON.stringify({problemsSolved:'51'})});
  assert.equal(response.status,200,await response.text());

  const fixture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=', 'base64');
  const upload = () => {
    const body = new FormData();
    body.append('file', new Blob([fixture], {type:'image/png'}), 'certificate.png');
    body.append('category', 'Achievement');
    return fetch(second.base+'/api/documents/upload',{method:'POST',headers:{Authorization:headers.Authorization},body});
  };
  rejectObjects = true;
  response = await upload();
  assert.equal(response.status,503,await response.text());
  assert.equal(row.data.documents.length,0);
  rejectObjects = false;
  response = await upload();
  const uploaded = await response.json();
  assert.equal(response.status,201,JSON.stringify(uploaded));
  assert.equal(row.data.documents.length,1);
  const proof = '/api/documents/'+uploaded.data.document.id+'/view';
  assert.equal((await fetch(first.base+proof)).status,404);
  response = await fetch(first.base+proof,{headers});
  assert.equal(response.status,200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),fixture);
  response = await fetch(second.base+'/api/cms/achievements',{method:'POST',headers,body:JSON.stringify({title:'Test proof',certFile:proof})});
  assert.ok(response.ok,await response.text());
  assert.equal((await fetch(first.base+proof)).status,404);
  response = await fetch(second.base+'/api/profile/publish',{method:'POST',headers});
  assert.equal(response.status,200,await response.text());
  response = await fetch(first.base+proof);
  assert.equal(response.status,200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),fixture);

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
