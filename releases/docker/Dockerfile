# 小满 Docker 镜像：Debian 12 底 + Node + magpie web 运行库 + musl 静态内核
# 构建时从仓库 updates/ 拉程序并按 manifest.json 校验 SHA256（不依赖本地 142MB bin），
# bin 两个大文件从 GitHub Releases 拉。
# 构建（在 releases/docker 目录下）：docker build -t xiaoman:latest -f Dockerfile .
# 可换源：--build-arg UPDATES_URL=https://github.com/xiaomancv/xiaoman/raw/main/updates
FROM debian:12-slim

ARG UPDATES_URL=https://raw.githubusercontent.com/xiaomancv/xiaoman/main/updates
ARG RELEASE_TAG=20261211.1
# 原生流式 QQ 内核（manifest 里 bin/zeroclaw 条目也会带同样的 url/sha，二者保持同源）
ARG KERNEL_URL=https://github.com/xiaomancv/xiaoman/releases/download/native-stream-kernel-20261213/zeroclaw-native-stream-qq-musl
ARG KERNEL_SHA256=55135701957218888efafee8cd11dc4f604e5b77b797e2ce502d5981dda70639

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends \
      nodejs python3 ca-certificates curl openssl procps iproute2 tar \
      libgtk-3-0 libwebkit2gtk-4.1-0 libwayland-client0 libx11-6 \
    && rm -rf /var/lib/apt/lists/* \
    && node -v

# 按 manifest 逐文件下载并校验；条目自带 url（如 bin/zeroclaw 指向 Release）时优先用它。
RUN set -eux; \
    mkdir -p /tmp/u /opt/xiaoman; \
    curl -fsSL --retry 5 --max-time 600 "$UPDATES_URL/VERSION" -o /tmp/u/VERSION; \
    curl -fsSL --retry 5 --max-time 600 "$UPDATES_URL/manifest.json" -o /tmp/u/manifest.json; \
    python3 -c "import json;print('\n'.join(f['path']+'\t'+f['sha256']+'\t'+f.get('url','') for f in json.load(open('/tmp/u/manifest.json'))['files']))" > /tmp/u/list; \
    cd /opt/xiaoman; \
    while IFS="$(printf '\t')" read -r rel sha furl; do \
      mkdir -p "$(dirname "$rel")"; \
      if [ -n "$furl" ]; then src="$furl"; else src="$UPDATES_URL/$rel"; fi; \
      curl -fsSL --retry 5 --max-time 1800 -C - "$src" -o "$rel"; \
      echo "$sha  $rel" | sha256sum -c -; \
    done < /tmp/u/list; \
    rm -rf /tmp/u

# 内核兜底：manifest 没带 bin/zeroclaw 时按构建参数下载并校验原生 QQ 内核。
RUN set -eux; mkdir -p /opt/xiaoman/bin; \
    if [ ! -s /opt/xiaoman/bin/zeroclaw ]; then \
      curl -fsSL --retry 5 --max-time 1800 -o /opt/xiaoman/bin/zeroclaw "$KERNEL_URL"; \
      echo "$KERNEL_SHA256  /opt/xiaoman/bin/zeroclaw" | sha256sum -c -; \
    fi; \
    curl -fsSL --retry 5 --max-time 1800 -o /opt/xiaoman/bin/magpie \
      "https://github.com/xiaomancv/xiaoman/releases/download/${RELEASE_TAG}/magpie"; \
    chmod +x /opt/xiaoman/bin/*

COPY docker-entrypoint.sh /opt/xiaoman/entrypoint.sh
RUN chmod +x /opt/xiaoman/entrypoint.sh

# 内核 42617 / magpie 4430 / 网关 42717；只暴露网关，magpie 走网关反代
EXPOSE 42717 42617 4430
VOLUME ["/opt/xiaoman-data"]
ENTRYPOINT ["/opt/xiaoman/entrypoint.sh"]
