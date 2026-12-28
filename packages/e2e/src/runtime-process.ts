import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { execa, type Subprocess } from 'execa';

export const RUNTIME_DIR = resolve(import.meta.dirname, '../../../services/runtime');
export const RUNTIME_BINARY = join(RUNTIME_DIR, 'bin/peretyn-runtime');
export const E2E_INTERNAL_SECRET = 'e2e-internal-secret';

const READY_TIMEOUT_MS = 120_000;
const READY_POLL_INTERVAL_MS = 300;

export interface ServiceProcess {
  name: string;
  url: string;
  process: Subprocess;
}

export interface RuntimeProcess extends ServiceProcess {
  internalUrl: string;
}

export interface RuntimeOptions {
  databaseUrl: string;
  port: number;
  internalPort: number;
  binary?: string;
  requestTimeout?: string;
}

export async function startRuntime(options: RuntimeOptions): Promise<RuntimeProcess> {
  const runtime = {
    name: 'Runtime',
    url: `http://localhost:${options.port}`,
    internalUrl: `http://localhost:${options.internalPort}`,
    process: spawnRuntime(options),
  };
  await waitForReady(runtime);
  return runtime;
}

export async function stopRuntime(runtime: RuntimeProcess | undefined): Promise<void> {
  runtime?.process.kill('SIGTERM');
  await runtime?.process;
}

function spawnRuntime(options: RuntimeOptions): Subprocess {
  return execa(options.binary ?? RUNTIME_BINARY, [], {
    env: {
      PERETYN_RUNTIME_DATABASE_URL: options.databaseUrl,
      PERETYN_RUNTIME_ADDR: `:${options.port}`,
      PERETYN_RUNTIME_INTERNAL_ADDR: `:${options.internalPort}`,
      PERETYN_INTERNAL_SECRET: E2E_INTERNAL_SECRET,
      PERETYN_LOG_LEVEL: 'error',
      ...(options.requestTimeout && { PERETYN_REQUEST_TIMEOUT: options.requestTimeout }),
    },
    reject: false,
  });
}

async function probeHealth(url: string): Promise<{ isReady: boolean; error?: unknown }> {
  try {
    const res = await fetch(`${url}/healthz`);
    return { isReady: res.ok };
  } catch (error) {
    return { isReady: false, error };
  }
}

async function throwIfExited(service: ServiceProcess): Promise<void> {
  const exited = await Promise.race([service.process, sleep(READY_POLL_INTERVAL_MS)]);
  if (!exited) return;
  throw new Error(
    `${service.name} exited with code ${exited.exitCode} before it was ready:\n${exited.stderr}`,
  );
}

export async function waitForReady(service: ServiceProcess): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    const probe = await probeHealth(service.url);
    if (probe.isReady) return;
    lastErr = probe.error ?? lastErr;
    await throwIfExited(service);
  }
  throw new Error(
    `${service.name} at ${service.url} not ready after ${READY_TIMEOUT_MS}ms. Last error: ${lastErr}`,
  );
}
