import 'dotenv/config';
import { buildApp } from './app.js';
import { db } from './db.js';
import { startExpirationWorker } from './expiration-worker.js';
import { MockPaymentProvider } from './payment-provider.js';
import { startRecoveryWorker } from './recovery-worker.js';

const paymentProvider = new MockPaymentProvider();
const app = buildApp({ paymentProvider });
const port = Number(process.env.PORT ?? 3000);
const expirationWorker = startExpirationWorker(db);
const recoveryWorker = startRecoveryWorker(db, paymentProvider);
app.addHook('onClose', async () => {
  expirationWorker.stop();
  recoveryWorker.stop();
  db.close();
});
await app.listen({ port, host: '0.0.0.0' });
