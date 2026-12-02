# ClipFlow AI

End-to-end YouTube Shorts automation: paste any YouTube URL, transcribe locally with `faster-whisper`, extract viral hooks and metadata with Gemini (`gemini-2.5-flash`), render 9:16 vertical Shorts with animated `.ass` captions via `ffmpeg`, and schedule uploads to YouTube during peak IST time slots (`12:30`, `18:00`, `21:00` IST).

---

## Prerequisites (macOS)

- **Homebrew**: [https://brew.sh](https://brew.sh)
- **Python 3.11+**
- **Node.js 20+**
- **ffmpeg** (with `libass` support) and **yt-dlp**
- **Gemini API Key** (`GEMINI_API_KEY`)
- **Google Cloud OAuth 2.0 Web Application credentials** (`backend/client_secrets.json`) with:
  - YouTube Data API v3 enabled
  - Authorized redirect URI: `http://localhost:8000/api/auth/youtube/callback`
  - Scopes: `youtube.upload` and `youtube.readonly`

---

## One-Step Setup (macOS)

Run the included setup script from the repository root:

```bash
chmod +x setup.sh
./setup.sh
```

Then configure your credentials:

1. Copy `.env.example` to `.env` (if not already created by `setup.sh`) and set `GEMINI_API_KEY`:
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   WHISPER_MODEL=small
   FRONTEND_URL=http://localhost:3000
   BACKEND_URL=http://localhost:8000
   YOUTUBE_REDIRECT_URI=http://localhost:8000/api/auth/youtube/callback
   ```
2. Place your downloaded Google OAuth Web credentials at `backend/client_secrets.json`.

---

## Running Locally (macOS)

Open two terminals from the repository root:

### 1. Start the FastAPI Backend (port `8000`)

```bash
cd backend
source venv/bin/activate
uvicorn main:app --reload --port 8000
```

API docs will be available at `http://localhost:8000/docs`, and rendered clips are served from `http://localhost:8000/media/clips/...`.

### 2. Start the Next.js Frontend (port `3000`)

```bash
cd frontend
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Manual Installation (If Not Using `setup.sh`)

```bash
# 1. System tools
brew install ffmpeg yt-dlp node

# 2. Backend
cd backend
python3 -m venv venv
source venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt
mkdir -p storage/raw storage/clips storage/subs
cd ..

# 3. Environment
cp .env.example .env

# 4. Frontend
cd frontend
npm install
cd ..
```

---

## Verification Checks

- **Frontend TypeScript & Next.js production build:**
  ```bash
  cd frontend
  npx tsc --noEmit
  npm run build
  ```
- **Backend syntax check:**
  ```bash
  python3 -m py_compile backend/*.py
  ```
