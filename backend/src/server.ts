import { existsSync } from 'node:fs';
import { createApp } from './app.js';

const envFile = new URL('../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const port = Number(process.env.PORT || 3001);
const backend = await createApp();
const server = backend.app.listen(port, () => {
  const address = server.address();
  console.log(`公考智学站 API 已启动 http://localhost:${typeof address === 'object' && address ? address.port : port}`);
});

function shutdown() {
  server.close();
  server.closeAllConnections();
  void backend.close();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
