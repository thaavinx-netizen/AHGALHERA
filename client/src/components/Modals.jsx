import { useEffect, useState } from 'react';
import { useStore, setState, setSettings, getState, toast, httpBase } from '../lib/store.js';
import { send, logout } from '../lib/conn.js';
import { voice } from '../lib/voice.js';
import { bridge } from '../lib/bridge.js';
import { Avatar, Modal, Slider } from './Common.jsx';
import { Icon } from './Icons.jsx';

const close = () => setState({ modal: null });

// ---------------- Configurações ----------------
function ProfileTab() {
  const me = useStore((s) => s.users.find((u) => u.username === s.me));
  const [name, setName] = useState(me ? me.displayName : '');
  const [busy, setBusy] = useState(false);
  if (!me) return null;

  const upload = async (file) => {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) return toast('Imagem muito grande (máximo 4 MB).', 'error');
    setBusy(true);
    try {
      const { username, token } = getState();
      const res = await fetch(httpBase() + '/api/avatar', {
        method: 'POST',
        headers: { 'Content-Type': file.type, 'x-user': username, 'x-token': token },
        body: file,
      });
      if (!res.ok) throw new Error((await res.text()) || 'erro ' + res.status);
      toast('Foto atualizada!');
    } catch (e) {
      toast('Não consegui enviar a foto: ' + e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-section">
      <div className="profile-row">
        <Avatar user={me} size={96} />
        <div>
          <label className="btn">
            {busy ? 'Enviando…' : 'Trocar foto'}
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => upload(e.target.files[0])} />
          </label>
          <p className="muted small">PNG, JPG, WEBP ou GIF animado, até 4 MB.</p>
        </div>
      </div>
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) {
            send({ t: 'profile', displayName: name.trim() });
            toast('Apelido salvo!');
          }
        }}
      >
        <label htmlFor="apelido">Apelido</label>
        <div className="row">
          <input id="apelido" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
          <button className="btn primary">Salvar</button>
        </div>
        <p className="muted small">Seu usuário é @{me.username} (esse não muda).</p>
      </form>
    </div>
  );
}

function Meter({ threshold, showThreshold }) {
  const level = useStore((s) => s.micLevel);
  const pct = (db) => Math.max(0, Math.min(100, ((db + 80) / 80) * 100));
  return (
    <div className="meter">
      <div className={'meter-fill' + (level > threshold ? ' hot' : '')} style={{ width: pct(level) + '%' }} />
      {showThreshold && <div className="meter-threshold" style={{ left: pct(threshold) + '%' }} />}
    </div>
  );
}

function VoiceTab() {
  const s = useStore((st) => st.settings);
  const [inputs, setInputs] = useState([]);
  const [outputs, setOutputs] = useState([]);
  const [testing, setTesting] = useState(false);
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        await voice.ensureMic(); // também libera os nomes dos dispositivos
      } catch (e) {
        toast('Não consegui abrir o microfone: ' + e.message, 'error');
      }
      const devs = await navigator.mediaDevices.enumerateDevices();
      if (!alive) return;
      setInputs(devs.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications'));
      setOutputs(devs.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'communications'));
    };
    load();
    navigator.mediaDevices.addEventListener('devicechange', load);
    return () => {
      alive = false;
      navigator.mediaDevices.removeEventListener('devicechange', load);
      voice.stopMicTest();
      voice.releaseMicIfIdle();
    };
  }, []);

  const label = (d, i, kind) => d.label || `${kind} ${i + 1}`;

  const captureKey = async () => {
    setCapturing(true);
    let binding = null;
    if (bridge.isElectron) {
      binding = await bridge.pttCapture();
    } else {
      binding = await new Promise((resolve) => {
        const fn = (e) => {
          e.preventDefault();
          window.removeEventListener('keydown', fn, true);
          resolve({ type: 'browser', code: e.code, name: e.code });
        };
        window.addEventListener('keydown', fn, true);
      });
    }
    setCapturing(false);
    if (binding) {
      setSettings({ ptt: binding });
      bridge.pttSet(binding);
    }
  };

  return (
    <div className="settings-section">
      <div className="grid2">
        <div className="field">
          <label htmlFor="in">Microfone</label>
          <select
            id="in"
            value={s.inputDevice}
            onChange={(e) => {
              setSettings({ inputDevice: e.target.value });
              voice.refreshMic();
            }}
          >
            {inputs.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.deviceId === 'default' ? 'Padrão do Windows' : label(d, i, 'Microfone')}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="out">Saída de som</label>
          <select
            id="out"
            value={s.outputDevice}
            onChange={(e) => {
              setSettings({ outputDevice: e.target.value });
              voice.setOutputDevice(e.target.value);
            }}
          >
            {outputs.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.deviceId === 'default' ? 'Padrão do Windows' : label(d, i, 'Saída')}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="field">
        <label>Modo do microfone</label>
        <div className="segmented">
          <button
            className={s.mode === 'vad' ? 'on' : ''}
            onClick={() => {
              setSettings({ mode: 'vad' });
              voice.applyGate();
              bridge.pttSet(null);
            }}
          >
            Ativação por voz
          </button>
          <button
            className={s.mode === 'ptt' ? 'on' : ''}
            onClick={() => {
              setSettings({ mode: 'ptt' });
              voice.applyGate();
              bridge.pttSet(getState().settings.ptt);
            }}
          >
            Apertar para falar
          </button>
        </div>
      </div>

      {s.mode === 'ptt' ? (
        <div className="field">
          <label>Tecla de apertar para falar</label>
          <div className="row">
            <span className="keycap">{capturing ? 'Aperte uma tecla ou botão do mouse…' : s.ptt ? s.ptt.name : 'Nenhuma'}</span>
            <button className="btn" onClick={captureKey} disabled={capturing}>
              {s.ptt ? 'Trocar tecla' : 'Escolher tecla'}
            </button>
          </div>
          <p className="muted small">Funciona mesmo com o Ah Galhera minimizado ou dentro de um jogo.</p>
        </div>
      ) : (
        <div className="field">
          <label>
            Sensibilidade <span className="muted small">(o microfone abre quando passa da linha)</span>
          </label>
          <Slider
            value={s.vadThreshold}
            min={-80}
            max={-10}
            label="Sensibilidade"
            onChange={(v) => {
              setSettings({ vadThreshold: v });
              voice.applyGate();
            }}
          />
        </div>
      )}
      <Meter threshold={s.vadThreshold} showThreshold={s.mode === 'vad'} />

      <label className="toggle">
        <input
          type="checkbox"
          checked={s.noiseSuppression}
          onChange={(e) => {
            setSettings({ noiseSuppression: e.target.checked });
            voice.refreshMic();
          }}
        />
        <span className="toggle-ui" />
        <span>
          Supressão de ruído <span className="muted small">(tira teclado, ventilador, barulho de fundo)</span>
        </span>
      </label>

      <div className="row">
        <button
          className={'btn' + (testing ? ' primary' : '')}
          onClick={async () => {
            if (testing) {
              voice.stopMicTest();
              setTesting(false);
            } else {
              try {
                await voice.startMicTest();
                setTesting(true);
              } catch (e) {
                toast('Teste falhou: ' + e.message, 'error');
              }
            }
          }}
        >
          <Icon name="mic" size={16} /> {testing ? 'Parar teste' : 'Testar microfone'}
        </button>
        {testing && <span className="muted small">Fale algo: você está ouvindo sua voz como os outros ouvem.</span>}
      </div>
    </div>
  );
}

