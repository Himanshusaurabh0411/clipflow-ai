import hashlib
import logging
import os
import tempfile
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR.parent / ".env")
load_dotenv(BASE_DIR / ".env")

log = logging.getLogger("clipflow.config")

# Allow OAuth over plain http://localhost and tolerate Google's scope normalisation.
os.environ.setdefault("OAUTHLIB_INSECURE_TRANSPORT", "1")
os.environ.setdefault("OAUTHLIB_RELAX_TOKEN_SCOPE", "1")

ON_VERCEL = bool(os.getenv("VERCEL") or os.getenv("VERCEL_ENV"))
_on_railway = bool(os.getenv("RAILWAY_ENVIRONMENT") or os.getenv("RAILWAY_PROJECT_ID"))

_data_dir_env = os.getenv("DATA_DIR", "").strip()
if _data_dir_env:
    DATA_DIR = Path(_data_dir_env)
elif ON_VERCEL:
    DATA_DIR = Path(tempfile.gettempdir()) / "clipflow"
else:
    DATA_DIR = BASE_DIR
DATA_DIR.mkdir(parents=True, exist_ok=True)

STORAGE_DIR = DATA_DIR / "storage"
RAW_DIR = STORAGE_DIR / "raw"
CLIPS_DIR = STORAGE_DIR / "clips"
SUBS_DIR = STORAGE_DIR / "subs"
TRANSCRIPTS_DIR = STORAGE_DIR / "transcripts"
for _d in (RAW_DIR, CLIPS_DIR, SUBS_DIR, TRANSCRIPTS_DIR):
    _d.mkdir(parents=True, exist_ok=True)


def _normalize_db_url(raw_url: str) -> str:
    url = raw_url.strip()
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


_pg_candidates = (
    os.getenv("DATABASE_URL_POOLED", ""),
    os.getenv("DATABASE_URL", ""),
    os.getenv("POSTGRES_URL", ""),
)
_chosen_db = next(
    (
        _normalize_db_url(u)
        for u in _pg_candidates
        if u.strip() and not u.strip().startswith("prisma+postgres://")
    ),
    "",
)
DATABASE_URL = _chosen_db or f"sqlite:///{DATA_DIR / 'clipflow.db'}"
IS_SQLITE = DATABASE_URL.startswith("sqlite")

BLOB_READ_WRITE_TOKEN = os.getenv("BLOB_READ_WRITE_TOKEN", "").strip()


def _parse_api_keys(*raw_values: str) -> list[str]:
    keys: list[str] = []
    for raw in raw_values:
        for part in raw.split(","):
            key = part.strip()
            if key and key not in keys:
                keys.append(key)
    return keys


GEMINI_API_KEYS = _parse_api_keys(
    os.getenv("GEMINI_API_KEY", ""),
    os.getenv("GEMINI_API_KEYS", ""),
)
GEMINI_API_KEY = GEMINI_API_KEYS[0] if GEMINI_API_KEYS else ""
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip()
WHISPER_MODEL = os.getenv(
    "WHISPER_MODEL",
    "tiny" if ON_VERCEL else ("base" if _on_railway else "small"),
)

_railway_domain = os.getenv("RAILWAY_PUBLIC_DOMAIN", "").strip()
_vercel_prod_host = os.getenv("VERCEL_PROJECT_PRODUCTION_URL", "").strip()
_vercel_url_host = os.getenv("VERCEL_URL", "").strip()
if _railway_domain:
    _default_public = f"https://{_railway_domain}"
elif _vercel_prod_host:
    _default_public = f"https://{_vercel_prod_host}"
elif _vercel_url_host:
    _default_public = f"https://{_vercel_url_host}"
else:
    _default_public = "http://localhost:8000"

FRONTEND_URL = os.getenv(
    "FRONTEND_URL",
    _default_public if ON_VERCEL else "http://localhost:3000",
).rstrip("/")
BACKEND_URL = os.getenv("BACKEND_URL", _default_public).rstrip("/")
CORS_ORIGINS = [
    o.strip().rstrip("/")
    for o in os.getenv("CORS_ORIGINS", "").split(",")
    if o.strip()
]

CLIENT_SECRETS_FILE = BASE_DIR / "client_secrets.json"
GOOGLE_CLIENT_SECRETS_JSON = next(
    (
        os.getenv(name, "").strip()
        for name in (
            "GOOGLE_CLIENT_SECRETS_JSON",
            "CLIENT_SECRETS_JSON",
            "YOUTUBE_CLIENT_SECRETS_JSON",
            "SECRETS_JSON",
        )
        if os.getenv(name, "").strip()
    ),
    "",
)
TOKEN_FILE = DATA_DIR / "token.json"
YOUTUBE_REDIRECT_URI = os.getenv(
    "YOUTUBE_REDIRECT_URI", f"{BACKEND_URL}/api/auth/youtube/callback"
)
YOUTUBE_SCOPES = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.readonly",
]
YOUTUBE_COOKIES = os.getenv("YOUTUBE_COOKIES", "").strip()

# Shared internal secret between Next.js Workflow steps and FastAPI step endpoints
_raw_secret = (
    os.getenv("INTERNAL_JOB_SECRET", "").strip()
    or BLOB_READ_WRITE_TOKEN
    or "clipflow-local-dev"
)
INTERNAL_JOB_SECRET = hashlib.sha256(_raw_secret.encode("utf-8")).hexdigest()

MIN_CLIP_SECONDS = 30.0
MAX_CLIP_SECONDS = 58.0
MAX_RENDER_WORKERS = max(
    1, min(4, int(os.getenv("MAX_RENDER_WORKERS", "1" if ON_VERCEL else ("2" if _on_railway else "3"))))
)
CAPTION_STYLES = ("bold_yellow", "neon_green", "clean_white", "none")


def resolve_clip_path(output_path: str | None) -> Path | None:
    """Resolve a stored clip output_path against the active CLIPS_DIR."""
    if not output_path or output_path.startswith(("http://", "https://")):
        return None
    return CLIPS_DIR / Path(output_path).name
