import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, Injectable, NotFoundException, Param, Patch, Post, Query, ServiceUnavailableException, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Prisma, VaultLink } from '@prisma/client';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, hashPassword, verifyPassword, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { recordScope } from './records.service.js';
import { WorkspaceEvents } from './workspace-events.js';
import { IntegrationConfig, storageProfile, type RuntimeConfig } from './integration-config.js';
import { deliverEmail } from './email-delivery.js';
import { requireArea } from './access-policy.js';

const maxSize = 15 * 1024 * 1024;
export const documentUpload = FileInterceptor('file', { limits: { fileSize: maxSize, files: 1, fields: 5, fieldSize: 1024 } });
export type Upload = { originalname: string; buffer: Buffer; size: number };
type StoreInput = {
  tenantId: string; studentId?: string | null; applicationId?: string; category: string; documentId?: string; actorId?: string; linkId?: string;
  portal?: { leadId: string; prepare: (tx: Prisma.TransactionClient) => Promise<{ studentId?: string; documentId?: string }> };
};
const versionInfo = { id: true, name: true, contentType: true, bytes: true, createdAt: true } as const;
const versions = { select: versionInfo, orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }] };
const metadata = z.object({ name: z.string().trim().min(1).max(160), category: z.string().trim().min(1).max(100), status: z.enum(['Pending review', 'Verified', 'Rejected']), expiresAt: z.union([z.iso.date(), z.literal('')]), notes: z.string().max(12000) }).partial();
const linkInput = z.object({ studentId: z.string().min(1), applicationId: z.string().min(1).optional(), documentId: z.string().min(1).optional(), permission: z.enum(['upload', 'view', 'download']), hours: z.number().int().min(1).max(720), password: z.string().min(8).max(100).optional(), recipientEmail: z.email().max(254).optional() });
const linkMetadata = { id: true, studentId: true, applicationId: true, documentId: true, studentFolderOnly: true, permission: true, expiresAt: true, revokedAt: true, createdAt: true } as const;
const commentInput = z.object({ body: z.string().trim().min(1).max(4000) });
const credentials = z.object({ password: z.string().max(100).optional(), access: z.string().max(120).optional() });
const verification = credentials.extend({ code: z.string().regex(/^\d{6}$/) });
const otpLifetime = 10 * 60_000;
const accessLifetime = 30 * 60_000;
const typeOf = (file: Upload) => {
  const header = file.buffer.subarray(0, 12);
  if (header.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (header.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (header.subarray(0, 4).toString() === 'RIFF' && header.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  throw new BadRequestException('Choose a PDF, PNG, JPEG, or WebP file');
};
const safeName = (value: string) => value.replace(/[\x00-\x1f\x7f\\/]/g, '_').trim().slice(0, 160) || 'Document';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const otpSignature = (value: string) => {
  const secret = process.env.AUTH_SECRET || '';
  if (secret.length < 32) throw new ServiceUnavailableException('Secure link verification is unavailable');
  return createHmac('sha256', secret).update('vault-link:').update(value).digest('hex');
};
const matches = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

@Injectable()
export class VaultService {
  private readonly bucket = process.env.S3_BUCKET;
  private readonly s3 = this.bucket ? new S3Client({ region: process.env.S3_REGION || 'ap-south-1', endpoint: process.env.S3_ENDPOINT || undefined, forcePathStyle: Boolean(process.env.S3_ENDPOINT) }) : undefined;
  private readonly r2Bucket = process.env.R2_BUCKET?.trim();
  private readonly r2 = this.createR2Client(process.env);

  constructor(private readonly db: PrismaService, private readonly events: WorkspaceEvents, private readonly integrations?: IntegrationConfig) {}

  private createR2Client(config: RuntimeConfig) {
    const { R2_ACCOUNT_ID: accountId, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_JURISDICTION: jurisdiction } = config;
    if (!config.R2_BUCKET || !accountId || !/^[a-f0-9]{32}$/i.test(accountId) || !accessKeyId || !secretAccessKey) return;
    if (jurisdiction && !['eu', 'fedramp'].includes(jurisdiction)) return;
    const host = [accountId, jurisdiction, 'r2.cloudflarestorage.com'].filter(Boolean).join('.');
    return new S3Client({
      region: 'auto',
      endpoint: `https://${host}`,
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  storageMode() {
    if (this.r2Bucket) return this.r2 ? 'r2' : 'r2-incomplete';
    return this.s3 ? 's3' : 'postgres';
  }

  async workspaceStorageMode(tenantId: string) {
    return await this.integrations?.storedBucket(tenantId) ? 'r2' : this.storageMode();
  }

  private key() {
    const secret = process.env.DOCUMENT_ENCRYPTION_KEY || '';
    if (!/^[a-f0-9]{64}$/i.test(secret)) throw new ServiceUnavailableException('Document storage needs a 32-byte DOCUMENT_ENCRYPTION_KEY');
    return Buffer.from(secret, 'hex');
  }

  async ensureStudent(user: SessionUser, id: string) {
    requireArea(user, 'documents');
    if (!await this.db.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'student' }] }, select: { id: true } })) throw new NotFoundException('Student not found');
  }

  async ensureApplication(user: SessionUser, studentId: string, id: string) {
    const application = await this.db.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'applications', data: { path: ['studentId'], equals: studentId } }] }, select: { id: true } });
    if (!application) throw new NotFoundException('Application not found in this student folder');
  }

  async list(user: SessionUser, studentId?: string) {
    requireArea(user, 'documents');
    const scope = recordScope(user);
    const [students, applications] = await Promise.all([
      this.db.crmRecord.findMany({ where: { id: studentId, AND: [scope, { type: 'student' }] }, select: { id: true } }),
      this.db.crmRecord.findMany({ where: { AND: [scope, { type: 'applications' }, ...(studentId ? [{ data: { path: ['studentId'], equals: studentId } }] : [])] }, select: { id: true, data: true } }),
    ]);
    const documents = await this.db.vaultDocument.findMany({
      where: { tenantId: user.tenantId, studentId: { in: students.map(student => student.id) }, deletedAt: null, OR: [{ applicationId: null }, { applicationId: { in: applications.map(item => item.id) } }] },
      include: { versions }, orderBy: { updatedAt: 'desc' },
    });
    const applicationStudents = new Map(applications.map(item => [item.id, (item.data as Prisma.JsonObject).studentId]));
    return documents.filter(doc => !doc.applicationId || applicationStudents.get(doc.applicationId) === doc.studentId);
  }

  async document(user: SessionUser, id: string) {
    requireArea(user, 'documents');
    const document = await this.db.vaultDocument.findFirst({ where: { id, tenantId: user.tenantId, deletedAt: null } });
    if (!document) throw new NotFoundException('Document not found');
    if (document.studentId) {
      await this.ensureStudent(user, document.studentId);
      if (document.applicationId) await this.ensureApplication(user, document.studentId, document.applicationId);
    } else if (!await this.db.crmRecord.findFirst({ where: { id: document.leadId ?? '', AND: [recordScope(user), { type: 'leads' }] }, select: { id: true } })) {
      throw new NotFoundException('Document not found');
    }
    return document;
  }

  async leadDocuments(user: SessionUser, leadId: string) {
    requireArea(user, 'documents');
    const scope = recordScope(user);
    if (!await this.db.crmRecord.findFirst({ where: { id: leadId, AND: [scope, { type: 'leads' }] }, select: { id: true } })) throw new NotFoundException('Lead not found');
    const documents = await this.db.vaultDocument.findMany({
      where: { tenantId: user.tenantId, leadId, deletedAt: null, applicationId: null },
      select: { id: true, studentId: true, name: true, category: true, status: true, versions: { ...versions, take: 1 } },
      orderBy: { updatedAt: 'desc' },
    });
    const studentIds = [...new Set(documents.flatMap(doc => doc.studentId ? [doc.studentId] : []))];
    const students = new Set((await this.db.crmRecord.findMany({ where: { id: { in: studentIds }, AND: [scope, { type: 'student' }] }, select: { id: true } })).map(row => row.id));
    return documents.filter(doc => !doc.studentId || students.has(doc.studentId)).map(({ studentId: _student, ...document }) => document);
  }

  async store(input: StoreInput, file?: Upload) {
    if (!file?.size || file.size > maxSize) throw new BadRequestException('Upload one file up to 15 MB');
    const contentType = typeOf(file);
    const name = safeName(file.originalname);
    const workspace = await this.integrations?.storedBucket(input.tenantId);
    const client = workspace ? this.createR2Client(workspace) : this.r2 || this.s3;
    if (workspace ? !client : this.r2Bucket && !this.r2) throw new ServiceUnavailableException('Complete the Cloudflare R2 configuration before uploading');
    const bucket = workspace ? workspace.R2_BUCKET : this.r2 ? this.r2Bucket : this.bucket;
    const prefix = workspace ? `r2-workspace/${storageProfile(workspace)}/` : this.r2 ? 'r2/' : '';
    const storageKey = `${prefix}${input.tenantId}/${randomUUID()}`;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    cipher.setAAD(Buffer.from(storageKey));
    const encrypted = Buffer.concat([iv, cipher.update(file.buffer), cipher.final(), cipher.getAuthTag()]);
    let uploaded = false;
    try {
      if (client) {
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: storageKey, Body: encrypted, ContentType: 'application/octet-stream' }), { abortSignal: AbortSignal.timeout(60_000) });
        uploaded = true;
      }
      const saved = await this.db.$transaction(async tx => {
        const portal = await input.portal?.prepare(tx);
        const documentId = portal?.documentId ?? input.documentId;
        const studentId = portal?.studentId ?? input.studentId;
        const document = documentId
          ? await tx.vaultDocument.update({ where: { id: documentId, tenantId: input.tenantId, deletedAt: null, ...(portal ? { status: 'Rejected' } : {}) }, data: { status: 'Pending review', ...(portal ? { name } : {}) } })
          : await tx.vaultDocument.create({ data: { tenantId: input.tenantId, studentId, leadId: input.portal?.leadId, applicationId: input.applicationId, name, category: input.category } });
        const version = await tx.vaultVersion.create({ data: { documentId: document.id, name, contentType, bytes: file.size, storageKey, encrypted: client ? undefined : encrypted }, select: versionInfo });
        await tx.auditEvent.create({ data: { tenantId: input.tenantId, userId: input.actorId, action: input.linkId || input.portal ? 'external upload' : documentId ? 'replace' : 'upload', resource: 'document', resourceId: document.id } });
        if (input.linkId && studentId) {
          await tx.auditEvent.create({ data: { tenantId: input.tenantId, action: 'upload', resource: 'document-link', resourceId: input.linkId, targetId: document.id } });
          const student = await tx.crmRecord.findFirst({ where: { id: studentId, tenantId: input.tenantId, type: 'student' }, select: { branch: true, ownerId: true } });
          if (student) await tx.crmRecord.create({ data: { tenantId: input.tenantId, ...student, type: 'notification', title: 'Document uploaded', data: { detail: name, studentId, ...(input.applicationId ? { applicationId: input.applicationId } : {}), status: 'Unread' } } });
        }
        if (input.portal) {
          const lead = await tx.crmRecord.findFirst({ where: { id: input.portal.leadId, tenantId: input.tenantId, type: 'leads' }, select: { branch: true, ownerId: true } });
          if (lead?.ownerId) await tx.crmRecord.create({ data: { tenantId: input.tenantId, ...lead, type: 'notification', title: 'Document uploaded', data: { detail: name, leadId: input.portal.leadId, status: 'Unread' } } });
        }
        return { ...document, versions: [version] };
      });
      if (input.linkId || input.portal) this.events.changed(input.tenantId);
      return saved;
    } catch (error) {
      if (uploaded) await client?.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }), { abortSignal: AbortSignal.timeout(15_000) }).catch(() => undefined);
      throw error;
    } finally {
      if (workspace) client?.destroy();
    }
  }

  async read(document: { id: string; tenantId: string; name: string }, id: string, disposition: 'inline' | 'attachment', actorId?: string, linkId?: string) {
    const version = await this.db.vaultVersion.findFirst({ where: { id, documentId: document.id } });
    if (!version) throw new NotFoundException('Version not found');
    const plain = await this.decryptVersion(document.tenantId, version);
    const action = disposition === 'inline' ? 'view' : 'download';
    await this.db.$transaction([
      this.db.auditEvent.create({ data: { tenantId: document.tenantId, userId: actorId, action: linkId ? `external ${action}` : action, resource: 'document', resourceId: document.id } }),
      ...(linkId ? [this.db.auditEvent.create({ data: { tenantId: document.tenantId, action, resource: 'document-link', resourceId: linkId, targetId: document.id } })] : []),
    ]);
    const filename = encodeURIComponent(document.name.replace(/[!'()*]/g, '_'));
    return new StreamableFile(plain, { type: version.contentType, disposition: `${disposition}; filename*=UTF-8''${filename}`, length: plain.length });
  }

  async analysisFile(user: SessionUser, id: string) {
    const document = await this.document(user, id);
    const version = await this.db.vaultVersion.findFirst({ where: { documentId: id }, orderBy: versions.orderBy });
    if (!version) throw new NotFoundException('Document has no file to analyze');
    if (version.bytes > 8 * 1024 * 1024) throw new BadRequestException('AI document analysis supports files up to 8 MB');
    return { document, contentType: version.contentType, file: await this.decryptVersion(user.tenantId, version) };
  }

  private async decryptVersion(tenantId: string, version: { storageKey: string; encrypted: Uint8Array | null }) {
    const stored = version.encrypted ?? await this.getObject(version.storageKey, tenantId);
    if (!stored) throw new ServiceUnavailableException('The file is unavailable');
    const bytes = Buffer.from(stored);
    const decipher = createDecipheriv('aes-256-gcm', this.key(), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(version.storageKey));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  }

  private async getObject(key: string, tenantId: string) {
    const workspace = /^r2-workspace\/([a-f0-9]{24})\//.exec(key);
    if (workspace) {
      const config = await this.integrations?.storedBucket(tenantId, workspace[1]);
      const client = config && this.createR2Client(config);
      try {
        const result = await client?.send(new GetObjectCommand({ Bucket: config?.R2_BUCKET, Key: key }), { abortSignal: AbortSignal.timeout(60_000) });
        return await result?.Body?.transformToByteArray();
      } finally {
        client?.destroy();
      }
    }
    const r2 = key.startsWith('r2/');
    const client = r2 ? this.r2 : this.s3;
    return (await client?.send(new GetObjectCommand({ Bucket: r2 ? this.r2Bucket : this.bucket, Key: key })))?.Body?.transformToByteArray();
  }

  async change(user: SessionUser, id: string, input: z.infer<typeof metadata>, remove = false) {
    const current = await this.document(user, id);
    if (current.leadId && input.category !== undefined && input.category !== current.category) throw new BadRequestException('The category is linked to the portal request');
    if (user.role === 'CALLER' && (remove || input.status)) throw new ForbiddenException('Document verification and deletion require a manager');
    return this.db.$transaction(async tx => {
      const { expiresAt, ...changes } = input;
      const document = await tx.vaultDocument.update({ where: { id, tenantId: user.tenantId, deletedAt: null }, data: { ...changes, ...(expiresAt !== undefined ? { expiresAt: expiresAt ? new Date(expiresAt) : null } : {}), ...(remove ? { deletedAt: new Date() } : {}) }, include: { versions } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: remove ? 'delete' : 'update', resource: 'document', resourceId: id } });
      return document;
    });
  }

  async createLink(user: SessionUser, data: z.infer<typeof linkInput>) {
    await this.ensureStudent(user, data.studentId);
    let applicationId = data.applicationId;
    if (applicationId) await this.ensureApplication(user, data.studentId, applicationId);
    if (data.documentId) {
      const document = await this.document(user, data.documentId);
      if (document.studentId !== data.studentId || data.permission === 'upload' || (applicationId && document.applicationId !== applicationId)) throw new BadRequestException('Choose a document from this student for viewing or a folder for uploads');
      applicationId = document.applicationId ?? undefined;
    }
    const token = randomBytes(32).toString('base64url');
    const password = data.password ? await hashPassword(data.password) : undefined;
    return this.db.$transaction(async tx => {
      const link = await tx.vaultLink.create({
        data: { tenantId: user.tenantId, studentId: data.studentId, applicationId, documentId: data.documentId, studentFolderOnly: !applicationId && !data.documentId, permission: data.permission, tokenHash: digest(token), password, recipientEmail: data.recipientEmail?.toLowerCase(), expiresAt: new Date(Date.now() + data.hours * 3600000) },
        select: { ...linkMetadata, recipientEmail: true },
      });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: 'document-link', resourceId: link.id, action: 'create' } });
      const { recipientEmail, ...metadata } = link;
      return { ...metadata, emailVerification: Boolean(recipientEmail), token };
    });
  }

  async listLinks(user: SessionUser, studentId: string) {
    await this.ensureStudent(user, studentId);
    const applications = await this.db.crmRecord.findMany({ where: { AND: [recordScope(user), { type: 'applications', data: { path: ['studentId'], equals: studentId } }] }, select: { id: true } });
    const links = await this.db.vaultLink.findMany({ where: { tenantId: user.tenantId, studentId, OR: [{ applicationId: null }, { applicationId: { in: applications.map(item => item.id) } }] }, orderBy: { createdAt: 'desc' }, select: { ...linkMetadata, recipientEmail: true } });
    return links.map(({ recipientEmail, ...link }) => ({ ...link, emailVerification: Boolean(recipientEmail) }));
  }

  private async staffLink(user: SessionUser, id: string) {
    const link = await this.db.vaultLink.findFirst({ where: { id, tenantId: user.tenantId }, select: linkMetadata });
    if (!link) throw new NotFoundException('Link not found');
    await this.ensureStudent(user, link.studentId);
    if (link.applicationId) await this.ensureApplication(user, link.studentId, link.applicationId);
    return link;
  }

  async revoke(user: SessionUser, id: string) {
    await this.staffLink(user, id);
    await this.db.$transaction(async tx => {
      const result = await tx.vaultLink.updateMany({ where: { id, tenantId: user.tenantId, revokedAt: null }, data: { revokedAt: new Date(), otpHash: null, otpExpiresAt: null } });
      if (result.count) await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: 'document-link', resourceId: id, action: 'revoke' } });
    });
  }

  async linkActivity(user: SessionUser, id: string, before?: string) {
    await this.staffLink(user, id);
    const rows = await this.db.auditEvent.findMany({
      where: { tenantId: user.tenantId, resource: 'document-link', resourceId: id, ...(before ? { id: { lt: before } } : {}) },
      orderBy: { id: 'desc' }, take: 51, select: { id: true, userId: true, targetId: true, action: true, createdAt: true },
    });
    return { items: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null };
  }

  async comments(user: SessionUser, id: string) {
    await this.document(user, id);
    return this.db.vaultComment.findMany({ where: { documentId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  }

  async addComment(user: SessionUser, id: string, body: string) {
    await this.document(user, id);
    return this.db.$transaction(async tx => {
      const comment = await tx.vaultComment.create({ data: { documentId: id, authorId: user.id, authorName: user.name, body } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'comment', resource: 'document', resourceId: id } });
      return comment;
    });
  }

  private async loadLink(token: string, password?: string) {
    if (!/^[\w-]{43}$/.test(token)) throw new NotFoundException('This link is unavailable or expired');
    const link = await this.db.vaultLink.findFirst({ where: { tokenHash: digest(token), revokedAt: null, expiresAt: { gt: new Date() } } });
    if (!link) throw new NotFoundException('This link is unavailable or expired');
    if (link.applicationId && !await this.db.crmRecord.findFirst({ where: { id: link.applicationId, tenantId: link.tenantId, type: 'applications', data: { path: ['studentId'], equals: link.studentId } }, select: { id: true } })) throw new NotFoundException('This link is unavailable or expired');
    if (link.password && (typeof password !== 'string' || !password || password.length > 100 || !await verifyPassword(password, link.password))) throw new ForbiddenException('A valid link password is required');
    return link;
  }

  async requestCode(token: string, password?: string) {
    const link = await this.loadLink(token, password);
    if (!link.recipientEmail) throw new BadRequestException('This link does not require an email code');
    const now = new Date();
    const code = randomInt(1_000_000).toString().padStart(6, '0');
    const hash = otpSignature(`code:${link.id}:${code}`);
    const config = this.integrations ? await this.integrations.resolve(link.tenantId, 'email') : process.env;
    const claim = await this.db.vaultLink.updateMany({
      where: { id: link.id, revokedAt: null, expiresAt: { gt: now }, OR: [{ otpNextSendAt: null }, { otpNextSendAt: { lte: now } }] },
      data: { otpHash: hash, otpExpiresAt: new Date(now.getTime() + otpLifetime), otpNextSendAt: new Date(now.getTime() + 60_000), otpAttempts: 0 },
    });
    if (!claim.count) throw new HttpException('Wait a minute before requesting another code', 429);
    try {
      await deliverEmail({ to: link.recipientEmail, subject: 'Your document access code', text: `Your document access code is ${code}. It expires in 10 minutes.` }, config);
    } catch (error) {
      await this.db.vaultLink.updateMany({ where: { id: link.id, otpHash: hash }, data: { otpHash: null, otpExpiresAt: null, otpNextSendAt: null } });
      throw error;
    }
    await this.db.auditEvent.create({ data: { tenantId: link.tenantId, resource: 'document-link', resourceId: link.id, action: 'verification code sent' } });
    return { sent: true };
  }

  async verifyCode(token: string, password: string | undefined, code: string) {
    const link = await this.loadLink(token, password);
    const now = new Date();
    if (!link.recipientEmail || !link.otpHash) throw new ForbiddenException('Request a new verification code');
    const where = { id: link.id, revokedAt: null, expiresAt: { gt: now }, otpHash: link.otpHash, otpExpiresAt: { gt: now }, otpAttempts: { lt: 5 } };
    const valid = matches(link.otpHash, otpSignature(`code:${link.id}:${code}`));
    const result = await this.db.$transaction(async tx => {
      const update = await tx.vaultLink.updateMany({ where, data: valid ? { otpHash: null, otpExpiresAt: null } : { otpAttempts: { increment: 1 } } });
      await tx.auditEvent.create({ data: { tenantId: link.tenantId, resource: 'document-link', resourceId: link.id, action: valid && update.count ? 'verified' : 'verification failed' } });
      return update.count;
    });
    if (!valid || !result) throw new ForbiddenException('Invalid or expired code. Request a new code if needed.');
    const expiry = Math.min(now.getTime() + accessLifetime, link.expiresAt.getTime());
    return { access: `${expiry}.${otpSignature(`access:${link.id}:${expiry}`)}` };
  }

  private verified(link: VaultLink, access?: string) {
    if (!link.recipientEmail) return true;
    if (typeof access !== 'string' || !/^\d{13}\.[a-f0-9]{64}$/.test(access)) return false;
    const [expiry, signature] = access.split('.');
    return Number(expiry) > Date.now() && matches(signature, otpSignature(`access:${link.id}:${expiry}`));
  }

  async resolveLink(token: string, password?: string, access?: string) {
    const link = await this.loadLink(token, password);
    if (!this.verified(link, access)) throw new ForbiddenException('Open the link and verify your email code');
    return link;
  }

  private shareScope(link: VaultLink): Prisma.VaultDocumentWhereInput {
    return { tenantId: link.tenantId, studentId: link.studentId, deletedAt: null, ...(link.documentId ? { id: link.documentId } : {}), ...(link.applicationId || link.studentFolderOnly ? { applicationId: link.applicationId } : {}) };
  }

  async publicList(token: string, password?: string, access?: string) {
    const link = await this.loadLink(token, password);
    if (!this.verified(link, access)) return { verificationRequired: true };
    const items = link.permission === 'upload' ? [] : await this.db.vaultDocument.findMany({ where: this.shareScope(link), select: { id: true, name: true, category: true, versions: { ...versions, take: 1 } } });
    await this.db.auditEvent.create({ data: { tenantId: link.tenantId, resource: 'document-link', resourceId: link.id, action: 'open' } });
    return { permission: link.permission, items };
  }

  async publicFile(token: string, password: string | undefined, versionId: string, access?: string) {
    const link = await this.resolveLink(token, password, access);
    if (link.permission === 'upload') throw new ForbiddenException();
    const document = await this.db.vaultDocument.findFirst({ where: { ...this.shareScope(link), versions: { some: { id: versionId } } }, include: { versions: { ...versions, take: 1 } } });
    if (!document || document.versions[0]?.id !== versionId) throw new NotFoundException('File not found');
    return this.read(document, versionId, link.permission === 'download' ? 'attachment' : 'inline', undefined, link.id);
  }
}

@Controller('api/documents')
@UseGuards(AuthGuard, StaffGuard)
export class VaultController {
  constructor(private readonly vault: VaultService, private readonly db: PrismaService) {}
  @Get() list(@CurrentUser() user: SessionUser) { return this.vault.list(user); }
  @Post() @UseInterceptors(documentUpload)
  async upload(@CurrentUser() user: SessionUser, @Body('studentId') studentId: string, @Body('category') category: string, @Body('applicationId') applicationId: string, @UploadedFile() file?: Upload) {
    if (typeof studentId !== 'string' || !studentId) throw new BadRequestException('Select a student');
    await this.vault.ensureStudent(user, studentId);
    if (applicationId && typeof applicationId !== 'string') throw new BadRequestException('Select an application for this student');
    if (applicationId) await this.vault.ensureApplication(user, studentId, applicationId);
    return this.vault.store({ tenantId: user.tenantId, studentId, applicationId: applicationId || undefined, category: typeof category === 'string' && category.trim() ? category.trim().slice(0, 80) : 'Other', actorId: user.id }, file);
  }
  @Get('links') links(@CurrentUser() user: SessionUser, @Query('studentId') studentId: string) { return this.vault.listLinks(user, studentId ?? ''); }
  @Post('links') share(@CurrentUser() user: SessionUser, @Body({ schema: linkInput }) data: z.infer<typeof linkInput>) { return this.vault.createLink(user, data); }
  @Get('links/:id/activity') linkActivity(@CurrentUser() user: SessionUser, @Param('id') id: string, @Query('before') before?: string) { return this.vault.linkActivity(user, id, before); }
  @Delete('links/:id') @HttpCode(204) revoke(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.vault.revoke(user, id); }
  @Get(':id/comments') comments(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.vault.comments(user, id); }
  @Post(':id/comments') addComment(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: commentInput }) data: z.infer<typeof commentInput>) { return this.vault.addComment(user, id, data.body); }
  @Patch(':id') edit(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: metadata }) data: z.infer<typeof metadata>) { return this.vault.change(user, id, data); }
  @Delete(':id') @HttpCode(204) async remove(@CurrentUser() user: SessionUser, @Param('id') id: string) { await this.vault.change(user, id, {}, true); }
  @Post(':id/versions') @UseInterceptors(documentUpload)
  async replace(@CurrentUser() user: SessionUser, @Param('id') id: string, @UploadedFile() file?: Upload) {
    const doc = await this.vault.document(user, id);
    return this.vault.store({ tenantId: user.tenantId, studentId: doc.studentId, category: doc.category, documentId: id, actorId: user.id }, file);
  }
  @Get(':id/activity') async activity(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    await this.vault.document(user, id);
    return this.db.auditEvent.findMany({ where: { tenantId: user.tenantId, resource: 'document', resourceId: id }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, action: true, createdAt: true } });
  }
  @Get(':id/versions/:version') async file(@CurrentUser() user: SessionUser, @Param('id') id: string, @Param('version') version: string, @Query('download') download?: string) {
    return this.vault.read(await this.vault.document(user, id), version, download === '1' ? 'attachment' : 'inline', user.id);
  }
}

