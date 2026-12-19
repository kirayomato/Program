// ==UserScript==
// @name         B站投稿自动填充
// @namespace    local.bili.upload.autofill
// @version      1.3.5
// @description  在 B站创作中心投稿页，按指定 BV 号自动填充相同的标题、简介、标签（1.3.5：修复简介 DOM 已填但提交为空）
// @match        https://member.bilibili.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 * 用法一（推荐，Tampermonkey 常驻）：
 *   安装本脚本后打开 https://member.bilibili.com/platform/upload/video/frame
 *   右上角面板输入 BV 号（或整条视频链接）→ 点「填充」。
 * 1.3.5 简介修复：
 *   - execCommand 优先（走完整用户输入链路，Vue 模型必然同步）；
 *   - 写入后派发 input 事件 + blur 编辑器 + sleep 400ms，等 B 站封装的 debounce/blur 同步完成；
 *   - Quill API / innerHTML 降级为兜底策略；
 *   - 每条策略成功后都调用 notifyVue() 统一同步。
 *
 * 用法二（免安装）：
 *   打开投稿页 → F12 → Console → 粘贴本文件全部内容 → 回车，其余同上。
 * 1.3.4 简介修复：setContents(Delta,'user') 取代无效的 updateContents([])；
 *   比对去尾 \n；Quill 实例查找扩展到 ql.parentElement.__quill；2000 字截断。
 *
 * 快捷方式：
 *   投稿页 URL 后追加 ?bv=BV1nV4x6CEt4 可自动填充。
 *   面板右上角 × 只隐藏面板（不再销毁），右下角会显示「填充」悬浮球，点击重新展开；
 *   也可用快捷键 Alt + Shift + B 随时切换面板显示/隐藏，面板被外部移除时还能重建。
 * 1.3.3 标签修复：makeTagItem 写入全部名称字段；空数组不再走模型批量写入；缺 id 时补唯一 id。
 *
 * 数据来源：B站公开接口，按 BV 号实时拉取标题 / 简介 / 标签，任意 BV 号通用。
 * 填充目标：投稿表单的 标题 input、简介 Quill 编辑器（editor_id=desc_at_editor）、
 *           标签输入框（#tag-container，回车创建）。
 * 注意：
 *   1) 投稿表单一般在选择/上传视频文件后才出现，未出现时脚本会自动等待；
 *   2) 标签默认勾选「先清空已有标签」（覆盖式填充）；取消勾选则只补全、跳过重复；
 *      清空走「模型删除 → 组件删除方法 → 点击关闭」三级容错，失败不会卡死/重复/误伤；
 *      清不掉时继续填新标签，面板会明确提示「旧标签未能清除（剩余 N 个）」；
 *   3) 标签优先走「后台写组件数据模型/方法」，一次性批量添加全部标签（一次写入 + 一次校验，
 *      秒级完成），不碰输入框、不抢焦点，与你手动操作互不干扰；
 *      数组真伪靠「探针写入→chip 是否渲染」验证（不靠字段名猜，避免写错 submitTags 这类影子数组）；
 *      仅当找不到挂载点时才退回模拟输入（逐个），且该路径会等你停手、保留你输入到一半的文本；
 *   4) 逐标签独立填充：任一标签失败/异常只记入跳过列表，不影响后续标签与标题/简介；
 *      填充期间按钮变为「停止填充」，可随时中止；
 *   5) 视频页上的 BGM/音乐关联标签（如「发现《xxx》」）不属于普通标签接口，不会被填充；
 *   6) 可选把分区改成音乐区（面板下拉：音乐综合/原创音乐/翻唱/VOCALOID·UTAU/演奏/MV/音乐现场，
 *      选「不修改分区」则跳过）；走真实下拉点选（一级「音乐」→ 二级），回读分区显示校验。
 *
 * 1.3.1 修复：
 *   - 后台批量写入时，每个标签对象分配唯一临时 id（数字→负数，字符串→tmp_xxx），
 *     避免 B站前端按 id 匹配删除时，一次点击把同 id 的全部标签一起删掉；
 *   - 面板 × 关闭改为 display:none，右下角提供「填充」悬浮球重新展开；
 *     并提供 Alt+Shift+B 快捷键兜底；
 *   - batchAddViaModel 增加重复 id 自检，模板里 id 字段识别失败时打告警日志。
 * 1.3.2 修复：
 *   - 分区选择兼容新版 .drop-list-v2-container / .drop-list-v2-item / .item-cont-main
 *     类名，同时保留旧版 .drop-container / .drop-f-item / .f-item-content 兜底；
 *   - 面板定位项优先使用 title 属性，一级点击后重新取面板并轮询等待二级出现；
 *   - 打开面板时不再误触发关闭已打开的下拉；
 *   - findPartitionController 增加 .selector-container 兜底（无 .form-item 包裹时也能找到）。
 * 1.3.2 分区修复：兼容新版 .drop-list-v2-container / .drop-list-v2-item / .item-cont-main。
 */

