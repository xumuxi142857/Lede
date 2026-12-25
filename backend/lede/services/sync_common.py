"""Shared sync errors and OS-only credential storage."""
import sys

_CHUNK_PREFIX = "lede-chunked:"
# Windows Credential Manager enforces a 2,560-byte UTF-16LE blob limit (~1,280 chars).
_WIN_CHUNK_CHARS = 900


class SyncError(Exception):
    """Only stable error codes may cross the API boundary."""


def _delete_if_exists(vault, service: str) -> None:
    if vault.get_password(service, "sync"):
        vault.delete_password(service, "sync")


def _cleanup_chunks(vault, service: str, current: str) -> None:
    if not current.startswith(_CHUNK_PREFIX):
        return
    try:
        count = int(current.split(":", 1)[1])
    except ValueError:
        return
    for idx in range(max(0, min(count, 32))):
        _delete_if_exists(vault, f"{service}.p{idx}")


def credentials(device: str, action: str, secret: str = "", *, provider: str = "GitHub") -> str:
    # Select the native backend explicitly. No entry point / plaintext fallback.
    try:
        if sys.platform == "win32":
            from keyring.backends.Windows import WinVaultKeyring
            vault = WinVaultKeyring()
            vault.persist = "local machine"
        elif sys.platform == "darwin":
            from keyring.backends.macOS import Keyring
            vault = Keyring()
        elif sys.platform.startswith("linux"):
            from keyring.backends.SecretService import Keyring
            vault = Keyring()
        else:
            raise SyncError("vault")
        service = f"Lede.{provider}." + device
        if action == "save":
            previous = vault.get_password(service, "sync") or ""
            _cleanup_chunks(vault, service, previous)
            if sys.platform == "win32" and len(secret) > _WIN_CHUNK_CHARS:
                chunks = [secret[i : i + _WIN_CHUNK_CHARS] for i in range(0, len(secret), _WIN_CHUNK_CHARS)]
                for idx, chunk in enumerate(chunks):
                    vault.set_password(f"{service}.p{idx}", "sync", chunk)
                vault.set_password(service, "sync", f"{_CHUNK_PREFIX}{len(chunks)}")
            else:
                vault.set_password(service, "sync", secret)
        elif action == "delete":
            previous = vault.get_password(service, "sync") or ""
            _cleanup_chunks(vault, service, previous)
            _delete_if_exists(vault, service)
        else:
            val = vault.get_password(service, "sync") or ""
            if val.startswith(_CHUNK_PREFIX):
                try:
                    count = int(val.split(":", 1)[1])
                except ValueError:
                    return ""
                parts: list[str] = []
                for idx in range(max(0, min(count, 32))):
                    part = vault.get_password(f"{service}.p{idx}", "sync")
                    if part is None:
                        return ""
                    parts.append(part)
                return "".join(parts)
            return val
        return ""
    except Exception:
        raise SyncError("vault") from None