@Controller('public/documents')
export class PublicVaultController {
  constructor(private readonly vault: VaultService) {}
  @Post(':token') list(@Param('token') token: string, @Body('password') password?: string, @Body('access') access?: string) { return this.vault.publicList(token, password, access); }
  @Post(':token/code') @HttpCode(200)
  code(@Param('token') token: string, @Body({ schema: credentials }) data: z.infer<typeof credentials>) { return this.vault.requestCode(token, data.password); }
  @Post(':token/verify') @HttpCode(200)
  verify(@Param('token') token: string, @Body({ schema: verification }) data: z.infer<typeof verification>) { return this.vault.verifyCode(token, data.password, data.code); }
  @Post(':token/files/:id') file(@Param('token') token: string, @Param('id') id: string, @Body('password') password?: string, @Body('access') access?: string) { return this.vault.publicFile(token, password, id, access); }
  @Post(':token/upload') @UseInterceptors(documentUpload)
  async upload(@Param('token') token: string, @Body('password') password?: string, @Body('access') access?: string, @Body('category') category?: string, @UploadedFile() file?: Upload) {
    const link = await this.vault.resolveLink(token, password, access);
    if (link.permission !== 'upload') throw new ForbiddenException();
    const doc = await this.vault.store({ tenantId: link.tenantId, studentId: link.studentId, applicationId: link.applicationId ?? undefined, linkId: link.id, category: typeof category === 'string' && category.trim() ? category.trim().slice(0, 80) : 'External upload' }, file);
    return { name: doc.name };
  }
}
