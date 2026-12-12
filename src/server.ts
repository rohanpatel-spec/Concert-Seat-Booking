import 'dotenv/config';
import { buildApp } from './app.js';
import { pool } from './db.js';
import { startExpirationWorker } from './expiration-worker.js';
import { MockPaymentProvider } from './payment-provider.js';
import { startRecoveryWorker } from './recovery-worker.js';

const paymentProvider = new MockPaymentProvider();
const app = buildApp({ paymentProvider });
const port = Number(process.env.PORT ?? 3000);
const expirationWorker = startExpirationWorker(pool);
const recoveryWorker = startRecoveryWorker(pool, paymentProvider);
app.addHook('onClose', async () => {
  expirationWorker.stop();
  recoveryWorker.stop();
  await pool.end();
});
await app.listen({ port, host: '0.0.0.0' });
