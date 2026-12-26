import base64
import json

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from churngrid_service.tokens import TokenChecker, TokenRefusedError

KEY = Ed25519PrivateKey.generate()
PUBLIC = base64.b64encode(KEY.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)).decode()
CLAIMS = {
    "for": "engine",
    "job": "job_" + "0" * 26,
    "org": "org_" + "0" * 26,
    "workspace": "ws_" + "0" * 26,
    "kind": "train",
    "expires": 1000,
}


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def make(claims: dict, key: Ed25519PrivateKey = KEY, purpose: bytes = b"churngrid/token/v1\0") -> str:
    payload = b64(json.dumps(claims).encode())
    return f"cg1.{payload}.{b64(key.sign(purpose + payload.encode()))}"


def check(token: str, at: float = 999, service: str = "engine") -> str:
    return TokenChecker(PUBLIC, service, lambda: at).job(token).kind


def test_opens_until_it_ends() -> None:
    assert check(make(CLAIMS)) == "train"
    with pytest.raises(TokenRefusedError):
        check(make(CLAIMS), at=1000)


@pytest.mark.parametrize(
    "token",
    [
        "",
        "a.b",
        "cg1..",
        "cg1.!!.!!",
        make(CLAIMS)[:-6] + "AAAAAA",
        "cg2" + make(CLAIMS)[3:],
        make(CLAIMS) + ".x",
        "x" * 5000,
        make(CLAIMS, key=Ed25519PrivateKey.generate()),
        make(CLAIMS, purpose=b"something else"),
        make({**CLAIMS, "for": "reader"}),
        make({**CLAIMS, "role": "admin"}),
        make({**CLAIMS, "expires": "never"}),
    ],
)
def test_refuses_everything_else(token: str) -> None:
    with pytest.raises(TokenRefusedError):
        check(token)
