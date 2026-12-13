#!/usr/bin/env python3
"""Kiểm thử đơn vị cho CLI bang_viec.py (kiểm regex tên agent, chặn path traversal và quyền 0700/0600)."""
from __future__ import annotations

import importlib.util
import os
import stat
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CLI_PATH = ROOT / "cli" / "bang_viec.py"

spec = importlib.util.spec_from_file_location("bang_viec", CLI_PATH)
assert spec and spec.loader
bv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bv)


class TestBangViecCliSecurity(unittest.TestCase):
    def test_validate_agent_name_allows_safe_names(self):
        for name in ("claude", "agy", "codex_1", "claude-mobile", "bot01"):
            self.assertEqual(bv.validate_agent_name(name), name)

    def test_validate_agent_name_blocks_traversal_and_uppercase_or_spaces(self):
        for bad in ("../etc/passwd", "a/b", "a\\b", "Claude", "agent 1", "", "..", "a.b", "ag;rm"):
            with self.assertRaises(SystemExit):
                bv.validate_agent_name(bad)

    def test_private_file_and_dir_permissions(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp) / "bang_viec_state"
            old_state, old_snap, old_md = bv.STATE, bv.SNAP, bv.SNAP_MD
            try:
                bv.STATE = state_dir
                bv.SNAP = state_dir / "snapshot.json"
                bv.SNAP_MD = state_dir / "BANG_VIEC.md"

                bv.save_snapshot([{"id": "t1", "bang": "cong_viec", "cot": "nguoi_duyet", "viec": "Thử"}])
                sf = bv.seen_file("claude")
                bv.write_private_file(sf, "2026-12-13T00:00:00Z")

                dir_mode = stat.S_IMODE(os.stat(state_dir).st_mode)
                snap_mode = stat.S_IMODE(os.stat(bv.SNAP).st_mode)
                md_mode = stat.S_IMODE(os.stat(bv.SNAP_MD).st_mode)
                seen_mode = stat.S_IMODE(os.stat(sf).st_mode)

                self.assertEqual(dir_mode, 0o700, f"Thư mục state phải là 0700, thực tế {oct(dir_mode)}")
                self.assertEqual(snap_mode, 0o600, f"snapshot.json phải là 0600, thực tế {oct(snap_mode)}")
                self.assertEqual(md_mode, 0o600, f"BANG_VIEC.md phải là 0600, thực tế {oct(md_mode)}")
                self.assertEqual(seen_mode, 0o600, f"da_xem_<agent>.txt phải là 0600, thực tế {oct(seen_mode)}")
            finally:
                bv.STATE, bv.SNAP, bv.SNAP_MD = old_state, old_snap, old_md


if __name__ == "__main__":
    unittest.main(verbosity=2)
