#!/usr/bin/env node
'use strict';

/**
 * Generates a salted scrypt AUTH_PASSWORD_HASH line for .env.
 *
 * Usage:
 *   npm run hash-password
 *   node scripts/hash-password.js "my-strong-password"
 */

const readline = require('readline');
const { hashPassword } = require('../src/auth');

function printHash(password) {
    const trimmed = String(password || '');
    if (!trimmed) {
        console.error('Error: password cannot be empty.');
        process.exit(1);
    }
    const hash = hashPassword(trimmed);
    console.log('\nAdd these lines to your .env file:\n');
    console.log('AUTH_ENABLED=true');
    console.log('AUTH_USERNAME=sysop');
    console.log(`AUTH_PASSWORD_HASH=${hash}`);
    console.log('');
}

if (process.argv[2]) {
    printHash(process.argv[2]);
    process.exit(0);
}

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY
});

if (process.stdin.isTTY) {
    process.stdout.write('Enter dashboard password: ');
    process.stdin.setRawMode(true);
    let pw = '';
    process.stdin.on('data', (chunk) => {
        const ch = chunk.toString('utf8');
        if (ch === '\r' || ch === '\n') {
            process.stdin.setRawMode(false);
            process.stdout.write('\n');
            rl.close();
            printHash(pw);
            process.exit(0);
        } else if (ch === '\u0003') {
            process.stdin.setRawMode(false);
            process.stdout.write('\nCancelled.\n');
            process.exit(130);
        } else if (ch === '\u007f' || ch === '\b') {
            pw = pw.slice(0, -1);
        } else {
            pw += ch;
        }
    });
} else {
    let input = '';
    rl.on('line', (line) => {
        if (!input) input = line;
    });
    rl.on('close', () => {
        printHash(input);
    });
}
