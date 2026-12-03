import { BadRequestException } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const invitationProof = z.object({ token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/) });
export const invitationAcceptance = invitationProof.extend({ password: z.string().min(12).max(256) });
export const newInvitationToken = () => randomBytes(32).toString('base64url');
export const invitationDigest = (input: string) => createHash('sha256').update(input).digest('hex');
export const invitationExpiry = () => new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
export function matchesInvitation(digest: string, token: string) {
  return /^[a-f0-9]{64}$/.test(digest) && timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(invitationDigest(token), 'hex'));
}

export function invitationUrl(path: '/activate-partner' | '/activate-account' | '/customer-portal', id: string, token: string) {
  const configured = (process.env.FRONTEND_URL || 'http://localhost:5173').split(',')[0].trim();
  const origin = URL.parse(configured);
  if (!origin || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname)))) {
    throw new BadRequestException('Set the public HTTPS CRM URL before issuing invitations');
  }
  return new URL(`${path}#${id}.${token}`, origin.origin).href;
}
