import re
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlparse

_YT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")


def utc_now_naive() -> datetime:
    """Return current UTC time as a naive datetime (matching SQLite storage)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def to_naive_utc(dt: datetime | None) -> datetime | None:
    """Normalise any datetime to naive UTC (how SQLite stores it here)."""
    if dt is None:
        return None
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt.replace(microsecond=0)


def iso_utc(dt: datetime | None) -> str | None:
    """ISO-8601 UTC string ending in Z, as the YouTube API expects."""
    if dt is None:
        return None
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def extract_youtube_id(url: str) -> str | None:
    """Extract the 11-character YouTube video ID from standard, shorts, or youtu.be URLs."""
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return None
    host = (parsed.netloc or "").lower()
    path_parts = [p for p in parsed.path.split("/") if p]
    candidate: str | None = None
    if "youtu.be" in host and path_parts:
        candidate = path_parts[0]
    elif "youtube.com" in host:
        if parsed.path == "/watch":
            candidate = parse_qs(parsed.query).get("v", [None])[0]
        elif len(path_parts) >= 2 and path_parts[0] in ("shorts", "embed", "live", "v"):
            candidate = path_parts[1]
    if candidate and _YT_ID_RE.match(candidate):
        return candidate
    return None
