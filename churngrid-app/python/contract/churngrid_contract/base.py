"""What every message has in common."""

from pydantic import BaseModel, ConfigDict


class Message(BaseModel):
    """Refuses fields it does not know, text where a number belongs, and numbers that are not numbers."""

    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False, frozen=True)

    def to_json(self) -> str:
        """Leaves out optional fields nobody set, so that a missing field and a null stay different."""
        return self.model_dump_json(by_alias=True, exclude_unset=True)
