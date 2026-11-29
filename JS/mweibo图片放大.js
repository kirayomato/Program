// ==UserScript==
// @name         mweibo图片放大
// @namespace    https://github.com/yourname/weibo-img-big
// @version      1.7.0
// @description  放大微博图片，自动替换高清原图，按数量自动分列，修复 single-img 截断
// @author       you
// @match        https://m.weibo.cn/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  /* ================= 可调参数 ================= */
  const CONFIG = {
    autoColumns: true,   // true=按图片数量自动分列；false=固定用 columns
    columns: 3,          // autoColumns=false 时生效

    // 图片数量 → 列数 的映射，按需修改
    getColumns: function (n) {
      if (n <= 2) return 1;   // 1-2 张：全宽
      if (n <= 6) return 2;   // 3-6 张：两列
      return 3;               // 7 张以上：三列
    },

    // 高清图源：可选 'large' | 'mw690' | 'original'
    hdLevel: 'mw690',
    borderRadius: '8px',
    objectFit: 'contain',
    considerDPR: true,
    singleImgFull: true,   // 单图是否撑满容器宽度
    debug: false,
  };

  /* ================= 1. 样式 ================= */
  const STYLE_ID = 'wb-img-big-style';
  let styleEl = document.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  const singleImgCSS = CONFIG.singleImgFull ? `
    /* 单图父级：解除高度/溢出限制，防止截断 */
    .weibo-media.media-b,
    .weibo-media.media-a {
      max-height: none !important;
      height: auto !important;
      overflow: visible !important;
    }
    /* 单图容器：高度由图片撑开，不裁剪 */
    .weibo-media .single-img {
      width: 100% !important;
      height: auto !important;
      max-height: none !important;
      min-height: 0 !important;
      padding: 0 !important;
      margin: 0 !important;
      display: block !important;
      overflow: visible !important;   /* 关键：不再 hidden 裁剪 */
      border-radius: ${CONFIG.borderRadius} !important;
    }
    /* 单图图片：静态流内、等比撑开容器 */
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
    /* ---------- 多图列表 ---------- */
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
    /* ---------- 单图 ---------- */
    ${singleImgCSS}
    /* ---------- 评论配图 ---------- */
    .comment-con-img img {
      max-width: 100% !important;
      height: auto !important;
      border-radius: 6px !important;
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
    const cols = CONFIG.autoColumns ? CONFIG.getColumns(n) : CONFIG.columns;
    const colsStr = String(cols);
    if (ul.getAttribute('data-wb-cols') !== colsStr) ul.setAttribute('data-wb-cols', colsStr);
    ul.dataset.wbImgCount = n;
  }

  function runCols(root) {
    (root || document).querySelectorAll('.weibo-media .m-auto-list').forEach(applyCols);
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
    if (!img || !img.naturalWidth) return;
    const dpr = CONFIG.considerDPR ? (window.devicePixelRatio || 1) : 1;
    const maxW = Math.floor(img.naturalWidth / dpr);
    img.style.setProperty('max-width', maxW + 'px', 'important');
  }
  function watchSize(img) {
    if (!img || img.dataset.wbSizeWatched) return;
    img.dataset.wbSizeWatched = '1';
    const apply = () => limitToNatural(img);
    img.addEventListener('load', apply);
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
    });
    touchedUls.forEach(applyCols);
  });
  mo.observe(document.body, { childList: true, subtree: true });
  window.__wbImgBigObserver = mo;

  window.addEventListener('resize', function () {
    document.querySelectorAll('.weibo-media img').forEach(limitToNatural);
  });

  /* ================= 6. 诊断 ================= */
  if (CONFIG.debug) {
    setTimeout(function () {
      const singles = document.querySelectorAll('.weibo-media .single-img');
      console.log('%c[微博图片放大] 诊断 v1.7', 'color:#ff8200;font-weight:bold');
      console.log('  单图容器数量:', singles.length);
      singles.forEach(function (el, i) {
        if (i >= 3) return;
        const img = el.querySelector('img');
        console.log(`  single-img[${i}] 容器高=${getComputedStyle(el).height} | 图片高=${img ? getComputedStyle(img).height : '-'} | overflow=${getComputedStyle(el).overflow}`);
      });
    }, 1500);
  }

  console.log('[微博图片放大] 已生效 ✅ v1.7');
})();