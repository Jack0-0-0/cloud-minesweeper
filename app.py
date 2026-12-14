#!/usr/bin/env python3
"""Multiplayer shared-board Minesweeper server (FastAPI + WebSocket + SQLite)."""

from __future__ import annotations

import asyncio
import json
import random
import sqlite3
import time
import uuid
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DB_PATH = BASE_DIR / "minesweeper.db"

PRESETS: dict[str, dict[str, Any]] = {
    "basic": {"label": "基础 9×9 · 10雷", "cols": 9, "rows": 9, "mines": 10},
    "medium": {"label": "中级 16×16 · 40雷", "cols": 16, "rows": 16, "mines": 40},
    "expert": {"label": "专家 30×16 · 99雷", "cols": 30, "rows": 16, "mines": 99},
    "large": {"label": "大型 50×30 · 250雷", "cols": 50, "rows": 30, "mines": 250},
    "huge": {"label": "巨图 80×45 · 600雷", "cols": 80, "rows": 45, "mines": 600},
}

PALETTE = [
    "#38bdf8",
    "#34d399",
    "#fb7185",
    "#fbbf24",
    "#a78bfa",
    "#f472b6",
    "#2dd4bf",
    "#fb923c",
]

RESET_COUNTDOWN_SECONDS = 5
MAX_ACTIVE_PLAYERS = 8


def init_db() -> None:
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS rounds (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                preset TEXT NOT NULL,
                cols INTEGER NOT NULL,
                rows INTEGER NOT NULL,
                mines INTEGER NOT NULL,
                outcome TEXT NOT NULL,
                duration_sec REAL NOT NULL,
                triggered_by TEXT,
                opened_cells INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS players (
                name TEXT PRIMARY KEY,
                opened_total INTEGER NOT NULL DEFAULT 0,
                wins_assisted INTEGER NOT NULL DEFAULT 0,
                booms INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            )
            """
        )
        conn.commit()


def record_round_stats(
    preset: str,
    cols: int,
    rows: int,
    mines: int,
    outcome: str,
    duration_sec: float,
    triggered_by: str | None,
    opened_cells: int,
    contributions: dict[str, dict[str, Any]],
) -> None:
    now = int(time.time())
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            INSERT INTO rounds (preset, cols, rows, mines, outcome, duration_sec, triggered_by, opened_cells, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (preset, cols, rows, mines, outcome, round(duration_sec, 1), triggered_by, opened_cells, now),
        )
        for p_name, c in contributions.items():
            opened = int(c.get("opened", 0))
            is_win = 1 if (outcome == "won" and opened > 0) else 0
            is_boom = 1 if (outcome == "exploded" and p_name == triggered_by) else 0
            conn.execute(
                """
                INSERT INTO players (name, opened_total, wins_assisted, booms, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(name) DO UPDATE SET
                    opened_total = opened_total + excluded.opened_total,
                    wins_assisted = wins_assisted + excluded.wins_assisted,
                    booms = booms + excluded.booms,
                    updated_at = excluded.updated_at
                """,
                (p_name, opened, is_win, is_boom, now),
            )
        conn.commit()


def fetch_leaderboard() -> dict[str, Any]:
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        top_players = [
            dict(r)
            for r in conn.execute(
                """
                SELECT name, opened_total, wins_assisted, booms
                FROM players
                ORDER BY opened_total DESC
                LIMIT 12
                """
            ).fetchall()
        ]
        recent_rounds = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, preset, cols, rows, mines, outcome, duration_sec, triggered_by, opened_cells, created_at
                FROM rounds
                ORDER BY id DESC
                LIMIT 10
                """
            ).fetchall()
        ]
    return {"topPlayers": top_players, "recentRounds": recent_rounds}


@dataclass
class PlayerConn:
    id: str
    name: str
    color: str
    ws: WebSocket
    role: str = "player"  # player | spectator
    joined_at: float = field(default_factory=time.time)
    last_rename_at: float = 0.0


