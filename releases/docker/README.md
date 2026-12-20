# 小满 Docker 部署

镜像基于 `debian:12-slim`，构建时从仓库 `updates/` 拉程序并按 `manifest.json` 校验 SHA256。不需要本地预下载 142MB bin。支持 x86-64 与 arm64（`docker build --platform` / compose `platform`）。

## 一条命令直接跑（推荐）

预构建镜像发布在 GitHub Releases（`xiaoman-docker-<版本>.tar.gz`，由 Actions 维护或手动上传）：

```bash
docker load -i xiaoman-docker-<版本>.tar.gz
docker run -d --name xiaoman --restart unless-stopped -p 42717:42717 -v xiaoman-data:/opt/xiaoman-data ghcr.io/xiaomancv/xiaoman:<版本>
```

打开 `http://<宿主机>:42717` 即可开始配置。镜像内置的内核已带原生 QQ 通道；插件市场安装「QQ 渠道设置」只装扫码界面，扫码后写原生 `[channels.qq.default]` 并自动重启内核。

## 本地构建与运行

```bash
# GitHub 或 Gitee 克隆皆可
git clone --depth 1 https://gitee.com/ikyz/xiaoman.git   # 国内推荐
# git clone --depth 1 https://github.com/xiaomancv/xiaoman.git
cd xiaoman/releases/docker
docker compose up -d --build
docker compose logs -f
```

或手动：

```bash
docker build -t xiaoman:latest -f Dockerfile .
docker run -d --name xiaoman --restart unless-stopped -p 42717:42717 -v xiaoman-data:/opt/xiaoman-data xiaoman:latest
```

arm64 主机直接在本机构建即可（Dockerfile 按 manifest `alts` 或架构感知下载；当前默认 UPDATES_URL 已指向 Gitee）。

## 数据与端口

- 卷 `xiaoman-data` → 容器内 `/opt/xiaoman-data`：配置（`.zeroclaw`）、网关会话（`auth-gateway`）、日志（`logs`）。更新或重建容器不丢。
- 容器内三个端口 42617 / 4430 / 42717，被占用时 entrypoint 自动顺延并打印；宿主机只需映射网关（默认 42717）。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `ZEROCLAW_PORT` | 42617 | 内核端口 |
| `AUTH_GATEWAY_PORT` | 42717 | 网关端口 |
| `MAGPIE_PORT` | 4430 | magpie 端口 |
| `XIAOMAN_BIND_HOST` | 0.0.0.0 | 监听地址 |
| `MAGPIE_WEB_KEY` | 空 | 留空时首次启动生成并持久化到数据卷 `.env`，之后重启/重建容器复用同一个；需自己指定时填 16+ 位 |

## 双源构建

```bash
# Gitee（默认，国内稳）
docker build --build-arg UPDATES_URL=https://gitee.com/ikyz/xiaoman/raw/main/updates -t xiaoman:latest .

# GitHub
docker build --build-arg UPDATES_URL=https://raw.githubusercontent.com/xiaomancv/xiaoman/main/updates -t xiaoman:latest .
```

内核兜底默认 `kernel-x86-15` Release；换内核用
`--build-arg KERNEL_URL=... --build-arg KERNEL_SHA256=...`。容器内热更源写在数据卷 `update.conf`，可在「设置 → 关于」改成 GitHub 或 Gitee。

## 首次使用

打开 `http://<宿主机>:42717`，首次要填「一次性配对码」。配对码来自内核 gateway 的设备配对机制，不是图形界面专属：裸机安装脚本会直接打印，Docker 容器首次启动也会打印到 `docker logs`。

```bash
docker logs xiaoman
```

看到 `X-Pairing-Code: <码>` 后填进网页，一次性生效，10 分钟内有效。配对码只在首次启动自动打印一次，重开容器不会重复生成，避免把还没用的码顶掉。

如果码已过期或没看到，手动生成新码（必须用绝对 `--config-dir`，否则 CLI 会把默认 `./.zeroclaw` 拼到 HOME 后面报「No gateway admin token」）：

```bash
docker exec xiaoman bash -lc 'cd /opt/xiaoman && HOME=/opt/xiaoman-data/.zeroclaw ./bin/zeroclaw --config-dir /opt/xiaoman-data/.zeroclaw gateway get-paircode --new --port 42617'
```

若改过 `ZEROCLAW_PORT`，把 `--port 42617` 换成实际内核端口。

然后设置登录密码 → 设置模型 API → 「设置 → 关于」填更新源。

## 热更新在容器里的行为

- 「下载更新」只暂存到程序目录旁的 `.update-pending`。
- 「重启生效」在容器内会覆盖 `/opt/xiaoman/app` 并尝试重启进程；容器由 entrypoint 前台托管，直接重启容器更直观：
  ```bash
  docker compose restart
  ```
  若客户在控制台点了「重启生效」导致容器内进程退出，`docker compose ps` 显示退出时执行一次 `docker compose up -d` 即可，数据全在卷里。
