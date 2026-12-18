# 小满 Docker 镜像：Debian 12 底 + Node + magpie web 运行库 + musl 静态内核
# 构建时从仓库 updates/ 拉程序并按 manifest.json 校验 SHA256（不依赖本地 142MB bin），
# bin 两个大文件从 GitHub Releases 拉（manifest 条目自带 url）。
# 构建（在 releases/docker 目录下）：docker build -t xiaoman:latest -f Dockerfile .
# 双源可换：
#   GitHub: --build-arg UPDATES_URL=https://raw.githubusercontent.com/xiaomancv/xiaoman/main/updates
#   Gitee:  --build-arg UPDATES_URL=https://gitee.com/ikyz/xiaoman/raw/main/updates
FROM debian:12-slim

ARG UPDATES_URL=https://gitee.com/ikyz/xiaoman/raw/main/updates
# 兜底用的 Release：manifest 里没有 bin 条目时才走这里。
# x86-64 的 magpie 目前只有这个 tag 有产物；arm64 走 multiarch-assets-20261218。
ARG RELEASE_TAG=20261211.1
# 内核兜底（manifest 没带 bin/zeroclaw 时用）；默认 vision 内核，与 make-manifest 一致
ARG KERNEL_URL=https://github.com/xiaomancv/xiaoman/releases/download/native-qq-vision-kernel-20261217/zeroclaw-qq-vision-musl
ARG KERNEL_SHA256=dad3ef07b1c8a1aef4bde5edef1237247af9339bee6051570171917f184c52df

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends \
      nodejs python3 ca-certificates curl openssl procps iproute2 tar \
      libgtk-3-0 libwebkit2gtk-4.1-0 libwayland-client0 libx11-6 \
    && rm -rf /var/lib/apt/lists/* \
    && node -v

# 按 manifest 逐文件下载并校验；条目自带 url 时优先用它；bin 的 alts 按容器架构选用。
RUN set -eux; \
    mkdir -p /tmp/u /opt/xiaoman; \
    curl -fsSL --retry 5 --max-time 600 "$UPDATES_URL/VERSION" -o /tmp/u/VERSION; \
    curl -fsSL --retry 5 --max-time 600 "$UPDATES_URL/manifest.json" -o /tmp/u/manifest.json; \
    ARCH="$(uname -m)"; \
    case "$ARCH" in aarch64|arm64) ARCH=arm64;; *) ARCH=x86;; esac; \
    XM_ARCH="$ARCH" python3 -c "
import json,os
arch=os.environ.get('XM_ARCH','x86')
d=json.load(open('/tmp/u/manifest.json'))
for f in d['files']:
    sha,url=f['sha256'],f.get('url','')
    for alt in f.get('alts') or []:
        if isinstance(alt,dict) and alt.get('arch')==arch:
            sha=alt.get('sha256',sha); url=alt.get('url',url); break
    print(f['path']+'\t'+sha+'\t'+url)
" > /tmp/u/list; \
    cd /opt/xiaoman; \
    while IFS="$(printf '\t')" read -r rel sha furl; do \
      mkdir -p "$(dirname "$rel")"; \
      if [ -n "$furl" ]; then src="$furl"; else src="$UPDATES_URL/$rel"; fi; \
      curl -fsSL --retry 5 --max-time 1800 -C - "$src" -o "$rel"; \
      echo "$sha  $rel" | sha256sum -c -; \
    done < /tmp/u/list; \
    rm -rf /tmp/u

# 内核/magpie 兜底：manifest 没带齐时按构建参数与架构下载并校验。
RUN set -eux; mkdir -p /opt/xiaoman/bin; \
    ARCH="$(uname -m)"; \
    case "$ARCH" in aarch64|arm64) ARCH=arm64;; *) ARCH=x86;; esac; \
    if [ ! -s /opt/xiaoman/bin/zeroclaw ]; then \
      if [ "$ARCH" = arm64 ]; then \
        KURL="${KERNEL_ARM64_URL:-https://github.com/xiaomancv/xiaoman/releases/download/multiarch-assets-20261218/zeroclaw-aarch64-musl}"; \
        KSHA="${KERNEL_ARM64_SHA256:-829352b58aed2b34f7da6e2f3e2333af7bae8d0f427b6cd5aed324ceffffbb4a}"; \
      else \
        KURL="$KERNEL_URL"; KSHA="$KERNEL_SHA256"; \
      fi; \
      curl -fsSL --retry 5 --max-time 1800 -o /opt/xiaoman/bin/zeroclaw "$KURL"; \
      echo "$KSHA  /opt/xiaoman/bin/zeroclaw" | sha256sum -c -; \
    fi; \
    if [ ! -s /opt/xiaoman/bin/magpie ]; then \
      if [ "$ARCH" = arm64 ]; then \
        curl -fsSL --retry 5 --max-time 1800 -o /opt/xiaoman/bin/magpie \
          "https://github.com/xiaomancv/xiaoman/releases/download/multiarch-assets-20261218/magpie-linux-arm64"; \
        echo "15467589d107134bee3f12fdfdd84ae1c4a73fea787d18bca1f3c214533bdf89  /opt/xiaoman/bin/magpie" | sha256sum -c -; \
      else \
        curl -fsSL --retry 5 --max-time 1800 -o /opt/xiaoman/bin/magpie \
          "https://github.com/xiaomancv/xiaoman/releases/download/${RELEASE_TAG}/magpie"; \
        echo "0437a28db14f67cf679f95191865d24b3a068358286a234877d292e2ec461731  /opt/xiaoman/bin/magpie" | sha256sum -c -; \
      fi; \
    fi; \
    chmod +x /opt/xiaoman/bin/*

COPY docker-entrypoint.sh /opt/xiaoman/entrypoint.sh
RUN chmod +x /opt/xiaoman/entrypoint.sh

# 内核 42617 / magpie 4430 / 网关 42717；只暴露网关，magpie 走网关反代
EXPOSE 42717 42617 4430
VOLUME ["/opt/xiaoman-data"]
ENTRYPOINT ["/opt/xiaoman/entrypoint.sh"]
