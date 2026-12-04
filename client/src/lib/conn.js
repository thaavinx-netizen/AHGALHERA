// Conexão WebSocket com o servidor do Ah Galhera (contas, presença, chat, player, admin).
import { getState, setState, toast, httpBase } from './store.js';
import { bridge } from './bridge.js';
import { voice } from './voice.js';
import { sounds } from './sounds.js';

let ws = null;
let stopped = true;
let retry = 0;
let retryTimer = null;
let pingTimer = null;
let reqSeq = 0;
const waiting = new Map();

function wsUrl() {
  return httpBase().replace(/^http/, 'ws') + '/ws';
}

export function send(msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

// Envia e espera uma resposta com o mesmo reqId.
export function request(msg, timeoutMs = 20000) {
  const reqId = ++reqSeq;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      waiting.delete(reqId);
      reject(new Error('Sem resposta do servidor'));
    }, timeoutMs);
    waiting.set(reqId, (m) => {
      clearTimeout(t);
      if (m.t === 'error') reject(new Error(m.message));
      else resolve(m);
    });
    send({ ...msg, reqId });
  });
}

function randomToken() {
  const a = new Uint8Array(32);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function login(serverUrl, username) {
  const st = await bridge.storeGet();
  // O token é secreto e fica guardado neste PC. Trocou de PC = token novo = nova aprovação.
  const token = st.token || randomToken();
  await bridge.storeSet({ serverUrl, username, token });
  setState({ serverUrl, username, token, loginError: '', phase: 'connecting' });
  connect();
}

export async function logout() {
  stop();
  await voice.leave(true);
  await bridge.storeSet({ username: '' });
  setState({ phase: 'login', me: null, username: '' });
}

export function connect() {
  stopped = false;
  clearTimeout(retryTimer);
  if (ws) {
    ws.onclose = null;
    ws.close();
  }
  let sock;
  try {
    sock = new WebSocket(wsUrl());
  } catch (e) {
    setState({ phase: 'login', loginError: 'Endereço do servidor inválido.' });
    return;
  }
  ws = sock;
  sock.onopen = () => {
    retry = 0;
    const { username, token } = getState();
    sock.send(JSON.stringify({ t: 'hello', username, token }));
    clearInterval(pingTimer);
    pingTimer = setInterval(() => send({ t: 'ping', id: performance.now() }), 3000);
    send({ t: 'ping', id: performance.now() });
  };
  sock.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    handle(msg);
  };
  sock.onclose = () => {
    clearInterval(pingTimer);
    if (ws !== sock) return;
    ws = null;
    setState({ connected: false, ping: null });
    if (stopped) return;
    const s = getState();
    if (s.phase === 'connecting' && retry >= 2 && !s.me) {
      setState({ phase: 'login', loginError: 'Não consegui conectar no servidor. Confere o endereço e se o Tailscale está ligado.' });
      stopped = true;
      return;
    }
    const delay = Math.min(10000, 1000 * 2 ** retry++);
    retryTimer = setTimeout(connect, delay);
  };
}

export function stop() {
  stopped = true;
  clearTimeout(retryTimer);
  clearInterval(pingTimer);
  if (ws) {
    ws.onclose = null;
    ws.close();
    ws = null;
  }
  setState({ connected: false });
}

function membersOf(users, room) {
  return new Set(users.filter((u) => u.room === room).map((u) => u.username));
}

function handle(msg) {
  const s = getState();
  switch (msg.t) {
    case 'pong':
      setState({ ping: Math.round(performance.now() - msg.id) });
      return;
    case 'welcome': {
      setState({
        phase: 'ready',
        connected: true,
        me: msg.me.username,
        rooms: msg.rooms,
        users: msg.users,
        pending: msg.pending || [],
        livekitPort: msg.livekitPort,
        pendingCode: null,
      });
      // Reconexão automática para a mesma sala.
      const room = voice.desiredRoom;
      if (room) send({ t: 'join', room });
      voice.sendVoiceState();
      return;
    }
    case 'pending':
      setState({ phase: 'pending', pendingCode: msg.code, connected: true });
      return;
    case 'admin.pending':
      if (msg.pending.length > s.pending.length) sounds.play('join');
      setState({ pending: msg.pending });
      return;
    case 'users': {
      // Sons de entrar/sair da minha sala.
      const room = s.currentRoom;
      if (room && s.voiceStatus !== 'off') {
        const before = membersOf(s.users, room);
        const after = membersOf(msg.users, room);
        let joined = false;
        let left = false;
        for (const u of after) if (!before.has(u) && u !== s.me) joined = true;
        for (const u of before) if (!after.has(u) && u !== s.me) left = true;
        if (joined) sounds.play('join');
        else if (left) sounds.play('leave');
      }
      const wasMuted = !!s.users.find((u) => u.username === s.me)?.serverMuted;
      setState({ users: msg.users });
      voice.applyGate();
      const nowMuted = !!msg.users.find((u) => u.username === s.me)?.serverMuted;
      if (wasMuted && !nowMuted) setTimeout(() => voice.publishMic(), 800);
      return;
    }
    case 'joined':
      voice.connect(msg.room, msg.token);
      return;
    case 'player':
      if (msg.room === getState().currentRoom) setState({ player: { room: msg.room, state: msg.state, receivedAt: performance.now() } });
      return;
    case 'chat':
      setState((st) => ({ chat: [...st.chat, { id: msg.id, from: msg.from, text: msg.text, ts: msg.ts }].slice(-300) }));
      return;
    case 'chat.edit':
      setState((st) => ({ chat: st.chat.map((c) => (c.id === msg.id ? { ...c, text: msg.text, edited: true } : c)) }));
      return;
    case 'chat.delete':
      setState((st) => ({ chat: st.chat.filter((c) => c.id !== msg.id) }));
      return;
    case 'player.results':
    case 'player.added': {
      const fn = waiting.get(msg.reqId);
      if (fn) {
        waiting.delete(msg.reqId);
        fn(msg);
      }
      return;
    }
    case 'notice':
      toast(msg.text, 'info', 6000);
      return;
    case 'kicked':
      voice.leave(true);
      toast('Você foi expulso da sala.', 'error');
      return;
    case 'move':
      joinRoom(msg.room);
      return;
    case 'banned':
      stop();
      voice.leave(true);
      setState({ phase: 'banned' });
      return;
    case 'rejected':
      stop();
      setState({ phase: 'rejected' });
      return;
    case 'removed':
      stop();
      voice.leave(true);
      bridge.storeSet({ token: '', username: '' });
      setState({ phase: 'login', token: '', me: null, loginError: 'Sua conta foi removida. Peça acesso de novo.' });
      return;
    case 'replaced':
      stop();
      return;
    case 'error':
      if (msg.reqId && waiting.has(msg.reqId)) {
        const fn = waiting.get(msg.reqId);
        waiting.delete(msg.reqId);
        return fn(msg);
      }
      toast(msg.message, 'error');
      if (getState().phase === 'connecting') setState({ phase: 'login', loginError: msg.message });
      return;
  }
}

export function joinRoom(room) {
  const s = getState();
  if (s.currentRoom === room && s.voiceStatus !== 'off') return;
  voice.desiredRoom = room;
  setState({ currentRoom: room, voiceStatus: 'connecting', player: null, playerExpanded: false, playerJoined: false, playerShowVideo: false });
  send({ t: 'join', room });
}

export function leaveRoom() {
  voice.leave(false);
}
