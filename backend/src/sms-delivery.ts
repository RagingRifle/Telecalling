import { BadGatewayException, BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import type { SessionUser } from './auth.js';
import { IntegrationConfig, smsVariables } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { phonePattern } from './voice-provider.js';
import { WorkspaceEvents } from './workspace-events.js';

export const smsInput = z.strictObject({
  to: z.string().regex(phonePattern), consent: z.literal(true), requestId: z.uuid(),
  variables: z.record(z.string(), z.string().trim().min(1).max(250)).default({}),
});
const msg91Result = z.object({ type: z.string(), message: z.string().max(150) });

@Injectable()
export class SmsDelivery {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig, private readonly events: WorkspaceEvents) {}

  async status(tenantId: string) {
    const config = await this.config.resolve(tenantId, 'sms');
    return { available: Boolean(config.MSG91_AUTH_KEY && config.MSG91_TEMPLATE_ID), variables: smsVariables(config.MSG91_VARIABLES) };
  }

  async send(user: SessionUser, input: z.infer<typeof smsInput>) {
    const { MSG91_AUTH_KEY: key, MSG91_TEMPLATE_ID: template, MSG91_VARIABLES: configured } = await this.config.resolve(user.tenantId, 'sms');
    if (!key || !template) throw new ServiceUnavailableException('Connect MSG91 in Settings → Integrations');
    const names = smsVariables(configured);
    if (names.length !== Object.keys(input.variables).length || names.some(name => !Object.hasOwn(input.variables, name))) {
      throw new BadRequestException('Fill in the current MSG91 template variables');
    }

    const identity = 'sms:' + input.requestId;
    const where = { tenantId_type_identity: { tenantId: user.tenantId, type: 'communications', identity } };
    const message = ['MSG91 template ' + template, ...names.map(name => name + ' — ' + input.variables[name])].join('\n');
    const data = { channel: 'sms', recipient: input.to, direction: 'outbound', owner: user.name, message, template, provider: 'MSG91' };
    const claim = await this.db.crmRecord.createMany({
      data: [{ tenantId: user.tenantId, type: 'communications', identity, title: input.to, ownerId: user.id, branch: user.branch, data: { ...data, status: 'Processing' } }],
      skipDuplicates: true,
    });
    const record = await this.db.crmRecord.findUniqueOrThrow({ where });
    if (!claim.count) {
      const history = record.data as typeof data & { status: string; reference?: string };
      if (record.ownerId !== user.id || history.recipient !== input.to || history.message !== message) throw new ConflictException('This SMS request ID is already in use');
      if (history.status === 'Submitted') return { id: record.id, status: history.status };
      if (history.status === 'Failed') throw new ConflictException('MSG91 rejected this request. Open a new SMS after correcting the problem.');
      throw new ConflictException('This SMS request is already recorded. Check its history before sending again.');
    }

    let status = 'Needs review';
    let reference = '';
    try {
      const response = await fetch('https://control.msg91.com/api/v5/flow', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', authkey: key },
        body: JSON.stringify({ template_id: template, recipients: [{ mobiles: input.to.slice(1), ...input.variables }] }),
      });
      const result = msg91Result.safeParse(await response.json().catch(() => null));
      if (response.ok && result.success && result.data.type === 'success') {
        status = 'Submitted';
        reference = result.data.message;
      } else if (response.status < 500 && (response.status >= 400 || (result.success && result.data.type === 'error'))) {
        status = 'Failed';
      }
    } catch {
      // A transport failure can happen after MSG91 accepts the submission.
    }
    await this.db.$transaction([
      this.db.crmRecord.update({ where: { id: record.id }, data: { data: { ...data, status, ...(reference ? { reference } : {}) } } }),
      this.db.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: status === 'Submitted' ? 'send' : 'attempt', resource: 'sms', resourceId: record.id } }),
    ]);
    this.events.changed(user.tenantId);
    if (status === 'Failed') throw new BadGatewayException('MSG91 rejected the SMS. Check the template and recipients in MSG91.');
    if (status !== 'Submitted') throw new BadGatewayException('SMS acceptance could not be confirmed. Check MSG91 before sending again.');
    return { id: record.id, status };
  }
}
