import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import type { Redis } from 'ioredis';

const DAY_MS = 86_400_000;
const INTERVAL_MS = 500;

const reserve = `
local now_parts = redis.call('TIME')
local now = tonumber(now_parts[1]) * 1000 + math.floor(tonumber(now_parts[2]) / 1000)
local day = math.floor(now / ${DAY_MS})
local values = redis.call('HMGET', KEYS[1], 'day', 'used', 'next', 'paused')
local used = tonumber(values[1]) == day and tonumber(values[2]) or 0
local pause = tonumber(values[4]) or 0
if pause > now then return { 2, pause - now } end
if used >= tonumber(ARGV[1]) then return { 3, (day + 1) * ${DAY_MS} - now } end
local next = tonumber(values[3]) or 0
if next > now then return { 1, next - now } end
redis.call('HSET', KEYS[1], 'day', day, 'used', used + 1, 'next', now + ${INTERVAL_MS})
redis.call('PEXPIRE', KEYS[1], ${DAY_MS * 2})
return { 0, used + 1 }
`;

const pause = `
local now_parts = redis.call('TIME')
local now = tonumber(now_parts[1]) * 1000 + math.floor(tonumber(now_parts[2]) / 1000)
local until_at = math.max(tonumber(redis.call('HGET', KEYS[1], 'paused')) or 0, now + tonumber(ARGV[1]))
redis.call('HSET', KEYS[1], 'paused', until_at)
redis.call('PEXPIRE', KEYS[1], math.max(until_at - now + ${DAY_MS}, ${DAY_MS * 2}))
return until_at
`;

export class BlingThrottleError extends Error {
  constructor(readonly kind: 'budget' | 'provider', readonly retryAfterMs: number) {
    super(kind === 'budget'
      ? 'Orçamento diário de requisições ao Bling esgotado.'
      : 'O Bling limitou as requisições desta conta temporariamente.');
    this.name = 'BlingThrottleError';
  }
}

export function parseBlingRetryAfter(value: string | null, now = Date.now()): number | undefined {
  const header = value?.trim();
  if (!header) return undefined;
  if (/^\d+$/.test(header)) {
    const milliseconds = Number(header) * 1000;
    return Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
  }
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

export function blingRateScope(accountId: string | null, connectionId: string): string {
  return accountId ? `account:${accountId}` : `connection:${connectionId}`;
}

export async function recordBlingThrottle(response: Response, limiter: BlingRateLimiter): Promise<BlingThrottleError> {
  const body = await response.json().catch(() => undefined) as { error?: { period?: string } } | undefined;
  const daily = body?.error?.period === 'day';
  const fallback = daily ? DAY_MS - (Date.now() % DAY_MS) : 10_000;
  const wait = Math.max(1000, parseBlingRetryAfter(response.headers.get('retry-after')) ?? fallback);
  await limiter.pause(wait);
  return new BlingThrottleError(daily ? 'budget' : 'provider', wait);
}

export class BlingRateLimiter {
  private readonly key: string;

  constructor(private readonly redis: Redis, identifier: string, private readonly budget: number) {
    const digest = createHash('sha256').update(identifier).digest('hex');
    this.key = `wms:bling:limits:${digest}`;
  }

  async take(): Promise<number> {
    for (;;) {
      // A janela e o relógio são compartilhados com os demais processos.
      const [status, value] = await this.redis.eval(reserve, 1, this.key, this.budget) as [number, number];
      if (status === 0) return value;
      if (status === 2 || status === 3) {
        throw new BlingThrottleError(status === 2 ? 'provider' : 'budget', value);
      }
      await setTimeout(value);
    }
  }

  async pause(milliseconds: number): Promise<void> {
    await this.redis.eval(pause, 1, this.key, Math.max(1, Math.ceil(milliseconds)));
  }
}
