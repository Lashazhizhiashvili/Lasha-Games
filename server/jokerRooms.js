// Joker rooms: their own Socket.IO namespace (/joker) and room codes, apart from Lasha Night's.
import * as J from './joker.js';
import { userFromCookie } from './accounts.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
const cleanName = (s) => String(s || '').trim().slice(0, 16) || 'Player';

export function mountJoker(io) {
  const nsp = io.of('/joker');
  // code -> { code, hostId, settings: { mode, khishti }, players: [{ id, name, avatar, account, socketId, connected }], game }
  const rooms = new Map();

  const makeCode = () => {
    let code;
    do code = Array.from({ length: 4 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');
    while (rooms.has(code));
    return code;
  };
  // your Discord or Google picture, only when you picked it and only from your signed account
  const picOf = (p) => (p.avatar === 'acct' && p.account && p.account.pic) || '';

  function broadcast(room) {
    const lobby = room.players.map((p) => ({ id: p.id, name: p.name, pic: picOf(p), connected: p.connected }));
    for (const p of room.players) {
      if (!p.connected) continue;
      nsp.to(p.socketId).emit('state', {
        code: room.code,
        hostId: room.hostId,
        youId: p.id,
        settings: room.settings,
        lobby,
        game: room.game ? J.viewFor(room.game, p.id) : null,
      });
    }
  }

  nsp.on('connection', (socket) => {
    socket.data.user = userFromCookie(socket.handshake.headers.cookie);
    const roomOf = () => rooms.get(socket.data.code);
    const guard = (fn) => (payload = {}) => {
      try {
        fn(payload || {});
      } catch (e) {
        if (e instanceof J.JokerError) socket.emit('error-msg', e.message);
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
    const newPlayer = ({ name, pid, avatar }) => ({ id: pid, name: cleanName(name), avatar: String(avatar || '').slice(0, 8), socketId: socket.id, connected: true });

    socket.on('create', guard(({ name, pid, avatar }) => {
      if (!pid) throw new J.JokerError('Missing player id');
      const room = { code: makeCode(), hostId: pid, settings: { mode: 'standard', khishti: 200 }, players: [], game: null };
      const player = newPlayer({ name, pid, avatar });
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
        if (room.game && room.game.status === 'playing') throw new J.JokerError('That game has already started');
        if (room.players.length >= 4) throw new J.JokerError('Room is full: Joker is for 4 players');
        player = newPlayer({ name, pid, avatar });
        room.players.push(player);
      }
      attach(room, player);
    }));

    socket.on('settings', guard(({ mode, khishti }) => {
      const room = roomOf();
      if (!room || room.hostId !== socket.data.pid) throw new J.JokerError('Only the host can change this');
      if (room.game && room.game.status === 'playing') throw new J.JokerError('Not during a game');
      if (mode !== undefined) {
        if (!J.MODES.includes(mode)) throw new J.JokerError('Unknown game type');
        room.settings.mode = mode;
      }
      if (khishti !== undefined) {
        const k = Number(khishti);
        if (!J.KHISHTI.includes(k)) throw new J.JokerError('Unknown khishti value');
        room.settings.khishti = k;
      }
      broadcast(room);
    }));

    socket.on('start', guard(() => {
      const room = roomOf();
      if (!room || room.hostId !== socket.data.pid) throw new J.JokerError('Only the host can start');
      if (room.game && room.game.status === 'playing') return;
      const here = room.players.filter((p) => p.connected);
      if (here.length !== 4) throw new J.JokerError('Joker needs exactly 4 players');
      room.players = here;
      room.game = J.createGame(here.map(({ id, name }) => ({ id, name })), room.settings);
      broadcast(room);
    }));

    const act = (fn) => guard((payload) => {
      const room = roomOf();
      if (!room || !room.game) throw new J.JokerError('No game in progress');
      fn(room.game, socket.data.pid, payload);
      broadcast(room);
    });
    socket.on('trump', act((g, pid, { suit }) => J.chooseTrump(g, pid, suit === null || suit === undefined ? null : suit)));
    socket.on('bid', act((g, pid, { bid }) => J.placeBid(g, pid, Number(bid))));
    socket.on('play', act((g, pid, { cardId, mode, suit }) => J.playCard(g, pid, cardId, { mode, suit })));

    // Leaving on purpose. Joker can't go on with 3 players, so a game in progress ends for everyone.
    socket.on('leave', guard(() => {
      const room = roomOf();
      socket.data.code = null;
      socket.emit('left');
      if (!room) return;
      socket.leave(room.code);
      const pid = socket.data.pid;
      const who = room.players.find((p) => p.id === pid);
      room.players = room.players.filter((p) => p.id !== pid);
      if (room.game && room.game.status === 'playing') {
        room.game.status = 'abandoned';
        room.game.leftBy = who ? who.name : 'A player';
      }
      if (room.hostId === pid && room.players[0]) room.hostId = room.players[0].id;
      if (!room.players.some((p) => p.connected)) rooms.delete(room.code);
      else broadcast(room);
    }));

    socket.on('disconnect', () => {
      const room = roomOf();
      if (!room) return;
      const player = room.players.find((p) => p.id === socket.data.pid);
      if (!player || player.socketId !== socket.id) return;
      player.connected = false;
      if (!room.game || room.game.status !== 'playing') {
        // outside a game, dropping out frees the seat; in a game it's kept so you can come back
        room.players = room.players.filter((p) => p !== player);
        if (room.hostId === player.id && room.players[0]) room.hostId = room.players[0].id;
      }
      if (room.players.every((p) => !p.connected)) rooms.delete(room.code);
      else broadcast(room);
    });
  });
}
