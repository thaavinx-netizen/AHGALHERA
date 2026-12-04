import { useState } from 'react';
import { useStore, setState } from '../lib/store.js';
import { login, connect, stop } from '../lib/conn.js';
import { bridge } from '../lib/bridge.js';

function Shell({ children }) {
  return (
    <div className="auth">
      <div className="auth-card">
        <div className="auth-logo">
          <img src="./icon.png" alt="" width="72" height="72" />
          <h1>Ah Galhera</h1>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Login() {
  const s = {
    serverUrl: useStore((st) => st.serverUrl),
    username: useStore((st) => st.username),
    loginError: useStore((st) => st.loginError),
  };
  const [server, setServer] = useState(s.serverUrl || '');
  const [name, setName] = useState(s.username || '');
  const [err, setErr] = useState('');
  const submit = (e) => {
    e.preventDefault();
    const n = name.trim();
    if (!server.trim()) return setErr('Coloca o endereço do servidor.');
    if (!/^[\p{L}\p{N}_.-]{2,20}$/u.test(n)) return setErr('O nome precisa ter de 2 a 20 letras ou números (pode usar . _ -), sem espaço.');
    setErr('');
    login(server.trim(), n);
  };
  return (
    <Shell>
      <form onSubmit={submit} className="auth-form">
        <label>
          Endereço do servidor
          <input value={server} onChange={(e) => setServer(e.target.value)} placeholder="ex.: 100.101.102.103:7777" spellCheck={false} />
        </label>
        <label>
          Nome de usuário
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="seu nome" maxLength={20} autoFocus spellCheck={false} />
        </label>
        {(err || s.loginError) && <p className="form-error">{err || s.loginError}</p>}
        <button className="btn primary big" type="submit">
          Entrar
        </button>
        <p className="muted small">Sem senha: o Gustavo aprova seu acesso uma vez e este PC fica lembrado.</p>
      </form>
    </Shell>
  );
}

export function Connecting() {
  return (
    <Shell>
      <p className="center muted">Conectando…</p>
      <button className="btn ghost" onClick={() => { stop(); setState({ phase: 'login' }); }}>
        Cancelar
      </button>
    </Shell>
  );
}

export function Pending() {
  const code = useStore((s) => s.pendingCode);
  const [copied, setCopied] = useState(false);
  return (
    <Shell>
      <p className="center">Manda esse código pro Gustavo aprovar sua entrada:</p>
      <button
        className="pending-code"
        title="Clique para copiar"
        onClick={() => {
          navigator.clipboard.writeText(code).then(() => setCopied(true));
        }}
      >
        {code}
      </button>
      <p className="center muted small">{copied ? 'Copiado!' : 'Clique no código para copiar.'} Assim que ele aprovar, você entra sozinho.</p>
      <button
        className="btn ghost"
        onClick={() => {
          stop();
          setState({ phase: 'login' });
        }}
      >
        Voltar
      </button>
    </Shell>
  );
}

export function Blocked({ kind }) {
  return (
    <Shell>
      {kind === 'banned' ? (
        <p className="center">Você foi banido deste servidor.</p>
      ) : (
        <>
          <p className="center">Seu pedido de acesso foi recusado.</p>
          <button
            className="btn primary"
            onClick={async () => {
              setState({ phase: 'connecting' });
              connect();
            }}
          >
            Pedir de novo
          </button>
        </>
      )}
      <button
        className="btn ghost"
        onClick={async () => {
          await bridge.storeSet({ username: '' });
          setState({ phase: 'login', username: '' });
        }}
      >
        Usar outro nome
      </button>
    </Shell>
  );
}
