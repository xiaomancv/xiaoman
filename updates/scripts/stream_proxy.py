#!/usr/bin/env python3
"""小满 openminds 流式转换代理。

某些上游（openminds.one）只接受 Responses API 且强制 stream=true，而
ZeroClaw 内核的 responses 协议路径不会合并 provider_extra，真实 turn 发出的
请求恒为 stream=false，于是被上游以 stream_required 拒绝。

本代理做两件事：
  1. 转发请求时注入 stream=true；
  2. 把上游返回的 SSE 事件流聚合成一个完整的 response JSON 再返回给内核。

上游地址与端口走环境变量，默认 openminds。
"""

import json
import os
import re
import sys
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

UPSTREAM = os.environ.get("PROXY_UPSTREAM", "https://openminds.one").rstrip("/")
PORT = int(os.environ.get("PROXY_PORT", "9801"))
UA = os.environ.get(
    "PROXY_UA",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
)
TIMEOUT = int(os.environ.get("PROXY_TIMEOUT", "600"))

# 上游基址可能自带版本段（https://x/v1），而内核请求路径也带版本段
# （/v1/responses）。直接拼接会变成 /v1/v1/responses —— 上游 404。
# 所以拆成「根地址 + 版本段」，转发时用上游自己的版本段（没有才用请求里的）。
VERSION_RE = re.compile(r"^(.*?)(/v\d+[a-z0-9]*)?$", re.IGNORECASE)


def split_upstream(base):
    """把上游基址拆成 (根地址, 版本段)。版本段带前导斜杠，没有则为空串。"""
    root, version = VERSION_RE.match(base).groups()
    return root, version or ""


def split_path(path):
    """把请求路径拆成 (版本段, 端点)。端点一定带前导斜杠。"""
    clean = path.split("?", 1)[0]
    m = re.match(r"^(/v\d+[a-z0-9]*)?(.*)$", clean, re.IGNORECASE)
    version, endpoint = m.group(1) or "", m.group(2) or "/"
    return version, endpoint


def read_json_body(handler):
    length = int(handler.headers.get("Content-Length") or 0)
    if not length:
        return {}
    return json.loads(handler.rfile.read(length).decode("utf-8"))


def sse_events(raw_lines):
    """从 SSE 字节流里取出 (event_name, data_json) 序列。"""
    event_name = None
    for raw in raw_lines:
        line = raw.decode("utf-8", "replace").strip()
        if not line:
            event_name = None
            continue
        if line.startswith("event:"):
            event_name = line[len("event:"):].strip()
        elif line.startswith("data:"):
            payload = line[len("data:"):].strip()
            if payload == "[DONE]":
                continue
            try:
                yield event_name, json.loads(payload)
            except json.JSONDecodeError:
                continue


def collect_text(chunks):
    """从 output_text.delta 事件里拼出完整文本。"""
    parts = []
    for name, data in chunks:
        if name != "response.output_text.delta":
            continue
        delta = data.get("delta")
        if isinstance(delta, str):
            parts.append(delta)
    return "".join(parts)


def build_response(completed, text, model):
    """组装成内核能解析的 response JSON。"""
    if isinstance(completed, dict) and completed.get("response"):
        resp = completed["response"]
    elif isinstance(completed, dict) and completed.get("id"):
        resp = completed
    else:
        resp = {}

    resp.setdefault("object", "response")
    resp.setdefault("status", "completed")
    resp.setdefault("model", model)

    output = resp.get("output")
    if not isinstance(output, list) or not output:
        resp["output"] = [
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": text}],
            }
        ]
    else:
        for item in output:
            if not isinstance(item, dict):
                continue
            if item.get("type") != "message":
                continue
            content = item.get("content")
            if not isinstance(content, list):
                content = []
            has_text = any(
                isinstance(c, dict) and c.get("type") == "output_text" for c in content
            )
            if not has_text:
                content.append({"type": "output_text", "text": text})
            item["content"] = content

    resp["output_text"] = text
    return resp


