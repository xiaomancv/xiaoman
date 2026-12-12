# 小满 Docker 部署

镜像基于 `debian:12-slim`，构建时从仓库 `updates/` 拉程序并按 `manifest.json` 校验 SHA256。不需要本地预下载 142MB bin。

## 一条命令直接跑（推荐）

预构建镜像发布在 GitHub Releases（`xiaoman-docker-<版本>.tar.gz`，由 Actions 维护或手动上传）：

```bash
docker load -i xiaoman-docker-20261211.13.tar.gz
docker run -d --name xiaoman -p 42717:42717 -v xiaoman-data:/opt/xiaoman-data ghcr.io/xiaomancv/xiaoman:20261211.13
```

打开 `http://<宿主机>:42717` 即可开始配置。

## 本地构建与运行

```bash
git clone --depth 1 https://github.com/xiaomancv/xiaoman.git
cd xiaoman/releases/docker
docker compose up -d --build
docker compose logs -f
```

或手动：

```bash
docker build -t xiaoman:latest -f Dockerfile .
docker run -d --name xiaoman -p 42717:42717 -v xiaoman-data:/opt/xiaoman-data xiaoman:latest
```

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
| `MAGPIE_WEB_KEY` | 空 | 留空自动生成；需固定填 16+ 位 |

## 换镜像加速构建

```bash
docker build --build-arg UPDATES_URL=https://github.com/xiaomancv/xiaoman/raw/main/updates -t xiaoman:latest .
```

## 首次使用

打开 `http://<宿主机>:42717` → 设置登录密码 → 设置模型 API → 「设置 → 关于」填更新源。

## 热更新在容器里的行为

- 「下载更新」只暂存到程序目录旁的 `.update-pending`。
- 「重启生效」在容器内会覆盖 `/opt/xiaoman/app` 并尝试重启进程；容器由 entrypoint 前台托管，直接重启容器更直观：
  ```bash
  docker compose restart
  ```
  若客户在控制台点了「重启生效」导致容器内进程退出，`docker compose ps` 显示退出时执行一次 `docker compose up -d` 即可，数据全在卷里。
