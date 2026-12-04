const fs = require('node:fs');
const bcrypt = require('bcryptjs');
const { createClient } = require('@supabase/supabase-js');
const config = require('../config');

async function main() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  const user = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!config.supabase.url || !key || !user || !password || password.length < 12 ||
      password === 'AdminSecure2026!') {
    throw new Error('Configure the server-only Supabase credentials and a non-default admin password of at least 12 characters.');
  }
  const client = createClient(config.supabase.url, key, { auth: { persistSession: false } });
  const seed = JSON.parse(fs.readFileSync(process.argv[2] || config.paths.dbFile, 'utf-8'));
  const source = seed.database || seed.data || seed;
  if (!source.published || !source.draft || Array.isArray(source.published) || Array.isArray(source.draft)) {
    throw new Error('The seed must provide a published profile and a draft.');
  }
  // Keep only the actual profile content at initialization; repository seeds
  // are not a source for credential hashes, private files or old audit data.
  const data = {
    published: source.published,
    draft: source.draft,
    admin: { username: user, passwordHash: await bcrypt.hash(password, 12) }
  };
  const { error } = await client.from('portfolio_store').insert({
    id: 'portfolio_main_db', data, updated_at: new Date().toISOString()
  });
  if (error?.code === '23505') return console.log('A portfolio record already exists. Nothing was changed.');
  if (error) throw new Error('Initialization did not succeed. Check that portfolio_store exists and the server key can insert.');
  console.log('Initialized the portfolio cloud record.');
}
main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
