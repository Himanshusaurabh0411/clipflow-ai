#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

command -v brew >/dev/null || { echo "Homebrew is required: https://brew.sh"; exit 1; }
brew list ffmpeg >/dev/null 2>&1 || brew install ffmpeg
brew list yt-dlp >/dev/null 2>&1 || brew install yt-dlp
command -v node >/dev/null || brew install node

PY=$(command -v python3.12 || command -v python3.11 || command -v python3)
"$PY" -c 'import sys; assert sys.version_info >= (3, 11), "Python 3.11+ required"'

cd backend
"$PY" -m venv venv
source venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt
mkdir -p storage/raw storage/clips storage/subs
cd ..

[ -f .env ] || cp .env.example .env

if [ -f frontend/package.json ]; then
  (cd frontend && npm install)
fi

cat <<MSG

Setup complete.
1. Put your Google OAuth "Web application" credentials at backend/client_secrets.json
   (authorized redirect URI: http://localhost:8000/api/auth/youtube/callback)
2. Add your GEMINI_API_KEY to .env
3. Run backend:  cd backend && source venv/bin/activate && uvicorn main:app --reload --port 8000
4. Run frontend: cd frontend && npm run dev
MSG
