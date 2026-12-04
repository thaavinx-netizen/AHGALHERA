// Estado global simples, com um hook para React.
import { useSyncExternalStore } from 'react';

const listeners = new Set();
let state = {
  phase: 'loading', // loading | login | connecting | pending | ready | banned | rejected
  serverUrl: '',
  username: '',
  token: '',
  pendingCode: null,
  loginError: '',
  connected: false,
  ping: null,
  me: null,
  rooms: [],
  users: [],
  pending: [],
  livekitPort: 7880,
  currentRoom: null, // sala em que estou (voz conectada ou conectando)
  voiceStatus: 'off', // off | connecting | connected | reconnecting
  speaking: new Set(),
  localSpeaking: false,
  pttActive: false,
  muted: false,
  deafened: false,
  streaming: false,
  streams: [], // [{ identity, hasAudio }]
  watching: [], // identities
  popouts: {}, // identity -> true
  chat: [],
  chatOpen: true,
  player: null, // { room, state, receivedAt }
  playerExpanded: false,
  playerShowVideo: false,
  playerJoined: false, // cada um escolhe entrar na música da sala
  modal: null, // settings | admin | share
  toasts: [],
  ctxMenu: null,
  micLevel: 0,
  settings: {
    inputDevice: 'default',
    outputDevice: 'default',
    mode: 'vad', // vad | ptt
    ptt: null, // { type, code, name }
    vadThreshold: -50,
    noiseSuppression: true,
    volumes: {}, // username -> 0..200
    streamVolumes: {}, // username -> 0..200
    musicVolume: 40,
  },
};

export function getState() {
  return state;
}

export function setState(patch) {
  const next = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export function setSettings(patch) {
  setState((s) => ({ settings: { ...s.settings, ...patch } }));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useStore(selector) {
  return useSyncExternalStore(subscribe, () => selector(state));
}

let toastId = 0;
export function toast(text, kind = 'info', ms = 4000) {
  const id = ++toastId;
  setState((s) => ({ toasts: [...s.toasts, { id, text, kind }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}

export function userByName(username) {
  if (!username) return null;
  const k = username.toLowerCase();
  return state.users.find((u) => u.username.toLowerCase() === k) || null;
}

export function avatarUrl(u) {
  if (!u || !u.avatar) return null;
  return httpBase() + u.avatar;
}

export function httpBase() {
  let s = (state.serverUrl || '').trim();
  if (!/^https?:\/\//.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}
