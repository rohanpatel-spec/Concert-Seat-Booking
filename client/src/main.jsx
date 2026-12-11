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
    const amount = Number(bidAmount)
    socket.emit('bid', { amount }, (response) => {
      if (!response?.ok) setBidError(response?.error || 'Bid was rejected')
      else setBidAmount('')
    })
  }

  function selectAuction(id) {
    setAuctionError('')
    setBidError('')
    setSelectedAuctionId(id)
    socket.emit('joinAuction', id, (response) => {
      if (!response?.ok) setAuctionError(response?.error || 'Could not select auction')
    })
  }

  function createAuction(event) {
    event.preventDefault()
    setAuctionError('')
    socket.emit('createAuction', {
      title: auctionTitle,
      startingPrice: Number(startingPrice),
      durationMinutes: Number(durationMinutes),
    }, (response) => {
      if (!response?.ok) {
        setAuctionError(response?.error || 'Could not create auction')
        return
      }
      setAuctionTitle('')
      setStartingPrice('')
      setDurationMinutes('')
      selectAuction(response.auction.id)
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
      <main>
        <h1>Live Auction</h1>
        <h2>{mode === 'signup' ? 'Create account' : 'Log in'}</h2>
        <form onSubmit={submit}>
          <input value={formUsername} onChange={(event) => setFormUsername(event.target.value)} placeholder="Username" autoComplete="username" />
          <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" placeholder="Password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
          {mode === 'signup' && (
            <select value={formRole} onChange={(event) => setFormRole(event.target.value)}>
              <option value="bidder">Bidder</option>
              <option value="auctioneer">Auctioneer</option>
            </select>
          )}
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
      <p>Role: <strong>{role}</strong></p>
      <p className={connected ? 'connected' : 'disconnected'}>
        {connected ? 'Connected' : 'Disconnected'}
      </p>
      {error && <p className="error">{error}</p>}
      {role === 'auctioneer' && (
        <section className="auction-card">
          <h2>Create auction</h2>
          <form onSubmit={createAuction}>
            <input value={auctionTitle} onChange={(event) => setAuctionTitle(event.target.value)} placeholder="Item title" />
            <input type="number" min="1" step="1" value={startingPrice} onChange={(event) => setStartingPrice(event.target.value)} placeholder="Starting price" />
            <input type="number" min="1" step="1" value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} placeholder="Duration in minutes" />
            <button type="submit" disabled={!connected}>Create auction</button>
          </form>
        </section>
      )}
      {auctionError && <p className="error">{auctionError}</p>}
      <section className="auction-card">
        <h2>Auctions</h2>
        {auctions.length === 0 ? <p>No auctions yet</p> : (
          <div className="auction-list">
            {auctions.map((item) => (
              <button
                className={selectedAuctionId === item.id ? 'auction-list-item selected' : 'auction-list-item'}
                key={item.id}
                onClick={() => selectAuction(item.id)}
              >
                <strong>{item.title}</strong>
                <span>Highest bid: ${item.currentBid}</span>
                <span>{item.ended ? 'Ended' : `Time left: ${formatCountdown(timeLeft(item.endsAt))}`}</span>
              </button>
            ))}
          </div>
        )}
      </section>
      {auction && (
        <section className="auction-card">
          <h2>{auction.title}</h2>
          <p className={auction.ended ? 'ended' : 'countdown'}>
            {auction.ended ? 'Auction ended' : `Time left: ${formatCountdown(timeLeft(auction.endsAt))}`}
          </p>
          <p>Starting price: <strong>${auction.startingPrice}</strong></p>
          <p>Highest bid: <strong>${auction.currentBid}</strong></p>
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
              min={auction.highestBid === null ? auction.startingPrice : auction.highestBid + 1}
              step="1"
              value={bidAmount}
              onChange={(event) => setBidAmount(event.target.value)}
              placeholder={`Bid at least $${auction.currentBid}`}
              disabled={!connected || role !== 'bidder' || auction.ended || timeLeft(auction.endsAt) <= 0}
            />
            <button type="submit" disabled={!connected || role !== 'bidder' || auction.ended || timeLeft(auction.endsAt) <= 0}>Place bid</button>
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
      <button onClick={logout}>Log out</button>
    </main>
  )
}

createRoot(document.getElementById('root')).render(
  <StrictMode><App /></StrictMode>,
)
