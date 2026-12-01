"""scripts/desktop/gen_update_key.py：生成的密钥与 tauri signer（tauri-cli 2.12.6）格式一致（issue #149）。

另外在沙箱里做过端到端核对（DEVLOG [226]）：本脚本生成的私钥交给 `tauri signer sign` 能签名，签名能用本脚本的公钥验过。
"""
import base64
import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("gen_update_key", ROOT / "scripts" / "desktop" / "gen_update_key.py")
g = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(g)

# tauri signer（tauri-cli 2.12.6）生成的密钥文件第一行与长度。原先这里放了一把 tauri 生成的一次性私钥做对照，
# S 12-01 定清理测试密钥后删掉，只留格式常量；「tauri 生成的私钥本脚本读得出、公钥对得上」的核对记在 DEVLOG [226]。
TAURI_SK_HEADER = "untrusted comment: rsign encrypted secret key"
TAURI_SK_LEN = 158
TAURI_PK_HEADER = "untrusted comment: minisign public key: "


def test_generated_key_has_tauri_layout_and_roundtrips():
    sk, pk = g.make_keypair("口令 pw", seed=bytes(range(32)), key_id=b"\x01" * 8, salt=b"\x02" * 32)
    sk_lines = base64.b64decode(sk).decode().splitlines()
    pk_lines = base64.b64decode(pk).decode().splitlines()
    assert sk_lines[0] == TAURI_SK_HEADER and len(base64.b64decode(sk_lines[1])) == TAURI_SK_LEN
    assert pk_lines[0].startswith(TAURI_PK_HEADER)
    import struct
    raw = base64.b64decode(sk_lines[1])
    assert struct.unpack("<QQ", raw[38:54]) == (g.OPSLIMIT, g.MEMLIMIT)
    assert pk_lines[0].endswith("0101010101010101")
    key_id, seed = g.read_secret(sk, "口令 pw")
    assert key_id == b"\x01" * 8 and seed == bytes(range(32))
    with pytest.raises(ValueError):
        g.read_secret(sk, "wrong")


def test_ed25519_rfc8032_vector_1():
    seed = bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
    assert g.ed25519_public(seed).hex() == "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
    assert g.ed25519_sign(seed, b"").hex() == (
        "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555"
        "fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b")


def test_main_refuses_to_overwrite(tmp_path, monkeypatch):
    out = tmp_path / "k.key"
    out.write_text("old")
    assert g.main(["x", str(out)]) == 1
    assert out.read_text() == "old"
