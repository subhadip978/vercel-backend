from __future__ import annotations

import os
import posixpath
from contextlib import asynccontextmanager
from typing import Dict, Optional

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse

from cache import CachedAsset, LRUCache

BUCKET_NAME = os.getenv("BUCKET_NAME", "vercel-clone-590183880281-ap-south-1-an")
AWS_REGION = os.getenv("AWS_REGION", "ap-south-1")
BASE_DOMAIN = os.getenv("BASE_DOMAIN", "localhost").lower().strip()
INDEX_CACHE_TTL_SEC = int(os.getenv("INDEX_CACHE_TTL_SEC", "10"))
ASSET_CACHE_TTL_SEC = int(os.getenv("ASSET_CACHE_TTL_SEC", "3600"))

STATIC_ASSET_EXTENSIONS = frozenset(
    {
        ".js", ".mjs", ".css", ".map", ".json", ".png", ".jpg", ".jpeg",
        ".gif", ".svg", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".eot",
        ".mp4", ".webm", ".txt", ".xml",
    }
)

STRIP_RESPONSE_HEADERS = frozenset(
    {"connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length", "server", "date"}
)

asset_cache = LRUCache()
http_client: Optional[httpx.AsyncClient] = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    global http_client
    http_client = httpx.AsyncClient(
        follow_redirects=False,
        timeout=httpx.Timeout(20.0, connect=5.0),
        limits=httpx.Limits(max_connections=500, max_keepalive_connections=100),
    )
    print(
        f"[S3-Proxy] FastAPI Reverse Proxy started (bucket={BUCKET_NAME}, region={AWS_REGION}, base_domain={BASE_DOMAIN})",
        flush=True,
    )
    try:
        yield
    finally:
        if http_client is not None:
            await http_client.aclose()


app = FastAPI(title="S3 Static Reverse Proxy", docs_url=None, redoc_url=None, lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=500)


def resolve_subdomain(request: Request) -> Optional[str]:
    raw = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
    host = raw.split(",")[0].strip().lower()
    if ":" in host and not host.startswith("["):
        host = host.split(":", 1)[0]

    if not host or host in {"localhost", "127.0.0.1"}:
        return None

    for suffix in (f".{BASE_DOMAIN}", ".localhost"):
        if host.endswith(suffix):
            prefix = host[: -len(suffix)]
            return prefix.split(".")[0] if prefix else None

    parts = host.split(".")
    return parts[0] if len(parts) > 2 else None


def filter_s3_headers(headers: httpx.Headers, is_html: bool) -> Dict[str, str]:
    clean = {
        k: v
        for k, v in headers.items()
        if k.lower() not in STRIP_RESPONSE_HEADERS and not k.lower().startswith("x-amz-")
    }
    clean["Cache-Control"] = "no-cache, must-revalidate" if is_html else "public, max-age=31536000, immutable"
    clean["X-Content-Type-Options"] = "nosniff"
    return clean


def cached_response(cached: CachedAsset, method: str) -> Response:
    return Response(
        content=b"" if method == "HEAD" else cached.content,
        status_code=200,
        media_type=cached.content_type,
        headers={**cached.headers, "X-Proxy-Cache": "HIT"},
    )


@app.get("/__proxy_health")
async def proxy_health() -> JSONResponse:
    return JSONResponse(
        {"status": "ok", "bucket": BUCKET_NAME, "region": AWS_REGION, "cache": asset_cache.stats()}
    )


@app.post("/__proxy_cache/purge/{subdomain}")
async def purge_subdomain_cache(subdomain: str) -> JSONResponse:
    removed = asset_cache.purge_prefix(f"{subdomain}:")
    return JSONResponse({"status": "purged", "subdomain": subdomain, "entries_removed": removed})


@app.api_route("/{full_path:path}", methods=["GET", "HEAD"])
async def serve_static_site(request: Request, full_path: str) -> Response:
    subdomain = resolve_subdomain(request)
    if not subdomain:
        return PlainTextResponse("400 Bad Request - Missing project subdomain", status_code=400)

    raw_path = "/" + full_path.lstrip("/")
    normalized = posixpath.normpath(raw_path)
    if not normalized.startswith("/"):
        normalized = "/" + normalized

    target_path = "/index.html" if normalized == "/" else normalized
    if raw_path.endswith("/") and target_path != "/index.html":
        target_path = f"{target_path}/index.html"

    cached = asset_cache.get(f"{subdomain}:{target_path}")
    if cached is not None:
        return cached_response(cached, request.method)

    assert http_client is not None
    s3_base = f"https://{BUCKET_NAME}.s3.{AWS_REGION}.amazonaws.com/__outputs/{subdomain}"

    try:
        upstream = await http_client.get(f"{s3_base}{target_path}")
    except httpx.RequestError as exc:
        print(f"[S3-Proxy] Upstream S3 error for {s3_base}{target_path}: {exc}", flush=True)
        return PlainTextResponse("502 Bad Gateway - Upstream S3 error", status_code=502)

    # SPA / React Router fallback: serve index.html on 403/404 for non-asset routes
    is_asset = target_path.startswith("/assets/") or posixpath.splitext(target_path.lower())[1] in STATIC_ASSET_EXTENSIONS
    used_spa_fallback = False

    if upstream.status_code in (403, 404) and not is_asset:
        target_path = "/index.html"
        cached_index = asset_cache.get(f"{subdomain}:{target_path}")
        if cached_index is not None:
            return cached_response(cached_index, request.method)

        try:
            upstream = await http_client.get(f"{s3_base}/index.html")
            used_spa_fallback = True
        except httpx.RequestError as exc:
            print(f"[S3-Proxy] Fallback S3 error for {subdomain}: {exc}", flush=True)
            return PlainTextResponse("502 Bad Gateway - Upstream S3 error", status_code=502)

    if upstream.status_code in (403, 404):
        return PlainTextResponse("404 Not Found", status_code=404)
    if upstream.status_code >= 500:
        return PlainTextResponse("502 Bad Gateway", status_code=502)

    content_type = upstream.headers.get("content-type", "application/octet-stream")
    is_html = target_path.endswith(".html") or "text/html" in content_type.lower()
    resp_headers = filter_s3_headers(upstream.headers, is_html=is_html)
    resp_headers["X-Proxy-Cache"] = "MISS"
    if used_spa_fallback:
        resp_headers["X-SPA-Fallback"] = "true"

    body = upstream.content
    if upstream.status_code == 200:
        ttl = INDEX_CACHE_TTL_SEC if is_html else ASSET_CACHE_TTL_SEC
        asset_cache.set(f"{subdomain}:{target_path}", body, content_type, resp_headers, ttl_seconds=ttl)

    return Response(
        content=b"" if request.method == "HEAD" else body,
        status_code=upstream.status_code,
        media_type=content_type,
        headers=resp_headers,
    )
