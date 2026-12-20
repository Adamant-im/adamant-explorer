const { AdamantApi } = require('adamant-api');
const config = require('../../../../modules/configReader');
const logger = require('../../../../utils/log');

// The explorer targets the ADAMANT Node v0.10.2 API;
// older nodes are excluded from selection during health checks
const MIN_NODE_VERSION = '0.10.2';

/**
 * Shared ADAMANT node API client.
 *
 * The client performs node health checks, selects a synchronized node,
 * and fails GET requests over to another healthy node when it is safe.
 * All responses are normalized by the SDK to either a success payload
 * or `{ success: false, errorMessage }`.
 */
const api = new AdamantApi({
  nodes: config.nodes_adm,
  minVersion: MIN_NODE_VERSION,
  logLevel: config.log_level,
  logger,
});

let isReady = false;

const readyPromise = new Promise((resolve) => {
  api.onReady(() => {
    isReady = true;
    resolve();
  });
});

/**
 * Wait until the SDK selects a usable ADAMANT node.
 *
 * `adamant-api` 3.2.0 fires `onReady` only after a loaded, synchronized node
 * that satisfies `minVersion` is selected. If startup finds no such node,
 * this promise stays pending until a later health check succeeds.
 * @returns {Promise<void>} Resolves after a usable node is selected
 */
Object.defineProperty(api, 'waitForReady', {
  configurable: true,
  value: function waitForReady() {
    return readyPromise;
  },
});

/**
 * Check whether the SDK has selected a usable ADAMANT node.
 *
 * The SDK exposes `isReady` as a boolean getter, so Explorer installs its own
 * function through `defineProperty` instead of assignment.
 * @returns {boolean} `true` once startup node selection has succeeded
 */
Object.defineProperty(api, 'isReady', {
  configurable: true,
  value: function apiIsReady() {
    return isReady;
  },
});

module.exports = api;
