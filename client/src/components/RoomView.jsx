import { useEffect, useRef, useState } from 'react';
import { useStore, setState, setSettings, getState, userByName } from '../lib/store.js';
import { voice } from '../lib/voice.js';
import { joinRoom } from '../lib/conn.js';
import { Avatar, Slider } from './Common.jsx';
import { openMemberMenu } from './Sidebar.jsx';
import { Icon } from './Icons.jsx';

// Janelas soltas abertas (identity -> Window)
const popouts = new Map();

function openPopout(identity) {
  const track = voice.videoTrackOf(identity);
  if (!track) return;
  const existing = popouts.get(identity);
  if (existing && !existing.closed) return existing.focus();
  const w = window.open('about:blank', 'popout-' + identity, 'width=1280,height=720');
  if (!w) return;
  const u = userByName(identity);
  const doc = w.document;
  doc.title = `${u ? u.displayName : identity} — Ah Galhera`;
  doc.body.style.cssText = 'margin:0;background:#000;overflow:hidden;height:100vh';
  const v = doc.createElement('video');
  v.autoplay = true;
  v.muted = true;
  v.playsInline = true;
  v.style.cssText = 'width:100vw;height:100vh;object-fit:contain;background:#000;display:block';
  v.srcObject = new MediaStream([track]);
  v.title = 'Clique duas vezes para tela cheia';
  v.addEventListener('dblclick', () => (doc.fullscreenElement ? doc.exitFullscreen() : v.requestFullscreen()));
  doc.body.appendChild(v);
  v.play().catch(() => {});
  popouts.set(identity, w);
  setState((s) => ({ popouts: { ...s.popouts, [identity]: true } }));
  w.addEventListener('beforeunload', () => {
    popouts.delete(identity);
    setState((s) => {
      const p = { ...s.popouts };
      delete p[identity];
      return { popouts: p };
    });
  });
}

function closePopout(identity) {
  const w = popouts.get(identity);
  if (w && !w.closed) w.close();
  popouts.delete(identity);
}

// Mantém as janelas soltas com o vídeo certo (a transmissão pode reconectar).
function syncPopouts(streams, watching) {
  for (const [identity, w] of popouts) {
    if (!watching.includes(identity) || !streams.find((s) => s.identity === identity)) {
      closePopout(identity);
      continue;
    }
    const track = voice.videoTrackOf(identity);
    const v = w.document.querySelector('video');
    if (track && v && v.srcObject?.getVideoTracks()[0] !== track) v.srcObject = new MediaStream([track]);
  }
}

function VideoTile({ stream }) {
  const ref = useRef(null);
  const boxRef = useRef(null);
  const user = useStore((s) => s.users.find((u) => u.username === stream.identity));
  const vol = useStore((s) => s.settings.streamVolumes[stream.identity] ?? 100);
  const popped = useStore((s) => !!s.popouts[stream.identity]);
  const [hover, setHover] = useState(false);
  const hideTimer = useRef(null);

  useEffect(() => {
    const track = voice.videoTrackOf(stream.identity);
    const v = ref.current;
    if (!v) return;
    if (track && !popped) {
      if (v.srcObject?.getVideoTracks()[0] !== track) v.srcObject = new MediaStream([track]);
      v.play().catch(() => {});
    } else {
      v.srcObject = null;
    }
  }, [stream.identity, stream.ready, popped]);

  const poke = () => {
    setHover(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setHover(false), 2500);
  };

  const fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else boxRef.current?.requestFullscreen();
  };

  return (
    <div className={'video-tile' + (hover ? ' show-ui' : '')} ref={boxRef} onMouseMove={poke} onMouseLeave={() => setHover(false)} onDoubleClick={fullscreen}>
      <video ref={ref} autoPlay muted playsInline />
      {!stream.ready && !popped && <div className="video-msg">Carregando transmissão…</div>}
      {popped && (
        <div className="video-msg">
          Em janela solta
          <button className="btn small" onClick={() => closePopout(stream.identity)}>
            Trazer de volta
          </button>
        </div>
      )}
      <div className="video-top">
        <Avatar user={user} size={22} />
        <span className="video-name">{user ? user.displayName : stream.identity}</span>
        <span className="live-badge">AO VIVO</span>
      </div>
      <div className="video-controls">
        {!stream.local && stream.hasAudio && (
          <div className="video-volume">
            <Icon name={vol === 0 ? 'volumeOff' : 'volume'} size={18} />
            <Slider
              value={vol}
              max={200}
              label="Volume da transmissão"
              onChange={(v) => {
                setSettings({ streamVolumes: { ...getState().settings.streamVolumes, [stream.identity]: v } });
                voice.applyVolumes();
              }}
            />
          </div>
        )}
        <div className="spacer" />
        <button className="icon-btn" title="Janela solta" onClick={() => openPopout(stream.identity)}>
          <Icon name="popout" />
        </button>
        <button className="icon-btn" title="Tela cheia" onClick={fullscreen}>
          <Icon name="fullscreen" />
        </button>
        <button className="icon-btn" title="Parar de assistir" onClick={() => voice.unwatch(stream.identity)}>
          <Icon name="x" />
        </button>
      </div>
    </div>
  );
}