function AppTab() {
  const [auto, setAuto] = useState(null);
  const [version, setVersion] = useState('');
  const server = useStore((s) => s.serverUrl);
  useEffect(() => {
    bridge.autostart().then(setAuto);
    bridge.version().then(setVersion);
  }, []);
  return (
    <div className="settings-section">
      {bridge.isElectron && (
        <label className="toggle">
          <input type="checkbox" checked={!!auto} onChange={async (e) => setAuto(await bridge.autostart(e.target.checked))} />
          <span className="toggle-ui" />
          <span>Abrir junto com o Windows (fica na bandeja)</span>
        </label>
      )}
      <p className="muted small">
        Servidor: {server} · Versão {version}
      </p>
      <p className="muted small">Fechar a janela só esconde o app na bandeja, perto do relógio. Para sair de verdade, clique com o botão direito no ícone da bandeja.</p>
      <button
        className="btn danger"
        onClick={() => {
          close();
          logout();
        }}
      >
        <Icon name="logout" size={16} /> Sair da conta
      </button>
    </div>
  );
}

export function SettingsModal() {
  const [tab, setTab] = useState('voz');
  return (
    <Modal title="Configurações" onClose={close} wide>
      <div className="tabs">
        {[
          ['perfil', 'Perfil'],
          ['voz', 'Voz e áudio'],
          ['app', 'App'],
        ].map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'perfil' && <ProfileTab />}
      {tab === 'voz' && <VoiceTab />}
      {tab === 'app' && <AppTab />}
    </Modal>
  );
}

