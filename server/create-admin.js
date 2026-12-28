// Creates the first executive account on a real (non-demo) installation: npm run create-admin
import readline from 'node:readline/promises';
import { get, insert } from './db.js';
import { hashPassword } from './crypto.js';
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const name = (await rl.question('Name: ')).trim(), email = (await rl.question('Email: ')).trim().toLowerCase(), pw = await rl.question('Password (at least 10 characters, shown while you type): '); rl.close();
if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || pw.length < 10) { console.error('Enter a name, a valid email and a password of at least 10 characters.'); process.exit(1); }
if (get('SELECT 1 FROM users WHERE email=?', email)) { console.error('That email already has an account.'); process.exit(1); }
insert('users', { name, email, pass_hash: await hashPassword(pw), role: 'executive' }); console.log('Account created. You can sign in now.');
