import { Injectable } from '@nestjs/common';
import type { Passkey as Row } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { PasskeyRepository } from '../application/ports/passkey.repository';
import type { ChallengePurpose, Passkey, WebauthnChallenge } from '../domain/passkey';

const toDomain = (r: Row): Passkey => ({
  id: r.id,
  userId: r.userId,
  credentialId: r.credentialId,
  publicKey: new Uint8Array(r.publicKey),
  counter: Number(r.counter),
  transports: r.transports,
  deviceType: r.deviceType,
  backedUp: r.backedUp,
  name: r.name,
  createdAt: r.createdAt,
  lastUsedAt: r.lastUsedAt,
});

@Injectable()
export class PrismaPasskeyRepository implements PasskeyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(p: Passkey): Promise<void> {
    await this.prisma.db.passkey.create({
      data: {
        id: p.id,
        userId: p.userId,
        credentialId: p.credentialId,
        publicKey: Buffer.from(p.publicKey),
        counter: BigInt(p.counter),
        transports: [...p.transports],
        deviceType: p.deviceType,
        backedUp: p.backedUp,
        name: p.name,
        createdAt: p.createdAt,
      },
      select: { id: true },
    });
  }

  async listByUser(userId: string): Promise<Passkey[]> {
    return (await this.prisma.db.passkey.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } })).map(toDomain);
  }

  async findByCredentialId(credentialId: string): Promise<Passkey | null> {
    const row = await this.prisma.db.passkey.findUnique({ where: { credentialId } });
    return row ? toDomain(row) : null;
  }

  async recordUse(id: string, counter: number, at: Date): Promise<void> {
    await this.prisma.db.passkey.update({ where: { id }, data: { counter: BigInt(counter), lastUsedAt: at }, select: { id: true } });
  }

  async delete(userId: string, id: string): Promise<boolean> {
    return (await this.prisma.db.passkey.deleteMany({ where: { id, userId } })).count === 1;
  }

  async saveChallenge(c: WebauthnChallenge): Promise<void> {
    // Expired challenges of abandoned ceremonies are swept on every new one.
    await this.prisma.db.webauthnChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await this.prisma.db.webauthnChallenge.create({ data: { ...c }, select: { id: true } });
  }

  async consumeChallenge(id: string, purpose: ChallengePurpose, now: Date): Promise<WebauthnChallenge | null> {
    // DELETE … RETURNING: two concurrent verifications of one challenge cannot both get it.
    const rows = await this.prisma.db.$queryRaw<{ id: string; purpose: string; challenge: string; user_id: string | null; expires_at: Date }[]>`
      DELETE FROM webauthn_challenges WHERE id = ${id}::uuid RETURNING id, purpose, challenge, user_id, expires_at`;
    const row = rows[0];
    if (!row || row.purpose !== purpose || row.expires_at <= now) return null;
    return { id: row.id, purpose, challenge: row.challenge, userId: row.user_id, expiresAt: row.expires_at };
  }
}
