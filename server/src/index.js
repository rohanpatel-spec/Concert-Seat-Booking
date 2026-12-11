import 'dotenv/config'
import bcrypt from 'bcryptjs'
import cors from 'cors'
import { randomUUID } from 'node:crypto'
import express from 'express'
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import jwt from 'jsonwebtoken'
import { Server } from 'socket.io'

const JWT_SECRET = process.env.JWT_SECRET
if (!JWT_SECRET) throw new Error('JWT_SECRET is required in server/.env')
const USERS_FILE = new URL('../users.json', import.meta.url)
const VALID_ROLES = new Set(['auctioneer', 'bidder'])

const app = express()
const httpServer = createServer(app)
const io = new Server(httpServer, {
  cors: { origin: 'http://localhost:5173' },
})
const users = new Map()
const auctions = new Map()

async function loadUsers() {
  try {
    const savedUsers = JSON.parse(await readFile(USERS_FILE, 'utf8'))
    if (!Array.isArray(savedUsers)) throw new Error('server/users.json must contain an array')
    for (const user of savedUsers) {
      if (typeof user?.username === 'string' && typeof user?.passwordHash === 'string') {
        users.set(user.username.toLowerCase(), {
          username: user.username,
          passwordHash: user.passwordHash,
          role: VALID_ROLES.has(user.role) ? user.role : 'bidder',
        })
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function saveUsers() {
  const savedUsers = [...users.values()].map(({ username, passwordHash, role }) => ({
    username,
    passwordHash,
    role,
  }))
  await writeFile(USERS_FILE, `${JSON.stringify(savedUsers, null, 2)}\n`, 'utf8')
}

app.use(cors({ origin: 'http://localhost:5173' }))
app.use(express.json())
app.get('/health', (_req, res) => res.json({ ok: true }))

function createToken(username, role) {
  return jwt.sign({ username, role }, JWT_SECRET, { expiresIn: '2h' })
}

function validateCredentials(username, password) {
  if (typeof username !== 'string' || !username.trim()) return 'Username is required'
  if (typeof password !== 'string' || password.length < 6) {
    return 'Password must be at least 6 characters'
  }
  return null
}

function auctionRoom(id) {
  return `auction:${id}`
}

function currentBid(auction) {
  return auction.highestBid ?? auction.startingPrice
}

function getAuctionState(auction) {
  return {
    ...auction,
    currentBid: currentBid(auction),
    serverNow: Date.now(),
    history: [...auction.history],
  }
}

function getAuctionList() {
  return {
    serverNow: Date.now(),
    auctions: [...auctions.values()].map((auction) => ({
      id: auction.id,
      title: auction.title,
      startingPrice: auction.startingPrice,
      highestBid: auction.highestBid,
      currentBid: currentBid(auction),
      highestBidder: auction.highestBidder,
      endsAt: auction.endsAt,
      ended: auction.ended,
    })),
  }
}

function broadcastAuctionList() {
  io.emit('auctionList', getAuctionList())
}

function endAuction(id) {
  const auction = auctions.get(id)
  if (!auction || auction.ended) return
  auction.ended = true
  io.to(auctionRoom(id)).emit('auctionState', getAuctionState(auction))
  broadcastAuctionList()
}

function validateAuctionInput(payload) {
  const title = typeof payload?.title === 'string' ? payload.title.trim() : ''
  const startingPrice = payload?.startingPrice
  const durationMinutes = payload?.durationMinutes
  if (!title) return 'Item title is required'
  if (title.length > 200) return 'Item title must be 200 characters or fewer'
  if (!Number.isInteger(startingPrice) || startingPrice < 1) {
    return 'Starting price must be a whole number of at least 1'
  }
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1) {
    return 'Duration must be a whole number of at least 1 minute'
  }
  return null
}

app.post('/signup', async (req, res) => {
  const username = typeof req.body.username === 'string' ? req.body.username.trim() : ''
  const { password, role } = req.body
  const validationError = validateCredentials(username, password)
  if (validationError) return res.status(400).json({ error: validationError })
  if (!VALID_ROLES.has(role)) return res.status(400).json({ error: 'Role must be auctioneer or bidder' })
  if (users.has(username.toLowerCase())) {
    return res.status(409).json({ error: 'Username is already taken' })
  }

  const passwordHash = await bcrypt.hash(password, 10)
  const key = username.toLowerCase()
  if (users.has(key)) {
    return res.status(409).json({ error: 'Username is already taken' })
  }

  users.set(key, { username, passwordHash, role })
  try {
    await saveUsers()
  } catch (error) {
    users.delete(key)
    console.error('Could not save users:', error)
    return res.status(500).json({ error: 'Could not create user' })
  }
  return res.status(201).json({ token: createToken(username, role), username, role })
})

app.post('/login', async (req, res) => {
  const username = typeof req.body.username === 'string' ? req.body.username.trim() : ''
  const { password } = req.body
  const validationError = validateCredentials(username, password)
  if (validationError) return res.status(400).json({ error: validationError })

  const user = users.get(username.toLowerCase())
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ error: 'Invalid username or password' })
  }
  return res.json({ token: createToken(user.username, user.role), username: user.username, role: user.role })
})

