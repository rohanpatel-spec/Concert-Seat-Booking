# Live Auction Bidding Platform

## Features

- In-memory signup and login with bcrypt password hashing.
- JWT authentication with tokens that expire after two hours.
- Authenticated Socket.IO connections.
- One live auction item with a two-minute server-controlled countdown.
- Whole-number bids, live highest-bid updates, winner display, and bid history.
- A simultaneous-bid test in `server/test-bids.js`.

## Tech stack

React with Vite, JavaScript, Node.js, Express, Socket.IO, bcryptjs, and jsonwebtoken.

## Setup

Install dependencies:

```bash
cd server
npm install
cd ../client
npm install
```

Create `server/.env`:

```env
JWT_SECRET=replace-with-a-long-random-secret
```

Start the server:

```bash
cd server
npm run dev
```

Start the client in another terminal:

```bash
cd client
npm run dev
```

Open `http://localhost:5173`.

To run the simultaneous-bid test while the server is running:

```bash
cd server
node test-bids.js
```

The test creates two unique users, reads the current auction state, submits the same higher bid from both sockets without awaiting either request, and prints both acknowledgements. It prints `PASS` only when exactly one bid is accepted.

## Simultaneous bids

Each bid is handled on the server. The server checks that the auction is still open and that the amount is a whole number higher than the current highest bid. It then updates the bid and broadcasts the new state. The bid handler has no `await` between checking and updating, so Node processes competing handlers sequentially; the first valid bid processed wins and the other receives an error acknowledgement.

## Limitations and future improvements

Data is stored only in memory, so users, bids, and the auction reset whenever the server restarts. There is one hard-coded auction item, no admin controls, and no persistent database. The current setup runs as one server instance; production scaling would need shared state and coordinated auction timing. Future improvements could add multiple auctions, durable storage, administration, reconnect handling, and stronger production deployment configuration.
