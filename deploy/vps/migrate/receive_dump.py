#!/usr/bin/env python3
"""Receive one database dump streamed from Railway and write it to disk.

    ... | python3 receive_dump.py <output file>

from-railway.sh `dump` runs pg_dump inside the Railway PostgreSQL service
(`railway ssh`), gzips the plain-SQL dump and streams it as base64 between
two marker lines, the closing one carrying the SHA-256 of the gzip file:

    -----BEGIN DUMP-----
    <base64>
    -----END DUMP <sha256 hex>-----

Anything around the markers (connection banners) is ignored. The file is
written (mode 600) only when the decoded bytes match the SHA-256, are one
complete gzip stream, and the SQL inside starts and ends like a pg_dump
plain-format dump (the "dump complete" footer proves pg_dump finished).

Plain SQL rather than pg_dump's custom format: Railway runs PostgreSQL 18
and the server runs 16, whose pg_restore cannot read an 18 archive.
"""
from __future__ import annotations

import base64
import hashlib
import os
import re
import sys
import zlib
from pathlib import Path

BEGIN = b"-----BEGIN DUMP-----"
END = re.compile(rb"-----END DUMP ([0-9a-f]{64})-----")
HEADER = b"-- PostgreSQL database dump\n"
FOOTER = b"-- PostgreSQL database dump complete\n"


def check_sql_gzip(payload: bytes) -> tuple[str | None, int]:
    """Return (problem or None, uncompressed size) without holding the SQL."""
    if not payload.startswith(b"\x1f\x8b"):
        return "not a gzip file", 0
    inflater = zlib.decompressobj(wbits=31)
    head = b""
    tail = b""
    size = 0
    try:
        for offset in range(0, len(payload), 1 << 20):
            chunk = inflater.decompress(payload[offset : offset + (1 << 20)])
            size += len(chunk)
            if len(head) < 4096:
                head += chunk[: 4096 - len(head)]
            tail = (tail + chunk)[-4096:]
        tail = (tail + inflater.flush())[-4096:]
    except zlib.error:
        return "the gzip stream is damaged", size
    if not inflater.eof or inflater.unused_data:
        return "the gzip stream is incomplete", size
    if HEADER not in head:
        return "not a pg_dump plain-format dump", size
    if FOOTER not in tail:
        return "the dump has no 'dump complete' footer (pg_dump did not finish)", size
    return None, size


def main() -> int:
    target = Path(sys.argv[1])
    stream = sys.stdin.buffer.read()
    start = stream.find(BEGIN)
    end = END.search(stream, start + len(BEGIN) if start >= 0 else 0)
    if start < 0 or end is None:
        print("no complete dump in the stream (markers missing)", file=sys.stderr)
        return 1
    payload = base64.b64decode(stream[start + len(BEGIN) : end.start()])
    digest = hashlib.sha256(payload).hexdigest()
    if digest != end.group(1).decode():
        print("SHA-256 mismatch: the dump was damaged in transit", file=sys.stderr)
        return 1
    problem, size = check_sql_gzip(payload)
    if problem:
        print(problem, file=sys.stderr)
        return 1
    old = os.umask(0o077)
    try:
        tmp = target.with_name(target.name + ".part")
        tmp.write_bytes(payload)
        os.replace(tmp, target)
    finally:
        os.umask(old)
    print(
        f"{target.name}: {len(payload)} bytes gzip ({size} bytes SQL), "
        f"sha256 {digest[:12]}… verified"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