def upstream_url(path):
    # 上游基址可能自带版本段，请求路径也可能带 —— 只保留一份，
    # 否则会拼出 /v1/v1/responses 这种上游不认的路径。
    # 上游没带版本段时沿用请求里的（openminds 就是这种：基址 https://openminds.one，
    # 端点却在 /v1/responses）。
    root, base_version = split_upstream(UPSTREAM)
    request_version, endpoint = split_path(path)
    query = ("?" + path.split("?", 1)[1]) if "?" in path else ""
    return f"{root}{base_version or request_version}{endpoint}{query}"


def proxy_upstream(path, body, headers):
    url = upstream_url(path)
    payload = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=payload, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("User-Agent", UA)
    auth = headers.get("authorization") or headers.get("Authorization")
    if auth:
        req.add_header("Authorization", auth)
    return urllib.request.urlopen(req, timeout=TIMEOUT)


def handle(handler):
    try:
        body = read_json_body(handler)
    except (ValueError, OSError):
        handler.send_error(400, "invalid JSON body")
        return

    if not isinstance(body, dict):
        body = {}

    # 内核不合并 provider_extra，这里强制开启流式。
    body["stream"] = True

    try:
        resp = proxy_upstream(handler.path, body, handler.headers)
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", "replace")
        handler.send_response(err.code)
        handler.send_header("Content-Type", "application/json")
        handler.end_headers()
        handler.wfile.write(detail.encode("utf-8"))
        return
    except urllib.error.URLError as err:
        handler.send_response(502)
        handler.send_header("Content-Type", "application/json")
        handler.end_headers()
        handler.wfile.write(
            json.dumps({"error": {"message": f"upstream unreachable: {err}"}}).encode()
        )
        return

    raw = resp.read()
    text = ""
    completed = None
    for name, data in sse_events(raw.split(b"\n")):
        if name == "response.completed":
            completed = data
        elif name == "response.output_text.delta":
            delta = data.get("delta")
            if isinstance(delta, str):
                text += delta

    if not text:
        text = collect_text(
            sse_events(raw.split(b"\n"))
        )

    model = body.get("model") or ""
    payload = json.dumps(build_response(completed, text, model)).encode("utf-8")
    handler.send_response(200)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(payload)))
    handler.end_headers()
    handler.wfile.write(payload)


def handle_get(handler):
    """GET 原样转发给上游（主要是 /v1/models）。

    控制台的「获取模型」会对当前接口地址发 GET /v1/models。供应商接入本机
    流式代理后接口地址就是 127.0.0.1:9801，代理得把这类只读请求转给真实上游，
    否则会落到 BaseHTTPRequestHandler 默认的 501 HTML。
    """
    url = upstream_url(handler.path)
    req = urllib.request.Request(url, method="GET")
    req.add_header("User-Agent", UA)
    auth = handler.headers.get("authorization") or handler.headers.get("Authorization")
    if auth:
        req.add_header("Authorization", auth)
    try:
        resp = urllib.request.urlopen(req, timeout=TIMEOUT)
    except urllib.error.HTTPError as err:
        detail = err.read()
        ctype = err.headers.get("Content-Type") or "application/json"
        handler.send_response(err.code)
        handler.send_header("Content-Type", ctype)
        handler.send_header("Content-Length", str(len(detail)))
        handler.end_headers()
        handler.wfile.write(detail)
        return
    except urllib.error.URLError as err:
        payload = json.dumps({"error": {"message": f"upstream unreachable: {err}"}}).encode()
        handler.send_response(502)
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(payload)))
        handler.end_headers()
        handler.wfile.write(payload)
        return
    raw = resp.read()
    ctype = resp.headers.get("Content-Type") or "application/json"
    handler.send_response(resp.status)
    handler.send_header("Content-Type", ctype)
    handler.send_header("Content-Length", str(len(raw)))
    handler.end_headers()
    handler.wfile.write(raw)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        handle_get(self)

    def do_POST(self):
        handle(self)

    def log_message(self, fmt, *args):
        sys.stderr.write("[stream-proxy] " + (fmt % args) + "\n")


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    sys.stderr.write(f"[stream-proxy] listening on 127.0.0.1:{PORT} -> {UPSTREAM}\n")
    server.serve_forever()
