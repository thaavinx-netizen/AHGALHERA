// Acesso ao processo principal do Electron. No navegador (testes), usa um substituto simples.
const LS_KEY = 'ahg-store';

const browserBridge = {
  isElectron: false,
  async storeGet() {
    try {
      return JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    } catch {
      return {};
    }
  },
  async storeSet(patch) {
    const cur = await this.storeGet();
    const next = { ...cur, ...patch };
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(next));
    } catch {}
    return next;
  },
  async screenSources() {
    return null;
  },
  async screenSelect() {},
  async audioCapAvailable() {
    return false;
  },
  async audioCapStart() {
    return false;
  },
  async audioCapStop() {},
  onAudioCapData() {
    return () => {};
  },
  onAudioCapEnd() {
    return () => {};
  },
  async pttSet() {
    return true;
  },
  async pttCapture() {
    return null;
  },
  onPtt() {
    return () => {};
  },
  onUpdateInstalling() {
    return () => {};
  },
  async version() {
    return 'dev';
  },
  async autostart() {
    return false;
  },
  show() {},
};

export const bridge = window.ahg || browserBridge;
