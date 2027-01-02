// ==UserScript==
// @name         B 站直播纯音频（省带宽）
// @namespace    https://github.com/blrec
// @version      0.2.2
// @description  使用 App only_audio=1 纯音频 FLV 替换直播间播放源，保留弹幕与页面 UI
// @match        https://live.bilibili.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const W = unsafeWindow;
  const APPKEY = '1d8b6e7d45233436';
  const APPSEC = '560c52ccd288fed045859ed18bffd973';
  const APP_UA = 'Mozilla/5.0 BiliDroid/6.64.0 (bbcallen@gmail.com) os/android mobi_app/android build/6640400 channel/bili innerVer/6640400 osVer/6.0.1 network/2';

  let enabled = false;
  const isEnabled = () => enabled;

  let roomId = (location.pathname.match(/^\/(?:[a-zA-Z0-9_-]+\/)?(\d+)(?:\/|$)/) || [])[1];
  if (!roomId) return;
  roomId = Number(roomId);

  let audioStream = null;
  let realPlayerInstance = null;
  let toggleBtn = null;
  let reloadChain = Promise.resolve();
  const originalStreams = new WeakMap();
  const knownRoomInfos = new Set();

  /* ------------------------------ MD5 与签名 ------------------------------ */

  const K = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
  ];
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];

  function md5(str) {
    const len = str.length;
    const bytes = new Uint8Array(((len + 8) >> 6) * 64 + 64);
    for (let i = 0; i < len; i++) bytes[i] = str.charCodeAt(i) & 0xff;
    bytes[len] = 0x80;
    const bitLen = len * 8;
    const dv = new DataView(bytes.buffer);
    dv.setUint32(bytes.length - 8, bitLen >>> 0, true);
    dv.setUint32(bytes.length - 4, Math.floor(bitLen / 0x100000000), true);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let off = 0; off < bytes.length; off += 64) {
      const M = new Uint32Array(16);
      for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (b & c) | (~b & d); g = i; }
        else if (i < 32) { F = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = b ^ c ^ d; g = (3 * i + 5) % 16; }
        else { F = c ^ (b | ~d); g = (7 * i) % 16; }
        F = (F + a + K[i] + M[g]) >>> 0;
        a = d; d = c; c = b;
        b = (b + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
      }
      a0 = (a0 + a) >>> 0;
      b0 = (b0 + b) >>> 0;
      c0 = (c0 + c) >>> 0;
      d0 = (d0 + d) >>> 0;
    }
    const out = new Uint8Array(16);
    const ov = new DataView(out.buffer);
    ov.setUint32(0, a0, true);
    ov.setUint32(4, b0, true);
    ov.setUint32(8, c0, true);
    ov.setUint32(12, d0, true);
    return Array.from(out, x => x.toString(16).padStart(2, '0')).join('');
  }

  function signedQuery(params) {
    const sorted = {};
    for (const k of Object.keys(params).sort()) sorted[k] = params[k];
    const query = new URLSearchParams(sorted).toString();
    return query + '&sign=' + md5(query + APPSEC);
  }

  function gmGet(url, headers) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        headers: headers || {},
        timeout: 15000,
        onload: r => resolve(r.responseText),
        onerror: e => reject(new Error(e.error || 'GM_xmlhttpRequest error')),
        ontimeout: () => reject(new Error('timeout'))
      });
    });
  }

  /* ---------------------------- 纯音频地址获取 ---------------------------- */

  async function fetchAudioStream(id) {
    const params = {
      actionKey: 'appkey',
      appkey: APPKEY,
      build: '6640400',
      channel: 'bili',
      codec: '0,1',
      device: 'android',
      device_name: 'Unknown',
      disable_rcmd: '0',
      dolby: '1',
      format: '0,1,2',
      free_type: '0',
      http: '1',
      mask: '0',
      mobi_app: 'android',
      need_hdr: '0',
      no_playurl: '0',
      only_audio: '1',
      only_video: '0',
      platform: 'android',
      play_type: '0',
      protocol: '0,1',
      qn: 10000,
      room_id: id,
      ts: Math.floor(Date.now() / 1000)
    };
    const text = await gmGet(
      'https://api.live.bilibili.com/xlive/app-room/v2/index/getRoomPlayInfo?' + signedQuery(params),
      { 'User-Agent': APP_UA }
    );
    const j = JSON.parse(text);
    if (j.code !== 0) throw new Error('getRoomPlayInfo code ' + j.code);
    const playurl = j.data && j.data.playurl_info && j.data.playurl_info.playurl;
    if (!playurl) throw new Error('no playurl_info');
    for (const st of playurl.stream) {
      if (st.protocol_name !== 'http_stream') continue;
      for (const fmt of st.format) {
        if (fmt.format_name !== 'flv') continue;
        for (const codec of fmt.codec) {
          if (codec.codec_name !== 'avc' || !codec.url_info || !codec.url_info.length) continue;
          const infos = codec.url_info.filter(i => /bilivideo\.com/i.test(i.host));
          if (!infos.length) throw new Error('no domain host in url_info');
          const u0 = new URL((infos[0].host + codec.base_url + infos[0].extra).replace(/^http:\/\//, 'https://'));
          return {
            protocol_name: 'http_stream',
            format: [{
              format_name: 'flv',
              codec: [{
                codec_name: 'avc',
                current_qn: codec.current_qn,
                accept_qn: [codec.current_qn],
                base_url: u0.pathname + '?',
                url_info: infos.map(i => {
                  const u = new URL((i.host + codec.base_url + i.extra).replace(/^http:\/\//, 'https://'));
                  return { host: u.origin, extra: u.search.slice(1) };
                })
              }]
            }]
          };
        }
      }
    }
    throw new Error('no audio-only flv url');
  }

  function ssrRoomId() {
    const ssr = W.__NEPTUNE_IS_MY_WAIFU__;
    return ssr && ssr.roomInitRes && ssr.roomInitRes.data && ssr.roomInitRes.data.room_id;
  }

  function ensureAudioStream() {
    const cur = ssrRoomId() || roomId;
    if (audioStream && cur === roomId) return Promise.resolve(audioStream);
    roomId = cur;
    return fetchAudioStream(roomId).then(s => { audioStream = s; return s; });
  }

  /* ------------------------------ 播放流替换 ------------------------------ */

  const cloneStream = () => [JSON.parse(JSON.stringify(audioStream))];

  function ssrPlayurl() {
    const ssr = W.__NEPTUNE_IS_MY_WAIFU__;
    return ssr && ssr.roomInitRes && ssr.roomInitRes.data && ssr.roomInitRes.data.playurl_info
      && ssr.roomInitRes.data.playurl_info.playurl;
  }

  function rememberOriginal(pu) {
    if (!originalStreams.has(pu)) originalStreams.set(pu, JSON.parse(JSON.stringify(pu.stream)));
  }

  function mutatePlayurl(obj) {
    if (!isEnabled() || !audioStream || !obj) return;
    const data = (obj.data && obj.data.playurl_info) ? obj.data : obj;
    if (!data.playurl_info || !data.playurl_info.playurl) return;
    const pu = data.playurl_info.playurl;
    knownRoomInfos.add(data);
    rememberOriginal(pu);
    pu.stream = cloneStream();
  }

  function applyAudioStream() {
    if (!isEnabled() || !audioStream) return;
    const ssr = W.__NEPTUNE_IS_MY_WAIFU__;
    if (ssr && ssr.roomInitRes && ssr.roomInitRes.data) knownRoomInfos.add(ssr.roomInitRes.data);
    const pu = ssrPlayurl();
    if (!pu) return;
    rememberOriginal(pu);
    pu.stream = cloneStream();
  }

  function currentPlayer() {
    return realPlayerInstance || W.__PLAYER_GLOBAL_INSTANCE__ || (W.EmbedPlayer && W.EmbedPlayer.instance);
  }

  function playerOpts() {
    const inst = currentPlayer();
    return inst && inst.opts;
  }

  function activePlayurls() {
    const list = [];
    const opts = playerOpts();
    const ini = opts && opts.roomInitDataV2 && opts.roomInitDataV2.data;
    const pu1 = ini && ini.playurl_info && ini.playurl_info.playurl;
    if (pu1) list.push(pu1);
    const pu2 = ssrPlayurl();
    if (pu2 && pu2 !== pu1) list.push(pu2);
    return list;
  }

  const isPlayinfoUrl = url => typeof url === 'string' && url.includes('/xlive/web-room/v2/index/getRoomPlayInfo');
  const origFetch = W.fetch;

  function defaultProvider(req) {
    const q = new URLSearchParams({
      room_id: String((req && req.roomId) || ssrRoomId() || roomId),
      protocol: '0,1',
      format: '0,1,2',
      codec: '0,1,2',
      qn: String((req && req.qn) || 0),
      platform: 'web',
      ptype: '8',
      dolby: '5',
      panorama: '1',
      eotf: '0,1,2',
      req_reason: String((req && req.reqReason) || 0)
    });
    return origFetch('https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?' + q, {
      credentials: 'include'
    }).then(r => r.json());
  }

  function wrapRoomInfoProvider(opts, force) {
    if (!opts) return;
    if (!('__audioOnlyOrig' in opts)) opts.__audioOnlyOrig = opts.roomInfoProvider;
    const orig = opts.__audioOnlyOrig;
    if (typeof orig !== 'function' && !force) return;
    opts.roomInfoProvider = async (...args) => {
      const res = typeof orig === 'function' ? await orig(...args) : await defaultProvider(args[0]);
      if (res && res.data) {
        knownRoomInfos.add(res.data);
        if (isEnabled() && audioStream) mutatePlayurl(res.data);
      }
      return res;
    };
  }

  function setAudioMode(on) {
    const targets = new Set(activePlayurls());
    for (const info of knownRoomInfos) {
      const pu = info && info.playurl_info && info.playurl_info.playurl;
      if (pu) targets.add(pu);
    }
    for (const pu of targets) {
      rememberOriginal(pu);
      pu.stream = on && audioStream ? cloneStream() : originalStreams.get(pu);
    }
    wrapRoomInfoProvider(playerOpts(), true);
    reloadChain = reloadChain.then(() => {
      const inst = currentPlayer();
      if (inst && typeof inst.reload === 'function') return inst.reload();
    }).catch(e => console.warn('[audio-only] reload 失败:', e));
    console.log('[audio-only]', on ? '已开启' : '已关闭');
  }

  /* ------------------------------ 播放器拦截 ------------------------------ */

  let RealPlayer = null;
  function AudioOnlyPlayer(dom, opts) {
    const initData = opts && opts.roomInitDataV2 && opts.roomInitDataV2.data;
    if (initData) knownRoomInfos.add(initData);
    wrapRoomInfoProvider(opts, true);
    if (!isEnabled()) return createReal(dom, opts);
    if (audioStream) {
      applyAudioStream();
      return createReal(dom, opts);
    }
    const pending = [];
    let real = null;
    const proxy = new Proxy({}, {
      get(_, key) {
        if (real) {
          const v = real[key];
          return typeof v === 'function' ? v.bind(real) : v;
        }
        return (...args) => { pending.push([key, args]); return proxy; };
      },
      set(_, key, value) {
        if (real) real[key] = value;
        else pending.push(['__set__', [key, value]]);
        return true;
      }
    });
    const init = stream => {
      audioStream = stream;
      if (isEnabled()) {
        applyAudioStream();
        mutatePlayurl(initData);
      }
      real = createReal(dom, opts);
      for (const [key, args] of pending) {
        if (key === '__set__') real[args[0]] = args[1];
        else if (typeof real[key] === 'function') real[key](...args);
      }
      pending.length = 0;
    };
    ensureAudioStream().then(init).catch(() => init(null));
    return proxy;
  }

  function createReal(dom, opts) {
    realPlayerInstance = new RealPlayer(dom, opts);
    return realPlayerInstance;
  }

  // 保留 Player 的静态成员（如 isSupported），页面会用它判断播放器是否可用
  const PlayerProxy = new Proxy(AudioOnlyPlayer, {
    get(target, key, receiver) {
      if (key in target) return Reflect.get(target, key, receiver);
      const v = RealPlayer && RealPlayer[key];
      return typeof v === 'function' ? v.bind(RealPlayer) : v;
    }
  });

  Object.defineProperty(W, 'Player', {
    configurable: true,
    get() { return PlayerProxy; },
    set(fn) { RealPlayer = fn; }
  });

  /* ---------------------------- fetch / XHR 兜底 ---------------------------- */

  W.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input && input.url;
    if (!isPlayinfoUrl(url) || !isEnabled()) return origFetch.apply(this, arguments);
    return ensureAudioStream().catch(() => {}).then(() => origFetch.apply(this, arguments)).then(async resp => {
      if (!audioStream || !resp.ok) return resp;
      try {
        const data = await resp.clone().json();
        mutatePlayurl(data);
        const headers = new Headers(resp.headers);
        headers.delete('content-encoding');
        headers.delete('content-length');
        return new Response(JSON.stringify(data), {
          status: resp.status, statusText: resp.statusText, headers
        });
      } catch (e) {
        return resp;
      }
    });
  };

  const origOpen = W.XMLHttpRequest.prototype.open;
  W.XMLHttpRequest.prototype.open = function (method, url) {
    this.__audioOnlyPlayinfo = isPlayinfoUrl(url);
    return origOpen.apply(this, arguments);
  };
  const origSend = W.XMLHttpRequest.prototype.send;
  W.XMLHttpRequest.prototype.send = function () {
    if (this.__audioOnlyPlayinfo && isEnabled()) {
      this.addEventListener('readystatechange', () => {
        if (this.readyState !== 4 || !audioStream) return;
        try {
          if (this.responseType === 'json' && this.response) {
            mutatePlayurl(this.response);
          } else if (this.responseType === '' || this.responseType === 'text') {
            const data = JSON.parse(this.responseText);
            mutatePlayurl(data);
            const text = JSON.stringify(data);
            Object.defineProperty(this, 'response', {
              get: () => (this.responseType === 'json' ? data : text), configurable: true
            });
            Object.defineProperty(this, 'responseText', { get: () => text, configurable: true });
          }
        } catch (e) { /* 忽略非 JSON 响应 */ }
      });
    }
    return origSend.apply(this, arguments);
  };

  /* ------------------------------ 开关与按钮 ------------------------------ */

  function toggleEnabled() {
    if (enabled) {
      enabled = false;
      setAudioMode(false);
      updateButton();
      return;
    }
    ensureAudioStream().then(() => {
      enabled = true;
      setAudioMode(true);
      updateButton();
    }).catch(err => console.warn('[audio-only] 获取纯音频地址失败:', err));
  }

  function updateButton() {
    if (!toggleBtn) return;
    toggleBtn.textContent = '纯音频：' + (isEnabled() ? '开' : '关');
    toggleBtn.title = isEnabled() ? '点击切换为视频流' : '点击切换为纯音频流';
  }

  function addToggleButton() {
    if (toggleBtn || !document.body || !document.getElementById('live-player')) return false;
    toggleBtn = document.createElement('button');
    toggleBtn.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;' +
      'padding:10px 18px;border:0;border-radius:8px;background:rgba(0,0,0,.7);' +
      'color:#fff;font:14px/1.5 sans-serif;cursor:pointer;opacity:.85;' +
      'box-shadow:0 2px 8px rgba(0,0,0,.35);';
    toggleBtn.onmouseenter = () => { toggleBtn.style.opacity = '1'; };
    toggleBtn.onmouseleave = () => { toggleBtn.style.opacity = '.85'; };
    toggleBtn.onclick = toggleEnabled;
    updateButton();
    document.body.appendChild(toggleBtn);
    return true;
  }

  // 播放器容器可能晚于 DOMContentLoaded 挂载（如 /blanc/ 等无 SSR 页面），轮询等待
  if (!addToggleButton()) {
    let tries = 0;
    const btnTimer = setInterval(() => {
      if (addToggleButton() || ++tries > 120) clearInterval(btnTimer);
    }, 500);
  }

  GM_registerMenuCommand('切换纯音频（开/关）', toggleEnabled);

  /* ------------------------------ 定时刷新地址 ------------------------------ */

  setInterval(() => {
    if (!isEnabled()) return;
    const cur = ssrRoomId() || roomId;
    if (!cur) return;
    roomId = cur;
    fetchAudioStream(roomId).then(s => { audioStream = s; }).catch(() => {});
  }, 10 * 60 * 1000);
})();
