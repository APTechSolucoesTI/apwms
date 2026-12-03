import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import type { Redis } from 'ioredis';

const DAY_MS = 86_400_000;
// Em qualquer janela móvel de um segundo cabem no máximo duas reservas do WMS.
const INTERVAL_MS = 600;
const OAUTH_INTERVAL_MS = 4_000;
const OUTBOUND_KEY = 'wms:bling:outbound';

const reserve = `
local now_parts = redis.call('TIME')
local now = tonumber(now_parts[1]) * 1000 + math.floor(tonumber(now_parts[2]) / 1000)
local day = math.floor(now / ${DAY_MS})
local values = redis.call('HMGET', KEYS[1], 'day', 'used', 'paused')
local outbound = redis.call('HMGET', KEYS[2], 'next', 'oauth_next', 'paused')
local used = tonumber(values[1]) == day and tonumber(values[2]) or 0
local pause = math.max(tonumber(values[3]) or 0, tonumber(outbound[3]) or 0)
if pause > now then return { 2, pause - now } end
local oauth = ARGV[1] == '1'
local next = tonumber(outbound[1]) or 0
if oauth then next = math.max(next, tonumber(outbound[2]) or 0) end
if next > now then return { 1, next - now } end
redis.call('HSET', KEYS[1], 'day', day, 'used', used + 1)
redis.call('HSET', KEYS[2], 'next', now + ${INTERVAL_MS})
if oauth then redis.call('HSET', KEYS[2], 'oauth_next', now + ${OAUTH_INTERVAL_MS}) end
redis.call('PEXPIRE', KEYS[1], ${DAY_MS * 2})
redis.call('PEXPIRE', KEYS[2], ${DAY_MS * 2})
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
  constructor(
    readonly kind: 'daily' | 'provider',
    readonly retryAfterMs: number,
    readonly origin: 'bling' | 'cooldown' = 'bling',
    readonly period: 'second' | 'day' | null = null,
  ) {
    super(origin === 'cooldown'
      ? 'As chamadas do WMS ao Bling estão temporariamente pausadas.'
      : kind === 'daily'
        ? 'O Bling informou que o limite diário foi atingido.'
        : 'O Bling limitou as requisições desta conta temporariamente (HTTP 429).');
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

export async function recordBlingThrottle(
  response: Response,
  limiter: BlingRateLimiter,
  oauth = false,
): Promise<BlingThrottleError> {
  const body = await response.json().catch(() => undefined) as { error?: { period?: string } } | undefined;
  const reportedPeriod = body?.error?.period;
  const period = reportedPeriod === 'day' || reportedPeriod === 'second' ? reportedPeriod : null;
  const daily = period === 'day';
  // Sem período identificado, interrompe a saída do WMS também para outras contas.
  const fallback = daily ? DAY_MS - (Date.now() % DAY_MS)
    : period === 'second' ? 60_000
    : oauth ? 60 * 60_000 : 10 * 60_000;
  const wait = Math.max(1000, parseBlingRetryAfter(response.headers.get('retry-after')) ?? fallback);
  await limiter.pause(wait, period === null);
  return new BlingThrottleError(daily ? 'daily' : 'provider', wait, 'bling', period);
}

export class BlingRateLimiter {
  private readonly key: string;

  constructor(private readonly redis: Redis, identifier: string) {
    const digest = createHash('sha256').update(identifier).digest('hex');
    this.key = `wms:bling:limits:${digest}`;
  }

  async take(oauth = false): Promise<number> {
    for (;;) {
      // A janela e o relógio são compartilhados com os demais processos.
      const [status, value] = await this.redis.eval(
        reserve, 2, this.key, OUTBOUND_KEY, oauth ? '1' : '0',
      ) as [number, number];
      if (status === 0) return value;
      if (status === 2) throw new BlingThrottleError('provider', value, 'cooldown');
      await setTimeout(value);
    }
  }

  async pause(milliseconds: number, global = false): Promise<void> {
    await this.redis.eval(pause, 1, global ? OUTBOUND_KEY : this.key, Math.max(1, Math.ceil(milliseconds)));
  }
}
