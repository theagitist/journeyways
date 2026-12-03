#!/usr/bin/env node
/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * CLI: send a test email using the app's centralized mailer (src/utils/mailer.js).
 * Usage: node bin/test-email.js <recipient@example.com>
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const mailer = require('../src/utils/mailer.js');

async function run() {
  const recipient = process.argv[2];
  if (!recipient || !recipient.includes('@')) {
    console.error('Usage: node bin/test-email.js <recipient@example.com>');
    process.exitCode = 1;
    return;
  }

  const result = await mailer.sendEmail({
    to: recipient,
    subject: 'SMTP Test: JOURNEYWAYS',
    text: 'Connection successful. Timestamp: ' + new Date().toISOString(),
  });

  if (result && result.error) {
    console.error('Send failed:', result.error.message);
    if (result.error.responseCode) {
      console.error('SMTP response code: %s (provide this to support if the failure persists)', result.error.responseCode);
    }
    if (result.error.response) {
      console.error('SMTP response: %s', String(result.error.response).slice(0, 200));
    }
    process.exitCode = 1;
    return;
  }

  if (result && result.messageId) {
    console.log('Message sent: %s', result.messageId);
  } else {
    console.error('SMTP not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS in .env');
    process.exitCode = 1;
  }
}

run();
