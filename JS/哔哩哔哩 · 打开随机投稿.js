// ==UserScript==
// @name         哔哩哔哩 · 打开随机投稿
// @namespace    https://workbuddy.local/bili-random
// @version      1.0.0
// @description  在 B 站用户空间随机打开一个投稿：可从全部投稿、指定系列/合集或指定收藏夹中抽取
// @author       you
// @match        https://space.bilibili.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      api.bilibili.com
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const NUM = (v, d) => (Number.isFinite(v) ? v : d);

  const CFG = {
    mode: GM_getValue('mode', 'series'), // all | series | season | fav
    seriesId: GM_getValue('seriesId', ''),
    seriesTitle: GM_getValue('seriesTitle', ''),
    seasonId: GM_getValue('seasonId', ''),
    seasonTitle: GM_getValue('seasonTitle', ''),
    favId: GM_getValue('favId', ''),
    favTitle: GM_getValue('favTitle', ''),
    minDur: GM_getValue('minDur', 60), // 最短时长（秒），避免抽到几十秒的切片
  };

  const saveCfg = () => {
    GM_setValue('mode', CFG.mode);
    GM_setValue('seriesId', CFG.seriesId);
    GM_setValue('seriesTitle', CFG.seriesTitle);
    GM_setValue('seasonId', CFG.seasonId);
    GM_setValue('seasonTitle', CFG.seasonTitle);
    GM_setValue('favId', CFG.favId);
    GM_setValue('favTitle', CFG.favTitle);
    GM_setValue('minDur', CFG.minDur);
  };

  const api = (url) =>
    new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        headers: { Referer: location.origin + '/' },
        timeout: 15000,
        onload: (res) => {
          try {
            const json = JSON.parse(res.responseText);
            if (json.code !== 0) return reject(new Error(`${json.code} ${json.message || ''}`));
            resolve(json.data);
          } catch (e) {
            reject(new Error('接口返回非 JSON，可能被风控拦截'));
          }
        },
        onerror: () => reject(new Error('网络请求失败')),
        ontimeout: () => reject(new Error('请求超时')),
      });
    });

  const currentMid = () => {
    const m = location.pathname.match(/^\/(\d+)/);
    return m ? m[1] : null;
  };

  // 每个数据源只需实现 total() 与 pick(pn)；ps 固定 1 用于随机定位
  const SOURCES = {
    series: {
      total: async (mid, id) => {
        const d = await api(
          `https://api.bilibili.com/x/series/archives?mid=${mid}&series_id=${id}&only_normal=true&sort=desc&pn=1&ps=1`
        );
        return d && d.page ? d.page.total : 0;
      },
      pick: async (mid, id, pn) => {
        const d = await api(
          `https://api.bilibili.com/x/series/archives?mid=${mid}&series_id=${id}&only_normal=true&sort=desc&pn=${pn}&ps=1`
        );
        return d && d.archives && d.archives[0];
      },
    },
    season: {
      total: async (mid, id) => {
        const d = await api(
          `https://api.bilibili.com/x/polymer/web-space/seasons_archives_list?mid=${mid}&season_id=${id}&sort_reverse=false&page_num=1&page_size=1`
        );
        return d && d.page ? d.page.total : 0;
      },
      pick: async (mid, id, pn) => {
        const d = await api(
          `https://api.bilibili.com/x/polymer/web-space/seasons_archives_list?mid=${mid}&season_id=${id}&sort_reverse=false&page_num=${pn}&page_size=1`
        );
        return d && d.archives && d.archives[0];
      },
    },
    fav: {
      total: async (_mid, id) => {
        const d = await api(
          `https://api.bilibili.com/x/v3/fav/resource/list?media_id=${id}&ps=1&pn=1&platform=web&order=mtime&type=0&tid=0`
        );
        return d && d.info ? d.info.media_count : 0;
      },
      pick: async (_mid, id, pn) => {
        const d = await api(
          `https://api.bilibili.com/x/v3/fav/resource/list?media_id=${id}&ps=1&pn=${pn}&platform=web&order=mtime&type=0&tid=0`
        );
        const r = d && d.resources && d.resources[0];
        // attr 非 0 表示视频失效/私有，跳过
        return r && !r.attr ? r : null;
      },
    },
  };

  // ---- WBI 签名，仅「全部投稿」接口需要 ----
  const MIXIN_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
    28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25,
    54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
  ];

  let wbiKeys = null;
  const getWbiKeys = async () => {
    if (wbiKeys) return wbiKeys;
    const d = await api('https://api.bilibili.com/x/web-interface/nav');
    const img = (d.wbi_img.img_url || '').split('/').pop().split('.')[0];
    const sub = (d.wbi_img.sub_url || '').split('/').pop().split('.')[0];
    const raw = img + sub;
    const mixin = MIXIN_TAB.map((i) => raw[i]).join('').slice(0, 32);
    wbiKeys = { img, sub, mixin };
    return wbiKeys;
  };

  // md5 实现，避免依赖 crypto.subtle 的异步与 HTTPS 限制
  const md5 = (str) => {
    const rotl = (x, n) => (x << n) | (x >>> (32 - n));
    const add = (a, b) => (a + b) | 0;
    const toBytes = (s) => {
      const out = [];
      for (const ch of s) {
        let c = ch.codePointAt(0);
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        else
          out.push(
            0xf0 | (c >> 18),
            0x80 | ((c >> 12) & 63),
            0x80 | ((c >> 6) & 63),
            0x80 | (c & 63)
          );
      }
      return out;
    };
    const S = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
      14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15,
      21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K = [];
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;

    const bytes = toBytes(str);
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    // 64 位小端长度：高 32 位单独算，避免移位量超 32 回绕
    const lo = bitLen >>> 0;
    const hi = Math.floor(bitLen / 4294967296) >>> 0;
    for (let i = 0; i < 4; i++) {
      bytes.push((lo >>> (8 * i)) & 0xff);
    }
    for (let i = 0; i < 4; i++) {
      bytes.push((hi >>> (8 * i)) & 0xff);
    }

    let h1 = 0x67452301,
      h2 = 0xefcdab89,
      h3 = 0x98badcfe,
      h4 = 0x10325476;

    for (let off = 0; off < bytes.length; off += 64) {
      const M = [];
      for (let i = 0; i < 16; i++) {
        M[i] =
          bytes[off + i * 4] |
          (bytes[off + i * 4 + 1] << 8) |
          (bytes[off + i * 4 + 2] << 16) |
          (bytes[off + i * 4 + 3] << 24);
      }
      let a = h1,
        b = h2,
        c = h3,
        d = h4;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) {
          f = (b & c) | (~b & d);
          g = i;
        } else if (i < 32) {
          f = (d & b) | (~d & c);
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          f = b ^ c ^ d;
          g = (3 * i + 5) % 16;
        } else {
          f = c ^ (b | ~d);
          g = (7 * i) % 16;
        }
        const tmp = d;
        d = c;
        c = b;
        b = add(b, rotl(add(add(a, f), add(K[i], M[g])), S[i]));
        a = tmp;
      }
      h1 = add(h1, a);
      h2 = add(h2, b);
      h3 = add(h3, c);
      h4 = add(h4, d);
    }
    const hex = (n) => {
      let s = '';
      for (let i = 0; i < 4; i++) s += ('0' + ((n >>> (8 * i)) & 0xff).toString(16)).slice(-2);
      return s;
    };
    return hex(h1) + hex(h2) + hex(h3) + hex(h4);
  };

  const allSource = {
    total: async (mid) => {
      const { mixin } = await getWbiKeys();
      const sign = (params) => {
        const p = Object.assign({ mid, ps: 1, pn: 1, order: 'pubdate', platform: 'web' }, params);
        p.wts = String(Math.floor(Date.now() / 1000));
        const q = Object.keys(p)
          .sort()
          .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(p[k]).replace(/[!'()*]/g, ''))}`)
          .join('&');
        p.w_rid = md5(q + mixin);
        return q + '&w_rid=' + p.w_rid;
      };
      const d = await api('https://api.bilibili.com/x/space/wbi/arc/search?' + sign({}));
      return d && d.page ? d.page.count : 0;
    },
    pick: async (mid, _id, pn) => {
      const { mixin } = await getWbiKeys();
      const p = { mid, ps: 1, pn, order: 'pubdate', platform: 'web' };
      p.wts = String(Math.floor(Date.now() / 1000));
      const q = Object.keys(p)
        .sort()
        .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(p[k]).replace(/[!'()*]/g, ''))}`)
        .join('&');
      p.w_rid = md5(q + mixin);
      const d = await api('https://api.bilibili.com/x/space/wbi/arc/search?' + q + '&w_rid=' + p.w_rid);
      const v = d && d.list && d.list.vlist && d.list.vlist[0];
      return v || null;
    },
  };

  // ---- 站点通行密钥（bili_ticket / buvid3 缺失时部分接口会风控） ----
  const cookie = (name) => {
    const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  };

  const ensureBuvid = () => {
    if (cookie('buvid3')) return;
    const id = crypto.randomUUID
      ? crypto.randomUUID().toUpperCase() + 'infoc'
      : Math.random().toString(36).slice(2).toUpperCase() + 'infoc';
    document.cookie = `buvid3=${id}; path=/; domain=.bilibili.com`;
  };

  // ---- 抽签 ----
  const state = { busy: false, lastBvid: '' };

  const pickRandom = async () => {
    const mid = currentMid();
    if (!mid) throw new Error('不在用户空间页');

    let source, id;
    if (CFG.mode === 'all') {
      source = allSource;
      id = '';
    } else if (CFG.mode === 'series') {
      source = SOURCES.series;
      id = CFG.seriesId;
    } else if (CFG.mode === 'season') {
      source = SOURCES.season;
      id = CFG.seasonId;
    } else {
      source = SOURCES.fav;
      id = CFG.favId;
    }
    if (CFG.mode !== 'all' && !id) throw new Error('请先在面板里选择目标系列/合集/收藏夹');

    const total = await source.total(mid, id);
    if (!total) throw new Error('该来源没有可抽取的内容');

    // 最多试 5 次，跳过失效条目与上次抽到的同一个
    for (let i = 0; i < 5; i++) {
      const pn = Math.floor(Math.random() * total) + 1;
      const item = await source.pick(mid, id, pn);
      if (!item || !item.bvid) continue;
      if (item.bvid === state.lastBvid && total > 1) continue;
      const dur = NUM(item.duration, 0);
      if (dur && dur < CFG.minDur) continue;
      return item;
    }
    throw new Error('连抽 5 次都落在失效/过短条目上，换个条件或再试');
  };

  const run = async () => {
    if (state.busy) return;
    state.busy = true;
    setStatus('抽取中…', 'busy');
    try {
      const item = await pickRandom();
      state.lastBvid = item.bvid;
      setStatus(`即将打开：${item.title}`, 'ok');
      const url = `https://www.bilibili.com/video/${item.bvid}`;
      // 新标签打开，保留当前空间页
      setTimeout(() => window.open(url, '_blank', 'noopener'), 400);
    } catch (e) {
      setStatus(e.message || String(e), 'err');
    } finally {
      state.busy = false;
    }
  };

  // ---- UI ----
  let statusEl = null;
  const setStatus = (text, kind) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.dataset.kind = kind || '';
  };

  const style = document.createElement('style');
  style.textContent = `
    .brr-panel{position:fixed;right:20px;bottom:88px;z-index:9999;width:268px;
      background:#fff;border:1px solid #e3e5e7;border-radius:10px;
      box-shadow:0 6px 24px rgba(0,0,0,.12);font-size:12px;color:#18191c;
      font-family:-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
    .brr-head{display:flex;align-items:center;gap:6px;padding:9px 12px;
      border-bottom:1px solid #f1f2f3;font-weight:600;cursor:move;user-select:none}
    .brr-head .dot{width:6px;height:6px;border-radius:50%;background:#00aeec}
    .brr-head .t{flex:1}
    .brr-min{border:0;background:none;cursor:pointer;color:#9499a0;font-size:14px;padding:0 2px}
    .brr-body{padding:10px 12px 12px}
    .brr-row{display:flex;align-items:center;gap:6px;margin-bottom:8px}
    .brr-row select,.brr-row input{flex:1;min-width:0;height:26px;border:1px solid #e3e5e7;
      border-radius:6px;padding:0 6px;font-size:12px;color:#18191c;background:#fff;outline:none}
    .brr-row select:focus,.brr-row input:focus{border-color:#00aeec}
    .brr-row label{width:52px;color:#61666d;flex:none}
    .brr-go{width:100%;height:32px;border:0;border-radius:6px;background:#00aeec;color:#fff;
      font-size:13px;font-weight:600;cursor:pointer;margin-top:2px}
    .brr-go:hover{background:#00a1d6}
    .brr-go:disabled{background:#c9ccd0;cursor:default}
    .brr-status{margin-top:8px;min-height:16px;line-height:1.5;color:#9499a0;
      word-break:break-all;max-height:56px;overflow:hidden}
    .brr-status[data-kind="err"]{color:#f56c6c}
    .brr-status[data-kind="ok"]{color:#00aeec}
    .brr-status[data-kind="busy"]{color:#61666d}
    .brr-hint{color:#9499a0;font-size:11px;margin-top:6px;line-height:1.5}
    .brr-collapsed .brr-body{display:none}
  `;
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.className = 'brr-panel';
  panel.innerHTML = `
    <div class="brr-head"><span class="dot"></span><span class="t">随机投稿</span><button class="brr-min" title="收起">—</button></div>
    <div class="brr-body">
      <div class="brr-row"><label>来源</label>
        <select class="brr-mode">
          <option value="series">指定系列（直播回放等）</option>
          <option value="season">指定合集</option>
          <option value="fav">指定收藏夹</option>
          <option value="all">全部投稿</option>
        </select>
      </div>
      <div class="brr-row brr-target-row"><label>目标</label>
        <select class="brr-target"><option value="">加载中…</option></select>
      </div>
      <div class="brr-row brr-fav-row" style="display:none"><label>收藏夹ID</label>
        <input class="brr-fav" placeholder="如 1234567" />
      </div>
      <div class="brr-row"><label>最短时长</label>
        <input class="brr-minDur" type="number" min="0" step="10" />
        <span style="color:#9499a0">秒</span>
      </div>
      <button class="brr-go">随机开一个</button>
      <div class="brr-status"></div>
      <div class="brr-hint">系列/合集自动从本页读取；收藏夹需填 media_id（收藏夹页 URL 后的数字）。</div>
    </div>
  `;
  document.body.appendChild(panel);
  statusEl = panel.querySelector('.brr-status');

  const $mode = panel.querySelector('.brr-mode');
  const $targetRow = panel.querySelector('.brr-target-row');
  const $target = panel.querySelector('.brr-target');
  const $favRow = panel.querySelector('.brr-fav-row');
  const $fav = panel.querySelector('.brr-fav');
  const $minDur = panel.querySelector('.brr-minDur');
  const $go = panel.querySelector('.brr-go');

  $mode.value = CFG.mode;
  $fav.value = CFG.favId;
  $minDur.value = String(CFG.minDur);

  // 拉取当前用户空间的系列/合集清单
  let lists = { series: [], season: [] };
  const loadLists = async () => {
    const mid = currentMid();
    if (!mid) return;
    try {
      const d = await api(
        `https://api.bilibili.com/x/polymer/web-space/seasons_series_list?mid=${mid}&page_num=1&page_size=20`
      );
      const il = (d && d.items_lists) || {};
      lists.series = (il.series_list || []).map((s) => ({
        id: String(s.meta.series_id),
        title: s.meta.name,
        count: s.meta.total,
      }));
      lists.season = (il.seasons_list || []).map((s) => ({
        id: String(s.meta.season_id),
        title: s.meta.title,
        count: s.meta.total,
      }));
      fillTargets();
    } catch (e) {
      $target.innerHTML = '<option value="">清单加载失败</option>';
    }
  };

  const fillTargets = () => {
    const mode = $mode.value;
    if (mode === 'all') {
      $targetRow.style.display = 'none';
      $favRow.style.display = 'none';
      return;
    }
    $targetRow.style.display = 'flex';
    $favRow.style.display = mode === 'fav' ? 'flex' : 'none';
    if (mode === 'fav') return;

    const list = mode === 'series' ? lists.series : lists.season;
    const saved = mode === 'series' ? CFG.seriesId : CFG.seasonId;
    $target.innerHTML = '';
    if (!list.length) {
      $target.innerHTML = '<option value="">本空间没有该类型</option>';
      return;
    }
    list.forEach((it) => {
      const o = document.createElement('option');
      o.value = it.id;
      o.textContent = `${it.title}（${it.count}）`;
      $target.appendChild(o);
    });
    if (saved && list.some((i) => i.id === saved)) $target.value = saved;
    syncTarget();
  };

  // 下拉框的默认第一项不会触发 change，这里补写回配置
  const syncTarget = () => {
    const v = $target.value;
    if (!v) return;
    const title = $target.selectedOptions[0] ? $target.selectedOptions[0].textContent : '';
    if ($mode.value === 'series') {
      if (CFG.seriesId === v) return;
      CFG.seriesId = v;
      CFG.seriesTitle = title;
    } else if ($mode.value === 'season') {
      if (CFG.seasonId === v) return;
      CFG.seasonId = v;
      CFG.seasonTitle = title;
    } else {
      return;
    }
    saveCfg();
  };

  $mode.addEventListener('change', () => {
    CFG.mode = $mode.value;
    saveCfg();
    fillTargets();
  });

  $target.addEventListener('change', syncTarget);

  $fav.addEventListener('change', () => {
    CFG.favId = $fav.value.trim();
    saveCfg();
  });

  $minDur.addEventListener('change', () => {
    CFG.minDur = NUM(parseInt($minDur.value, 10), 60);
    saveCfg();
  });

  $go.addEventListener('click', run);

  panel.querySelector('.brr-min').addEventListener('click', () => {
    panel.classList.toggle('brr-collapsed');
  });

  // 拖拽
  (() => {
    const head = panel.querySelector('.brr-head');
    let dx = 0,
      dy = 0,
      dragging = false;
    head.addEventListener('mousedown', (e) => {
      if (e.target.classList.contains('brr-min')) return;
      dragging = true;
      const r = panel.getBoundingClientRect();
      dx = e.clientX - r.left;
      dy = e.clientY - r.top;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      panel.style.left = r.left + 'px';
      panel.style.top = r.top + 'px';
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      panel.style.left = Math.max(0, e.clientX - dx) + 'px';
      panel.style.top = Math.max(0, e.clientY - dy) + 'px';
    });
    document.addEventListener('mouseup', () => {
      dragging = false;
    });
  })();

  ensureBuvid();
  loadLists();

  // SPA 路由切换时刷新清单
  let lastPath = location.pathname;
  new MutationObserver(() => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      state.lastBvid = '';
      if (currentMid()) loadLists();
    }
  }).observe(document.body, { childList: true, subtree: true });
})();
