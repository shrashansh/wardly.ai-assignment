import re

from backend.models import IntakeState
from backend.services.llm import call_llm


def _build_prompt(state: IntakeState) -> str:
    return f"""You are a clinical scribe. Produce a clean intake note from the structured state.

Output FORMAT (exactly these three sections, in this order):

CC:
<one-line chief complaint>

HPI:
<2-4 sentence narrative built ONLY from known HPI fields>

ROS:
Positive: <comma-separated symptoms patient affirmed, or "none reported">
Negative: <comma-separated symptoms patient denied, or "none reported">

Rules:
- Use ONLY the data in the state. Do not invent symptoms, durations, or findings.
- If a field is missing, omit it gracefully — do not say "not provided".
- Clinical, neutral tone. No bullet points beyond what's shown.
- No markdown headers, no bold, no extra commentary.

STATE:
{state.model_dump_json()}

NOTE:"""


_SECTION_RE = re.compile(
    r"CC:\s*(?P<cc>.*?)\s*HPI:\s*(?P<hpi>.*?)\s*ROS:\s*(?P<ros>.*)$",
    re.DOTALL,
)


def summarize(state: IntakeState) -> dict[str, str]:
    raw = call_llm(_build_prompt(state), temperature=0.2)
    match = _SECTION_RE.search(raw)
    if match:
        return {
            "cc": match.group("cc").strip(),
            "hpi": match.group("hpi").strip(),
            "ros": match.group("ros").strip(),
        }
    return {"cc": state.cc or "", "hpi": raw.strip(), "ros": ""}
