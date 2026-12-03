import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, ForbiddenException, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { hash, verify } from 'argon2';
import { PrismaService } from './prisma.service.js';
import { readSignInPolicy, requiresAuthenticator } from './sign-in-policy.js';

export type SessionUser = { id: string; tenantId: string; name: string; email: string; role: string; branch: string; department: string; company: string; sessionVersion: number; mfaEnabled: boolean; mfaManaged?: boolean; mfaSetupRequired?: boolean; accessRestrictions?: string[] };
const mfaSetupAccess = 'auth:mfa-setup';
export const AllowMfaSetup = () => SetMetadata(mfaSetupAccess, true);
const secret = () => process.env.AUTH_SECRET || '';
const scryptAsync = promisify(scrypt);
const dummyHash = hash(randomBytes(32));
export const hashPassword = (password: string) => hash(password);
export async function verifyPassword(password: string, encoded?: string) {
  if (!encoded || encoded.startsWith('$argon2')) return verify(encoded ?? await dummyHash, password);
  const [salt, hash] = encoded.split(':');
  if (!salt || !hash) return false;
  const actual = await scryptAsync(password, salt, 64) as Buffer;
  const expected = Buffer.from(hash, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
export function issueToken(user: SessionUser) {
  if (secret().length < 32) throw new Error('Set AUTH_SECRET to a random value of at least 32 characters.');
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = enc({ alg: 'HS256', typ: 'JWT' });
  const payload = enc({ ...user, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 12 });
  const value = `${header}.${payload}`;
  return `${value}.${createHmac('sha256', secret()).update(value).digest('base64url')}`;
}
export function readToken(token: string): SessionUser {
  const parts = token.split('.');
  if (parts.length !== 3 || secret().length < 32) throw new UnauthorizedException();
  const expected = createHmac('sha256', secret()).update(`${parts[0]}.${parts[1]}`).digest();
  const received = Buffer.from(parts[2], 'base64url');
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw new UnauthorizedException();
  let payload: SessionUser & { exp: number };
  try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString()); } catch { throw new UnauthorizedException(); }
  if (!payload.exp || payload.exp < Date.now() / 1000) throw new UnauthorizedException('Session expired');
  return payload;
}
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly db: PrismaService, private readonly reflector: Reflector) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{ headers: { authorization?: string }; user?: SessionUser }>();
    const value = request.headers.authorization;
    if (!value?.startsWith('Bearer ')) throw new UnauthorizedException();
    const session = readToken(value.slice(7));
    request.user = await this.loadUser(session);
    if (request.user.mfaSetupRequired && this.reflector.get<boolean>(mfaSetupAccess, context.getHandler()) !== true) {
      throw new ForbiddenException('Set up your authenticator before opening the workspace');
    }
    return true;
  }

  async loadUser(session: Pick<SessionUser, 'id' | 'tenantId' | 'sessionVersion'>): Promise<SessionUser> {
    const user = await this.db.user.findFirst({ where: { id: session.id, tenantId: session.tenantId, isActive: true, sessionVersion: session.sessionVersion ?? 0 }, include: { tenant: true } });
    if (!user) throw new UnauthorizedException();
    const policy = await readSignInPolicy(this.db, user.tenantId);
    const mfaManaged = requiresAuthenticator(policy.mfa, user.role);
    return { id: user.id, tenantId: user.tenantId, name: user.name, email: user.email, role: user.role, branch: user.branch, department: user.department, company: user.tenant.name, sessionVersion: user.sessionVersion, mfaEnabled: !!user.mfaSecret, mfaManaged, mfaSetupRequired: mfaManaged && !user.mfaSecret, accessRestrictions: user.accessRestrictions };
  }
}
@Injectable()
export class StaffGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{ user?: SessionUser }>();
    if (!request.user || request.user.role === 'PARTNER') throw new ForbiddenException('Staff account required');
    return true;
  }
}
export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext) =>
  ctx.switchToHttp().getRequest<{ user: SessionUser }>().user,
);
