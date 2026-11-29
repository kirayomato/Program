// ==UserScript==
// @name         mweibo图片放大
// @namespace    https://github.com/yourname/weibo-img-big
// @version      1.1.0
// @description  放大微博正文/评论中的图片，自动替换为高清原图，支持动态加载
// @author       you
// @match        https://m.weibo.cn/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  /* ================= 可调参数 ================= */
  const CONFIG = {
    columns: 2,            // 每行图片列数：1/2/3/4
    hdLevel: 'mw690',      // 高清图源：large | mw690 | original
    borderRadius: '8px',
    objectFit: 'contain',  // contain 完整显示 | cover 裁剪填充
    considerDPR: true,     // true = 按 devicePixelRatio 折算，高清屏也不会模糊
  };

  /* ================= 1. 注入样式 ================= */
  const STYLE_ID = 'wb-img-big-style';
  let styleEl = document.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  const colWidth =
    CONFIG.columns === 1 ? '100%' :
      CONFIG.columns === 2 ? 'calc(50% - 3px)' :
        CONFIG.columns === 3 ? 'calc(33.33% - 4px)' :
          'calc(25% - 5px)';

  styleEl.textContent = `
    .weibo-media .m-auto-list {
      display: flex !important;
      flex-wrap: wrap !important;
      gap: 6px !important;
      width: 100% !important;
      padding: 8px 0 !important;
    }
    .weibo-media .m-auto-list > li.m-auto-box2 {
      width: ${colWidth} !important;
      flex: 0 0 ${colWidth} !important;
      margin: 0 !important;
      float: none !important;
    }
    .weibo-media .m-auto-list > li.m-auto-box2:only-child {
      width: 100% !important;
      flex-basis: 100% !important;
    }
    .weibo-media .m-img-box,
    .weibo-media .m-img-box.m-imghold-4-3 {
      width: 100% !important;
      height: auto !important;
      padding-bottom: 0 !important;
      background: none !important;
      border-radius: ${CONFIG.borderRadius} !important;
      overflow: hidden !important;
    }
    .weibo-media .m-img-box > img.f-bg-img,
    .weibo-media .m-img-box > img {
      position: static !important;
      display: block !important;
      width: 100% !important;      /* 大图填满容器 */
      height: auto !important;
      max-height: none !important;
      margin: 0 auto !important;   /* 小图居中 */
      object-fit: ${CONFIG.objectFit} !important;
      border-radius: ${CONFIG.borderRadius} !important;
    }
    .comment-con-img img {
      max-width: 100% !important;
      height: auto !important;
      border-radius: 6px !important;
    }
  `;

  /* ================= 2. 缩略图换高清 ================= */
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

  /* ================= 3. 限制显示宽度 ≤ 图片分辨率 ================= */
  function limitToNatural(img) {
    if (!img || !img.naturalWidth) return;
    const dpr = CONFIG.considerDPR ? (window.devicePixelRatio || 1) : 1;
    const maxW = Math.floor(img.naturalWidth / dpr);
    // 用 !important 设置，避免被微博自带样式覆盖
    img.style.setProperty('max-width', maxW + 'px', 'important');
  }

  function watchSize(img) {
    if (!img || img.dataset.wbSizeWatched) return;
    img.dataset.wbSizeWatched = '1';
    const apply = () => limitToNatural(img);
    img.addEventListener('load', apply);       // 每次加载（含换高清后）都重算
    if (img.complete && img.naturalWidth) apply();
  }

  function upgrade(img) {
    if (!img) return;
    if (!img.dataset.hdDone) {
      img.dataset.hdDone = '1';
      const raw = img.getAttribute('src') || '';
      const hd = toHD(raw);
      if (hd && hd !== raw) img.setAttribute('src', hd);
      ['data-src', 'data-original', 'data-actualsrc'].forEach(function (attr) {
        const v = img.getAttribute(attr);
        if (v) {
          const h = toHD(v);
          if (h !== v) img.setAttribute(attr, h);
        }
      });
    }
    watchSize(img);
  }

  function run(root) {
    (root || document).querySelectorAll('.weibo-media img, .comment-con-img img').forEach(upgrade);
  }

  run();

  /* ================= 4. 监听动态加载 ================= */
  if (window.__wbImgBigObserver) window.__wbImgBigObserver.disconnect();
  const mo = new MutationObserver(function (muts) {
    muts.forEach(function (m) {
      m.addedNodes.forEach(function (n) {
        if (n.nodeType !== 1) return;
        if (n.matches && n.matches('img')) upgrade(n);
        if (n.querySelectorAll) run(n);
      });
    });
  });
  mo.observe(document.body, { childList: true, subtree: true });
  window.__wbImgBigObserver = mo;

  // 窗口尺寸 / DPR 变化时重算
  window.addEventListener('resize', function () {
    document.querySelectorAll('.weibo-media img').forEach(limitToNatural);
  });

  console.log('[微博图片放大] 已生效，显示尺寸不超过图片分辨率 ✅');
})();