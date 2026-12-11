import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { io } from 'socket.io-client'
import './style.css'

const socket = io('http://localhost:3001', { autoConnect: false })
const API_URL = 'http://localhost:3001'

function App() {
  const [mode, setMode] = useState('login')
  const [username, setUsername] = useState(() => sessionStorage.getItem('username') || '')
  const [role, setRole] = useState(() => sessionStorage.getItem('role') || 'bidder')
  const [formUsername, setFormUsername] = useState('')
  const [password, setPassword] = useState('')
  const [formRole, setFormRole] = useState('bidder')
  const [auctionTitle, setAuctionTitle] = useState('')
  const [startingPrice, setStartingPrice] = useState('')
  const [durationMinutes, setDurationMinutes] = useState('')
  const [error, setError] = useState('')
  const [auctionError, setAuctionError] = useState('')
  const [bidError, setBidError] = useState('')
  const [bidAmount, setBidAmount] = useState('')
  const [auctions, setAuctions] = useState([])
  const [selectedAuctionId, setSelectedAuctionId] = useState('')
  const [auction, setAuction] = useState(null)
  const [clockOffset, setClockOffset] = useState(0)
  const [remainingMs, setRemainingMs] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [connected, setConnected] = useState(socket.connected)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isCreating, setIsCreating] = useState(false)
  const [isSelecting, setIsSelecting] = useState(false)
  const [isBidding, setIsBidding] = useState(false)

  useEffect(() => {
    const onConnect = () => setConnected(true)
    const onDisconnect = () => setConnected(false)
    const onConnectError = (connectError) => {
      setConnected(false)
      setError(connectError.message)
    }
    const onAuctionList = (nextList) => {
      setClockOffset(nextList.serverNow - Date.now())
      setAuctions(nextList.auctions)
    }
    const onAuctionState = (nextAuction) => setAuction(nextAuction)

    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('connect_error', onConnectError)
    socket.on('auctionList', onAuctionList)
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
      socket.off('auctionList', onAuctionList)
      socket.off('auctionState', onAuctionState)
    }
  }, [username])

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(interval)
  }, [])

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
    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_URL}/${mode === 'signup' ? 'signup' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: formUsername, password, ...(mode === 'signup' && { role: formRole }) }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Authentication failed')

      sessionStorage.setItem('token', data.token)
      sessionStorage.setItem('username', data.username)
      sessionStorage.setItem('role', data.role)
      setUsername(data.username)
      setRole(data.role)
      setFormUsername('')
      setPassword('')
    } catch (submitError) {
      setError(submitError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  function logout() {
    socket.disconnect()
    sessionStorage.clear()
    setUsername('')
    setRole('bidder')
    setConnected(false)
    setAuction(null)
    setAuctions([])
    setSelectedAuctionId('')
    setRemainingMs(0)
    setBidAmount('')
    setBidError('')
  }

  function submitBid(event) {
    event.preventDefault()
    setBidError('')
    setIsBidding(true)
    const amount = Number(bidAmount)
    socket.emit('bid', { amount }, (response) => {
      if (!response?.ok) setBidError(response?.error || 'Bid was rejected')
      else setBidAmount('')
      setIsBidding(false)
    })
  }

  function selectAuction(id) {
    setAuctionError('')
    setBidError('')
    setIsSelecting(true)
    setSelectedAuctionId(id)
    socket.emit('joinAuction', id, (response) => {
      if (!response?.ok) setAuctionError(response?.error || 'Could not select auction')
      setIsSelecting(false)
    })
  }

  function createAuction(event) {
    event.preventDefault()
    setAuctionError('')
    setIsCreating(true)
    socket.emit('createAuction', {
      title: auctionTitle,
      startingPrice: Number(startingPrice),
      durationMinutes: Number(durationMinutes),
    }, (response) => {
      if (!response?.ok) {
        setAuctionError(response?.error || 'Could not create auction')
        setIsCreating(false)
        return
      }
      setAuctionTitle('')
      setStartingPrice('')
      setDurationMinutes('')
      selectAuction(response.auction.id)
      setIsCreating(false)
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

  function timeLeft(endsAt) {
    return Math.max(0, endsAt - (now + clockOffset))
  }

  if (!username) {
    return (
      <main className="auth-shell">
        <section className="auth-card" aria-labelledby="auth-title">
          <div className="brand-mark">LA</div>
          <p className="eyebrow">Real-time marketplace</p>
          <h1 id="auth-title">Live Auction</h1>
          <p className="muted">{mode === 'signup' ? 'Create your account to join the room.' : 'Sign in to follow live auctions.'}</p>
          <form onSubmit={submit}>
            <label htmlFor="auth-username">Username</label>
            <input id="auth-username" value={formUsername} onChange={(event) => setFormUsername(event.target.value)} placeholder="Enter your username" autoComplete="username" />
            <label htmlFor="auth-password">Password</label>
            <input id="auth-password" value={password} onChange={(event) => setPassword(event.target.value)} type="password" placeholder="At least 6 characters" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
            {mode === 'signup' && (
              <>
                <label htmlFor="auth-role">Account role</label>
                <select id="auth-role" value={formRole} onChange={(event) => setFormRole(event.target.value)}>
                  <option value="bidder">Bidder</option>
                  <option value="auctioneer">Auctioneer</option>
                </select>
              </>
            )}
            <button className="primary-button" type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Log in'}
            </button>
          </form>
          {error && <p className="feedback error" role="alert">{error}</p>}
          <button className="link-button" onClick={() => { setMode(mode === 'signup' ? 'login' : 'signup'); setError('') }}>
            {mode === 'signup' ? 'Already have an account? Log in' : 'Need an account? Sign up'}
          </button>
        </section>
      </main>
    )
  }

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="app-brand"><span className="brand-mark small">LA</span><span>Live Auction</span></div>
        <div className="header-actions">
          <div className="user-summary"><strong>{username}</strong><span className="role-chip">{role}</span></div>
          <span className={connected ? 'status connected' : 'status disconnected'}><span className="status-dot" />{connected ? 'Connected' : 'Disconnected'}</span>
          <button className="secondary-button compact" onClick={logout}>Logout</button>
        </div>
      </header>
      {error && <p className="feedback error" role="alert">{error}</p>}
      {role === 'auctioneer' && (
        <section className="auction-card create-panel">
          <h2>Create auction</h2>
          <form onSubmit={createAuction}>
            <label htmlFor="auction-title">Item title</label>
            <input id="auction-title" value={auctionTitle} onChange={(event) => setAuctionTitle(event.target.value)} placeholder="Item title" />
            <label htmlFor="starting-price">Starting price</label>
            <input id="starting-price" type="number" min="1" step="1" value={startingPrice} onChange={(event) => setStartingPrice(event.target.value)} placeholder="Starting price" />
            <label htmlFor="duration-minutes">Duration in minutes</label>
            <input id="duration-minutes" type="number" min="1" step="1" value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} placeholder="Duration in minutes" />
            <button className="primary-button" type="submit" disabled={!connected || isCreating}>{isCreating ? 'Creating…' : 'Create auction'}</button>
          </form>
        </section>
      )}
      {auctionError && <p className="feedback error" role="alert">{auctionError}</p>}
      <section className="auction-card auction-list-panel">
        <h2>Auctions</h2>
        {auctions.length === 0 ? <p>No auctions yet</p> : (
          <div className="auction-list">
            {auctions.map((item) => (
              <button
                className={selectedAuctionId === item.id ? 'auction-list-item selected' : 'auction-list-item'}
                key={item.id}
                onClick={() => selectAuction(item.id)}
              >
                <span className="auction-item-top"><strong>{item.title}</strong><span className={item.ended ? 'badge ended-badge' : 'badge live-badge'}>{item.ended ? 'ENDED' : 'LIVE'}</span></span>
                <span className="auction-item-bid">${item.currentBid}</span>
                <span className="auction-item-label">Highest bid</span>
                <span className={!item.ended && timeLeft(item.endsAt) <= 10000 ? 'auction-item-time urgent-text' : 'auction-item-time'}>{item.ended ? 'Auction ended' : `${formatCountdown(timeLeft(item.endsAt))} left`}</span>
              </button>
            ))}
          </div>
        )}
      </section>
      {auction && (
        <section className="auction-card detail-panel">
          <h2>{auction.title}</h2>
          <p className={auction.ended ? 'ended' : timeLeft(auction.endsAt) <= 10000 ? 'countdown urgent-text' : 'countdown'}>
            {auction.ended ? 'Auction ended' : `Time left: ${formatCountdown(timeLeft(auction.endsAt))}`}
          </p>
          <div className="progress-track" aria-label="Time remaining"><span className={timeLeft(auction.endsAt) <= 10000 ? 'progress-fill urgent' : 'progress-fill'} style={{ width: `${auction.ended ? 0 : Math.min(100, (timeLeft(auction.endsAt) / (auction.durationMinutes * 60000)) * 100)}%` }} /></div>
          <div key={auction.currentBid} className="bid-hero">
            <span>Current highest bid</span>
            <strong>${auction.currentBid}</strong>
            <span>{auction.highestBidder ? `Leading: ${auction.highestBidder}` : `Starting price: $${auction.startingPrice}`}</span>
          </div>
          {role === 'bidder' && auction.history.some((bid) => bid.username === username) && <p className="bidder-status">{auction.highestBidder === username ? "You're leading" : "You've been outbid"}</p>}
          {auction.ended && (
            <div className="winner-banner">
              <span className="trophy" aria-hidden="true">🏆</span>
              <span>Winner: <strong>{auction.highestBidder || 'No winner'}</strong></span>
              {auction.highestBidder && <> — final amount: <strong>${auction.highestBid}</strong></>}
            </div>
          )}
          <form onSubmit={submitBid}>
            <label htmlFor="bid-amount">Your bid</label>
            <input
              type="number"
              min={auction.highestBid === null ? auction.startingPrice : auction.highestBid + 1}
              step="1"
              value={bidAmount}
              onChange={(event) => setBidAmount(event.target.value)}
              placeholder={`Bid at least $${auction.currentBid}`}
              disabled={!connected || role !== 'bidder' || auction.ended || timeLeft(auction.endsAt) <= 0}
            />
            <div className="quick-bids" aria-label="Quick bid amounts">
              {[10, 50, 100].map((increment) => <button key={increment} type="button" onClick={() => setBidAmount(String(auction.currentBid + increment))} disabled={!connected || auction.ended || timeLeft(auction.endsAt) <= 0}>+{increment}</button>)}
            </div>
            <button className="primary-button" type="submit" disabled={!connected || role !== 'bidder' || auction.ended || timeLeft(auction.endsAt) <= 0 || isBidding}>{isBidding ? 'Submitting…' : 'Place bid'}</button>
          </form>
          {role === 'auctioneer' && <p className="notice">Auctioneers cannot place bids.</p>}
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
    </main>
  )
}

createRoot(document.getElementById('root')).render(
  <StrictMode><App /></StrictMode>,
)
