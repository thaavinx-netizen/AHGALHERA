// Voz e transmissão de tela com LiveKit, microfone com supressão de ruído (RNNoise),
// ativação por voz / push-to-talk, volumes individuais e áudio da transmissão.
import { Room, RoomEvent, Track, ConnectionState, DisconnectReason, AudioPresets } from 'livekit-client';
import { RnnoiseWorkletNode, loadRnnoise } from '@sapphi-red/web-noise-suppressor';
import rnnoiseWorkletPath from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import rnnoiseWasmPath from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import rnnoiseSimdWasmPath from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';
import { getState, setState, toast, httpBase } from './store.js';
import { bridge } from './bridge.js';
import { gateWorkletUrl, pcmWorkletUrl } from './worklets.js';
import { sounds } from './sounds.js';
import { send } from './conn.js';

const SCREEN_BITRATE = 8_000_000;

class Voice {
  constructor() {
    this.room = null;
    this.desiredRoom = null;
    this.ctx = null;
    this.mic = null; // { stream, source, rnnoise, gate, dest, track }
    this.rnnoiseWasm = null;
    this.share = null; // { video, audio, stopCapture, pcmNode, unsub }
    this.audioEls = new Map(); // track sid -> elemento
    this.connectSeq = 0;
    this.testing = null;
  }

