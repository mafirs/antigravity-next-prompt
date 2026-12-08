"""在已验证的 CLI 版本中，只提取此次合成会话自己的工具名。"""
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import time


def varint(data, offset):
    value = 0
    for shift in range(0, 70, 7):
        byte = data[offset]
        offset += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, offset
    raise ValueError("invalid varint")


def fields(data, number):
    offset = 0
    while offset < len(data):
        tag, offset = varint(data, offset)
        wire = tag & 7
        if wire == 0:
            _, offset = varint(data, offset)
            continue
        if wire == 2:
            size, offset = varint(data, offset)
        elif wire in (1, 5):
            size = 8 if wire == 1 else 4
        else:
            raise ValueError("invalid wire type")
        end = offset + size
        if end > len(data):
            raise ValueError("incomplete field")
        if tag >> 3 == number:
            if wire != 2:
                raise ValueError("unexpected field type")
            yield data[offset:end]
        offset = end


def names(data):
    # agy 1.5.25 的 CortexStepGeneratorMetadata.chat_model。
    model, = fields(data, 1)
    if not any(fields(model, 2)) or not any(fields(model, 19)):
        raise ValueError("missing model request or response")
    tools = []
    for definition in fields(model, 8):
        name, = fields(definition, 1)
        tools.append(name.decode())
    return tools


def check(runner, session):
    if not re.fullmatch(r'[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}', session):
        raise ValueError("invalid probe session")
    path = Path(runner) / 'gemini/app/conversations' / (session + '.db')
    if path.resolve() != path or not path.parent.is_dir():
        raise ValueError("unexpected database location")
    for _ in range(20):
        if path.exists():
            st = path.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
                raise ValueError("invalid probe database")
            with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=0.1) as db:
                rows = db.execute('SELECT data FROM gen_metadata WHERE length(data) <= 4194304 LIMIT 2').fetchall()
                if len(rows) == 1:
                    return names(rows[0][0])
        time.sleep(0.15)
    raise ValueError("missing probe metadata")


if __name__ == '__main__':
    try:
        print(json.dumps(check(*sys.argv[1:])))
    except (OSError, ValueError, IndexError, sqlite3.Error):
        sys.exit("Could not validate synthetic request metadata.")
