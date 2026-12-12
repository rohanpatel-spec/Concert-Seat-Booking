import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import './booking.css';

type Seat = { id: string; section: string; row: string; number: number; price: string; status: 'available' | 'held' | 'paying' | 'sold'; hold_id?: string | null };
type Hold = { id: string; event_id: string; status: 'active' | 'paying'; expires_at: string; seats: Seat[] };
type ApiError = Error & { code?: string; status?: number };
const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';
const EVENT_ID = import.meta.env.VITE_EVENT_ID ?? '';
const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

async function callApi<T>(path: string, user: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, { ...init, headers: { 'content-type': 'application/json', 'x-user-id': user, ...(init.headers ?? {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(body.error ?? 'Request failed') as ApiError; error.code = body.code; error.status = response.status; throw error; }
  return body as T;
}

function Booking() {
  const [user, setUser] = useState(() => localStorage.getItem('concert-user-id') ?? `guest-${newId().slice(0, 8)}`);
  const [eventId, setEventId] = useState(EVENT_ID);
  const [eventName, setEventName] = useState('The Indigo Room');
  const [seats, setSeats] = useState<Seat[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hold, setHold] = useState<Hold | null>(null);
  const [serverOffset, setServerOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [demo, setDemo] = useState<'success' | 'decline' | 'timeout'>('success');
  const [confirmed, setConfirmed] = useState<Seat[] | null>(null);
  const paymentKey = useRef<string | null>(null);
  const paymentBusy = useRef(false);
  const seatButtons = useRef<Record<string, HTMLButtonElement | null>>({});

  const refreshHold = useCallback(async () => {
    const data = await callApi<{ hold: { id: string; event_id: string; status: 'active' | 'paying' } | null; seats: Seat[]; expires_at: string | null; server_time: string }>('/holds/current', user);
    setServerOffset(Date.parse(data.server_time) - Date.now());
    if (data.hold && data.expires_at) {
      setHold({ ...data.hold, expires_at: data.expires_at, seats: data.seats });
      setSelected(new Set(data.seats.map((seat) => seat.id)));
      if (data.hold.status === 'paying') setPending(true);
    } else if (!pending) setHold(null);
  }, [pending, user]);

  const refreshSeats = useCallback(async (id: string, quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const data = await callApi<{ seats: Seat[] }>(`/events/${id}/seats`, user);
      setSeats(data.seats);
      setSelected((current) => {
        const lost = [...current].filter((seatId) => { const seat = data.seats.find((item) => item.id === seatId); return seat && seat.status !== 'available' && seat.hold_id !== hold?.id; });
        if (lost.length) setNotice('A selected seat was taken. Please choose another.');
        return new Set([...current].filter((seatId) => !lost.includes(seatId)));
      });
    } catch (caught) { setError((caught as Error).message); }
    finally { if (!quiet) setLoading(false); }
  }, [hold?.id, user]);

  useEffect(() => { localStorage.setItem('concert-user-id', user); }, [user]);
  useEffect(() => {
    async function initialLoad() {
      try {
        let id = eventId;
        if (!id) { const data = await callApi<{ events: Array<{ id: string; name: string }> }>('/events', user); id = data.events[0]?.id ?? ''; setEventId(id); setEventName(data.events[0]?.name ?? eventName); }
        if (!id) throw new Error('No event is available. Set VITE_EVENT_ID or seed the database.');
        await Promise.all([refreshSeats(id), refreshHold()]);
      } catch (caught) { setError((caught as Error).message); setLoading(false); }
    }
    void initialLoad();
  }, []);
  useEffect(() => { if (!eventId) return undefined; const timer = window.setInterval(() => { void refreshSeats(eventId, true); void refreshHold(); }, 2000); return () => window.clearInterval(timer); }, [eventId, refreshHold, refreshSeats]);

  const seatState = (seat: Seat) => selected.has(seat.id) ? 'selected' : hold?.seats.some((item) => item.id === seat.id) ? 'yours' : seat.status === 'sold' ? 'sold' : seat.status === 'held' || seat.status === 'paying' ? 'other' : 'available';
  const selectedTotal = [...selected].reduce((sum, seatId) => sum + Number(seats.find((seat) => seat.id === seatId)?.price ?? 0), 0);
  const timeLeft = hold ? Math.max(0, Date.parse(hold.expires_at) - (Date.now() + serverOffset)) : 0;
  const rows = useMemo(() => { const result = new Map<string, Seat[]>(); seats.forEach((seat) => { const key = `${seat.section} · ${seat.row}`; result.set(key, [...(result.get(key) ?? []), seat]); }); return [...result.entries()]; }, [seats]);

  function choose(seat: Seat) {
    if (hold || seatState(seat) === 'other' || seatState(seat) === 'sold') return;
    setSelected((current) => { const next = new Set(current); if (next.has(seat.id)) next.delete(seat.id); else if (next.size < 6) next.add(seat.id); else setNotice('Choose up to 6 seats.'); return next; });
  }
  function move(event: KeyboardEvent<HTMLButtonElement>, seat: Seat) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault(); const index = seats.findIndex((item) => item.id === seat.id); const next = seats[Math.max(0, Math.min(seats.length - 1, index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)))]; seatButtons.current[next.id]?.focus();
  }
  async function createHold() {
    if (!eventId || !selected.size || busy) return; setBusy(true); setError('');
    try { const data = await callApi<{ id: string; expires_at: string; server_time: string }>('/holds', user, { method: 'POST', body: JSON.stringify({ eventId, seatIds: [...selected] }) }); setServerOffset(Date.parse(data.server_time) - Date.now()); setHold({ id: data.id, event_id: eventId, status: 'active', expires_at: data.expires_at, seats: seats.filter((seat) => selected.has(seat.id)) }); setNotice('Seats held for 5 minutes.'); await refreshSeats(eventId, true); }
    catch (caught) { const failure = caught as ApiError; setError(failure.code === 'seat_taken' ? 'A selected seat was just taken.' : failure.message); await refreshSeats(eventId, true); }
    finally { setBusy(false); }
  }
  async function releaseHold() {
    if (!hold || busy) return; setBusy(true); try { await callApi(`/holds/${hold.id}`, user, { method: 'DELETE' }); setHold(null); setSelected(new Set()); setNotice('Your hold was released.'); await refreshSeats(eventId, true); } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  }
  const pay = useCallback(async () => {
    if (!hold || paymentBusy.current) return; paymentBusy.current = true; setBusy(true); if (!paymentKey.current) paymentKey.current = `${demo}:${newId()}`;
    try { const data = await callApi<{ status: string }>(`/holds/${hold.id}/pay`, user, { method: 'POST', headers: { 'Idempotency-Key': paymentKey.current } }); if (data.status === 'succeeded') { setConfirmed(hold.seats); setPending(false); setNotice('Payment confirmed. Your seats are yours.'); } else setPending(true); }
    catch (caught) { const failure = caught as ApiError; if (failure.code === 'payment_pending' || failure.status === 202 || failure.status === 504) setPending(true); else if (failure.code === 'payment_declined') { setPending(false); setHold(null); setSelected(new Set()); setError('Payment declined. Your seats were released.'); } else setError(failure.message); }
    finally { paymentBusy.current = false; setBusy(false); }
  }, [demo, hold, user]);
  useEffect(() => { if (!pending || !hold) return undefined; const timer = window.setInterval(() => void pay(), 2000); return () => window.clearInterval(timer); }, [hold, pay, pending]);

  return (
    <div className="booking-shell">
      <header className="booking-header"><div><p className="kicker">Tonight, under the lights</p><h1>{eventName}</h1><p className="subhead">Choose your view. We’ll protect your seats while you check out.</p></div><label className="guest-field">Guest ID<input value={user} onChange={(event) => setUser(event.target.value)} /></label></header>
      <main className="booking-layout">
        <section className="venue-card" aria-label="Concert seat map"><div className="stage">THE STAGE</div><p className="map-tip">Tap a seat to select it · Use arrow keys to move</p>{loading ? <div className="state-panel">Loading the room…</div> : seats.length === 0 ? <div className="state-panel">No seats are available.</div> : <div className="seat-map">{rows.map(([label, rowSeats], rowIndex) => <div className="seat-row" key={label} style={{ '--row-index': rowIndex } as CSSProperties}><span className="row-label">{label}</span>{rowSeats.map((seat) => { const state = seatState(seat); return <button key={seat.id} ref={(element) => { seatButtons.current[seat.id] = element; }} className={`seat seat-${state}`} disabled={state === 'other' || state === 'sold' || Boolean(hold)} aria-label={`${seat.section}, row ${seat.row}, seat ${seat.number}: ${state}`} onClick={() => choose(seat)} onKeyDown={(event) => move(event, seat)}><span>{state === 'selected' ? '✓' : state === 'sold' ? '×' : state === 'yours' ? '♥' : '·'}</span><small>{seat.number}</small></button>; })}</div>)}</div>}<div className="legend">{(['available', 'selected', 'other', 'sold', 'yours'] as const).map((state) => <span key={state}><i className={`legend-dot seat-${state}`}>{state === 'selected' ? '✓' : state === 'sold' ? '×' : state === 'yours' ? '♥' : '·'}</i>{state === 'other' ? 'Held by others' : state[0].toUpperCase() + state.slice(1)}</span>)}</div></section>
        <aside className="summary-card"><p className="kicker">Your night out</p><h2>{confirmed ? 'You’re on the list' : pending || hold?.status === 'paying' ? 'Confirming your payment' : hold ? 'Seats held' : 'Build your view'}</h2>{confirmed ? <div className="confirmation"><div className="checkmark">✓</div><p>Payment confirmed. See you in the room.</p><strong>{confirmed.map((seat) => `${seat.row}${seat.number}`).join(' · ')}</strong></div> : <><div className="summary-lines"><span>{selected.size} seats</span><strong>${selectedTotal.toFixed(2)}</strong></div>{hold && <div className="countdown">{pending || hold.status === 'paying' ? 'Payment pending' : `Time remaining ${Math.floor(timeLeft / 60000)}:${String(Math.floor((timeLeft % 60000) / 1000)).padStart(2, '0')}`}</div>}{!hold ? <button className="primary-button" onClick={() => void createHold()} disabled={busy || !selected.size}>{busy ? 'Holding…' : 'Hold seats'}</button> : pending || hold.status === 'paying' ? <button className="primary-button" onClick={() => void pay()} disabled={busy}>{busy ? 'Checking…' : 'Check payment'}</button> : <><label className="payment-demo">Demo payment result<select value={demo} onChange={(event) => { setDemo(event.target.value as typeof demo); paymentKey.current = null; }}><option value="success">Success</option><option value="decline">Decline</option><option value="timeout">Timeout / pending</option></select></label><button className="primary-button" onClick={() => void pay()} disabled={busy || !timeLeft}>Pay now</button><button className="text-button" onClick={() => void releaseHold()} disabled={busy}>Release hold</button></>}</>}{notice && <p className="notice" role="status">{notice}</p>}{error && <p className="error" role="alert">{error}</p>}</aside>
      </main><div className="mobile-summary"><span>{selected.size} seats · ${selectedTotal.toFixed(2)}</span><button className="primary-button" onClick={() => hold ? void pay() : void createHold()} disabled={busy || !selected.size}>{hold ? 'Continue' : 'Hold seats'}</button></div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Booking />);
