const db = require('../database/db');
const { storageError } = require('../database/cloudStore');

const BUCKET = 'portfolio-private-documents';
let ready;

const missing = (error) => Number(error?.statusCode || error?.status) === 404 ||
  ['NoSuchBucket', 'BucketNotFound', 'not_found'].includes(error?.code || error?.error) ||
  /^bucket not found\.?$/i.test(error?.message || '');

async function ensurePrivateBucket() {
  const storage = db.supabase.storage;
  let { data, error } = await storage.getBucket(BUCKET);
  if (missing(error)) {
    // Read again after creation so simultaneous uploads and a pre-existing
    // bucket can never bypass the privacy check.
    await storage.createBucket(BUCKET, { public: false });
    ({ data, error } = await storage.getBucket(BUCKET));
  }
  if (error || data?.public !== false) {
    throw storageError('Private certificate storage is unavailable. No document was saved.');
  }
}

async function upload(key, bytes, mimeType) {
  ready ??= ensurePrivateBucket().catch(err => { ready = undefined; throw err; });
  await ready;
  const { error } = await db.supabase.storage.from(BUCKET).upload(key, bytes, {
    contentType: mimeType, upsert: false
  });
  if (error) throw storageError('Cloud storage did not confirm the document upload. Please retry.');
}

async function download(key) {
  const { data, error } = await db.supabase.storage.from(BUCKET).download(key);
  if (error || !data) throw storageError('Could not retrieve the proof document from cloud storage.');
  return Buffer.from(await data.arrayBuffer());
}

module.exports = { upload, download };
