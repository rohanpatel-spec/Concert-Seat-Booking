# Live Auction Bidding Platform

## Features

- Signup and login with bcrypt password hashing, persisted in `server/users.json`.
- Signup roles: `auctioneer` or `bidder`; the saved role is included in JWTs and displayed after login.
- JWT authentication with tokens that expire after two hours.
- Authenticated Socket.IO connections.
- In-memory multiple auctions created by auctioneers with a server-controlled countdown per auction.
- Whole-number bids from bidders, live highest-bid updates, winner display, and per-auction bid history.
- A simultaneous-bid test in `server/test-bids.js` that creates an auction first.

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

## Auctions and simultaneous bids

Auctioneers create auctions with a title, whole-number starting price, and whole-number duration in minutes. Each auction starts immediately and has its own timer, history, winner, bid sequence, and Socket.IO room. Clients receive list updates globally and join one auction room for detailed state; switching auctions leaves the previous room.

Each bid is handled on the server. The server checks that the bidder has selected an open auction and that the amount is a whole number at least the starting price for the first bid, or higher than the current bid afterward. It then updates the bid and broadcasts the new state to that auction room and the updated list to everyone. The bid handler has no `await` between checking and updating, so Node processes competing handlers sequentially; the first valid bid processed wins and the other receives an error acknowledgement.

## Limitations and future improvements

Users persist in the local `server/users.json` file, but auctions, bids, and histories reset whenever the server restarts. Passwords are stored only as bcrypt hashes; the file is ignored by Git. Existing saved users without a role are treated as bidders. Roles currently control auction creation and bidding, but there are no admin controls. There is no database or cross-process shared auction state. Future improvements could add durable auction data, auction management, reconnect handling, production scaling, and stronger deployment configuration.