@dataclass
class GameRoom:
    preset: str = "large"
    next_preset: str = "large"
    cols: int = 50
    rows: int = 30
    mines_count: int = 250
    round_id: int = 1
    status: str = "waiting"  # waiting | playing | exploded | won
    mines: set[tuple[int, int]] = field(default_factory=set)
    numbers: list[list[int]] = field(default_factory=list)
    revealed: list[list[int]] = field(default_factory=list)  # -1 hidden, 0..8 revealed
    flags: dict[tuple[int, int], dict[str, str]] = field(default_factory=dict)
    revealed_count: int = 0
    started_at: float | None = None
    ended_at: float | None = None
    boom_cell: list[int] | None = None
    boom_by: str | None = None
    countdown: int = 0
    auto_flag: bool = False
    contributions: dict[str, dict[str, Any]] = field(default_factory=dict)
    events: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=25))
    players: dict[str, PlayerConn] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    countdown_task: asyncio.Task | None = None

    def __post_init__(self) -> None:
        self.reset_board(self.preset)

    def reset_board(self, preset: str | None = None, clear_events: bool = False) -> None:
        if preset and preset in PRESETS:
            self.preset = preset
            self.next_preset = preset
        cfg = PRESETS[self.preset]
        self.cols = cfg["cols"]
        self.rows = cfg["rows"]
        self.mines_count = cfg["mines"]
        self.round_id += 1
        self.status = "waiting"
        self.mines = set()
        self.numbers = [[0] * self.cols for _ in range(self.rows)]
        self.revealed = [[-1] * self.cols for _ in range(self.rows)]
        self.flags = {}
        self.revealed_count = 0
        self.started_at = None
        self.ended_at = None
        self.boom_cell = None
        self.boom_by = None
        self.countdown = 0
        self.contributions = {}
        if clear_events:
            self.events.clear()

    def neighbors(self, x: int, y: int) -> list[tuple[int, int]]:
        out = []
        for dy in (-1, 0, 1):
            ny = y + dy
            if 0 <= ny < self.rows:
                for dx in (-1, 0, 1):
                    if dx == 0 and dy == 0:
                        continue
                    nx = x + dx
                    if 0 <= nx < self.cols:
                        out.append((nx, ny))
        return out

    def place_mines(self, safe_x: int, safe_y: int) -> None:
        excluded = {(safe_x, safe_y), *self.neighbors(safe_x, safe_y)}
        candidates = [
            (x, y)
            for y in range(self.rows)
            for x in range(self.cols)
            if (x, y) not in excluded
        ]
        if len(candidates) < self.mines_count:
            candidates = [
                (x, y)
                for y in range(self.rows)
                for x in range(self.cols)
                if (x, y) != (safe_x, safe_y)
            ]
        self.mines = set(random.sample(candidates, self.mines_count))
        self.numbers = [[0] * self.cols for _ in range(self.rows)]
        for mx, my in self.mines:
            for nx, ny in self.neighbors(mx, my):
                if (nx, ny) not in self.mines:
                    self.numbers[ny][nx] += 1

    def add_event(self, text: str, kind: str = "info") -> dict[str, Any]:
        ev = {"ts": time.strftime("%H:%M:%S"), "kind": kind, "text": text}
        self.events.appendleft(ev)
        print(f"[GAME] [{ev['ts']}] [{kind}] {text}", flush=True)
        return ev

    def ensure_contrib(self, player: PlayerConn) -> dict[str, Any]:
        c = self.contributions.get(player.name)
        if not c:
            c = {"name": player.name, "color": player.color, "opened": 0}
            self.contributions[player.name] = c
        c["color"] = player.color
        return c

    def flood_open(self, start_x: int, start_y: int) -> list[list[int]]:
        """Open start cell and expand contiguous zero regions. Returns [[x, y, val], ...]."""
        opened: list[list[int]] = []
        q: deque[tuple[int, int]] = deque([(start_x, start_y)])
        while q:
            cx, cy = q.popleft()
            if self.revealed[cy][cx] != -1:
                continue
            if (cx, cy) in self.flags:
                continue
            if (cx, cy) in self.mines:
                continue
            val = self.numbers[cy][cx]
            self.revealed[cy][cx] = val
            self.revealed_count += 1
            opened.append([cx, cy, val])
            if val == 0:
                for nx, ny in self.neighbors(cx, cy):
                    if self.revealed[ny][nx] == -1 and (nx, ny) not in self.flags:
                        q.append((nx, ny))
        return opened

    def elapsed_seconds(self) -> float:
        if self.started_at is None:
            return 0.0
        end = self.ended_at if self.ended_at is not None else time.time()
        return max(0.0, end - self.started_at)

    def snapshot_payload(self) -> dict[str, Any]:
        revealed_cells = []
        for y in range(self.rows):
            row = self.revealed[y]
            for x in range(self.cols):
                if row[x] >= 0:
                    revealed_cells.append([x, y, row[x]])

        flags_list = [
            {"x": x, "y": y, "by": info["by"], "color": info["color"]}
            for (x, y), info in self.flags.items()
        ]

        # Only expose mine positions once the round has finished
        revealed_mines = (
            [[mx, my] for (mx, my) in self.mines]
            if self.status in ("exploded", "won")
            else []
        )

        contribs = sorted(
            self.contributions.values(), key=lambda c: c["opened"], reverse=True
        )

        return {
            "type": "snapshot",
            "presets": PRESETS,
            "preset": self.preset,
            "nextPreset": self.next_preset,
            "cols": self.cols,
            "rows": self.rows,
            "minesCount": self.mines_count,
            "roundId": self.round_id,
            "status": self.status,
            "elapsed": round(self.elapsed_seconds(), 1),
            "countdown": self.countdown,
            "autoFlag": self.auto_flag,
            "boomCell": self.boom_cell,
            "boomBy": self.boom_by,
            "revealed": revealed_cells,
            "revealedCount": self.revealed_count,
            "safeTotal": self.cols * self.rows - self.mines_count,
            "flags": flags_list,
            "mines": revealed_mines,
            "contributions": contribs,
            "events": list(self.events),
            "maxPlayers": MAX_ACTIVE_PLAYERS,
            "players": [
                {"id": p.id, "name": p.name, "color": p.color, "role": p.role}
                for p in self.players.values()
            ],
            "leaderboard": fetch_leaderboard(),
        }

    def check_victory(self) -> bool:
        safe_total = self.cols * self.rows - self.mines_count
        return self.revealed_count >= safe_total

    def run_auto_flag(self) -> list[dict[str, Any]]:
        """Flag all unrevealed neighbors around any number whose total unrevealed neighbors == number."""
        if not self.auto_flag or self.status != "playing":
            return []
        added: list[dict[str, Any]] = []
        for y in range(self.rows):
            row = self.revealed[y]
            for x in range(self.cols):
                num = row[x]
                if num <= 0:
                    continue
                flagged_cnt = 0
                hidden_unflagged: list[tuple[int, int]] = []
                for nx, ny in self.neighbors(x, y):
                    if self.revealed[ny][nx] == -1:
                        if (nx, ny) in self.flags:
                            flagged_cnt += 1
                        else:
                            hidden_unflagged.append((nx, ny))
                if hidden_unflagged and len(hidden_unflagged) + flagged_cnt == num:
                    for nx, ny in hidden_unflagged:
                        self.flags[(nx, ny)] = {"by": "自动标雷", "color": "#ff0000"}
                        added.append({"x": nx, "y": ny, "by": "自动标雷", "color": "#ff0000"})
        return added


