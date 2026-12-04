// Guarda configuração e usuários em arquivos JSON simples na pasta de dados.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_ROOMS = ['Geral', 'Faz o L', 'Come Inseto', 'Petista Desgraçado', 'Governo do Amor'];

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function randomCode() {
  // Sem letras/números parecidos (0/O, 1/I/L).
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[crypto.randomInt(alphabet.length)];
  return s.slice(0, 3) + '-' + s.slice(3);
}

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.avatarDir = path.join(dataDir, 'avatars');
    fs.mkdirSync(this.avatarDir, { recursive: true });
    this.configFile = path.join(dataDir, 'config.json');
    this.usersFile = path.join(dataDir, 'users.json');

    const cfg = readJson(this.configFile, {});
    this.config = {
      port: 7777,
      livekitPort: 7880,
      rtcTcpPort: 7881,
      rtcUdpPort: 7882,
      livekitApiKey: 'ahg' + crypto.randomBytes(6).toString('hex'),
      livekitApiSecret: crypto.randomBytes(32).toString('hex'),
      // Deixe vazio para detectar o IP do Tailscale sozinho.
      nodeIp: '',
      // Opcional. Sem chave a busca usa o YouTube direto (sem cota).
      youtubeApiKey: '',
      rooms: DEFAULT_ROOMS,
      ...cfg,
    };
    writeJsonAtomic(this.configFile, this.config);

    const u = readJson(this.usersFile, { users: {}, pending: {} });
    this.users = u.users || {};
    this.pending = u.pending || {};
  }

  save() {
    writeJsonAtomic(this.usersFile, { users: this.users, pending: this.pending });
  }

  key(username) {
    return String(username || '').trim().toLowerCase();
  }

  getUser(username) {
    return this.users[this.key(username)] || null;
  }

  hasAnyUser() {
    return Object.keys(this.users).length > 0;
  }

  // Retorna o pedido pendente (cria se necessário) para esse nome+token.
  requestAccess(username, token) {
    const tokenHash = hashToken(token);
    for (const p of Object.values(this.pending)) {
      if (this.key(p.username) === this.key(username) && p.tokenHash === tokenHash) return p;
    }
    // Um pedido novo do mesmo nome substitui o antigo.
    for (const [code, p] of Object.entries(this.pending)) {
      if (this.key(p.username) === this.key(username)) delete this.pending[code];
    }
    let code;
    do code = randomCode(); while (this.pending[code]);
    const req = {
      code,
      username: String(username).trim(),
      tokenHash,
      reauth: !!this.getUser(username),
      createdAt: Date.now(),
    };
    this.pending[code] = req;
    this.save();
    return req;
  }

  approve(code, { admin = false } = {}) {
    const req = this.pending[code];
    if (!req) return null;
    delete this.pending[code];
    const k = this.key(req.username);
    const existing = this.users[k];
    if (existing) {
      existing.tokenHash = req.tokenHash;
    } else {
      this.users[k] = {
        username: req.username,
        displayName: req.username,
        avatar: null,
        tokenHash: req.tokenHash,
        admin,
        banned: false,
        createdAt: Date.now(),
      };
    }
    this.save();
    return this.users[k];
  }

  reject(code) {
    const req = this.pending[code];
    if (!req) return null;
    delete this.pending[code];
    this.save();
    return req;
  }

  checkToken(username, token) {
    const u = this.getUser(username);
    return !!u && u.tokenHash === hashToken(token);
  }

  removeUser(username) {
    const k = this.key(username);
    const u = this.users[k];
    if (!u) return null;
    delete this.users[k];
    if (u.avatar) {
      try { fs.unlinkSync(path.join(this.avatarDir, u.avatar)); } catch {}
    }
    this.save();
    return u;
  }
}

module.exports = { Store, hashToken };
