#!/usr/bin/env python3
"""Preserve a pg_dumpall globals archive; remove only the target's existing bootstrap CREATE ROLE."""

import argparse
import os
import re
import stat
from pathlib import Path


def derive(source: bytes, bootstrap: str) -> bytes:
    if re.fullmatch(r"[a-z_][a-z_0-9]{0,62}", bootstrap, re.ASCII) is None:
        raise ValueError("bootstrap must be the verified simple PostgreSQL role name")
    ident = bootstrap.encode("ascii")
    create = b"CREATE ROLE " + ident + b";\n"
    alter = b"ALTER ROLE " + ident + b" WITH SUPERUSER "
    lines = source.splitlines(keepends=True)
    if lines.count(create) != 1 or sum(line.startswith(alter) for line in lines) != 1:
        raise ValueError("expected exactly one bootstrap CREATE and SUPERUSER ALTER in the globals dump")
    return b"".join(line for line in lines if line != create)


def main() -> None:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--source-bootstrap", required=True, help="role OID 10 on the source; already created on the isolated target")
    cli.add_argument("source", type=Path)
    cli.add_argument("derived", type=Path)
    args = cli.parse_args()
    limit = 8 * 1024 * 1024
    try:
        with os.fdopen(os.open(args.source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as src:
            mode = os.fstat(src.fileno()).st_mode
            if not stat.S_ISREG(mode) or stat.S_IMODE(mode) & 0o077:
                raise ValueError("source must be a private regular file")
            body = src.read(limit + 1)
            if len(body) > limit:
                raise ValueError("globals exceeds the expected size; review manually")
        result = derive(body, args.source_bootstrap)
        with os.fdopen(os.open(args.derived, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out:
            out.write(result)
    except (OSError, ValueError) as error:
        cli.exit(1, f"checkpoint globals refused: {getattr(error, 'strerror', None) or str(error)}\n")


if __name__ == "__main__":
    main()
