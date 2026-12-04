// Processadores de áudio que rodam fora da thread principal (não param com a janela minimizada).

// "Portão" do microfone: ativação por voz, push-to-talk ou mudo, com medidor de nível.
const GATE = `
class AhgGate extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mode = 'vad'; this.threshold = -50; this.ptt = false; this.muted = false;
    this.gain = 0; this.holdUntil = 0; this.open = false; this.n = 0; this.peak = -100;
    this.port.onmessage = (e) => Object.assign(this, e.data);
  }
  process(inputs, outputs) {
    const inp = inputs[0] && inputs[0][0];
    const out = outputs[0][0];
    if (!inp) { out.fill(0); return true; }
    let sum = 0;
    for (let i = 0; i < inp.length; i++) sum += inp[i] * inp[i];
    const db = 10 * Math.log10(sum / inp.length + 1e-12);
    let want;
    if (this.muted) want = false;
    else if (this.mode === 'ptt') want = this.ptt;
    else if (this.mode === 'open') want = true;
    else { if (db > this.threshold) this.holdUntil = currentTime + 0.35; want = currentTime < this.holdUntil; }
    const target = want ? 1 : 0;
    const step = 1 / (sampleRate * 0.008);
    for (let i = 0; i < inp.length; i++) {
      if (this.gain < target) this.gain = Math.min(target, this.gain + step);
      else if (this.gain > target) this.gain = Math.max(target, this.gain - step);
      out[i] = inp[i] * this.gain;
    }
    if (want !== this.open) { this.open = want; this.port.postMessage({ open: want }); }
    if (db > this.peak) this.peak = db;
    if (++this.n % 6 === 0) { this.port.postMessage({ level: this.peak }); this.peak = -100; }
    return true;
  }
}
registerProcessor('ahg-gate', AhgGate);
`;

// Toca o PCM (16 bits, 48 kHz, estéreo) vindo do capturador de áudio do Windows.
const PCM = `
class AhgPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 48000 * 2; this.L = new Float32Array(this.size); this.R = new Float32Array(this.size);
    this.r = 0; this.w = 0; this.started = false;
    this.port.onmessage = (e) => {
      const s = new Int16Array(e.data);
      const n = s.length >> 1;
      for (let i = 0; i < n; i++) {
        this.L[this.w] = s[2 * i] / 32768; this.R[this.w] = s[2 * i + 1] / 32768;
        this.w = (this.w + 1) % this.size;
      }
      const avail = (this.w - this.r + this.size) % this.size;
      if (avail > 48000 * 0.25) this.r = (this.w - 2880 + this.size) % this.size; // atrasou: pula pra perto do fim
    };
  }
  process(_inputs, outputs) {
    const L = outputs[0][0]; const R = outputs[0][1] || L;
    let avail = (this.w - this.r + this.size) % this.size;
    if (!this.started) {
      if (avail < 1920) { L.fill(0); R.fill(0); return true; }
      this.started = true;
    }
    for (let i = 0; i < L.length; i++) {
      if (avail > 0) { L[i] = this.L[this.r]; R[i] = this.R[this.r]; this.r = (this.r + 1) % this.size; avail--; }
      else { L[i] = 0; R[i] = 0; this.started = false; }
    }
    return true;
  }
}
registerProcessor('ahg-pcm', AhgPcm);
`;

const url = (code) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
export const gateWorkletUrl = url(GATE);
export const pcmWorkletUrl = url(PCM);
