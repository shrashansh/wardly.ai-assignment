# Clinical Intake Agent

A FastAPI prototype that conducts a pre-visit clinical intake (text or voice),
extracts structured data into a Pydantic state, and produces a clinician-ready
summary (CC / HPI / ROS).

## Architecture

```
backend/
├── main.py              # FastAPI app + static frontend mount
├── models.py            # Pydantic models (IntakeState, HPI, ROS, Meta, ...)
├── services/
│   ├── llm.py           # call_llm() — OpenAI chat completions wrapper
│   ├── voice.py         # transcribe() + synthesize_stream() — STT + streaming TTS
│   ├── respond.py       # fused extract + reply (one LLM call per turn)
│   ├── summarizer.py    # state → CC/HPI/ROS narrative
│   └── state_manager.py # in-memory state, deep merge, asked-field tracking, stop condition
└── routes/
    ├── chat.py          # POST /chat, POST /reset
    ├── finalize.py      # POST /finalize
    └── voice.py         # POST /voice/transcribe, GET /voice/speak (streaming MP3)

frontend/
├── index.html           # mode toggle (Text / Voice), chat, animated voice orb, finalize
├── app.js               # VAD-driven voice loop, live mic-reactive bars, streaming audio
└── style.css            # minimal styling, orb state animations
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design rationale.

### Conversation loop (per `/chat`)

1. Receive user message.
2. **Respond** ([respond.py](backend/services/respond.py)) — single LLM call (JSON mode) returns
   `{updates, reply, asked_field, completed}`. One round-trip handles both extraction and
   the next reply, so voice-mode latency stays low.
3. **State Manager** deep-merges `updates` into the Pydantic state (lists union+dedup,
   `None` never overwrites a known value), and records `asked_field` so the agent never
   re-asks the same field.
4. `meta.turn_count` increments.
5. **Stop condition**: `cc + duration + severity` filled AND (≥2 ROS filled OR every ROS
   field has been attempted), or `turn_count >= 7`.
6. If complete → reply prompts the user to finalize. Otherwise the LLM's reply is the
   next short, prioritized question.

### Finalize (`/finalize`)

The **Summarizer** receives the full state and emits a strict three-section note
(CC / HPI / ROS). Output is parsed back into `{cc, hpi, ros}` strings.

## Run locally

### 1. Install

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### 2. Configure your OpenAI key

```bash
cp .env.example .env
# edit .env and set OPENAI_API_KEY=sk-...
```

Defaults:

| Var | Default | Purpose |
|---|---|---|
| `OPENAI_MODEL` | `gpt-4.1` | respond + summarizer chat calls |
| `OPENAI_STT_MODEL` | `gpt-4o-mini-transcribe` | speech-to-text on `/voice/transcribe` |
| `OPENAI_TTS_MODEL` | `gpt-4o-mini-tts` | text-to-speech on `/voice/speak` |
| `OPENAI_TTS_VOICE` | `coral` | TTS voice (try `nova`, `shimmer`, `sage`) |
| `OPENAI_TTS_SPEED` | `1.1` | TTS speech rate (0.25–4.0) |

### 3. Start the server

From the project root:

```bash
uvicorn backend.main:app --reload --port 8000
```

### 4. Open the frontend

Visit **http://localhost:8000** — the FastAPI app serves the static frontend on the root.

Pick a mode at the top:

- **Text** — text-to-text only. Type, send, see reply. No audio.
- **Voice** — voice-to-voice only. Tap the orb once. The agent greets, then a VAD loop
  detects when you start/stop speaking, transcribes via Whisper, runs the chat turn,
  and streams the agent's reply as MP3 — playback starts as soon as the first frame
  arrives. The orb visualizes state: red = listening (with live mic-reactive bars),
  slate = thinking, green = speaking.

> **Note**: browsers only allow microphone access on `localhost` or `https://`.

## API

### `POST /chat`

```json
{ "message": "I've been coughing for 5 days" }
```

```json
{
  "reply": "Got it. Is the cough mild, moderate, or severe?",
  "state": { "cc": "cough", "hpi": { "duration": "5 days", ... }, ... }
}
```

### `POST /finalize`

```json
{
  "cc": "Cough",
  "hpi": "Patient reports a 5-day history of moderate, worsening cough...",
  "ros": "Positive: cough, fever\nNegative: chest pain, shortness of breath"
}
```

### `POST /reset`

Clears the in-memory state and returns a fresh greeting.

### `POST /voice/transcribe` (multipart)

Form field `audio` (webm/mp3/wav). Returns:

```json
{ "text": "I have been coughing for five days" }
```

### `GET /voice/speak?text=...`

Returns a streaming `audio/mpeg` body. Set as `<audio src=...>` for instant playback —
the browser starts playing as soon as the first MP3 frame arrives.

## Notes

- Single in-memory `IntakeState` (single-session, as required by the brief).
- No DB, no vector store, no auth.
- Two LLM prompts in total — `respond.py` (per-turn) and `summarizer.py` (on finalize).
  Both inspectable and tunable in one place.
