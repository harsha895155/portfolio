const { storageError } = require('./cloudStore');

function cloudMiddleware(db, logger) {
  return async (req, res, next) => {
    const pathname = req.path.toLowerCase().replace(/\/+$/, '') || '/';
    const publicView = ['/', '/index.html', '/profile.js', '/api/profile'].includes(pathname);
    const api = pathname.startsWith('/api/');
    const preview = pathname === '/preview';
    if ((!publicView && !api && !preview) || pathname === '/api/auth/logout' ||
        pathname === '/api/admin/system/cloud-status') return next();

    const mutates = api && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && pathname !== '/api/auth/login';
    function sendError(err) {
      const status = err.status === 409 ? 409 : 503;
      const message = ['PORTFOLIO_STORAGE', 'STALE_PORTFOLIO'].includes(err.code)
        ? err.message : 'Cloud storage could not confirm this request. Please retry.';
      if (status === 503) res.setHeader('Retry-After', '5');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(status).json({ success: false, message });
    }

    if (!db.cloud) {
      if (db.cloudRequired && (mutates || preview)) {
        return sendError(storageError('Changes cannot be saved until the portfolio’s persistent cloud storage is configured.'));
      }
      return next();
    }

    let row;
    try {
      row = await db.readCloud();
    } catch (err) {
      logger.warn('Portfolio cloud read failed', err.code);
      // Leave the public page shell available during a store outage, but do
      // not serve a stale API response as if it came from the current store.
      if (['/', '/index.html'].includes(pathname)) return next();
      return sendError(err);
    }
    if (!row) {
      // Keep the shipped public profile available, but do not invent a hosted
      // database row from a stale deployment or let admin writes disappear.
      if (publicView) return next();
      return sendError(storageError('The portfolio cloud record has not been initialized. No changes were saved.'));
    }
    db.cloud.run(row.data, row.updated_at, () => {
      const scope = db.cloud.context.getStore();
      const sendJson = res.json.bind(res);
      let committing = false;
      res.json = (body) => {
        if (committing) return res;
        if (!scope.dirty || res.statusCode >= 400 || body?.success === false) return sendJson(body);
        committing = true;
        db.cloud.commit(scope).then(
          () => sendJson(body),
          err => {
            res.json = sendJson;
            logger.warn('Portfolio cloud save was not confirmed', err.code);
            return sendError(err);
          }
        ).catch(next);
        return res;
      };
      next();
    });
  };
}

module.exports = cloudMiddleware;
