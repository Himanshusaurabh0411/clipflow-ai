"""Minimal Vercel Blob REST client for Python (matching @vercel/blob v13 protocol)."""
import logging
from pathlib import Path
from urllib.parse import urlencode

import httpx

from config import BLOB_READ_WRITE_TOKEN

log = logging.getLogger("clipflow.blob")

BLOB_API_BASE = "https://vercel.com/api/blob"
BLOB_API_VERSION = "13"


def is_blob_enabled() -> bool:
    return bool(BLOB_READ_WRITE_TOKEN)


def _store_id() -> str:
    parts = BLOB_READ_WRITE_TOKEN.split("_")
    return parts[3] if len(parts) > 3 else ""


def _base_headers() -> dict[str, str]:
    headers = {
        "authorization": f"Bearer {BLOB_READ_WRITE_TOKEN}",
        "x-api-version": BLOB_API_VERSION,
    }
    sid = _store_id()
    if sid:
        headers["x-vercel-blob-store-id"] = sid
    return headers


def upload_bytes(
    data: bytes,
    pathname: str,
    content_type: str = "application/octet-stream",
    add_random_suffix: bool = False,
) -> str:
    if not is_blob_enabled():
        raise RuntimeError("BLOB_READ_WRITE_TOKEN is not configured.")
    qs = urlencode({"pathname": pathname.lstrip("/")})
    headers = {
        **_base_headers(),
        "x-vercel-blob-access": "public",
        "x-content-type": content_type,
        "x-add-random-suffix": "1" if add_random_suffix else "0",
        "x-allow-overwrite": "1",
    }
    with httpx.Client(timeout=180.0) as client:
        resp = client.put(f"{BLOB_API_BASE}/?{qs}", content=data, headers=headers)
        resp.raise_for_status()
        return str(resp.json()["url"])


def upload_file(
    local_path: Path,
    pathname: str,
    content_type: str = "application/octet-stream",
    add_random_suffix: bool = False,
) -> str:
    if not is_blob_enabled():
        raise RuntimeError("BLOB_READ_WRITE_TOKEN is not configured.")
    qs = urlencode({"pathname": pathname.lstrip("/")})
    headers = {
        **_base_headers(),
        "x-vercel-blob-access": "public",
        "x-content-type": content_type,
        "x-add-random-suffix": "1" if add_random_suffix else "0",
        "x-allow-overwrite": "1",
        "content-length": str(local_path.stat().st_size),
    }

    def _stream():
        with local_path.open("rb") as fp:
            while chunk := fp.read(1024 * 1024):
                yield chunk

    with httpx.Client(timeout=240.0) as client:
        resp = client.put(f"{BLOB_API_BASE}/?{qs}", content=_stream(), headers=headers)
        resp.raise_for_status()
        return str(resp.json()["url"])


def download_to_file(url: str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=240.0, follow_redirects=True) as client:
        with client.stream("GET", url) as resp:
            resp.raise_for_status()
            with dest.open("wb") as fp:
                for chunk in resp.iter_bytes(chunk_size=1024 * 1024):
                    fp.write(chunk)
    return dest


def download_bytes(url: str) -> bytes:
    with httpx.Client(timeout=120.0, follow_redirects=True) as client:
        resp = client.get(url)
        resp.raise_for_status()
        return resp.content


def delete_urls(urls: list[str]) -> None:
    targets = [u for u in urls if u and u.startswith(("http://", "https://"))]
    if not targets or not is_blob_enabled():
        return
    headers = {**_base_headers(), "content-type": "application/json"}
    try:
        with httpx.Client(timeout=30.0) as client:
            resp = client.post(
                f"{BLOB_API_BASE}/delete",
                json={"urls": targets},
                headers=headers,
            )
            resp.raise_for_status()
    except Exception as exc:
        log.warning("Failed to delete Vercel Blob URLs: %s", exc)
