#!/usr/bin/env node
// Creates the first Super Admin (or any extra Super Admin) directly in the database.
// The password is typed at a hidden prompt; nothing is stored in code, env files or Git.
//
//   DATABASE_URL="postgresql://...neon.tech/neondb?sslmode=require" npm run user:create-super-admin
//
// Without DATABASE_URL it writes to the local embedded database (.local-pgdata).
require('dotenv').config({ quiet: true });
const readline = require('readline');
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');

const MIN_PASSWORD_LENGTH = 8;

function ask(rl, question, { hidden = false } = {}) {
    return new Promise((resolve) => {
        if (!hidden) {
            rl.question(question, (answer) => resolve(answer.trim()));
            return;
        }
        const writer = rl._writeToOutput;
        rl._writeToOutput = () => {};
        process.stdout.write(question);
        rl.question('', (answer) => {
            rl._writeToOutput = writer;
            process.stdout.write('\n');
            resolve(answer);
        });
    });
}

async function main() {
    if (!process.stdin.isTTY) {
        throw new Error('Run this script in an interactive terminal so the password can be entered privately.');
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    try {
        const username = (await ask(rl, 'Username [superadmin]: ')) || 'superadmin';
        const fullName = (await ask(rl, 'Full name [Super Admin]: ')) || 'Super Admin';
        const email = await ask(rl, 'Email (optional): ');
        const password = await ask(rl, 'Password: ', { hidden: true });
        const confirm = await ask(rl, 'Repeat password: ', { hidden: true });
        if (password.length < MIN_PASSWORD_LENGTH) {
            throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        }
        if (password !== confirm) {
            throw new Error('The two passwords do not match.');
        }
        rl.close();

        const hash = await bcrypt.hash(password, 10);
        const result = await db.query(
            `INSERT INTO users (username, full_name, email, password_hash, role)
             VALUES ($1, $2, $3, $4, 'super_admin')
             ON CONFLICT (username) DO NOTHING
             RETURNING user_id, username`,
            [username, fullName, email || '', hash]
        );
        if (result.rows.length === 0) {
            throw new Error(`The username "${username}" already exists. Choose another username.`);
        }
        console.log(`Super Admin "${result.rows[0].username}" created (id ${result.rows[0].user_id}).`);
    } finally {
        rl.close();
        await db.closeDb();
    }
}

main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
});
