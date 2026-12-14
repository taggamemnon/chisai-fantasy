#!/usr/bin/env node
// Get a long-lived Yahoo refresh token on your own computer, for features that call Yahoo
// on a schedule. (The one-time season import does not need this: it takes a sign-in code.)
//
//   YAHOO_CLIENT_ID=... YAHOO_CLIENT_SECRET=... npm run yahoo:auth
//
// 1. Open the link it prints and click Agree.
// 2. Your browser lands on a page that will not load (https://localhost:8080/?code=...). That is expected.
// 3. Copy the whole address from the address bar and paste it here.
// The refresh token it prints goes in the YAHOO_REFRESH_TOKEN GitHub Actions secret. Never commit it.

import readline from 'node:readline/promises';
import { DEFAULT_REDIRECT, YahooClient, authorizeUrl } from './lib/yahoo-client.mjs';

const clientId = process.env.YAHOO_CLIENT_ID;
const clientSecret = process.env.YAHOO_CLIENT_SECRET;
const redirectUri = process.env.YAHOO_REDIRECT_URI || DEFAULT_REDIRECT;
if (!clientId || !clientSecret) {
  console.error('Set YAHOO_CLIENT_ID and YAHOO_CLIENT_SECRET first.');
  process.exit(1);
}

console.log(`\nOpen this link, sign in and click Agree:\n\n  ${authorizeUrl(clientId, redirectUri)}\n`);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const pasted = await rl.question('Paste the address you landed on (or just the code): ');
rl.close();

const client = new YahooClient({ clientId, clientSecret, redirectUri });
const t = await client.exchangeCode(pasted);
console.log(`\nRefresh token (save it as the YAHOO_REFRESH_TOKEN secret, keep it private):\n\n${t.refresh_token}\n`);
