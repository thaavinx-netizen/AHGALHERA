import { useStore } from './lib/store.js';
import { Login, Connecting, Pending, Blocked } from './components/Login.jsx';
import { Sidebar } from './components/Sidebar.jsx';
import { RoomView } from './components/RoomView.jsx';
import { PlayerDock } from './components/Player.jsx';
import { Chat } from './components/Chat.jsx';
import { SettingsModal, AdminModal, ShareModal } from './components/Modals.jsx';
import { Toasts, ContextMenu } from './components/Common.jsx';

function TitleBar() {
  const connected = useStore((s) => s.connected);
  const phase = useStore((s) => s.phase);
  return (
    <div className="titlebar">
      <img src="./icon.png" alt="" width="16" height="16" />
      <span>Ah Galhera</span>
      {phase === 'ready' && !connected && <span className="titlebar-warn">sem conexão com o servidor, tentando de novo…</span>}
    </div>
  );
}

function Main() {
  const inRoom = useStore((s) => !!s.currentRoom);
  const modal = useStore((s) => s.modal);
  return (
    <div className="layout">
      <Sidebar />
      <main className="center-col">
        <RoomView />
        {inRoom && <PlayerDock />}
      </main>
      <Chat />
      {modal === 'settings' && <SettingsModal />}
      {modal === 'admin' && <AdminModal />}
      {modal === 'share' && <ShareModal />}
    </div>
  );
}

export function App() {
  const phase = useStore((s) => s.phase);
  let body;
  if (phase === 'loading') body = null;
  else if (phase === 'login') body = <Login />;
  else if (phase === 'connecting') body = <Connecting />;
  else if (phase === 'pending') body = <Pending />;
  else if (phase === 'banned' || phase === 'rejected') body = <Blocked kind={phase} />;
  else body = <Main />;
  return (
    <div className="app">
      <TitleBar />
      {body}
      <ContextMenu />
      <Toasts />
    </div>
  );
}
