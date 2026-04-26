from typing import List, Optional

from pydantic import BaseModel, Field


class HPI(BaseModel):
    onset: Optional[str] = None
    duration: Optional[str] = None
    severity: Optional[str] = None
    progression: Optional[str] = None
    associated_symptoms: List[str] = Field(default_factory=list)
    negatives: List[str] = Field(default_factory=list)


class ROS(BaseModel):
    fever: Optional[bool] = None
    cough: Optional[bool] = None
    fatigue: Optional[bool] = None
    chest_pain: Optional[bool] = None
    shortness_of_breath: Optional[bool] = None


class Meta(BaseModel):
    turn_count: int = 0
    completed: bool = False


class IntakeState(BaseModel):
    cc: Optional[str] = None
    hpi: HPI = Field(default_factory=HPI)
    ros: ROS = Field(default_factory=ROS)
    meta: Meta = Field(default_factory=Meta)


class ChatRequest(BaseModel):
    message: str


class ChatResponse(BaseModel):
    reply: str
    state: IntakeState


class FinalizeResponse(BaseModel):
    cc: str
    hpi: str
    ros: str
