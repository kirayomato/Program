// ==UserScript==
// @name         mweibo图片放大
// @namespace    https://github.com/yourname/weibo-img-big
// @version      1.8.3
// @description  放大微博图片，自动替换高清原图，按数量自动分列，修复 single-img 截断，新增列数调节面板（图片数≤1时隐藏且强制1列，排除 pswp 放大查看器）
// @author       you
// @match        https://m.weibo.cn/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  /* ================= 可调参数 ================= */
  const CONFIG = {
    autoColumns: true,
    columns: 3,
    getColumns: function (n) {
      if (n <= 1) return 1;
      if (n <= 2) return 1;
      if (n <= 6) return 2;
      return 3;
    },
    hdLevel: 'mw690',
    borderRadius: '8px',
    objectFit: 'contain',
    considerDPR: true,
    singleImgFull: true,
    debug: false,
  };

  /* ================= 配置持久化 ================= */
  const SAVE_KEY = 'wb-img-big-cfg';
  const POS_KEY  = 'wb-img-big-pos';
  const FOLD_KEY = 'wb-img-big-fold';

  function loadConfig() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) || '{}');
      if (typeof s.autoColumns === 'boolean') CONFIG.autoColumns = s.autoColumns;
      if (Number.isFinite(s.columns)) CONFIG.columns = Math.min(4, Math.max(1, s.columns));
    } catch (e) {}
  }
  function saveConfig() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        autoColumns: CONFIG.autoColumns,
        columns: CONFIG.columns
      }));
    } catch (e) {}
  }
  loadConfig();

  /* ================= 0. 排除 Photoswipe 放大查看器 ================= */
  function isInPswp(el) {
    return !!(el && el.closest && el.closest('.pswp'));
  }

  /* ================= 1. 样式 ================= */
  const STYLE_ID = 'wb-img-big-style';
  let styleEl = document.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  const singleImgCSS = CONFIG.singleImgFull ? `
    .weibo-media.media-b,
    .weibo-media.media-a {
      max-height: none !important;
      height: auto !important;
      overflow: visible !important;
    }
    .weibo-media .single-img {
      width: 100% !important;
      height: auto !important;
      max-height: none !important;
      min-height: 0 !important;
      padding: 0 !important;
      margin: 0 !important;
      display: block !important;
      overflow: visible !important;
      border-radius: ${CONFIG.borderRadius} !important;
    }
    .weibo-media .single-img > img,
    .weibo-media .single-img img {
      position: static !important;
      display: block !important;
      width: 100% !important;
      height: auto !important;
      max-height: none !important;
      min-height: 0 !important;
      margin: 0 auto !important;
      object-fit: ${CONFIG.objectFit} !important;
      aspect-ratio: auto !important;
      border-radius: ${CONFIG.borderRadius} !important;
    }
  ` : '';

  styleEl.textContent = `
    .weibo-media .m-auto-list {
      display: flex !important;
      flex-wrap: wrap !important;
      gap: 6px !important;
      width: 100% !important;
      padding: 8px 0 !important;
    }
    .weibo-media .m-auto-list > li.wb-img-li {
      min-width: 0 !important;
      margin: 0 !important;
      float: none !important;
      display: block !important;
      position: relative !important;
    }
    .weibo-media .m-auto-list[data-wb-cols="1"] > li.wb-img-li {
      width: 100% !important; flex: 0 0 100% !important; max-width: 100% !important;
    }
    .weibo-media .m-auto-list[data-wb-cols="2"] > li.wb-img-li {
      width: calc(50% - 3px) !important; flex: 0 0 calc(50% - 3px) !important; max-width: calc(50% - 3px) !important;
    }
    .weibo-media .m-auto-list[data-wb-cols="3"] > li.wb-img-li {
      width: calc(33.33% - 4px) !important; flex: 0 0 calc(33.33% - 4px) !important; max-width: calc(33.33% - 4px) !important;
    }
    .weibo-media .m-auto-list[data-wb-cols="4"] > li.wb-img-li {
      width: calc(25% - 5px) !important; flex: 0 0 calc(25% - 5px) !important; max-width: calc(25% - 5px) !important;
    }
    .weibo-media .m-img-box,
    .weibo-media .m-img-box[class*="m-imghold"] {
      width: 100% !important;
      height: auto !important;
      padding-bottom: 0 !important;
      background: none !important;
      border-radius: ${CONFIG.borderRadius} !important;
      overflow: hidden !important;
    }
    .weibo-media .m-auto-list img {
      position: static !important;
      display: block !important;
      width: 100% !important;
      height: auto !important;
      max-height: none !important;
      margin: 0 auto !important;
      object-fit: ${CONFIG.objectFit} !important;
      border-radius: ${CONFIG.borderRadius} !important;
    }
    ${singleImgCSS}
    .comment-con-img img {
      max-width: 100% !important;
      height: auto !important;
      border-radius: 6px !important;
    }

    /* ============================================================
       列数调节面板
       ============================================================ */
    #wb-img-big-panel {
      position: fixed;
      right: 10px;
      bottom: 90px;
      z-index: 2147483000;
      background: rgba(28, 28, 30, 0.94);
      color: #fff;
      border-radius: 10px;
      font: 12px/1.4 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
      overflow: hidden;
      user-select: none;
      -webkit-user-select: none;
      -webkit-tap-highlight-color: transparent;
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
    }
    #wb-img-big-panel.wbp-hidden {
      display: none !important;
    }
    #wb-img-big-panel .wbp-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 8px 6px 10px;
      background: rgba(255, 255, 255, 0.08);
      cursor: move;
      touch-action: none;
      font-weight: 600;
      letter-spacing: .3px;
      white-space: nowrap;
    }
    #wb-img-big-panel .wbp-toggle {
      width: 18px;
      height: 18px;
      line-height: 17px;
      text-align: center;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.16);
      cursor: pointer;
      font-size: 13px;
      font-weight: 700;
      flex: 0 0 auto;
    }
    #wb-img-big-panel .wbp-toggle:hover {
      background: rgba(255, 255, 255, 0.28);
    }
    #wb-img-big-panel .wbp-body {
      display: flex;
      gap: 6px;
      padding: 8px 10px 10px;
    }
    #wb-img-big-panel .wbp-body button {
      min-width: 30px;
      height: 26px;
      padding: 0 7px;
      margin: 0;
      border: 0 !important;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.13) !important;
      color: #fff !important;
      font: inherit;
      font-size: 12px;
      line-height: 26px;
      cursor: pointer;
      transition: background 0.15s, color 0.15s;
      outline: none;
    }
    #wb-img-big-panel .wbp-body button:hover {
      background: rgba(255, 255, 255, 0.25) !important;
    }
    #wb-img-big-panel .wbp-body button.wbp-active {
      background: #ff8200 !important;
      color: #fff !important;
      font-weight: 700;
    }
    #wb-img-big-panel.wbp-collapsed .wbp-body {
      display: none;
    }
    #wb-img-big-panel.wbp-dragging {
      opacity: 0.9;
    }
  `;

  /* ================= 2. 标记 li + 按数量写列数 ================= */
  function markLis(ul) {
    ul.querySelectorAll(':scope > li').forEach(function (li) {
      if (li.querySelector('img, .m-img-box')) li.classList.add('wb-img-li');
    });
  }

  function applyCols(ul) {
    if (!ul) return;
    markLis(ul);
    const lis = ul.querySelectorAll(':scope > li.wb-img-li');
    const n = lis.length;
    if (!n) { ul.removeAttribute('data-wb-cols'); return; }
    // 图片数 ≤ 1 时强制 1 列，避免手动固定列数时单图被切窄
    const cols = n <= 1
      ? 1
      : (CONFIG.autoColumns ? CONFIG.getColumns(n) : CONFIG.columns);
    const colsStr = String(cols);
    if (ul.getAttribute('data-wb-cols') !== colsStr) ul.setAttribute('data-wb-cols', colsStr);
    ul.dataset.wbImgCount = n;
  }

  /* ================= 2.1 面板可见性（图片数 ≤ 1 时隐藏） ================= */
  function hasMultiImageList() {
    const uls = document.querySelectorAll('.weibo-media .m-auto-list');
    for (let i = 0; i < uls.length; i++) {
      const n = uls[i].querySelectorAll(':scope > li.wb-img-li').length;
      if (n > 1) return true;
    }
    return false;
  }

  function updatePanelVisibility() {
    const panel = document.getElementById('wb-img-big-panel');
    if (!panel) return;
    panel.classList.toggle('wbp-hidden', !hasMultiImageList());
  }

  function runCols(root) {
    (root || document).querySelectorAll('.weibo-media .m-auto-list').forEach(applyCols);
    updatePanelVisibility();
  }

  /* ================= 3. 高清替换 ================= */
  const HD_RULES = [
    [/\/orj360\//g, `/${CONFIG.hdLevel}/`],
    [/\/orj1080\//g, `/${CONFIG.hdLevel}/`],
    [/\/bmiddle\//g, `/${CONFIG.hdLevel}/`],
    [/\/thumb150\//g, `/${CONFIG.hdLevel}/`],
    [/\/thumbnail\//g, `/${CONFIG.hdLevel}/`],
    [/\/wap180\//g, `/${CONFIG.hdLevel}/`],
    [/\/wap360\//g, `/${CONFIG.hdLevel}/`],
  ];
  function toHD(src) {
    if (!src || /^data:/.test(src)) return src;
    let out = src;
    for (let i = 0; i < HD_RULES.length; i++) out = out.replace(HD_RULES[i][0], HD_RULES[i][1]);
    return out;
  }

  /* ================= 4. 不超分辨率 ================= */
  function limitToNatural(img) {
    // 排除 pswp 放大查看器：它需要自己控制尺寸
    if (!img || !img.naturalWidth || isInPswp(img)) return;
    const dpr = CONFIG.considerDPR ? (window.devicePixelRatio || 1) : 1;
    const maxW = Math.floor(img.naturalWidth / dpr);
    img.style.setProperty('max-width', maxW + 'px', 'important');
  }
  function watchSize(img) {
    if (!img || isInPswp(img) || img.dataset.wbSizeWatched) return;
    img.dataset.wbSizeWatched = '1';
    const apply = () => limitToNatural(img);
    img.addEventListener('load', apply);
    if (img.complete && img.naturalWidth) apply();
  }

  function upgrade(img) {
    // 排除 pswp 放大查看器：不替换 src、不加 max-width
    if (!img || isInPswp(img)) return;
    if (!img.dataset.hdDone) {
      img.dataset.hdDone = '1';
      const raw = img.getAttribute('src') || '';
      const hd = toHD(raw);
      if (hd && hd !== raw) img.setAttribute('src', hd);
      ['data-src', 'data-original', 'data-actualsrc'].forEach(function (attr) {
        const v = img.getAttribute(attr);
        if (v) { const h = toHD(v); if (h !== v) img.setAttribute(attr, h); }
      });
    }
    watchSize(img);
  }

  function run(root) {
    (root || document).querySelectorAll('.weibo-media img, .comment-con-img img').forEach(upgrade);
    runCols(root);
  }
  run();

  /* ================= 5. 动态监听 ================= */
  if (window.__wbImgBigObserver) window.__wbImgBigObserver.disconnect();
  const mo = new MutationObserver(function (muts) {
    const touchedUls = new Set();
    muts.forEach(function (m) {
      m.addedNodes.forEach(function (n) {
        if (n.nodeType !== 1) return;
        if (n.matches && n.matches('img')) upgrade(n);
        if (n.querySelectorAll) run(n);

        if (n.matches && n.matches('.m-auto-list')) touchedUls.add(n);
        if (n.matches && n.matches('li')) {
          const ul = n.closest('.m-auto-list');
          if (ul) touchedUls.add(ul);
        }
        if (n.querySelectorAll) {
          n.querySelectorAll('.m-auto-list').forEach(ul => touchedUls.add(ul));
          n.querySelectorAll('li').forEach(li => {
            const ul = li.closest('.m-auto-list');
            if (ul) touchedUls.add(ul);
          });
        }
      });
      if (m.target && m.target.closest) {
        const ul = m.target.closest('.m-auto-list');
        if (ul) touchedUls.add(ul);
      }
      if (m.removedNodes && m.removedNodes.length) {
        updatePanelVisibility();
      }
    });
    touchedUls.forEach(applyCols);
    updatePanelVisibility();
  });
  mo.observe(document.body, { childList: true, subtree: true });
  window.__wbImgBigObserver = mo;

  window.addEventListener('resize', function () {
    document.querySelectorAll('.weibo-media img').forEach(limitToNatural);
  });

  /* ================= 6. 列数调节面板 UI ================= */
  function buildPanel() {
    if (document.getElementById('wb-img-big-panel')) return;

    const panel = document.createElement('div');
    panel.id = 'wb-img-big-panel';
    panel.innerHTML = `
      <div class="wbp-head">
        <span>图片列数</span>
        <span class="wbp-toggle" title="折叠 / 展开">−</span>
      </div>
      <div class="wbp-body">
        <button type="button" data-wbp-mode="auto" title="按图片数量自动分列">自动</button>
        <button type="button" data-wbp-mode="1">1</button>
        <button type="button" data-wbp-mode="2">2</button>
        <button type="button" data-wbp-mode="3">3</button>
        <button type="button" data-wbp-mode="4">4</button>
      </div>
    `;
    document.body.appendChild(panel);

    const head   = panel.querySelector('.wbp-head');
    const toggle = panel.querySelector('.wbp-toggle');
    const body   = panel.querySelector('.wbp-body');

    function syncUI() {
      panel.querySelectorAll('button[data-wbp-mode]').forEach(function (btn) {
        const m = btn.dataset.wbpMode;
        const active = (m === 'auto')
          ? CONFIG.autoColumns
          : (!CONFIG.autoColumns && CONFIG.columns === Number(m));
        btn.classList.toggle('wbp-active', active);
      });
    }

    function setMode(mode) {
      if (mode === 'auto') {
        CONFIG.autoColumns = true;
      } else {
        CONFIG.autoColumns = false;
        CONFIG.columns = Math.min(4, Math.max(1, Number(mode) || 1));
      }
      saveConfig();
      syncUI();
      runCols();
    }

    body.addEventListener('click', function (e) {
      const btn = e.target.closest('button[data-wbp-mode]');
      if (!btn) return;
      setMode(btn.dataset.wbpMode);
    });

    let collapsed = false;
    try { collapsed = localStorage.getItem(FOLD_KEY) === '1'; } catch (e) {}
    if (collapsed) {
      panel.classList.add('wbp-collapsed');
      toggle.textContent = '+';
    }
    toggle.addEventListener('click', function (e) {
      e.stopPropagation();
      collapsed = !collapsed;
      panel.classList.toggle('wbp-collapsed', collapsed);
      toggle.textContent = collapsed ? '+' : '−';
      try { localStorage.setItem(FOLD_KEY, collapsed ? '1' : '0'); } catch (err) {}
    });

    try {
      const pos = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (pos && pos.left && pos.top) {
        panel.style.left   = pos.left;
        panel.style.top    = pos.top;
        panel.style.right  = 'auto';
        panel.style.bottom = 'auto';
      }
    } catch (e) {}

    let drag = null;
    head.addEventListener('pointerdown', function (e) {
      if (e.target.closest('.wbp-toggle')) return;
      const r = panel.getBoundingClientRect();
      drag = {
        id: e.pointerId,
        sx: e.clientX, sy: e.clientY,
        ox: r.left,    oy: r.top,
        w: r.width,    h: r.height
      };
      panel.style.left   = r.left + 'px';
      panel.style.top    = r.top  + 'px';
      panel.style.right  = 'auto';
      panel.style.bottom = 'auto';
      panel.classList.add('wbp-dragging');
      try { head.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });

    head.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      let x = drag.ox + (e.clientX - drag.sx);
      let y = drag.oy + (e.clientY - drag.sy);
      x = Math.max(4, Math.min(window.innerWidth  - drag.w - 4, x));
      y = Math.max(4, Math.min(window.innerHeight - drag.h - 4, y));
      panel.style.left = x + 'px';
      panel.style.top  = y + 'px';
    });

    function endDrag(e) {
      if (!drag || (e.pointerId !== undefined && e.pointerId !== drag.id)) return;
      drag = null;
      panel.classList.remove('wbp-dragging');
      try {
        localStorage.setItem(POS_KEY, JSON.stringify({
          left: panel.style.left,
          top:  panel.style.top
        }));
      } catch (err) {}
    }
    head.addEventListener('pointerup', endDrag);
    head.addEventListener('pointercancel', endDrag);

    window.addEventListener('resize', function () {
      if (panel.style.left === '') return;
      const r = panel.getBoundingClientRect();
      let x = r.left, y = r.top, changed = false;
      if (r.right  > window.innerWidth)  { x = window.innerWidth  - r.width  - 4; changed = true; }
      if (r.bottom > window.innerHeight) { y = window.innerHeight - r.height - 4; changed = true; }
      if (x < 4) { x = 4; changed = true; }
      if (y < 4) { y = 4; changed = true; }
      if (changed) {
        panel.style.left = x + 'px';
        panel.style.top  = y + 'px';
      }
    });

    syncUI();
    updatePanelVisibility();
  }
  buildPanel();

  /* ================= 7. 诊断 ================= */
  if (CONFIG.debug) {
    setTimeout(function () {
      const singles = document.querySelectorAll('.weibo-media .single-img');
      console.log('%c[微博图片放大] 诊断 v1.8.3', 'color:#ff8200;font-weight:bold');
      console.log('  单图容器数量:', singles.length);
      singles.forEach(function (el, i) {
        if (i >= 3) return;
        const img = el.querySelector('img');
        console.log(`  single-img[${i}] 容器高=${getComputedStyle(el).height} | 图片高=${img ? getComputedStyle(img).height : '-'} | overflow=${getComputedStyle(el).overflow}`);
      });
    }, 1500);
  }

  console.log('[微博图片放大] 已生效 ✅ v1.8.3');
})();