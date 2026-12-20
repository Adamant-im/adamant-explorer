import { createRequire } from 'node:module';
import { expect } from 'chai';

const require = createRequire(import.meta.url);
const validation = require('../../api/lib/adamant/helpers/validation.js');
const accountsPath = require.resolve('../../api/lib/adamant/requests/accounts.js');
const delegatesPath = require.resolve('../../api/lib/adamant/requests/delegates.js');
const originalAccounts = require.cache[accountsPath];
const originalDelegates = require.cache[delegatesPath];

require.cache[accountsPath] = { exports: {} };
require.cache[delegatesPath] = { exports: {} };
const transactions = require('../../api/lib/adamant/helpers/transactions.js');

if (originalAccounts) {
  require.cache[accountsPath] = originalAccounts;
} else {
  delete require.cache[accountsPath];
}

if (originalDelegates) {
  require.cache[delegatesPath] = originalDelegates;
} else {
  delete require.cache[delegatesPath];
}

describe('API input validation', function () {
  it('validates bounded ADAMANT addresses and uint64 identifiers', function () {
    expect(validation.isAdamantAddress('U765119166770892012')).to.equal(true);
    expect(validation.isAdamantAddress('u765119166770892012')).to.equal(true);
    expect(validation.normalizeAdamantAddress('u765119166770892012')).to.equal(
      'U765119166770892012',
    );
    expect(validation.isAdamantAddress('|765119166770892012')).to.equal(false);
    expect(validation.isAdamantAddress('U18446744073709551616')).to.equal(false);

    expect(validation.isUnsignedIdentifier('18446744073709551615')).to.equal(true);
    expect(validation.isUnsignedIdentifier('18446744073709551616')).to.equal(false);
    expect(validation.isUnsignedIdentifier('01')).to.equal(false);
  });

  it('binds a public key to the ADAMANT address it derives', function () {
    const publicKey = '1a4aad648c98378b3de9f83c8baa4f1fff9dd04570d61a34091973384caf13c5';
    const address = 'U4816549877209155316';

    expect(validation.addressFromPublicKey(publicKey)).to.equal(address);
    expect(validation.addressFromPublicKey(publicKey.toUpperCase())).to.equal(address);
    expect(validation.publicKeyMatchesAddress(publicKey, address)).to.equal(true);
    expect(validation.publicKeyMatchesAddress(publicKey, `u${address.slice(1)}`)).to.equal(true);
    expect(
      validation.publicKeyMatchesAddress(
        'db1a491c28d05f8d84ced6a4484a88ed7973d304910c0d327846ee6aedd3b2d0',
        address,
      ),
    ).to.equal(false);
    expect(validation.addressFromPublicKey('not-a-public-key')).to.equal(null);
    expect(validation.publicKeyMatchesAddress(publicKey, 'invalid')).to.equal(false);
  });

  it('rejects coercible, duplicate, and out-of-range integer values', function () {
    for (const value of ['12junk', '1e2', '-1', ['12'], { value: '12' }]) {
      expect(() =>
        validation.parseIntegerParameter(value, {
          name: 'offset',
          maximum: 2000,
        }),
      ).to.throw('Missing/Invalid offset parameter');
    }

    expect(() =>
      validation.parseIntegerParameter('2001', {
        name: 'offset',
        maximum: 2000,
      }),
    ).to.throw('Missing/Invalid offset parameter');

    expect(() =>
      validation.parseIntegerParameter('invalid', {
        name: 'offset',
      }),
    ).to.throw(validation.ValidationError);
  });

  it('enforces route query allowlists and scalar values', function () {
    expect(validation.validateQueryKeys({ address: 'U123456' }, ['address'])).to.equal(null);
    expect(validation.validateQueryKeys({ address: ['U123456', 'U654321'] }, ['address'])).to.equal(
      'Missing/Invalid address parameter',
    );
    expect(validation.validateQueryKeys({ senderId: 'U123456' }, ['address'])).to.equal(
      'Unexpected senderId query parameter',
    );
  });

  it('builds only the address-history query used by the UI', function () {
    expect(
      transactions.normalizeTransactionParams({
        address: 'u765119166770892012',
        offset: '50',
        limit: '51',
        recipientId: 'U111111',
      }),
    ).to.deep.equal({
      orderBy: 'timestamp:desc',
      offset: 50,
      limit: 51,
      and: { recipientId: 'U765119166770892012' },
      or: { senderId: 'U765119166770892012' },
    });

    expect(() =>
      transactions.normalizeTransactionParams({
        senderId: 'U765119166770892012',
      }),
    ).to.throw('Missing/Invalid address parameter');
  });
});
