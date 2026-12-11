import cors from 'cors'
import express from 'express'
import { createServer } from 'node:http'
import { Server } from 'socket.io'

const app = express()
const httpServer = createServer(app)
const io = new Server(httpServer, {
  cors: { origin: 'http://localhost:5173' },
})

app.use(cors({ origin: 'http://localhost:5173' }))
app.get('/health', (_req, res) => res.json({ ok: true }))

io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.id}`)
  socket.on('disconnect', () => console.log(`Client disconnected: ${socket.id}`))
})

const PORT = 3001
httpServer.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`))
