/**
 * Create a login, or change the role and password of an existing one.
 *
 *   node scripts/create-account.js --role admin --email someone@example.com --name "Some One"
 *
 * Uses MONGO_URI from .env (or the environment). The password is typed at a
 * hidden prompt, so it never ends up in the code, shell history or logs.
 */
require('reflect-metadata');
require('ts-node').register({ transpileOnly: true, cwd: require('path').join(__dirname, '..') });

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { Writable } = require('stream');
const { parseArgs } = require('util');
const mongoose = require('mongoose');
const { UserSchema } = require('../src/modules/auth/schemas/user.schema');
const { RoleType } = require('../src/common/enums/role.enum');
const { fixWindowsLoopbackDns } = require('../src/common/utils/dns.util');

const ROLES = { admin: RoleType.ADMIN, user: RoleType.USER };
const MIN_PASSWORD = 8;

function readMongoUri() {
  let uri = process.env.MONGO_URI;
  if (!uri) {
    const env = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
    uri = env.match(/^MONGO_URI=(.*)$/m)?.[1];
  }
  // Tolerate quotes and a doubled "MONGO_URI=MONGO_URI=..." line.
  uri = (uri || '').trim().replace(/^MONGO_URI=/, '').replace(/^["']|["']$/g, '');
  if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
    throw new Error('MONGO_URI is missing or invalid in .env');
  }
  return uri;
}

function createPrompt() {
  let hidden = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const rl = readline.createInterface({
    input: process.stdin,
    output,
    terminal: Boolean(process.stdin.isTTY),
    historySize: 0,
  });
  const lines = [];
  const waiting = [];
  let closed = false;
  rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
  rl.on('close', () => {
    closed = true;
    waiting.splice(0).forEach((resolve) => resolve(null));
  });

  return {
    async ask(question, { secret = false } = {}) {
      process.stdout.write(question);
      hidden = secret;
      const line = lines.length
        ? lines.shift()
        : closed
          ? null
          : await new Promise((resolve) => waiting.push(resolve));
      hidden = false;
      if (secret) process.stdout.write('\n');
      if (line === null) throw new Error('Cancelled. Nothing was saved.');
      return line;
    },
    close: () => rl.close(),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      role: { type: 'string' },
      email: { type: 'string' },
      name: { type: 'string' },
    },
  });
  const role = ROLES[(values.role || '').toLowerCase()];
  const email = (values.email || '').trim().toLowerCase();
  if (!role) throw new Error('Use --role admin or --role user');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Use --email with a valid address');

  const prompt = createPrompt();
  try {
    fixWindowsLoopbackDns();
    await mongoose.connect(readMongoUri(), {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 15000,
    });
    const { host, name: database } = mongoose.connection;
    console.log(`\nDatabase : ${database} on ${host}`);
    console.log(`Account  : ${email}`);
    console.log(`Role     : ${role}`);

    const User = mongoose.model('User', UserSchema);
    console.log(`Users now: ${await User.countDocuments()}`);
    let user = await User.findOne({ email });
    if (user) {
      console.log(`\nThis email already has an account (role ${user.role}, status ${user.status}).`);
      const answer = await prompt.ask(`Change it to ${role} and set a new password? Type yes: `);
      if (answer.trim().toLowerCase() !== 'yes') throw new Error('Cancelled. Nothing was saved.');
    } else {
      user = new User({ email, name: (values.name || '').trim() || email.split('@')[0] });
    }

    const password = await prompt.ask(`\nPassword (at least ${MIN_PASSWORD} characters, not shown): `, { secret: true });
    if (password.length < MIN_PASSWORD) throw new Error(`Password is shorter than ${MIN_PASSWORD} characters. Nothing was saved.`);
    const repeat = await prompt.ask('Type it again: ', { secret: true });
    if (password !== repeat) throw new Error('Passwords do not match. Nothing was saved.');

    user.role = role;
    user.password = password; // hashed by the schema's pre-save hook
    user.status = 'Active';
    user.isVerified = true;
    user.isClosed = false;
    user.refreshToken = null; // signs out older sessions once their access token expires
    await user.save();
    console.log(`\nDone. ${email} can now log in as ${role}.`);
  } finally {
    prompt.close();
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
});
