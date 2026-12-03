import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BlingRateLimiter, BlingThrottleError, parseBlingRetryAfter, recordBlingThrottle } from './bling-rate-limit.js';

describe('Retry-After do Bling', () => {
  it('interpreta segundos e data HTTP, com proteção contra valores inválidos', () => {
    const now = Date.parse('2026-12-02T12:00:00Z');
    expect(parseBlingRetryAfter('12', now)).toBe(12_000);
    expect(parseBlingRetryAfter('Wed, 02 Dec 2026 12:00:05 GMT', now)).toBe(5_000);
    expect(parseBlingRetryAfter('Wed, 02 Dec 2026 11:59:55 GMT', now)).toBe(0);
    expect(parseBlingRetryAfter('garbage', now)).toBeUndefined();
  });
});

const redisUrl = process.env.WMS_TEST_REDIS_URL;
describe.skipIf(!redisUrl)('limite do Bling compartilhado no Redis', () => {
  let first: Redis;
  let second: Redis;

  beforeAll(async () => {
    first = new Redis(redisUrl!, { maxRetriesPerRequest: 1 });
    second = new Redis(redisUrl!, { maxRetriesPerRequest: 1 });
    await Promise.all([first.ping(), second.ping()]);
  });

  afterAll(async () => {
    await Promise.all([first?.quit(), second?.quit()]);
  });

  it('espaça os pedidos de clientes e contas diferentes, com contagem por conta', async () => {
    const account = randomUUID();
    const a = new BlingRateLimiter(first, account);
    const b = new BlingRateLimiter(second, account);
    const started = performance.now();
    const ordens = await Promise.all([a.take(), b.take(), a.take(), b.take()]);
    expect(ordens.sort()).toEqual([1, 2, 3, 4]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(1750);
    const outraConta = performance.now();
    expect(await new BlingRateLimiter(second, randomUUID()).take()).toBe(1);
    expect(performance.now() - outraConta).toBeGreaterThanOrEqual(550);
  });

  it('espaça chamadas de token entre contas diferentes', async () => {
    const a = new BlingRateLimiter(first, randomUUID());
    const b = new BlingRateLimiter(second, randomUUID());
    await a.take(true);
    const started = performance.now();
    await b.take(true);
    expect(performance.now() - started).toBeGreaterThanOrEqual(3900);
  }, 8000);

  it('registra o período oficial e aplica pausa global para um 429 sem período', async () => {
    const client = new BlingRateLimiter(first, randomUUID());
    const pause = vi.spyOn(client, 'pause').mockResolvedValue(undefined);
    const porSegundo = await recordBlingThrottle(Response.json({
      error: { period: 'second' },
    }, { status: 429, headers: { 'Retry-After': '90' } }), client);
    expect(porSegundo).toMatchObject({ origin: 'bling', period: 'second', retryAfterMs: 90_000 });
    expect(pause).toHaveBeenLastCalledWith(90_000, false);

    const semPeriodo = await recordBlingThrottle(new Response(null, { status: 429 }), client);
    expect(semPeriodo).toMatchObject({ origin: 'bling', period: null, retryAfterMs: 600_000 });
    expect(pause).toHaveBeenLastCalledWith(600_000, true);
  });

  it('aplica a pausa comunicada pelo provedor a todos os consumidores da conta', async () => {
    const account = randomUUID();
    const a = new BlingRateLimiter(first, account);
    const b = new BlingRateLimiter(second, account);
    await a.pause(8_000);
    await b.pause(1_000);
    try {
      await b.take();
      throw new Error('O consumidor desrespeitou a pausa');
    } catch (error) {
      expect(error).toBeInstanceOf(BlingThrottleError);
      expect(error).toMatchObject({
        kind: 'provider',
        origin: 'cooldown',
        retryAfterMs: expect.any(Number),
      });
      expect((error as BlingThrottleError).retryAfterMs).toBeGreaterThan(5_000);
    }
  });
});
