"""Шифрование архива паролем (scrypt + AES-256-GCM, потоково).

Формат файла:
    MAGIC(8) | salt(16) | log2(N)(1) | r(1) | p(1) | nonce_prefix(8) | чанки...
    чанк = длина шифртекста (4 байта, big-endian) | шифртекст + тег GCM (16)
Nonce чанка = nonce_prefix + номер чанка (4 байта). В AAD входят заголовок и признак «последний чанк»,
поэтому перестановка, удаление и обрезка чанков обнаруживаются. Неверный пароль и повреждение
неразличимы по построению (GCM) — сообщение об ошибке говорит об обоих.
"""

from __future__ import annotations

import hashlib
import os
import struct
from pathlib import Path

from polaris.backup.errors import ArchiveFormatError, BackupError, IntegrityError

MAGIC = b"PLRSENC1"
CHUNK_SIZE = 1024 * 1024
_TAG = 16
_HEADER_LEN = len(MAGIC) + 16 + 3 + 8
_SCRYPT_LOG2_N, _SCRYPT_R, _SCRYPT_P = 15, 8, 1
_MAX_LOG2_N, _MAX_R, _MAX_P = 20, 16, 4  # защита от архива, заставляющего съесть всю память


def _aesgcm(key: bytes):
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    except ImportError as exc:  # pragma: no cover - зависит от окружения
        raise BackupError("для шифрования нужен пакет 'cryptography' (pip install cryptography)") from exc
    return AESGCM(key)


def _derive_key(passphrase: str, salt: bytes, log2_n: int, r: int, p: int) -> bytes:
    if not passphrase:
        raise BackupError("пароль не может быть пустым")
    return hashlib.scrypt(
        passphrase.encode("utf-8"), salt=salt, n=1 << log2_n, r=r, p=p, maxmem=256 * 1024 * 1024, dklen=32
    )


def is_encrypted(path: Path) -> bool:
    try:
        with open(path, "rb") as fh:
            return fh.read(len(MAGIC)) == MAGIC
    except OSError:
        return False


def _nonce(prefix: bytes, counter: int) -> bytes:
    return prefix + struct.pack(">I", counter)


def encrypt_file(src: Path, dst: Path, passphrase: str) -> None:
    salt, prefix = os.urandom(16), os.urandom(8)
    header = MAGIC + salt + bytes([_SCRYPT_LOG2_N, _SCRYPT_R, _SCRYPT_P]) + prefix
    aead = _aesgcm(_derive_key(passphrase, salt, _SCRYPT_LOG2_N, _SCRYPT_R, _SCRYPT_P))
    fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as out, open(src, "rb") as inp:
        out.write(header)
        counter = 0
        current = inp.read(CHUNK_SIZE)
        while True:
            following = inp.read(CHUNK_SIZE) if len(current) == CHUNK_SIZE else b""
            final = not following
            blob = aead.encrypt(_nonce(prefix, counter), current, header + (b"\x01" if final else b"\x00"))
            out.write(struct.pack(">I", len(blob)) + blob)
            if final:
                break
            counter += 1
            current = following
        out.flush()
        os.fsync(out.fileno())


def decrypt_file(src: Path, dst: Path, passphrase: str) -> None:
    from cryptography.exceptions import InvalidTag

    with open(src, "rb") as inp:
        header = inp.read(_HEADER_LEN)
        if len(header) != _HEADER_LEN or not header.startswith(MAGIC):
            raise ArchiveFormatError("файл не является зашифрованным архивом Polaris")
        salt = header[8:24]
        log2_n, r, p = header[24], header[25], header[26]
        prefix = header[27:35]
        if not (1 <= log2_n <= _MAX_LOG2_N and 1 <= r <= _MAX_R and 1 <= p <= _MAX_P):
            raise ArchiveFormatError("недопустимые параметры шифрования в заголовке архива")
        aead = _aesgcm(_derive_key(passphrase, salt, log2_n, r, p))
        fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "wb") as out:
            counter, final_seen = 0, False
            while not final_seen:
                raw_len = inp.read(4)
                if len(raw_len) != 4:
                    raise IntegrityError("зашифрованный архив обрезан")
                (length,) = struct.unpack(">I", raw_len)
                if not _TAG <= length <= CHUNK_SIZE + _TAG:
                    raise ArchiveFormatError("повреждённая структура зашифрованного архива")
                blob = inp.read(length)
                if len(blob) != length:
                    raise IntegrityError("зашифрованный архив обрезан")
                final_seen = not _more(inp)
                try:
                    out.write(aead.decrypt(_nonce(prefix, counter), blob, header + (b"\x01" if final_seen else b"\x00")))
                except InvalidTag:
                    raise IntegrityError("неверный пароль или архив повреждён") from None
                counter += 1
            out.flush()
            os.fsync(out.fileno())


def _more(fh) -> bool:
    pos = fh.tell()
    more = bool(fh.read(1))
    fh.seek(pos)
    return more