room = GameRoom()


async def broadcast(payload: dict[str, Any], exclude_id: str | None = None) -> None:
    msg = json.dumps(payload, ensure_ascii=False)
    dead: list[str] = []
    for pid, player in list(room.players.items()):
        if exclude_id and pid == exclude_id:
            continue
        try:
            await player.ws.send_text(msg)
        except Exception:
            dead.append(pid)
    for pid in dead:
        room.players.pop(pid, None)


def cancel_countdown() -> None:
    if room.countdown_task and not room.countdown_task.done():
        room.countdown_task.cancel()
    room.countdown_task = None


def start_reset_countdown(expected_round_id: int) -> None:
    cancel_countdown()

    async def _runner() -> None:
        try:
            for remaining in range(RESET_COUNTDOWN_SECONDS, 0, -1):
                async with room.lock:
                    if room.round_id != expected_round_id or room.status not in ("exploded", "won"):
                        return
                    room.countdown = remaining
                await broadcast({"type": "countdown", "roundId": expected_round_id, "countdown": remaining})
                await asyncio.sleep(1)

            async with room.lock:
                if room.round_id != expected_round_id or room.status not in ("exploded", "won"):
                    return
                room.reset_board(room.next_preset, clear_events=True)
                room.add_event(f"新的一局已开启（{PRESETS[room.preset]['label']}）", "info")
                snap = room.snapshot_payload()
            await broadcast(snap)
        except asyncio.CancelledError:
            return

    room.countdown_task = asyncio.create_task(_runner())


