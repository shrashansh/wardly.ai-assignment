from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from backend.services.voice import synthesize_stream, transcribe

router = APIRouter(prefix="/voice")


class TranscribeResponse(BaseModel):
    text: str


@router.post("/transcribe", response_model=TranscribeResponse)
async def transcribe_audio(audio: UploadFile = File(...)) -> TranscribeResponse:
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="empty audio")
    text = transcribe(data, filename=audio.filename or "audio.webm")
    return TranscribeResponse(text=text)


@router.get("/speak")
def speak_text(text: str = Query(..., min_length=1, max_length=2000)) -> StreamingResponse:
    """Stream TTS audio bytes so playback can start immediately on the client."""
    cleaned = text.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="text is required")
    return StreamingResponse(
        synthesize_stream(cleaned),
        media_type="audio/mpeg",
        headers={"Cache-Control": "no-store"},
    )
