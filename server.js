// server.js
const http = require('http');
const { Server } = require('socket.io');

function makeCode() {
  return Math.floor(100000 + Math.random() * 900000).toString(); // 6-digit numeric
}

const server = http.createServer();
const io = new Server(server, {
  cors: { origin: "*" } // allow any origin for local testing; tighten in production
});

// Lobby store: Map<code, lobby>
const lobbies = new Map();

// Lobby structure:
// { code, hostId, hostName, members: { socketId: { name, alive } }, active, createdAt }

io.on('connection', socket => {
  console.log('client connected', socket.id);

  socket.on('create_lobby', ({ name }, cb) => {
    try {
      const code = makeCode();
      const lobby = {
        code,
        hostId: socket.id,
        hostName: name || 'Host',
        members: {},
        active: false,
        createdAt: Date.now()
      };
      lobby.members[socket.id] = { name: name || 'Host', alive: true };
      lobbies.set(code, lobby);
      socket.join(code);
      console.log(`Lobby ${code} created by ${socket.id}`);
      cb && cb({ ok: true, code });
      io.to(code).emit('lobby_update', sanitizeLobby(lobby));
    } catch (err) {
      console.error('create_lobby error', err);
      cb && cb({ error: 'server_error' });
    }
  });

  socket.on('join_lobby', ({ code, name }, cb) => {
    try {
      if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return cb && cb({ error: 'Invalid code format (must be 6 digits)' });
      const lobby = lobbies.get(code);
      if (!lobby) return cb && cb({ error: 'Invalid code or lobby not found' });
      lobby.members[socket.id] = { name: name || 'Guest', alive: true };
      socket.join(code);
      console.log(`${socket.id} joined lobby ${code} as ${name}`);
      cb && cb({ ok: true, code });
      io.to(code).emit('lobby_update', sanitizeLobby(lobby));
    } catch (err) {
      console.error('join_lobby error', err);
      cb && cb({ error: 'server_error' });
    }
  });

  socket.on('leave_lobby', ({ code }, cb) => {
    try {
      const lobby = lobbies.get(code);
      if (!lobby) return cb && cb({ error: 'Lobby not found' });
      delete lobby.members[socket.id];
      socket.leave(code);
      // if host left, close lobby
      if (lobby.hostId === socket.id) {
        io.to(code).emit('lobby_closed');
        lobbies.delete(code);
        console.log(`Lobby ${code} closed (host left)`);
      } else {
        io.to(code).emit('lobby_update', sanitizeLobby(lobby));
        console.log(`${socket.id} left lobby ${code}`);
      }
      cb && cb({ ok: true });
    } catch (err) {
      console.error('leave_lobby error', err);
      cb && cb({ error: 'server_error' });
    }
  });

  socket.on('start_run', ({ code }, cb) => {
    try {
      const lobby = lobbies.get(code);
      if (!lobby) return cb && cb({ error: 'Lobby not found' });
      if (lobby.hostId !== socket.id) return cb && cb({ error: 'Only host can start' });
      lobby.active = true;
      Object.values(lobby.members).forEach(m => m.alive = true);
      io.to(code).emit('run_started', sanitizeLobby(lobby));
      io.to(code).emit('lobby_update', sanitizeLobby(lobby));
      console.log(`Lobby ${code} run started`);
      cb && cb({ ok: true });
    } catch (err) {
      console.error('start_run error', err);
      cb && cb({ error: 'server_error' });
    }
  });

  socket.on('player_died', ({ code }, cb) => {
    try {
      const lobby = lobbies.get(code);
      if (!lobby || !lobby.members[socket.id]) return cb && cb({ error: 'Invalid lobby or not a member' });
      lobby.members[socket.id].alive = false;
      io.to(code).emit('player_update', { id: socket.id, name: lobby.members[socket.id].name, alive: false });

      // wait 3s to detect simultaneous death
      setTimeout(() => {
        const fresh = lobbies.get(code);
        if (!fresh) return;
        const anyAlive = Object.values(fresh.members).some(m => m.alive);
        if (!anyAlive && fresh.active) {
          fresh.active = false;
          io.to(code).emit('round_ended', { reason: 'all_dead_simultaneous' });
          Object.values(fresh.members).forEach(m => m.alive = false);
          io.to(code).emit('lobby_update', sanitizeLobby(fresh));
          console.log(`Lobby ${code} round ended (all dead)`);
        } else {
          io.to(code).emit('lobby_update', sanitizeLobby(fresh));
        }
      }, 3000);

      cb && cb({ ok: true });
    } catch (err) {
      console.error('player_died error', err);
      cb && cb({ error: 'server_error' });
    }
  });

  socket.on('disconnect', () => {
    // remove from any lobby
    for (const [code, lobby] of lobbies.entries()) {
      if (lobby.members[socket.id]) {
        delete lobby.members[socket.id];
        socket.leave(code);
        if (lobby.hostId === socket.id) {
          io.to(code).emit('lobby_closed');
          lobbies.delete(code);
          console.log(`Lobby ${code} closed (host disconnected)`);
        } else {
          io.to(code).emit('lobby_update', sanitizeLobby(lobby));
          console.log(`${socket.id} disconnected and removed from ${code}`);
        }
      }
    }
  });

});

function sanitizeLobby(l) {
  return {
    code: l.code,
    hostName: l.hostName,
    hostId: l.hostId,
    members: Object.entries(l.members).map(([id,m]) => ({ id, name: m.name, alive: !!m.alive })),
    active: !!l.active
  };
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Server listening on port', PORT));