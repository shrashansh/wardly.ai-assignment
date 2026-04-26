from fastapi import APIRouter, HTTPException

from backend.models import ChatRequest, ChatResponse
from backend.services import state_manager
from backend.services.respond import respond

router = APIRouter()


@router.post("/chat", response_model=ChatResponse)
def chat(req: ChatRequest) -> ChatResponse:
    message = req.message.strip()
    if not message:
        raise HTTPException(status_code=400, detail="message is required")

    state = state_manager.get_state()
    last_question = state_manager.get_last_question()
    asked_fields = state_manager.get_asked_fields()

    updates, reply, asked_field, llm_completed = respond(
        state,
        message,
        last_question=last_question,
        asked_fields=asked_fields,
    )
    state = state_manager.merge_state(state, updates)
    state_manager.add_asked_field(asked_field)

    state.meta.turn_count += 1
    state_complete = state_manager.is_complete(state)
    if llm_completed or state_complete:
        state.meta.completed = True
        state_manager.set_last_question(None)
        if not reply or any(
            tag in reply.lower()
            for tag in ("?", "tell me", "could you", "do you have")
        ) and "summary" not in reply.lower():
            reply = "Thanks — I have what I need to prepare your summary."
    else:
        state_manager.set_last_question(reply)

    return ChatResponse(reply=reply, state=state)


@router.post("/reset", response_model=ChatResponse)
def reset() -> ChatResponse:
    state = state_manager.reset_state()
    return ChatResponse(reply="Session reset. What brings you in today?", state=state)
