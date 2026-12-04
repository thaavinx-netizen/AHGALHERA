import { useEffect, useRef, useState } from 'react';
import { useStore, setState } from '../lib/store.js';
import { send } from '../lib/conn.js';
import { Avatar, Linkify } from './Common.jsx';
import { Icon } from './Icons.jsx';

function time(ts) {
  return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function Message({ m, grouped }) {
  const me = useStore((s) => s.me);
  const user = useStore((s) => s.users.find((u) => u.username === m.from));
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.text);
  const mine = m.from === me;

  const save = () => {
    const t = text.trim();
    if (t && t !== m.text) send({ t: 'chat.edit', id: m.id, text: t });
    setEditing(false);
  };

  return (
    <div className={'msg' + (grouped ? ' grouped' : '')}>
      {!grouped ? <Avatar user={user} size={34} /> : <span className="msg-time-hover">{time(m.ts)}</span>}
      <div className="msg-body">
        {!grouped && (
          <div className="msg-head">
            <span className="msg-name">{user ? user.displayName : m.from}</span>
            <span className="msg-time">{time(m.ts)}</span>
          </div>
        )}
        {editing ? (
          <div className="msg-edit">
            <textarea
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  save();
                }
                if (e.key === 'Escape') setEditing(false);
              }}
            />
            <div className="muted tiny">Enter salva · Esc cancela</div>
          </div>
        ) : (
          <div className="msg-text">
            <Linkify text={m.text} />
            {m.edited && <span className="muted tiny"> (editada)</span>}
          </div>
        )}
      </div>
      {mine && !editing && (
        <div className="msg-actions">
          <button
            className="icon-btn"
            title="Editar"
            onClick={() => {
              setText(m.text);
              setEditing(true);
            }}
          >
            <Icon name="edit" size={15} />
          </button>
          <button className="icon-btn" title="Apagar" onClick={() => send({ t: 'chat.delete', id: m.id })}>
            <Icon name="trash" size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

export function Chat() {
  const open = useStore((s) => s.chatOpen);
  const chat = useStore((s) => s.chat);
  const [text, setText] = useState('');
  const listRef = useRef(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [chat, open]);

  if (!open) {
    return (
      <aside className="chat collapsed">
        <button className="icon-btn" title="Abrir chat" onClick={() => setState({ chatOpen: true })}>
          <Icon name="chat" />
        </button>
      </aside>
    );
  }

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    send({ t: 'chat.send', text: t });
    setText('');
    stick.current = true;
  };

  return (
    <aside className="chat">
      <header className="chat-head">
        <Icon name="chat" size={18} />
        <h3>Chat geral</h3>
        <span className="muted tiny">só ao vivo</span>
        <div className="spacer" />
        <button className="icon-btn" title="Recolher chat" onClick={() => setState({ chatOpen: false })}>
          <Icon name="chevronRight" />
        </button>
      </header>
      <div
        className="chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {chat.length === 0 && <div className="muted small pad center">Nada por aqui ainda. As mensagens não ficam salvas.</div>}
        {chat.map((m, i) => {
          const prev = chat[i - 1];
          const grouped = prev && prev.from === m.from && m.ts - prev.ts < 5 * 60 * 1000;
          return <Message key={m.id} m={m} grouped={grouped} />;
        })}
      </div>
      <div className="chat-input">
        <textarea
          rows={1}
          value={text}
          maxLength={2000}
          placeholder="Mensagem"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
      </div>
    </aside>
  );
}
