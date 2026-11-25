import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { ConfigError, loadConfig } from '../src/config/load-config';
import { BootstrapOwner } from '../src/contexts/identity/application/use-cases/bootstrap-owner.use-case';
import { DomainError } from '../src/shared-kernel/domain/domain-error';

/**
 * Creates the single OWNER account. The password is never taken from argv or a plain env var:
 * it comes from OWNER_PASSWORD_FILE (e.g. a Docker secret) or a hidden prompt on a TTY.
 *
 *   OWNER_EMAIL=you@example.com OWNER_DISPLAY_NAME="Your Name" pnpm owner:bootstrap
 */
async function main(): Promise<void> {
  const email = process.env['OWNER_EMAIL']?.trim();
  const displayName = process.env['OWNER_DISPLAY_NAME']?.trim() || 'Owner';
  if (!email) throw new ConfigError('Set OWNER_EMAIL (and optionally OWNER_DISPLAY_NAME)');

  const password = await readPassword();
  // CLI process: no queue workers, outbox relay or repeatable jobs here.
  const { config } = loadConfig({ ...process.env, WORKERS_ENABLED: 'false' });
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(config), { logger: ['error', 'warn'] });
  try {
    const { userId } = await app.get(BootstrapOwner).execute({ email, displayName, password });
    console.log(`Owner created: ${userId} <${email}>. Sign in at ${config.env.PUBLIC_BASE_URL}`);
  } finally {
    await app.close();
  }
}

async function readPassword(): Promise<string> {
  const file = process.env['OWNER_PASSWORD_FILE'];
  if (file) return readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  if (!process.stdin.isTTY) throw new ConfigError('No TTY: set OWNER_PASSWORD_FILE to a file holding the password');
  const first = await promptHidden('Owner password (12-128 characters): ');
  const second = await promptHidden('Repeat password: ');
  if (first !== second) throw new ConfigError('Passwords do not match');
  return first;
}

/** Reads one line without echoing it. Ctrl+C aborts. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          process.stdout.write('\n');
          return resolve(value);
        }
        if (ch === '\u0003') {
          cleanup();
          return reject(new ConfigError('Aborted'));
        }
        if (ch === '\u007f' || ch === '\b') value = [...value].slice(0, -1).join('');
        else value += ch;
      }
    };
    const cleanup = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
    };
    stdin.on('data', onData);
  });
}

main().catch((error: unknown) => {
  const message = error instanceof ConfigError || error instanceof DomainError ? error.message : String(error);
  new Logger('BootstrapOwner').error(message);
  process.exitCode = 1;
});
