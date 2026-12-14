# 云端多人扫雷（Cloud Shared Minesweeper）

一个基于 **FastAPI + WebSocket + HTML5 Canvas + SQLite** 的轻量级云端多人实时扫雷项目。整体视觉致敬经典网页扫雷风格，支持多人实时共扫同一盘雷。
You can try it out on http://121.199.168.61 until December 2027

## 核心特性

- **经典像素风格棋盘**：经典灰 `#cccccc` / `#c0c0c0` 立体凸起方格、红字 7 段数码管 LED 计数器、黄色 3D 笑脸按钮、红旗与经典尖刺地雷图标，支持**夜间模式**。
- **全员实时同屏共斗**：
  - 雷区由服务端权威生成与校验（首击 3×3 必安全，地雷坐标绝不下发前端）。
  - 支持左键翻开、右键标雷（手机端长按标雷）、左右键点击已翻开数字快捷展开（Chord）。
  - **零悬停流量设计**：仅在队友真实翻格/插旗时随 `delta` 附带落子位置并短暂高亮 1.6 秒，省带宽、省按量付费流量。
- **8 人排雷席 + 观战自动补位**：
  - 默认最多 **8 人**同时参与排雷，第 9 人起自动进入观战席，排雷席有空位时按加入顺序自动补位上场。
- **全员同步自动标雷 & 地图预约**：
  - 开启/关闭「自动标雷」全员同步，并由服务端统一计算下发必雷旗帜。
  - 踩雷后触发全员同步的**本局结算画面**（耗时、进度、贡献排行），5 秒倒计时期间可预约下一局地图，倒计时结束后自动开启新局并清空上局贡献与动态。
- **持久化排行榜**：内置 SQLite 记录历史总排雷榜与近期战局。

## 目录结构

```text
cloud-minesweeper/
├── app.py              # FastAPI 主服务、权威扫雷引擎、WebSocket 广播与 SQLite 持久化
├── requirements.txt    # Python 依赖（fastapi, uvicorn[standard]）
├── LINUX_GUIDE.md      # Ubuntu 24 手动部署实操指南（venv + systemd + Nginx 限流/Gzip）
└── static/
    ├── index.html      # 主页面与弹窗结构
    ├── style.css       # 经典扫雷样式与夜间模式
    └── game.js         # Canvas 棋盘渲染、LED 数码管、WebSocket 客户端同步
```

## 本地快速运行

```bash
python -m venv .venv
# Windows:
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\uvicorn app:app --host 127.0.0.1 --port 8000

# Linux / macOS:
# .venv/bin/pip install -r requirements.txt
# .venv/bin/uvicorn app:app --host 127.0.0.1 --port 8000
```

启动后浏览器访问 `http://127.0.0.1:8000/` 即可体验（可开多个窗口测试多人实时同步）。

## 服务器部署

Ubuntu 24.04 + Nginx（含 WebSocket 协议升级、Gzip 压缩与单 IP 限流）手动部署步骤请查看 [LINUX_GUIDE.md](LINUX_GUIDE.md)。
