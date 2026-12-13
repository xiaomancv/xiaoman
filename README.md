# 小满（xiaoman）

小满是一套自托管的个人 AI agent 发行版，基于 ZeroClaw 内核做了定制：中文控制台、密码登录网关、magpie 额度/路由后台、插件市场、热更新。一台 x86-64 Linux 服务器装完就能用，模型 API 由客户自己填。

发行包内置的原生内核已包含 QQ 通道（`[channels.qq.default]`）。插件市场里的「QQ 渠道设置」只提供扫码/手填界面，扫码成功后凭据直接写进原生配置并重启内核，不依赖 WASM 插件。

仓库同时承担三件事：**热更新源**、**插件市场源**、**各系统安装说明与源文件**。

## 目录

| 路径 | 用途 |
| --- | --- |
| `updates/` | 热更新源。`VERSION` + `manifest.json` + 全部程序文件，客户机 `update.conf` 指向本目录即自动发现新版本 |
| `plugins/manifest.json` | 插件市场清单，控制台「插件 → 发现」填这个地址即可列出可装插件 |
| `releases/linux/` | Linux 裸机安装说明与一键脚本 |
| `releases/docker/` | Docker / docker compose 部署 |
| `releases/windows/` | Windows 侧说明（WSL2 / Docker Desktop / 浏览器接入） |
| `docs/` | 安装文档、开发文档、热更新与插件格式说明 |

## Docker 一条命令跑

从 [Releases](https://github.com/xiaomancv/xiaoman/releases) 下载最新的 `xiaoman-docker-<版本>.tar.gz`（以 Releases 页实际 tag 为准）：

```bash
docker load -i xiaoman-docker-<版本>.tar.gz
docker run -d --name xiaoman -p 42717:42717 -v xiaoman-data:/opt/xiaoman-data ghcr.io/xiaomancv/xiaoman:<版本>
```

也可自行从源码构建，详见 [releases/docker/README.md](releases/docker/README.md)。

## 一键安装（Linux）

```bash
curl -fsSL https://raw.githubusercontent.com/xiaomancv/xiaoman/main/releases/linux/install.sh | sudo bash
```

脚本先拉 `updates/` 目录（含 142MB 内核与 magpie），按 `manifest.json` 校验 SHA256，通过后解到临时目录再执行安装。慢速网络可改用 Releases 里的整包。

详细步骤、端口、依赖、开机自启、密码与模型配置见 [releases/linux/README.md](releases/linux/README.md)。

## 热更新

- 更新源 = 本仓库 `updates/` 目录，客户机可用
  `https://raw.githubusercontent.com/xiaomancv/xiaoman/main/updates/`
- 客户端控制台「设置 → 关于」里填更新地址，或安装时传 `-u <地址>` 写入 `/opt/xiaoman/update.conf`。
- 流程：前端提示有新版 → 下载只暂存 → 客户点「重启生效」才停服覆盖并重启，失败自动回滚。
- 发新版：新程序放进 `updates/`，改 `updates/VERSION`，跑 `bash updates/scripts/make-manifest.sh updates` 重新生成 manifest，提交推送即可。142MB 二进制在两年不变的情况下可由 GitHub 存储，反复改动建议转 Releases 附件（见文档）。

格式细节见 [docs/热更新格式.md](docs/热更新格式.md)。

## 插件

控制台「插件 → 发现」里把市场源填成
`https://raw.githubusercontent.com/xiaomancv/xiaoman/main/plugins/manifest.json`，
即可看到清单里的插件并一键安装。清单格式：

```json
{
  "plugins": [
    {
      "name": "example.wasm",
      "description": "示例插件",
      "version": "0.1.0",
      "url": "https://raw.githubusercontent.com/xiaomancv/xiaoman/main/plugins/example.wasm",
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
<!-- trigger native stream build -->