(function () {
    'use strict';

    // ---------------- 常量 ----------------
    var TITLE_MAX_LEN = 80;
    var DESC_MAX_LEN = 2000;
    var TAG_MAX_LEN = 20;
    var TAG_LIMIT = 10;
    var FORM_WAIT_MS = 90000;
    var TAG_STEP_MS = 320;
    var USER_IDLE_MS = 1200;   // 用户连续静默多久后才继续写入
    var PAUSE_POLL_MS = 200;

    // ---------------- 小工具 ----------------
    function sleep(ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    function log() {
        var args = ['[投稿自动填充]'].concat(Array.prototype.slice.call(arguments));
        console.log.apply(console, args);
    }

    function normalize(s) {
        return String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/\s+$/, '');
    }

    // ---------------- 用户操作感知（避免和手部操作互相干扰） ----------------
    var lastUserEventTs = 0;
    var stopRequested = false;

    function trackUserActivity() {
        // 只统计真实用户事件（isTrusted），脚本自己合成的事件不计入
        ['keydown', 'mousedown', 'pointerdown', 'touchstart', 'compositionstart'].forEach(function (type) {
            document.addEventListener(type, function (e) {
                if (!e.isTrusted) return;
                if (e.target && e.target.closest &&
                    (e.target.closest('#' + PANEL_ID) || e.target.closest('#' + PANEL_ID + '-mini'))) return;
                lastUserEventTs = Date.now();
            }, true);
        });
    }

    // 用户仍在操作时挂起；静默 USER_IDLE_MS 后返回 true，被停止则返回 false
    async function waitUserIdle(what) {
        var notified = false;
        while (!stopRequested && Date.now() - lastUserEventTs < USER_IDLE_MS) {
            if (!notified) {
                setStatus('检测到你正在操作，已暂停' + what + '（停手约 1 秒自动继续；点「停止填充」取消）', 'info');
                notified = true;
            }
            await sleep(PAUSE_POLL_MS);
        }
        return !stopRequested;
    }

    // ---------------- BV 解析 ----------------
    function parseBvid(raw) {
        if (!raw) return null;
        var m = String(raw).trim().match(/BV[0-9A-Za-z]{10}/);
        return m ? m[0] : null;
    }

    // ---------------- 接口层 ----------------
    function fetchJson(url) {
        return fetch(url, {
            credentials: 'include',
            headers: { Accept: 'application/json' }
        }).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        });
    }

    function fetchVideoMeta(bvid) {
        var viewUrl = 'https://api.bilibili.com/x/web-interface/view?bvid=' + bvid;
        var tagsUrl = 'https://api.bilibili.com/x/tag/archive/tags?bvid=' + bvid;
        return Promise.all([fetchJson(viewUrl), fetchJson(tagsUrl)]).then(function (rs) {
            var view = rs[0];
            var tags = rs[1];
            if (!view || view.code !== 0) {
                throw new Error('视频信息: ' + ((view && (view.message || view.code)) || '未知错误'));
            }
            var d = view.data || {};
            var names = [];
            if (tags && tags.code === 0 && Array.isArray(tags.data)) {
                tags.data.forEach(function (t) {
                    if (t && t.tag_name) names.push(t.tag_name);
                });
            } else if (tags && tags.code !== 0) {
                log('标签接口返回异常：', tags.message || tags.code);
            }
            return { title: d.title || '', desc: d.desc || '', tags: names, bvid: bvid };
        });
    }

    // ---------------- DOM 定位 ----------------
    function findTitleInput() {
        return document.querySelector('input[placeholder="请输入稿件标题"]') ||
            document.querySelector('.video-title-content input.input-val') ||
            null;
    }

    function findDescContainer() {
        return document.querySelector('[editor_id="desc_at_editor"]') ||
            document.querySelector('.desc-text-wrp .archive-info-editor') ||
            null;
    }

    function findTagInput() {
        var scoped = document.querySelector('#tag-container input[placeholder="按回车键Enter创建标签"]') ||
            document.querySelector('#tag-container input.input-val');
        if (scoped) return scoped;
        var list = Array.prototype.slice.call(
            document.querySelectorAll('input[placeholder="按回车键Enter创建标签"]')
        );
        for (var i = 0; i < list.length; i++) {
            if (list[i].offsetParent && !list[i].closest('.bcc-dialog')) return list[i];
        }
        return list[0] || null;
    }

    function getExistingTagNames() {
        var root = document.querySelector('#tag-container') || document;
        return Array.prototype.slice.call(root.querySelectorAll('.label-item-v2-content'))
            .map(function (n) { return (n.textContent || '').trim(); })
            .filter(Boolean);
    }

    // 表单自己会拒绝话题类标签（toast：当前tag为话题专用，不允许自定义添加）
    // 接口分不出来，但添加失败时能从弹出的提示识别，把跳过原因标清楚
    function detectTopicReject() {
        var nodes = document.querySelectorAll('[class*="message"], [class*="toast"], [class*="Message"], [class*="Toast"]');
        for (var i = 0; i < nodes.length; i++) {
            var t = nodes[i].textContent || '';
            if (t.indexOf('话题专用') >= 0 || t.indexOf('不允许自定义添加') >= 0) return true;
        }
        return false;
    }

    // ---------------- 基础事件 ----------------
    function setNativeValue(el, value) {
        var proto = window.HTMLInputElement.prototype;
        var desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(el, value);
        else el.value = value;
    }

    function fireInput(el) {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function fireEnter(el) {
        ['keydown', 'keypress', 'keyup'].forEach(function (type) {
            var ev = new KeyboardEvent(type, {
                bubbles: true,
                cancelable: true,
                key: 'Enter',
                code: 'Enter'
            });
            Object.defineProperty(ev, 'keyCode', { get: function () { return 13; } });
            Object.defineProperty(ev, 'which', { get: function () { return 13; } });
            el.dispatchEvent(ev);
        });
    }

    function fireClick(el) {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    }

    // ---------------- 标题 ----------------
    function fillTitle(text) {
        var el = findTitleInput();
        if (!el) return { ok: false, msg: '未找到标题输入框' };
        var truncated = text.length > TITLE_MAX_LEN;
        var value = text.slice(0, TITLE_MAX_LEN);
        // 不抢焦点：原生 setter + input 事件即可同步 v-model
        setNativeValue(el, value);
        fireInput(el);
        var ok = el.value === value;
        log('标题填充', ok ? '成功' : '存疑', value);
        return { ok: ok, msg: ok ? '标题已填充' : '标题输入框未接受该值', truncated: truncated };
    }

    // ---------------- 简介（Quill，1.3.5） ----------------

    // 去尾空白 + 折叠多余空行，用于比对
    function squash(s) {
        return normalize(s).replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').replace(/\n+$/, '');
    }

    function findQuillInstance(container) {
        var ql = container.querySelector('.ql-editor');
        var editorNode = ql && ql.parentElement ? ql.parentElement : null;
        var candidates = [ql, editorNode, container, container.parentElement];

        for (var i = 0; i < candidates.length; i++) {
            var n = candidates[i];
            if (n && n.__quill && typeof n.__quill.setText === 'function') return n.__quill;
        }
        if (window.Quill && typeof window.Quill.find === 'function') {
            for (var j = 0; j < candidates.length; j++) {
                if (!candidates[j]) continue;
                try {
                    var q = window.Quill.find(candidates[j]);
                    if (q && typeof q.setText === 'function') return q;
                } catch (e) { /* ignore */ }
            }
        }
        var seen = [];
        function scanVm(vm, depth) {
            if (!vm || depth > 7 || seen.indexOf(vm) >= 0) return null;
            seen.push(vm);
            var keys = ['quill', 'editor', '_editor', 'quillEditor', 'quillInstance', '_quill'];
            for (var k = 0; k < keys.length; k++) {
                var v = vm[keys[k]];
                if (v && typeof v.setText === 'function' && typeof v.getContents === 'function') return v;
            }
            if (typeof vm.getQuill === 'function') {
                try {
                    var got = vm.getQuill();
                    if (got && typeof got.setText === 'function') return got;
                } catch (e) { /* ignore */ }
            }
            var refs = vm.$refs || {};
            for (var name in refs) {
                if (!Object.prototype.hasOwnProperty.call(refs, name)) continue;
                var r = refs[name];
                if (r && typeof r.setText === 'function') return r;
                if (r && r.quill && typeof r.quill.setText === 'function') return r.quill;
            }
            var kids = vm.$children || [];
            for (var c = 0; c < kids.length; c++) {
                var f = scanVm(kids[c], depth + 1);
                if (f) return f;
            }
            return null;
        }
        var node = container;
        while (node) {
            if (node.__vue__) {
                var found = scanVm(node.__vue__, 0);
                if (found) return found;
            }
            node = node.parentElement;
        }
        return null;
    }

    function descDomText(ql, quill) {
        if (quill && typeof quill.getText === 'function') {
            try { return normalize(quill.getText()); } catch (e) { /* ignore */ }
        }
        return normalize(ql.innerText || ql.textContent || '');
    }

    function buildDelta(QuillCtor, text) {
        var Delta = null;
        try {
            if (QuillCtor && typeof QuillCtor.import === 'function') {
                Delta = QuillCtor.import('delta');
            }
        } catch (e) { /* ignore */ }
        if (!Delta && window.Quill && typeof window.Quill.import === 'function') {
            try { Delta = window.Quill.import('delta'); } catch (e) { /* ignore */ }
        }
        if (!Delta) return null;
        var delta = new Delta();
        String(text).split('\n').forEach(function (line) {
            if (line) delta.insert(line);
            delta.insert('\n');
        });
        return delta;
    }

    // ★ 1.3.5：通知 Vue 同步——派发 input 事件 + blur + 等 debounce
    async function notifyVueAfterDescWrite(ql) {
        try {
            ql.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        } catch (e) { /* ignore */ }
        await sleep(80);
        try {
            // 有些 Vue 封装监听 blur 才回写，主动 blur 一下
            var ae = document.activeElement;
            if (ae === ql || (ql.contains && ql.contains(ae))) {
                ql.blur();
            }
        } catch (e) { /* ignore */ }
        // 等待 B 站封装的 debounce（通常 200~300ms）完成 v-model 回写
        await sleep(320);
    }

    async function fillDesc(text) {
        var container = findDescContainer();
        if (!container) return { ok: false, msg: '未找到简介编辑器', strategy: 'none' };
        var ql = container.querySelector('.ql-editor');
        if (!ql) return { ok: false, msg: '未找到简介编辑区', strategy: 'none' };

        var want = normalize(text);
        if (want.length > DESC_MAX_LEN) {
            want = want.slice(0, DESC_MAX_LEN);
            log('简介超 ' + DESC_MAX_LEN + ' 字上限，已截断');
        }

        var quill = findQuillInstance(container);
        log('简介 Quill 实例：', quill ? '找到' : '未找到',
            '；ql.__quill=', !!(ql && ql.__quill),
            '；ql.parentElement.__quill=', !!(ql && ql.parentElement && ql.parentElement.__quill));

        function descOk(got) { return squash(got) === squash(want); }
        function snapshot() {
            return {
                txt: descDomText(ql, quill),
                blank: ql.classList.contains('ql-blank')
            };
        }

        // ★ 1.3.5：策略 1 —— execCommand 优先。
        // 走完整的浏览器输入事件链路（input → Quill text-change → Vue v-model），
        // 从根上保证提交时读到的是这份新文本。
        try {
            var prevActive = document.activeElement;
            ql.focus();
            var sel = window.getSelection();
            var range = document.createRange();
            range.selectNodeContents(ql);
            sel.removeAllRanges();
            sel.addRange(range);
            await sleep(60);
            // 若已有内容，先清空
            if (!ql.classList.contains('ql-blank')) {
                try { document.execCommand('delete', false, null); } catch (e) { /* ignore */ }
                await sleep(80);
            }
            // 重新 select all 确保插入点正确
            var range2 = document.createRange();
            range2.selectNodeContents(ql);
            sel.removeAllRanges();
            sel.addRange(range2);
            var inserted = document.execCommand('insertText', false, want);
            await notifyVueAfterDescWrite(ql);
            // 归还焦点
            if (prevActive && prevActive !== ql && prevActive !== document.body &&
                typeof prevActive.focus === 'function') {
                try { prevActive.focus(); } catch (e) { /* ignore */ }
            }
            var s1 = snapshot();
            if (inserted && !s1.blank && descOk(s1.txt)) {
                log('简介填充（execCommand）成功');
                return { ok: true, msg: '简介已填充', strategy: 'execCommand' };
            }
            log('execCommand 回读不一致：inserted=', inserted, 'blank=', s1.blank,
                'txt=', JSON.stringify(s1.txt));
        } catch (e) {
            log('execCommand 失败：', e);
        }

        // 策略 2：Quill setContents(Delta, 'user')（模型写入，但需额外事件让 Vue 同步）
        if (quill && typeof quill.setContents === 'function') {
            try {
                var Delta = buildDelta(quill.constructor, want);
                if (Delta) {
                    quill.setContents(Delta, 'user');
                } else if (typeof quill.setText === 'function') {
                    quill.setText(want, 'user');
                }
                await notifyVueAfterDescWrite(ql);
                var s2 = snapshot();
                if (!s2.blank && descOk(s2.txt)) {
                    log('简介填充（Quill setContents）成功');
                    return { ok: true, msg: '简介已填充', strategy: 'quill-setContents' };
                }
                log('Quill setContents 回读不一致：blank=', s2.blank, 'txt=', JSON.stringify(s2.txt));
            } catch (e) {
                log('Quill setContents 失败：', e);
            }
        }

        // 策略 3：Quill setText
        if (quill && typeof quill.setText === 'function') {
            try {
                quill.setText(want, 'user');
                await notifyVueAfterDescWrite(ql);
                var s3 = snapshot();
                if (!s3.blank && descOk(s3.txt)) {
                    log('简介填充（Quill setText）成功');
                    return { ok: true, msg: '简介已填充', strategy: 'quill-setText' };
                }
                log('Quill setText 回读不一致：blank=', s3.blank, 'txt=', JSON.stringify(s3.txt));
            } catch (e) {
                log('Quill setText 失败：', e);
            }
        }

        // 策略 4：直接写 DOM（最兜底，可能不回写模型）
        try {
            var html = String(want).split('\n').map(function (line) {
                return '<p>' + (line ? line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : '<br>') + '</p>';
            }).join('');
            ql.innerHTML = html;
            ql.classList.remove('ql-blank');
            await notifyVueAfterDescWrite(ql);
            var s4 = snapshot();
            var ok4 = !s4.blank && descOk(s4.txt);
            log(ok4 ? '简介填充（innerHTML）成功' : '简介 innerHTML 后仍不一致', JSON.stringify(s4.txt));
            return {
                ok: ok4,
                msg: ok4 ? '简介已填充（DOM 方式，请核对）' : '简介填充可能不完整，请手动核对',
                strategy: 'innerHTML'
            };
        } catch (e) {
            log('innerHTML 失败：', e);
            return { ok: false, msg: '简介填充失败: ' + e.message, strategy: 'fail' };
        }
    }

    // ---------------- 标签 ----------------
    function arrayAsNames(arr) {
        return arr.map(function (it) {
            if (typeof it === 'string') return it.trim();
            if (it && typeof it === 'object') {
                return String(it.name || it.tag_name || it.tagName || it.tag || it.label ||
                    it.labelName || it.value || it.text || '').trim();
            }
            return '';
        });
    }

    function collectVueChain(el) {
        var vms = [];
        var node = el;
        while (node) {
            if (node.__vue__ && vms.indexOf(node.__vue__) < 0) vms.push(node.__vue__);
            node = node.parentElement;
        }
        return vms;
    }

    // 收集输入框 + 标签容器 + chip 自身的组件链，再带上各自的子组件——
    // 真正驱动 chip 渲染的数组经常在子组件上，只看输入框祖先会找错（如 submitTags）
    function collectRelatedVms(input) {
        var vms = [];
        function addChain(el) {
            collectVueChain(el).forEach(function (vm) {
                if (vms.indexOf(vm) < 0) vms.push(vm);
            });
        }
        addChain(input.closest('.input-container') || input);
        var tagRoot = document.querySelector('#tag-container');
        if (tagRoot) {
            addChain(tagRoot);
            var chip = tagRoot.querySelector('.label-item-v2-container');
            if (chip) addChain(chip);
        }
        var base = vms.slice();
        base.forEach(function (vm) {
            (vm.$children || []).forEach(function (c) {
                if (vms.indexOf(c) < 0) vms.push(c);
                (c.$children || []).forEach(function (c2) {
                    if (vms.indexOf(c2) < 0) vms.push(c2);
                });
            });
        });
        return vms;
    }

    function nameKeyOf(tpl) {
        var k = null;
        ['name', 'tag_name', 'tagName', 'tag', 'label', 'labelName', 'value', 'text'].forEach(function (key) {
            if (!k && tpl && typeof tpl[key] === 'string') k = key;
        });
        return k || 'name';
    }

    // 收集全部候选数组（而非第一个匹配项），附带模板/字段名，供逐个探测
    function collectTagArrayCandidates(vms, chipNames) {
        var out = [];
        var seen = [];

        function consider(container, depth, vmIndex) {
            if (!container || depth > 3) return;
            for (var key in container) {
                if (!Object.prototype.hasOwnProperty.call(container, key)) continue;
                var val = container[key];
                if (Array.isArray(val)) {
                    if (seen.indexOf(val) >= 0) continue;
                    var names = arrayAsNames(val);
                    var matched;
                    if (chipNames.length > 0) {
                        matched = chipNames.every(function (n) { return names.indexOf(n) >= 0; });
                    } else {
                        matched = /tag|label/i.test(key);
                    }
                    if (!matched) continue;
                    seen.push(val);
                    var tpl = (val.length && typeof val[0] === 'object' && val[0]) ? val[0] : null;
                    out.push({
                        obj: container,
                        key: key,
                        kind: tpl ? 'objects' : 'strings',
                        tpl: tpl,
                        nameKey: tpl ? nameKeyOf(tpl) : null,
                        vmIndex: vmIndex
                    });
                } else if (val && typeof val === 'object' && !val._isVue && !val.$el &&
                    typeof val.nodeType !== 'number' && !Array.isArray(val)) {
                    consider(val, depth + 1, vmIndex);
                }
            }
        }

        for (var i = 0; i < vms.length; i++) {
            if (vms[i].$data) consider(vms[i].$data, 0, i);
            if (vms[i]._props) consider(vms[i]._props, 0, i);
        }
        // 越靠近输入框的组件越优先；字段名像标签列表的优先
        out.sort(function (a, b) {
            var sa = (/tag|label/i.test(a.key) ? 0 : 1) * 100 + a.vmIndex;
            var sb = (/tag|label/i.test(b.key) ? 0 : 1) * 100 + b.vmIndex;
            return sa - sb;
        });
        return out;
    }

    function findTagAddMethod(vms) {
        var explicit = ['addTag', 'createTag', 'handleAddTag', 'onAddTag', 'appendTag', 'submitTag', 'confirmTag'];
        // 运行时方法名可能被改写：再按「add/create 类动词 + tag/label 名词」模式扫 $options.methods
        var ADD_VERB = /add|create|insert|append|push|confirm|apply|save/i;
        var TAG_NOUN = /tag|label/i;
        var BAD = /remove|delete|del|clear|reset|upload|submit(?!Tag)/i;
        var out = [];
        vms.forEach(function (vm) {
            var seen = {};
            var methods = (vm.$options && vm.$options.methods) || {};
            Object.keys(methods).forEach(function (n) {
                if (seen[n]) return;
                seen[n] = true;
                var fn = vm[n];
                if (typeof fn !== 'function' || fn.length < 1) return;
                var hit = explicit.indexOf(n) >= 0 ||
                    ((ADD_VERB.test(n) && TAG_NOUN.test(n)) && !BAD.test(n));
                if (hit) out.push({ vm: vm, fnName: n });
            });
        });
        return out;
    }

    // 删除类组件方法（remove/delete/del/close 动词 + tag/label 名词），清空时优先走后台
    function findTagRemoveMethod(vms) {
        var explicit = ['removeTag', 'deleteTag', 'delTag', 'removeLabel', 'deleteLabel', 'delLabel',
            'closeTag', 'handleRemoveTag', 'handleDeleteTag', 'onRemoveTag', 'onDeleteTag'];
        var DEL_VERB = /remove|delete|del|close/i;
        var TAG_NOUN = /tag|label/i;
        var BAD = /add|create|insert|append|push/i;
        var out = [];
        vms.forEach(function (vm) {
            var methods = (vm.$options && vm.$options.methods) || {};
            Object.keys(methods).forEach(function (n) {
                var fn = vm[n];
                if (typeof fn !== 'function' || fn.length < 1) return;
                var hit = explicit.indexOf(n) >= 0 || (DEL_VERB.test(n) && TAG_NOUN.test(n) && !BAD.test(n));
                if (hit) out.push({ vm: vm, fnName: n });
            });
        });
        return out;
    }

    // 关闭按钮多选择器兜底（chip 结构变了也能找到 ×）
    function pickCloseBtn(chip) {
        return chip.querySelector('svg.close') ||
            chip.querySelector('svg[class*="close"]') ||
            (function () {
                var use = chip.querySelector('use');
                return use ? (use.closest('svg') || use.parentElement) : null;
            })() ||
            chip.querySelector('[class*="close"]');
    }

    // 误伤还原：把被误删的标签按名写回模型（哪个数组能渲染就写哪个）
    async function restoreNames(names, candidates) {
        for (var i = 0; i < names.length; i++) {
            var restored = false;
            for (var c = 0; c < candidates.length && !restored; c++) {
                try {
                    var arr = candidates[c].obj[candidates[c].key];
                    if (!Array.isArray(arr)) continue;
                    arr.push(makeTagItem(candidates[c], names[i]));
                    await sleep(240);
                    if (getExistingTagNames().indexOf(names[i]) >= 0) {
                        restored = true;
                        log('误伤标签已还原：', names[i]);
                    } else {
                        arr.pop();
                    }
                } catch (e) {
                    log('还原标签异常：', e);
                }
            }
            if (!restored) log('误伤标签还原失败（需手动加回）：', names[i]);
        }
    }

    // 组件方法删标签：只用「名字 / 模型对象」入参（索引入参误伤风险大，不用）；
    // 严格校验目标消失且无误伤才算成功；一旦误伤立即还原并放弃该通道
    async function removeTagViaMethods(cands, name, candidates) {
        for (var i = 0; i < cands.length; i++) {
            var cand = cands[i];
            var args = [name];
            for (var c = 0; c < candidates.length; c++) {
                var arr = candidates[c].obj[candidates[c].key];
                if (!Array.isArray(arr)) continue;
                for (var j = 0; j < arr.length; j++) {
                    if (arrayAsNames([arr[j]])[0] === name && arr[j] && typeof arr[j] === 'object') {
                        args.push(arr[j]);
                        break;
                    }
                }
            }
            for (var a = 0; a < args.length; a++) {
                if (getExistingTagNames().indexOf(name) < 0) return true;
                var pre = getExistingTagNames();
                try {
                    var r = cand.vm[cand.fnName](args[a]);
                    if (r && typeof r.then === 'function') {
                        try { await r; } catch (e) { log('组件删除方法异步异常：', e); }
                    }
                } catch (e) {
                    log('组件删除方法', cand.fnName, '调用异常：', e);
                    break;
                }
                await sleep(220);
                var post = getExistingTagNames();
                if (post.indexOf(name) < 0) {
                    var lost = pre.filter(function (n) { return n !== name && post.indexOf(n) < 0; });
                    if (!lost.length) {
                        log('通过组件方法', cand.fnName, '删除标签：', name);
                        return true;
                    }
                    log('组件删除方法', cand.fnName, '误伤标签：', lost, '，尝试还原后放弃该通道');
                    await restoreNames(lost, candidates);
                    return false;
                }
            }
        }
        return false;
    }

    var TAG_NAME_KEYS = ['name', 'tag_name', 'tagName', 'tag', 'label', 'labelName', 'value', 'text'];
    var TAG_ID_KEYS = ['id', 'tag_id', 'tagId', 'tid'];

    var _tmpTagIdSeq = 0;
    function nextTempTagId(asNumber) {
        _tmpTagIdSeq += 1;
        if (asNumber) return -_tmpTagIdSeq;
        return 'tmp_' + Date.now().toString(36) + '_' + _tmpTagIdSeq;
    }

    function makeTagItem(ref, name) {
        if (ref.kind !== 'objects') return name;
        var tpl = ref.tpl || {};
        var item = {};
        // 复制模板字段结构（渲染可能依赖），但 id 类字段分配唯一临时值，避免 id 冲突；
        // 计数类字段清零，避免和旧 tag 串号。
        for (var k in tpl) {
            if (!Object.prototype.hasOwnProperty.call(tpl, k)) continue;
            var v = tpl[k];
            if (/id$/i.test(k)) {
                item[k] = nextTempTagId(typeof v === 'number');
            } else if (k === 'count' || k === 'is_atten') {
                item[k] = typeof v === 'string' ? '' : 0;
            } else if (v && typeof v === 'object') {
                // 嵌套对象/数组深拷贝，避免多个标签共享同一引用导致联动修改
                try { item[k] = JSON.parse(JSON.stringify(v)); }
                catch (e) { item[k] = v; }
            } else {
                item[k] = v;
            }
        }
        TAG_NAME_KEYS.forEach(function (k) { item[k] = name; });
        var hasId = Object.keys(item).some(function (k) {
            return /id$/i.test(k) && item[k] != null && item[k] !== '';
        });
        if (!hasId) {
            TAG_ID_KEYS.forEach(function (k) {
                if (!(k in item)) item[k] = nextTempTagId(true);
            });
        }
        return item;
    }

    // 探针：向候选数组写入一个名字，验证 chip 真的渲染出来；失败回滚并试下一个候选
    async function probeRef(ref, name) {
        if (ref.kind !== 'objects') return false;
        var arr = ref.obj[ref.key];
        if (!Array.isArray(arr)) return false;
        var item = makeTagItem(ref, name);
        arr.push(item);
        await sleep(TAG_STEP_MS);
        if (getExistingTagNames().indexOf(name) >= 0) return true;
        var idx = arr.indexOf(item);
        if (idx >= 0) arr.splice(idx, 1);
        await sleep(120);
        return false;
    }

    // 一次性批量写数据模型：全部一次 push + 一次校验；未生效的逐个回滚
    async function batchAddViaModel(ref, names) {
        if (ref.kind !== 'objects') return { okNames: [], failNames: names.slice() };
        var arr = ref.obj[ref.key];
        if (!Array.isArray(arr) || !names.length) return { okNames: [], failNames: names.slice() };
        var pushed = names.map(function (n) {
            var item = makeTagItem(ref, n);
            arr.push(item);
            return { item: item, name: n };
        });
        await sleep(TAG_STEP_MS);
        var now = getExistingTagNames();
        var okNames = [];
        var failNames = [];
        pushed.forEach(function (p) {
            if (now.indexOf(p.name) >= 0) {
                okNames.push(p.name);
            } else {
                var idx = arr.indexOf(p.item);
                if (idx >= 0) arr.splice(idx, 1);
                failNames.push(p.name);
            }
        });

        // ★ 1.3.1：重复 id 自检。
        // 如果模板里的 id 字段名不在 /id$/i 覆盖范围（如 tid/seq），或模板为空导致 item 是纯字符串，
        // 批量写入后仍可能出现重复 id → 点击 × 全删。这里打告警，方便排查。
        (function () {
            var seen = {};
            var dup = [];
            pushed.forEach(function (p) {
                if (!p.item || typeof p.item !== 'object') return;
                for (var k in p.item) {
                    if (!Object.prototype.hasOwnProperty.call(p.item, k)) continue;
                    if (!/id$/i.test(k)) continue;
                    var val = p.item[k];
                    if (val === 0 || val === '' || val == null) continue;
                    var key = k + '=' + String(val);
                    if (seen[key]) dup.push(key);
                    else seen[key] = true;
                }
            });
            if (dup.length) log('警告：批量写入后存在重复 id，点击 × 可能误伤多个标签：', dup);
        })();

        log('模型批量写入：成功', okNames, '回滚', failNames);
        return { okNames: okNames, failNames: failNames };
    }

    // 组件方法：先用一个名字探测出可用方法，再一次性连发剩余
    async function probeAddViaMethod(cands, name) {
        for (var i = 0; i < cands.length; i++) {
            try {
                var ret = cands[i].vm[cands[i].fnName](name);
                if (ret && typeof ret.then === 'function') await ret; // 方法可能是 async，rejection 也要收
                if (ret && typeof ret.then === 'function') await ret;
            } catch (e) {
                log('组件方法', cands[i].fnName, '调用异常：', e && e.message ? e.message : e);
                continue;
            }
            await sleep(TAG_STEP_MS);
            if (getExistingTagNames().indexOf(name) >= 0) {
                log('组件方法', cands[i].fnName, '可用，其余标签将一次性连发');
                return cands[i];
            }
        }
        return null;
    }

    async function bulkAddViaMethod(cand, names) {
        var thrown = [];
        var sent = [];
        for (var i = 0; i < names.length; i++) {
            try {
                var ret = cand.vm[cand.fnName](names[i]);
                if (ret && typeof ret.then === 'function') await ret;
                sent.push(names[i]);
            } catch (e) {
                log('组件方法批量写入异常：', e && e.message ? e.message : e);
                thrown.push(names[i]);
            }
        }
        await sleep(TAG_STEP_MS);
        var now = getExistingTagNames();
        var okNames = sent.filter(function (n) { return now.indexOf(n) >= 0; });
        var failNames = thrown.concat(sent.filter(function (n) { return now.indexOf(n) < 0; }));
        log('方法批量写入：成功', okNames, '失败', failNames);
        return { okNames: okNames, failNames: failNames };
    }

    // 兜底：模拟输入（唯一会碰可见输入框的路径，等用户停手并保留其草稿）
    async function addTagViaKeyboard(input, name) {
        if (!(await waitUserIdle('标签填充'))) return false;
        var foreign = input.value && input.value !== name ? input.value : '';
        setNativeValue(input, name);
        fireInput(input);
        await sleep(80);
        fireEnter(input);
        await sleep(TAG_STEP_MS);
        if (foreign && (input.value === '' || input.value === name)) {
            setNativeValue(input, foreign);
            fireInput(input);
            log('已保留你输入中的标签文本：', foreign);
        }
        return getExistingTagNames().indexOf(name) >= 0;
    }

    // 清空旧标签：模型删除 → 组件删除方法 → 点击关闭按钮，逐级降级、逐级容错；
    // 返回 { ok, ref, removed, remaining }，ref 为已验证的真实数组（后续写入可复用）
    async function clearTags(candidates, vms) {
        var before = getExistingTagNames();
        if (!before.length) return { ok: true, ref: null, removed: [], remaining: [] };
        var modelRef = null;

        // ---- 通道 1：数据模型删除（按名逐项删，不整段 splice 误伤非 chip 项）----
        for (var i = 0; i < candidates.length; i++) {
            if (stopRequested || !getExistingTagNames().length) break;
            var ref = candidates[i];
            var arr = ref.obj[ref.key];
            if (!Array.isArray(arr) || !arr.length) continue;
            var snapshot = arr.slice();
            var hitNames = {};
            getExistingTagNames().forEach(function (n) { hitNames[n] = true; });
            var preCount = getExistingTagNames().length;
            var touched = false;
            for (var j = arr.length - 1; j >= 0; j--) {
                var nm = arrayAsNames([arr[j]])[0];
                if (nm && hitNames[nm]) { arr.splice(j, 1); touched = true; }
            }
            if (!touched) continue;
            await sleep(300);
            if (getExistingTagNames().length < preCount) {
                if (!modelRef) modelRef = ref;
                log('模型删除生效于：', ref.key, '剩余：', getExistingTagNames());
            } else {
                // 未生效：只补回缺失项，防止重复插入
                snapshot.forEach(function (it) {
                    if (arr.indexOf(it) < 0 &&
                        arrayAsNames([it]).every(function (n) { return !n || getExistingTagNames().indexOf(n) < 0; })) {
                        arr.push(it);
                    }
                });
                log('模型删除未生效（', ref.key, '），已还原');
            }
        }

        // ---- 通道 2：组件删除方法（名字/对象入参，严格校验防误伤）----
        var methodCands = findTagRemoveMethod(vms);
        if (methodCands.length && !stopRequested) {
            var namesNow = getExistingTagNames().slice();
            for (var mi = 0; mi < namesNow.length; mi++) {
                if (stopRequested) break;
                if (getExistingTagNames().indexOf(namesNow[mi]) < 0) continue;
                await removeTagViaMethods(methodCands, namesNow[mi], candidates);
            }
        }

        // ---- 通道 3：点击关闭按钮（多选择器 + 进度检测，卡住的跳过，不重复点同一个）----
        var stuck = {};
        for (var guard = 0; guard < 40; guard++) {
            if (stopRequested) break;
            if (!getExistingTagNames().length) break;
            if (!(await waitUserIdle('标签清空'))) break;
            var container = document.querySelector('#tag-container');
            var chips = container
                ? Array.prototype.slice.call(container.querySelectorAll('.label-item-v2-container'))
                : [];
            if (!chips.length) break;
            var target = null;
            for (var ci = 0; ci < chips.length; ci++) {
                var nmm = ((chips[ci].querySelector('.label-item-v2-content') || {}).textContent || '').trim() || ('#' + ci);
                if (!stuck[nmm]) { target = { el: chips[ci], name: nmm }; break; }
            }
            if (!target) {
                log('剩余标签均无法关闭，停止清空：', getExistingTagNames());
                break;
            }
            var closeBtn = pickCloseBtn(target.el);
            if (!closeBtn) { stuck[target.name] = true; continue; }
            var cntBefore = getExistingTagNames().length;
            fireClick(closeBtn);
            await sleep(220);
            if (getExistingTagNames().length < cntBefore) continue; // 有进展
            if (getExistingTagNames().length < cntBefore) continue;
            stuck[target.name] = true;
            log('点击关闭未生效，跳过：', target.name);
        }

        var remaining = getExistingTagNames();
        var removed = before.filter(function (n) { return remaining.indexOf(n) < 0; });
        log('清空结果：删除=', removed, '剩余=', remaining);
        return { ok: remaining.length === 0, ref: modelRef, removed: removed, remaining: remaining };
    }

    async function fillTags(tags, clearFirst) {
        var input = findTagInput();
        if (!input) return { ok: false, msg: '未找到标签输入框', added: [], skipped: [] };

        // 收集全部候选数组 + 组件方法；真数组靠「探针写入→chip 是否渲染」验证，不靠名字猜
        var vms = collectRelatedVms(input);
        var chipNames = getExistingTagNames();
        var candidates = collectTagArrayCandidates(vms, chipNames);
        var methodCands = findTagAddMethod(vms);
        log('标签写入通道：候选数组', candidates.map(function (c) { return c.key + '(' + c.kind + ')'; }),
            '候选方法', methodCands.map(function (c) { return c.fnName; }),
            '；已有标签：', chipNames);

        // 清空失败不阻断后续填充；清空生效的那个数组就是真数组，直接复用
        var activeRef = null;
        var clearResult = null;
        if (clearFirst) {
            try {
                clearResult = await clearTags(candidates, vms);
                activeRef = clearResult.ref || null;
                if (clearResult.ok) {
                    log('旧标签已全部清除');
                } else if (clearResult.remaining.length) {
                    log('旧标签未能清除，剩余：', clearResult.remaining, '——继续填充新标签');
                }
            } catch (e) {
                log('清空已有标签异常（继续填充）：', e);
            }
        }
        if (stopRequested) {
            var unrun = tags.map(function (t) { return String(t).trim().slice(0, TAG_MAX_LEN); })
                .filter(Boolean)
                .map(function (n) { return n + '（未执行）'; });
            return {
                ok: false,
                added: [],
                skipped: unrun,
                msg: '已停止填充' + (clearFirst ? '（旧标签清空中止）' : '')
            };
        }

        // ---- 批量规划：去重 / 截断 / 上限，算出一次性要添加的名单 ----
        var existing = {};
        getExistingTagNames().forEach(function (n) { existing[n] = true; });
        var added = [];
        var skipped = [];
        var toAdd = [];
        var baseCount = getExistingTagNames().length;
        for (var i = 0; i < tags.length; i++) {
            var name = String(tags[i]).trim().slice(0, TAG_MAX_LEN);
            if (!name) continue;
            if (existing[name]) {
                skipped.push(name + '（已存在）');
                continue;
            }
            if (baseCount + toAdd.length >= TAG_LIMIT) {
                skipped.push(name + (clearFirst && clearResult && clearResult.remaining.length
                    ? '（旧标签未清除、已占名额，超出 ' + TAG_LIMIT + ' 个上限）'
                    : '（超出 ' + TAG_LIMIT + ' 个上限）'));
                continue;
            }
            if (toAdd.indexOf(name) >= 0) continue;
            existing[name] = true;
            toAdd.push(name);
        }

        var rest = toAdd.slice();

        // 通道 1：数据模型（先探针验证数组真伪，再一次性批量写入）
        if (rest.length) {
            if (!activeRef) {
                for (var ci = 0; ci < candidates.length && rest.length; ci++) {
                    if (candidates[ci].kind !== 'objects') {
                        log('候选数组', candidates[ci].key, '非对象模板（数组为空或元素是字符串），跳过模型写入');
                        continue;
                    }
                    try {
                        if (await probeRef(candidates[ci], rest[0])) {
                            activeRef = candidates[ci];
                            added.push(rest[0]);
                            log('探针命中真实数组：', candidates[ci].key, '，其余标签批量写入');
                            rest = rest.slice(1);
                            break;
                        }
                        log('候选数组未通过探针：', candidates[ci].key);
                    } catch (e) {
                        log('探针异常（', candidates[ci].key, '）：', e);
                    }
                }
            }
            if (activeRef && rest.length) {
                try {
                    var r1 = await batchAddViaModel(activeRef, rest);
                    added = added.concat(r1.okNames);
                    rest = r1.failNames;
                } catch (e) {
                    log('模型批量写入异常：', e);
                }
            }
        }

        // 通道 2：组件方法（探测一个，其余一次性连发）
        if (rest.length && methodCands.length) {
            var probe = null;
            try {
                probe = await probeAddViaMethod(methodCands, rest[0]);
            } catch (e) {
                log('组件方法探测异常：', e);
            }
            if (probe) {
                added.push(rest[0]);
                var bulk = await bulkAddViaMethod(probe, rest.slice(1));
                added = added.concat(bulk.okNames);
                rest = bulk.failNames;
            }
        }

        // 通道 3：模拟输入兜底（仅剩未成功的，逐个独立容错）
        for (var k = 0; k < rest.length; k++) {
            if (stopRequested) {
                for (var m = k; m < rest.length; m++) skipped.push(rest[m] + '（未执行）');
                break;
            }
            try {
                var ok = await addTagViaKeyboard(input, rest[k]);
                if (ok) {
                    added.push(rest[k]);
                } else if (detectTopicReject()) {
                    skipped.push(rest[k] + '（话题标签，表单不允许自定义添加）');
                } else {
                    skipped.push(rest[k] + (stopRequested ? '（已停止）' : '（未成功创建）'));
                }
            } catch (e) {
                var reason = (e && e.message) ? e.message : String(e);
                log('标签「' + rest[k] + '」填充异常，已跳过，继续后续标签：', e);
                if (reason.indexOf('话题专用') >= 0 || reason.indexOf('不允许自定义添加') >= 0) {
                    skipped.push(rest[k] + '（话题标签，表单不允许自定义添加）');
                } else {
                    skipped.push(rest[k] + '（异常:' + reason + '）');
                }
            }
        }

        var clearMsg = '';
        if (clearFirst) {
            clearMsg = (clearResult && clearResult.ok)
                ? '旧标签已清除 | '
                : '旧标签未能清除（剩余 ' + ((clearResult && clearResult.remaining.length) || getExistingTagNames().length) + ' 个） | ';
        }
        var hardFail = skipped.some(function (s) {
            return s.indexOf('未成功创建') >= 0 || s.indexOf('异常') >= 0;
        });
        log('标签结果 新增=', added, '跳过=', skipped);
        return {
            ok: !hardFail && !(clearFirst && (!clearResult || !clearResult.ok)),
            added: added,
            skipped: skipped,
            msg: clearMsg + '标签: +' + added.length + ' / 跳过 ' + skipped.length
        };
    }

    // ---------------- 分区（1.3.2：兼容新版 .drop-list-v2 类名） ----------------
    var PARTITION_FIRST = '音乐';

    function textOf(el) {
        return el ? (el.textContent || '').replace(/\s/g, '') : '';
    }

    function isElVisible(el) {
        if (!el) return false;
        if (el.getClientRects().length === 0) return false;
        var st = null;
        try { st = window.getComputedStyle(el); } catch (e) { /* ignore */ }
        if (st && (st.visibility === 'hidden' || st.display === 'none')) return false;
        return true;
    }

    // 新版：.selector-container 里带 .select-controller + 下拉项；
    // 兜底：老逻辑 .form-item 里标题为「分区」
    function findPartitionController() {
        // 1) 老逻辑：.form-item + 标题「分区」
        var items = Array.prototype.slice.call(document.querySelectorAll('.form-item'));
        for (var i = 0; i < items.length; i++) {
            var h = items[i].querySelector('.section-title-content-main');
            if (!h || h.textContent.replace(/\s/g, '') !== '分区') continue;
            var ctrl = items[i].querySelector('.select-controller');
            if (ctrl) return ctrl;
        }
        // 2) 兜底：.selector-container 的下拉里含「音乐」项的
        var containers = Array.prototype.slice.call(document.querySelectorAll('.selector-container'));
        for (var j = 0; j < containers.length; j++) {
            var hasMusic = containers[j].querySelector(
                '.drop-list-v2-item[title="音乐"], .drop-f-item[title="音乐"]'
            );
            if (hasMusic) {
                var ctrl2 = containers[j].querySelector('.select-controller');
                if (ctrl2) return ctrl2;
            }
        }
        return null;
    }

    function partitionDisplay(ctrl) {
        var el = ctrl && ctrl.querySelector('.select-item-cont');
        return el ? (el.textContent || '').trim() : '';
    }

    // 可见的下拉面板：新版 .drop-list-v2-container 优先，旧版 .drop-container 兜底
    function visibleDropPanel() {
        var sels = ['.drop-list-v2-container', '.drop-container'];
        var all = [];
        for (var s = 0; s < sels.length; s++) {
            var list = document.querySelectorAll(sels[s]);
            for (var i = 0; i < list.length; i++) all.push(list[i]);
        }
        for (var j = 0; j < all.length; j++) {
            if (isElVisible(all[j])) return all[j];
        }
        return null;
    }

    // 取一项的主文本：新版 .item-cont-main，旧版 .f-item-content / .item-main
    function pickItemText(el) {
        var inner = el.querySelector('.item-cont-main') ||
            el.querySelector('.f-item-content') ||
            el.querySelector('.item-main');
        return textOf(inner || el);
    }

    // 取一项的定位名：优先 title 属性（新版 .drop-list-v2-item 自带 title），
    // 没有则退回主文本
    function pickItemKey(el) {
        var t = el && el.getAttribute && el.getAttribute('title');
        if (t) return t.replace(/\s/g, '');
        return pickItemText(el);
    }

    function isItemSelected(el) {
        return el.classList.contains('drop-list-v2-item-selected') ||
            el.classList.contains('drop-f-item-selected') ||
            el.classList.contains('drop-t-item-selected');
    }

    // 点击最内层子元素，事件冒泡到项本身，兼容处理器挂在内层或外层的写法；
    // 支持逗号分隔多个选择器
    function fireClickDeep(item, selCsv) {
        var sels = String(selCsv || '').split(',');
        for (var i = 0; i < sels.length; i++) {
            var s = sels[i].trim();
            if (!s) continue;
            var inner = item.querySelector(s);
            if (inner) { fireClick(inner); return; }
        }
        fireClick(item);
    }

    function fireHover(el) {
        ['mouseenter', 'mouseover', 'mousemove'].forEach(function (t) {
            el.dispatchEvent(new MouseEvent(t, { bubbles: t !== 'mouseenter', cancelable: true, view: window }));
        });
    }

    function closeDrop() {
        try {
            document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        } catch (e) { /* ignore */ }
    }

    // 分区→音乐：点开下拉 → 一级「音乐」→ 二级 subName，回读显示文字校验
    async function setPartition(subName) {
        var ctrl = findPartitionController();
        if (!ctrl) return { ok: false, msg: '分区: 未找到选择器' };
        var cur = partitionDisplay(ctrl);
        if (cur === subName) {
            log('分区已是目标：', subName);
            return { ok: true, msg: '分区: ' + cur + '（已是）' };
        }

        // ★ 只在面板不可见时才点击 controller，避免把已打开的面板关掉
        var panel = visibleDropPanel();
        if (!panel) {
            fireClick(ctrl);
            await sleep(350);
            panel = visibleDropPanel();
        }
        if (!panel) {
            closeDrop();
            return { ok: false, msg: '分区: 下拉面板未打开' };
        }

        function dumpPanelItems(p) {
            return Array.prototype.slice.call(
                p.querySelectorAll('.drop-list-v2-item, .drop-f-item, .drop-t-item')
            ).map(pickItemKey);
        }

        // 在指定面板里按 key 找到并点击一项
        async function clickItemByName(p, name, waitMs) {
            var items = Array.prototype.slice.call(
                p.querySelectorAll('.drop-list-v2-item, .drop-f-item, .drop-t-item')
            );
            var hit = null;
            for (var i = 0; i < items.length; i++) {
                if (pickItemKey(items[i]) === name) { hit = items[i]; break; }
            }
            if (!hit) return false;
            if (!isItemSelected(hit)) fireHover(hit);
            fireClickDeep(hit, '.item-cont-main, .f-item-content, .item-main');
            if (waitMs) await sleep(waitMs);
            return true;
        }

        // ---- 一级分区 ----
        var firstOk = await clickItemByName(panel, PARTITION_FIRST, 500);
        if (!firstOk) {
            log('一级分区「' + PARTITION_FIRST + '」未找到，现有：', dumpPanelItems(panel));
            closeDrop();
            return { ok: false, msg: '分区: 找不到「' + PARTITION_FIRST + '」' };
        }

        // 点击一级后，面板内容可能被替换（展开二级）：重新取面板
        panel = visibleDropPanel() || panel;

        // ---- 二级分区：等它出现，最多等 1 秒 ----
        var hasSub = false;
        for (var w = 0; w < 5; w++) {
            var namesNow = dumpPanelItems(panel);
            if (namesNow.indexOf(subName) >= 0) { hasSub = true; break; }
            await sleep(200);
        }

        if (hasSub) {
            await clickItemByName(panel, subName, 420);
        } else {
            // 没找到二级：可能是新版单层扁平结构（点了"音乐"就算设完），
            // 也可能二级面板尚未展开；具体以回读显示为准
            log('未找到二级分区「' + subName + '」，面板现有：', dumpPanelItems(panel));
        }

        var now = partitionDisplay(ctrl);
        if (now.indexOf(subName) >= 0) {
            log('分区已设为：', now);
            return { ok: true, msg: '分区: ' + now };
        }
        if (now.indexOf(PARTITION_FIRST) >= 0) {
            log('分区已切到音乐区（显示：' + now + '），二级未确认');
            return { ok: true, msg: '分区: ' + now + '（二级未确认）' };
        }
        closeDrop();
        return { ok: false, msg: '分区: 设置后显示仍为「' + now + '」' };
    }

    // ---------------- 表单等待 ----------------
    function waitForForm() {
        return new Promise(function (resolve) {
            if (findTitleInput()) return resolve(true);
            var t0 = Date.now();
            var timer = setInterval(function () {
                if (stopRequested) {
                    clearInterval(timer);
                    resolve(false);
                } else if (findTitleInput()) {
                    clearInterval(timer);
                    resolve(true);
                } else if (Date.now() - t0 > FORM_WAIT_MS) {
                    clearInterval(timer);
                    resolve(false);
                }
            }, 500);
        });
    }

    // ---------------- 面板 UI ----------------
    var PANEL_ID = 'bili-upload-autofill-panel';

    function setStatus(msg, kind) {
        var el = document.getElementById(PANEL_ID + '-status');
        if (!el) return;
        el.textContent = msg;
        el.style.color = kind === 'error' ? '#d33' : (kind === 'ok' ? '#00a1d6' : '#555');
        log(msg);
    }

    function buildPanel() {
        var old = document.getElementById(PANEL_ID);
        if (old) old.remove();
        var oldMini = document.getElementById(PANEL_ID + '-mini');
        if (oldMini) oldMini.remove();

        // ★ 1.3.1：折叠后用于恢复的小悬浮球，默认隐藏；面板关闭时显示
        var mini = document.createElement('div');
        mini.id = PANEL_ID + '-mini';
        mini.textContent = '填充';
        mini.title = '投稿自动填充（点击展开面板，Alt+Shift+B 切换）';
        mini.style.cssText = [
            'position:fixed',
            'bottom:24px',
            'right:16px',
            'z-index:2147483647',
            'width:46px',
            'height:46px',
            'border-radius:50%',
            'background:#00a1d6',
            'color:#fff',
            'display:none',
            'align-items:center',
            'justify-content:center',
            'cursor:pointer',
            'font:12px/1.2 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif',
            'box-shadow:0 2px 8px rgba(0,0,0,.25)',
            'user-select:none',
            'text-align:center'
        ].join(';');
        mini.addEventListener('click', function () {
            var p = document.getElementById(PANEL_ID);
            var m = document.getElementById(PANEL_ID + '-mini');
            if (p) p.style.display = '';
            if (m) m.style.display = 'none';
        });
        document.body.appendChild(mini);

        var panel = document.createElement('div');
        panel.id = PANEL_ID;
        panel.style.cssText = [
            'position:fixed',
            'top:88px',
            'right:16px',
            'z-index:2147483647',
            'width:272px',
            'background:#fff',
            'border:1px solid #e3e5e7',
            'border-radius:8px',
            'box-shadow:0 4px 16px rgba(0,0,0,.12)',
            'padding:12px 14px',
            'font:13px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif',
            'color:#18191c'
        ].join(';');

        panel.innerHTML =
            '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
            '  <b style="font-size:14px">投稿自动填充</b>' +
            '  <span id="' + PANEL_ID + '-close" title="隐藏面板（右下角悬浮球可恢复，Alt+Shift+B 快捷切换）" ' +
            '        style="cursor:pointer;color:#999;font-size:16px;line-height:1">&times;</span>' +
            '</div>' +
            '<input id="' + PANEL_ID + '-bv" type="text" placeholder="BV号或视频链接，如 BV1nV4x6CEt4" ' +
            '  style="width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #dcdfe6;border-radius:6px;outline:none">' +
            '<label style="display:flex;align-items:center;gap:6px;margin:8px 0;cursor:pointer;user-select:none">' +
            '  <input id="' + PANEL_ID + '-clear" type="checkbox" checked> 先清空已有标签（取消勾选则只补全、不覆盖）' +
            '</label>' +
            '<label style="display:flex;align-items:center;gap:6px;margin:8px 0">' +
            '  <span style="white-space:nowrap;color:#61666d">分区</span>' +
            '  <select id="' + PANEL_ID + '-partition" style="flex:1;min-width:0;padding:4px 6px;border:1px solid #dcdfe6;border-radius:6px;background:#fff;font-size:13px">' +
            '    <option value="音乐综合">音乐 · 音乐综合</option>' +
            '    <option value="原创音乐">音乐 · 原创音乐</option>' +
            '    <option value="翻唱">音乐 · 翻唱</option>' +
            '    <option value="VOCALOID·UTAU">音乐 · VOCALOID·UTAU</option>' +
            '    <option value="演奏">音乐 · 演奏</option>' +
            '    <option value="MV">音乐 · MV</option>' +
            '    <option value="音乐现场">音乐 · 音乐现场</option>' +
            '    <option value="">不修改分区</option>' +
            '  </select>' +
            '</label>' +
            '<button id="' + PANEL_ID + '-run" ' +
            '  style="width:100%;padding:8px 0;border:0;border-radius:6px;background:#00a1d6;color:#fff;cursor:pointer;font-size:14px">' +
            '  填充标题 / 简介 / 标签 / 分区' +
            '</button>' +
            '<div id="' + PANEL_ID + '-status" style="margin-top:8px;min-height:38px;word-break:break-all;color:#555">' +
            '  输入 BV 号后点击填充' +
            '</div>';

        document.body.appendChild(panel);

        // ★ 1.3.1：× 不再是销毁，而是隐藏 + 显示悬浮球
        panel.querySelector('#' + PANEL_ID + '-close').addEventListener('click', function () {
            var p = document.getElementById(PANEL_ID);
            var m = document.getElementById(PANEL_ID + '-mini');
            if (p) p.style.display = 'none';
            if (m) m.style.display = 'flex';
        });
        panel.querySelector('#' + PANEL_ID + '-run').addEventListener('click', function () {
            run();
        });
        panel.querySelector('#' + PANEL_ID + '-bv').addEventListener('keydown', function (e) {
            if (e.key === 'Enter') run();
        });
        return panel;
    }

    // ---------------- 主流程 ----------------
    var running = false;

    function setRunButton(isRunning) {
        var btn = document.getElementById(PANEL_ID + '-run');
        if (!btn) return;
        btn.textContent = isRunning ? '停止填充' : '填充标题 / 简介 / 标签 / 分区';
        btn.style.background = isRunning ? '#d33' : '#00a1d6';
    }

    function run() {
        if (running) {
            stopRequested = true;
            setStatus('正在停止…（完成当前步骤后停下）', 'info');
            return;
        }
        var panel = document.getElementById(PANEL_ID);
        if (!panel) return;
        var raw = panel.querySelector('#' + PANEL_ID + '-bv').value;
        var clearFirst = panel.querySelector('#' + PANEL_ID + '-clear').checked;
        var partitionName = panel.querySelector('#' + PANEL_ID + '-partition').value;
        var bvid = parseBvid(raw);

        if (!bvid) {
            setStatus('BV 号格式不正确。请输入如 BV1nV4x6CEt4，或粘贴视频链接', 'error');
            return;
        }

        running = true;
        stopRequested = false;
        setRunButton(true);
        setStatus('正在获取 ' + bvid + ' 的标题 / 简介 / 标签…', 'info');

        (async function () {
            try {
                var meta = await fetchVideoMeta(bvid);
                log('接口返回：', {
                    title: meta.title,
                    desc: meta.desc,
                    tags: meta.tags
                });
                if (!findTitleInput()) {
                    setStatus('投稿表单尚未出现，请先选择/上传视频文件…（自动等待中）', 'info');
                    var ready = await waitForForm();
                    if (!ready) {
                        throw new Error(stopRequested ? '已停止' : '等待表单超时。请先选择/上传视频文件后再点填充');
                    }
                }
                if (stopRequested) {
                    setStatus('已停止', 'info');
                    return;
                }

                // 标题/简介/标签各自容错，任一失败不阻断其余
                var r1 = { ok: false, msg: '标题未填充' };
                var p2 = { ok: false, msg: '简介未填充' };

                if (await waitUserIdle('标题填充')) {
                    try {
                        r1 = fillTitle(meta.title);
                    } catch (e) {
                        log('标题填充异常：', e);
                        r1 = { ok: false, msg: '标题填充异常: ' + ((e && e.message) || e) };
                    }
                } else {
                    r1 = { ok: false, msg: '标题未填充（已停止）' };
                }

                if (!stopRequested && await waitUserIdle('简介填充')) {
                    try {
                        p2 = await fillDesc(meta.desc);
                    } catch (e) {
                        log('简介填充异常：', e);
                        p2 = { ok: false, msg: '简介填充异常: ' + ((e && e.message) || e) };
                    }
                } else if (stopRequested) {
                    p2 = { ok: false, msg: '简介未填充（已停止）' };
                }

                var r3;
                try {
                    r3 = await fillTags(meta.tags, clearFirst);
                } catch (e) {
                    log('标签填充整体异常：', e);
                    r3 = { ok: false, added: [], skipped: [], msg: '标签填充异常: ' + ((e && e.message) || e) };
                }

                // 分区：放最后做，下拉面板不会挡住前面步骤
                var r4 = { ok: true, msg: '' };
                if (partitionName) {
                    if (!stopRequested && await waitUserIdle('分区设置')) {
                        try {
                            r4 = await setPartition(partitionName);
                        } catch (e) {
                            log('分区设置异常：', e);
                            r4 = { ok: false, msg: '分区设置异常: ' + ((e && e.message) || e) };
                        }
                    } else {
                        r4 = { ok: false, msg: '分区未设置（已停止）' };
                    }
                }

                var lines = [];
                lines.push(r1.msg + (r1.truncated ? '（标题超 80 字已截断）' : ''));
                lines.push(p2.msg);
                lines.push(r3.msg + (r3.added && r3.added.length ? '：' + r3.added.join('、') : ''));
                if (r3.skipped && r3.skipped.length) lines.push('跳过：' + r3.skipped.join('、'));
                if (r4.msg) lines.push(r4.msg);
                var ok = r1.ok && p2.ok && r3.ok && r4.ok;
                setStatus(lines.join(' | '), ok ? 'ok' : 'error');
            } catch (e) {
                setStatus('失败：' + ((e && e.message) || e), 'error');
            } finally {
                running = false;
                stopRequested = false;
                setRunButton(false);
            }
        })();
    }

    // ---------------- 启动 ----------------
    function boot() {
        if (location.hostname.indexOf('member.bilibili.com') < 0) {
            log('当前不在 member.bilibili.com，请在创作中心投稿页使用');
            return;
        }
        buildPanel();
        trackUserActivity();
        log('面板已加载');

        // ★ 1.3.1：Alt + Shift + B 切换面板显示/隐藏；面板被外部移除时还能重建
        document.addEventListener('keydown', function (e) {
            if (!(e.altKey && e.shiftKey && (e.key === 'B' || e.key === 'b'))) return;
            var p = document.getElementById(PANEL_ID);
            var m = document.getElementById(PANEL_ID + '-mini');
            if (!p) {
                buildPanel();
                return;
            }
            if (p.style.display === 'none') {
                p.style.display = '';
                if (m) m.style.display = 'none';
            } else {
                p.style.display = 'none';
                if (m) m.style.display = 'flex';
            }
        }, true);

        // 支持 .../upload/video/frame?bv=BVxxx 自动填充
        var q = parseBvid(location.search || '');
        if (q) {
            var bvBox = document.getElementById(PANEL_ID + '-bv');
            if (bvBox) {
                bvBox.value = q;
                run();
            }
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();