import { io } from 'socket.io-client'

const serverUrl = process.env.SERVER_URL || 'http://localhost:3001'
const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`
const users = [
  { username: `bid_test_a_${suffix}`, password: 'testpass123' },
  { username: `bid_test_b_${suffix}`, password: 'testpass123' },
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
  const state = new Promise((resolve, reject) => {
    socket.once('auctionState', resolve)
    socket.once('connect_error', reject)
  })
  return { socket, state }
}

function sendBid(socket, amount) {
  return new Promise((resolve) => socket.emit('bid', { amount }, resolve))
}

let sockets = []

try {
  const [firstUser, secondUser] = await Promise.all(users.map(signUp))
  const first = connect(firstUser.token)
  const second = connect(secondUser.token)
  sockets = [first.socket, second.socket]

  const [firstState, secondState] = await Promise.all([first.state, second.state])
  const highestBid = Math.max(firstState.highestBid, secondState.highestBid)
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
