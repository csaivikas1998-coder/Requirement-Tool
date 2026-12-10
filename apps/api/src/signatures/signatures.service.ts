import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { SignableEntityType, SignatureView } from '@rm/domain';
import { DATABASE, type Database, type Tx } from '../db/database';
import { ReauthService } from '../auth/reauth.service';
import { AuditService } from '../audit/audit.service';

export interface SignInput {
  projectId: string;
  userId: string;
  meaning: string;
  entityType: SignableEntityType;
  entityId: string;
  /** Content/snapshot hash of the exact thing being signed, binding the signature to it. */
  entityHash: string;
  reauthToken: string;
  comment?: string;
}

@Injectable()
export class SignaturesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly reauth: ReauthService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Create one Electronic Signature inside the caller's transaction: signer
   * identity, UTC timestamp, meaning, and a cryptographic binding to the exact
   * version/baseline/set/package signed. Consumes the re-auth token first, so an
   * expired or already-used token fails the whole transaction.
   */
  async sign(trx: Tx, input: SignInput): Promise<string> {
    await this.reauth.consume(trx, input.userId, input.reauthToken);
    const id = randomUUID();
    const signedAt = new Date();
    await trx
      .insertInto('signatures')
      .values({
        id,
        project_id: input.projectId,
        user_id: input.userId,
        meaning: input.meaning,
        entity_type: input.entityType,
        entity_id: input.entityId,
        entity_hash: input.entityHash,
        signed_at: signedAt,
        reauth_method: 'token_reauth',
        comment: input.comment ?? null,
      })
      .execute();
    await this.audit.append(trx, {
      projectId: input.projectId,
      actorId: input.userId,
      action: 'signature.created',
      entityType: 'signature',
      entityId: id,
      after: { meaning: input.meaning, entityType: input.entityType, entityId: input.entityId, entityHash: input.entityHash, signedAt: signedAt.toISOString() },
    });
    return id;
  }

  private view(r: {
    id: string;
    meaning: string;
    entity_type: string;
    entity_id: string;
    entity_hash: string;
    signed_at: Date;
    reauth_method: string;
    comment: string | null;
    user_id: string;
    username: string;
    display_name: string | null;
    email: string | null;
  }): SignatureView {
    return {
      id: r.id,
      meaning: r.meaning,
      entityType: r.entity_type as SignableEntityType,
      entityId: r.entity_id,
      entityHash: r.entity_hash,
      signedAt: r.signed_at.toISOString(),
      signer: { id: r.user_id, username: r.username, displayName: r.display_name, email: r.email },
      reauthMethod: r.reauth_method,
      comment: r.comment,
    };
  }

  async forEntity(projectId: string, entityType: SignableEntityType, entityId: string): Promise<SignatureView[]> {
    const rows = await this.db
      .selectFrom('signatures as s')
      .innerJoin('users as u', 'u.id', 's.user_id')
      .selectAll('s')
      .select(['u.username', 'u.display_name', 'u.email'])
      .where('s.project_id', '=', projectId)
      .where('s.entity_type', '=', entityType)
      .where('s.entity_id', '=', entityId)
      .orderBy('s.signed_at', 'desc')
      .execute();
    return rows.map((r) => this.view(r));
  }
}