// ---------------- Admin ----------------
export function AdminModal() {
  const pending = useStore((s) => s.pending);
  const users = useStore((s) => s.users);
  const rooms = useStore((s) => s.rooms);
  const me = useStore((s) => s.me);
  const [confirm, setConfirm] = useState(null);
  const act = (t, username, extra = {}) => send({ t, username, ...extra });
  const roomName = (id) => rooms.find((r) => r.id === id)?.name;
  const sorted = [...users].sort((a, b) => (b.online - a.online) || a.displayName.localeCompare(b.displayName));

  return (
    <Modal title="Painel do admin" onClose={close} wide>
      <h3 className="sub-title">Pedidos de acesso</h3>
      {pending.length === 0 && <p className="muted small">Nenhum pedido agora.</p>}
      {pending.map((p) => (
        <div key={p.code} className="admin-row">
          <span className="code">{p.code}</span>
          <span className="grow">
            <b>{p.username}</b> {p.reauth && <span className="muted small">(já tinha conta: trocou de PC)</span>}
          </span>
          <button className="btn primary small" onClick={() => send({ t: 'admin.approve', code: p.code })}>
            <Icon name="check" size={14} /> Aprovar
          </button>
          <button className="btn small" onClick={() => send({ t: 'admin.reject', code: p.code })}>
            Recusar
          </button>
        </div>
      ))}

      <h3 className="sub-title">Usuários ({users.length})</h3>
      <div className="admin-users">
        {sorted.map((u) => (
          <div key={u.username} className={'admin-row' + (u.banned ? ' dim' : '')}>
            <Avatar user={u} size={30} />
            <span className="grow">
              <b>{u.displayName}</b> <span className="muted small">@{u.username}</span>
              <br />
              <span className="muted small">
                {u.banned ? 'banido' : u.online ? (u.room ? 'em ' + roomName(u.room) : 'online') : 'offline'}
                {u.admin ? ' · admin' : ''}
                {u.serverMuted ? ' · silenciado' : ''}
              </span>
            </span>
            {u.username !== me && (
              <>
                {u.online && (
                  <select className="small-select" value="" onChange={(e) => e.target.value && act('admin.move', u.username, { room: e.target.value })} aria-label="Mover para sala">
                    <option value="">Mover…</option>
                    {rooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                )}
                <button className="btn small" onClick={() => act('admin.mute', u.username, { on: !u.serverMuted })}>
                  {u.serverMuted ? 'Tirar silêncio' : 'Silenciar'}
                </button>
                {u.room && (
                  <button className="btn small" onClick={() => act('admin.kick', u.username)}>
                    Expulsar
                  </button>
                )}
                <button className="btn small" onClick={() => act('admin.ban', u.username, { on: !u.banned })}>
                  {u.banned ? 'Desbanir' : 'Banir'}
                </button>
                {confirm === u.username ? (
                  <button
                    className="btn small danger"
                    onClick={() => {
                      act('admin.remove', u.username);
                      setConfirm(null);
                    }}
                  >
                    Confirmar
                  </button>
                ) : (
                  <button className="btn small danger" onClick={() => setConfirm(u.username)}>
                    Remover
                  </button>
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ---------------- Escolher o que transmitir ----------------
export function ShareModal() {
  const [sources, setSources] = useState(null);
  const [tab, setTab] = useState('screen');
  const [selected, setSelected] = useState(null);
  const [audio, setAudio] = useState('system');

  useEffect(() => {
    let alive = true;
    const load = () =>
      bridge.screenSources().then((list) => {
        if (!alive) return;
        if (list === null) {
          // Navegador (modo de teste): usa o seletor do próprio navegador.
          setSources([]);
          return;
        }
        setSources(list);
      });
    load();
    const iv = setInterval(load, 4000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, []);

  const browserMode = !bridge.isElectron;
  const list = (sources || []).filter((s) => s.type === tab);
  const sel = (sources || []).find((s) => s.id === selected);
  const audioMode = sel && sel.type === 'screen' && audio === 'app' ? 'system' : audio;

  const start = () => {
    close();
    voice.startShare({ sourceId: selected, audioMode });
  };

  return (
    <Modal title="Transmitir tela" onClose={close} wide>
      {browserMode ? (
        <p className="muted">No modo navegador, o próprio navegador vai perguntar o que transmitir.</p>
      ) : (
        <>
          <div className="tabs">
            <button className={tab === 'screen' ? 'on' : ''} onClick={() => setTab('screen')}>
              Telas
            </button>
            <button className={tab === 'window' ? 'on' : ''} onClick={() => setTab('window')}>
              Janelas
            </button>
          </div>
          <div className="source-grid">
            {sources === null && <p className="muted">Carregando…</p>}
            {list.map((s) => (
              <button key={s.id} className={'source' + (selected === s.id ? ' on' : '')} onClick={() => setSelected(s.id)} onDoubleClick={() => { setSelected(s.id); }}>
                <img src={s.thumbnail} alt="" />
                <span className="source-name">
                  {s.icon && <img src={s.icon} alt="" className="source-icon" />}
                  {s.name}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="field">
        <label>Som da transmissão</label>
        <div className="segmented">
          <button className={audioMode === 'system' ? 'on' : ''} onClick={() => setAudio('system')}>
            PC inteiro
          </button>
          <button className={audioMode === 'app' ? 'on' : ''} disabled={!!sel && sel.type === 'screen'} title={sel && sel.type === 'screen' ? 'Só para janelas' : ''} onClick={() => setAudio('app')}>
            Só o app
          </button>
          <button className={audioMode === 'none' ? 'on' : ''} onClick={() => setAudio('none')}>
            Sem som
          </button>
        </div>
        <p className="muted small">
          {audioMode === 'system' && 'Todo o som do PC, menos as vozes da call (sem eco).'}
          {audioMode === 'app' && 'Só o som do programa da janela escolhida.'}
          {audioMode === 'none' && 'Só a imagem.'} Sempre em 1080p 60fps.
        </p>
      </div>
      <div className="modal-foot">
        <button className="btn ghost" onClick={close}>
          Cancelar
        </button>
        <button className="btn primary" disabled={!browserMode && !selected} onClick={start}>
          <Icon name="screen" size={16} /> Transmitir
        </button>
      </div>
    </Modal>
  );
}