def finalize_round(outcome: str, triggered_by: str | None) -> None:
    room.status = outcome
    room.ended_at = time.time()
    room.countdown = RESET_COUNTDOWN_SECONDS
    record_round_stats(
        preset=room.preset,
        cols=room.cols,
        rows=room.rows,
        mines=room.mines_count,
        outcome=outcome,
        duration_sec=room.elapsed_seconds(),
        triggered_by=triggered_by,
        opened_cells=room.revealed_count,
        contributions=room.contributions,
    )
    start_reset_countdown(room.round_id)


async def handle_reveal(player: PlayerConn, x: int, y: int) -> None:
    async with room.lock:
        if not (0 <= x < room.cols and 0 <= y < room.rows):
            return
        if room.status in ("exploded", "won"):
            return
        if (x, y) in room.flags or room.revealed[y][x] != -1:
            return

        if room.status == "waiting":
            room.place_mines(x, y)
            room.status = "playing"
            room.started_at = time.time()
            room.add_event(f"{player.name} 率先开局！", "info")

        if (x, y) in room.mines:
            room.boom_cell = [x, y]
            room.boom_by = player.name
            room.ensure_contrib(player)
            contribs = sorted(
                room.contributions.values(), key=lambda c: c["opened"], reverse=True
            )
            ev = room.add_event(
                f"💥 {player.name} 在 ({x + 1}, {y + 1}) 引爆了地雷！全盘重开倒计时 {RESET_COUNTDOWN_SECONDS}s",
                "boom",
            )
            finalize_round("exploded", player.name)
            payload = {
                "type": "exploded",
                "roundId": room.round_id,
                "boomCell": room.boom_cell,
                "boomBy": room.boom_by,
                "mines": [[mx, my] for (mx, my) in room.mines],
                "revealedCount": room.revealed_count,
                "safeTotal": room.cols * room.rows - room.mines_count,
                "contributions": contribs,
                "nextPreset": room.next_preset,
                "elapsed": round(room.elapsed_seconds(), 1),
                "countdown": room.countdown,
                "event": ev,
                "leaderboard": fetch_leaderboard(),
            }
            await broadcast(payload)
            return

        opened = room.flood_open(x, y)
        if not opened:
            return
        room.ensure_contrib(player)["opened"] += len(opened)

        if room.check_victory():
            contribs = sorted(
                room.contributions.values(), key=lambda c: c["opened"], reverse=True
            )
            mvp = contribs[0]["name"] if contribs else player.name
            ev = room.add_event(
                f"🎉 全体协作通关！用时 {room.elapsed_seconds():.1f} 秒（MVP: {mvp}）",
                "win",
            )
            finalize_round("won", mvp)
            payload = {
                "type": "won",
                "roundId": room.round_id,
                "opened": opened,
                "revealedCount": room.revealed_count,
                "safeTotal": room.cols * room.rows - room.mines_count,
                "mines": [[mx, my] for (mx, my) in room.mines],
                "nextPreset": room.next_preset,
                "elapsed": round(room.elapsed_seconds(), 1),
                "countdown": room.countdown,
                "contributions": contribs,
                "event": ev,
                "leaderboard": fetch_leaderboard(),
            }
            await broadcast(payload)
            return

        auto_flags = room.run_auto_flag()
        contribs = sorted(
            room.contributions.values(), key=lambda c: c["opened"], reverse=True
        )
        await broadcast(
            {
                "type": "delta",
                "roundId": room.round_id,
                "status": room.status,
                "elapsed": round(room.elapsed_seconds(), 1),
                "opened": opened,
                "autoFlags": auto_flags,
                "revealedCount": room.revealed_count,
                "contributions": contribs,
                "actor": {"id": player.id, "name": player.name, "color": player.color, "x": x, "y": y},
            }
        )


async def handle_flag(player: PlayerConn, x: int, y: int) -> None:
    async with room.lock:
        if not (0 <= x < room.cols and 0 <= y < room.rows):
            return
        if room.status in ("exploded", "won"):
            return
        if room.revealed[y][x] != -1:
            return

        key = (x, y)
        if key in room.flags:
            del room.flags[key]
            action = "unflag"
        else:
            room.flags[key] = {"by": player.name, "color": player.color}
            action = "flag"

        await broadcast(
            {
                "type": "flag_update",
                "roundId": room.round_id,
                "action": action,
                "x": x,
                "y": y,
                "by": player.name,
                "color": player.color,
                "flagCount": len(room.flags),
            }
        )


