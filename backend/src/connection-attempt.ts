import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { SessionUser } from './auth.js';
import type { PrismaService } from './prisma.service.js';

export const connectionState = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const connectionCode = z.string().min(1).max(4096);
const attemptSchema = z.object({ hash: z.string(), verifier: z.string(), until: z.number(), sessionVersion: z.number(), used: z.boolean() });
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const key = (tenantId: string, identity: string) => ({ tenantId, type: 'connection-attempt', identity });

export async function beginConnection(db: PrismaService, user: SessionUser, connection: string, intent = connection) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const data = { hash: digest(`${intent}:${state}`), verifier, until: Date.now() + 10 * 60_000, sessionVersion: user.sessionVersion, used: false };
  const where = key(user.tenantId, connection);
  await db.crmRecord.upsert({ where: { tenantId_type_identity: where }, create: { ...where, title: 'Integration authorization', ownerId: user.id, data }, update: { ownerId: user.id, data } });
  return { state, challenge: digest(verifier) };
}

export async function claimConnection(db: PrismaService, user: SessionUser, connection: string, state: string, intent = connection) {
  const where = { ...key(user.tenantId, connection), ownerId: user.id };
  const row = await db.crmRecord.findFirst({ where, select: { id: true, data: true, updatedAt: true } });
  const attempt = attemptSchema.safeParse(row?.data).data;
  if (!row || !attempt || attempt.used || attempt.until <= Date.now() || attempt.hash !== digest(`${intent}:${state}`) || attempt.sessionVersion !== user.sessionVersion) {
    throw new BadRequestException('This authorization expired or was already used. Start a new connection.');
  }
  const claim = await db.crmRecord.updateMany({ where: { ...where, id: row.id, updatedAt: row.updatedAt, data: { path: ['used'], equals: false } }, data: { data: { ...attempt, used: true } } });
  if (!claim.count) throw new ConflictException('The connection attempt changed. Start again.');
  return {
    verifier: attempt.verifier,
    consume: async (tx: Prisma.TransactionClient) => {
      const result = await tx.crmRecord.deleteMany({ where: { ...where, id: row.id, data: { path: ['hash'], equals: attempt.hash } } });
      if (!result.count) throw new ConflictException('The connection attempt was replaced. Start again.');
    },
  };
}

export function cancelConnections(tx: Prisma.TransactionClient, tenantId: string, names: string[]) {
  return tx.crmRecord.deleteMany({ where: { tenantId, type: 'connection-attempt', identity: { in: names } } });
}

export function frontendRedirect(explicit: string | undefined, path: string) {
  const firstOrigin = (process.env.FRONTEND_URL || 'http://localhost:5173').split(',')[0].trim();
  const url = URL.parse(explicit || firstOrigin);
  if (!url || url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) return '';
  return explicit ? url.href : new URL(path, url.origin).href;
}
