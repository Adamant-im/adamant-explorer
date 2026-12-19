const { isSupportedApiPath } = require('../helpers/http');
const logger = require('../../../../utils/log');

const READINESS_INDEPENDENT_PATHS = new Set(['/api/networkHealth']);
/** Bound each HTTP wait so a pending SDK startup cannot hold abandoned requests. */
const READINESS_WAIT_TIMEOUT_MS = 10_000;
const UNAVAILABLE_RESPONSE = {
  success: false,
  error: 'Service temporarily unavailable',
};

/**
 * Check whether the client already left or the response was completed.
 * @param {Object} req Express request
 * @param {Object} res Express response
 * @returns {boolean} `true` when the waiter should be dropped
 */
function isClientGone(req, res) {
  return Boolean(
    req.aborted || req.destroyed || res.destroyed || res.writableEnded || res.headersSent,
  );
}

/**
 * Wait for ADAMANT readiness, request abort, or the HTTP timeout.
 *
 * The shared SDK wait stays pending in the background. This helper only
 * bounds the current request and ignores a later ready signal after the
 * waiter has already expired or disconnected.
 * @param {{waitForReady: Function}} adamantApi Shared API client
 * @param {Object} req Express request
 * @param {Object} res Express response
 * @param {number} timeoutMs Maximum wait in milliseconds
 * @returns {Promise<'ready'|'timeout'|'disconnected'>} Wait outcome
 */
function waitForRequestReadiness(adamantApi, req, res, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const finish = (outcome, error) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);

      if (typeof req.off === 'function') {
        req.off('close', onClose);
      }

      if (typeof res.off === 'function') {
        res.off('close', onClose);
      }

      if (error) {
        reject(error);
        return;
      }

      resolve(outcome);
    };

    const onClose = () => {
      if (!res.writableEnded) {
        finish('disconnected');
      }
    };

    const timer = setTimeout(() => {
      finish('timeout');
    }, timeoutMs);

    if (typeof req.on === 'function') {
      req.on('close', onClose);
    }

    if (typeof res.on === 'function') {
      res.on('close', onClose);
    }

    Promise.resolve()
      .then(() => adamantApi.waitForReady())
      .then(() => {
        finish(isClientGone(req, res) ? 'disconnected' : 'ready');
      })
      .catch((error) => {
        finish(null, error);
      });
  });
}

/**
 * Create middleware that delays `/api` requests until the shared
 * ADAMANT API client finishes its startup health check. Operational health
 * requests bypass the wait and report `unavailable` while startup is pending.
 * Each HTTP wait is bounded; timed-out requests receive HTTP 503, and
 * disconnected waiters are dropped so recovery only continues live requests.
 * @param {{isReady: Function, waitForReady: Function}} adamantApi Shared API client
 * @param {{timeoutMs?: number}} [options] Optional wait bound for tests
 * @returns {Function} Express middleware
 */
function createAdamantApiReadinessMiddleware(adamantApi, options = {}) {
  const timeoutMs = options.timeoutMs ?? READINESS_WAIT_TIMEOUT_MS;

  return async function waitForAdamantApiReadiness(req, res, next) {
    const requestPath =
      typeof req.path === 'string' ? req.path : String(req.originalUrl).split('?', 1)[0];

    if (
      !isSupportedApiPath(requestPath) ||
      READINESS_INDEPENDENT_PATHS.has(requestPath) ||
      adamantApi.isReady()
    ) {
      return next();
    }

    try {
      const outcome = await waitForRequestReadiness(adamantApi, req, res, timeoutMs);

      if (outcome === 'disconnected' || isClientGone(req, res)) {
        return undefined;
      }

      if (outcome === 'timeout') {
        logger.warn(
          `API readiness: Timed out waiting for a usable ADAMANT node; ${req.method || 'GET'} ${requestPath}`,
        );

        if (typeof res.status === 'function' && typeof res.json === 'function') {
          return res.status(503).json(UNAVAILABLE_RESPONSE);
        }

        return next(new Error('ADAMANT API startup health check is not complete'));
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = createAdamantApiReadinessMiddleware;
