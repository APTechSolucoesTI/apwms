import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createQueues } from '@wms/db';
import { expect, it } from 'vitest';

const redisUrl = process.env.WMS_BLING_PAUSE_TEST_REDIS_URL;

it.skipIf(!redisUrl)('reinicia o worker com chamadas Bling pausadas, preserva a fila e não cria agendas', async () => {
  if (new URL(redisUrl!).hostname !== '127.0.0.1') throw new Error('Use um Redis descartável no loopback.');
  const { queues, close } = createQueues(redisUrl!, true);
  const fila = queues['wms-sync-bling'];
  const jobId = 'pausa-' + randomUUID();
  const key = randomBytes(32).toString('base64');
  const worker = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
  try {
    await fila.pause();
    await fila.add('sync', {
      empresaId: randomUUID(),
      integracaoId: randomUUID(),
      modo: 'completo',
    }, { jobId });
    for (let reinicio = 0; reinicio < 2; reinicio++) {
      const child = spawn(process.execPath, [worker], {
        windowsHide: true,
        env: {
          ...process.env,
          NODE_ENV: 'test', BLING_REQUESTS_ENABLED: 'false',
          DATABASE_URL: 'postgres://synthetic:synthetic@127.0.0.1:1/wms',
          REDIS_URL: redisUrl!, SESSION_SECRET: key, CREDENTIALS_ENCRYPTION_KEY: key,
        },
      });
      const saiu = once(child, 'exit');
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Worker local não confirmou a pausa')), 4000);
          child.once('error', reject);
          child.once('exit', (code) => { clearTimeout(timeout); reject(new Error('Worker encerrou com ' + code)); });
          child.stdout.on('data', (chunk: Buffer) => {
            if (chunk.toString().includes('Chamadas ao Bling pausadas')) {
              clearTimeout(timeout);
              resolve();
            }
          });
        });
        expect(await fila.isPaused()).toBe(true);
        expect(await fila.getJobState(jobId)).toBe('waiting');
        expect(await fila.getJobSchedulers()).toHaveLength(0);
      } finally {
        child.kill();
        await saiu;
      }
    }
  } finally {
    await (await fila.getJob(jobId))?.remove();
    await close();
  }
}, 15_000);
