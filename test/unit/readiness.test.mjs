import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { expect } from 'chai';

const require = createRequire(import.meta.url);

function deferred() {
  let resolve;
  const promise = new Promise((promiseResolve) => {
    resolve = promiseResolve;
  });

  return { promise, resolve };
}

function nextTick() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function createHttpExchange(originalUrl) {
  const req = new EventEmitter();
  req.originalUrl = originalUrl;
  req.method = 'GET';
  req.aborted = false;
  req.destroyed = false;

  const res = new EventEmitter();
  res.destroyed = false;
  res.writableEnded = false;
  res.headersSent = false;
  res.statusCode = 200;
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    res.headersSent = true;
    res.writableEnded = true;
    return res;
  };

  return { req, res };
}

describe('ADAMANT API readiness', function () {
  let socketsIndexPath;
  let apiPath;
  let socketModulePaths = [];

  afterEach(function () {
    if (socketsIndexPath) {
      delete require.cache[socketsIndexPath];
    }

    if (apiPath) {
      delete require.cache[apiPath];
    }

    for (const modulePath of socketModulePaths) {
      delete require.cache[modulePath];
    }

    socketsIndexPath = undefined;
    apiPath = undefined;
    socketModulePaths = [];
  });

  it('waits before passing API requests to route handlers', async function () {
    const createMiddleware = require('../../api/lib/adamant/middleware/readiness.js');
    const ready = deferred();
    const calls = [];
    const middleware = createMiddleware({
      isReady: () => false,
      waitForReady: () => ready.promise,
    });

    const { req, res } = createHttpExchange('/api/getBlock?height=1');
    const result = middleware(req, res, (error) => {
      calls.push(error);
    });

    await nextTick();
    expect(calls).to.deep.equal([]);

    ready.resolve();
    await result;
    expect(calls).to.deep.equal([undefined]);
  });

  it('returns a temporary unavailable response when the startup wait times out', async function () {
    const createMiddleware = require('../../api/lib/adamant/middleware/readiness.js');
    const middleware = createMiddleware(
      {
        isReady: () => false,
        waitForReady: () => new Promise(() => {}),
      },
      { timeoutMs: 20 },
    );
    const { req, res } = createHttpExchange('/api/getBlock?height=1');
    const calls = [];

    await middleware(req, res, (error) => {
      calls.push(error);
    });

    expect(calls).to.deep.equal([]);
    expect(res.statusCode).to.equal(503);
    expect(res.body).to.deep.equal({
      success: false,
      error: 'Service temporarily unavailable',
    });
  });

  it('drops a disconnected waiter and continues a live request after recovery', async function () {
    const createMiddleware = require('../../api/lib/adamant/middleware/readiness.js');
    const ready = deferred();
    let waitCalls = 0;
    const middleware = createMiddleware({
      isReady: () => false,
      waitForReady: () => {
        waitCalls++;
        return ready.promise;
      },
    });
    const abandoned = createHttpExchange('/api/getBlock?height=1');
    const live = createHttpExchange('/api/getBlock?height=2');
    const abandonedCalls = [];
    const liveCalls = [];

    const abandonedResult = middleware(abandoned.req, abandoned.res, (error) => {
      abandonedCalls.push(error);
    });
    const liveResult = middleware(live.req, live.res, (error) => {
      liveCalls.push(error);
    });

    await nextTick();
    expect(waitCalls).to.equal(1);
    abandoned.req.destroyed = true;
    abandoned.req.emit('close');
    await abandonedResult;

    expect(abandonedCalls).to.deep.equal([]);
    expect(liveCalls).to.deep.equal([]);

    ready.resolve();
    await liveResult;

    expect(waitCalls).to.equal(1);
    expect(abandonedCalls).to.deep.equal([]);
    expect(liveCalls).to.deep.equal([undefined]);
  });

  it('does not wait for non-API requests', async function () {
    const createMiddleware = require('../../api/lib/adamant/middleware/readiness.js');
    const middleware = createMiddleware({
      isReady: () => false,
      waitForReady: () => {
        throw new Error('should not wait');
      },
    });
    const calls = [];

    await middleware({ originalUrl: '/delegateMonitor' }, {}, (error) => {
      calls.push(error);
    });

    expect(calls).to.deep.equal([undefined]);
  });

  it('does not treat an API prefix lookalike as an API request', async function () {
    const createMiddleware = require('../../api/lib/adamant/middleware/readiness.js');
    const middleware = createMiddleware({
      isReady: () => false,
      waitForReady: () => {
        throw new Error('should not wait');
      },
    });
    const calls = [];

    await middleware({ originalUrl: '/apiary?probe=1' }, {}, (error) => {
      calls.push(error);
    });

    expect(calls).to.deep.equal([undefined]);
  });

  it('does not wait for a removed API route', async function () {
    const createMiddleware = require('../../api/lib/adamant/middleware/readiness.js');
    const middleware = createMiddleware({
      isReady: () => false,
      waitForReady: () => {
        throw new Error('should not wait');
      },
    });
    const calls = [];

    await middleware({ originalUrl: '/api/getHeight' }, {}, (error) => {
      calls.push(error);
    });

    expect(calls).to.deep.equal([undefined]);
  });

  it('does not delay the operational health response during API startup', async function () {
    const createMiddleware = require('../../api/lib/adamant/middleware/readiness.js');
    const middleware = createMiddleware({
      isReady: () => false,
      waitForReady: () => {
        throw new Error('should not wait');
      },
    });
    const calls = [];

    await middleware({ originalUrl: '/api/networkHealth' }, {}, (error) => {
      calls.push(error);
    });

    expect(calls).to.deep.equal([undefined]);
  });

  it('defers first monitor initialization until the shared API client is ready', async function () {
    const ready = deferred();
    const modules = {};
    const namespaces = {};

    socketsIndexPath = require.resolve('../../sockets/index.js');
    apiPath = require.resolve('../../api/lib/adamant/requests/api.js');
    socketModulePaths = ['header', 'activityGraph', 'delegateMonitor', 'networkMonitor'].map(
      (name) => require.resolve(`../../sockets/${name}.js`),
    );

    require.cache[apiPath] = {
      exports: {
        isReady: () => false,
        waitForReady: () => ready.promise,
      },
    };

    for (const modulePath of socketModulePaths) {
      require.cache[modulePath] = {
        exports: function socketModule(app, connectionHandler, namespace) {
          const moduleState = {
            initCount: 0,
            connectCount: 0,
            disconnectCount: 0,
            onInit() {
              this.initCount++;
            },
            onConnect() {
              this.connectCount++;
            },
            onDisconnect() {
              this.disconnectCount++;
            },
          };
          modules[namespace.name] = moduleState;
          new connectionHandler(`${namespace.name}:`, namespace, moduleState);
        },
      };
    }

    const io = {
      of(name) {
        const namespace = {
          name,
          sockets: new Map(),
          handlers: {},
          on(event, handler) {
            this.handlers[event] = handler;
          },
        };
        namespaces[name] = namespace;
        return namespace;
      },
    };

    require(socketsIndexPath)({}, io);

    const namespace = namespaces['/header'];
    const socket = {
      id: 'socket-1',
      emitted: [],
      handlers: {},
      emit(event, payload) {
        this.emitted.push({ event, payload });
      },
      on(event, handler) {
        this.handlers[event] = handler;
      },
    };
    namespace.sockets.set(socket.id, socket);
    namespace.handlers.connection(socket);

    await nextTick();
    expect(modules['/header'].initCount).to.equal(0);
    expect(socket.emitted).to.deep.equal([
      {
        event: 'status',
        payload: {
          status: 'waiting',
          message: 'Waiting for ADAMANT node health check',
        },
      },
    ]);

    ready.resolve();
    await ready.promise;
    await nextTick();

    expect(modules['/header'].initCount).to.equal(1);
    expect(modules['/header'].connectCount).to.equal(0);
  });

  it('uses one readiness subscription per namespace and skips disconnected sockets', async function () {
    const ready = deferred();
    const modules = {};
    const namespaces = {};
    let waitCalls = 0;

    socketsIndexPath = require.resolve('../../sockets/index.js');
    apiPath = require.resolve('../../api/lib/adamant/requests/api.js');
    socketModulePaths = ['header', 'activityGraph', 'delegateMonitor', 'networkMonitor'].map(
      (name) => require.resolve(`../../sockets/${name}.js`),
    );

    require.cache[apiPath] = {
      exports: {
        isReady: () => false,
        waitForReady: () => {
          waitCalls++;
          return ready.promise;
        },
      },
    };

    for (const modulePath of socketModulePaths) {
      require.cache[modulePath] = {
        exports: function socketModule(app, connectionHandler, namespace) {
          const moduleState = {
            initCount: 0,
            connectCount: 0,
            disconnectCount: 0,
            onInit() {
              this.initCount++;
            },
            onConnect() {
              this.connectCount++;
            },
            onDisconnect() {
              this.disconnectCount++;
            },
          };
          modules[namespace.name] = moduleState;
          new connectionHandler(`${namespace.name}:`, namespace, moduleState);
        },
      };
    }

    const io = {
      of(name) {
        const namespace = {
          name,
          sockets: new Map(),
          handlers: {},
          on(event, handler) {
            this.handlers[event] = handler;
          },
        };
        namespaces[name] = namespace;
        return namespace;
      },
    };

    require(socketsIndexPath)({}, io);

    const namespace = namespaces['/header'];
    const createSocket = (id) => ({
      id,
      emitted: [],
      handlers: {},
      emit(event, payload) {
        this.emitted.push({ event, payload });
      },
      on(event, handler) {
        this.handlers[event] = handler;
      },
    });
    const first = createSocket('socket-1');
    const second = createSocket('socket-2');

    namespace.sockets.set(first.id, first);
    namespace.handlers.connection(first);
    namespace.sockets.set(second.id, second);
    namespace.handlers.connection(second);

    await nextTick();
    expect(waitCalls).to.equal(1);
    expect(modules['/header'].initCount).to.equal(0);

    namespace.sockets.delete(first.id);
    first.handlers.disconnect();

    ready.resolve();
    await ready.promise;
    await nextTick();
    await nextTick();

    expect(modules['/header'].initCount).to.equal(1);
    expect(modules['/header'].connectCount).to.equal(0);
    expect(modules['/header'].disconnectCount).to.equal(0);
  });

  it('retries a synchronous monitor initialization failure while clients remain', async function () {
    const modules = {};
    const namespaces = {};
    const scheduled = [];
    const originalSetTimeout = global.setTimeout;
    const originalClearTimeout = global.clearTimeout;

    socketsIndexPath = require.resolve('../../sockets/index.js');
    apiPath = require.resolve('../../api/lib/adamant/requests/api.js');
    socketModulePaths = ['header', 'activityGraph', 'delegateMonitor', 'networkMonitor'].map(
      (name) => require.resolve(`../../sockets/${name}.js`),
    );

    require.cache[apiPath] = {
      exports: {
        isReady: () => true,
        waitForReady: async () => {},
      },
    };

    for (const modulePath of socketModulePaths) {
      require.cache[modulePath] = {
        exports: function socketModule(app, connectionHandler, namespace) {
          const moduleState = {
            initCount: 0,
            disconnectCount: 0,
            onInit() {
              this.initCount++;

              if (namespace.name === '/header' && this.initCount === 1) {
                throw new Error('synchronous startup failure');
              }
            },
            onConnect() {},
            onDisconnect() {
              this.disconnectCount++;
            },
          };
          modules[namespace.name] = moduleState;
          new connectionHandler(`${namespace.name}:`, namespace, moduleState);
        },
      };
    }

    const io = {
      of(name) {
        const namespace = {
          name,
          sockets: new Map(),
          handlers: {},
          on(event, handler) {
            this.handlers[event] = handler;
          },
        };
        namespaces[name] = namespace;
        return namespace;
      },
    };

    global.setTimeout = (callback, delay) => {
      const timer = { callback, delay };
      scheduled.push(timer);
      return timer;
    };
    global.clearTimeout = () => {};

    try {
      require(socketsIndexPath)({}, io);

      const namespace = namespaces['/header'];
      const socket = {
        id: 'socket-1',
        emitted: [],
        handlers: {},
        emit(event, payload) {
          this.emitted.push({ event, payload });
        },
        on(event, handler) {
          this.handlers[event] = handler;
        },
      };
      namespace.sockets.set(socket.id, socket);
      namespace.handlers.connection(socket);

      await nextTick();

      expect(modules['/header'].initCount).to.equal(1);
      expect(modules['/header'].disconnectCount).to.equal(1);
      expect(socket.emitted).to.deep.include({
        event: 'status',
        payload: {
          status: 'retrying',
          message: 'Page monitor initialization failed; retrying',
        },
      });
      expect(scheduled).to.have.length(1);

      scheduled[0].callback();
      await nextTick();

      expect(modules['/header'].initCount).to.equal(2);
    } finally {
      global.setTimeout = originalSetTimeout;
      global.clearTimeout = originalClearTimeout;
    }
  });
});
