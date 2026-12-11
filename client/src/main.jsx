import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { io } from 'socket.io-client'
import './style.css'

const socket = io('http://localhost:3001', { autoConnect: false })
const API_URL = 'http://localhost:3001'

function App() {
  const [mode, setMode] = useState('login')
  const [username, setUsername] = useState(() => sessionStorage.getItem('username') || '')
  const [formUsername, setFormUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [bidError, setBidError] = useState('')
  const [bidAmount, setBidAmount] = useState('')
  const [auction, setAuction] = useState(null)
  const [clockOffset, setClockOffset] = useState(0)
  const [remainingMs, setRemainingMs] = useState(0)
  const [connected, setConnected] = useState(socket.connected)

  useEffect(() => {
    const onConnect = () => setConnected(true)
    const onDisconnect = () => setConnected(false)
    const onConnectError = (connectError) => {
      setConnected(false)
      setError(connectError.message)
    }
    const onAuctionState = (nextAuction) => {
      setClockOffset(nextAuction.serverNow - Date.now())
      setAuction(nextAuction)
    }

    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('connect_error', onConnectError)
    socket.on('auctionState', onAuctionState)

    const token = sessionStorage.getItem('token')
    if (token && username) {
      socket.auth = { token }
      socket.connect()
    }

    return () => {
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('connect_error', onConnectError)
      socket.off('auctionState', onAuctionState)
    }
  }, [username])

  useEffect(() => {
    if (!auction) return undefined
    const updateRemaining = () => {
      setRemainingMs(Math.max(0, auction.endsAt - (Date.now() + clockOffset)))
    }
    updateRemaining()
    const interval = window.setInterval(updateRemaining, 100)
    return () => window.clearInterval(interval)
  }, [auction, clockOffset])

  async function submit(event) {
    event.preventDefault()
    setError('')
    try {
      const response = await fetch(`${API_URL}/${mode === 'signup' ? 'signup' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: formUsername, password }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Authentication failed')

      sessionStorage.setItem('token', data.token)
      sessionStorage.setItem('username', data.username)
      setUsername(data.username)
      setFormUsername('')
      setPassword('')
    } catch (submitError) {
      setError(submitError.message)
    }
  }

  function logout() {
    socket.disconnect()
    sessionStorage.clear()
    setUsername('')
    setConnected(false)
    setAuction(null)
    setRemainingMs(0)
    setBidAmount('')
    setBidError('')
  }

  function submitBid(event) {
    event.preventDefault()
    setBidError('')
    const amount = Number(bidAmount)
    socket.emit('bid', { amount }, (response) => {
      if (!response?.ok) setBidError(response?.error || 'Bid was rejected')
      else setBidAmount('')
    })
  }

  function formatCountdown(milliseconds) {
    const totalSeconds = Math.ceil(milliseconds / 1000)
    const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0')
    const seconds = (totalSeconds % 60).toString().padStart(2, '0')
    return `${minutes}:${seconds}`
  }

  function formatBidTime(timestamp) {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
    })
  }

  if (!username) {
    return (
      <main>
        <h1>Live Auction</h1>
        <h2>{mode === 'signup' ? 'Create account' : 'Log in'}</h2>
        <form onSubmit={submit}>
          <input value={formUsername} onChange={(event) => setFormUsername(event.target.value)} placeholder="Username" autoComplete="username" />
          <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" placeholder="Password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
          <button type="submit">{mode === 'signup' ? 'Sign up' : 'Log in'}</button>
        </form>
        {error && <p className="error">{error}</p>}
        <button className="link-button" onClick={() => { setMode(mode === 'signup' ? 'login' : 'signup'); setError('') }}>
          {mode === 'signup' ? 'Already have an account? Log in' : 'Need an account? Sign up'}
        </button>
      </main>
    )
  }

  return (
    <main>
      <h1>Live Auction</h1>
      <p>Signed in as <strong>{username}</strong></p>
      <p className={connected ? 'connected' : 'disconnected'}>
        {connected ? 'Connected' : 'Disconnected'}
      </p>
      {error && <p className="error">{error}</p>}
      {auction && (
        <section className="auction-card">
          <h2>{auction.title}</h2>
          <p className={auction.ended ? 'ended' : 'countdown'}>
            {auction.ended ? 'Auction ended' : `Time left: ${formatCountdown(remainingMs)}`}
          </p>
          <p>Highest bid: <strong>${auction.highestBid}</strong></p>
          <p>Highest bidder: <strong>{auction.highestBidder || 'No bids yet'}</strong></p>
          {auction.ended && (
            <p className="winner">
              Winner: <strong>{auction.highestBidder || 'No winner'}</strong>
              {auction.highestBidder && <> — final amount: <strong>${auction.highestBid}</strong></>}
            </p>
          )}
          <form onSubmit={submitBid}>
            <input
              type="number"
              min={auction.highestBid + 1}
              step="1"
              value={bidAmount}
              onChange={(event) => setBidAmount(event.target.value)}
              placeholder={`Bid more than $${auction.highestBid}`}
              disabled={!connected || auction.ended || remainingMs <= 0}
            />
            <button type="submit" disabled={!connected || auction.ended || remainingMs <= 0}>Place bid</button>
          </form>
          {bidError && <p className="error">{bidError}</p>}
          <div className="history">
            <h3>Bid history</h3>
            {auction.history.length === 0 ? <p>No bids yet</p> : (
              <ul>
                {[...auction.history].reverse().map((bid) => (
                  <li key={bid.sequence}>
                    #{bid.sequence} <strong>{bid.username}</strong> bid ${bid.amount} <small>{formatBidTime(bid.time)}</small>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
      <button onClick={logout}>Log out</button>
    </main>
  )
}

createRoot(document.getElementById('root')).render(
  <StrictMode><App /></StrictMode>,
)
