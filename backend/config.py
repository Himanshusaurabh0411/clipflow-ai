import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR.parent / ".env")
load_dotenv(BASE_DIR / ".env")

# Allow OAuth over plain http://localhost and tolerate Google's scope normalisation.
os.environ.setdefault("OAUTHLIB_INSECURE_TRANSPORT", "1")
os.environ.setdefault("OAUTHLIB_RELAX_TOKEN_SCOPE", "1")

_data_dir_env = os.getenv("DATA_DIR", "").strip()
DATA_DIR = Path(_data_dir_env) if _data_dir_env else BASE_DIR
DATA_DIR.mkdir(parents=True, exist_ok=True)

STORAGE_DIR = DATA_DIR / "storage"
RAW_DIR = STORAGE_DIR / "raw"
CLIPS_DIR = STORAGE_DIR / "clips"
SUBS_DIR = STORAGE_DIR / "subs"
TRANSCRIPTS_DIR = STORAGE_DIR / "transcripts"
for _d in (RAW_DIR, CLIPS_DIR, SUBS_DIR, TRANSCRIPTS_DIR):
    _d.mkdir(parents=True, exist_ok=True)

DATABASE_URL = os.getenv("DATABASE_URL") or f"sqlite:///{DATA_DIR / 'clipflow.db'}"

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
_on_railway = bool(os.getenv("RAILWAY_ENVIRONMENT") or os.getenv("RAILWAY_PROJECT_ID"))
GEMINI_MODEL = "gemini-2.5-flash"
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "base" if _on_railway else "small")

_railway_domain = os.getenv("RAILWAY_PUBLIC_DOMAIN", "").strip()
_default_backend = f"https://{_railway_domain}" if _railway_domain else "http://localhost:8000"
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:3000").rstrip("/")
BACKEND_URL = os.getenv("BACKEND_URL", _default_backend).rstrip("/")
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

MIN_CLIP_SECONDS = 30.0
MAX_CLIP_SECONDS = 58.0
MAX_RENDER_WORKERS = max(
    1, min(4, int(os.getenv("MAX_RENDER_WORKERS", "2" if _on_railway else "3")))
)
CAPTION_STYLES = ("bold_yellow", "neon_green", "clean_white", "none")


def resolve_clip_path(output_path: str | None) -> Path | None:
    """Resolve a stored clip output_path against the active CLIPS_DIR."""
    if not output_path:
        return None
    return CLIPS_DIR / Path(output_path).name