async def handle_flag_batch(player: PlayerConn, cells: list[Any]) -> None:
    """Place flags on multiple cells idempotently (used by auto-flag)."""
    added: list[dict[str, Any]] = []
    async with room.lock:
        if room.status in ("exploded", "won"):
            return
        for item in cells[:200]:
            if not isinstance(item, (list, tuple)) or len(item) != 2:
                continue
            x, y = int(item[0]), int(item[1])
            if not (0 <= x < room.cols and 0 <= y < room.rows):
                continue
            if room.revealed[y][x] != -1:
                continue
            key = (x, y)
            if key not in room.flags:
                room.flags[key] = {"by": player.name, "color": player.color}
                added.append({"x": x, "y": y, "by": player.name, "color": player.color})
        if not added:
            return
        flag_count = len(room.flags)

    await broadcast(
        {
            "type": "flag_batch",
            "roundId": room.round_id,
            "flags": added,
            "flagCount": flag_count,
        }
    )


async def handle_chord(player: PlayerConn, x: int, y: int) -> None:
    async with room.lock:
        if not (0 <= x < room.cols and 0 <= y < room.rows):
            return
        if room.status != "playing":
            return
        num = room.revealed[y][x]
        if num <= 0:
            return

        nbrs = room.neighbors(x, y)
        flagged_cnt = sum(1 for n in nbrs if n in room.flags)
        if flagged_cnt != num:
            return

        targets = [
            (nx, ny)
            for (nx, ny) in nbrs
            if room.revealed[ny][nx] == -1 and (nx, ny) not in room.flags
        ]
        if not targets:
            return

        # Check if any target is an unflagged mine (wrong flag nearby!)
        for tx, ty in targets:
            if (tx, ty) in room.mines:
                room.boom_cell = [tx, ty]
                room.boom_by = player.name
                room.ensure_contrib(player)
                contribs = sorted(
                    room.contributions.values(), key=lambda c: c["opened"], reverse=True
                )
                ev = room.add_event(
                    f"💥 {player.name} 快捷展开 ({x + 1}, {y + 1}) 误触地雷！全盘重开倒计时 {RESET_COUNTDOWN_SECONDS}s",
                    "boom",
                )
                finalize_round("exploded", player.name)
                await broadcast(
                    {
                        "type": "exploded",
                        "roundId": room.round_id,
                        "boomCell": room.boom_cell,
                        "boomBy": room.boom_by,
                        "mines": [[mx, my] for (mx, my) in room.mines],
                        "revealedCount": room.revealed_count,
                        "safeTotal": room.cols * room.rows - room.mines_count,
                        "contributions": contribs,
                        "nextPreset": room.next_preset,
                        "elapsed": round(room.elapsed_seconds(), 1),
                        "countdown": room.countdown,
                        "event": ev,
                        "leaderboard": fetch_leaderboard(),
                    }
                )
                return

        all_opened: list[list[int]] = []
        for tx, ty in targets:
            all_opened.extend(room.flood_open(tx, ty))
        if not all_opened:
            return

        room.ensure_contrib(player)["opened"] += len(all_opened)
        if room.check_victory():
            contribs = sorted(
                room.contributions.values(), key=lambda c: c["opened"], reverse=True
            )
            mvp = contribs[0]["name"] if contribs else player.name
            ev = room.add_event(
                f"🎉 全体协作通关！用时 {room.elapsed_seconds():.1f} 秒（MVP: {mvp}）",
                "win",
            )
            finalize_round("won", mvp)
            await broadcast(
                {
                    "type": "won",
                    "roundId": room.round_id,
                    "opened": all_opened,
                    "revealedCount": room.revealed_count,
                    "safeTotal": room.cols * room.rows - room.mines_count,
                    "mines": [[mx, my] for (mx, my) in room.mines],
                    "nextPreset": room.next_preset,
                    "elapsed": round(room.elapsed_seconds(), 1),
                    "countdown": room.countdown,
                    "contributions": contribs,
                    "event": ev,
                    "leaderboard": fetch_leaderboard(),
                }
            )
            return

        auto_flags = room.run_auto_flag()
        contribs = sorted(
            room.contributions.values(), key=lambda c: c["opened"], reverse=True
        )
        await broadcast(
            {
                "type": "delta",
                "roundId": room.round_id,
                "status": room.status,
                "elapsed": round(room.elapsed_seconds(), 1),
                "opened": all_opened,
                "autoFlags": auto_flags,
                "revealedCount": room.revealed_count,
                "contributions": contribs,
                "actor": {"id": player.id, "name": player.name, "color": player.color, "x": x, "y": y},
            }
        )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield
    cancel_countdown()


