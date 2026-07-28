'use strict';

const Imap = require('imap');

function createImapConfig(imapConfig) {
  const cfg = {
    user: imapConfig.user,
    host: imapConfig.host,
    port: imapConfig.port,
    tls: imapConfig.tls,
    tlsOptions: {
      rejectUnauthorized: imapConfig.rejectUnauthorized,
    },
    connTimeout: 10000,
    authTimeout: 10000,
  };
  cfg.password = imapConfig.pass;
  return cfg;
}

function connect(imapConfig, ImapConstructor = Imap) {
  if (!imapConfig || !imapConfig.host || !imapConfig.user || !imapConfig.pass) {
    throw new Error('Missing IMAP configuration for Sent-folder saving');
  }

  return new Promise((resolve, reject) => {
    const imap = new ImapConstructor(createImapConfig(imapConfig));
    let settled = false;

    const fail = (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    imap.once('ready', () => {
      if (!settled) {
        settled = true;
        resolve(imap);
      }
    });
    imap.once('error', fail);

    try {
      imap.connect();
    } catch (err) {
      fail(err);
    }
  });
}

function getBoxes(imap) {
  return new Promise((resolve, reject) => {
    imap.getBoxes((err, boxes) => {
      if (err) reject(err);
      else resolve(boxes || {});
    });
  });
}

function flattenMailboxes(boxes, parentName = '') {
  const result = [];

  for (const [name, box] of Object.entries(boxes || {})) {
    const delimiter = box.delimiter || '/';
    const fullName = parentName ? `${parentName}${delimiter}${name}` : name;
    result.push({
      name: fullName,
      attributes: box.attribs || box.attributes || [],
    });

    if (box.children) {
      result.push(...flattenMailboxes(box.children, fullName));
    }
  }

  return result;
}

function findSentMailbox(boxes, configuredMailbox = null) {
  const mailboxes = flattenMailboxes(boxes);

  if (configuredMailbox) {
    const configured = mailboxes.find(mailbox => mailbox.name === configuredMailbox);
    if (!configured) {
      throw new Error(`Configured Sent mailbox not found: ${configuredMailbox}`);
    }
    return configured.name;
  }

  const specialUse = mailboxes.find(mailbox =>
    mailbox.attributes.some(attribute => attribute.toLowerCase() === '\\sent')
  );
  if (specialUse) return specialUse.name;

  // Some servers expose a conventional name without the RFC 6154 flag.
  const conventionalNames = ['Sent', 'Sent Items', 'Sent Mail', '[Gmail]/Sent Mail'];
  const conventional = mailboxes.find(mailbox => conventionalNames.includes(mailbox.name));
  if (conventional) return conventional.name;

  throw new Error('No Sent mailbox was advertised by the IMAP server; set IMAP_SENT_MAILBOX to configure one explicitly');
}

function openBox(imap, mailbox) {
  return new Promise((resolve, reject) => {
    imap.openBox(mailbox, true, (err, box) => {
      if (err) reject(err);
      else resolve(box);
    });
  });
}

function searchMessageId(imap, messageId) {
  return new Promise((resolve, reject) => {
    imap.search([['HEADER', 'Message-ID', messageId]], (err, results) => {
      if (err) reject(err);
      else resolve(results || []);
    });
  });
}

function appendMessage(imap, rawMessage, mailbox) {
  return new Promise((resolve, reject) => {
    imap.append(rawMessage, { mailbox, flags: ['Seen'] }, (err, uid) => {
      if (err) reject(err);
      else resolve(uid);
    });
  });
}

function extractMessageId(rawMessage) {
  const header = rawMessage.toString('utf8').match(/^Message-ID:\s*(.+)$/im);
  return header ? header[1].trim() : null;
}

async function saveSentCopy(rawMessage, options = {}) {
  const imap = await (options.connect || connect)(options.imapConfig);
  try {
    const boxes = await getBoxes(imap);
    const mailbox = findSentMailbox(boxes, options.sentMailbox || null);
    await openBox(imap, mailbox);

    const messageId = extractMessageId(rawMessage);
    if (messageId) {
      try {
        const existing = await searchMessageId(imap, messageId);
        if (existing.length > 0) {
          return { saved: true, alreadyPresent: true, mailbox };
        }
      } catch {
        // Header search is not supported consistently by all IMAP servers.
        // APPEND is still attempted so that saving the copy remains useful.
      }
    }

    const uid = await appendMessage(imap, rawMessage, mailbox);
    return { saved: true, alreadyPresent: false, mailbox, uid: uid || null };
  } finally {
    imap.end();
  }
}

module.exports = {
  appendMessage,
  extractMessageId,
  findSentMailbox,
  flattenMailboxes,
  saveSentCopy,
};
