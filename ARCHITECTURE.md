# Architecture — Clinical Intake Agent

A short, opinionated tour of how the system thinks. Read top-to-bottom; mirrors the Loom flow.

## 1. Goal

Conduct a pre-visit clinical intake (chat or voice) and emit a structured **CC / HPI / ROS** brief a clinician can scan in 10 seconds.

The hard part isn't UI — it's:
1. A conversation that gathers the *right* fields without nagging or looping.
2. Output the model can't hallucinate.
3. For voice: end-to-end latency under ~3s per turn.

## 2. Why one fused per-turn LLM call (not three)

Every chat turn is **one** LLM call (JSON mode) that returns `{updates, reply, asked_field, completed}` ([respond.py](backend/services/respond.py)). Finalize is a second LLM call to the summarizer.

A natural alternative is to split per-turn into two calls — *extract*, then *generate question*. I started there. For voice, that adds ~1–2s of avoidable latency, because the calls are sequential (the question depends on the post-merge state). Fusing them halves the LLM time per turn and keeps voice in the realtime envelope.

The risk with fusion is loss of structure: a single big prompt can drift. Two things keep it tight:

- **JSON mode** + a small explicit schema. Output is parsed and partial updates merged into a Pydantic model — the model can't add fields the schema doesn't allow.
- **The state is the integration point.** Whatever the LLM emits in `updates` is type-checked and deep-merged. The summarizer at finalize time only sees the typed state — it cannot invent symptoms or durations.

## 3. Data flow

```
   user text/voice
        │
        ▼
   (voice path) MediaRecorder → POST /voice/transcribe (Whisper) ─┐
        │                                                          │
        ▼                                                          ▼
                       POST /chat { message }
                              │
                              ▼
                      ┌──────────────────┐
                      │ respond (LLM)    │  JSON: {updates, reply,
                      │  one call/turn   │         asked_field, completed}
                      └──────────────────┘
                              │
                              ▼
                      ┌──────────────────┐
                      │ state_manager    │  deep merge into IntakeState,
                      │  - merge_state   │  record asked_field (anti-loop),
                      │  - is_complete   │  evaluate stop condition
                      └──────────────────┘
                              │
                              ▼
                       { reply, state }
                              │
                              ▼
              GET /voice/speak?text=… (streaming MP3)
                              │
                              ▼
                       <audio> plays

         ↓ user clicks Finalize ↓
                       POST /finalize
                              │
                              ▼
                      ┌──────────────────┐
                      │ summarizer (LLM) │  CC / HPI / ROS narrative
                      └──────────────────┘
                              │
                              ▼
                        { cc, hpi, ros }
```

## 4. State

`IntakeState` ([backend/models.py](backend/models.py)) is the contract everything else negotiates with:

```python
IntakeState
├── cc: Optional[str]
├── hpi: HPI
│   ├── onset, duration, severity, progression
│   ├── associated_symptoms: List[str]
│   └── negatives: List[str]
├── ros: ROS  # fever, cough, fatigue, chest_pain, shortness_of_breath
└── meta: Meta  # turn_count, completed
```

A single in-memory instance lives in [state_manager.py](backend/services/state_manager.py) — single-session by spec. Plus two pieces of conversation memory:

- `_last_question` — the previous agent reply, fed to the next prompt so context-dependent answers ("8" after "How long?") resolve correctly.
- `_asked_fields` — the set of fields ever asked about, used to **forbid the model from re-asking** (see §6).

The merge function:
- Recurses into nested dicts.
- Unions lists with case-insensitive dedup ("fever" never appears twice).
- **Never lets `None` overwrite a known value** — the LLM can safely omit fields it didn't see.

## 5. Conversation control: prioritization

The respond prompt hard-codes clinical priority:

1. Chief complaint
2. Duration / onset
3. Severity
4. Progression
5. Associated symptoms
6. ROS — fever, cough, fatigue, chest_pain, shortness_of_breath (one at a time)

The LLM is told: *"Ask about the FIRST missing field. Set `asked_field` to which one."* Without this list, multi-turn agents wander.

Also baked in:
- **CC implies ROS.** If `cc="fever"`, the prompt forces `ros.fever=true`. Otherwise we'd loop chasing two ROS confirmations on a CC that already gave us one.
- **Generous affirmation.** "Sometimes", "occasionally", "a bit" → the symptom is `true`. Patients don't speak in clean booleans.
- **Off-topic escalation.** If the patient says something clearly not medical (food order, weather, jokes), the agent does a 3-strike escalation: name what it isn't → firm warning + offer exit → close session with `completed=true`.

## 6. Anti-loop guarantee