io.use((socket, next) => {
  const token = socket.handshake.auth?.token
  if (!token) return next(new Error('Authentication required'))
  try {
    const decoded = jwt.verify(token, JWT_SECRET)
    const role = decoded.role || 'bidder'
    if (typeof decoded.username !== 'string' || !VALID_ROLES.has(role)) {
      return next(new Error('Invalid token claims'))
    }
    socket.data.username = decoded.username
    socket.data.role = role
    return next()
  } catch {
    return next(new Error('Invalid or expired token'))
  }
})

io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.data.username} (${socket.id})`)
  socket.emit('auctionList', getAuctionList())

  socket.on('createAuction', (payload, acknowledge) => {
    if (socket.data.role !== 'auctioneer') {
      acknowledge?.({ ok: false, error: 'Only auctioneers can create auctions' })
      return
    }
    const validationError = validateAuctionInput(payload)
    if (validationError) {
      acknowledge?.({ ok: false, error: validationError })
      return
    }

    const auction = {
      id: randomUUID(),
      title: payload.title.trim(),
      startingPrice: payload.startingPrice,
      durationMinutes: payload.durationMinutes,
      highestBid: null,
      highestBidder: null,
      bidSequence: 0,
      lastBid: null,
      endsAt: Date.now() + payload.durationMinutes * 60 * 1000,
      ended: false,
      history: [],
    }
    auctions.set(auction.id, auction)
    setTimeout(() => endAuction(auction.id), payload.durationMinutes * 60 * 1000)
    broadcastAuctionList()
    acknowledge?.({ ok: true, auction: getAuctionState(auction) })
  })

  socket.on('joinAuction', (id, acknowledge) => {
    const auction = auctions.get(id)
    if (!auction) {
      acknowledge?.({ ok: false, error: 'Auction not found' })
      return
    }
    if (socket.data.auctionId) socket.leave(auctionRoom(socket.data.auctionId))
    socket.join(auctionRoom(id))
    socket.data.auctionId = id
    socket.emit('auctionState', getAuctionState(auction))
    acknowledge?.({ ok: true })
  })

  socket.on('bid', (payload, acknowledge) => {
    if (socket.data.role !== 'bidder') {
      acknowledge?.({ ok: false, error: 'Only bidders can place bids' })
      return
    }
    const auction = auctions.get(socket.data.auctionId)
    if (!auction) {
      acknowledge?.({ ok: false, error: 'Select an auction first' })
      return
    }
    const amount = payload?.amount
    if (Date.now() >= auction.endsAt || auction.ended) {
      endAuction(auction.id)
      acknowledge?.({ ok: false, error: 'The auction has ended' })
      return
    }
    const minimum = auction.highestBid === null ? auction.startingPrice : auction.highestBid + 1
    if (!Number.isInteger(amount) || amount < minimum) {
      acknowledge?.({ ok: false, error: `Bid must be a whole number of at least ${minimum}` })
      return
    }

    const time = Date.now()
    auction.highestBid = amount
    auction.highestBidder = socket.data.username
    auction.bidSequence += 1
    auction.lastBid = { sequence: auction.bidSequence, timestamp: time }
    auction.history.push({ sequence: auction.bidSequence, username: socket.data.username, amount, time })

    const state = getAuctionState(auction)
    io.to(auctionRoom(auction.id)).emit('auctionState', state)
    broadcastAuctionList()
    acknowledge?.({ ok: true, state })
  })

  socket.on('disconnect', () => console.log(`Client disconnected: ${socket.id}`))
})

const PORT = Number(process.env.PORT) || 3001
await loadUsers()
console.log(`Loaded ${users.size} user${users.size === 1 ? '' : 's'}`)
httpServer.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`))
