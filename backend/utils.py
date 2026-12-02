from datetime import datetime, timezone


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
