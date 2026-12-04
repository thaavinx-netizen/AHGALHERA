import { useEffect, useRef } from 'react';
import { useStore, avatarUrl, setState } from '../lib/store.js';
import { Icon } from './Icons.jsx';

const COLORS = ['#e5484d', '#f76b15', '#ffb224', '#46a758', '#12a594', '#0090ff', '#8e4ec6', '#d6409f'];

export function Avatar({ user, size = 32, speaking = false }) {
  const url = avatarUrl(user);
  const name = (user && (user.displayName || user.username)) || '?';
  const color = COLORS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  return (
    <span className={'avatar' + (speaking ? ' speaking' : '')} style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {url ? <img src={url} alt="" draggable={false} /> : <span className="avatar-fallback" style={{ background: color }}>{name.slice(0, 1).toUpperCase()}</span>}
    </span>
  );
}

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Fechar">
            <Icon name="x" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={'toast ' + t.kind}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function ContextMenu() {
  const menu = useStore((s) => s.ctxMenu);
  const ref = useRef(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e) => {
      if (ref.current && ref.current.contains(e.target)) return;
      setState({ ctxMenu: null });
    };
    const onKey = (e) => e.key === 'Escape' && setState({ ctxMenu: null });
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
    };
  }, [menu]);
  if (!menu) return null;
  const x = Math.min(menu.x, window.innerWidth - 240);
  const y = Math.min(menu.y, window.innerHeight - 40 - (menu.height || 300));
  return (
    <div className="ctx-menu" ref={ref} style={{ left: x, top: Math.max(8, y) }}>
      {menu.render()}
    </div>
  );
}

export function Slider({ value, min = 0, max = 100, onChange, label, className = '' }) {
  return (
    <input
      type="range"
      className={'slider ' + className}
      min={min}
      max={max}
      value={value}
      aria-label={label}
      style={{ '--pct': `${((value - min) / (max - min)) * 100}%` }}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}

// Transforma links em <a> (abrem no navegador).
const URL_RE = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g;
export function Linkify({ text }) {
  const parts = text.split(URL_RE);
  return parts.map((p, i) =>
    i % 2 === 1 ? (
      <a key={i} href={p} target="_blank" rel="noreferrer">
        {p}
      </a>
    ) : (
      <span key={i}>{p}</span>
    ),
  );
}
