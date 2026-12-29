import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const REQUIRED_FILES = [
  'public/index.html',
  'public/styles.css',
  'public/app.js',
  'public/favicon.svg',
  'netlify.toml',
  '.env.example',
  'netlify/functions/cleanup.mjs',
];

for (const relPath of REQUIRED_FILES) {
  if (!existsSync(path.resolve(relPath))) {
    console.error(`Missing required file: ${relPath}`);
    process.exit(1);
  }
}

function collectMjsFiles(dir) {
  const files = [];
  if (!existsSync(dir)) {
    return files;
  }
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...collectMjsFiles(full));
    } else if (entry.endsWith('.mjs') || entry.endsWith('.js')) {
      files.push(full);
    }
  }
  return files;
}

const filesToCheck = [
  ...collectMjsFiles('netlify/functions'),
  ...collectMjsFiles('public'),
  ...collectMjsFiles('scripts'),
  ...collectMjsFiles('tests'),
];

for (const file of filesToCheck) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

console.log(`Verified ${REQUIRED_FILES.length} required files and syntax-checked ${filesToCheck.length} scripts.`);