The original bug pattern: STT mangles a yes/no answer ("I get curved sometimes" → cough is `null`), the field stays missing, the questioner loops back to it next turn, asks the same thing again.

Fix: every reply declares which field its question targeted (`asked_field`). The state manager records every `asked_field` ever returned. The next prompt is shown the full `previously_asked_fields` list with the rule: *"DO NOT ask about a field in this list again. Move to the next priority. CC is the only exception."*

This makes looping mechanically impossible — even if STT fails to capture an answer, that field is "attempted" and the conversation moves on.

## 7. Stop condition

Three triggers ([state_manager.py:62-86](backend/services/state_manager.py#L62-L86)):

1. **Coverage**: `cc + duration + severity + ≥2 ROS filled` → enough for a useful brief.
2. **Exhausted ROS**: `cc + duration + severity` filled AND every ROS field has been attempted (filled or asked-and-skipped). Prevents getting stuck when STT garbles ROS answers.
3. **Hard cap**: `turn_count >= 7` — never exceeds a real intake's tolerance.

Whichever fires first sets `meta.completed = True` and the UI surfaces the Finalize button.

## 8. Voice pipeline

**STT** — Browser `MediaRecorder` (with echo cancellation, noise suppression, AGC) records WebM. Voice activity detection runs in `requestAnimationFrame` against an `AnalyserNode`'s time-domain RMS — no manual click-to-talk. After 1.1s of silence following speech, the blob is uploaded to `/voice/transcribe` (gpt-4o-mini-transcribe / Whisper) and the text drops into the same `/chat` flow as typed input.

**TTS** — Text is sent as a query param to `GET /voice/speak`, which streams MP3 chunks (`StreamingResponse`) directly from `gpt-4o-mini-tts`. The frontend uses a plain `<audio src="…">` — the browser starts decoding as soon as the first frame arrives, so time-to-first-audio is ~300–500ms instead of waiting for the full file. Voice is `coral` with explicit `instructions` for a brisk, warm phone-nurse delivery (no over-pausing) at `speed=1.1`.

**Realtime loop** — On Start: greet → speak → listen → silence detected → transcribe → chat → speak → listen. Hands-free until the user clicks End or Finalize.

**Visual feedback** — Single orb with four states, all CSS-driven:
- **idle** — soft slate, static.
- **listening** — red gradient, breathing pulse, bars driven *live* from `analyser.getByteFrequencyData()` so they actually move with the patient's voice.
- **thinking** — slate, staggered keyframe wave.
- **speaking** — green gradient, dancing bars.

The orb itself is the click target (start/end). No separate buttons.

**Mode separation** — Text mode never plays audio (no TTS, no auto-listen). Voice mode hides the text input entirely. Clean, no leakage.

## 9. What's deliberately out of scope

- No DB / no vector store — single-session in-memory, per spec.
- No auth — single-user prototype.
- No multi-session memory — restart resets state.
- No realtime WebSocket bidirectional audio — turn-based with streaming chunks is enough to feel realtime at this scope.

## 10. File map

```
backend/
├── main.py              # FastAPI app + static frontend mount
├── models.py            # Pydantic: IntakeState, HPI, ROS, Meta, request/response
├── services/
│   ├── llm.py           # call_llm() — OpenAI chat completions wrapper
│   ├── voice.py         # transcribe() + synthesize_stream() — STT + chunked TTS
│   ├── respond.py       # one LLM call: extract + reply + asked_field + completed
│   ├── summarizer.py    # state → CC/HPI/ROS narrative (finalize only)
│   └── state_manager.py # in-memory state, deep merge, asked_fields, stop condition
└── routes/
    ├── chat.py          # POST /chat, POST /reset
    ├── finalize.py      # POST /finalize
    └── voice.py         # POST /voice/transcribe, GET /voice/speak (streaming)

frontend/
├── index.html           # Text/Voice mode toggle, chat, voice orb, finalize
├── app.js               # VAD loop, live mic-reactive bars, streaming <audio>
└── style.css            # minimal styling, orb state animations
```

## 11. Models used

| Step | Model | Why |
|---|---|---|
| Respond (per-turn) | `gpt-4.1` (JSON mode, temp 0.4) | Strong instruction-following for the fused extract+reply prompt; JSON mode guarantees parseable output |
| Summarizer | `gpt-4.1` (temp 0.2) | Faithful, low-creativity narrative from the typed state |
| STT | `gpt-4o-mini-transcribe` | Faster than `whisper-1`, accurate enough for medical vocabulary |
| TTS | `gpt-4o-mini-tts` (`coral`, speed 1.1) | Natural prosody, low TTFB, supports `instructions` for tone shaping |

All overridable via env vars in [`.env.example`](.env.example).
