import { NestFactory } from '@nestjs/core';
import { StandardSchemaValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { loadEnvFile } from 'node:process';
import { AppModule } from './app.module.js';
import { WorkspaceEvents } from './workspace-events.js';
import { VoiceStreaming } from './voice-stream.js';

async function bootstrap() {
  try { loadEnvFile('.env'); } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.use(['/auth', '/api', '/public', '/integrations'], (_request: unknown, response: { setHeader: (name: string, value: string) => void }, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  const limits = new Map<string, { until: number; count: number }>();
  let cleanAt = 0;
  app.use(['/public/documents', '/public/website', '/public/bookings', '/public/booking-management', '/public/lead-portal', '/public/partner-invites', '/public/staff-invites', '/auth/mfa', '/auth/company', '/api/account/company-sign-in', '/auth/account', '/auth/password', '/api/ai'], (request: { ip?: string; baseUrl?: string; method?: string; path?: string }, response: { setHeader: (key: string, value: string) => void; status: (status: number) => { json: (data: { message: string }) => void } }, next: () => void) => {
    const now = Date.now();
    if (cleanAt < now) { for (const [key, limit] of limits) if (limit.until <= now) limits.delete(key); cleanAt = now + 60_000; }
    const bookingWrite = request.baseUrl === '/public/bookings' && request.method === 'POST';
    const portal = request.baseUrl === '/public/lead-portal';
    const upload = portal && /\/upload\/?$/.test(request.path || '');
    const key = `${request.ip || 'local'}:${request.baseUrl || ''}${bookingWrite || upload ? ':write' : ''}`;
    const current = limits.get(key) || { until: 0, count: 0 };
    const recent = current.until > now ? current : { until: now + 60_000, count: 0 };
    const limit = request.baseUrl === '/public/website' ? 120 : request.baseUrl === '/public/documents' || portal && !upload ? 50 : ['/public/bookings', '/public/booking-management'].includes(request.baseUrl || '') && request.method !== 'POST' ? 90 : 12;
    if (++recent.count > limit) {
      response.setHeader('Retry-After', String(Math.ceil((recent.until - now) / 1000)));
      response.status(429).json({ message: 'Too many requests. Try again in a minute.' });
      return;
    }
    limits.set(key, recent);
    next();
  });
  const origins = process.env.FRONTEND_URL?.split(',').map((value) => value.trim()) ?? ['http://localhost:5173'];
  app.enableCors({ origin: origins, allowedHeaders: ['Content-Type', 'Authorization'], methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] });
  app.enableShutdownHooks();
  if (process.env.ENABLE_API_DOCS === 'true') {
    const options = new DocumentBuilder().setTitle('CRM API').setVersion('1.0').addBearerAuth().build();
    SwaggerModule.setup('docs', app, () => SwaggerModule.createDocument(app, options));
  }
  app.get(WorkspaceEvents).start(app.getHttpServer(), origins);
  app.get(VoiceStreaming).start(app.getHttpServer());
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
