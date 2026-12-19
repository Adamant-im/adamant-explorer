import { createRequire } from 'node:module';
import { expect } from 'chai';

const require = createRequire(import.meta.url);
const apiPath = require.resolve('../../api/lib/adamant/requests/api.js');
const accountsPath = require.resolve('../../api/lib/adamant/requests/accounts.js');
const originalApi = require.cache[apiPath];
const originalAccounts = require.cache[accountsPath];
const originalDateNow = Date.now;

const ADDRESS = 'U4816549877209155316';
const PUBLIC_KEY = '1a4aad648c98378b3de9f83c8baa4f1fff9dd04570d61a34091973384caf13c5';
const OTHER_PUBLIC_KEY = 'db1a491c28d05f8d84ced6a4484a88ed7973d304910c0d327846ee6aedd3b2d0';
const MISSING_PUBLIC_KEY_TTL_MS = 5 * 60 * 1000;

function loadAccounts(getAccountInfo) {
  require.cache[apiPath] = {
    exports: {
      getAccountInfo,
    },
  };
  delete require.cache[accountsPath];
  return require(accountsPath);
}

describe('recipient public-key lookup', function () {
  afterEach(function () {
    if (originalApi) {
      require.cache[apiPath] = originalApi;
    } else {
      delete require.cache[apiPath];
    }

    if (originalAccounts) {
      require.cache[accountsPath] = originalAccounts;
    } else {
      delete require.cache[accountsPath];
    }

    Date.now = originalDateNow;
  });

  it('returns and caches a public key that derives the requested address', async function () {
    let requests = 0;
    const accounts = loadAccounts(async () => {
      requests++;
      return { success: true, account: { publicKey: PUBLIC_KEY } };
    });

    expect(await accounts.getPublicKey(ADDRESS)).to.equal(PUBLIC_KEY);
    expect(await accounts.getPublicKey(ADDRESS)).to.equal(PUBLIC_KEY);
    expect(requests).to.equal(1);
  });

  it('accepts a matching key for a lowercase address prefix', async function () {
    const accounts = loadAccounts(async () => ({
      success: true,
      account: { publicKey: PUBLIC_KEY },
    }));

    expect(await accounts.getPublicKey(`u${ADDRESS.slice(1)}`)).to.equal(PUBLIC_KEY);
  });

  it('shares one in-flight lookup across concurrent callers', async function () {
    let requests = 0;
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const accounts = loadAccounts(async () => {
      requests++;
      await pending;
      return { success: true, account: { publicKey: PUBLIC_KEY } };
    });

    const first = accounts.getPublicKey(ADDRESS);
    const second = accounts.getPublicKey(ADDRESS);
    release();

    expect(await Promise.all([first, second])).to.deep.equal([PUBLIC_KEY, PUBLIC_KEY]);
    expect(requests).to.equal(1);
  });

  it('treats mismatched, malformed, and missing keys as unavailable', async function () {
    const cases = [
      { publicKey: OTHER_PUBLIC_KEY },
      { publicKey: 'not-a-public-key' },
      { publicKey: PUBLIC_KEY.slice(0, 62) },
      { publicKey: '' },
      {},
    ];

    for (const account of cases) {
      const accounts = loadAccounts(async () => ({ success: true, account }));
      expect(await accounts.getPublicKey(ADDRESS)).to.equal(null);
    }
  });

  it('retries after an unavailable key expires and then caches a verified key', async function () {
    let now = 1_000;
    let requests = 0;
    Date.now = () => now;

    const accounts = loadAccounts(async () => {
      requests++;

      if (requests === 1) {
        return { success: true, account: { publicKey: OTHER_PUBLIC_KEY } };
      }

      return { success: true, account: { publicKey: PUBLIC_KEY } };
    });

    expect(await accounts.getPublicKey(ADDRESS)).to.equal(null);
    expect(await accounts.getPublicKey(ADDRESS)).to.equal(null);
    expect(requests).to.equal(1);

    now += MISSING_PUBLIC_KEY_TTL_MS + 1;

    expect(await accounts.getPublicKey(ADDRESS)).to.equal(PUBLIC_KEY);
    expect(requests).to.equal(2);

    now += MISSING_PUBLIC_KEY_TTL_MS + 1;

    expect(await accounts.getPublicKey(ADDRESS)).to.equal(PUBLIC_KEY);
    expect(requests).to.equal(2);
  });
});
