// content.js — 掃描「當前開啟的那一篇貼文」：懸浮視窗優先，其次獨立貼文頁
// v2.7 修正：
//   1. 關鍵修正：回覆留言的 permalink 是 ?comment_id=頂層&reply_comment_id=自己，
//      舊版一律抓 comment_id → 回覆與頂層撞 key，整串回覆被當重複丟棄（主人回覆因此比對不到）。
//      現在優先抓 reply_comment_id，回覆才有自己的 key。
//   2. 作者改從 article 的 aria-label 解析（「X的留言」「X回覆Y的留言」），比連結文字更穩
//      （回覆的作者名不一定有連結、第一個 <a> 可能只有頭像、@提及連結會混淆作者）。
//   3. 父節點判定：同時支援「DOM 巢狀」與「攤平/兄弟」結構 —— 以 aria-label 的回覆對象
//      ＋ permalink 的 comment_id（所屬留言串）＋收集順序，把回覆掛到正確節點。
//   4. 主人偵測新增「以 X 的身分回覆」來源；回覆文字會刪除開頭的 @提及（回覆對象）。
(function () {
  if (window.__fbchLoaded) return;
  window.__fbchLoaded = true;

  const NAME_KEY = "fb_helper_owner_name";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const TIME_RE = /^(剛剛|昨天|前天|幾秒鐘?|Just now|Yesterday|\d+\s*(秒|分鐘|小時|天|週|星期|個?月|年|h|d|w|m))/i;
  const PERMALINK_RE = /(\/posts\/|permalink\.php|story\.php|\/share\/p\/|photo\.php|fbid=|\/reels?\/|\/watch\?|\/watch\/|\/videos?\/|\/photo\/)/;
  const EDITOR_SEL = 'div[role="textbox"][contenteditable], div[contenteditable="plaintext-only"][role="textbox"], textarea';

  const waitFor = async (fn, timeout) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const v = fn();
      if (v) return v;
      await sleep(250);
    }
    return null;
  };

  // 在線狀態指標等雜訊（有的作者名稱區會混入「上線狀態指標 在線上」等文字）
  function isPresenceNoise(t) {
    const s = (t || "").replace(/\s+/g, "");
    if (!s) return true;
    return /^(上線狀態指標|上線狀態)?(在線上|在线上|在綫上|線上|在線|在线|online|activenow)?$/.test(s);
  }

  function stripPresence(t) {
    return (t || "").replace(/上線狀態指標|上線狀態|在線上|在线上|在綫上|在線|在线|線上/g, "").replace(/\s+/g, " ").trim();
  }

  function cleanName(t) {
    return stripPresence(t).replace(/\s+/g, " ").trim();
  }

  function sameName(a, b) {
    const x = cleanName(a), y = cleanName(b);
    return !!x && !!y && x === y;
  }

  const AUTHOR_SKIP = /^(讚|回覆|分享|留言|更多|檢舉|查看|追蹤|已編輯|作者|版主|Share|Like|Reply|Comment|Follow|More|See more|View all|Edited)$/i;

  // ---------- 懸浮面板 ----------
  const panel = document.createElement("div");
  panel.id = "fb-helper-panel";
  panel.innerHTML = `
    <div id="fb-helper-header">
      <span>💬 FB 留言彙總助手</span>
      <span id="fb-helper-toggle" style="cursor:pointer">➖</span>
    </div>
    <div id="fb-helper-body">
      <div id="fb-helper-controls">
        <input id="fb-my-name-input" placeholder="貼文主人名稱（自動偵測，偵測不到再填）" />
        <div class="fb-helper-btn-group">
          <button id="btn-scan-comments" class="fb-helper-btn">掃描當前貼文並彙總</button>
        </div>
      </div>
      <div id="fb-helper-stats">先點開想掃描的貼文（懸浮視窗），或開啟貼文獨立頁面。</div>
    </div>`;
  document.body.appendChild(panel);

  const $ = (id) => document.getElementById(id);
  const nameInput = $("fb-my-name-input");
  const stats = $("fb-helper-stats");

  const saved = localStorage.getItem(NAME_KEY);
  if (saved) nameInput.value = saved;
  nameInput.addEventListener("change", () => localStorage.setItem(NAME_KEY, nameInput.value.trim()));

  $("fb-helper-toggle").addEventListener("click", () => {
    const b = $("fb-helper-body");
    const hidden = b.style.display === "none";
    b.style.display = hidden ? "" : "none";
    $("fb-helper-toggle").textContent = hidden ? "➖" : "➕";
  });

  // ---------- 貼文範圍偵測 ----------
  function isCommentArticle(el) {
    return /留言|評論|评论|Comment/.test(el.getAttribute("aria-label") || "");
  }

  function commentArticlesIn(root) {
    return Array.from((root || document).querySelectorAll('div[role="article"]')).filter(isCommentArticle);
  }

  function visible(el) {
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  }

  function resolveScope() {
    const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(visible);
    let best = null;
    for (const d of dialogs) {
      const n = commentArticlesIn(d).length;
      if (n > 0 && (!best || n > commentArticlesIn(best.el).length)) best = { el: d, kind: "dialog" };
    }
    if (best) return best;
    if (dialogs.length) return { el: dialogs[dialogs.length - 1], kind: "dialog" };
    if (PERMALINK_RE.test(location.href)) return { el: document, kind: "permalink" };
    return null;
  }

  function findPostPermalink(scopeEl) {
    for (const a of scopeEl.querySelectorAll("a[href]")) {
      const h = a.getAttribute("href") || "";
      if (h.includes("comment_id")) continue;
      if (PERMALINK_RE.test(h)) return a.href;
    }
    return location.href;
  }

  // ---------- aria-label 解析（作者／回覆對象） ----------
  // 「Randee Azzar的留言2天前」→ 作者 Randee Azzar
  // 「Cynthia Wu回覆Randee Azzar的留言2天前」→ 作者 Cynthia Wu、回覆對象 Randee Azzar
  function parseAriaAuthor(el) {
    const label = (el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    if (!label) return { author: "", repliedTo: "" };
    let m = label.match(/^(.+?)回覆(.+?)的留言/) ||
            label.match(/^(.+?)\s+replied to\s+(.+?)[’'′]?s?\s*comment/i);
    if (m) return { author: cleanName(m[1]), repliedTo: cleanName(m[2]) };
    m = label.match(/^(.+?)的留言/) || label.match(/^(.+?)[’'′]?s\s*comment/i);
    if (m) return { author: cleanName(m[1]), repliedTo: "" };
    return { author: "", repliedTo: "" };
  }

  // ---------- 貼文主人偵測 ----------
  function nameFromLink(a) {
    let t = (a.innerText || "").trim();
    if (!t || t.length > 60 || TIME_RE.test(t) || isPresenceNoise(t)) return "";
    if (AUTHOR_SKIP.test(t)) return "";
    t = stripPresence(t);
    if (!t) return "";
    const href = a.getAttribute("href") || "";
    if (!href) return "";
    if (/\/user\/|\/profile\.php|\/people\//.test(href)) return t;
    if (/^https?:\/\/[^\/]*facebook\.com\/(?!watch|reel|reels|videos?|photos?|share|groups|stories|story|marketplace|gaming|events|help|login|policies|friends|feed|home|notifications|search|settings|saved|pages)[^\/?]{2,}\/?(\?.*)?$/.test(href)) return t;
    return "";
  }

  // 「以 Cynthia Wu 的身分回覆」——主人按「回覆」時編輯器旁的身分標籤（使用者本人＝貼文主人）
  function ownerFromReplyingAs(scopeEl) {
    for (const el of scopeEl.querySelectorAll("[aria-label]")) {
      const label = (el.getAttribute("aria-label") || "").trim();
      let m = label.match(/^以\s*(.+?)\s*的身分回覆/) || label.match(/^回覆為\s*(.+)$/);
      if (m) return m[1].trim();
      m = label.match(/^Replying as\s+(.+)$/i);
      if (m) return m[1].trim();
    }
    return "";
  }

  function extractPostOwner(scopeEl) {
    const arts = Array.from(scopeEl.querySelectorAll('div[role="article"]'));
    const nonComment = arts.filter((a) => !isCommentArticle(a));

    for (const a of nonComment) {
      const label = (a.getAttribute("aria-label") || "").trim();
      let m = label.match(/^(?:Post|Photo|Video|Reel)\s+by[:：\s]*(.+)$/i) ||
              label.match(/^(?:帖子作者|貼文作者|作者)[:：\s]*(.+)$/);
      if (m) return m[1].trim();
      m = label.match(/^(.+?)的(?:貼文|贴文|帖子|相片|照片|影片|视频|動態|动态|直播|短片|[Rr]eel)$/);
      if (m) return m[1].trim();
    }
    const replyingAs = ownerFromReplyingAs(scopeEl);
    if (replyingAs) return replyingAs;
    for (const a of nonComment) {
      for (const link of Array.from(a.querySelectorAll("a[href]"))) {
        const n = nameFromLink(link);
        if (n) return n;
      }
    }
    const firstComment = commentArticlesIn(scopeEl)[0];
    if (firstComment) {
      for (const link of Array.from(scopeEl.querySelectorAll("a[href]"))) {
        if (firstComment.contains(link)) break;
        const n = nameFromLink(link);
        if (n) return n;
      }
    }
    return "";
  }

  // ---------- 展開留言 ----------
  const EXPAND = [
    "查看更多留言", "檢視更多留言", "查看更多", "查看全部", "查看先前", "則回覆", "則回复", "更多回覆",
    "View more comments", "More comments", "View all", "replies"
  ];

  async function expandAll(scopeEl, rounds = 8) {
    let total = 0;
    const root = scopeEl || document;
    for (let r = 0; r < rounds; r++) {
      let clicked = 0;
      const btns = root.querySelectorAll('div[role="button"], span[role="button"], [role="link"]');
      for (const b of btns) {
        const t = (b.innerText || "").trim();
        if (!t || t.length > 60) continue;
        if (/隱藏|收起|Hide|Show fewer/.test(t)) continue;
        if (EXPAND.some((k) => t.includes(k))) {
          b.click();
          clicked++; total++;
          await sleep(700);
        }
      }
      if (!clicked) break;
      await sleep(400);
    }
    return total;
  }

  // ---------- 留言解析 ----------
  function extractAuthor(el) {
    const aria = parseAriaAuthor(el);
    if (aria.author) return aria.author;
    for (const a of el.querySelectorAll("a")) {
      let t = (a.innerText || "").trim();
      if (!t) continue;
      if (TIME_RE.test(t) || isPresenceNoise(t) || AUTHOR_SKIP.test(t)) continue;
      t = stripPresence(t);
      if (t) return t;
    }
    return "未知用戶";
  }

  function extractText(el, author) {
    const parts = [];
    for (const d of el.querySelectorAll("div[dir='auto']")) {
      if (d.closest("div[role='article']") !== el) continue;
      if (d.querySelector("div[dir='auto']")) continue;
      const t = (d.innerText || "").trim();
      if (!t || TIME_RE.test(t) || isPresenceNoise(t)) continue;
      if (author && sameName(t, author)) continue;
      if (["已編輯", "Edited", "讚", "回覆", "分享", "留言"].includes(t)) continue;
      if (!parts.includes(t)) parts.push(t);
    }
    return parts.join(" ") || "[非文字留言]";
  }

  function extractTime(el) {
    for (const a of el.querySelectorAll("a")) {
      const t = (a.innerText || "").trim();
      if (t && TIME_RE.test(t)) return t;
    }
    return "";
  }

  // ---------- 留言鍵值（關鍵修正） ----------
  // 這則留言「自己」的 permalink：連結必須隸屬於本 article（避免抓到巢狀回覆的連結）
  function ownPermalink(el) {
    for (const a of el.querySelectorAll('a[href*="comment_id="]')) {
      if (a.closest('div[role="article"]') === el) return a.href;
    }
    return "";
  }

  // permalink 內含 ?comment_id=頂層留言&reply_comment_id=這則回覆
  // → 回覆的 key 用 reply_comment_id；頂層的 key 用 comment_id；所屬留言串一律用 comment_id
  function idsFromHref(href) {
    const out = { own: "", top: "" };
    const h = href || "";
    const rm = h.match(/reply_comment_id=(\d+)/);
    const cm = h.match(/[?&]comment_id=(\d+)/);
    if (rm) {
      out.own = "id:" + rm[1];
      out.top = cm ? "id:" + cm[1] : "";
    } else if (cm) {
      out.own = "id:" + cm[1];
      out.top = out.own;
    }
    return out;
  }

  function commentKey(el) {
    const ids = idsFromHref(ownPermalink(el));
    if (ids.own) return ids.own;
    return "fp:" + extractAuthor(el) + "|" + extractText(el, extractAuthor(el));
  }

  // 回覆文字常以「@回覆對象」開頭（攤平顯示用），顯示時刪掉開頭提及
  function stripLeadingMention(text, repliedTo) {
    const r = cleanName(repliedTo || "");
    if (r && text && text.startsWith(r)) {
      const rest = text.slice(r.length).replace(/^[\s:：,，]+/, "").trim();
      if (rest) return rest;
    }
    return text;
  }

  // ---------- 滾動容器 ----------
  function scrollablesIn(scopeEl) {
    const root = scopeEl === document ? document : scopeEl;
    const divs = Array.from(root.querySelectorAll("div"));
    const out = [];
    for (const el of divs) {
      if (el.clientHeight > 100 && el.scrollHeight > el.clientHeight + 50) {
        const st = getComputedStyle(el).overflowY;
        if (st === "auto" || st === "scroll") out.push(el);
      }
    }
    const doc = document.documentElement;
    if (doc.scrollHeight > window.innerHeight + 50) out.push(doc);
    return out;
  }

  // ---------- 邊滾動邊收集（記錄 DOM 巢狀關係、aria-label 回覆對象、收集順序） ----------
  let domSeq = 0;
  function snapshotComments(scopeEl, ownerName, store) {
    const articles = commentArticlesIn(scopeEl);
    const commentSet = new Set(articles);

    for (const el of articles) {
      const key = commentKey(el);
      if (store.has(key)) continue; // 已收集過（虛擬化重掛載，內容相同）
      const aria = parseAriaAuthor(el);
      const author = aria.author || extractAuthor(el);
      const href = ownPermalink(el);
      const ids = idsFromHref(href);
      // DOM 直接上層留言（若回覆在 DOM 上巢狀於頂層留言內會有值；攤平/兄弟結構則為 null）
      let parentEl = el.parentElement ? el.parentElement.closest('div[role="article"]') : null;
      if (parentEl && !commentSet.has(parentEl)) parentEl = null;
      const repliedTo = aria.repliedTo;
      const isReply = !!(repliedTo || (ids.top && ids.top !== ids.own) || parentEl);
      let text = extractText(el, author);
      text = stripLeadingMention(text, repliedTo);
      store.set(key, {
        key,
        author,
        repliedTo,
        text,
        time: extractTime(el),
        permalink: href,
        isMine: sameName(author, ownerName),
        isReply,
        topKey: ids.top || null,                 // 所屬留言串（頂層留言）的 key
        domParentKey: parentEl ? commentKey(parentEl) : null,
        domIndex: domSeq++
      });
    }
  }

  function storeSize(store) {
    return store.size;
  }

  async function autoLoadAll(scopeEl, ownerName, store, onProgress) {
    await expandAll(scopeEl, 3);
    snapshotComments(scopeEl, ownerName, store);

    let lastSize = storeSize(store);
    let stable = 0;
    for (let i = 0; i < 40; i++) {
      const containers = scrollablesIn(scopeEl);
      let moved = false;
      for (const c of containers) {
        const b = c.scrollTop;
        c.scrollTop = c.scrollHeight;
        if (Math.abs(c.scrollTop - b) > 2) moved = true;
      }
      await sleep(700);
      snapshotComments(scopeEl, ownerName, store);
      await expandAll(scopeEl, 1);
      await sleep(400);
      snapshotComments(scopeEl, ownerName, store);

      const size = storeSize(store);
      onProgress && onProgress(size);
      if (size === lastSize && !moved) {
        if (++stable >= 2) break;
      } else {
        stable = 0;
      }
      lastSize = size;
    }
  }

  // ---------- 建立留言樹 ----------
  // 父節點判定（掃描完成後一次性計算，此時資料已齊全）：
  //   1. 有 DOM 巢狀上層且作者＝回覆對象 → 直接子回覆
  //   2. 否則在同串中找「出現在它之前、作者＝回覆對象」的最後一節點（回覆的回覆被攤平時）
  //   3. 退而求其次：DOM 巢狀上層 → 所屬留言串頂層 → 上一個頂層留言
  function buildTree(store) {
    const nodes = Array.from(store.values());
    const byKey = new Map(nodes.map((n) => [n.key, n]));
    const byTop = new Map();
    for (const m of nodes) {
      const k = m.topKey || "";
      if (!byTop.has(k)) byTop.set(k, []);
      byTop.get(k).push(m);
    }
    for (const n of nodes) n.children = [];

    const pickParent = (n) => {
      if (!n.isReply) return null;
      const domP = n.domParentKey ? byKey.get(n.domParentKey) : null;
      if (domP && (!n.repliedTo || sameName(domP.author, n.repliedTo))) return domP;
      if (n.repliedTo) {
        const pool = byTop.get(n.topKey || "") || byTop.get("") || nodes;
        let best = null;
        for (const m of pool) {
          if (m === n || m.domIndex == null || n.domIndex == null || m.domIndex >= n.domIndex) continue;
          if (sameName(m.author, n.repliedTo)) best = m;
        }
        if (best) return best;
      }
      if (domP) return domP;
      const top = n.topKey ? byKey.get(n.topKey) : null;
      if (top && top !== n) return top;
      let bestTop = null;
      for (const m of nodes) {
        if (m !== n && !m.isReply && m.domIndex != null && n.domIndex != null && m.domIndex < n.domIndex) bestTop = m;
      }
      return bestTop;
    };

    const tops = [];
    for (const n of nodes) {
      const p = pickParent(n);
      if (p && p !== n) p.children.push(n);
      else tops.push(n);
    }
    const byIdx = (a, b) => (a.domIndex || 0) - (b.domIndex || 0);
    tops.sort(byIdx);
    for (const n of nodes) n.children.sort(byIdx);
    // 節點狀態：非主人節點 → 存在「主人的直接子節點」= 已回覆
    for (const n of nodes) n.replied = n.isMine ? true : n.children.some((ch) => ch.isMine);
    return { nodes, tops };
  }

  // ---------- 掃描 ----------
  async function scanPost({ silent = false } = {}) {
    const scope = resolveScope();
    if (!scope) {
      if (!silent) stats.textContent = "⚠️ 偵測不到已開啟的貼文：請先點開該貼文（懸浮視窗）或開啟它的獨立頁面，再掃描。";
      return null;
    }

    const detected = extractPostOwner(scope.el);
    const override = nameInput.value.trim();
    const ownerName = detected || override;
    if (!ownerName) {
      if (!silent) {
        stats.textContent = "⚠️ 偵測不到貼文主人名稱，請在面板輸入「貼文主人名稱」後重試。";
        nameInput.focus();
      }
      return null;
    }
    if (override) localStorage.setItem(NAME_KEY, override);

    document.querySelectorAll(".fb-unreplied-highlight").forEach((e) => e.classList.remove("fb-unreplied-highlight"));

    if (!silent) stats.textContent = `⏳ 貼文主人：${ownerName}${detected ? "（自動偵測）" : "（手動輸入）"}，正在載入全部留言…`;
    const store = new Map();
    domSeq = 0;
    await autoLoadAll(scope.el, ownerName, store, (size) => {
      if (!silent) stats.textContent = `⏳ 貼文主人：${ownerName}｜載入留言中… 已收集 ${size} 則`;
    });

    if (!store.size) {
      if (!silent) stats.textContent = "⚠️ 範圍內找不到留言（留言可能還沒載入完成或此貼文沒有留言）。";
      return null;
    }

    // ---- 建立留言樹：parentKey → children ----
    const { tops } = buildTree(store);

    const comments = [];
    let replyTotal = 0;
    let pendingNodes = 0;
    tops.forEach((top, i) => {
      const id = "fbch-t" + i;
      const replies = [];
      const walk = (node, depth) => {
        for (const ch of node.children) {
          replies.push({
            id: id + "-r" + replies.length,
            key: ch.key,
            author: ch.author,
            text: ch.text,
            time: ch.time,
            isMine: ch.isMine,
            replied: ch.replied,
            depth
          });
          walk(ch, depth + 1);
        }
      };
      walk(top, 1);

      const pendingCount = (!top.replied ? 1 : 0) + replies.filter((r) => !r.isMine && !r.replied).length;
      comments.push({
        id,
        key: top.key,
        author: top.author,
        text: top.text,
        time: top.time,
        permalink: top.permalink,
        isMine: top.isMine,
        replied: top.replied,
        pendingCount,
        replies
      });
      replyTotal += replies.length;
      pendingNodes += pendingCount;
    });

    // ---- 高亮：把「待回覆」節點（頂層或子回覆）標記 ----
    const pendingKeys = new Set();
    for (const c of comments) {
      if (!c.isMine && !c.replied) pendingKeys.add(c.key);
      for (const r of c.replies) if (!r.isMine && !r.replied) pendingKeys.add(r.key);
    }
    for (const el of commentArticlesIn(scope.el)) {
      if (pendingKeys.has(commentKey(el))) el.classList.add("fb-unreplied-highlight");
    }

    const prev = (await chrome.storage.local.get("scan")).scan || {};
    const scan = {
      postUrl: scope.kind === "dialog" ? findPostPermalink(scope.el) : location.href,
      postTitle: document.title,
      scopeKind: scope.kind,
      ownerName,
      ownerDetected: !!detected,
      tabId: prev.tabId || null,
      scannedAt: Date.now(),
      comments
    };
    await chrome.storage.local.set({ scan });

    if (!silent) {
      stats.textContent = `✅ 主人：${ownerName}｜留言 ${comments.length}・回覆 ${replyTotal}・待回覆 ${pendingNodes} 則，即將開啟彙總頁…`;
      chrome.runtime.sendMessage({ type: "OPEN_DASHBOARD" }).catch(() => {});
    }
    return scan;
  }

  $("btn-scan-comments").addEventListener("click", () => scanPost());

  // ---------- 用鍵值在 DOM 中找留言 ----------
  function findByKeyIn(scopeEl, key) {
    for (const el of commentArticlesIn(scopeEl)) {
      if (commentKey(el) === key) return el;
    }
    return null;
  }

  async function huntFor(scopeEl, key) {
    let el = findByKeyIn(scopeEl, key);
    if (el) return el;
    for (const c of scrollablesIn(scopeEl)) c.scrollTop = 0;
    if (scopeEl === document) window.scrollTo(0, 0);
    await sleep(500);
    for (let i = 0; i < 50; i++) {
      el = findByKeyIn(scopeEl, key);
      if (el) return el;
      let moved = false;
      for (const c of scrollablesIn(scopeEl)) {
        const b = c.scrollTop;
        c.scrollTop = Math.min(c.scrollHeight, c.scrollTop + Math.max(300, c.clientHeight * 0.8));
        if (Math.abs(c.scrollTop - b) > 2) moved = true;
      }
      if (scopeEl === document) {
        const b = window.scrollY;
        window.scrollBy(0, Math.max(300, window.innerHeight * 0.8));
        if (window.scrollY !== b) moved = true;
      }
      if (!moved) break;
      await sleep(450);
    }
    return findByKeyIn(scopeEl, key);
  }

  async function findRecord(id) {
    const { scan } = await chrome.storage.local.get("scan");
    if (!scan) return null;
    for (const c of scan.comments || []) {
      if (c.id === id) return { key: c.key };
      for (const r of c.replies || []) {
        if (r.id === id) return { key: r.key };
      }
    }
    return null;
  }

  // ---------- 滑鼠模擬 ----------
  function simulateHover(el) {
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, buttons: 0, clientX: r.left + r.width / 2, clientY: r.top + Math.min(r.height / 2, 30) };
    el.dispatchEvent(new MouseEvent("mouseover", opts));
    el.dispatchEvent(new MouseEvent("mousemove", opts));
  }

  function realClick(btn) {
    const r = btn.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    btn.dispatchEvent(new MouseEvent("mousedown", opts));
    btn.dispatchEvent(new MouseEvent("mouseup", opts));
    btn.dispatchEvent(new MouseEvent("click", opts));
  }

  // ---------- 遠端指令 ----------
  function findReplyButton(el) {
    const nestedFirst = el.querySelector('div[role="article"]');
    const cands = el.querySelectorAll('[role="button"], [role="link"], button, a');
    let fallback = null;
    for (const b of cands) {
      if (nestedFirst && nestedFirst.contains(b)) continue;
      const label = (b.getAttribute("aria-label") || b.innerText || "").trim();
      if (!label || label.length > 20) continue;
      if (["回覆", "回復", "回复", "Reply"].includes(label)) return b;
      if (/^(回覆|回復|回复|Reply)/.test(label) && !/查看|檢視|更多|隱藏|View|More/i.test(label)) {
        fallback = fallback || b;
      }
    }
    return fallback;
  }

  function pickEditor(el, before) {
    const all = Array.from(document.querySelectorAll(EDITOR_SEL)).filter(visible);
    const fresh = all.find((e) => !before.has(e));
    if (fresh) return fresh;
    const inside = all.find((e) => el.contains(e));
    if (inside) return inside;
    const ae = document.activeElement;
    if (ae && ae.matches && ae.matches(EDITOR_SEL) && visible(ae)) {
      const er = ae.getBoundingClientRect();
      const cr = el.getBoundingClientRect();
      if (er.top >= cr.top - 100 && er.top <= cr.bottom + 700) return ae;
    }
    return null;
  }

  async function replyToComment(id, text) {
    const rec = await findRecord(id);
    if (!rec) return { ok: false, error: "掃描資料中找不到這則留言，請重新掃描" };
    const scope = resolveScope();
    if (!scope) return { ok: false, error: "偵測不到貼文視窗／貼文頁面，請確認該貼文仍開啟後重試" };

    let el = findByKeyIn(scope.el, rec.key);
    if (!el) el = await huntFor(scope.el, rec.key);
    if (!el) return { ok: false, error: "頁面上找不到這則留言，請回到 FB 重新掃描" };

    el.scrollIntoView({ behavior: "smooth", block: "center" });
    await sleep(500);
    simulateHover(el);
    await sleep(300);

    const btn = findReplyButton(el);
    if (!btn) return { ok: false, error: "找不到「回覆」按鈕，請將滑鼠移到該則留言上讓操作列出現後重試" };

    const before = new Set(document.querySelectorAll(EDITOR_SEL));
    realClick(btn);
    let editor = await waitFor(() => pickEditor(el, before), 3500);
    if (!editor) {
      simulateHover(el);
      await sleep(300);
      realClick(btn);
      editor = await waitFor(() => pickEditor(el, before), 3500);
    }
    if (!editor) {
      return { ok: false, error: "回覆輸入框沒有出現。請在 FB 頁面手動點一次該留言的「回覆」確認是否可回覆（貼文可能已關閉留言）。" };
    }

    if (editor.tagName === "TEXTAREA") {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(editor, text);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      editor.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      sel.removeAllRanges();
      sel.addRange(range);
      if (!document.execCommand("insertText", false, text)) {
        editor.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true }));
        editor.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: text, bubbles: true }));
      }
    }
    await sleep(400);
    const cur = editor.tagName === "TEXTAREA" ? editor.value : (editor.innerText || "");
    if (cur.trim() !== text.trim()) {
      return { ok: false, error: "文字未能寫入輸入框" };
    }

    const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
    editor.dispatchEvent(new KeyboardEvent("keydown", opts));
    editor.dispatchEvent(new KeyboardEvent("keypress", opts));
    editor.dispatchEvent(new KeyboardEvent("keyup", opts));

    const cleared = await waitFor(() => {
      const v = editor.tagName === "TEXTAREA" ? editor.value : (editor.innerText || "");
      return v.trim() === "";
    }, 6000);
    if (!cleared) return { ok: false, error: "送出逾時（輸入框文字未清空），請切到 FB 頁面手動按 Enter" };

    // 標記該節點為已回覆並更新該串待回覆計數
    const { scan } = await chrome.storage.local.get("scan");
    if (scan) {
      for (const c of scan.comments || []) {
        if (c.id === id) c.replied = true;
        for (const r of c.replies || []) if (r.id === id) r.replied = true;
        c.pendingCount = (!c.replied && !c.isMine ? 1 : 0) + (c.replies || []).filter((r) => !r.isMine && !r.replied).length;
      }
      await chrome.storage.local.set({ scan });
      chrome.runtime.sendMessage({ type: "SCAN_UPDATED" }).catch(() => {});
    }
    return { ok: true };
  }

  async function locate(id) {
    const rec = await findRecord(id);
    if (!rec) return false;
    const scope = resolveScope();
    if (!scope) return false;
    const el = findByKeyIn(scope.el, rec.key) || await huntFor(scope.el, rec.key);
    if (!el) return false;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("fbch-flash");
    void el.offsetWidth;
    el.classList.add("fbch-flash");
    return true;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "REPLY_TO_COMMENT") {
      replyToComment(msg.id, msg.text).then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }
    if (msg.type === "LOCATE_COMMENT") {
      locate(msg.id).then(sendResponse);
      return true;
    }
    if (msg.type === "RESCAN") {
      scanPost({ silent: true }).then((s) => sendResponse({ ok: !!s })).catch(() => sendResponse({ ok: false }));
      return true;
    }
  });
})();
