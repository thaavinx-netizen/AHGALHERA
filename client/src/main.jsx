import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';
import { getState, setState, subscribe, toast } from './lib/store.js';
import { bridge } from './lib/bridge.js';
import { connect } from './lib/conn.js';
import { voice } from './lib/voice.js';
import './styles.css';

async function boot() {
  const saved = await bridge.storeGet();
  const settings = { ...getState().settings, ...(saved.settings || {}) };
  setState({
    serverUrl: saved.serverUrl || '',
    username: saved.username || '',
    token: saved.token || '',
    settings,
    chatOpen: saved.chatOpen !== false,
  });
  if (saved.serverUrl && saved.username && saved.token) {
    setState({ phase: 'connecting' });
    connect();
  } else {
    setState({ phase: 'login' });
  }

  // Salva preferências quando mudam.
  let lastSettings = getState().settings;
  let lastChat = getState().chatOpen;
  let t = null;
  subscribe(() => {
    const s = getState();
    if (s.settings !== lastSettings || s.chatOpen !== lastChat) {
      lastSettings = s.settings;
      lastChat = s.chatOpen;
      clearTimeout(t);
      t = setTimeout(() => bridge.storeSet({ settings: s.settings, chatOpen: s.chatOpen }), 400);
    }
  });

  // Push-to-talk global (Electron) ou só com a janela focada (navegador).
  if (settings.mode === 'ptt' && settings.ptt) bridge.pttSet(settings.ptt);
  bridge.onPtt((down) => voice.setPtt(down));
  const browserPtt = (down) => (e) => {
    const { settings: st } = getState();
    if (st.mode === 'ptt' && st.ptt && st.ptt.type === 'browser' && e.code === st.ptt.code) {
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      voice.setPtt(down);
    }
  };
  window.addEventListener('keydown', browserPtt(true));
  window.addEventListener('keyup', browserPtt(false));
  window.addEventListener('blur', () => {
    if (getState().settings.ptt?.type === 'browser') voice.setPtt(false);
  });

  bridge.onUpdateInstalling(() => toast('Atualizando o Ah Galhera… volta em alguns segundos.', 'info', 10000));
}

createRoot(document.getElementById('root')).render(<App />);
boot();
