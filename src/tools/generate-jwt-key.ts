import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const file = process.env.JWT_PRIVATE_KEY_FILE;
if (!file) {
  throw new Error('JWT_PRIVATE_KEY_FILE is required');
}

if (existsSync(file)) {
  console.log('JWT signing key already exists');
} else {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, privateKey, { mode: 0o600, flag: 'wx' });
  console.log('JWT signing key generated');
}
