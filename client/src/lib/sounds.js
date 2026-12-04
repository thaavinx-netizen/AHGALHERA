// Sons de entrar/sair da sala (gerados na hora, sem arquivos).
import { getState } from './store.js';

let ctx = null;
let sink = null;

async function context() {
  if (!ctx) ctx = new AudioContext();
  const out = getState().settings.outputDevice;
  if (ctx.setSinkId && sink !== out) {
    try {
      await ctx.setSinkId(out === 'default' ? '' : out);
      sink = out;
    } catch {}
  }
  if (ctx.state === 'suspended') await ctx.resume();
  return ctx;
}

function tone(c, freq, start, dur, vol) {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(vol, start + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(c.destination);
  o.start(start);
  o.stop(start + dur + 0.05);
}

export const sounds = {
  async play(kind) {
    if (getState().deafened) return;
    try {
      const c = await context();
      const t = c.currentTime + 0.02;
      if (kind === 'join') {
        tone(c, 660, t, 0.14, 0.18);
        tone(c, 990, t + 0.09, 0.2, 0.18);
      } else {
        tone(c, 880, t, 0.14, 0.16);
        tone(c, 550, t + 0.09, 0.22, 0.16);
      }
    } catch {}
  },
};
