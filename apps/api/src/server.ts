import { buildApp } from './app.js';
import { readEnv } from './env.js';

const config = readEnv();
const { app, close } = await buildApp(config);

const port = config.API_PORT;
app.listen({ port, host: '0.0.0.0' }, (err) => {
  if (err) {
    app.log.error(err);
    process.exit(1);
  }
  app.log.info(`WMS API ouvindo na porta ${port}`);
});

process.on('SIGTERM', async () => {
  await close();
  process.exit(0);
});
process.on('SIGINT', async () => {
  await close();
  process.exit(0);
});
