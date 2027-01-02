"""Dojo's pure parts, tested with made-up data (no apps, no Docker). Run: python3 -m pytest tests"""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "dojo"))

# Dojo's folders, empty and thrown away afterwards; set before anything imports common
_tmp = tempfile.TemporaryDirectory(prefix="dojo-tests-")
for var, folder in (("NINJARR_DIR", "ninjarr"), ("DATA_DIR", "data"), ("DOJO_DIR", "own")):
    os.environ[var] = f"{_tmp.name}/{folder}"
    os.mkdir(os.environ[var])
