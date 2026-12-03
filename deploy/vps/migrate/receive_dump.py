#!/usr/bin/env python3
"""Receive one database dump streamed from Railway and write it to disk.

    ... | python3 receive_dump.py <output file>

from-railway.sh `dump` runs pg_dump inside the Railway PostgreSQL service
(`railway ssh`) and streams the archive as base64 between two marker lines,
the closing one carrying the archive's SHA-256:

    -----BEGIN DUMP-----
    <base64>
    -----END DUMP <sha256 hex>-----

Anything around the markers (connection banners) is ignored. The file is
written only when the decoded bytes match the SHA-256 and start like a
pg_dump custom archive; it is mode 600.
"""
from __future__ import annotations

import base64
import hashlib
import os
import re
import sys
from pathlib import Path

BEGIN = b"-----BEGIN DUMP-----"
END = re.compile(rb"-----END DUMP ([0-9a-f]{64})-----")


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
    if not payload.startswith(b"PGDMP"):
        print("not a pg_dump custom-format archive", file=sys.stderr)
        return 1
    old = os.umask(0o077)
    try:
        tmp = target.with_name(target.name + ".part")
        tmp.write_bytes(payload)
        os.replace(tmp, target)
    finally:
        os.umask(old)
    print(f"{target.name}: {len(payload)} bytes, sha256 {digest[:12]}… verified")
    return 0


if __name__ == "__main__":
    sys.exit(main())
