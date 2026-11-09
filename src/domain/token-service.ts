import { createPrivateKey, createPublicKey, type JsonWebKey, type KeyObject } from 'node:crypto';
import { SignJWT, calculateJwkThumbprint, createLocalJWKSet, errors, jwtVerify, type JWK } from 'jose';
import { ProblemError } from './errors.js';

export const ROLES = ['homeowner', 'contractor'] as const;
export type Role = (typeof ROLES)[number];

export interface Caller {
  id: string;
  role: Role;
}

export interface TokenSettings {
  privateKeyPem: string;
  /** Public key of the previous signing key, still accepted during a rotation. */
  retiredPublicKeyPem?: string;
  issuer: string;
  audience: string;
}

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const ALGORITHM = 'RS256';

async function toPublicJwk(publicKey: KeyObject): Promise<JWK> {
  const jwk = publicKey.export({ format: 'jwk' }) as JsonWebKey as JWK;
  return { ...jwk, kid: await calculateJwkThumbprint(jwk), alg: ALGORITHM, use: 'sig' };
}

export class TokenService {
  private readonly verificationKeys: ReturnType<typeof createLocalJWKSet>;

  private constructor(
    private readonly privateKey: KeyObject,
    private readonly kid: string,
    private readonly issuer: string,
    private readonly audience: string,
    readonly jwks: { keys: JWK[] },
  ) {
    this.verificationKeys = createLocalJWKSet(jwks);
  }

  static async create(settings: TokenSettings): Promise<TokenService> {
    const privateKey = createPrivateKey(settings.privateKeyPem);
    const current = await toPublicJwk(createPublicKey(privateKey));
    const keys = [current];
    if (settings.retiredPublicKeyPem) {
      keys.push(await toPublicJwk(createPublicKey(settings.retiredPublicKeyPem)));
    }
    return new TokenService(privateKey, current.kid!, settings.issuer, settings.audience, { keys });
  }

  issueAccessToken(caller: Caller): Promise<string> {
    return new SignJWT({ role: caller.role })
      .setProtectedHeader({ alg: ALGORITHM, kid: this.kid, typ: 'JWT' })
      .setSubject(caller.id)
      .setIssuer(this.issuer)
      .setAudience(this.audience)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.privateKey);
  }

  /** A token must never choose how it is verified, so the algorithm is pinned here. */
  async verifyAccessToken(token: string): Promise<Caller> {
    try {
      const { payload } = await jwtVerify(token, this.verificationKeys, {
        algorithms: [ALGORITHM],
        issuer: this.issuer,
        audience: this.audience,
        requiredClaims: ['sub', 'exp', 'iss', 'aud'],
      });
      const role = payload.role as Role;
      if (!payload.sub || !ROLES.includes(role)) {
        throw new errors.JWTInvalid('token has invalid claims');
      }
      return { id: payload.sub, role };
    } catch (error) {
      if (error instanceof errors.JOSEError) {
        throw new ProblemError(401, 'invalid_token', 'Access token is missing or invalid');
      }
      throw error;
    }
  }
}
