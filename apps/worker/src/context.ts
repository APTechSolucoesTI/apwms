import type { Kysely } from 'kysely';
import type { Redis } from 'ioredis';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';
import type { Emitter } from '@socket.io/redis-emitter';
import type { DB } from '@wms/db';
import type { Storage } from '@wms/db';
import type { QueueName } from '@wms/shared';
import type { WorkerEnv } from './env.js';

export type WorkerContext = {
  db: Kysely<DB>;
  redis: Redis;
  queues: Record<QueueName, Queue>;
  io: Emitter;
  env: WorkerEnv;
  log: Logger;
  storage: Storage;
};
