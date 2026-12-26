"""Checks the tokens that `packages/tokens` makes. Only the public half of the key is here, so none can be made."""

import base64
import time
from collections.abc import Callable

from churngrid_contract.models import JobClaims
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_der_public_key


class TokenRefusedError(Exception):
    """Says nothing about why."""


def _open(text: str) -> bytes:
    return base64.b64decode(text + "=" * (-len(text) % 4), altchars=b"-_", validate=True)


class TokenChecker:
    """`service` is who we are. A token made for the engine does not work at the reader."""

    def __init__(self, public_key: str, service: str, now: Callable[[], float] = time.time) -> None:
        key = load_der_public_key(base64.b64decode(public_key))
        if not isinstance(key, Ed25519PublicKey):
            raise ValueError("The token key must be Ed25519")
        self._key, self._service, self._now = key, service, now

    def job(self, token: str) -> JobClaims:
        try:
            prefix, payload, signature = token.split(".") if len(token) <= 4000 else ("", "", "")
            if prefix != "cg1":
                raise ValueError
            self._key.verify(_open(signature), b"churngrid/token/v1\0" + payload.encode())
            claims = JobClaims.model_validate_json(_open(payload))
        except (ValueError, InvalidSignature) as error:
            raise TokenRefusedError from error
        if claims.for_ != self._service or claims.expires <= self._now():
            raise TokenRefusedError
        return claims
