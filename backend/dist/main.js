import { NestFactory } from '@nestjs/core';
import { loadEnvFile } from 'node:process';
import { AppModule } from './app.module.js';
async function bootstrap() {
    try {
        loadEnvFile('.env');
    }
    catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
            throw error;
    }
    const app = await NestFactory.create(AppModule);
    app.enableCors({ origin: process.env.FRONTEND_URL?.split(',').map((value) => value.trim()) ?? ['http://localhost:5173'], allowedHeaders: ['Content-Type', 'Authorization'], methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'] });
    app.enableShutdownHooks();
    await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
//# sourceMappingURL=main.js.map