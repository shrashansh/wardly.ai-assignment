import os
from typing import Iterator

from backend.services.llm import _get_client

_TTS_INSTRUCTIONS = (
    "Voice: warm, professional, friendly female nurse on a phone call. "
    "Speak briskly and confidently — like an efficient triage nurse who "
    "respects the patient's time. Smooth, natural conversational pace. "
    "No long pauses, no over-articulation, no monotone. Keep momentum."
)


def _stt_model() -> str:
    return os.getenv("OPENAI_STT_MODEL", "gpt-4o-mini-transcribe")


def _tts_model() -> str:
    return os.getenv("OPENAI_TTS_MODEL", "gpt-4o-mini-tts")


def _tts_voice() -> str:
    return os.getenv("OPENAI_TTS_VOICE", "coral")


def _tts_speed() -> float:
    try:
        return float(os.getenv("OPENAI_TTS_SPEED", "1.1"))
    except ValueError:
        return 1.1


def transcribe(audio_bytes: bytes, filename: str = "audio.webm") -> str:
    client = _get_client()
    resp = client.audio.transcriptions.create(
        model=_stt_model(),
        file=(filename, audio_bytes),
    )
    return (resp.text or "").strip()


def synthesize_stream(text: str) -> Iterator[bytes]:
    """Yield MP3 chunks from OpenAI TTS as soon as they arrive."""
    client = _get_client()
    kwargs = {
        "model": _tts_model(),
        "voice": _tts_voice(),
        "input": text,
        "response_format": "mp3",
        "speed": _tts_speed(),
    }
    if "gpt-4o" in _tts_model():
        kwargs["extra_body"] = {"instructions": _TTS_INSTRUCTIONS}

    with client.audio.speech.with_streaming_response.create(**kwargs) as response:
        for chunk in response.iter_bytes(chunk_size=2048):
            if chunk:
                yield chunk
