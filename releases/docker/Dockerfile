# 小满 Docker 镜像：Debian 12 底 + Node + magpie web 运行库 + musl 静态内核
# 构建时从仓库 updates/ 拉程序并按 manifest.json 校验 SHA256（不依赖本地 142MB bin），
# bin 两个大文件从 GitHub Releases 拉。
# 构建（在 releases/docker 目录下）：docker build -t xiaoman:latest -f Dockerfile .
# 可换源：--build-arg UPDATES_URL=https://github.com/xiaomancv/xiaoman/raw/main/updates
FROM debian:12-slim

ARG UPDATES_URL=https://raw.githubusercontent.com/xiaomancv/xiaoman/main/updates
ARG RELEASE_TAG=20261211.1

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends \
      nodejs python3 ca-certificates curl openssl procps iproute2 tar \
      libgtk-3-0 libwebkit2gtk-4.1-0 libwayland-client0 libx11-6 \
    && rm -rf /var/lib/apt/lists/* \
    && node -v

RUN set -eux; \
    mkdir -p /tmp/u /opt/xiaoman; \
    curl -fsSL --retry 5 --max-time 600 "$UPDATES_URL/VERSION" -o /tmp/u/VERSION; \
    curl -fsSL --retry 5 --max-time 600 "$UPDATES_URL/manifest.json" -o /tmp/u/manifest.json; \
    python3 -c "import json;print('\n'.join(f['path']+' '+f['sha256'] for f in json.load(open('/tmp/u/manifest.json'))['files']))" > /tmp/u/list; \
    cd /opt/xiaoman; \
    while read -r rel sha; do \
      mkdir -p "$(dirname "$rel")"; \
      curl -fsSL --retry 5 --max-time 1800 -C - "$UPDATES_URL/$rel" -o "$rel"; \
      echo "$sha  $rel" | sha256sum -c -; \
    done < /tmp/u/list; \
    rm -rf /tmp/u

RUN set -eux; mkdir -p /opt/xiaoman/bin; \
    curl -fsSL --retry 5 --max-time 1800 -o /opt/xiaoman/bin/zeroclaw \
      "https://github.com/xiaomancv/xiaoman/releases/download/${RELEASE_TAG}/zeroclaw"; \
    curl -fsSL --retry 5 --max-time 1800 -o /opt/xiaoman/bin/magpie \
      "https://github.com/xiaomancv/xiaoman/releases/download/${RELEASE_TAG}/magpie"; \
    chmod +x /opt/xiaoman/bin/*

COPY docker-entrypoint.sh /opt/xiaoman/entrypoint.sh
RUN chmod +x /opt/xiaoman/entrypoint.sh

# 内核 42617 / magpie 4430 / 网关 42717；只暴露网关，magpie 走网关反代
EXPOSE 42717 42617 4430
VOLUME ["/opt/xiaoman-data"]
ENTRYPOINT ["/opt/xiaoman/entrypoint.sh"]
