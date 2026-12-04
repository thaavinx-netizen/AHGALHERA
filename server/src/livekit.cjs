// Roda o livekit-server (SFU de voz e tela) como processo filho e conversa com ele.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AccessToken, RoomServiceClient, TrackSource } = require('livekit-server-sdk');

// IP do Tailscale (faixa 100.64.0.0/10), se houver.
function findTailscaleIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [x, y] = a.address.split('.').map(Number);
      if (x === 100 && y >= 64 && y <= 127) return a.address;
    }
  }
  return '';
}

function yaml(cfg, nodeIp) {
  return [
    `port: ${cfg.livekitPort}`,
    'rtc:',
    `  tcp_port: ${cfg.rtcTcpPort}`,
    `  udp_port: ${cfg.rtcUdpPort}`,
    '  use_external_ip: false',
    nodeIp ? `  node_ip: ${nodeIp}` : '',
    'keys:',
    `  ${cfg.livekitApiKey}: ${cfg.livekitApiSecret}`,
    'audio:',
    '  active_level: 40',
    '  update_interval: 300',
    'room:',
    '  auto_create: true',
    '  empty_timeout: 60',
    'logging:',
    '  level: warn',
    '',
  ].filter((l) => l !== '').join('\n') + '\n';
}

class LiveKit {
  constructor({ config, dataDir, binDir, log }) {
    this.cfg = config;
    this.dataDir = dataDir;
    this.binDir = binDir;
    this.log = log;
    this.proc = null;
    this.stopping = false;
    this.rooms = new RoomServiceClient(`http://127.0.0.1:${config.livekitPort}`, config.livekitApiKey, config.livekitApiSecret);
  }

  binaryPath() {
    const exe = process.platform === 'win32' ? 'livekit-server.exe' : 'livekit-server';
    const candidates = [process.env.LIVEKIT_BIN, path.join(this.binDir || '', exe), path.join(__dirname, '..', 'bin', exe)];
    return candidates.find((p) => p && fs.existsSync(p));
  }

  start() {
    const bin = this.binaryPath();
    if (!bin) {
      this.log('ERRO: livekit-server não encontrado (coloque em server/bin). Voz e tela não vão funcionar.');
      return;
    }
    this.nodeIp = this.cfg.nodeIp || findTailscaleIp();
    const cfgFile = path.join(this.dataDir, 'livekit.yaml');
    fs.writeFileSync(cfgFile, yaml(this.cfg, this.nodeIp));
    this.log(`LiveKit iniciando (porta ${this.cfg.livekitPort}${this.nodeIp ? ', IP ' + this.nodeIp : ''})`);
    const run = () => {
      this.proc = spawn(bin, ['--config', cfgFile], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const pipe = (d) => String(d).split('\n').filter(Boolean).forEach((l) => this.log('[livekit] ' + l));
      this.proc.stdout.on('data', pipe);
      this.proc.stderr.on('data', pipe);
      this.proc.on('exit', (code) => {
        this.proc = null;
        if (this.stopping) return;
        this.log(`LiveKit parou (código ${code}); reiniciando em 3s`);
        setTimeout(run, 3000);
      });
    };
    run();
  }

  stop() {
    this.stopping = true;
    if (this.proc) this.proc.kill();
  }

  async token({ username, displayName, roomId, serverMuted }) {
    const at = new AccessToken(this.cfg.livekitApiKey, this.cfg.livekitApiSecret, {
      identity: username,
      name: displayName,
      ttl: '24h',
    });
    at.addGrant({
      roomJoin: true,
      room: roomId,
      canSubscribe: true,
      canPublish: true,
      canPublishData: false,
      canPublishSources: serverMuted
        ? [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO]
        : [TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO],
    });
    return at.toJwt();
  }

  async setServerMuted(roomId, username, muted) {
    const sources = muted
      ? [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO]
      : [TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO];
    try {
      await this.rooms.updateParticipant(roomId, username, {
        permission: { canSubscribe: true, canPublish: true, canPublishData: false, canPublishSources: sources },
      });
    } catch (e) {
      // Não está na sala: tudo bem, o próximo token já sai sem microfone.
    }
  }

  async kick(roomId, username) {
    try {
      await this.rooms.removeParticipant(roomId, username);
    } catch {}
  }
}

module.exports = { LiveKit, findTailscaleIp };
