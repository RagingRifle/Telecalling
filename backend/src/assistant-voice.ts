import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Post, ServiceUnavailableException, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { IntegrationConfig } from './integration-config.js';

type Recording = { buffer: Buffer; mimetype: string };
const upload = FileInterceptor('audio', { limits: { fileSize: 4 * 1024 * 1024, files: 1, fields: 1, fieldSize: 16 } });
const formats = [
  { type: 'audio/webm', extension: 'webm', valid: (bytes: Buffer) => bytes.subarray(0, 4).toString('hex') === '1a45dfa3' },
  { type: 'audio/ogg', extension: 'ogg', valid: (bytes: Buffer) => bytes.subarray(0, 4).toString('ascii') === 'OggS' },
  { type: 'audio/mp4', extension: 'mp4', valid: (bytes: Buffer) => bytes.subarray(4, 8).toString('ascii') === 'ftyp' },
];

@Controller('api/ai/voice') @UseGuards(AuthGuard, StaffGuard)
export class AssistantVoiceController {
  constructor(private readonly integrations: IntegrationConfig) {}

  private async credentials(user: SessionUser) {
    if (user.role === 'HR') throw new ForbiddenException();
    requireArea(user, 'ai');
    return (await this.integrations.resolve(user.tenantId, 'speech')).AI_REALTIME_KEY;
  }

  @Get() async status(@CurrentUser() user: SessionUser) { return { available: Boolean(await this.credentials(user)) }; }

  @Post() @HttpCode(200) @UseInterceptors(upload)
  async transcribe(@CurrentUser() user: SessionUser, @Body('consent') consent: string, @UploadedFile() file?: Recording) {
    const key = await this.credentials(user);
    if (consent !== 'true') throw new BadRequestException('Confirm sending this recording for transcription');
    const format = file && formats.find(item => item.type === file.mimetype.split(';')[0] && item.valid(file.buffer));
    if (!format || !file) throw new BadRequestException('Record an audio clip in a supported format');
    if (!key) throw new ServiceUnavailableException('Connect an OpenAI speech provider for voice input');
    const data = new FormData();
    data.set('model', 'gpt-transcribe');
    data.set('file', new Blob([new Uint8Array(file.buffer)], { type: format.type }), `recording.${format.extension}`);
    let result: unknown;
    try {
      const response = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: data, redirect: 'error', signal: AbortSignal.timeout(30_000) });
      if (response.ok) result = await response.json();
    } catch { throw new ServiceUnavailableException('The speech provider did not respond'); }
    const parsed = z.object({ text: z.string().trim().min(1) }).safeParse(result);
    if (!parsed.success) throw new ServiceUnavailableException('The speech provider returned no transcript');
    return { text: parsed.data.text.slice(0, 4000) };
  }
}
