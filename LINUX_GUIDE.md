# 云端多人扫雷 · Linux 手动部署实战指南

本指南带您在 Ubuntu 24.04（`<你的服务器IP>`）上从零手动完成部署，边做边练核心 Linux 技能。

---

## 第 1 步：上传源码到服务器 `/opt/cloud-minesweeper`

> **Linux 知识点**：第三方独立应用通常放在 `/opt/` 目录，与系统自带包隔离；Windows 下的 `.venv` 不能直接拷到 Linux 使用，只需传源码和 `requirements.txt`。

1. 在 **FinalShell（服务器端）** 创建目标目录：
```bash
mkdir -p /opt/cloud-minesweeper
```

2. 在 **本地 Windows PowerShell** 进入项目目录，只上传必要文件（如 SSH 端口为默认 `22`，可省略 `-P` 参数）：
```powershell
cd path\to\cloud-minesweeper
scp -P <SSH端口> -r app.py requirements.txt static root@<你的服务器IP>:/opt/cloud-minesweeper/
```

---

## 第 2 步：在 Linux 创建 Python 虚拟环境（`venv`）

> **Linux 知识点**：Ubuntu 24.04 启用了 PEP 668 保护，禁止用 `pip` 直接污染系统 Python，标准做法是在项目内建一个 `.venv`。

在 **FinalShell** 执行：
```bash
sudo apt update && sudo apt install -y python3-venv
cd /opt/cloud-minesweeper
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

---

## 第 3 步：前台试跑并学会用 `ss` 和 `curl` 检查服务

> **Linux 知识点**：正式托管前，先在前台启动确认代码本身没问题，再观察端口监听和 HTTP 返回。

1. 在 **FinalShell** 前台启动（注意先只监听本机回环 `127.0.0.1:8000`，外网统一走 Nginx）：
```bash
cd /opt/cloud-minesweeper
.venv/bin/uvicorn app:app --host 127.0.0.1 --port 8000
```

2. **再开一个 FinalShell 标签页**，验证端口和健康接口：
```bash
ss -tlnp | grep 8000
curl http://127.0.0.1:8000/api/health
```
看到输出 `{"ok":true,"status":"waiting",...}` 后，回到第一个标签页按 **`Ctrl + C`** 停止前台测试。

---

## 第 4 步：设置最小权限 & 配置 `systemd` 开机自启

> **Linux 知识点**：Web 应用不要长期用 `root` 跑，交给低权限系统用户 `www-data` 更安全；`systemd` 负责崩溃自动拉起和开机自启。

1. 将目录属主改给 `www-data`（确保它对目录有读写权，这样才能自动生成 `minesweeper.db`）：
```bash
sudo chown -R www-data:www-data /opt/cloud-minesweeper
```

2. 新建 systemd 服务文件 `/etc/systemd/system/minesweeper.service`：
```bash
sudo nano /etc/systemd/system/minesweeper.service
```
填入以下内容（在 `nano` 中保存：`Ctrl + O` 回车，退出：`Ctrl + X`）：
```ini
[Unit]
Description=Cloud Shared Minesweeper (FastAPI + WebSocket)
After=network.target

[Service]
Type=simple
User=www-data
Group=www-data
WorkingDirectory=/opt/cloud-minesweeper
ExecStart=/opt/cloud-minesweeper/.venv/bin/uvicorn app:app --host 127.0.0.1 --port 8000
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

3. 重载 systemd 并启动服务：
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now minesweeper
sudo systemctl status minesweeper --no-pager
```

---

## 第 5 步：手写 Nginx 反向代理（打通 WebSocket）

> **Linux 知识点**：WebSocket 依赖 HTTP `101 Switching Protocols` 协议升级；同时 Nginx 默认 `proxy_read_timeout` 只有 60 秒，需要调大以免长连接空闲断开。

1. 创建 Nginx 站点配置 `/etc/nginx/sites-available/minesweeper`（已内置 Gzip 压缩、静态资源缓存及单 IP WebSocket 限流防占坑）：
```bash
sudo nano /etc/nginx/sites-available/minesweeper
```
写入以下内容：
```nginx
# 限制单个 IP 最多同时保持 4 个 WebSocket 连接，防止恶意脚本占满 8 个排雷席或刷流量
limit_conn_zone $binary_remote_addr zone=ws_per_ip:10m;

server {
    listen 80;
    listen [::]:80;
    server_name _;

    # 开启 Gzip 压缩，节省按量出网流量约 60%
    gzip on;
    gzip_min_length 512;
    gzip_types text/plain text/css application/javascript application/json;

    # 静态文件交给 Nginx 直接缓存，减少后端压力
    location /static/ {
        alias /opt/cloud-minesweeper/static/;
        expires 1h;
        add_header Cache-Control "public";
    }

    # WebSocket 长连接入口（限流 + 协议升级）
    location /ws {
        limit_conn ws_per_ip 4;
        limit_conn_status 429;

        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

2. 启用该配置并取消默认 `default` 站点，校验语法后热重载 Nginx：
```bash
sudo ln -sf /etc/nginx/sites-available/minesweeper /etc/nginx/sites-enabled/minesweeper
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

---

## 第 6 步：验证与日常运维命令

1. 浏览器打开 `http://<你的服务器IP>/`，再开一个无痕窗口或用手机一起访问，观察实时同步、落子标记、插旗、踩雷全盘重开！
2. 常用排错与观察命令：
   - 查看后端实时日志：`sudo journalctl -u minesweeper -f`
   - 查看 Nginx 错误日志：`sudo tail -f /var/log/nginx/error.log`
   - 重启扫雷后端：`sudo systemctl restart minesweeper`
   - 查看内存与端口占用：`free -h` / `ss -tlnp`
