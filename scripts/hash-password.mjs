import { randomBytes, scryptSync } from 'node:crypto';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

async function main() {
  let password = process.argv[2];
  if (!password) {
    const rl = readline.createInterface({ input, output });
    try {
      password = await rl.question('Password to hash: ');
    } finally {
      rl.close();
    }
  }

  if (!password) {
    console.error('Error: password cannot be empty.');
    process.exit(1);
  }

  const salt = randomBytes(16).toString('hex');
  const hex = scryptSync(password, salt, 64).toString('hex');
  console.log(`${salt}:${hex}`);
}

await main();
