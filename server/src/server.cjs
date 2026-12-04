// Servidor do Ah Galhera: contas, salas, chat, player e admin (HTTP + WebSocket).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { Store } = require('./store.cjs');
const { LiveKit, findTailscaleIp } = require('./livekit.cjs');
const { YouTube } = require('./youtube.cjs');
const { RoomPlayer } = require('./player.cjs');

const VERSION = require('../package.json').version;
const USERNAME_RE = /^[\p{L}\p{N}_.-]{2,20}$/u;
const AVATAR_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const MAX_AVATAR = 4 * 1024 * 1024;
const GRACE_MS = 20000; // tempo para reconectar sem sair da sala

function start({ dataDir, binDir, log = console.log } = {}) {
  const store = new Store(dataDir);
  const cfg = store.config;
  const rooms = cfg.rooms.map((name, i) => ({ id: `sala-${i + 1}`, name }));
  const roomIds = new Set(rooms.map((r) => r.id));

  const livekit = new LiveKit({ config: cfg, dataDir, binDir, log });
  const youtube = new YouTube(() => cfg.youtubeApiKey, log);

  const conns = new Map(); // chave do usuário -> conexão autenticada
  const presence = new Map(); // chave do usuário -> { room, muted, deafened, streaming }
  const pendingConns = new Set(); // conexões esperando aprovação
  const chatOwners = new Map(); // id da mensagem -> chave do autor (só as recentes)

  const players = new Map();
  for (const r of rooms) {
    players.set(r.id, new RoomPlayer(r.id, { youtube, log, onChange: (p) => sendPlayer(p) }));
  }

  // ---------- helpers ----------
  const send = (ws, msg) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  };

  function publicUser(u) {
    const k = store.key(u.username);
    const pr = presence.get(k) || {};
    return {
      username: u.username,
      displayName: u.displayName,
      avatar: u.avatar ? `/avatars/${u.avatar}` : null,
      admin: !!u.admin,
      banned: !!u.banned,
      serverMuted: !!u.serverMuted,
      online: conns.has(k),
      room: pr.room || null,
      muted: !!pr.muted,
      deafened: !!pr.deafened,
      streaming: !!pr.streaming,
    };
  }

  function usersList() {
    return Object.values(store.users).map(publicUser);
  }

  function pendingList() {
    return Object.values(store.pending).map(({ code, username, reauth, createdAt }) => ({ code, username, reauth, createdAt }));
  }

  let usersQueued = false;
  function broadcastUsers() {
    if (usersQueued) return;
    usersQueued = true;
    queueMicrotask(() => {
      usersQueued = false;
      const users = usersList();
      for (const c of conns.values()) send(c.ws, { t: 'users', users });
    });
  }

  function broadcastAdmins() {
    const pending = pendingList();
    for (const c of conns.values()) if (c.user.admin) send(c.ws, { t: 'admin.pending', pending });
  }

  function roomMembers(roomId) {
    const out = [];
    for (const [k, pr] of presence) if (pr.room === roomId) out.push(k);
    return out;
  }

  function sendPlayer(p) {
    const state = p.state();
    for (const k of roomMembers(p.roomId)) {
      const c = conns.get(k);
      if (c) send(c.ws, { t: 'player', room: p.roomId, state });
    }
  }

  function setRoom(k, roomId) {
    const pr = presence.get(k) || {};
    const old = pr.room || null;
    pr.room = roomId;
    if (!roomId) pr.streaming = false;
    presence.set(k, pr);
    if (old && old !== roomId && roomMembers(old).length === 0) {
      // Sala vazia: para a música e limpa a fila.
      const p = players.get(old);
      if (p && (p.queue.length || p.playing)) p.reset();
    }
    broadcastUsers();
  }

  function findConnUser(username) {
    return store.getUser(username);
  }

  // ---------- HTTP ----------
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type,x-user,x-token' };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      return res.end();
    }
    if (req.method === 'GET' && url.pathname === '/api/info') {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ app: 'ah-galhera', version: VERSION }));
    }
    if (req.method === 'GET' && url.pathname.startsWith('/avatars/')) {
      const file = path.basename(decodeURIComponent(url.pathname.slice(9)));
      const full = path.join(store.avatarDir, file);
      const ext = path.extname(file).slice(1);
      const type = Object.entries(AVATAR_TYPES).find(([, e]) => e === ext);
      if (!type || !fs.existsSync(full)) {
        res.writeHead(404, headers);
        return res.end();
      }
      res.writeHead(200, { ...headers, 'Content-Type': type[0], 'Cache-Control': 'public, max-age=31536000, immutable' });
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/api/avatar') {
      const username = req.headers['x-user'];
      const token = req.headers['x-token'];
      const ext = AVATAR_TYPES[(req.headers['content-type'] || '').split(';')[0]];
      const user = store.getUser(username);
      if (!user || !store.checkToken(username, token) || user.banned) {
        res.writeHead(403, headers);
        return res.end();
      }
      if (!ext) {
        res.writeHead(415, headers);
        return res.end('Formato não suportado');
      }
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_AVATAR) {
          res.writeHead(413, headers);
          res.end('Imagem muito grande (máx. 4 MB)');
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (size > MAX_AVATAR) return;
        const name = `${store.key(username).replace(/[^\w.-]/g, '_')}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
        fs.writeFileSync(path.join(store.avatarDir, name), Buffer.concat(chunks));
        if (user.avatar) {
          try { fs.unlinkSync(path.join(store.avatarDir, user.avatar)); } catch {}
        }
        user.avatar = name;
        store.save();
        broadcastUsers();
        res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ avatar: `/avatars/${name}` }));
      });
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Servidor Ah Galhera rodando.');
  });

  // ---------- WebSocket ----------
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch {}
    }
  }, 20000);

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    let session = null; // { k, user } depois de autenticado
    let pendingCode = null;

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      try {
        if (msg.t === 'ping') return send(ws, { t: 'pong', id: msg.id });
        if (!session) {
          if (msg.t === 'hello') return hello(msg);
          return;
        }
        await handle(msg);
      } catch (e) {
        log('erro tratando mensagem: ' + (e && e.stack ? e.stack : e));
        const friendly = /fetch failed|ENOTFOUND|ETIMEDOUT|YouTube/.test(String(e.message)) ? 'Não consegui falar com o YouTube agora.' : 'Erro no servidor: ' + e.message;
        send(ws, { t: 'error', message: friendly, reqId: msg.reqId });
      }
    });

    ws.on('close', () => {
      pendingConns.delete(ws);
      if (!session) return;
      const { k } = session;
      if (conns.get(k) && conns.get(k).ws === ws) {
        conns.delete(k);
        const pr = presence.get(k);
        if (pr) {
          pr.streaming = false;
          clearTimeout(pr.grace);
          pr.grace = setTimeout(() => {
            if (!conns.has(k)) setRoom(k, null);
          }, GRACE_MS);
        }
        broadcastUsers();
      }
    });

    function welcome(user) {
      const k = store.key(user.username);
      pendingConns.delete(ws);
      pendingCode = null;
      const old = conns.get(k);
      if (old && old.ws !== ws) {
        send(old.ws, { t: 'replaced' });
        old.ws.close();
      }
      session = { k, user };
      conns.set(k, { ws, user });
      const pr = presence.get(k) || {};
      clearTimeout(pr.grace);
      presence.set(k, pr);
      send(ws, {
        t: 'welcome',
        version: VERSION,
        me: publicUser(user),
        rooms,
        users: usersList(),
        livekitPort: cfg.livekitPort,
        pending: user.admin ? pendingList() : undefined,
      });
      broadcastUsers();
    }

    function hello({ username, token }) {
      username = String(username || '').trim();
      if (!USERNAME_RE.test(username) || typeof token !== 'string' || token.length < 32) {
        return send(ws, { t: 'error', message: 'Nome de usuário inválido (2 a 20 letras, números, . _ -)' });
      }
      const user = store.getUser(username);
      if (user && user.banned) {
        send(ws, { t: 'banned' });
        return ws.close();
      }
      if (user && store.checkToken(username, token)) return welcome(user);
      // Primeiro usuário do servidor vira o admin automaticamente.
      if (!store.hasAnyUser()) {
        const req = store.requestAccess(username, token);
        const admin = store.approve(req.code, { admin: true });
        log(`Primeiro usuário (admin): ${admin.username}`);
        return welcome(admin);
      }
      const req = store.requestAccess(username, token);
      pendingCode = req.code;
      ws.pendingCode = req.code;
      pendingConns.add(ws);
      send(ws, { t: 'pending', code: req.code, reauth: req.reauth });
      log(`Pedido de acesso: ${username} (${req.code})`);
      broadcastAdmins();
    }

    async function handle(msg) {
      const { k } = session;
      const user = store.users[k];
      if (!user) return; // removido
      const pr = presence.get(k);
      const isAdmin = !!user.admin;

      switch (msg.t) {
        case 'join': {
          if (!roomIds.has(msg.room)) return;
          setRoom(k, msg.room);
          const token = await livekit.token({
            username: user.username,
            displayName: user.displayName,
            roomId: msg.room,
            serverMuted: !!user.serverMuted,
          });
          send(ws, { t: 'joined', room: msg.room, token });
          send(ws, { t: 'player', room: msg.room, state: players.get(msg.room).state() });
          return;
        }
        case 'leave':
          setRoom(k, null);
          return;
        case 'voice':
          pr.muted = !!msg.muted;
          pr.deafened = !!msg.deafened;
          if (typeof msg.streaming === 'boolean') pr.streaming = msg.streaming && !!pr.room;
          broadcastUsers();
          return;
        case 'profile': {
          const name = String(msg.displayName || '').trim().slice(0, 32);
          if (name) user.displayName = name;
          store.save();
          broadcastUsers();
          return;
        }
        case 'chat.send': {
          const text = String(msg.text || '').trim().slice(0, 2000);
          if (!text) return;
          const id = crypto.randomUUID();
          chatOwners.set(id, k);
          if (chatOwners.size > 1000) chatOwners.delete(chatOwners.keys().next().value);
          const out = { t: 'chat', id, from: user.username, text, ts: Date.now() };
          for (const c of conns.values()) send(c.ws, out);
          return;
        }
        case 'chat.edit': {
          const text = String(msg.text || '').trim().slice(0, 2000);
          if (!text || chatOwners.get(msg.id) !== k) return;
          for (const c of conns.values()) send(c.ws, { t: 'chat.edit', id: msg.id, text });
          return;
        }
        case 'chat.delete': {
          if (chatOwners.get(msg.id) !== k && !isAdmin) return;
          chatOwners.delete(msg.id);
          for (const c of conns.values()) send(c.ws, { t: 'chat.delete', id: msg.id });
          return;
        }
        case 'player.search': {
          const results = await youtube.search(String(msg.q || '').slice(0, 200), 8);
          send(ws, { t: 'player.results', reqId: msg.reqId, results });
          return;
        }
        case 'player.add': {
          if (!pr.room) return;
          const p = players.get(pr.room);
          const items = msg.item ? [msg.item] : await youtube.resolve(String(msg.text || '').slice(0, 500));
          const clean = items
            .filter((i) => i && /^[\w-]{6,20}$/.test(i.videoId))
            .map((i) => ({
              videoId: i.videoId,
              title: String(i.title || '').slice(0, 200),
              channel: String(i.channel || '').slice(0, 100),
              duration: Math.max(0, Number(i.duration) || 0),
              thumb: `https://i.ytimg.com/vi/${i.videoId}/mqdefault.jpg`,
            }));
          const n = p.add(clean, user.displayName);
          send(ws, { t: 'player.added', reqId: msg.reqId, count: n });
          return;
        }
        case 'player.pause':
          if (pr.room) players.get(pr.room).togglePause();
          return;
        case 'player.skip':
          if (pr.room) players.get(pr.room).skip();
          return;
        case 'player.seek':
          if (pr.room) players.get(pr.room).seek(msg.pos);
          return;
        case 'player.shuffle':
          if (pr.room) players.get(pr.room).toggleShuffle();
          return;
        case 'player.repeat':
          if (pr.room) players.get(pr.room).cycleRepeat();
          return;
        case 'player.remove':
          if (pr.room) players.get(pr.room).remove(msg.id);
          return;
        case 'player.play':
          if (pr.room) players.get(pr.room).playItem(msg.id);
          return;
        case 'player.ended': {
          if (!pr.room) return;
          const p = players.get(pr.room);
          const cur = p.current();
          if (msg.error && cur && cur.id === msg.id) {
            // Avisa a sala: o dono do vídeo não deixa tocar fora do YouTube.
            for (const mk of roomMembers(pr.room)) {
              const c = conns.get(mk);
              if (c) send(c.ws, { t: 'notice', text: `"${cur.title}" não pode tocar fora do YouTube. Pulando.` });
            }
          }
          p.ended(msg.id, !!msg.error);
          return;
        }
      }

      if (!msg.t.startsWith('admin.') || !isAdmin) return;
      const target = msg.username ? findConnUser(msg.username) : null;
      const tk = target ? store.key(target.username) : null;
      const tconn = tk ? conns.get(tk) : null;
      const tpr = tk ? presence.get(tk) : null;
      if (target && tk === k && msg.t !== 'admin.move') return send(ws, { t: 'error', message: 'Você não pode fazer isso com você mesmo.' });

      switch (msg.t) {
        case 'admin.approve': {
          const u = store.approve(msg.code);
          if (!u) return;
          log(`Aprovado: ${u.username}`);
          for (const pws of pendingConns) {
            if (pws.pendingCode === msg.code) pws.emit('approved', u);
          }
          broadcastAdmins();
          broadcastUsers();
          return;
        }
        case 'admin.reject': {
          const r = store.reject(msg.code);
          if (!r) return;
          for (const pws of pendingConns) {
            if (pws.pendingCode === msg.code) {
              send(pws, { t: 'rejected' });
              pws.close();
            }
          }
          broadcastAdmins();
          return;
        }
        case 'admin.kick':
          if (!target || !tpr || !tpr.room) return;
          livekit.kick(tpr.room, target.username);
          setRoom(tk, null);
          if (tconn) send(tconn.ws, { t: 'kicked' });
          return;
        case 'admin.move':
          if (!target || !roomIds.has(msg.room) || !tconn) return;
          send(tconn.ws, { t: 'move', room: msg.room });
          return;
        case 'admin.mute': {
          if (!target) return;
          target.serverMuted = !!msg.on;
          store.save();
          if (tpr && tpr.room) livekit.setServerMuted(tpr.room, target.username, target.serverMuted);
          broadcastUsers();
          return;
        }
        case 'admin.ban':
          if (!target) return;
          target.banned = !!msg.on;
          store.save();
          if (target.banned) {
            if (tpr && tpr.room) livekit.kick(tpr.room, target.username);
            setRoom(tk, null);
            if (tconn) {
              send(tconn.ws, { t: 'banned' });
              tconn.ws.close();
            }
          }
          broadcastUsers();
          return;
        case 'admin.remove':
          if (!target) return;
          if (tpr && tpr.room) livekit.kick(tpr.room, target.username);
          setRoom(tk, null);
          presence.delete(tk);
          store.removeUser(target.username);
          if (tconn) {
            send(tconn.ws, { t: 'removed' });
            tconn.ws.close();
          }
          broadcastUsers();
          return;
      }
    }

    ws.on('approved', (u) => welcome(u));
  });

  server.listen(cfg.port, () => {
    const ip = cfg.nodeIp || findTailscaleIp();
    log(`Ah Galhera Servidor ${VERSION} rodando na porta ${cfg.port}`);
    if (ip) log(`Endereço para os amigos: ${ip}:${cfg.port}`);
    else log('Tailscale não encontrado. Os amigos só conseguem entrar se estiverem na mesma rede.');
  });
  livekit.start();

  return {
    store,
    address: () => {
      const ip = cfg.nodeIp || findTailscaleIp();
      return `${ip || 'localhost'}:${cfg.port}`;
    },
    stop() {
      clearInterval(heartbeat);
      livekit.stop();
      wss.close();
      server.close();
    },
  };
}

module.exports = { start };
