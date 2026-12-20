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
 * Create middleware that delays `/api` requests until the shared
 * ADAMANT API client finishes its startup health check. Operational health
 * requests bypass the wait and report `unavailable` while startup is pending.
 * Each HTTP wait is bounded; timed-out requests receive HTTP 503, and
 * disconnected waiters are dropped so recovery only continues live requests.
 *
 * The middleware subscribes to the SDK readiness promise once. Active request
 * waiters live in a set and are removed on timeout, disconnect, or readiness
 * so completed requests are not retained until the SDK becomes ready.
 * @param {{isReady: Function, waitForReady: Function}} adamantApi Shared API client
 * @param {{timeoutMs?: number}} [options] Optional wait bound for tests
 * @returns {Function} Express middleware
 */
function createAdamantApiReadinessMiddleware(adamantApi, options = {}) {
  const timeoutMs = options.timeoutMs ?? READINESS_WAIT_TIMEOUT_MS;
  const waiters = new Set();
  let readinessSubscription = null;

  /**
   * Notify every active waiter and drop the shared subscription afterwards.
   * @param {'ready'|Error} outcome Ready signal or readiness failure
   */
  const settleWaiters = (outcome) => {
    for (const finish of [...waiters]) {
      finish(outcome);
    }
  };

  /**
   * Subscribe to SDK readiness once for this middleware instance.
   *
   * The shared callback must not close over request or response objects.
   */
  const ensureReadinessSubscription = () => {
    if (readinessSubscription || adamantApi.isReady()) {
      return;
    }

    readinessSubscription = Promise.resolve()
      .then(() => adamantApi.waitForReady())
      .then(() => {
        readinessSubscription = null;
        settleWaiters('ready');
      })
      .catch((error) => {
        readinessSubscription = null;
        settleWaiters(error);
      });
  };

  /**
   * Wait for ADAMANT readiness, request abort, or the HTTP timeout.
   * @param {Object} req Express request
   * @param {Object} res Express response
   * @returns {Promise<'ready'|'timeout'|'disconnected'>} Wait outcome
   */
  const waitForRequestReadiness = (req, res) =>
    new Promise((resolve, reject) => {
      const finish = (outcome) => {
        if (!waiters.has(finish)) {
          return;
        }

        waiters.delete(finish);
        clearTimeout(timer);

        if (typeof req.off === 'function') {
          req.off('close', onClose);
        }

        if (typeof res.off === 'function') {
          res.off('close', onClose);
        }

        if (outcome instanceof Error) {
          reject(outcome);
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

      waiters.add(finish);

      if (typeof req.on === 'function') {
        req.on('close', onClose);
      }

      if (typeof res.on === 'function') {
        res.on('close', onClose);
      }

      ensureReadinessSubscription();
    });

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
      const outcome = await waitForRequestReadiness(req, res);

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
