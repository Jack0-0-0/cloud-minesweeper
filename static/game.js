(function () {
  "use strict";

  const CELL_SIZE = 25;

  const CLASSIC_NUM_COLORS = [
    "",
    "#0000ff",
    "#008000",
    "#ff0000",
    "#000080",
    "#800000",
    "#008080",
    "#000000",
    "#808080",
  ];

  const SEG_MAP = {
    "0": [1, 1, 1, 1, 1, 1, 0],
    "1": [0, 1, 1, 0, 0, 0, 0],
    "2": [1, 1, 0, 1, 1, 0, 1],
    "3": [1, 1, 1, 1, 0, 0, 1],
    "4": [0, 1, 1, 0, 0, 1, 1],
    "5": [1, 0, 1, 1, 0, 1, 1],
    "6": [1, 0, 1, 1, 1, 1, 1],
    "7": [1, 1, 1, 0, 0, 0, 0],
    "8": [1, 1, 1, 1, 1, 1, 1],
    "9": [1, 1, 1, 1, 0, 1, 1],
    "-": [0, 0, 0, 0, 0, 0, 1],
    " ": [0, 0, 0, 0, 0, 0, 0],
  };

  const state = {
    ws: null,
    self: null,
    preset: "large",
    nextPreset: "large",
    cols: 50,
    rows: 30,
    minesCount: 250,
    roundId: 0,
    status: "waiting",
    revealed: [],
    flags: new Map(),
    mines: new Set(),
    boomCell: null,
    boomBy: null,
    revealedCount: 0,
    safeTotal: 1250,
    elapsed: 0,
    countdown: 0,
    events: [],
    players: [],
    maxPlayers: 8,
    contributions: [],
    leaderboard: { topPlayers: [], recentRounds: [] },
    actionMarkers: new Map(),
    autoFlag: false,
    pressedCell: null,
    drawScheduled: false,
    longPressTimer: null,
    longPressTriggered: false,
    keysDown: new Set(),
  };

  const els = {
    canvas: document.getElementById("mineCanvas"),
    boardScroll: document.getElementById("boardScroll"),
    ledMines: document.getElementById("ledMines"),
    ledTimer: document.getElementById("ledTimer"),
    faceCanvas: document.getElementById("faceCanvas"),
    faceBtn: document.getElementById("faceBtn"),
    connDot: document.getElementById("connDot"),
    onlineSummary: document.getElementById("onlineSummary"),
    playersDropdownBtn: document.getElementById("playersDropdownBtn"),
    playersDropdownPanel: document.getElementById("playersDropdownPanel"),
    playersDropdownWrap: document.getElementById("playersDropdownWrap"),
    playersContribList: document.getElementById("playersContribList"),
    eventList: document.getElementById("eventList"),
    rankPlayersList: document.getElementById("rankPlayersList"),
    autoFlagCheckbox: document.getElementById("autoFlagCheckbox"),
    nightCheckbox: document.getElementById("nightCheckbox"),
    nameInput: document.getElementById("nameInput"),
    saveNameBtn: document.getElementById("saveNameBtn"),
    progressText: document.getElementById("progressText"),
    spectatorBadge: document.getElementById("spectatorBadge"),
    bannerBox: document.getElementById("bannerBox"),
    welcomeModal: document.getElementById("welcomeModal"),
    welcomeOkBtn: document.getElementById("welcomeOkBtn"),
    dontShowAgainCheckbox: document.getElementById("dontShowAgainCheckbox"),
    roundModal: document.getElementById("roundModal"),
    roundModalTitle: document.getElementById("roundModalTitle"),
    roundSummary: document.getElementById("roundSummary"),
    roundContribList: document.getElementById("roundContribList"),
    roundCountdownText: document.getElementById("roundCountdownText"),
    roundInspectBtn: document.getElementById("roundInspectBtn"),
    roundNowBtn: document.getElementById("roundNowBtn"),
  };

  const ctx = els.canvas.getContext("2d");

  function key(x, y) {
    return x + "," + y;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function initGrid(cols, rows) {
    state.cols = cols;
    state.rows = rows;
    state.revealed = Array.from({ length: rows }, () => new Array(cols).fill(-1));
    resizeCanvasToGrid();
  }

  function resizeCanvasToGrid() {
    const w = state.cols * CELL_SIZE;
    const h = state.rows * CELL_SIZE;
    const dpr = window.devicePixelRatio || 1;
    els.canvas.style.width = w + "px";
    els.canvas.style.height = h + "px";
    els.canvas.width = Math.floor(w * dpr);
    els.canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawBoard();
  }

  function eventToCell(clientX, clientY) {
    const rect = els.canvas.getBoundingClientRect();
    const gx = (clientX - rect.left) / CELL_SIZE;
    const gy = (clientY - rect.top) / CELL_SIZE;
    return { gx, gy, col: Math.floor(gx), row: Math.floor(gy) };
  }

  function drawLedDisplay(canvas, value) {
    const c = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    c.fillStyle = "#000000";
    c.fillRect(0, 0, w, h);

    let text;
    if (value < 0) {
      text = "-" + String(Math.min(99, Math.abs(value))).padStart(2, "0");
    } else {
      text = String(Math.min(999, value)).padStart(3, "0");
    }

    const digitW = Math.floor(w / 3);
    for (let i = 0; i < 3; i++) {
      const segs = SEG_MAP[text[i]] || SEG_MAP[" "];
      const ox = i * digitW + 3;
      const oy = 3;
      const dw = digitW - 6;
      const dh = h - 6;
      const t = 2.6;
      const midY = oy + dh / 2;

      const boxes = [
        [ox + 1.5, oy, dw - 3, t],
        [ox + dw - t, oy + 1.5, t, dh / 2 - 2],
        [ox + dw - t, midY + 0.5, t, dh / 2 - 2],
        [ox + 1.5, oy + dh - t, dw - 3, t],
        [ox, midY + 0.5, t, dh / 2 - 2],
        [ox, oy + 1.5, t, dh / 2 - 2],
        [ox + 1.5, midY - t / 2, dw - 3, t],
      ];

      for (let s = 0; s < 7; s++) {
        c.fillStyle = segs[s] ? "#ff0000" : "#4d0000";
        const [bx, by, bw, bh] = boxes[s];
        c.fillRect(bx, by, bw, bh);
      }
    }
  }

  function drawFaceIcon() {
    const c = els.faceCanvas.getContext("2d");
    const w = els.faceCanvas.width;
    const h = els.faceCanvas.height;
    c.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const r = 9.5;

    c.fillStyle = "#ffff00";
    c.strokeStyle = "#000000";
    c.lineWidth = 1.3;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    c.fillStyle = "#000000";
    if (state.status === "exploded") {
      c.lineWidth = 1.4;
      [cx - 3.5, cx + 3.5].forEach((ex) => {
        c.beginPath();
        c.moveTo(ex - 1.8, cy - 4);
        c.lineTo(ex + 1.8, cy - 0.8);
        c.moveTo(ex + 1.8, cy - 4);
        c.lineTo(ex - 1.8, cy - 0.8);
        c.stroke();
      });
      c.beginPath();
      c.arc(cx, cy + 5.5, 3.6, Math.PI * 1.15, Math.PI * 1.85);
      c.stroke();
    } else if (state.status === "won") {
      c.fillRect(cx - 7, cy - 4.5, 6, 3.5);
      c.fillRect(cx + 1, cy - 4.5, 6, 3.5);
      c.fillRect(cx - 2, cy - 3.5, 4, 1.4);
      c.lineWidth = 1.4;
      c.beginPath();
      c.arc(cx, cy + 1, 4.4, 0.2 * Math.PI, 0.8 * Math.PI);
      c.stroke();
    } else if (state.pressedCell) {
      c.beginPath();
      c.arc(cx - 3.3, cy - 2.4, 1.3, 0, Math.PI * 2);
      c.arc(cx + 3.3, cy - 2.4, 1.3, 0, Math.PI * 2);
      c.fill();
      c.lineWidth = 1.4;
      c.beginPath();
      c.arc(cx, cy + 3.4, 2.2, 0, Math.PI * 2);
      c.stroke();
    } else {
      c.beginPath();
      c.arc(cx - 3.3, cy - 2.4, 1.3, 0, Math.PI * 2);
      c.arc(cx + 3.3, cy - 2.4, 1.3, 0, Math.PI * 2);
      c.fill();
      c.lineWidth = 1.4;
      c.beginPath();
      c.arc(cx, cy + 0.8, 4.5, 0.2 * Math.PI, 0.8 * Math.PI);
      c.stroke();
    }
  }

  function isCellDepressed(x, y) {
    if (!state.pressedCell) return false;
    const { col, row, chord } = state.pressedCell;
    if (!chord) return col === x && row === y;
    return Math.abs(col - x) <= 1 && Math.abs(row - y) <= 1;
  }

  function drawBeveledCell(px, py, cs) {
    const b = 2.5;
    ctx.fillStyle = "#c0c0c0";
    ctx.fillRect(px, py, cs, cs);

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + cs, py);
    ctx.lineTo(px + cs - b, py + b);
    ctx.lineTo(px + b, py + b);
    ctx.lineTo(px + b, py + cs - b);
    ctx.lineTo(px, py + cs);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#808080";
    ctx.beginPath();
    ctx.moveTo(px + cs, py);
    ctx.lineTo(px + cs, py + cs);
    ctx.lineTo(px, py + cs);
    ctx.lineTo(px + b, py + cs - b);
    ctx.lineTo(px + cs - b, py + cs - b);
    ctx.lineTo(px + cs - b, py + b);
    ctx.closePath();
    ctx.fill();
  }

  function drawFlatCell(px, py, cs, bgColor) {
    ctx.fillStyle = bgColor || "#c0c0c0";
    ctx.fillRect(px, py, cs, cs);
    ctx.strokeStyle = "#808080";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px + 0.5, py + cs);
    ctx.lineTo(px + 0.5, py + 0.5);
    ctx.lineTo(px + cs, py + 0.5);
    ctx.stroke();
  }

  function drawClassicFlag(px, py, cs, playerColor) {
    const cx = px + cs * 0.52;
    const top = py + cs * 0.2;
    const mid = py + cs * 0.52;
    const bot = py + cs * 0.78;

    ctx.fillStyle = "#000000";
    ctx.fillRect(Math.round(cx - 1), Math.round(top), 2, Math.round(bot - top));
    ctx.fillRect(Math.round(px + cs * 0.28), Math.round(bot - 2), Math.round(cs * 0.44), 2);
    ctx.fillRect(Math.round(px + cs * 0.22), Math.round(bot), Math.round(cs * 0.56), 2);

    ctx.fillStyle = "#ff0000";
    ctx.beginPath();
    ctx.moveTo(cx, top);
    ctx.lineTo(px + cs * 0.22, (top + mid) / 2);
    ctx.lineTo(cx, mid);
    ctx.closePath();
    ctx.fill();

    if (playerColor) {
      ctx.fillStyle = playerColor;
      ctx.fillRect(px + cs - 5, py + cs - 5, 3, 3);
    }
  }

  function drawClassicMine(px, py, cs) {
    const cx = px + cs / 2;
    const cy = py + cs / 2;
    const r = cs * 0.25;

    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 1.8;
    for (let i = 0; i < 4; i++) {
      const a = (Math.PI / 4) * i;
      ctx.beginPath();
      ctx.moveTo(cx - Math.cos(a) * r * 1.55, cy - Math.sin(a) * r * 1.55);
      ctx.lineTo(cx + Math.cos(a) * r * 1.55, cy + Math.sin(a) * r * 1.55);
      ctx.stroke();
    }

    ctx.fillStyle = "#000000";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(cx - r * 0.45, cy - r * 0.45, 3, 3);
  }

  function drawBoard() {
    const cs = CELL_SIZE;
    ctx.clearRect(0, 0, state.cols * cs, state.rows * cs);

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "900 15px Arial, Helvetica, sans-serif";

    for (let y = 0; y < state.rows; y++) {
      const py = y * cs;
      for (let x = 0; x < state.cols; x++) {
        const px = x * cs;
        const val = state.revealed[y] ? state.revealed[y][x] : -1;
        const k = key(x, y);
        const flagInfo = state.flags.get(k);
        const isMine = state.mines.has(k);
        const isBoom = state.boomCell && state.boomCell[0] === x && state.boomCell[1] === y;

        if (val >= 0) {
          drawFlatCell(px, py, cs, "#c2c2c2");
          if (val > 0) {
            ctx.fillStyle = CLASSIC_NUM_COLORS[val];
            ctx.fillText(String(val), px + cs / 2 + 0.5, py + cs / 2 + 1);
          }
        } else if (isBoom) {
          drawFlatCell(px, py, cs, "#ff0000");
          drawClassicMine(px, py, cs);
        } else if (state.status === "exploded" && isMine && !flagInfo) {
          drawFlatCell(px, py, cs, "#c0c0c0");
          drawClassicMine(px, py, cs);
        } else if (state.status === "exploded" && flagInfo && !isMine) {
          drawFlatCell(px, py, cs, "#c0c0c0");
          drawClassicMine(px, py, cs);
          ctx.strokeStyle = "#ff0000";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(px + 4, py + 4);
          ctx.lineTo(px + cs - 4, py + cs - 4);
          ctx.moveTo(px + cs - 4, py + 4);
          ctx.lineTo(px + 4, py + cs - 4);
          ctx.stroke();
        } else if (!flagInfo && state.status !== "exploded" && isCellDepressed(x, y)) {
          drawFlatCell(px, py, cs, "#bababa");
        } else {
          drawBeveledCell(px, py, cs);
          if (flagInfo) {
            drawClassicFlag(px, py, cs, flagInfo.color);
          } else if (state.status === "won" && isMine) {
            drawClassicFlag(px, py, cs, null);
          }
        }
      }
    }

    // 零额外流量的队友落子标记（仅在翻格/插旗时短暂高亮 1.6 秒）
    const now = Date.now();
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    state.actionMarkers.forEach(function (m, id) {
      const age = now - m.ts;
      if (age > 1600) {
        state.actionMarkers.delete(id);
        return;
      }
      const px = m.x * cs;
      const py = m.y * cs;
      ctx.save();
      ctx.globalAlpha = Math.max(0.25, 1 - age / 1600);
      ctx.strokeStyle = m.color || "#2563eb";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, cs - 2, cs - 2);

      const labelW = ctx.measureText(m.name).width + 8;
      const lx = Math.min(state.cols * cs - labelW - 2, px + cs + 3);
      const ly = Math.max(2, py - 2);
      ctx.fillStyle = "rgba(0, 0, 0, 0.8)";
      ctx.fillRect(lx, ly, labelW, 16);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(m.name, lx + 4, ly + 8);
      ctx.restore();
    });
  }

  function updateHud() {
    const left = state.minesCount - state.flags.size;
    drawLedDisplay(els.ledMines, left);
    drawLedDisplay(els.ledTimer, Math.floor(state.elapsed));
    drawFaceIcon();

    const pct = state.safeTotal > 0 ? Math.min(100, (state.revealedCount / state.safeTotal) * 100) : 0;
    els.progressText.textContent = pct.toFixed(1) + "%";

    const activeCnt = state.players.filter((p) => p.role !== "spectator").length;
    const specCnt = state.players.length - activeCnt;
    els.onlineSummary.textContent =
      specCnt > 0
        ? "排雷 " + activeCnt + "/" + state.maxPlayers + " · 观战 " + specCnt
        : "排雷 " + activeCnt + "/" + state.maxPlayers + " · 贡献榜";

    const isSpec = state.self && state.self.role === "spectator";
    els.spectatorBadge.classList.toggle("hidden", !isSpec);
    els.canvas.style.cursor = isSpec ? "not-allowed" : "default";
    els.autoFlagCheckbox.checked = Boolean(state.autoFlag);
    els.autoFlagCheckbox.disabled = Boolean(isSpec);

    document.querySelectorAll(".preset-link").forEach(function (btn) {
      btn.classList.toggle("active", btn.dataset.preset === state.preset);
    });
  }

  function showBanner(text, kind) {
    if (!text) {
      els.bannerBox.classList.add("hidden");
      return;
    }
    els.bannerBox.textContent = text;
    els.bannerBox.className = "banner " + (kind || "notice");
  }

  function renderDropdownPanels() {
    const contribMap = new Map();
    for (const c of state.contributions) {
      contribMap.set(c.name, c.opened);
    }

    const activeRows = state.players
      .filter((p) => p.role !== "spectator")
      .map((p) => ({
        name: p.name,
        color: p.color,
        isSelf: state.self && state.self.id === p.id,
        opened: contribMap.get(p.name) || 0,
      }))
      .sort((a, b) => b.opened - a.opened);

    const spectators = state.players.filter((p) => p.role === "spectator");

    let html = activeRows.length
      ? activeRows
          .map(
            (r) =>
              '<li><span class="dp-player-left"><span class="dot" style="background:' +
              escapeHtml(r.color) +
              '"></span><span>' +
              escapeHtml(r.name) +
              (r.isSelf ? " (我)" : "") +
              "</span></span><strong>+" +
              r.opened +
              " 格</strong></li>"
          )
          .join("")
      : '<li style="color:var(--text-muted)">暂无在线排雷玩家</li>';

    if (spectators.length > 0) {
      html +=
        '<li style="color:var(--text-muted);margin-top:4px;border-top:1px dashed var(--panel-border);padding-top:4px;">👁️ 观战席 (' +
        spectators.length +
        ")：" +
        spectators
          .map((s) => escapeHtml(s.name) + (state.self && state.self.id === s.id ? "(我)" : ""))
          .join("、") +
        "</li>";
    }
    els.playersContribList.innerHTML = html;

    els.eventList.innerHTML = state.events.length
      ? state.events
          .slice(0, 6)
          .map(
            (ev) =>
              '<li class="' +
              escapeHtml(ev.kind || "") +
              '">[' +
              escapeHtml(ev.ts) +
              "] " +
              escapeHtml(ev.text) +
              "</li>"
          )
          .join("")
      : '<li style="color:var(--text-muted)">本局暂无动态</li>';

    const topPlayers = (state.leaderboard && state.leaderboard.topPlayers) || [];
    els.rankPlayersList.innerHTML = topPlayers.length
      ? topPlayers
          .slice(0, 6)
          .map(
            (p, i) =>
              "<li><span>" +
              (i + 1) +
              ". " +
              escapeHtml(p.name) +
              "</span><span>开 " +
              p.opened_total +
              " · 炸 " +
              p.booms +
              "</span></li>"
          )
          .join("")
      : '<li style="color:var(--text-muted)">暂无历史数据</li>';
  }

  function recordActionMarker(id, name, color, x, y) {
    if (state.self && id && id === state.self.id) return;
    if (!name || typeof x !== "number" || typeof y !== "number") return;
    const markerKey = id || name;
    state.actionMarkers.set(markerKey, { name, color, x, y, ts: Date.now() });
    setTimeout(scheduleDraw, 1650);
  }

  function scheduleDraw() {
    if (state.drawScheduled) return;
    state.drawScheduled = true;
    requestAnimationFrame(function () {
      state.drawScheduled = false;
      drawBoard();
    });
  }

  function syncNextMapPills() {
    document.querySelectorAll(".next-map-btn").forEach(function (btn) {
      btn.classList.toggle("active", btn.dataset.preset === state.nextPreset);
    });
  }

  function openRoundModal(outcome) {
    const isWin = outcome === "won";
    els.roundModalTitle.textContent = isWin ? "🎉 本局结算 · 全体协作通关！" : "💥 本局结算 · 踩雷炸裂";
    els.roundSummary.className = "round-summary " + (isWin ? "win" : "boom");

    const pct = state.safeTotal > 0 ? Math.min(100, (state.revealedCount / state.safeTotal) * 100) : 0;
    if (isWin) {
      const mvp = state.contributions[0] ? state.contributions[0].name : "-";
      els.roundSummary.innerHTML =
        "恭喜全员清空全部安全区域！总用时 <strong>" +
        state.elapsed.toFixed(1) +
        " 秒</strong>，本局 MVP：<strong>" +
        escapeHtml(mvp) +
        "</strong>。";
    } else {
      const coord = state.boomCell ? "(" + (state.boomCell[0] + 1) + ", " + (state.boomCell[1] + 1) + ")" : "";
      els.roundSummary.innerHTML =
        "<strong>" +
        escapeHtml(state.boomBy || "有人") +
        "</strong> 在 " +
        coord +
        " 引爆了地雷！本局耗时 <strong>" +
        state.elapsed.toFixed(1) +
        " 秒</strong>，已扫 <strong>" +
        state.revealedCount +
        "/" +
        state.safeTotal +
        " 格</strong>（" +
        pct.toFixed(1) +
        "%）。";
    }

    els.roundContribList.innerHTML = state.contributions.length
      ? state.contributions
          .map(
            (c, i) =>
              '<li><span class="dp-player-left"><span>' +
              (i + 1) +
              '.</span><span class="dot" style="background:' +
              escapeHtml(c.color) +
              '"></span><span>' +
              escapeHtml(c.name) +
              "</span></span><strong>+" +
              c.opened +
              " 格</strong></li>"
          )
          .join("")
      : '<li style="color:var(--text-muted)">本局无人翻开安全格</li>';

    els.roundCountdownText.textContent = state.countdown + " 秒后自动开启新局";
    syncNextMapPills();
    els.roundModal.classList.remove("hidden");
  }

  function closeRoundModal() {
    els.roundModal.classList.add("hidden");
  }

  function scrollToCell(col, row) {
    const viewW = els.boardScroll.clientWidth;
    const viewH = els.boardScroll.clientHeight;
    const targetLeft = Math.max(0, col * CELL_SIZE + CELL_SIZE / 2 - viewW / 2);
    const targetTop = Math.max(0, row * CELL_SIZE + CELL_SIZE / 2 - viewH / 2);
    els.boardScroll.scrollTo({ left: targetLeft, top: targetTop, behavior: "smooth" });
  }

  function sendWs(obj) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(obj));
    }
  }

  function connectWs() {
    const savedName = localStorage.getItem("cms_name") || "";
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url =
      proto +
      "//" +
      window.location.host +
      "/ws" +
      (savedName ? "?name=" + encodeURIComponent(savedName) : "");

    const ws = new WebSocket(url);
    state.ws = ws;
    els.connDot.className = "status-dot";

    ws.onopen = function () {
      els.connDot.className = "status-dot ok";
    };

    ws.onclose = function () {
      els.connDot.className = "status-dot err";
      setTimeout(connectWs, 1800);
    };

    ws.onmessage = function (evt) {
      const msg = JSON.parse(evt.data);
      switch (msg.type) {
        case "snapshot": {
          state.self = msg.self || state.self;
          if (state.self && !els.nameInput.value) {
            els.nameInput.value = state.self.name;
          }
          state.preset = msg.preset;
          state.nextPreset = msg.nextPreset || msg.preset;
          state.minesCount = msg.minesCount;
          state.roundId = msg.roundId;
          state.status = msg.status;
          state.elapsed = msg.elapsed || 0;
          state.countdown = msg.countdown || 0;
          state.autoFlag = Boolean(msg.autoFlag);
          state.boomCell = msg.boomCell || null;
          state.boomBy = msg.boomBy || null;
          state.revealedCount = msg.revealedCount || 0;
          state.safeTotal = msg.safeTotal || 1;
          state.contributions = msg.contributions || [];
          state.events = msg.events || [];
          state.players = msg.players || [];
          state.maxPlayers = msg.maxPlayers || 8;
          state.leaderboard = msg.leaderboard || state.leaderboard;

          initGrid(msg.cols, msg.rows);
          for (const [x, y, val] of msg.revealed || []) {
            state.revealed[y][x] = val;
          }
          state.flags = new Map();
          for (const f of msg.flags || []) {
            state.flags.set(key(f.x, f.y), { by: f.by, color: f.color });
          }
          state.mines = new Set();
          for (const [mx, my] of msg.mines || []) {
            state.mines.add(key(mx, my));
          }

          if (state.status === "exploded") {
            showBanner("💥 " + (state.boomBy || "有人") + " 引爆了地雷！" + state.countdown + " 秒后自动开新局", "boom");
            openRoundModal("exploded");
          } else if (state.status === "won") {
            showBanner("🎉 全体协作通关！" + state.countdown + " 秒后自动开新局", "win");
            openRoundModal("won");
          } else {
            showBanner(null);
            closeRoundModal();
          }

          drawBoard();
          updateHud();
          renderDropdownPanels();
          break;
        }
        case "delta": {
          if (msg.roundId !== state.roundId) return;
          state.status = msg.status;
          state.elapsed = msg.elapsed;
          state.revealedCount = msg.revealedCount;
          state.contributions = msg.contributions || state.contributions;
          for (const [x, y, val] of msg.opened || []) {
            if (state.revealed[y]) state.revealed[y][x] = val;
          }
          for (const f of msg.autoFlags || []) {
            state.flags.set(key(f.x, f.y), { by: f.by, color: f.color });
          }
          if (msg.actor) {
            recordActionMarker(msg.actor.id, msg.actor.name, msg.actor.color, msg.actor.x, msg.actor.y);
          }
          drawBoard();
          updateHud();
          renderDropdownPanels();
          break;
        }
        case "auto_flag_state": {
          state.autoFlag = Boolean(msg.enabled);
          for (const f of msg.flags || []) {
            state.flags.set(key(f.x, f.y), { by: f.by, color: f.color });
          }
          if (msg.event) state.events.unshift(msg.event);
          drawBoard();
          updateHud();
          renderDropdownPanels();
          showBanner(
            msg.by + (msg.enabled ? " 开启了全员自动标雷" : " 关闭了全员自动标雷"),
            "notice"
          );
          setTimeout(() => {
            if (state.status === "playing" || state.status === "waiting") showBanner(null);
          }, 2200);
          break;
        }
        case "flag_update": {
          if (msg.roundId !== state.roundId) return;
          const k = key(msg.x, msg.y);
          if (msg.action === "flag") {
            state.flags.set(k, { by: msg.by, color: msg.color });
            if (!state.self || msg.by !== state.self.name) {
              recordActionMarker(msg.by, msg.by, msg.color, msg.x, msg.y);
            }
          } else {
            state.flags.delete(k);
          }
          drawBoard();
          updateHud();
          break;
        }
        case "flag_batch": {
          if (msg.roundId !== state.roundId) return;
          for (const f of msg.flags || []) {
            state.flags.set(key(f.x, f.y), { by: f.by, color: f.color });
          }
          drawBoard();
          updateHud();
          break;
        }
        case "exploded": {
          if (msg.roundId !== state.roundId) return;
          state.status = "exploded";
          state.boomCell = msg.boomCell;
          state.boomBy = msg.boomBy;
          state.elapsed = msg.elapsed;
          state.countdown = msg.countdown;
          if (typeof msg.revealedCount === "number") state.revealedCount = msg.revealedCount;
          if (typeof msg.safeTotal === "number") state.safeTotal = msg.safeTotal;
          if (msg.contributions) state.contributions = msg.contributions;
          if (msg.nextPreset) state.nextPreset = msg.nextPreset;
          state.mines = new Set((msg.mines || []).map(([x, y]) => key(x, y)));
          if (msg.event) state.events.unshift(msg.event);
          if (msg.leaderboard) state.leaderboard = msg.leaderboard;
          showBanner("💥 " + msg.boomBy + " 引爆了地雷！" + msg.countdown + " 秒后自动开新局", "boom");
          drawBoard();
          updateHud();
          renderDropdownPanels();
          openRoundModal("exploded");
          break;
        }
        case "won": {
          if (msg.roundId !== state.roundId) return;
          state.status = "won";
          state.elapsed = msg.elapsed;
          state.countdown = msg.countdown;
          state.revealedCount = msg.revealedCount;
          if (typeof msg.safeTotal === "number") state.safeTotal = msg.safeTotal;
          if (msg.nextPreset) state.nextPreset = msg.nextPreset;
          state.contributions = msg.contributions || state.contributions;
          for (const [x, y, val] of msg.opened || []) {
            if (state.revealed[y]) state.revealed[y][x] = val;
          }
          state.mines = new Set((msg.mines || []).map(([x, y]) => key(x, y)));
          if (msg.event) state.events.unshift(msg.event);
          if (msg.leaderboard) state.leaderboard = msg.leaderboard;
          showBanner("🎉 全体协作通关！用时 " + msg.elapsed + " 秒", "win");
          drawBoard();
          updateHud();
          renderDropdownPanels();
          openRoundModal("won");
          break;
        }
        case "countdown": {
          if (msg.roundId !== state.roundId) return;
          state.countdown = msg.countdown;
          els.roundCountdownText.textContent = msg.countdown + " 秒后自动开启新局";
          if (state.status === "exploded") {
            showBanner("💥 " + (state.boomBy || "有人") + " 引爆了地雷！" + msg.countdown + " 秒后自动开新局", "boom");
          } else if (state.status === "won") {
            showBanner("🎉 全体协作通关！" + msg.countdown + " 秒后自动开新局", "win");
          }
          updateHud();
          break;
        }
        case "next_preset": {
          if (msg.roundId !== state.roundId) return;
          state.nextPreset = msg.nextPreset;
          syncNextMapPills();
          if (msg.event) state.events.unshift(msg.event);
          renderDropdownPanels();
          showBanner("已预约下一局地图：" + msg.label, "notice");
          break;
        }
        case "players": {
          state.players = msg.players || [];
          if (msg.leftId) state.actionMarkers.delete(msg.leftId);
          if (msg.event) state.events.unshift(msg.event);
          updateHud();
          renderDropdownPanels();
          break;
        }
        case "role_change": {
          if (state.self) {
            state.self.role = msg.role;
            if (msg.color) state.self.color = msg.color;
          }
          updateHud();
          renderDropdownPanels();
          if (msg.text) {
            showBanner(msg.text, "win");
            setTimeout(() => {
              if (state.status === "playing" || state.status === "waiting") showBanner(null);
            }, 3000);
          }
          break;
        }
        case "self_renamed": {
          if (state.self) state.self.name = msg.name;
          els.nameInput.value = msg.name;
          localStorage.setItem("cms_name", msg.name);
          break;
        }
        case "notice": {
          showBanner(msg.text, "notice");
          setTimeout(() => {
            if (state.status === "playing" || state.status === "waiting") showBanner(null);
          }, 2600);
          break;
        }
      }
    };
  }

  function handleCellInteraction(col, row, button) {
    if (state.self && state.self.role === "spectator") {
      showBanner("当前为观战模式（排雷 8/8 已满），有空位时将自动补位上场", "notice");
      setTimeout(() => {
        if (state.status === "playing" || state.status === "waiting") showBanner(null);
      }, 2200);
      return;
    }
    if (col < 0 || col >= state.cols || row < 0 || row >= state.rows) return;
    const val = state.revealed[row][col];

    // 已翻开数字无论左键还是右键点击都触发快捷展开
    if (val > 0) {
      sendWs({ type: "chord", x: col, y: row });
      return;
    }

    if (button === 2) {
      if (val === -1) {
        sendWs({ type: "flag", x: col, y: row });
      }
      return;
    }

    if (button === 0 && val === -1) {
      sendWs({ type: "reveal", x: col, y: row });
    }
  }

  function initWelcomeModal() {
    if (localStorage.getItem("cms_hide_welcome") === "1") return;
    els.welcomeModal.classList.remove("hidden");

    function closeModal() {
      if (els.dontShowAgainCheckbox.checked) {
        localStorage.setItem("cms_hide_welcome", "1");
      }
      els.welcomeModal.classList.add("hidden");
    }

    els.welcomeOkBtn.addEventListener("click", closeModal);
    els.welcomeModal.addEventListener("click", function (e) {
      if (e.target === els.welcomeModal) closeModal();
    });
  }

  function bindEvents() {
    els.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    els.canvas.addEventListener("pointerdown", function (e) {
      if (state.self && state.self.role === "spectator") return;
      state.longPressTriggered = false;
      const pt = eventToCell(e.clientX, e.clientY);
      if (pt.col < 0 || pt.col >= state.cols || pt.row < 0 || pt.row >= state.rows) return;

      // 手机端长按 360ms 标雷
      if (e.pointerType === "touch" && state.revealed[pt.row][pt.col] === -1) {
        clearTimeout(state.longPressTimer);
        state.longPressTimer = setTimeout(function () {
          state.longPressTriggered = true;
          sendWs({ type: "flag", x: pt.col, y: pt.row });
        }, 360);
      }

      if ((e.button === 0 || e.button === 2) && (state.status === "waiting" || state.status === "playing")) {
        const val = state.revealed[pt.row][pt.col];
        if (val > 0 || e.button === 0) {
          state.pressedCell = { col: pt.col, row: pt.row, chord: val > 0 };
          drawFaceIcon();
          drawBoard();
        }
      }
    });

    els.canvas.addEventListener("pointermove", function (e) {
      if (state.longPressTimer && e.pointerType === "touch") {
        clearTimeout(state.longPressTimer);
        state.longPressTimer = null;
      }
    });

    els.canvas.addEventListener("pointerup", function (e) {
      clearTimeout(state.longPressTimer);
      state.longPressTimer = null;
      state.pressedCell = null;
      drawFaceIcon();
      drawBoard();

      if (state.longPressTriggered) return;
      const pt = eventToCell(e.clientX, e.clientY);
      handleCellInteraction(pt.col, pt.row, e.button);
    });

    els.canvas.addEventListener("pointercancel", function () {
      clearTimeout(state.longPressTimer);
      state.pressedCell = null;
      drawFaceIcon();
      drawBoard();
    });

    window.addEventListener("keydown", function (e) {
      if (document.activeElement === els.nameInput) return;
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        state.keysDown.add(e.key);
      }
    });
    window.addEventListener("keyup", function (e) {
      state.keysDown.delete(e.key);
    });

    function tickKeyboardScroll() {
      const step = 14;
      if (state.keysDown.has("ArrowUp")) els.boardScroll.scrollTop -= step;
      if (state.keysDown.has("ArrowDown")) els.boardScroll.scrollTop += step;
      if (state.keysDown.has("ArrowLeft")) els.boardScroll.scrollLeft -= step;
      if (state.keysDown.has("ArrowRight")) els.boardScroll.scrollLeft += step;
      requestAnimationFrame(tickKeyboardScroll);
    }
    requestAnimationFrame(tickKeyboardScroll);

    els.playersDropdownBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      const open = els.playersDropdownPanel.classList.toggle("hidden");
      els.playersDropdownBtn.setAttribute("aria-expanded", String(!open));
    });
    document.addEventListener("click", function (e) {
      if (!els.playersDropdownWrap.contains(e.target)) {
        els.playersDropdownPanel.classList.add("hidden");
        els.playersDropdownBtn.setAttribute("aria-expanded", "false");
      }
    });

    els.faceBtn.addEventListener("click", () => sendWs({ type: "reset" }));
    els.roundInspectBtn.addEventListener("click", function () {
      closeRoundModal();
      if (state.boomCell) {
        scrollToCell(state.boomCell[0], state.boomCell[1]);
      }
    });
    els.roundNowBtn.addEventListener("click", () => sendWs({ type: "reset" }));

    document.querySelectorAll(".preset-link, .next-map-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const targetPreset = btn.dataset.preset;
        const inSettlement = state.status === "exploded" || state.status === "won";
        if (!inSettlement && targetPreset === state.preset) return;
        if (inSettlement && targetPreset === state.nextPreset) return;
        sendWs({ type: "set_preset", preset: targetPreset });
      });
    });

    els.autoFlagCheckbox.addEventListener("change", function () {
      const next = els.autoFlagCheckbox.checked;
      els.autoFlagCheckbox.checked = Boolean(state.autoFlag);
      sendWs({ type: "set_auto_flag", enabled: next });
    });

    els.saveNameBtn.addEventListener("click", function () {
      const name = els.nameInput.value.trim().slice(0, 16);
      if (!name) return;
      sendWs({ type: "rename", name });
    });

    els.nightCheckbox.checked = document.documentElement.getAttribute("data-theme") === "dark";
    els.nightCheckbox.addEventListener("change", function () {
      const next = els.nightCheckbox.checked ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("cms_theme", next);
    });
  }

  setInterval(function () {
    if (state.status === "playing") {
      state.elapsed += 1;
      updateHud();
    }
  }, 1000);

  initGrid(state.cols, state.rows);
  initWelcomeModal();
  bindEvents();
  updateHud();
  connectWs();
})();
