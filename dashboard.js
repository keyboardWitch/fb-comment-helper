let scan = null;

const $ = (id) => document.getElementById(id);

async function load() {
  const { scan: s } = await chrome.storage.local.get("scan");
  scan = s;
  render();
  checkTab();
}

function checkTab() {
  const info = $("post-info");
  if (!scan || !scan.tabId) return;
  chrome.tabs.get(scan.tabId).catch(() => {
    info.textContent += "　⚠️ Facebook 貼文分頁已關閉：回覆功能需要重新開啟貼文頁並掃描一次。";
  });
}

function render() {
  const tbody = document.querySelector("#tbl tbody");
  const info = $("post-info");
  tbody.textContent = "";

  if (!scan || !scan.comments || !scan.comments.length) {
    info.textContent = "尚無掃描資料。請在 Facebook 點開你想處理的貼文（懸浮視窗或獨立頁面），然後點擊右下角面板的「掃描當前貼文並彙總」。";
    $("summary").textContent = "";
    return;
  }

  const kindLabel = scan.scopeKind === "dialog" ? "懸浮貼文視窗" : "獨立貼文頁";
  info.textContent =
    `貼文主人：${scan.ownerName || "（未偵測）"}${scan.ownerDetected ? "（自動偵測）" : "（手動輸入）"}　` +
    `掃描範圍：${kindLabel}　貼文：${scan.postTitle || scan.postUrl}`;

  const total = scan.comments.length;
  const replyTotal = scan.comments.reduce((n, c) => n + (c.replies ? c.replies.length : 0), 0);
  const pendingNodes = scan.comments.reduce((n, c) => n + (c.pendingCount || 0), 0);
  const pendingThreads = scan.comments.filter((c) => (c.pendingCount || 0) > 0).length;
  $("summary").innerHTML =
    `留言 ${total} 則・回覆 ${replyTotal} 則・待回覆 <b>${pendingNodes}</b> 則（分布於 ${pendingThreads} 個留言串）`;

  const filter = $("filter").value;
  const list = scan.comments.filter((c) => {
    if (filter === "unreplied") return (c.pendingCount || 0) > 0; // 本串有任何待回覆節點（含子回覆）
    if (filter === "replied") return (c.pendingCount || 0) === 0 && c.replied && !c.isMine;
    return true;
  });

  if (!list.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 6;
    td.className = "empty";
    td.textContent = filter === "unreplied" ? "🎉 目前沒有待回覆的留言！" : "沒有符合條件的留言。";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  list.forEach((c, i) => tbody.appendChild(buildRow(c, i + 1)));
}

function buildRow(c, idx) {
  const pending = c.pendingCount || 0;
  const tr = document.createElement("tr");
  if (pending > 0) tr.className = "unreplied";

  const td = (cls, text) => {
    const d = document.createElement("td");
    d.className = cls;
    d.textContent = text;
    tr.appendChild(d);
    return d;
  };

  td("num", idx);
  td("author", c.author);

  // 留言本文 + 完整回覆樹（按層級縮排；待回覆節點標 ⏳；主人的回覆標 🙋）
  const textTd = td("text", c.text);
  if (c.replies && c.replies.length) {
    const ctx = document.createElement("div");
    ctx.className = "ctx";
    c.replies.forEach((r) => {
      const line = document.createElement("div");
      let cls = "reply";
      let label;
      if (r.isMine) {
        cls += " me";
        label = `✅ 主人的回覆（${r.author}）：${r.text}${r.time ? "（" + r.time + "）" : ""}`;
      } else if (!r.replied) {
        cls += " pending";
        label = `⏳ 待回覆・${r.author}：${r.text}${r.time ? "（" + r.time + "）" : ""}`;
      } else {
        label = `${r.author}：${r.text}${r.time ? "（" + r.time + "）" : ""}`;
      }
      line.className = cls;
      line.style.marginLeft = ((r.depth || 1) - 1) * 16 + "px";
      const pick = document.createElement("button");
      pick.className = "pick";
      pick.textContent = "↩";
      pick.title = "回覆這條回覆";
      const span = document.createElement("span");
      span.textContent = label;
      line.appendChild(pick);
      line.appendChild(span);
      ctx.appendChild(line);
    });
    textTd.appendChild(ctx);
  }

  td("time", c.time || "-");

  // 狀態：只反映「頂層節點自身」的判定；串內子節點待回覆另以紅色小標顯示
  let statusText, statusCls;
  if (c.isMine) {
    statusCls = "ok";
    statusText = "— 主人留言";
  } else if (c.replied) {
    statusCls = "ok";
    statusText = "✅ 已回覆";
  } else {
    statusCls = "pending";
    statusText = "⏳ 未回覆";
  }
  const status = td("status " + statusCls, statusText);
  if (pending > 0 && (c.replied || c.isMine || pending > 1)) {
    const badge = document.createElement("div");
    badge.className = "badge-pending";
    badge.textContent = `⏳ 待回覆 ${pending} 則`;
    status.appendChild(badge);
  }

  // 回覆操作區：預設瞄準本串第一個「待回覆」節點
  const act = document.createElement("td");
  act.className = "actions";

  let targetId = c.id;
  let targetLabel0 = c.isMine ? "頂層留言（主人自己的）" : "頂層留言";
  const firstPending = (c.replies || []).find((r) => !r.isMine && !r.replied);
  if (!c.isMine && !c.replied) {
    targetId = c.id;
    targetLabel0 = "頂層留言（待回覆）";
  } else if (firstPending) {
    targetId = firstPending.id;
    targetLabel0 = `${firstPending.author} 的回覆（待回覆）`;
  }

  const targetLabel = document.createElement("div");
  targetLabel.className = "target";
  targetLabel.textContent = `回覆給：${targetLabel0}`;

  const row = document.createElement("div");
  row.className = "row";

  const input = document.createElement("input");
  input.placeholder = "輸入回覆內容，Enter 送出";

  const send = document.createElement("button");
  send.className = "d-send";
  send.textContent = "發送";

  const loc = document.createElement("button");
  loc.className = "d-loc";
  loc.textContent = "定位";

  const doReply = async () => {
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    send.disabled = true;
    send.textContent = "送出中…";
    try {
      const res = await chrome.tabs.sendMessage(scan.tabId, { type: "REPLY_TO_COMMENT", id: targetId, text });
      if (res && res.ok) {
        markNodeReplied(c, targetId);
        render();
      } else {
        alert((res && res.error) || "回覆失敗");
        send.disabled = false;
        send.textContent = "發送";
      }
    } catch (e) {
      alert("無法聯繫 Facebook 貼文分頁（可能已關閉或貼文視窗已關閉）。請重新開啟貼文並掃描一次。");
      send.disabled = false;
      send.textContent = "發送";
    }
  };

  const doLocate = async () => {
    try {
      const res = await chrome.tabs.sendMessage(scan.tabId, { type: "LOCATE_COMMENT", id: c.id });
      if (res && !res.ok) alert("頁面上找不到這則留言，請重新掃描。");
    } catch (e) {
      alert("無法聯繫 Facebook 貼文分頁。");
    }
  };

  // 綁定每一條回覆的 ↩（切換回覆目標）
  const picks = textTd.querySelectorAll("button.pick");
  (c.replies || []).forEach((r, i) => {
    const btn = picks[i];
    if (!btn) return;
    btn.addEventListener("click", () => {
      targetId = r.id;
      targetLabel.textContent = `回覆給：${r.isMine ? r.author + "（主人）" : r.author} 的回覆`;
      input.focus();
    });
  });

  input.addEventListener("keydown", (e) => { if (e.key === "Enter") doReply(); });
  send.addEventListener("click", doReply);
  loc.addEventListener("click", doLocate);

  act.appendChild(targetLabel);
  row.appendChild(input);
  row.appendChild(send);
  row.appendChild(loc);
  act.appendChild(row);
  tr.appendChild(act);
  return tr;
}

function markNodeReplied(c, id) {
  if (c.id === id) c.replied = true;
  for (const r of c.replies || []) if (r.id === id) r.replied = true;
  c.pendingCount = (!c.replied && !c.isMine ? 1 : 0) + (c.replies || []).filter((r) => !r.isMine && !r.replied).length;
}

$("filter").addEventListener("change", render);

$("btn-rescan").addEventListener("click", async () => {
  if (!scan || !scan.tabId) { alert("尚無掃描紀錄"); return; }
  const btn = $("btn-rescan");
  btn.disabled = true;
  btn.textContent = "掃描中…";
  try {
    const res = await chrome.tabs.sendMessage(scan.tabId, { type: "RESCAN" });
    if (!res || !res.ok) alert("重新掃描失敗：請確認 FB 上該貼文視窗仍開著（或貼文頁面仍停留在此貼文）。");
    await load();
  } catch (e) {
    alert("無法聯繫 Facebook 貼文分頁。");
  }
  btn.disabled = false;
  btn.textContent = "↻ 重新掃描";
});

$("btn-open-post").addEventListener("click", () => {
  if (!scan || !scan.postUrl) return;
  chrome.tabs.create({ url: scan.postUrl, active: true });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "SCAN_UPDATED") load();
});

load();
