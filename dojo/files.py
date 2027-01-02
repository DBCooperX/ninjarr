"""The small files ninjarr and Dojo leave each other (.state/, Dojo's own folder): read without ever failing a
page, and written whole, so the other side never sees half a file."""
import json
import os
import threading


def read_json(path, empty=dict):
    """The JSON in PATH, if that's a dict (or whatever EMPTY makes); anything else, or no file, is an empty one."""
    try:
        got = json.loads(path.read_text())
    except (OSError, ValueError):
        return empty()
    return got if isinstance(got, empty) else empty()


def read_rows(path, sep="\t"):
    """The lines of PATH, each split at tabs (SEP=None: at any space). No file, no rows."""
    try:
        return [line.split(sep) for line in path.read_text(errors="replace").splitlines() if line.strip()]
    except OSError:
        return []


def write(path, text, private=False):
    """Puts TEXT (or bytes) in PATH in one step. PRIVATE: nobody but this user can read it, not even while it's being written.
    The new file waits under a name that starts with a dot; whoever watches the folder skips those."""
    path.parent.mkdir(parents=True, exist_ok=True)
    new = path.with_name(f".{path.name}.{os.getpid()}-{threading.get_ident()}")
    mode = 0o600 if private else 0o644
    with os.fdopen(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode), "wb" if isinstance(text, bytes) else "w") as f:
        f.write(text)
    os.replace(new, path)
