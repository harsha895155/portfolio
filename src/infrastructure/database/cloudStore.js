const { AsyncLocalStorage } = require('node:async_hooks');
const ROW_ID = 'portfolio_main_db';

function storageError(message, status = 503) {
  return Object.assign(new Error(message), { status, code: status === 409 ? 'STALE_PORTFOLIO' : 'PORTFOLIO_STORAGE' });
}

class CloudStore {
  constructor(client, timeoutMs = 6000) {
    this.client = client;
    this.timeoutMs = timeoutMs;
    this.context = new AsyncLocalStorage();
  }

  withTimeout(query) {
    return query.abortSignal(AbortSignal.timeout(this.timeoutMs));
  }

  async read() {
    const { data: row, error } = await this.withTimeout(this.client
      .from('portfolio_store').select('id,data,updated_at').eq('id', ROW_ID).maybeSingle());
    if (error) throw storageError('Could not read the cloud portfolio database.');
    if (row && (!row.data || !row.data.published || !row.data.draft ||
        typeof row.data.published !== 'object' || typeof row.data.draft !== 'object' ||
        Array.isArray(row.data.published) || Array.isArray(row.data.draft))) {
      throw storageError('Cloud portfolio data is incomplete; the existing record was not changed.');
    }
    return row || null;
  }

  run(data, revision, fn) {
    return this.context.run({ data, revision, dirty: false }, fn);
  }

  async commit(scope) {
    if (!scope || !scope.dirty) return;
    // Update only the exact version this request loaded. A parallel save must
    // be reloaded and applied again, not silently overwritten by an older copy.
    const currentMs = Date.parse(scope.revision);
    const updatedAt = new Date(Math.max(Date.now(), Number.isFinite(currentMs) ? currentMs + 1 : 0)).toISOString();
    const payload = { data: scope.data, updated_at: updatedAt };
    const query = this.client.from('portfolio_store').update(payload).eq('id', ROW_ID);
    const match = scope.revision == null ? query.is('updated_at', null) : query.eq('updated_at', scope.revision);
    const { data, error } = await this.withTimeout(match.select('id,updated_at').maybeSingle());
    if (error) throw storageError('Cloud storage did not confirm the save. Your change was not confirmed; please retry.');
    if (!data) throw storageError('Another edit was saved first. Reload the admin page, then apply your change again.', 409);
    scope.revision = data.updated_at;
    scope.dirty = false;
  }
}

module.exports = { CloudStore, storageError };
