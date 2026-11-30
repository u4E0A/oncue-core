"""Password hashing (scrypt), Fernet symmetric encryption for BYOK secrets, and HMAC helpers."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets

from cryptography.fernet import Fernet, InvalidToken


class ScryptPasswordHasher:
    def hash_password(self, password: str) -> str:
        salt = secrets.token_bytes(16)
        dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
        return f"scrypt${base64.b64encode(salt).decode('ascii')}${base64.b64encode(dk).decode('ascii')}"

    def verify_password(self, password: str, stored_hash: str) -> bool:
        try:
            scheme, salt_b64, dk_b64 = stored_hash.split("$", 2)
            if scheme != "scrypt":
                return False
            salt = base64.b64decode(salt_b64)
            expected = base64.b64decode(dk_b64)
            actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=len(expected))
            return hmac.compare_digest(actual, expected)
        except Exception:
            return False


class FernetSecretCipher:
    def __init__(self, raw_key: str) -> None:
        key_bytes = raw_key.encode("utf-8")
        # Accept either valid Fernet base64 key or derive deterministic 32-byte key from arbitrary passphrase
        try:
            self._fernet = Fernet(key_bytes)
        except Exception:
            derived = base64.urlsafe_b64encode(hashlib.sha256(key_bytes).digest())
            self._fernet = Fernet(derived)

    def encrypt(self, plaintext: str) -> str:
        if not plaintext:
            return ""
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")

    def decrypt(self, ciphertext: str) -> str:
        if not ciphertext:
            return ""
        try:
            return self._fernet.decrypt(ciphertext.encode("ascii")).decode("utf-8")
        except InvalidToken:
            return ""
