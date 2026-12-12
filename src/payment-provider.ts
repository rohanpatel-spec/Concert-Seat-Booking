import { randomUUID } from 'node:crypto';

export type PaymentProviderStatus = 'unknown' | 'authorized' | 'captured' | 'declined' | 'timeout' | 'voided';
export type PaymentProviderBehavior = 'success' | 'decline' | 'timeout' | 'slow';

export type PaymentProvider = {
  authorize(key: string, amount: string): Promise<{ status: 'authorized' | 'declined' | 'timeout'; transactionId?: string }>;
  capture(key: string, amount: string): Promise<{ status: 'captured' | 'temporary_failure' | 'permanent_failure'; transactionId?: string }>;
  void(key: string): Promise<{ status: 'voided' }>;
  getStatus(key: string): Promise<{ status: PaymentProviderStatus; transactionId?: string }>;
};

type ProviderRecord = {
  status: PaymentProviderStatus;
  transactionId?: string;
};

export type MockPaymentProviderOptions = {
  behavior?: PaymentProviderBehavior;
  slowMs?: number;
};

/** In-memory provider used by the service and tests. Keys are idempotency keys. */
export class MockPaymentProvider implements PaymentProvider {
  private readonly records = new Map<string, ProviderRecord>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly behavior: PaymentProviderBehavior;
  private readonly slowMs: number;

  constructor(options: MockPaymentProviderOptions = {}) {
    this.behavior = options.behavior ?? (process.env.MOCK_PAYMENT_BEHAVIOR as PaymentProviderBehavior | undefined) ?? 'success';
    this.slowMs = options.slowMs ?? Number(process.env.MOCK_PAYMENT_SLOW_MS ?? 1000);
  }

  private behaviorFor(key: string): PaymentProviderBehavior {
    const prefix = key.split(':', 1)[0];
    return ['success', 'decline', 'timeout', 'slow'].includes(prefix)
      ? prefix as PaymentProviderBehavior
      : this.behavior;
  }

  private async delayIfSlow(key: string) {
    if (this.behaviorFor(key) === 'slow') await new Promise((resolve) => setTimeout(resolve, this.slowMs));
  }

  private async withKeyLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.inFlight.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.inFlight.set(key, current);
    try {
      return await current;
    } finally {
      if (this.inFlight.get(key) === current) this.inFlight.delete(key);
    }
  }

  async authorize(key: string, _amount: string) {
    return this.withKeyLock(key, () => this.authorizeOnce(key));
  }

  private async authorizeOnce(key: string) {
    const existing = this.records.get(key);
    if (existing) {
      if (existing.status === 'authorized') return { status: 'authorized' as const, transactionId: existing.transactionId };
      if (existing.status === 'declined') return { status: 'declined' as const };
      if (existing.status === 'timeout') return { status: 'timeout' as const };
      if (existing.status === 'voided' || existing.status === 'captured') return { status: 'declined' as const };
    }

    await this.delayIfSlow(key);
    const behavior = this.behaviorFor(key);
    if (behavior === 'decline') {
      this.records.set(key, { status: 'declined' });
      return { status: 'declined' as const };
    }
    if (behavior === 'timeout') {
      this.records.set(key, { status: 'timeout' });
      return { status: 'timeout' as const };
    }

    const transactionId = randomUUID();
    this.records.set(key, { status: 'authorized', transactionId });
    return { status: 'authorized' as const, transactionId };
  }

  async capture(key: string, _amount: string) {
    return this.withKeyLock(key, () => this.captureOnce(key));
  }

  private async captureOnce(key: string) {
    const existing = this.records.get(key);
    if (existing?.status === 'captured') return { status: 'captured' as const, transactionId: existing.transactionId };
    if (existing?.status !== 'authorized') {
      return { status: 'permanent_failure' as const };
    }

    await this.delayIfSlow(key);
    const behavior = this.behaviorFor(key);
    if (behavior === 'timeout') return { status: 'temporary_failure' as const };
    if (behavior === 'decline') return { status: 'permanent_failure' as const };

    this.records.set(key, { ...existing, status: 'captured' });
    return { status: 'captured' as const, transactionId: existing.transactionId };
  }

  async void(key: string) {
    return this.withKeyLock(key, async () => {
    const existing = this.records.get(key);
    if (existing?.status !== 'captured') this.records.set(key, { status: 'voided' });
    return { status: 'voided' as const };
    });
  }

  async getStatus(key: string) {
    return this.records.get(key) ?? { status: 'unknown' as const };
  }
}