app = FastAPI(title="Cloud Shared Minesweeper", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
async def health():
    return JSONResponse(
        {
            "ok": True,
            "status": room.status,
            "preset": room.preset,
            "online": len(room.players),
        }
    )


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    pid = uuid.uuid4().hex[:8]
    raw_name = (ws.query_params.get("name") or "").strip()[:16]
    name = raw_name or f"排雷手#{pid[:4]}"

    async with room.lock:
        existing_names = {p.name for p in room.players.values()}
        if name in existing_names:
            name = f"{name[:11]}#{pid[:3]}"
        active_players = [p for p in room.players.values() if p.role == "player"]
        is_active = len(active_players) < MAX_ACTIVE_PLAYERS
        role = "player" if is_active else "spectator"
        used_colors = {p.color for p in active_players}
        free_colors = [c for c in PALETTE if c not in used_colors]
        color = (
            (free_colors[0] if free_colors else PALETTE[len(active_players) % len(PALETTE)])
            if is_active
            else "#94a3b8"
        )
        player = PlayerConn(id=pid, name=name, color=color, ws=ws, role=role)
        room.players[pid] = player
        join_text = (
            f"{player.name} 加入了雷区"
            if is_active
            else f"{player.name} 进入观战席（排雷 {MAX_ACTIVE_PLAYERS}/{MAX_ACTIVE_PLAYERS} 已满）"
        )
        ev = room.add_event(join_text, "join")
        snap = room.snapshot_payload()
        snap["self"] = {"id": player.id, "name": player.name, "color": player.color, "role": player.role}
        plist = [{"id": p.id, "name": p.name, "color": p.color, "role": p.role} for p in room.players.values()]

    await ws.send_text(json.dumps(snap, ensure_ascii=False))
    await broadcast({"type": "players", "players": plist, "event": ev}, exclude_id=pid)

    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue

            mtype = msg.get("type")
            if mtype in ("reveal", "flag", "flag_batch", "chord", "set_preset", "reset", "set_auto_flag") and player.role != "player":
                await ws.send_text(
                    json.dumps(
                        {
                            "type": "notice",
                            "text": f"当前为观战模式（排雷席 {MAX_ACTIVE_PLAYERS}/{MAX_ACTIVE_PLAYERS} 已满），有空位将自动补位",
                        },
                        ensure_ascii=False,
                    )
                )
                continue

            if mtype == "reveal":
                await handle_reveal(player, int(msg.get("x", -1)), int(msg.get("y", -1)))
            elif mtype == "flag":
                await handle_flag(player, int(msg.get("x", -1)), int(msg.get("y", -1)))
            elif mtype == "flag_batch":
                cells = msg.get("cells")
                if isinstance(cells, list):
                    await handle_flag_batch(player, cells)
            elif mtype == "chord":
                await handle_chord(player, int(msg.get("x", -1)), int(msg.get("y", -1)))
            elif mtype == "set_auto_flag":
                enabled = bool(msg.get("enabled"))
                async with room.lock:
                    room.auto_flag = enabled
                    ev = room.add_event(
                        f"{player.name} {'开启' if enabled else '关闭'}了全员自动标雷",
                        "info",
                    )
                    added = room.run_auto_flag() if enabled else []
                    flag_cnt = len(room.flags)
                await broadcast(
                    {
                        "type": "auto_flag_state",
                        "roundId": room.round_id,
                        "enabled": enabled,
                        "by": player.name,
                        "flags": added,
                        "flagCount": flag_cnt,
                        "event": ev,
                    }
                )
            elif mtype == "rename":
                new_name = str(msg.get("name", "")).strip()[:16]
                if not new_name or new_name == player.name:
                    continue
                now = time.time()
                if now - player.last_rename_at < 5.0:
                    await ws.send_text(
                        json.dumps({"type": "notice", "text": "改名太频繁，请 5 秒后再试"}, ensure_ascii=False)
                    )
                    continue
                async with room.lock:
                    if any(p.name == new_name and p.id != player.id for p in room.players.values()):
                        await ws.send_text(
                            json.dumps(
                                {"type": "notice", "text": f"昵称「{new_name}」已被在线玩家占用，请换一个"},
                                ensure_ascii=False,
                            )
                        )
                        continue
                    old_name = player.name
                    player.name = new_name
                    player.last_rename_at = now
                    if old_name in room.contributions:
                        prev = room.contributions.pop(old_name)
                        prev["name"] = new_name
                        room.contributions[new_name] = prev
                    ev = room.add_event(f"{old_name} 更名为 {new_name}", "info")
                    plist = [{"id": p.id, "name": p.name, "color": p.color, "role": p.role} for p in room.players.values()]
                await ws.send_text(json.dumps({"type": "self_renamed", "name": new_name}, ensure_ascii=False))
                await broadcast({"type": "players", "players": plist, "event": ev})
            elif mtype == "set_preset":
                req_preset = msg.get("preset")
                if req_preset not in PRESETS:
                    continue
                async with room.lock:
                    active_count = sum(1 for p in room.players.values() if p.role == "player")
                    if room.status in ("exploded", "won"):
                        room.next_preset = req_preset
                        ev = room.add_event(
                            f"{player.name} 已将下一局地图设为「{PRESETS[req_preset]['label']}」",
                            "info",
                        )
                        await broadcast(
                            {
                                "type": "next_preset",
                                "roundId": room.round_id,
                                "nextPreset": room.next_preset,
                                "label": PRESETS[req_preset]["label"],
                                "event": ev,
                            }
                        )
                    elif room.status == "playing" and room.revealed_count > 0 and active_count > 1:
                        await ws.send_text(
                            json.dumps(
                                {"type": "notice", "text": "当前有多人正在对局，本局结束后可切换地图"},
                                ensure_ascii=False,
                            )
                        )
                    else:
                        cancel_countdown()
                        room.reset_board(req_preset, clear_events=True)
                        room.add_event(
                            f"{player.name} 切换地图并开启新局（{PRESETS[room.preset]['label']}）",
                            "info",
                        )
                        await broadcast(room.snapshot_payload())
            elif mtype == "reset":
                async with room.lock:
                    active_count = sum(1 for p in room.players.values() if p.role == "player")
                    if room.status == "playing" and room.revealed_count > 0 and active_count > 1:
                        await ws.send_text(
                            json.dumps(
                                {"type": "notice", "text": "当前有多人正在对局，本局结束后可重开"},
                                ensure_ascii=False,
                            )
                        )
                    else:
                        cancel_countdown()
                        room.reset_board(room.next_preset, clear_events=True)
                        room.add_event(
                            f"{player.name} 开启了新对局（{PRESETS[room.preset]['label']}）",
                            "info",
                        )
                        await broadcast(room.snapshot_payload())
    except WebSocketDisconnect:
        pass
    finally:
        promoted: PlayerConn | None = None
        promo_event: dict[str, Any] | None = None
        async with room.lock:
            left = room.players.pop(pid, None)
            if left and left.role == "player":
                spectators = sorted(
                    (p for p in room.players.values() if p.role == "spectator"),
                    key=lambda p: p.joined_at,
                )
                if spectators:
                    promoted = spectators[0]
                    promoted.role = "player"
                    used = {p.color for p in room.players.values() if p.role == "player"}
                    free = [c for c in PALETTE if c not in used]
                    promoted.color = free[0] if free else PALETTE[0]
                    promo_event = room.add_event(f"{promoted.name} 从观战席补位加入排雷", "join")
            plist = [{"id": p.id, "name": p.name, "color": p.color, "role": p.role} for p in room.players.values()]
        if promoted:
            try:
                await promoted.ws.send_text(
                    json.dumps(
                        {
                            "type": "role_change",
                            "role": "player",
                            "color": promoted.color,
                            "text": "🎉 排雷席有空位，您已自动补位上场！",
                        },
                        ensure_ascii=False,
                    )
                )
            except Exception:
                pass
        await broadcast({"type": "players", "players": plist, "leftId": pid, "event": promo_event})


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
