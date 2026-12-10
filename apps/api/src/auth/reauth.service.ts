import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database, type Tx } from '../db/database';
import { sha256 } from '../common/hash';
import { forbidden } from '../common/errors';

const TTL_MS = 5 * 60_000;

/**
 * Section 4.3's "re-authentication (or signed token challenge)" step before an
 * Electronic Signature. `issue` is called right after the normal AuthGuard has
 * already verified the caller's bearer token is currently valid (the signed
 * token challenge); it mints a short-lived, single-use, user-bound nonce that
 * the caller must present again, immediately, to actually sign something.
 */
@Injectable()
export class ReauthService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async issue(userId: string): Promise<{ token: string; expiresAt: string }> {
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + TTL_MS);
    await this.db.insertInto('reauth_challenges').values({ user_id: userId, token_hash: sha256(token), expires_at: expiresAt }).execute();
    return { token, expiresAt: expiresAt.toISOString() };
  }

  /** Consume a token inside the caller's transaction: single-use, 5 minutes, this user only. */
  async consume(trx: Tx, userId: string, token: string): Promise<void> {
    const row = await trx
      .selectFrom('reauth_challenges')
      .select(['id', 'user_id', 'expires_at', 'used_at'])
      .where('token_hash', '=', sha256(token))
      .forUpdate()
      .executeTakeFirst();
    if (!row || row.user_id !== userId || row.used_at || row.expires_at.getTime() < Date.now()) {
      throw forbidden('re-authentication required: call POST /auth/reauth and sign within 5 minutes');
    }
    await trx.updateTable('reauth_challenges').set({ used_at: new Date() }).where('id', '=', row.id).execute();
  }
}
