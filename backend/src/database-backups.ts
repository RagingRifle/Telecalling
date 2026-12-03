import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Client } from 'pg';
import { backupKey, encryptDump, readBackup } from './backup-file.js';

const day = 86_400_000;
const archivePattern = /^crm-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.pgdump\.enc$/;
const lockId = 1622726027;

@Injectable()
export class DatabaseBackups implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseBackups.name);
  private scheduler?: NodeJS.Timeout;
  private active?: Promise<void>;
  private cancellation?: AbortController;

  onModuleInit() {
    const directory = process.env.BACKUP_DIRECTORY;
    if (!directory) return;
    if (!isAbsolute(directory)) throw new Error('BACKUP_DIRECTORY must be an absolute path.');
    const key = backupKey();
    const retention = Number(process.env.BACKUP_RETENTION_DAYS || 30);
    if (!Number.isInteger(retention) || retention < 2) throw new Error('BACKUP_RETENTION_DAYS must be at least 2.');
    const connection = process.env.BACKUP_DATABASE_URL || process.env.DATABASE_URL;
    if (!connection) throw new Error('A database connection is required for backups.');
    const tick = () => {
      if (this.active) return;
      this.cancellation = new AbortController();
      const signal = AbortSignal.any([this.cancellation.signal, AbortSignal.timeout(60 * 60_000)]);
      this.active = this.backup(directory, connection, key, retention, signal).catch(error => {
        if (!this.cancellation?.signal.aborted) this.logger.error(`Database backup failed. ${error instanceof Error ? error.message : 'Check backup storage and PostgreSQL tools.'}`);
      }).finally(() => { this.active = undefined; this.cancellation = undefined; });
    };
    tick();
    this.scheduler = setInterval(tick, 60 * 60_000);
    this.scheduler.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.scheduler);
    this.cancellation?.abort();
    await this.active;
  }

  private async backup(directory: string, connection: string, key: Buffer, retention: number, signal: AbortSignal) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const client = new Client({ connectionString: connection, connectionTimeoutMillis: 6000, query_timeout: 5000 });
    try {
      await client.connect();
      const lock = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [lockId]);
      if (!lock.rows[0]?.locked) return;
      const files = (await readdir(directory)).filter(name => archivePattern.test(name));
      const path = (name: string) => join(directory, name);
      const now = Date.now();
      const archives = await Promise.all(files.map(async name => ({ name, created: (await stat(path(name))).mtimeMs })));
      if (archives.some(item => now - item.created < day)) return;
      const filename = `crm-backup-${new Date(now).toISOString().replace(/[:.]/g, '-')}.pgdump.enc`;
      const partial = `${path(filename)}.${randomUUID()}.partial`;
      try {
        await this.dump(connection, partial, key, signal);
        await readBackup(partial, key);
        await rename(partial, path(filename));
      } finally { await rm(partial, { force: true }); }
      for (const archive of archives) {
        if (now - archive.created > retention * day) await rm(path(archive.name), { force: true });
      }
      this.logger.log(`Encrypted database backup completed. ${filename}`);
    } finally { await client.end(); }
  }

  private async dump(connection: string, file: string, key: Buffer, signal: AbortSignal) {
    const url = new URL(connection);
    const binary = process.env.BACKUP_PG_DUMP || 'pg_dump';
    const credentials = {
      PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432',
      PGUSER: decodeURIComponent(url.username), PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
      PGPASSWORD: decodeURIComponent(url.password), PGSSLMODE: url.searchParams.get('sslmode') || 'prefer',
      PGSSLROOTCERT: process.env.BACKUP_PG_SSLROOTCERT,
    };
    const child = spawn(binary, ['--format=custom', '--no-password'], {
      signal, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, APPDATA: process.env.APPDATA, ...credentials },
    });
    try {
      const [[status]] = await Promise.all([once(child, 'exit'), encryptDump(child.stdout, file, key)]);
      if (status !== 0) throw new Error('PostgreSQL dump exited unsuccessfully.');
    } catch {
      child.kill();
      throw new Error('Check the pg_dump executable, database access, and backup storage.');
    }
  }
}
