from fastapi import APIRouter

from backend.models import FinalizeResponse
from backend.services import state_manager
from backend.services.summarizer import summarize

router = APIRouter()


@router.post("/finalize", response_model=FinalizeResponse)
def finalize() -> FinalizeResponse:
    state = state_manager.get_state()
    state.meta.completed = True
    result = summarize(state)
    return FinalizeResponse(
        cc=result.get("cc", ""),
        hpi=result.get("hpi", ""),
        ros=result.get("ros", ""),
    )
