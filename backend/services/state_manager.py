from typing import Any, Dict, Optional, Set

from backend.models import IntakeState

_state: IntakeState = IntakeState()
_last_question: Optional[str] = None
_asked_fields: Set[str] = set()


def get_state() -> IntakeState:
    return _state


def get_last_question() -> Optional[str]:
    return _last_question


def set_last_question(question: Optional[str]) -> None:
    global _last_question
    _last_question = question


def get_asked_fields() -> Set[str]:
    return set(_asked_fields)


def add_asked_field(field: Optional[str]) -> None:
    if field:
        _asked_fields.add(field)


def reset_state() -> IntakeState:
    global _state, _last_question, _asked_fields
    _state = IntakeState()
    _last_question = None
    _asked_fields = set()
    return _state


def _merge_dict(base: Dict[str, Any], updates: Dict[str, Any]) -> Dict[str, Any]:
    """Recursive merge. Lists are unioned (preserving order, dedup); scalars overwrite when not None."""
    for key, value in updates.items():
        if key not in base:
            base[key] = value
            continue

        current = base[key]
        if isinstance(current, dict) and isinstance(value, dict):
            base[key] = _merge_dict(current, value)
        elif isinstance(current, list) and isinstance(value, list):
            seen = set()
            merged = []
            for item in current + value:
                if isinstance(item, str):
                    norm = item.strip().lower()
                    if norm and norm not in seen:
                        seen.add(norm)
                        merged.append(item.strip())
                elif item not in merged:
                    merged.append(item)
            base[key] = merged
        else:
            if value is not None:
                base[key] = value
    return base


def merge_state(state: IntakeState, updates: Dict[str, Any]) -> IntakeState:
    """Merge a partial dict of updates into the current Pydantic state."""
    if not updates:
        return state
    base = state.model_dump()
    merged = _merge_dict(base, updates)
    new_state = IntakeState(**merged)

    global _state
    _state = new_state
    return new_state


_ROS_FIELDS = ("fever", "cough", "fatigue", "chest_pain", "shortness_of_breath")


def is_complete(state: IntakeState) -> bool:
    """Stop condition: enough fields filled, exhausted ROS attempts, OR turn cap."""
    if state.meta.turn_count >= 7:
        return True

    has_cc = bool(state.cc)
    has_duration = bool(state.hpi.duration)
    has_severity = bool(state.hpi.severity)
    if not (has_cc and has_duration and has_severity):
        return False

    ros_filled = sum(
        1 for f in _ROS_FIELDS if getattr(state.ros, f) is not None
    )
    if ros_filled >= 2:
        return True

    # Even if we don't have 2 filled ROS, complete if we've already TRIED to
    # ask all of them (avoids looping when STT garbles ROS answers).
    ros_attempted = sum(1 for f in _ROS_FIELDS if f in _asked_fields)
    return ros_filled + ros_attempted >= len(_ROS_FIELDS)
