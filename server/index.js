import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as G from './game.js';
import { makeStore } from './store.js';
import { mountAccounts, userFromCookie } from './accounts.js';
import { mountJoker } from './jokerRooms.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const store = await makeStore();
console.log('Leaderboard storage:', store.kind);
mountAccounts(app, store);
app.use(express.static(path.join(__dirname, '..', 'public')));
const http = createServer(app);
const io = new Server(http);
mountJoker(io); // Joker: its own rooms on the /joker namespace

// code -> { code, hostId, players: [{ id, name, socketId, connected }], game }
const rooms = new Map();

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
function makeCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');
  } while (rooms.has(code));
  return code;
}

// 'acct' means the player's Discord or Google picture; it only ever comes from their signed account, never from what a client sends
const picOf = (p) => (p && p.avatar === 'acct' && p.account && p.account.pic) || '';

function withAvatars(room, v) {
  v.players = v.players.map((x) => {
    const r = room.players.find((q) => q.id === x.id) || {};
    return { ...x, avatar: r.avatar || '', pic: picOf(r) };
  });
  return v;
}

function broadcast(room) {
  for (const p of room.players) {
    if (!p.connected) continue;
    io.to(p.socketId).emit('state', {
      code: room.code,
      hostId: room.hostId,
      youId: p.id,
      lobby: room.players.map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, pic: picOf(p), connected: p.connected })),
      game: room.game ? withAvatars(room, G.viewFor(room.game, p.id)) : null,
    });
  }
}

// When a game has just ended, count it for every signed-in player who was dealt in, and the win for the winner
function recordIfFinished(room) {
  const g = room.game;
  if (!g || g.status !== 'finished' || g.recorded) return;
  g.recorded = true;
  const accounts = g.accounts || {};
  const users = [...new Map(Object.values(accounts).map((u) => [u.uid, u])).values()];
  if (!users.length) return;
  store.addResult(users, accounts[g.winner] ? accounts[g.winner].uid : null).catch((e) => console.error('Could not record the result:', e.message));
}

const REACTIONS = 16; // length of REACTIONS in public/index.html
const cleanAvatar =(s) => String(s || '').slice(0, 8);
const cleanName = (s) => String(s || '').trim().slice(0, 16) || 'Player';

io.on('connection', (socket) => {
  socket.data.user = userFromCookie(socket.handshake.headers.cookie);
  const roomOf = () => rooms.get(socket.data.code);
  const guard = (fn) => (payload = {}) => {
    try {
      fn(payload);
    } catch (e) {
      if (e instanceof G.GameError) socket.emit('error-msg', e.message);
      else {
        console.error(e);
        socket.emit('error-msg', 'Something went wrong');
      }
    }
  };
  const attach = (room, player) => {
    if (socket.data.user) player.account = socket.data.user;
    player.socketId = socket.id;
    player.connected = true;
    socket.data.code = room.code;
    socket.data.pid = player.id;
    socket.join(room.code);
    broadcast(room);
  };

  socket.on('create', guard(({ name, pid, avatar }) => {
    if (!pid) throw new G.GameError('Missing player id');
    const room = { code: makeCode(), hostId: pid, players: [], game: null };
    const player = { id: pid, name: cleanName(name), avatar: cleanAvatar(avatar), socketId: socket.id, connected: true };
    room.players.push(player);
    rooms.set(room.code, room);
    attach(room, player);
  }));

  socket.on('join', guard(({ code, name, pid, avatar }) => {
    const room = rooms.get(String(code || '').toUpperCase());
    if (!room) {
      socket.emit('room-missing');
      return;
    }
    let player = room.players.find((p) => p.id === pid);
    if (!player) {
      if (room.game && room.game.status === 'playing') throw new G.GameError('That game has already started');
      if (room.players.length >= 10) throw new G.GameError('Room is full');
      player = { id: pid, name: cleanName(name), avatar: cleanAvatar(avatar), socketId: socket.id, connected: true };
      room.players.push(player);
    }
    attach(room, player);
  }));

  socket.on('start', guard(() => {
    const room = roomOf();
    if (!room || room.hostId !== socket.data.pid) throw new G.GameError('Only the host can start');
    if (room.game && room.game.status === 'playing') return;
    const here = room.players.filter((p) => p.connected);
    room.game = G.createGame(here.map(({ id, name }) => ({ id, name })));
    room.game.paced = true;
    room.game.accounts = Object.fromEntries(here.filter((p) => p.account).map((p) => [p.id, p.account]));
    room.game.lockUntil = Date.now() + 350 + here.length * 7 * 115 + 900; // the opening deal
    broadcast(room);
  }));

  const act = (fn) => guard((payload) => {
    const room = roomOf();
    if (!room || !room.game) throw new G.GameError('No game in progress');
    fn(room.game, socket.data.pid, payload);
    recordIfFinished(room);
    broadcast(room);
  });

  socket.on('play', act((g, pid, { cardId, color, target }) => G.playCard(g, pid, cardId, color, target)));
  socket.on('color', act((g, pid, { color }) => G.chooseColor(g, pid, color)));
  socket.on('swap', act((g, pid, { target }) => G.chooseSwap(g, pid, target)));
  socket.on('draw', act((g, pid) => G.drawCard(g, pid)));
  socket.on('pass', act((g, pid) => G.passTurn(g, pid)));
  socket.on('say-uno', act((g, pid) => G.sayUno(g, pid)));
  socket.on('catch-uno', act((g, pid, { targetId }) => G.catchUno(g, pid, targetId)));

  // Leaving on purpose (the Leave button): unlike a dropped connection, the seat is given up for good.
  socket.on('leave', guard(() => {
    const room = roomOf();
    socket.data.code = null;
    socket.emit('left');
    if (!room) return;
    socket.leave(room.code);
    const pid = socket.data.pid;
    room.players = room.players.filter((p) => p.id !== pid);
    if (room.game) {
      G.removePlayer(room.game, pid);
      recordIfFinished(room);
    }
    if (room.hostId === pid && room.players[0]) room.hostId = room.players[0].id;
    if (!room.players.some((p) => p.connected)) rooms.delete(room.code);
    else broadcast(room);
  }));

  // Emoji / quick-chat: only an index into the client's fixed list, so nobody can send arbitrary text.
  socket.on('react', ({ i } = {}) => {
    const room = roomOf();
    const n = Number(i);
    if (!room || !Number.isInteger(n) || n < 0 || n >= REACTIONS) return;
    const now = Date.now();
    if (now - (socket.data.lastReact || 0) < 800) return;
    socket.data.lastReact = now;
    io.to(room.code).emit('react', { pid: socket.data.pid, i: n });
  });

  socket.on('disconnect', () => {
    const room = roomOf();
    if (!room) return;
    const player = room.players.find((p) => p.id === socket.data.pid);
    if (!player || player.socketId !== socket.id) return;
    player.connected = false;
    if (!room.game) {
      // In the lobby, leaving removes you. In a game you keep your seat so you can reconnect.
      room.players = room.players.filter((p) => p !== player);
      if (room.hostId === player.id && room.players[0]) room.hostId = room.players[0].id;
    }
    if (room.players.every((p) => !p.connected)) rooms.delete(room.code);
    else broadcast(room);
  });
});

const port = process.env.PORT || 3000;
http.listen(port, () => console.log(`Listening on http://localhost:${port}`));