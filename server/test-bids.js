import { io } from 'socket.io-client'

const serverUrl = process.env.SERVER_URL || 'http://localhost:3001'
const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`
const users = [
  { username: `auctioneer_${suffix}`, password: 'testpass123', role: 'auctioneer' },
  { username: `bid_test_a_${suffix}`, password: 'testpass123', role: 'bidder' },
  { username: `bid_test_b_${suffix}`, password: 'testpass123', role: 'bidder' },
]

async function signUp(user) {
  const response = await fetch(`${serverUrl}/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(user),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(`Signup failed for ${user.username}: ${data.error}`)
  return data
}

function connect(token) {
  const socket = io(serverUrl, { auth: { token } })
  const list = new Promise((resolve, reject) => {
    socket.once('auctionList', resolve)
    socket.once('connect_error', reject)
  })
  return { socket, list }
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve))
}

function sendBid(socket, amount) {
  return new Promise((resolve) => socket.emit('bid', { amount }, resolve))
}

let sockets = []

try {
  const signedUpUsers = []
  for (const user of users) signedUpUsers.push(await signUp(user))
  const [auctioneerUser, firstUser, secondUser] = signedUpUsers
  const auctioneer = connect(auctioneerUser.token)
  const first = connect(firstUser.token)
  const second = connect(secondUser.token)
  sockets = [auctioneer.socket, first.socket, second.socket]

  await Promise.all([auctioneer.list, first.list, second.list])
  const created = await emitWithAck(auctioneer.socket, 'createAuction', {
    title: `Concurrency test ${suffix}`,
    startingPrice: 100,
    durationMinutes: 2,
  })
  if (!created.ok) throw new Error(`Auction creation failed: ${created.error}`)

  const firstStatePromise = new Promise((resolve) => first.socket.once('auctionState', resolve))
  const secondStatePromise = new Promise((resolve) => second.socket.once('auctionState', resolve))
  const firstJoin = emitWithAck(first.socket, 'joinAuction', created.auction.id)
  const secondJoin = emitWithAck(second.socket, 'joinAuction', created.auction.id)
  const [firstJoinResponse, secondJoinResponse, firstState, secondState] = await Promise.all([
    firstJoin,
    secondJoin,
    firstStatePromise,
    secondStatePromise,
  ])
  if (!firstJoinResponse.ok || !secondJoinResponse.ok) throw new Error('Could not join created auction')

  const highestBid = Math.max(firstState.currentBid, secondState.currentBid)
  const amount = highestBid + 100

  // Emit both bids before awaiting either acknowledgement.
  const firstResponse = sendBid(first.socket, amount)
  const secondResponse = sendBid(second.socket, amount)
  const responses = await Promise.all([firstResponse, secondResponse])
  const accepted = responses.filter((response) => response.ok).length

  console.log('Bid responses:')
  console.log(JSON.stringify(responses, null, 2))
  console.log(accepted === 1 ? 'PASS' : 'FAIL')
  process.exitCode = accepted === 1 ? 0 : 1
} catch (error) {
  console.error(`FAIL: ${error.message}`)
  process.exitCode = 1
} finally {
  sockets.forEach((socket) => socket.disconnect())
}