function StreamCard({ stream, compact }) {
  const user = useStore((s) => s.users.find((u) => u.username === stream.identity));
  const name = stream.local ? 'Você' : user ? user.displayName : stream.identity;
  return (
    <div className={'stream-card' + (compact ? ' compact' : '')}>
      <Avatar user={user} size={compact ? 28 : 56} />
      <div className="stream-card-text">
        <div className="stream-card-name">
          {name} <span className="live-badge">AO VIVO</span>
        </div>
        {!compact && <div className="muted small">{stream.local ? 'está transmitindo' : 'está transmitindo a tela'}</div>}
      </div>
      <button className="btn primary" onClick={() => voice.watch(stream.identity)}>
        <Icon name="eye" size={16} /> Assistir
      </button>
    </div>
  );
}

function MemberGrid({ roomId }) {
  const users = useStore((s) => s.users);
  const speaking = useStore((s) => s.speaking);
  const members = users.filter((u) => u.room === roomId);
  return (
    <div className="member-grid">
      {members.map((u) => (
        <div key={u.username} className={'member-tile' + (speaking.has(u.username) ? ' speaking' : '')} onContextMenu={(e) => openMemberMenu(e, u)}>
          <Avatar user={u} size={72} speaking={speaking.has(u.username)} />
          <div className="member-tile-name">
            {u.displayName}
            {(u.muted || u.serverMuted) && <Icon name="micOff" size={14} />}
            {u.deafened && <Icon name="headphonesOff" size={14} />}
          </div>
        </div>
      ))}
    </div>
  );
}

export function RoomView() {
  const roomId = useStore((s) => s.currentRoom);
  const room = useStore((s) => s.rooms.find((r) => r.id === s.currentRoom));
  const rooms = useStore((s) => s.rooms);
  const streams = useStore((s) => s.streams);
  const watching = useStore((s) => s.watching);
  const status = useStore((s) => s.voiceStatus);

  useEffect(() => syncPopouts(streams, watching), [streams, watching]);

  if (!room) {
    return (
      <section className="room-view empty">
        <div className="empty-state">
          <img src="./icon.png" alt="" width="96" height="96" />
          <h2>E aí, galera!</h2>
          <p className="muted">Escolhe uma sala pra entrar.</p>
          <div className="room-quick">
            {rooms.map((r) => (
              <button key={r.id} className="btn" onClick={() => joinRoom(r.id)}>
                {r.name}
              </button>
            ))}
          </div>
        </div>
      </section>
    );
  }

  const watched = streams.filter((s) => watching.includes(s.identity));
  const notWatched = streams.filter((s) => !watching.includes(s.identity));

  return (
    <section className="room-view">
      <header className="room-header">
        <Icon name="speaker" />
        <h2>{room.name}</h2>
        {status !== 'connected' && <span className="muted small">{status === 'reconnecting' ? 'reconectando…' : 'conectando…'}</span>}
      </header>
      {watched.length > 0 ? (
        <div className="stage">
          <div className={'video-grid n' + Math.min(watched.length, 4)}>
            {watched.map((s) => (
              <VideoTile key={s.identity} stream={s} />
            ))}
          </div>
          {notWatched.length > 0 && (
            <div className="stream-strip">
              {notWatched.map((s) => (
                <StreamCard key={s.identity} stream={s} compact />
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="lobby">
          {streams.length > 0 && (
            <div className="stream-list">
              {streams.map((s) => (
                <StreamCard key={s.identity} stream={s} />
              ))}
            </div>
          )}
          <MemberGrid roomId={roomId} />
          {streams.length === 0 && status === 'connected' && (
            <div className="lobby-hint">
              <button className="btn" onClick={() => setState({ modal: 'share' })}>
                <Icon name="screen" size={16} /> Transmitir tela
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
