import { useStore, setState, setSettings, getState } from '../lib/store.js';
import { joinRoom, leaveRoom, send } from '../lib/conn.js';
import { voice } from '../lib/voice.js';
import { Avatar, Slider } from './Common.jsx';
import { Icon } from './Icons.jsx';

function MemberMenu({ user }) {
  const me = useStore((s) => s.me);
  const isAdmin = useStore((s) => s.users.find((u) => u.username === s.me)?.admin);
  const rooms = useStore((s) => s.rooms);
  const vol = useStore((s) => s.settings.volumes[user.username] ?? 100);
  const svol = useStore((s) => s.settings.streamVolumes[user.username] ?? 100);
  const isMe = user.username === me;
  const close = () => setState({ ctxMenu: null });
  const admin = (t, extra = {}) => {
    send({ t, username: user.username, ...extra });
    close();
  };
  return (
    <div className="menu">
      <div className="menu-title">{user.displayName}</div>
      {!isMe && (
        <>
          <div className="menu-label">
            Volume da voz <span>{vol}%</span>
          </div>
          <Slider
            value={vol}
            max={200}
            label="Volume da voz"
            onChange={(v) => {
              setSettings({ volumes: { ...getState().settings.volumes, [user.username]: v } });
              voice.applyVolumes();
            }}
          />
          <div className="menu-label">
            Volume da transmissão <span>{svol}%</span>
          </div>
          <Slider
            value={svol}
            max={200}
            label="Volume da transmissão"
            onChange={(v) => {
              setSettings({ streamVolumes: { ...getState().settings.streamVolumes, [user.username]: v } });
              voice.applyVolumes();
            }}
          />
        </>
      )}
      {isAdmin && (
        <>
          <div className="menu-sep" />
          {!isMe && (
            <button className="menu-item" onClick={() => admin('admin.mute', { on: !user.serverMuted })}>
              {user.serverMuted ? 'Tirar silêncio' : 'Silenciar'}
            </button>
          )}
          {user.online && (
            <div className="menu-sub">
              <div className="menu-label">Mover para</div>
              {rooms
                .filter((r) => r.id !== user.room)
                .map((r) => (
                  <button key={r.id} className="menu-item" onClick={() => admin('admin.move', { room: r.id })}>
                    {r.name}
                  </button>
                ))}
            </div>
          )}
          {!isMe && user.room && (
            <button className="menu-item danger" onClick={() => admin('admin.kick')}>
              Expulsar da sala
            </button>
          )}
          {!isMe && (
            <button className="menu-item danger" onClick={() => admin('admin.ban', { on: true })}>
              Banir
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function openMemberMenu(e, user) {
  e.preventDefault();
  setState({ ctxMenu: { x: e.clientX, y: e.clientY, height: 360, render: () => <MemberMenu user={user} /> } });
}

function Member({ user, inMyRoom }) {
  const speaking = useStore((s) => inMyRoom && s.speaking.has(user.username));
  return (
    <div className="member" onContextMenu={(e) => openMemberMenu(e, user)} title={user.username}>
      <Avatar user={user} size={24} speaking={speaking} />
      <span className="member-name">{user.displayName}</span>
      {user.streaming && <span className="live-badge">AO VIVO</span>}
      <span className="member-icons">
        {user.serverMuted && <Icon name="micOff" size={14} className="red" title="Silenciado pelo admin" />}
        {!user.serverMuted && user.muted && !user.deafened && <Icon name="micOff" size={14} title="Mutado" />}
        {user.deafened && <Icon name="headphonesOff" size={14} title="Ensurdecido" />}
      </span>
    </div>
  );
}

function RoomItem({ room }) {
  const users = useStore((s) => s.users);
  const current = useStore((s) => s.currentRoom);
  const members = users.filter((u) => u.room === room.id && u.online !== false);
  const active = current === room.id;
  return (
    <div className={'room' + (active ? ' active' : '')}>
      <button className="room-btn" onClick={() => joinRoom(room.id)} title={active ? 'Você está aqui' : 'Entrar na sala'}>
        <Icon name="speaker" size={18} />
        <span>{room.name}</span>
      </button>
      {members.length > 0 && (
        <div className="room-members">
          {members.map((u) => (
            <Member key={u.username} user={u} inMyRoom={active} />
          ))}
        </div>
      )}
    </div>
  );
}

function PresenceList() {
  const users = useStore((s) => s.users);
  const online = users.filter((u) => u.online).sort((a, b) => a.displayName.localeCompare(b.displayName));
  const offline = users.filter((u) => !u.online && !u.banned).sort((a, b) => a.displayName.localeCompare(b.displayName));
  return (
    <div className="presence">
      <div className="section-title">Online — {online.length}</div>
      {online.map((u) => (
        <div key={u.username} className="presence-row" onContextMenu={(e) => openMemberMenu(e, u)}>
          <span className="status-dot on" />
          <Avatar user={u} size={22} />
          <span className="member-name">{u.displayName}</span>
        </div>
      ))}
      <div className="section-title">Offline — {offline.length}</div>
      {offline.map((u) => (
        <div key={u.username} className="presence-row offline" onContextMenu={(e) => openMemberMenu(e, u)}>
          <span className="status-dot" />
          <Avatar user={u} size={22} />
          <span className="member-name">{u.displayName}</span>
        </div>
      ))}
    </div>
  );
}

function PingBars({ ping }) {
  const level = ping == null ? 0 : ping < 60 ? 3 : ping < 150 ? 2 : 1;
  return (
    <span className={'ping lvl' + level} title={ping == null ? 'Sem conexão' : `Ping: ${ping} ms`}>
      <i />
      <i />
      <i />
      <b>{ping == null ? '—' : ping + ' ms'}</b>
    </span>
  );
}

function VoicePanel() {
  const room = useStore((s) => s.rooms.find((r) => r.id === s.currentRoom));
  const status = useStore((s) => s.voiceStatus);
  const streaming = useStore((s) => s.streaming);
  const ping = useStore((s) => s.ping);
  if (!room) return null;
  const label = status === 'connected' ? 'Voz conectada' : status === 'reconnecting' ? 'Reconectando…' : 'Conectando…';
  return (
    <div className="voice-panel">
      <div className="voice-info">
        <div className={'voice-status ' + status}>{label}</div>
        <div className="voice-room">
          {room.name} · <PingBars ping={ping} />
        </div>
      </div>
      <button
        className={'icon-btn' + (streaming ? ' on' : '')}
        title={streaming ? 'Parar transmissão' : 'Transmitir tela'}
        disabled={status !== 'connected'}
        onClick={() => (streaming ? voice.stopShare() : setState({ modal: 'share' }))}
      >
        <Icon name={streaming ? 'screenOff' : 'screen'} />
      </button>
      <button className="icon-btn danger" title="Sair da sala" onClick={leaveRoom}>
        <Icon name="hangup" />
      </button>
    </div>
  );
}

function UserPanel() {
  const me = useStore((s) => s.users.find((u) => u.username === s.me));
  const muted = useStore((s) => s.muted);
  const deafened = useStore((s) => s.deafened);
  const pending = useStore((s) => s.pending.length);
  const mode = useStore((s) => s.settings.mode);
  const ptt = useStore((s) => s.settings.ptt);
  const connected = useStore((s) => s.connected);
  const ping = useStore((s) => s.ping);
  const inRoom = useStore((s) => !!s.currentRoom);
  if (!me) return null;
  return (
    <div className="user-panel">
      <Avatar user={me} size={34} />
      <div className="user-names">
        <div className="user-display">{me.displayName}</div>
        <div className="user-sub">
          {!connected ? 'reconectando…' : inRoom ? (mode === 'ptt' ? `PTT: ${ptt ? ptt.name : 'sem tecla'}` : 'ativação por voz') : <PingBars ping={ping} />}
        </div>
      </div>
      <button className={'icon-btn' + (muted ? ' red' : '')} title={muted ? 'Desmutar' : 'Mutar'} onClick={() => voice.setMuted(!muted)}>
        <Icon name={muted ? 'micOff' : 'mic'} />
      </button>
      <button className={'icon-btn' + (deafened ? ' red' : '')} title={deafened ? 'Parar de ensurdecer' : 'Ensurdecer'} onClick={() => voice.setDeafened(!deafened)}>
        <Icon name={deafened ? 'headphonesOff' : 'headphones'} />
      </button>
      {me.admin && (
        <button className="icon-btn badge-wrap" title="Painel do admin" onClick={() => setState({ modal: 'admin' })}>
          <Icon name="shield" />
          {pending > 0 && <span className="badge">{pending}</span>}
        </button>
      )}
      <button className="icon-btn" title="Configurações" onClick={() => setState({ modal: 'settings' })}>
        <Icon name="settings" />
      </button>
    </div>
  );
}

export function Sidebar() {
  const rooms = useStore((s) => s.rooms);
  return (
    <aside className="sidebar">
      <div className="sidebar-scroll">
        <div className="section-title">Salas de voz</div>
        {rooms.map((r) => (
          <RoomItem key={r.id} room={r} />
        ))}
        <PresenceList />
      </div>
      <VoicePanel />
      <UserPanel />
    </aside>
  );
}
