#!/usr/bin/env node
// Pure-logic tests for Sent-folder discovery and IMAP APPEND behavior.
// No network or account credentials are used.
const assert = require('assert');
const {
  extractMessageId,
  findSentMailbox,
  flattenMailboxes,
  saveSentCopy,
} = require('../../skills/imap-smtp-email/scripts/sent-copy');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (err) {
    console.error('  FAIL ' + name + '\n    ' + err.message);
    process.exitCode = 1;
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (err) {
    console.error('  FAIL ' + name + '\n    ' + err.message);
    process.exitCode = 1;
  }
}

const boxes = {
  INBOX: { attribs: [], delimiter: '/', children: null },
  Archive: { attribs: ['\\All'], delimiter: '/', children: null },
  Root: {
    attribs: ['\\Noselect'],
    delimiter: '/',
    children: {
      SentItems: { attribs: ['\\Sent'], delimiter: '/', children: null },
    },
  },
};

check('flattens nested mailbox names', () => {
  assert.deepStrictEqual(
    flattenMailboxes(boxes).map(mailbox => mailbox.name),
    ['INBOX', 'Archive', 'Root', 'Root/SentItems']
  );
});

check('prefers the RFC special-use Sent mailbox', () => {
  assert.strictEqual(findSentMailbox(boxes), 'Root/SentItems');
});

check('honors an explicitly configured Sent mailbox', () => {
  assert.strictEqual(findSentMailbox({ Sent: { attribs: [], delimiter: '/', children: null } }, 'Sent'), 'Sent');
});

check('uses conventional names when no special-use flag is present', () => {
  assert.strictEqual(findSentMailbox({ Sent: { attribs: [], delimiter: '/', children: null } }), 'Sent');
});

check('fails clearly when no Sent mailbox exists', () => {
  assert.throws(() => findSentMailbox({ INBOX: { attribs: [], delimiter: '/', children: null } }), /No Sent mailbox/);
});

check('extracts Message-ID for duplicate detection', () => {
  assert.strictEqual(extractMessageId(Buffer.from('Subject: hello\r\nMessage-ID: <abc@example.test>\r\n\r\nbody')), '<abc@example.test>');
});

(async () => {
  const raw = Buffer.from('Message-ID: <new@example.test>\r\nSubject: hello\r\n\r\nbody');
  const calls = [];
  const fakeImap = {
    getBoxes(callback) {
      callback(null, { Sent: { attribs: ['\\Sent'], delimiter: '/', children: null } });
    },
    openBox(mailbox, readOnly, callback) {
      calls.push(['openBox', mailbox, readOnly]);
      callback(null, {});
    },
    search(criteria, callback) {
      calls.push(['search', criteria]);
      callback(null, []);
    },
    append(message, options, callback) {
      calls.push(['append', message, options]);
      callback(null, 42);
    },
    end() {
      calls.push(['end']);
    },
  };

  await checkAsync('appends a message to the discovered Sent mailbox', async () => {
    const result = await saveSentCopy(raw, {
      imapConfig: { host: 'imap.example.test', user: 'user', pass: 'pass' },
      connect: async () => fakeImap,
    });
    assert.deepStrictEqual(result, { saved: true, alreadyPresent: false, mailbox: 'Sent', uid: 42 });
    assert.strictEqual(calls[2][0], 'append');
    assert.strictEqual(calls[2][2].mailbox, 'Sent');
    assert.deepStrictEqual(calls[2][2].flags, ['Seen']);
  });

  await checkAsync('does not append a duplicate already in Sent', async () => {
    const duplicateImap = {
      ...fakeImap,
      search(criteria, callback) { callback(null, [99]); },
      append() { throw new Error('append must not be called'); },
    };
    const result = await saveSentCopy(raw, {
      imapConfig: { host: 'imap.example.test', user: 'user', pass: 'pass' },
      connect: async () => duplicateImap,
    });
    assert.deepStrictEqual(result, { saved: true, alreadyPresent: true, mailbox: 'Sent' });
  });

  console.log(`\n${passed} passed`);
})();
