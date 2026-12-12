# Concert Seat Booking

Concert seat booking service built with Node.js, TypeScript, Fastify, PostgreSQL (`pg`), Vitest, React, and Vite.

## Run it

```sh
cp .env.example .env
npm install
docker compose up -d postgres
npm run db:migrate
npm run db:seed
npm run dev
```

In another terminal:

```sh
cd client
npm install
npm run dev
```

The UI uses `VITE_API_URL` (default `http://localhost:3000`) and selects the first event unless `VITE_EVENT_ID` is set. `X-User-Id` is the authentication stand-in.

## Test

```sh
npm test
npm run build
cd client && npm run build && npx tsc --noEmit
```

The real-Postgres suite is separate:

```sh
npm run test:integration
```

It requires PostgreSQL at `DATABASE_URL` (default `postgres://postgres:postgres@localhost:5432/concert_booking`). The suite resets data between cases and covers concurrent holds, overlapping multi-seat requests, expiry, idempotent payment, decline/timeout, and crash recovery. In this workspace it is currently blocked when PostgreSQL is unavailable; the unit suite and TypeScript builds pass.

## API examples

```sh
curl -H "X-User-Id: demo-user" http://localhost:3000/events
curl -H "X-User-Id: demo-user" http://localhost:3000/events/EVENT_ID/seats
curl -H "X-User-Id: demo-user" http://localhost:3000/holds/current

curl -X POST http://localhost:3000/holds \
  -H "X-User-Id: demo-user" -H "Content-Type: application/json" \
  -d '{"eventId":"EVENT_ID","seatIds":["SEAT_ID"]}'

curl -X POST http://localhost:3000/holds/HOLD_ID/pay \
  -H "X-User-Id: demo-user" -H "Idempotency-Key: demo-payment-1"

curl -X DELETE -H "X-User-Id: demo-user" http://localhost:3000/holds/HOLD_ID
```

## State flow

```text
available -> held -> paying -> sold
     ^         |       |       |
     |         v       v       v
     +------ expired  failed  failed
```

Payment authorization and capture happen outside database transactions. Database row locks, conditional state claims, provider idempotency keys, and recovery workers prevent two owners or an unpaid confirmed seat. Expired holds are treated as available by the API even if the cleanup worker has not run.

The service uses a mock in-memory payment provider. It supports success, decline, timeout, and slow behavior through `MOCK_PAYMENT_BEHAVIOR` or an idempotency-key prefix such as `decline:demo`. Recovery state is durable in PostgreSQL; the mock provider itself is not a production payment gateway.

## UI behavior

The UI has a curved-stage venue map, section/row labels, distinct seat shapes and icons, a legend, a desktop summary panel, and a fixed mobile summary bar. It refreshes seats and the current hold every two seconds, restores a hold after refresh, reuses its payment idempotency key, and only shows confirmation after the server reports capture success.

## Trade-offs and gaps

- The login identity is deliberately only an `X-User-Id` header; real authentication and authorization are not built.
- The mock provider is process-local and is not a substitute for a durable external payment provider.
- The integration tests require a running PostgreSQL instance; Docker is not bundled into the test runner.
- The event catalog is minimal; the UI chooses the first event or a configured event ID.
- Browser-level viewport automation was not available in this workspace, so 360px, 768px, and 1440px are covered by responsive CSS but not claimed as automated browser test results.

## 50,000 seats / 500,000 users in 10 minutes — design proposals

- Waiting room with admission control and per-user rate limits before users reach the seat map.
- Cached, versioned seat-map reads with targeted invalidation instead of broadcasting all seat rows.
- Stateless API instances with PostgreSQL holds as the source of truth and short, indexed transactions.
- Contention-aware seat grouping, ordered locks, partitioning or sharding by event, and capacity testing at peak concurrency.
- Durable payment webhooks, provider reconciliation, idempotency storage, and an observable recovery queue.
- Abuse protection: bot detection, quotas, IP/device controls, audit logs, metrics, traces, and alerts.

The scale items above are proposals, not implemented features.
