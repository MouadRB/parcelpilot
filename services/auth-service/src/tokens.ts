import crypto from 'node:crypto';
import { AuthUser, Database, logger, signAccessToken, unauthorized } from '@ecom/common';

/**
 * Access tokens: short-lived signed JWTs (validated by the gateway).
 * Refresh tokens: long-lived opaque random strings, stored hashed, rotated on
 * every use. Re-using a rotated token revokes the whole token family (theft detection).
 */
interface RefreshTokenRow {
  id: string;
  user_id: string;
  expires_at: Date;
  revoked_at: Date | null;
}

export interface TokenPair {
  tokenType: 'Bearer';
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresIn: number;
}

const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export class TokenService {
  constructor(
    private readonly db: Database,
    private readonly accessTtlSeconds: number,
    private readonly refreshTtlSeconds: number,
  ) {}

  async issue(user: AuthUser): Promise<TokenPair> {
    const refreshToken = crypto.randomBytes(48).toString('base64url');
    await this.db.query(
      'refresh_tokens.insert',
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + make_interval(secs => $4))`,
      [crypto.randomUUID(), user.id, hash(refreshToken), this.refreshTtlSeconds],
    );
    return {
      tokenType: 'Bearer',
      accessToken: signAccessToken(user, this.accessTtlSeconds),
      expiresIn: this.accessTtlSeconds,
      refreshToken,
      refreshExpiresIn: this.refreshTtlSeconds,
    };
  }

  /** Validates and rotates a refresh token; returns the owning user id. */
  async rotate(refreshToken: string): Promise<{ userId: string; newToken: string }> {
    const outcome = await this.db.transaction(async (client) => {
      const { rows } = await this.db.query<RefreshTokenRow>(
        'refresh_tokens.find',
        'SELECT id, user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE',
        [hash(refreshToken)],
        client,
      );
      const row = rows[0];
      if (!row) return { error: 'Invalid refresh token' } as const;

      if (row.revoked_at) {
        // committed (not rolled back): the whole token family is revoked
        await this.db.query(
          'refresh_tokens.revoke_family',
          'UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
          [row.user_id],
          client,
        );
        logger.warn('auth.refresh_token.reuse_detected', 'Revoked refresh token reused: all sessions revoked', {
          userId: row.user_id,
        });
        return { error: 'Refresh token has been revoked' } as const;
      }
      if (row.expires_at.getTime() <= Date.now()) return { error: 'Refresh token has expired' } as const;

      const newToken = crypto.randomBytes(48).toString('base64url');
      const newId = crypto.randomUUID();
      await this.db.query(
        'refresh_tokens.insert',
        `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, now() + make_interval(secs => $4))`,
        [newId, row.user_id, hash(newToken), this.refreshTtlSeconds],
        client,
      );
      await this.db.query(
        'refresh_tokens.rotate',
        'UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1',
        [row.id, newId],
        client,
      );
      return { userId: row.user_id, newToken } as const;
    });
    if ('error' in outcome) throw unauthorized(outcome.error);
    return outcome;
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.db.query(
      'refresh_tokens.revoke',
      'UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
      [hash(refreshToken)],
    );
  }

  accessTokenFor(user: AuthUser): string {
    return signAccessToken(user, this.accessTtlSeconds);
  }

  get accessTtl(): number {
    return this.accessTtlSeconds;
  }

  get refreshTtl(): number {
    return this.refreshTtlSeconds;
  }
}
