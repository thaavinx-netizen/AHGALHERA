import { useEffect, useRef, useState } from 'react';
import { useStore, setState, setSettings, getState, toast, subscribe } from '../lib/store.js';
import { send, request } from '../lib/conn.js';
import { loadYouTube, fmtTime } from '../lib/youtube.js';
import { Slider } from './Common.jsx';
import { Icon } from './Icons.jsx';

function expectedPos(p) {
  if (!p) return 0;
  const st = p.state;
  return st.pos + (st.playing ? (performance.now() - p.receivedAt) / 1000 : 0);
}

// Controla o player oficial do YouTube seguindo o estado que vem do servidor.
function useYouTubeSync(hostRef) {
  const playerRef = useRef(null);
  const loadedRef = useRef(null); // id do item carregado
  const readyRef = useRef(false);
  const endedSent = useRef(null);

  useEffect(() => {
    let destroyed = false;
    const el = document.createElement('div');
    hostRef.current.appendChild(el);
    loadYouTube()
      .then((YT) => {
        if (destroyed) return;
        playerRef.current = new YT.Player(el, {
          width: '100%',
          height: '100%',
          playerVars: { autoplay: 1, controls: 0, disablekb: 1, rel: 0, playsinline: 1, iv_load_policy: 3, fs: 0, origin: location.origin },
          events: {
            onReady: () => {
              readyRef.current = true;
              sync();
            },
            onStateChange: (e) => {
              const p = getState().player;
              const cur = p && p.state.queue[p.state.index];
              if (e.data === 0 && cur && endedSent.current !== cur.id) {
                endedSent.current = cur.id;
                send({ t: 'player.ended', id: cur.id });
              }
            },
            onError: () => {
              const p = getState().player;
              const cur = p && p.state.queue[p.state.index];
              if (cur && endedSent.current !== cur.id) {
                endedSent.current = cur.id;
                send({ t: 'player.ended', id: cur.id, error: true });
              }
            },
          },
        });
      })
      .catch((e) => toast(e.message, 'error'));

    function sync() {
      const pl = playerRef.current;
      if (!pl || !readyRef.current || !pl.getPlayerState) return;
      const { player: p, settings, deafened, playerJoined } = getState();
      pl.setVolume(deafened ? 0 : settings.musicVolume);
      const cur = p && p.state.queue[p.state.index];
      // Só toca para quem clicou em "Juntar-se".
      if (!cur || !playerJoined) {
        if (loadedRef.current) {
          pl.stopVideo();
          loadedRef.current = null;
        }
        return;
      }
      const pos = expectedPos(p);
      if (loadedRef.current !== cur.id) {
        loadedRef.current = cur.id;
        endedSent.current = null;
        if (p.state.playing) pl.loadVideoById({ videoId: cur.videoId, startSeconds: pos });
        else pl.cueVideoById({ videoId: cur.videoId, startSeconds: pos });
        return;
      }
      const ps = pl.getPlayerState(); // 1 tocando, 2 pausado, 3 carregando, 5 parado
      if (p.state.playing) {
        if (ps !== 1 && ps !== 3) pl.playVideo();
        const t = pl.getCurrentTime();
        if (ps === 1 && Math.abs(t - pos) > 2.5) pl.seekTo(pos, true);
      } else {
        if (ps === 1 || ps === 3) pl.pauseVideo();
        if (Math.abs(pl.getCurrentTime() - pos) > 1) pl.seekTo(pos, true);
      }
    }

    let last = null;
    const iv = setInterval(sync, 2000);
    // Reage na hora quando o estado do player ou o volume mudam.
    const unsub = subscribe(() => {
      const s = getState();
      const key = s.player?.state.serverTime + ':' + s.settings.musicVolume + ':' + s.deafened + ':' + s.playerJoined;
      if (key !== last) {
        last = key;
        sync();
      }
    });
    return () => {
      destroyed = true;
      clearInterval(iv);
      unsub();
      try {
        playerRef.current && playerRef.current.destroy();
      } catch {}
      playerRef.current = null;
      el.remove();
    };
  }, []);
  return playerRef;
}

