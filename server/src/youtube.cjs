// Busca no YouTube. Usa a YouTube Data API se houver chave; senão usa youtube-sr (sem chave).
const API = 'https://www.googleapis.com/youtube/v3';
const MAX_PLAYLIST = 300;

let ytsr = null;
function sr() {
  if (!ytsr) ytsr = require('youtube-sr').YouTube;
  return ytsr;
}

// YouTube Music: a busca só traz músicas (faixas oficiais), que quase sempre podem tocar fora do YouTube.
let ytmPromise = null;
function ytm() {
  if (!ytmPromise) {
    const YTMusic = require('ytmusic-api').default;
    ytmPromise = new YTMusic().initialize({ GL: 'BR', HL: 'pt', timeout: 15000 }).catch((e) => {
      ytmPromise = null;
      throw e;
    });
  }
  return ytmPromise;
}

function cleanYtm(s) {
  if (!s || !s.videoId) return null;
  const artists = (s.artists && s.artists.length ? s.artists : s.artist ? [s.artist] : []).map((a) => a.name).filter(Boolean);
  return {
    videoId: s.videoId,
    title: s.name || s.title || 'Sem título',
    channel: artists.join(', '),
    duration: Math.round(s.duration || 0),
    thumb: `https://i.ytimg.com/vi/${s.videoId}/mqdefault.jpg`,
  };
}

function parseIsoDuration(iso) {
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso || '');
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

function parseInput(text) {
  const t = String(text || '').trim();
  let url;
  try {
    url = new URL(t.startsWith('http') ? t : 'https://' + t);
  } catch {
    return { query: t };
  }
  const host = url.hostname.replace(/^www\.|^m\.|^music\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.slice(1).split('/')[0];
    if (id) return { videoId: id, playlistId: url.searchParams.get('list') || null };
  }
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const list = url.searchParams.get('list');
    let v = url.searchParams.get('v');
    const m = /^\/(?:shorts|embed|live)\/([\w-]{6,})/.exec(url.pathname);
    if (!v && m) v = m[1];
    // Link de playlist (ou de vídeo dentro de playlist): toca a playlist inteira.
    if (list && !list.startsWith('RD')) return { playlistId: list, videoId: v };
    if (v) return { videoId: v };
  }
  return { query: t };
}

function cleanSr(v) {
  if (!v || !v.id) return null;
  return {
    videoId: v.id,
    title: v.title || 'Sem título',
    channel: (v.channel && v.channel.name) || '',
    duration: Math.round((v.duration || 0) / 1000),
    thumb: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
  };
}

class YouTube {
  constructor(getKey, log) {
    this.getKey = getKey;
    this.log = log || console.log;
  }

  async api(pathname, params) {
    const u = new URL(API + pathname);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    u.searchParams.set('key', this.getKey());
    const res = await fetch(u);
    if (!res.ok) throw new Error('YouTube API ' + res.status + ': ' + (await res.text()).slice(0, 200));
    return res.json();
  }

  async videosById(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const data = await this.api('/videos', { part: 'snippet,contentDetails,status', id: chunk.join(','), maxResults: '50' });
      const byId = new Map(data.items.map((it) => [it.id, it]));
      for (const id of chunk) {
        const it = byId.get(id);
        if (!it || (it.status && it.status.embeddable === false)) continue;
        out.push({
          videoId: id,
          title: it.snippet.title,
          channel: it.snippet.channelTitle.replace(/ - Topic$/, ''),
          duration: parseIsoDuration(it.contentDetails.duration),
          thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
        });
      }
    }
    return out;
  }

  async search(query, limit = 8) {
    try {
      const songs = await (await ytm()).searchSongs(query);
      const out = songs.map(cleanYtm).filter((v) => v && v.duration > 0).slice(0, limit);
      if (out.length) return out;
    } catch (e) {
      this.log('YouTube Music falhou, usando busca normal: ' + e.message);
    }
    return this.searchVideos(query, limit);
  }

  async searchVideos(query, limit = 8) {
    if (this.getKey()) {
      const data = await this.api('/search', {
        part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: String(limit), q: query,
      });
      return this.videosById(data.items.map((i) => i.id.videoId));
    }
    const res = await sr().search(query, { limit, type: 'video', safeSearch: false });
    return res.map(cleanSr).filter((v) => v && v.duration > 0);
  }

  async video(videoId) {
    if (this.getKey()) {
      const [v] = await this.videosById([videoId]);
      return v || null;
    }
    return cleanSr(await sr().getVideo('https://www.youtube.com/watch?v=' + videoId));
  }

  async playlist(playlistId) {
    if (this.getKey()) {
      const ids = [];
      let pageToken = '';
      do {
        const data = await this.api('/playlistItems', {
          part: 'contentDetails', playlistId, maxResults: '50', ...(pageToken ? { pageToken } : {}),
        });
        for (const it of data.items) ids.push(it.contentDetails.videoId);
        pageToken = data.nextPageToken || '';
      } while (pageToken && ids.length < MAX_PLAYLIST);
      return this.videosById(ids.slice(0, MAX_PLAYLIST));
    }
    const pl = await sr().getPlaylist('https://www.youtube.com/playlist?list=' + playlistId, { fetchAll: true, limit: MAX_PLAYLIST });
    return (pl.videos || []).map(cleanSr).filter(Boolean).slice(0, MAX_PLAYLIST);
  }

  // Resolve o texto digitado: link de vídeo, link de playlist ou busca (primeiro resultado).
  async resolve(text) {
    const p = parseInput(text);
    if (p.playlistId) {
      const items = await this.playlist(p.playlistId);
      if (items.length) return items;
    }
    if (p.videoId) {
      const v = await this.video(p.videoId);
      return v ? [v] : [];
    }
    const results = await this.search(p.query, 1);
    return results.slice(0, 1);
  }

  // "Relacionadas": usa o "a seguir" do YouTube Music (rádio da música); se falhar, busca pelo artista.
  async related(item, recentIds) {
    try {
      const next = (await (await ytm()).getUpNexts(item.videoId)).map(cleanYtm).filter(Boolean);
      const fresh = next.filter((r) => !recentIds.has(r.videoId) && r.duration > 0 && r.duration < 15 * 60);
      if (fresh.length) return fresh[Math.floor(Math.random() * Math.min(fresh.length, 4))];
    } catch (e) {
      this.log('YouTube Music (relacionadas) falhou: ' + e.message);
    }
    const artist = item.channel || item.title.split(' - ')[0];
    const results = await this.search(artist, 15);
    const fresh = results.filter((r) => !recentIds.has(r.videoId) && r.duration > 0 && r.duration < 15 * 60);
    if (!fresh.length) return null;
    return fresh[Math.floor(Math.random() * Math.min(fresh.length, 6))];
  }
}

module.exports = { YouTube, parseInput, parseIsoDuration };
