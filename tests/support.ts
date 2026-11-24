import { generateKeyPairSync } from 'node:crypto';
import { TokenService } from '../src/domain/token-service.js';

export const ISSUER = 'test-issuer';
export const AUDIENCE = 'test-audience';

export function generateKeys() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
}

export const testKeys = generateKeys();

export const createTestTokens = () =>
  TokenService.create({ privateKeyPem: testKeys.privateKey, issuer: ISSUER, audience: AUDIENCE });

/** For tests about something else: every request is allowed. */
export const noRateLimit = { take: async () => ({ allowed: true as const }) };