  // ---------------- Áudio local ----------------
  async audioContext() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      await this.ctx.audioWorklet.addModule(gateWorkletUrl);
      await this.ctx.audioWorklet.addModule(pcmWorkletUrl);
      try {
        await this.ctx.audioWorklet.addModule(rnnoiseWorkletPath);
        this.rnnoiseWasm = await loadRnnoise({ url: rnnoiseWasmPath, simdUrl: rnnoiseSimdWasmPath });
      } catch (e) {
        console.warn('RNNoise indisponível', e);
      }
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    return this.ctx;
  }

  async ensureMic() {
    if (this.mic) return this.mic;
    const ctx = await this.audioContext();
    const gate = new AudioWorkletNode(ctx, 'ahg-gate', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 1;
    gate.connect(dest);
    gate.port.onmessage = (e) => {
      if (e.data.level !== undefined) this.onLevel(e.data.level);
      if (e.data.open !== undefined) setState({ localSpeaking: e.data.open });
    };
    this.mic = { gate, dest, track: dest.stream.getAudioTracks()[0], stream: null, source: null, rnnoise: null };
    await this.openMicDevice();
    this.applyGate();
    return this.mic;
  }

  async openMicDevice() {
    const m = this.mic;
    const { settings } = getState();
    if (m.stream) m.stream.getTracks().forEach((t) => t.stop());
    if (m.source) m.source.disconnect();
    if (m.rnnoise) {
      m.rnnoise.disconnect();
      m.rnnoise.destroy();
      m.rnnoise = null;
    }
    const useRn = settings.noiseSuppression && !!this.rnnoiseWasm;
    const constraints = {
      echoCancellation: true,
      autoGainControl: true,
      noiseSuppression: settings.noiseSuppression && !useRn,
      channelCount: 1,
      sampleRate: 48000,
    };
    if (settings.inputDevice && settings.inputDevice !== 'default') constraints.deviceId = { exact: settings.inputDevice };
    try {
      m.stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    } catch (e) {
      // O microfone escolhido sumiu: volta pro padrão.
      delete constraints.deviceId;
      m.stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    }
    m.source = this.ctx.createMediaStreamSource(m.stream);
    if (useRn) {
      m.rnnoise = new RnnoiseWorkletNode(this.ctx, { wasmBinary: this.rnnoiseWasm, maxChannels: 1 });
      m.source.connect(m.rnnoise).connect(m.gate);
    } else {
      m.source.connect(m.gate);
    }
  }

  async refreshMic() {
    if (!this.mic) return;
    try {
      await this.openMicDevice();
    } catch (e) {
      toast('Não consegui abrir o microfone: ' + e.message, 'error');
    }
  }

  applyGate() {
    if (!this.mic) return;
    const s = getState();
    const serverMuted = this.meUser()?.serverMuted;
    this.mic.gate.port.postMessage({
      mode: this.testing ? 'vad' : s.settings.mode,
      threshold: s.settings.vadThreshold,
      ptt: s.pttActive,
      muted: !this.testing && (s.muted || s.deafened || !!serverMuted),
    });
  }

  onLevel(db) {
    // Medidor só é usado nas configurações; evita re-render à toa.
    if (getState().modal === 'settings') setState({ micLevel: db });
  }

  meUser() {
    const s = getState();
    return s.users.find((u) => u.username === s.me);
  }

  // Teste de microfone: você ouve a própria voz já processada.
  async startMicTest() {
    await this.ensureMic();
    const el = new Audio();
    el.srcObject = new MediaStream([this.mic.track]);
    const out = getState().settings.outputDevice;
    if (el.setSinkId && out !== 'default') await el.setSinkId(out).catch(() => {});
    await el.play();
    this.testing = el;
    this.applyGate();
  }

  stopMicTest() {
    if (this.testing) {
      this.testing.pause();
      this.testing.srcObject = null;
      this.testing = null;
    }
    this.applyGate();
    if (!this.room) this.releaseMicIfIdle();
  }

  releaseMicIfIdle() {
    if (this.room || this.testing || !this.mic) return;
    this.mic.stream?.getTracks().forEach((t) => t.stop());
    this.mic.source?.disconnect();
    this.mic.rnnoise?.disconnect();
    this.mic.gate.disconnect();
    this.mic = null;
  }

  // ---------------- Sala ----------------
  livekitUrl() {
    const base = new URL(httpBase());
    return `ws://${base.hostname}:${getState().livekitPort}`;
  }

  async connect(roomId, token) {
    const seq = ++this.connectSeq;
    if (this.room && this.room.name === roomId && this.room.state !== ConnectionState.Disconnected) {
      // Já estou nessa sala (ex.: o WebSocket reconectou mas a voz não caiu).
      return;
    }
    if (this.room) await this.disconnectRoom();
    this.desiredRoom = roomId;
    setState({ currentRoom: roomId, voiceStatus: 'connecting', streams: [], watching: [], speaking: new Set() });
    try {
      await this.ensureMic();
    } catch (e) {
      toast('Sem microfone: ' + e.message + '. Você entra só ouvindo.', 'error', 6000);
    }
    const { settings } = getState();
    const room = new Room({
      adaptiveStream: false,
      dynacast: false,
      webAudioMix: true,
      disconnectOnPageLeave: true,
      audioOutput: settings.outputDevice !== 'default' ? { deviceId: settings.outputDevice } : undefined,
    });
    this.room = room;
    this.bindRoom(room);
    try {
      await room.connect(this.livekitUrl(), token, { autoSubscribe: false });
    } catch (e) {
      if (seq !== this.connectSeq) return;
      this.room = null;
      setState({ voiceStatus: 'off' });
      toast('Não consegui conectar na voz: ' + e.message, 'error', 6000);
      // Tenta de novo em alguns segundos se ainda quero essa sala.
      setTimeout(() => {
        if (this.desiredRoom === roomId && !this.room) send({ t: 'join', room: roomId });
      }, 4000);
      return;
    }
    if (seq !== this.connectSeq) return room.disconnect();
    room.startAudio().catch(() => {});
    setState({ voiceStatus: 'connected' });
    sounds.play('join');
    await this.publishMic();
    // Inscreve nas vozes de quem já estava na sala.
    for (const p of room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) this.autoSubscribe(pub);
    }
    this.refreshStreams();
    this.applyVolumes();
  }

  async publishMic() {
    const room = this.room;
    if (!room || !this.mic) return;
    if (this.meUser()?.serverMuted) return; // silenciado pelo admin
    if (room.localParticipant.getTrackPublication(Track.Source.Microphone)) return;
    try {
      await room.localParticipant.publishTrack(this.mic.track, {
        source: Track.Source.Microphone,
        name: 'microfone',
        dtx: true,
        red: true,
        audioPreset: { maxBitrate: 64000 },
      });
    } catch (e) {
      console.warn('publicar microfone falhou', e);
    }
  }

  bindRoom(room) {
    room
      .on(RoomEvent.TrackPublished, (pub) => {
        this.autoSubscribe(pub);
        this.refreshStreams();
      })
      .on(RoomEvent.TrackUnpublished, () => this.refreshStreams())
      .on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          el.style.display = 'none';
          document.body.appendChild(el);
          this.audioEls.set(track.sid, el);
          this.applyVolumes();
        }
        this.refreshStreams();
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        const el = this.audioEls.get(track.sid);
        if (el) {
          track.detach(el);
          el.remove();
          this.audioEls.delete(track.sid);
        }
        this.refreshStreams();
      })
      .on(RoomEvent.ParticipantDisconnected, (p) => {
        setState((s) => ({ watching: s.watching.filter((w) => w !== p.identity) }));
        this.refreshStreams();
      })
      .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        setState({ speaking: new Set(speakers.map((p) => p.identity)) });
      })
      .on(RoomEvent.ParticipantPermissionsChanged, (_prev, participant) => {
        if (participant && participant !== room.localParticipant) return;
        if (this.meUser()?.serverMuted) {
          const pub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
          if (pub && pub.track) room.localParticipant.unpublishTrack(pub.track, false);
        } else {
          this.publishMic();
        }
      })
      .on(RoomEvent.Reconnecting, () => setState({ voiceStatus: 'reconnecting' }))
      .on(RoomEvent.Reconnected, () => setState({ voiceStatus: 'connected' }))
      .on(RoomEvent.Disconnected, (reason) => {
        if (this.room !== room) return;
        this.room = null;
        this.cleanupShare();
        setState({ voiceStatus: 'off', streams: [], watching: [], speaking: new Set() });
        if (reason !== DisconnectReason.CLIENT_INITIATED && this.desiredRoom) {
          // Caiu sem querer: pede um token novo e volta pra mesma sala.
          if ([DisconnectReason.PARTICIPANT_REMOVED, DisconnectReason.ROOM_DELETED].includes(reason)) return;
          setState({ voiceStatus: 'connecting' });
          setTimeout(() => this.desiredRoom && send({ t: 'join', room: this.desiredRoom }), 1500);
        }
      })
      .on(RoomEvent.MediaDevicesError, (e) => toast('Erro de dispositivo: ' + e.message, 'error'));
  }

  autoSubscribe(pub) {
    // Vozes: sempre. Telas: só quando a pessoa clica em "Assistir".
    if (pub.source === Track.Source.Microphone) pub.setSubscribed(true);
    else if (pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio) {
      const identity = this.ownerOf(pub);
      if (identity && getState().watching.includes(identity)) pub.setSubscribed(true);
    }
  }

  ownerOf(pub) {
    if (!this.room) return null;
    for (const p of this.room.remoteParticipants.values()) {
      if (p.trackPublications.get(pub.trackSid) === pub) return p.identity;
    }
    return null;
  }

  refreshStreams() {
    const room = this.room;
    if (!room) return setState({ streams: [] });
    const streams = [];
    for (const p of room.remoteParticipants.values()) {
      const v = p.getTrackPublication(Track.Source.ScreenShare);
      if (v) {
        const a = p.getTrackPublication(Track.Source.ScreenShareAudio);
        streams.push({ identity: p.identity, hasAudio: !!a, ready: !!v.track });
      }
    }
    if (this.share) streams.push({ identity: getState().me, hasAudio: !!this.share.audio, ready: true, local: true });
    const ids = new Set(streams.map((s) => s.identity));
    setState((s) => ({ streams, watching: s.watching.filter((w) => ids.has(w)) }));
  }

  // Track de vídeo de uma transmissão (para a interface mostrar).
  videoTrackOf(identity) {
    if (!this.room) return null;
    if (identity === getState().me && this.share) return this.share.video;
    const p = this.room.getParticipantByIdentity(identity);
    const pub = p && p.getTrackPublication(Track.Source.ScreenShare);
    return pub && pub.track ? pub.track.mediaStreamTrack : null;
  }

  watch(identity) {
    setState((s) => ({ watching: s.watching.includes(identity) ? s.watching : [...s.watching, identity] }));
    const p = this.room && this.room.getParticipantByIdentity(identity);
    if (p && p !== this.room.localParticipant) {
      for (const src of [Track.Source.ScreenShare, Track.Source.ScreenShareAudio]) {
        const pub = p.getTrackPublication(src);
        if (pub) pub.setSubscribed(true);
      }
    }
  }

  unwatch(identity) {
    setState((s) => ({ watching: s.watching.filter((w) => w !== identity) }));
    const p = this.room && this.room.getParticipantByIdentity(identity);
    if (p && p !== this.room.localParticipant) {
      for (const src of [Track.Source.ScreenShare, Track.Source.ScreenShareAudio]) {
        const pub = p.getTrackPublication(src);
        if (pub) pub.setSubscribed(false);
      }
    }
  }

  // ---------------- Volumes ----------------
  applyVolumes() {
    const room = this.room;
    if (!room) return;
    const { settings, deafened } = getState();
    for (const p of room.remoteParticipants.values()) {
      const v = deafened ? 0 : (settings.volumes[p.identity] ?? 100) / 100;
      const sv = deafened ? 0 : (settings.streamVolumes[p.identity] ?? 100) / 100;
      p.setVolume(v, Track.Source.Microphone);
      p.setVolume(sv, Track.Source.ScreenShareAudio);
    }
  }

  async setOutputDevice(deviceId) {
    if (this.room) {
      try {
        await this.room.switchActiveDevice('audiooutput', deviceId);
      } catch (e) {
        toast('Não consegui trocar a saída de som: ' + e.message, 'error');
      }
    }
  }

  // ---------------- Mudo / ensurdecer / PTT ----------------
  setMuted(muted) {
    const s = getState();
    // Desmutar também tira o ensurdecer (igual ao Discord).
    setState({ muted, deafened: muted ? s.deafened : false });
    this.applyGate();
    this.applyVolumes();
    this.sendVoiceState();
  }

  setDeafened(deafened) {
    setState({ deafened, muted: deafened ? true : false });
    this.applyGate();
    this.applyVolumes();
    this.sendVoiceState();
  }

  setPtt(active) {
    setState({ pttActive: active });
    this.applyGate();
  }

  sendVoiceState() {
    const s = getState();
    send({ t: 'voice', muted: s.muted, deafened: s.deafened, streaming: !!this.share });
  }

  // ---------------- Transmissão de tela ----------------
  // audioMode: 'system' (PC inteiro, menos o Ah Galhera) | 'app' (só o programa da janela) | 'none'
  async startShare({ sourceId, audioMode }) {
    const room = this.room;
    if (!room) return;
    if (this.share) await this.stopShare();
    const capAvailable = await bridge.audioCapAvailable();
    const useLoopbackFallback = audioMode === 'system' && !capAvailable;
    if (bridge.isElectron) await bridge.screenSelect({ id: sourceId, loopback: useLoopbackFallback });

    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 60, max: 60 }, width: { max: 1920 }, height: { max: 1080 }, cursor: 'always' },
        audio: bridge.isElectron ? useLoopbackFallback : audioMode !== 'none',
        selfBrowserSurface: 'exclude',
        systemAudio: 'include',
      });
    } catch (e) {
      if (e.name !== 'NotAllowedError') toast('Não consegui capturar a tela: ' + e.message, 'error');
      return;
    }
    const video = stream.getVideoTracks()[0];
    video.contentHint = 'motion';
    const share = { video, audio: null, unsub: [] };
    this.share = share;
    video.addEventListener('ended', () => this.stopShare());

    try {
      await room.localParticipant.publishTrack(video, {
        source: Track.Source.ScreenShare,
        name: 'tela',
        simulcast: false,
        videoCodec: 'h264',
        backupCodec: false,
        degradationPreference: 'maintain-framerate',
        screenShareEncoding: { maxBitrate: SCREEN_BITRATE, maxFramerate: 60 },
        videoEncoding: { maxBitrate: SCREEN_BITRATE, maxFramerate: 60 },
      });
    } catch (e) {
      toast('Falha ao transmitir: ' + e.message, 'error');
      video.stop();
      this.share = null;
      return;
    }

    // Áudio da transmissão
    let audioTrack = stream.getAudioTracks()[0] || null;
    if (!audioTrack && capAvailable && audioMode !== 'none') {
      audioTrack = await this.startProcessAudio(audioMode, sourceId, share);
    }
    if (audioTrack) {
      share.audio = audioTrack;
      try {
        await room.localParticipant.publishTrack(audioTrack, {
          source: Track.Source.ScreenShareAudio,
          name: 'tela-audio',
          dtx: false,
          red: false,
          forceStereo: true,
          audioPreset: AudioPresets.musicHighQualityStereo,
        });
      } catch (e) {
        toast('Transmitindo sem som: ' + e.message, 'error');
      }
    } else if (audioMode !== 'none') {
      toast('Não deu pra capturar o som; transmitindo sem áudio.', 'error');
    }
    setState({ streaming: true });
    this.sendVoiceState();
    this.refreshStreams();
  }

  async startProcessAudio(mode, sourceId, share) {
    const ctx = await this.audioContext();
    const node = new AudioWorkletNode(ctx, 'ahg-pcm', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 2;
    node.connect(dest);
    let rest = null;
    share.unsub.push(
      bridge.onAudioCapData((chunk) => {
        let bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        if (rest) {
          const merged = new Uint8Array(rest.length + bytes.length);
          merged.set(rest);
          merged.set(bytes, rest.length);
          bytes = merged;
          rest = null;
        }
        const usable = bytes.length - (bytes.length % 4);
        if (usable < bytes.length) rest = bytes.slice(usable);
        if (!usable) return;
        const buf = bytes.slice(0, usable).buffer;
        node.port.postMessage(buf, [buf]);
      }),
      bridge.onAudioCapEnd((code) => {
        if (this.share === share && code) toast('O som da transmissão parou (código ' + code + ').', 'error');
      }),
    );
    share.pcmNode = node;
    const ok = await bridge.audioCapStart({ mode, sourceId });
    if (!ok) {
      node.disconnect();
      return null;
    }
    share.stopCapture = () => bridge.audioCapStop();
    return dest.stream.getAudioTracks()[0];
  }

  async stopShare() {
    const share = this.share;
    if (!share) return;
    const room = this.room;
    if (room) {
      for (const t of [share.video, share.audio]) {
        if (t) {
          try {
            await room.localParticipant.unpublishTrack(t, true);
          } catch {}
        }
      }
    }
    this.cleanupShare();
    this.sendVoiceState();
    this.refreshStreams();
  }

  cleanupShare() {
    const share = this.share;
    if (!share) return;
    this.share = null;
    share.video?.stop();
    share.audio?.stop();
    share.stopCapture?.();
    share.unsub.forEach((u) => u());
    share.pcmNode?.disconnect();
    setState((s) => ({ streaming: false, watching: s.watching.filter((w) => w !== s.me) }));
  }

  // ---------------- Sair ----------------
  async disconnectRoom() {
    const room = this.room;
    this.room = null;
    this.cleanupShare();
    for (const el of this.audioEls.values()) el.remove();
    this.audioEls.clear();
    if (room) await room.disconnect();
  }

  // local=true: não avisa o servidor (ex.: expulso, banido).
  async leave(local) {
    const wasIn = !!this.room || !!this.desiredRoom;
    this.desiredRoom = null;
    this.connectSeq++;
    await this.disconnectRoom();
    if (!local) send({ t: 'leave' });
    if (wasIn) sounds.play('leave');
    setState({ currentRoom: null, voiceStatus: 'off', streams: [], watching: [], speaking: new Set(), player: null, playerExpanded: false, playerJoined: false, playerShowVideo: false });
    this.releaseMicIfIdle();
    this.sendVoiceState();
  }
}

export const voice = new Voice();
