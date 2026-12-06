"""Dojo's pure parts, tested with made-up data (no apps, no Docker). Run: python3 -m pytest tests"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "dojo"))
