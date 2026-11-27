import type { Kysely } from 'kysely';
import type { Redis } from 'ioredis';
import type { DB, createQueues } from '@wms/db';
import type { ApiEnv } from '../env.js';

export type Resources = {
  db: Kysely<DB>;
  redis: Redis;
  queues: ReturnType<typeof createQueues>['queues'];
  env: ApiEnv;
};
