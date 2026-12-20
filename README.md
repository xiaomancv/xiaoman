# 小满（xiaoman）

小满是一套自托管的个人 AI agent 发行版，基于 ZeroClaw 内核做了定制：中文控制台、密码登录网关、magpie 额度/路由后台、插件市场、热更新。支持 **x86-64 / arm64（armbian）Linux、Docker、Windows（WSL2 / Docker Desktop）**。模型 API 由客户自己填。

发行包内置的原生内核已包含 QQ 通道（`[channels.qq.default]`）。插件市场里的「QQ 渠道设置」只提供扫码/手填界面，扫码成功后凭据直接写进原生配置并重启内核，不依赖 WASM 插件。

仓库同时承担三件事：**热更新源**、**插件市场源**、**各系统安装说明与源文件**。GitHub 与 Gitee（`ikyz/xiaoman` 同步）内容一致，**从哪边安装，热更新就走哪边**。

## 目录

| 路径 | 用途 |
| --- | --- |
| `updates/` | 热更新源。`VERSION` + `manifest.json` + 全部程序文件，客户机 `update.conf` 指向本目录即自动发现新版本 |
| `plugins/manifest.json` | 插件市场清单，控制台「插件 → 发现」填这个地址即可列出可装插件 |
| `releases/linux/` | Linux 裸机安装说明与一键脚本（x86-64 + arm64/armbian） |
| `releases/docker/` | Docker / docker compose 部署 |
| `releases/windows/` | Windows 侧说明（WSL2 / Docker Desktop / 浏览器接入） |
| `docs/` | 安装文档、开发文档、热更新与插件格式说明 |

## 双源地址

| 用途 | GitHub | Gitee |
| --- | --- | --- |
| 热更新源 `updates/` | `https://raw.githubusercontent.com/xiaomancv/xiaoman/main/updates/` | `https://gitee.com/ikyz/xiaoman/raw/main/updates/` |
| 插件市场 | `https://raw.githubusercontent.com/xiaomancv/xiaoman/main/plugins/manifest.json` | `https://gitee.com/ikyz/xiaoman/raw/main/plugins/manifest.json` |
| Linux 一键安装 | `https://raw.githubusercontent.com/xiaomancv/xiaoman/main/releases/linux/install.sh` | `https://gitee.com/ikyz/xiaoman/raw/main/releases/linux/install.sh` |

大二进制（内核 / magpie）仍走 GitHub Releases + `gh-proxy.com` / `ghproxy.net` 镜像，两边安装脚本共用。

## Docker 一条命令跑

从 [Releases](https://github.com/xiaomancv/xiaoman/releases) 下载最新的 `xiaoman-docker-<版本>.tar.gz`（以 Releases 页实际 tag 为准）：

```bash
docker load -i xiaoman-docker-<版本>.tar.gz
docker run -d --name xiaoman --restart unless-stopped -p 42717:42717 -v xiaoman-data:/opt/xiaoman-data ghcr.io/xiaomancv/xiaoman:<版本>
```

也可自行从源码构建，详见 [releases/docker/README.md](releases/docker/README.md)。

## 一键安装（Linux x86-64 / arm64 / armbian）

```bash
# 从 GitHub 装（更新走 GitHub）
curl -fsSL https://raw.githubusercontent.com/xiaomancv/xiaoman/main/releases/linux/install.sh | sudo bash

# 从 Gitee 装（更新走 Gitee，国内推荐）
curl -fsSL https://gitee.com/ikyz/xiaoman/raw/main/releases/linux/install.sh | sudo bash
```

脚本自动探测 `uname -m`（`x86_64` / `aarch64`），按 `manifest.json` 的 `alts` 下载对应架构的内核与 magpie 并校验 SHA256。也可 `-s gitee|github|auto` 指定更新源、`-u <地址>` 完全自定义。

详细步骤、端口、依赖、开机自启、密码与模型配置见 [releases/linux/README.md](releases/linux/README.md)。

## Windows

见 [releases/windows/README.md](releases/windows/README.md)：WSL2 跑 Linux 安装脚本、Docker Desktop 构建、或只用浏览器访问远程 Linux 服务器。

## 热更新

- 更新源 = 本仓库 `updates/` 目录（GitHub 或 Gitee，与安装入口一致）
- 客户端控制台「设置 → 关于」里填更新地址，或安装时传 `-u <地址>` 写入 `/opt/xiaoman/update.conf`
- 流程：前端提示有新版 → 下载只暂存 → 客户点「重启生效」才停服覆盖并重启，失败自动回滚
- 发新版：新程序放进 `updates/`，改 `updates/VERSION`，跑 `bash updates/scripts/make-manifest.sh updates` 重新生成 manifest，**GitHub 与 Gitee 都要 push**

格式细节见 [docs/热更新格式.md](docs/热更新格式.md)。

## 插件

控制台「插件 → 发现」里把市场源填成 Gitee 或 GitHub 的 `plugins/manifest.json` 即可。清单格式：

```json
{
  "plugins": [
    {
      "name": "example.wasm",
      "description": "示例插件",
      "version": "0.1.0",
      "url": "https://gitee.com/ikyz/xiaoman/raw/main/plugins/example.wasm",
      "sha256": "<64 位 hex>"
    }
  ]
}
```

单文件上限 64MB，清单里写了 sha256 就强校验。格式见 [docs/插件格式.md](docs/插件格式.md)。

## 端口与数据

| 端口 | 服务 |
| --- | --- |
| 42717 | 控制台网关（对外唯一入口，被占用自动顺延） |
| 42617 | 内核 API，只绑 127.0.0.1 |
| 4430 | magpie 网页后台，只绑 127.0.0.1，经网关 `/magpie-web/` 反代 |

程序在 `/opt/xiaoman/app`，配置与会话在 `/opt/xiaoman/.zeroclaw`，网关数据在 `/opt/xiaoman/auth-gateway`。热更新只动程序目录，客户密码、模型 Key、会话、端口全部保留。

## 文档

- [安装文档](docs/安装文档.md)
- [开发文档](docs/开发文档.md)
- [热更新格式](docs/热更新格式.md)
- [插件格式](docs/插件格式.md)

## 许可

见 [LICENSE](LICENSE)。