function Progress({ p }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(iv);
  }, []);
  const cur = p.state.queue[p.state.index];
  const pos = Math.min(expectedPos(p), cur.duration || Infinity);
  const pct = cur.duration ? (pos / cur.duration) * 100 : 0;
  return (
    <div className="progress">
      <span>{fmtTime(pos)}</span>
      <div
        className="progress-track"
        onClick={(e) => {
          if (!cur.duration) return;
          const r = e.currentTarget.getBoundingClientRect();
          send({ t: 'player.seek', pos: ((e.clientX - r.left) / r.width) * cur.duration });
        }}
      >
        <div className="progress-fill" style={{ width: pct + '%' }} />
      </div>
      <span>{cur.duration ? fmtTime(cur.duration) : '--:--'}</span>
    </div>
  );
}

function AddBox() {
  const [text, setText] = useState('');
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const isUrl = /^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(text.trim());

  const submit = async (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setBusy(true);
    try {
      if (isUrl) {
        setState({ playerJoined: true });
        const r = await request({ t: 'player.add', text: t }, 60000);
        toast(r.count ? (r.count > 1 ? `${r.count} músicas adicionadas` : 'Adicionada na fila') : 'Não achei esse vídeo', r.count ? 'info' : 'error');
        setText('');
        setResults(null);
      } else {
        const r = await request({ t: 'player.search', q: t });
        setResults(r.results);
      }
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const add = async (item) => {
    setState({ playerJoined: true });
    await request({ t: 'player.add', item }).catch(() => {});
    toast('Adicionada: ' + item.title);
  };

  return (
    <div className="add-box">
      <form onSubmit={submit} className="add-form">
        <Icon name="search" size={16} />
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Buscar música ou colar link do YouTube (vídeo ou playlist)" spellCheck={false} />
        <button className="btn primary small" disabled={busy || !text.trim()}>
          {busy ? '…' : isUrl ? 'Adicionar' : 'Buscar'}
        </button>
      </form>
      {results && (
        <div className="results">
          {results.length === 0 && <div className="muted small pad">Nada encontrado.</div>}
          {results.map((r) => (
            <button key={r.videoId} className="result" onClick={() => add(r)} title="Adicionar na fila">
              <img src={r.thumb} alt="" />
              <span className="result-text">
                <span className="result-title">{r.title}</span>
                <span className="muted small">
                  {r.channel} · {fmtTime(r.duration)}
                </span>
              </span>
              <Icon name="plus" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Queue({ p }) {
  const st = p.state;
  const upcoming = st.queue.slice(st.index + 1);
  const played = st.queue.slice(0, Math.max(0, st.index));
  const Row = ({ item, i, dim }) => (
    <div className={'queue-row' + (dim ? ' dim' : '')}>
      <span className="queue-n">{i}</span>
      <img src={item.thumb} alt="" />
      <span className="result-text">
        <span className="result-title">{item.title}</span>
        <span className="muted small">
          {item.channel} · {fmtTime(item.duration)} · por {item.addedBy}
        </span>
      </span>
      <button className="icon-btn" title="Tocar agora" onClick={() => send({ t: 'player.play', id: item.id })}>
        <Icon name="play" size={14} />
      </button>
      <button className="icon-btn" title="Tirar da fila" onClick={() => send({ t: 'player.remove', id: item.id })}>
        <Icon name="x" size={16} />
      </button>
    </div>
  );
  return (
    <div className="queue">
      <div className="section-title">Próximas — {upcoming.length}</div>
      {upcoming.length === 0 && <div className="muted small pad">Fila vazia. Quando acabar, toca música parecida.</div>}
      {upcoming.map((it, i) => (
        <Row key={it.id} item={it} i={i + 1} />
      ))}
      {played.length > 0 && st.repeat === 'all' && (
        <>
          <div className="section-title">Já tocaram</div>
          {played.map((it, i) => (
            <Row key={it.id} item={it} i={i + 1} dim />
          ))}
        </>
      )}
    </div>
  );
}

export function PlayerDock() {
  const hostRef = useRef(null);
  const p = useStore((s) => s.player);
  const expanded = useStore((s) => s.playerExpanded);
  const showVideo = useStore((s) => s.playerShowVideo);
  const joined = useStore((s) => s.playerJoined);
  const vol = useStore((s) => s.settings.musicVolume);
  useYouTubeSync(hostRef);
  const st = p && p.state;
  const cur = st && st.queue[st.index];

  return (
    <div className={'player-dock' + (expanded ? ' expanded' : '') + (cur ? '' : ' idle')}>
      {expanded && (
        <div className="player-panel">
          <div className="player-cover-big">
            {cur && (
              <button className="btn small video-toggle" onClick={() => setState({ playerShowVideo: !showVideo })}>
                <Icon name={showVideo ? 'music' : 'eye'} size={14} /> {showVideo ? 'Ver capa' : 'Ver vídeo'}
              </button>
            )}
            {cur && showVideo ? null : cur ? (
              <>
                <img src={`https://i.ytimg.com/vi/${cur.videoId}/hqdefault.jpg`} alt="" />
                <div className="player-cover-title">{cur.title}</div>
                <div className="muted">{cur.channel}</div>
              </>
            ) : (
              <div className="muted">
                <Icon name="music" size={40} />
                <p>Busque uma música pra começar.</p>
              </div>
            )}
          </div>
          <div className="player-side">
            <AddBox />
            {p && <Queue p={p} />}
          </div>
        </div>
      )}
      {/* O player do YouTube toca escondido; na tela aparece só a capa. */}
      <div className={'yt-host' + (expanded && showVideo && cur ? ' visible' : '')} ref={hostRef} aria-hidden="true" />
      <div className="player-bar">
        <div className="player-mini-slot" onClick={() => setState({ playerExpanded: !expanded })} title={expanded ? 'Recolher' : 'Fila e busca'}>
          {cur ? <img src={`https://i.ytimg.com/vi/${cur.videoId}/mqdefault.jpg`} alt="" /> : <Icon name="music" size={22} />}
        </div>
        <div className="player-info" onClick={() => setState({ playerExpanded: !expanded })}>
          {cur ? (
            <>
              <div className="player-title" title={cur.title}>
                {cur.title}
              </div>
              <div className="muted small ellipsis">
                {cur.channel} · por {cur.addedBy}
              </div>
            </>
          ) : (
            <div className="muted small">
              <Icon name="music" size={14} /> Nenhuma música. Clique para adicionar.
            </div>
          )}
        </div>
        <div className="player-center">
          {cur && !joined ? (
            <div className="join-music">
              <button className="btn primary" onClick={() => setState({ playerJoined: true })}>
                <Icon name="music" size={16} /> Juntar-se à música
              </button>
              <span className="muted small">A sala tá ouvindo música. Só toca pra você se entrar.</span>
            </div>
          ) : (
          <>
          <div className="player-buttons">
            <button className={'icon-btn' + (st?.shuffle ? ' on' : '')} title="Embaralhar" onClick={() => send({ t: 'player.shuffle' })}>
              <Icon name="shuffle" />
            </button>
            <button className="icon-btn round" title={st?.playing ? 'Pausar' : 'Tocar'} disabled={!cur} onClick={() => send({ t: 'player.pause' })}>
              <Icon name={st?.playing ? 'pause' : 'play'} />
            </button>
            <button className="icon-btn" title="Pular" disabled={!cur} onClick={() => send({ t: 'player.skip' })}>
              <Icon name="skip" />
            </button>
            <button
              className={'icon-btn repeat' + (st && st.repeat !== 'off' ? ' on' : '')}
              title={st?.repeat === 'one' ? 'Repetir: esta música' : st?.repeat === 'all' ? 'Repetir: fila' : 'Repetir: desligado'}
              onClick={() => send({ t: 'player.repeat' })}
            >
              <Icon name="repeat" />
              {st?.repeat === 'one' && <span className="repeat-one">1</span>}
            </button>
          </div>
          {cur && <Progress p={p} />}
          </>
          )}
        </div>
        <div className="player-right">
          {joined && (
            <button className="icon-btn" title="Sair da música (para de tocar só pra você)" onClick={() => setState({ playerJoined: false, playerShowVideo: false })}>
              <Icon name="logout" />
            </button>
          )}
          <button
            className={'icon-btn' + (expanded && showVideo ? ' on' : '')}
            title={expanded && showVideo ? 'Esconder vídeo' : 'Ver vídeo'}
            disabled={!cur}
            onClick={() => setState(expanded && showVideo ? { playerShowVideo: false } : { playerExpanded: true, playerShowVideo: true })}
          >
            <Icon name="screen" />
          </button>
          <Icon name={vol === 0 ? 'volumeOff' : 'volume'} />
          <Slider value={vol} label="Volume da música" onChange={(v) => setSettings({ musicVolume: v })} />
          <button className="icon-btn" title={expanded ? 'Recolher' : 'Fila e busca'} onClick={() => setState({ playerExpanded: !expanded })}>
            <Icon name={expanded ? 'chevronDown' : 'list'} />
          </button>
        </div>
      </div>
    </div>
  );
}
