# 小满 Linux 安装

支持 x86-64 的 Debian 12/13、Ubuntu 22.04/24.04（glibc ≥ 2.34）。内核是 musl 静态编译，不依赖系统 glibc 版本。root 权限，能联网 apt。

## 一键安装

```bash
curl -fsSL https://raw.githubusercontent.com/xiaomancv/xiaoman/main/releases/linux/install.sh | sudo bash
```

脚本做的事：

1. 从仓库 `updates/` 拉 `VERSION` 和 `manifest.json`，按清单逐个下载程序文件并校验 SHA256，任何文件不符就重下，三次失败即中止。
2. 拉下来的是插件根目录 `/opt/xiaoman/app`（`bin/`、`gateway/`、`web/`、`scripts/`、`config.toml.example`、`VERSION`）。
3. 转交包内 `scripts/install.sh` 做依赖安装、端口探测、首次配置生成、开机自启。

下载量约 142MB（内核 75MB + magpie 67MB），国内直连 GitHub raw 可能很慢，可加镜像前缀或改用 Releases 整包。

## 常用参数

```bash
# 指定更新源（内网镜像）
curl -fsSL .../install.sh | sudo bash -s -- -u https://mirror.example/xiaoman/updates/

# 指定数据目录
curl -fsSL .../install.sh | sudo bash -s -- -d /data/xiaoman

# 环境变量覆盖端口与自启
sudo XIAOMAN_UPDATE_URL=https://mirror.example/xiaoman/updates/ \
     ZEROCLAW_PORT=12617 AUTH_GATEWAY_PORT=12717 MAGPIE_PORT=14430 \
     XIAOMAN_AUTOSTART=1 bash install.sh
```

## 装完之后

- 默认对外端口 `42717`（网关），被占用时从 42717 起顺延，实际端口看安装输出或 `/opt/xiaoman/.env`。
- 首次打开 `http://<服务器IP>:42717`，设置 10 位以上登录密码。
- 「设置 → 模型」填自己的 API（OpenAI 兼容 / Anthropic / Ollama 均可）。
- 「设置 → 关于」把更新地址改成仓库 `updates/` 的 raw 地址，之后就能收到热更新提示。

## 端口与防火墙

| 端口 | 绑定 | 说明 |
| --- | --- | --- |
| 42717 | 0.0.0.0 | 控制台网关，唯一需要对外开放 |
| 42617 | 127.0.0.1 | 内核 API，网关代理 |
| 4430 | 127.0.0.1 | magpie 网页后台，网关 `/magpie-web/` 反代 |

只放行网关端口。生产环境建议前面再加一层 nginx + HTTPS。

## 卸载

```bash
systemctl stop xiaoman && systemctl disable xiaoman
rm -rf /opt/xiaoman
# 无 systemd 时删 crontab @reboot 那行
```

## 文件清单（updates/ 目录）

| 路径 | 作用 |
| --- | --- |
| `VERSION` | 当前版本号 |
| `manifest.json` | 全量文件清单：`path`/`sha256`/`size` |
| `bin/zeroclaw` | 内核（musl 静态） |
| `bin/magpie` | 额度/路由/供应商后台 |
| `gateway/auth-gateway.js` | 密码登录网关（零 npm 依赖） |
| `web/`（含 `assets/`、`_app/assets/` 三副本） | 定制控制台前端 |
| `scripts/` | install / update / make-manifest / docker-entrypoint |
| `config.toml.example` | 内核配置模板（全部密钥/配对为空） |

换一个更新源时，客户机 `/opt/xiaoman/update.conf` 里改 `XIAOMAN_UPDATE_URL` 即可，不需要重装。
