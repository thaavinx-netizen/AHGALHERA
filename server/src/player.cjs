// Player de YouTube sincronizado: um por sala, com fila própria.
// O servidor é a fonte da verdade (qual vídeo, de que segundo, tocando ou pausado);
// cada app só toca o player oficial do YouTube no ponto certo.
const crypto = require('crypto');

const MAX_QUEUE = 500;

class RoomPlayer {
  constructor(roomId, { youtube, onChange, log }) {
    this.roomId = roomId;
    this.youtube = youtube;
    this.onChange = onChange;
    this.log = log;
    this.reset(false);
  }

  reset(notify = true) {
    clearTimeout(this.timer);
    this.queue = [];
    this.index = -1;
    this.playing = false;
    this.startAt = 0; // ms do servidor em que a posição 0 aconteceria
    this.pausedPos = 0;
    this.shuffle = false;
    this.repeat = 'off'; // off | all | one
    this.recent = [];
    this.autoplayBusy = false;
    if (notify) this.onChange(this);
  }

  current() {
    return this.queue[this.index] || null;
  }

  position() {
    if (!this.current()) return 0;
    return this.playing ? Math.max(0, (Date.now() - this.startAt) / 1000) : this.pausedPos;
  }

  state() {
    return {
      queue: this.queue,
      index: this.index,
      playing: this.playing,
      pos: this.position(),
      serverTime: Date.now(),
      shuffle: this.shuffle,
      repeat: this.repeat,
    };
  }

  schedule() {
    clearTimeout(this.timer);
    const cur = this.current();
    if (!cur || !this.playing || !cur.duration) return;
    const left = cur.duration - this.position();
    // Margem de 4s: normalmente algum app avisa que acabou antes disso.
    this.timer = setTimeout(() => this.next('timer'), Math.max(0, left + 4) * 1000);
  }

  playIndex(i) {
    this.index = i;
    this.playing = true;
    this.startAt = Date.now() + 500; // meio segundo para todos carregarem
    this.pausedPos = 0;
    const cur = this.current();
    if (cur) {
      this.recent.push(cur.videoId);
      if (this.recent.length > 100) this.recent.shift();
    }
    this.schedule();
    this.onChange(this);
  }

  add(items, by) {
    const room = MAX_QUEUE - this.queue.length;
    const added = items.slice(0, Math.max(0, room)).map((it) => ({ ...it, id: crypto.randomUUID(), addedBy: by }));
    if (!added.length) return 0;
    // Parado = nada na fila ainda (index -1) ou a fila acabou (index aponta depois do fim).
    const idle = !this.current();
    if (this.shuffle && !idle) {
      // Com embaralhar ligado, as novas entram em posições aleatórias depois da atual.
      for (const it of added) {
        const start = this.index + 1;
        const pos = start + Math.floor(Math.random() * (this.queue.length - start + 1));
        this.queue.splice(pos, 0, it);
      }
    } else {
      this.queue.push(...added);
    }
    if (idle) this.playIndex(Math.max(0, this.index));
    else this.onChange(this);
    return added.length;
  }

  togglePause() {
    if (!this.current()) return;
    if (this.playing) {
      this.pausedPos = this.position();
      this.playing = false;
    } else {
      this.startAt = Date.now() - this.pausedPos * 1000;
      this.playing = true;
    }
    this.schedule();
    this.onChange(this);
  }

  seek(seconds) {
    const cur = this.current();
    if (!cur) return;
    const s = Math.max(0, Math.min(Number(seconds) || 0, cur.duration || 1e9));
    if (this.playing) this.startAt = Date.now() - s * 1000;
    else this.pausedPos = s;
    this.schedule();
    this.onChange(this);
  }

  skip() {
    this.next('skip');
  }

  remove(itemId) {
    const i = this.queue.findIndex((q) => q.id === itemId);
    if (i < 0) return;
    if (i === this.index) return this.next('skip', true);
    this.queue.splice(i, 1);
    if (i < this.index) this.index--;
    this.onChange(this);
  }

  playItem(itemId) {
    const i = this.queue.findIndex((q) => q.id === itemId);
    if (i >= 0) this.playIndex(i);
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    if (this.shuffle) {
      const rest = this.queue.splice(this.index + 1);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      this.queue.push(...rest);
    }
    this.onChange(this);
  }

  cycleRepeat() {
    this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
    this.onChange(this);
  }

  // Um app avisou que o vídeo acabou (ou deu erro). Só vale para o vídeo atual.
  ended(itemId, isError) {
    const cur = this.current();
    if (!cur || cur.id !== itemId) return;
    if (!isError && cur.duration && this.position() < cur.duration - 8) return; // aviso adiantado demais
    if (isError) this.log(`[player ${this.roomId}] vídeo indisponível: ${cur.title}`);
    this.next(isError ? 'error' : 'ended', isError);
  }

  next(reason, dropCurrent = false) {
    const cur = this.current();
    if (!cur) return;
    if (this.repeat === 'one' && reason !== 'skip' && !dropCurrent) return this.playIndex(this.index);
    if (dropCurrent) {
      this.queue.splice(this.index, 1);
      this.index--;
    }
    if (this.index + 1 < this.queue.length) return this.playIndex(this.index + 1);
    if (this.repeat === 'all' && this.queue.length) return this.playIndex(0);
    // A fila acabou: toca uma relacionada (busca pelo artista).
    this.playing = false;
    this.pausedPos = 0;
    this.index = this.queue.length; // nada tocando
    this.onChange(this);
    this.autoplay(cur);
  }

  async autoplay(last) {
    if (this.autoplayBusy) return;
    this.autoplayBusy = true;
    try {
      const rel = await this.youtube.related(last, new Set(this.recent));
      if (rel && this.index >= this.queue.length) this.add([rel], 'Automático');
    } catch (e) {
      this.log(`[player ${this.roomId}] relacionadas falhou: ${e.message}`);
    } finally {
      this.autoplayBusy = false;
    }
  }
}

module.exports = { RoomPlayer };
