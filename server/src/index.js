import 'dotenv/config'
import bcrypt from 'bcryptjs'
import cors from 'cors'
import express from 'express'
import { createServer } from 'node:http'
import jwt from 'jsonwebtoken'
import { Server } from 'socket.io'

const JWT_SECRET = process.env.JWT_SECRET
if (!JWT_SECRET) throw new Error('JWT_SECRET is required in server/.env')

const app = express()
const httpServer = createServer(app)
const io = new Server(httpServer, {
  cors: { origin: 'http://localhost:5173' },
})
const users = new Map()
const AUCTION_DURATION_MS = 2 * 60 * 1000
const auction = {
  title: 'Vintage Camera',
  startingPrice: 100,
  highestBid: 100,
  highestBidder: null,
  bidSequence: 0,
  lastBid: null,
  endsAt: Date.now() + AUCTION_DURATION_MS,
  ended: false,
  history: [],
}

app.use(cors({ origin: 'http://localhost:5173' }))
app.use(express.json())
app.get('/health', (_req, res) => res.json({ ok: true }))

function createToken(username) {
  return jwt.sign({ username }, JWT_SECRET, { expiresIn: '2h' })
}

function validateCredentials(username, password) {
  if (typeof username !== 'string' || !username.trim()) return 'Username is required'
  if (typeof password !== 'string' || password.length < 6) {
    return 'Password must be at least 6 characters'
  }
  return null
}

function getAuctionState() {
  return { ...auction, serverNow: Date.now(), history: [...auction.history] }
}

function endAuction() {
  if (auction.ended) return
  auction.ended = true
  io.emit('auctionState', getAuctionState())
}

app.post('/signup', async (req, res) => {
  const username = typeof req.body.username === 'string' ? req.body.username.trim() : ''
  const { password } = req.body
  const validationError = validateCredentials(username, password)
  if (validationError) return res.status(400).json({ error: validationError })
  if (users.has(username.toLowerCase())) {
    return res.status(409).json({ error: 'Username is already taken' })
  }

  const passwordHash = await bcrypt.hash(password, 10)
  users.set(username.toLowerCase(), { username, passwordHash })
  return res.status(201).json({ token: createToken(username), username })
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
  return res.json({ token: createToken(user.username), username: user.username })
})

io.use((socket, next) => {
  const token = socket.handshake.auth?.token
  if (!token) return next(new Error('Authentication required'))
  try {
    const { username } = jwt.verify(token, JWT_SECRET)
    socket.data.username = username
    return next()
  } catch {
    return next(new Error('Invalid or expired token'))
  }
})

io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.data.username} (${socket.id})`)
  socket.emit('auctionState', getAuctionState())

  socket.on('bid', (payload, acknowledge) => {
    const amount = payload?.amount
    if (Date.now() >= auction.endsAt || auction.ended) {
      endAuction()
      acknowledge?.({ ok: false, error: 'The auction has ended' })
      return
    }
    if (!Number.isInteger(amount) || amount <= auction.highestBid) {
      acknowledge?.({ ok: false, error: `Bid must be a whole number higher than ${auction.highestBid}` })
      return
    }

    const time = Date.now()
    auction.highestBid = amount
    auction.highestBidder = socket.data.username
    auction.bidSequence += 1
    auction.lastBid = {
      sequence: auction.bidSequence,
      timestamp: time,
    }
    auction.history.push({
      sequence: auction.bidSequence,
      username: socket.data.username,
      amount,
      time,
    })

    const state = getAuctionState()
    io.emit('auctionState', state)
    acknowledge?.({ ok: true, state })
  })

  socket.on('disconnect', () => console.log(`Client disconnected: ${socket.id}`))
})

setTimeout(endAuction, AUCTION_DURATION_MS)

const PORT = Number(process.env.PORT) || 3001
httpServer.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`))
