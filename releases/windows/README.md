# Windows 使用说明

小满本体是 Linux 服务（x86-64 / arm64），不提供原生 `.exe`。Windows 上有三种用法，按推荐顺序：

## 1. WSL2（推荐，轻量）

```powershell
wsl --install -d Ubuntu-24.04
```

装完进 Ubuntu 终端执行 Linux 一键安装（x86-64 与 arm64 WSL 同一脚本，自动识别架构）：

```bash
# GitHub 源
curl -fsSL https://raw.githubusercontent.com/xiaomancv/xiaoman/main/releases/linux/install.sh | sudo bash

# Gitee 源（国内推荐，更新也走 Gitee）
curl -fsSL https://gitee.com/ikyz/xiaoman/raw/main/releases/linux/install.sh | sudo bash
```

WSL2 默认端口转发到 Windows，装完直接浏览器打开 `http://localhost:42717`（若端口顺延了，看安装输出里的实际端口）。开机自启在 WSL2 里不生效，需要时把 `systemctl start xiaoman` 放进 WSL 的 `.bashrc` 或手动启动。数据在 WSL 内部，`wsl --export` 可迁移。

## 2. Docker Desktop

1. 安装 [Docker Desktop](https://www.docker.com/products/docker-desktop/) 并开启 WSL2 后端。
2. 在 WSL 或 PowerShell 里（GitHub 或 Gitee 克隆皆可）：

```powershell
# GitHub
git clone --depth 1 https://github.com/xiaomancv/xiaoman.git
# 或 Gitee（国内）
git clone --depth 1 https://gitee.com/ikyz/xiaoman.git

cd xiaoman\releases\docker
docker compose up -d --build
```

浏览器打开 `http://localhost:42717`。数据在 Docker 卷 `xiaoman-data`，`docker volume inspect` 可看物理路径。

构建时可用 `--build-arg UPDATES_URL=https://gitee.com/ikyz/xiaoman/raw/main/updates` 把热更源切到 Gitee（见 `releases/docker/README.md`）。

## 3. 远程服务器 + Windows 只作前端

在任意 Linux 服务器（x86 或 armbian arm64）按 `releases/linux` 装好小满，Windows 端仅用浏览器访问 `http://<服务器IP>:42717`。这最稳，也最接近正式用法。

## 没有 Google 服务 / 不在国内应用商店时

小满客户端完全用浏览器，无需装任何 App。登录密码由自己设置，不依赖任何第三方账号。

## 常见问题

- **WSL2 里 `sudo bash` 报找不到 curl**：先 `sudo apt update && sudo apt install -y curl tar`。
- **浏览器打不开**：WSL2 里先 `ss -ltn | grep 42717` 确认监听，Windows 侧 `netstat -ano | findstr 42717` 看映射；Windows 防火墙可能拦住，给 WSL 的 vEthernet 放行。
- **Docker 构建慢**：国内网络把 `UPDATES_URL` 换成 Gitee raw，或加镜像前缀。
- **热更新卡在下载**：控制台「设置 → 关于」把更新源改成 Gitee 或 GitHub 中当前能通的那个。
