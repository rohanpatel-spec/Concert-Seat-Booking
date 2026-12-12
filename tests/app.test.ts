import { buildApp } from '../src/app.js';
import { describe, expect, it } from 'vitest';

describe('app scaffold', () => {
  it('responds to health checks without a user header', async () => {
    const app = buildApp();
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it('requires the X-User-Id header for non-health routes', async () => {
    const app = buildApp();
    const response = await app.inject({ method: 'GET', url: '/future-booking-route' });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it('allows browser CORS preflight without a user header', async () => {
    const app = buildApp();
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/events/example/seats',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'GET' },
    });
    expect(response.statusCode).not.toBe(401);
    await app.close();
  });
});
