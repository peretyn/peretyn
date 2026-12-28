import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execa } from 'execa';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  provisionEmptyEnvironment,
  writeModel,
  type ProvisionedEnvironment,
} from './runtime-admin.js';
import {
  E2E_INTERNAL_SECRET,
  RUNTIME_DIR,
  startRuntime,
  stopRuntime,
  type RuntimeProcess,
} from './runtime-process.js';

const OBSERVER_BINARY = join(RUNTIME_DIR, 'bin/observer-example');
const RESULTS_DIR = resolve(import.meta.dirname, '../results');
const BUILD_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT = '250ms';

interface ObservedCall {
  storeId: string;
  operation: string;
  verdicts: number;
  statusCode: number;
  durationNs: number;
}

const MODEL = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
    },
  ],
};

const viewer = (user: string) => ({
  user: `user:${user}`,
  relation: 'viewer',
  object: 'document:1',
});
const unknownRelation = { user: 'user:alice', relation: 'missing', object: 'document:1' };

const databaseUrl = inject('databaseUrl');
const running: RuntimeProcess[] = [];

async function startObserved(options: {
  port: number;
  internalPort: number;
  requestTimeout?: string;
}): Promise<RuntimeProcess> {
  const runtime = await startRuntime({ databaseUrl, binary: OBSERVER_BINARY, ...options });
  running.push(runtime);
  return runtime;
}

async function provision(internalUrl: string, name: string): Promise<ProvisionedEnvironment> {
  const environment = await provisionEmptyEnvironment({ internalUrl, environmentName: name });
  await writeModel({ internalUrl, storeId: environment.storeId, model: MODEL });
  return environment;
}

async function call(
  url: string,
  request: { method?: string; headers: Record<string, string>; body?: unknown },
): Promise<number> {
  const response = await fetch(url, {
    method: request.method ?? 'POST',
    headers: request.headers,
    ...(request.body !== undefined && { body: JSON.stringify(request.body) }),
  });
  await response.text();
  return response.status;
}

async function whileTuplesAreLocked<T>(action: () => Promise<T>): Promise<T> {
  const database = new pg.Client({ connectionString: databaseUrl });
  await database.connect();
  try {
    await database.query('BEGIN; LOCK TABLE peretyn_runtime.tuple IN ACCESS EXCLUSIVE MODE');
    return await action();
  } finally {
    await database.end();
  }
}

async function stopAndReadCalls(runtime: RuntimeProcess, name: string): Promise<ObservedCall[]> {
  await stopRuntime(runtime);
  const { stdout } = await runtime.process;
  const lines = String(stdout).split('\n').filter(Boolean);
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(join(RESULTS_DIR, `observer-${name}.log`), `${lines.join('\n')}\n`);
  return lines.map((line) => JSON.parse(line) as ObservedCall);
}

beforeAll(async () => {
  await execa('go', ['build', '-o', OBSERVER_BINARY, './examples/observer'], {
    cwd: RUNTIME_DIR,
    env: { GOWORK: 'off' },
  });
}, BUILD_TIMEOUT_MS);

afterAll(async () => {
  await Promise.all(running.map(stopRuntime));
});

describe('runtime observer', () => {
  describe('when an application calls every operation', () => {
    it('reports each call once, with the verdicts it returned', async () => {
      const runtime = await startObserved({ port: 18084, internalPort: 18085 });
      const { storeId, token } = await provision(runtime.internalUrl, 'observed');
      const headers = { Authorization: `Bearer ${token}` };
      const post = (path: string, body: unknown) =>
        call(`${runtime.url}/v1/${path}`, { headers, body });

      const statuses = [
        await post('write', { writes: { tuple_keys: [viewer('alice')] } }),
        await post('check', { tuple_key: viewer('alice') }),
        await post('check', { tuple_key: viewer('bob') }),
        await post('check', { tuple_key: unknownRelation }),
        await post('batch-check', {
          checks: [
            { tuple_key: viewer('alice'), correlation_id: 'allowed' },
            { tuple_key: viewer('bob'), correlation_id: 'denied' },
            { tuple_key: unknownRelation, correlation_id: 'invalid' },
          ],
        }),
        await post('expand', { tuple_key: { relation: 'viewer', object: 'document:1' } }),
        await post('list-objects', { type: 'document', relation: 'viewer', user: 'user:alice' }),
        await post('list-users', {
          object: { type: 'document', id: '1' },
          relation: 'viewer',
          user_filters: [{ type: 'user' }],
        }),
        await call(`${runtime.url}/v1/changes`, { method: 'GET', headers }),
      ];
      expect(statuses).toEqual([200, 200, 200, 400, 200, 200, 200, 200, 200]);

      const unauthenticated = await call(`${runtime.url}/v1/check`, {
        headers: { Authorization: 'Bearer unknown' },
        body: { tuple_key: viewer('alice') },
      });
      expect(unauthenticated).toBe(401);

      const internal = await call(`${runtime.internalUrl}/v1/internal/stores/${storeId}/check`, {
        headers: { 'X-Peretyn-Internal-Secret': E2E_INTERNAL_SECRET },
        body: { tuple_key: viewer('alice') },
      });
      expect(internal).toBe(200);

      const calls = await stopAndReadCalls(runtime, 'operations');
      expect(calls.map((c) => [c.operation, c.statusCode, c.verdicts])).toEqual([
        ['Write', 200, 0],
        ['Check', 200, 1],
        ['Check', 200, 1],
        ['Check', 400, 0],
        ['BatchCheck', 200, 2],
        ['Expand', 200, 0],
        ['ListObjects', 200, 0],
        ['ListUsers', 200, 0],
        ['ReadChanges', 200, 0],
      ]);
      expect(calls.every((c) => c.storeId === storeId && c.durationNs > 0)).toBe(true);
    });
  });

  describe('when a call runs out of time', () => {
    it('reports the timeout without counting a verdict', async () => {
      const runtime = await startObserved({
        port: 18086,
        internalPort: 18087,
        requestTimeout: REQUEST_TIMEOUT,
      });
      const { token } = await provision(runtime.internalUrl, 'observed-timeout');
      const status = await whileTuplesAreLocked(() =>
        call(`${runtime.url}/v1/check`, {
          headers: { Authorization: `Bearer ${token}` },
          body: { tuple_key: viewer('alice') },
        }),
      );
      expect(status).toBe(504);

      const calls = await stopAndReadCalls(runtime, 'timeout');
      expect(calls.map((c) => [c.operation, c.statusCode, c.verdicts])).toEqual([
        ['Check', 504, 0],
      ]);
    });
  });
});
