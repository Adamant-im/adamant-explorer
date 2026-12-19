import { createRequire } from 'node:module';
import { expect } from 'chai';

const require = createRequire(import.meta.url);
const accountsPath = require.resolve('../../api/lib/adamant/requests/accounts.js');
const delegatesPath = require.resolve('../../api/lib/adamant/requests/delegates.js');
const knowledgePath = require.resolve('../../utils/knownAddresses.js');
const helpersPath = require.resolve('../../api/lib/adamant/helpers/transactions.js');
const originalModules = new Map(
  [accountsPath, delegatesPath, knowledgePath, helpersPath].map((path) => [
    path,
    require.cache[path],
  ]),
);

describe('transaction enrichment', function () {
  afterEach(function () {
    for (const [path, originalModule] of originalModules) {
      if (originalModule) {
        require.cache[path] = originalModule;
      } else {
        delete require.cache[path];
      }
    }
  });

  it('preserves delegate and recipient public-key fields for known identities', async function () {
    const delegateRequests = [];
    const publicKeyRequests = [];

    require.cache[accountsPath] = {
      exports: {
        async getPublicKey(address) {
          publicKeyRequests.push(address);
          return 'recipient-public-key';
        },
      },
    };
    require.cache[delegatesPath] = {
      exports: {
        async getDelegate(publicKey) {
          delegateRequests.push(publicKey);
          return { publicKey, username: `${publicKey}-delegate` };
        },
      },
    };
    require.cache[knowledgePath] = {
      exports: {
        inTx(transaction) {
          transaction.knownSender = { owner: 'Known sender', kind: 'known' };
          transaction.knownRecipient = { owner: 'Known recipient', kind: 'known' };
          return transaction;
        },
      },
    };
    delete require.cache[helpersPath];

    const { processTransaction } = require(helpersPath);
    const transaction = await processTransaction({
      type: 0,
      senderId: 'U1',
      senderPublicKey: 'sender-public-key',
      recipientId: 'U2',
    });

    expect(publicKeyRequests).to.deep.equal(['U2']);
    expect(delegateRequests).to.deep.equal(['sender-public-key', 'recipient-public-key']);
    expect(transaction.senderDelegate).to.deep.include({ publicKey: 'sender-public-key' });
    expect(transaction.recipientPublicKey).to.equal('recipient-public-key');
    expect(transaction.recipientDelegate).to.deep.include({ publicKey: 'recipient-public-key' });
  });

  it('keeps a transfer available when the recipient public key is unavailable', async function () {
    const delegateRequests = [];

    require.cache[accountsPath] = {
      exports: {
        async getPublicKey() {
          return null;
        },
      },
    };
    require.cache[delegatesPath] = {
      exports: {
        async getDelegate(publicKey) {
          delegateRequests.push(publicKey);
          return { publicKey, username: `${publicKey}-delegate` };
        },
      },
    };
    require.cache[knowledgePath] = {
      exports: {
        inTx(transaction) {
          return transaction;
        },
      },
    };
    delete require.cache[helpersPath];

    const { processTransaction } = require(helpersPath);
    const transaction = await processTransaction({
      type: 0,
      senderId: 'U1',
      senderPublicKey: 'sender-public-key',
      recipientId: 'U2',
    });

    expect(delegateRequests).to.deep.equal(['sender-public-key']);
    expect(transaction.recipientPublicKey).to.equal(null);
    expect(transaction.recipientDelegate).to.equal(null);
  });

  it('reuses a self-transfer sender key only when it derives the account address', async function () {
    const publicKeyRequests = [];
    const delegateRequests = [];
    const address = 'U4816549877209155316';
    const publicKey = '1a4aad648c98378b3de9f83c8baa4f1fff9dd04570d61a34091973384caf13c5';

    require.cache[accountsPath] = {
      exports: {
        async getPublicKey(requestedAddress) {
          publicKeyRequests.push(requestedAddress);
          return 'unexpected-lookup';
        },
      },
    };
    require.cache[delegatesPath] = {
      exports: {
        async getDelegate(requestedPublicKey) {
          delegateRequests.push(requestedPublicKey);
          return { publicKey: requestedPublicKey, username: `${requestedPublicKey}-delegate` };
        },
      },
    };
    require.cache[knowledgePath] = {
      exports: {
        inTx(transaction) {
          return transaction;
        },
      },
    };
    delete require.cache[helpersPath];

    const { processTransaction } = require(helpersPath);
    const transaction = await processTransaction({
      type: 0,
      senderId: address,
      senderPublicKey: publicKey,
      recipientId: address,
    });

    expect(publicKeyRequests).to.deep.equal([]);
    expect(delegateRequests).to.deep.equal([publicKey, publicKey]);
    expect(transaction.recipientPublicKey).to.equal(publicKey);
    expect(transaction.recipientDelegate).to.deep.include({ publicKey });
  });

  it('clears self-transfer recipient fields when the sender key derives another address', async function () {
    const publicKeyRequests = [];
    const delegateRequests = [];
    const address = 'U4816549877209155316';
    const mismatchedPublicKey = 'db1a491c28d05f8d84ced6a4484a88ed7973d304910c0d327846ee6aedd3b2d0';

    require.cache[accountsPath] = {
      exports: {
        async getPublicKey(requestedAddress) {
          publicKeyRequests.push(requestedAddress);
          return 'unexpected-lookup';
        },
      },
    };
    require.cache[delegatesPath] = {
      exports: {
        async getDelegate(requestedPublicKey) {
          delegateRequests.push(requestedPublicKey);
          return { publicKey: requestedPublicKey, username: `${requestedPublicKey}-delegate` };
        },
      },
    };
    require.cache[knowledgePath] = {
      exports: {
        inTx(transaction) {
          return transaction;
        },
      },
    };
    delete require.cache[helpersPath];

    const { processTransaction } = require(helpersPath);
    const transaction = await processTransaction({
      type: 0,
      senderId: address,
      senderPublicKey: mismatchedPublicKey,
      recipientId: address,
    });

    expect(publicKeyRequests).to.deep.equal([]);
    expect(delegateRequests).to.deep.equal([mismatchedPublicKey]);
    expect(transaction.recipientPublicKey).to.equal(null);
    expect(transaction.recipientDelegate).to.equal(null);
  });
});
