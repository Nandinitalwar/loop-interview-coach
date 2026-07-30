# Loop — interview coach MVP

## Technologies

- React + TypeScript + Vite for the browser app
- Node.js HTTP server with Vite middleware
- SQLite via Node's built-in `node:sqlite` for accounts and progress
- Docker execution with network isolation and resource limits for code runners
- Mem0 for optional long-term coaching memory
- OpenRouter free-model routing (with Gemini/OpenAI adapters)
- Twilio for opt-in SMS reminders
- Browser MediaRecorder, screen capture, and Web Speech APIs
- Hourly GitHub, Stack Overflow, Hacker News, Reddit, X, and search discovery collectors

Loop is a browser-first prototype for longitudinal coding-interview preparation. It combines a target-company onboarding flow, a short diagnostic, a NeetCode-aligned topic map, spreadsheet-style mistake tracking, spaced reviews, a 25/5 focus timer, opt-in screen capture, and spoken-reasoning transcription.

## Demo screenshot

![Loop Ask Loop conversation](screenshots/ask-loop-conversation.png)

## Run locally

```bash
npm install
npm run dev
```

Node.js 22 or newer is required (`node:sqlite`).

Open `http://localhost:5173` in Chrome. Screen capture uses the browser's `getDisplayMedia` permission dialog, and speech transcription uses Chrome's Web Speech API when available.

## Host publicly

The simplest free deployment is Render or Koyeb. Create a new Web Service from this repository, choose **Docker**, expose port `5173`, and set the start command to `node server.mjs`. Render's free service may sleep when idle; Koyeb provides one free web service. Add a persistent database volume or managed SQLite-compatible storage for production.

For any Docker host:

```bash
docker build -t loop .
docker run -p 5173:5173 --env-file .env loop
```

Set these server-side environment variables for hosted features: `OPENROUTER_API_KEY`, `OPENROUTER_MODEL=openrouter/free`, `MEM0_API_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER`. Never put API keys in the frontend or commit them to GitHub.

Every API route except signup, login, logout, and the password-reset pair requires a `Authorization: Bearer <session token>` header, and each route is rate limited per account (per IP for the auth routes). With `NODE_ENV=production` the server serves the built `dist/` bundle instead of the Vite dev middleware, so run `npm run build` before starting it in production. Password reset tokens are only returned in the HTTP response in development; in production the token is issued but withheld (set `LOOP_LOG_RESET_TOKENS=true` to print it to the server log until an email provider is wired up). Reminder SMS is always sent to the phone number saved on the authenticated account, never to a number supplied in the request.

Accounts and progress are stored in the local SQLite database at `.loop-data/loop.sqlite`. Signup requires a username, email, and an eight-character minimum password. Ask Loop supports `GEMINI_API_KEY` (Gemini 2.0 Flash), `OPENROUTER_API_KEY` with the free `meta-llama/llama-3.1-8b-instruct:free` model, or `OPENAI_API_KEY`; without either, it uses the repository-backed local summary. Follow-up conversation context is sent with each request.

Loop's long-term feedback memory is designed for Mem0: mistakes, strengths, preferences, goals, and coaching feedback can be persisted per user. Configure `MEM0_API_KEY` and `MEM0_API_URL` for hosted Mem0 memory; without them, the local SQLite account data remains the fallback.

Diagnostic submissions run in Docker by default with no network, a read-only filesystem, dropped Linux capabilities, a 256 MB memory limit, one CPU, a six-second process limit, and a PID limit. In production, deploy the Loop server (or a dedicated runner worker) on a host with Docker; students’ browsers never need Docker installed. Local development requires Docker Desktop. `RUNNER_MODE=local npm run dev` is available only as an explicit development escape hatch and must not be used for untrusted submissions.

## Daily problem discovery

The local server starts a daily discovery job that gathers candidate interview-problem mentions from Stack Overflow, Hacker News, and GitHub, deduplicates their canonical URLs, detects company mentions, and stores the latest 500 candidates in `.loop-data/problem-discovery.json`. View its status at `GET /api/problem-discovery` or trigger it with `POST /api/problem-discovery/run`.

X, Reddit, and Google Search connectors use supported APIs and turn on when their credentials are present:

```bash
X_BEARER_TOKEN=...
REDDIT_ACCESS_TOKEN=...
REDDIT_USER_AGENT=web:loop-interview-coach:0.1
GOOGLE_CSE_API_KEY=...
GOOGLE_CSE_ID=...
GITHUB_TOKEN=... # optional, raises GitHub rate limits
TWILIO_ACCOUNT_SID=...
TWILIO_AUTH_TOKEN=...
TWILIO_FROM_NUMBER=... # SMS-enabled Twilio number
```

Discovery results remain candidates until reviewed; the collector does not treat an unverified social post as a canonical interview question. Google Custom Search is supported for existing customers, but Google has closed that JSON API to new customers, so a production deployment should use an approved replacement search provider.

## Implemented MVP flow

1. Select target companies, role, level, date, and language.
2. Complete two Easy coding problems in the embedded diagnostic editor.
3. Receive an adaptive dashboard and topic map.
4. Start a 25-minute practice session in Loop's embedded Java workspace.
5. Run the problem against Loop's representative hidden edge-case suite.
6. Ask Loop for a Socratic hint when stuck; optionally record screen/audio and speak reasoning aloud.
7. Finish the session, analyze it, and write the resulting mistake into the editable log.

## Current boundary

Recording and transcription run locally in the browser. The prototype generates lightweight feedback from the transcript and session events. The diagnostic executes Java, Python, JavaScript, C++, or Go submissions against six local hidden edge cases per problem. Mastery is the exact percentage of tests passed, averaged across the two Arrays & Hashing questions, so no passing tests produces 0% and partial correctness produces partial mastery.

These are representative local tests, not LeetCode's proprietary test suite. The development runner executes code directly on the local machine and is intentionally unsandboxed, so it must only be used with trusted code. A production version needs isolated, resource-limited containers before accepting public submissions. The hint endpoint uses `OPENAI_API_KEY` when configured and falls back to a deterministic Socratic hint locally.

The roadmap uses the public NeetCode 150 topic taxonomy and links back to the source. It does not reproduce NeetCode's paid company tags or solution content.
