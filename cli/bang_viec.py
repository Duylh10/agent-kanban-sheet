#!/usr/bin/env python3
"""bang-viec — cổng đọc/ghi Bảng việc (Google Sheet + Apps Script API) dùng chung cho mọi AI Agent.

Mục đích: dù bạn dùng Claude Code, Antigravity (agy), Codex hay script tự động, mọi cập nhật đều ghi vào
cùng 1 Google Sheet; khi mở phiên ở công cụ khác, Agent thấy ngay những thẻ vừa thay đổi.

Lệnh chính:
  bang-viec moi   --agent claude              # thẻ thay đổi kể từ lần agent này xem gần nhất
  bang-viec doc   [--bang cong_viec|du_an|all] # danh sách thẻ + làm mới snapshot cục bộ
  bang-viec the   <id>                        # chi tiết 1 thẻ, kèm toàn bộ lịch sử
  bang-viec tim   <chuỗi> [--bang ...]        # tìm trong thẻ & dữ liệu truy nguồn v2 (su_kien/can_cu/so_chot)
  bang-viec ghi   <id> --agent claude --ghi-chu "..." [--tick "Bước 1"] [--bo-tick ..] [--chuyen-cot xong]
                  [--buoc-tiep ".."] [--han YYYY-MM-DD] [--giu ".."] [--viec ".."]
                  [--ro "<rổ>"] [--ky K1-T12] [--loai viec|nen]
  bang-viec ro    [--bang cong_viec]          # xem cấu hình rổ (thứ tự, màu, ẩn, số mốc)
  bang-viec ro    --them "<rổ>" --bang cong_viec --agent claude [--thu-tu 7] [--mau=--l9] [--moc "A|B|C"]
  bang-viec ro    --sua  "<rổ>" --bang cong_viec --agent claude [--an 1|0] [--thu-tu ..] [--mau ..] [--moc ..]
  bang-viec them  <id> --agent claude --bang cong_viec --viec ".." --cot nguoi_duyet [--ro ..] [--han ..]
                  [--giu ..] [--buoc-tiep ..] [--ky K1-T12] [--loai viec|nen] [--tien-do "Bước 1|Bước 2"]
  bang-viec moc   [--ro "<rổ>" --ky K1-T12 --buoc 2 --nhan "Đối chiếu & Kiểm lệch" --agent claude]
  --offline: đọc snapshot cục bộ (~/.agents/bang_viec/snapshot.json) khi không có mạng (hỗ trợ moi, doc, the, tim).

Cấu hình (không lưu khóa vào code):
  - URL Web App API: biến môi trường BANG_VIEC_API_URL hoặc file ~/.config/bang_viec/api_url
  - API key:         biến môi trường BANG_VIEC_API_KEY hoặc file ~/.config/bang_viec/api_key (chmod 600)
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

AGENT_NAME_RE = re.compile(r"^[a-z0-9_-]+$")

HOME = Path.home()
CFG_DIR = HOME / ".config/bang_viec"
URL_FILE = CFG_DIR / "api_url"
KEY_FILE = CFG_DIR / "api_key"
STATE = HOME / ".agents/bang_viec"
SNAP = STATE / "snapshot.json"
SNAP_MD = STATE / "BANG_VIEC.md"
LOG = STATE / "nhat_ky_cuc_bo.jsonl"

COT_TEN = {
    "nguoi_duyet": "Chờ duyệt",
    "agent_1": "Claude",
    "agent_2": "agy / Codex",
    "doi_tac": "Chờ đối tác",
    "ben_ngoai": "Đơn vị nội bộ",
    "moc_sap_toi": "Mốc sắp tới",
    "tu_dong": "Job tự động",
    "xong": "Xong",
    "cho": "Chờ",
}


def die(msg: str, code: int = 1) -> None:
    print(f"LỖI: {msg}", file=sys.stderr)
    sys.exit(code)


def validate_agent_name(agent: str) -> str:
    s = (agent or "").strip()
    if not AGENT_NAME_RE.fullmatch(s):
        die(f"tên --agent không hợp lệ ('{agent}'): chỉ cho phép chữ thường, số, gạch dưới, gạch nối [a-z0-9_-]+")
    return s


def ensure_state_dir(state_dir: Path | None = None) -> Path:
    d = state_dir or STATE
    d.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        os.chmod(d, 0o700)
    except OSError:
        pass
    return d


def write_private_file(path: Path, content: str, append: bool = False) -> None:
    ensure_state_dir(path.parent)
    flags = os.O_WRONLY | os.O_CREAT | (os.O_APPEND if append else os.O_TRUNC)
    fd = os.open(path, flags, 0o600)
    try:
        os.fchmod(fd, 0o600)
    except (AttributeError, OSError):
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    with os.fdopen(fd, "a" if append else "w", encoding="utf-8") as f:
        f.write(content)


def api_url() -> str:
    u = os.environ.get("BANG_VIEC_API_URL", "").strip()
    if not u and URL_FILE.exists():
        u = URL_FILE.read_text(encoding="utf-8").strip()
    if not u or "PASTE_YOUR" in u:
        die(
            f"chưa cấu hình URL Web App API: đặt BANG_VIEC_API_URL hoặc ghi URL vào {URL_FILE}",
            2,
        )
    return u


def api_key() -> str:
    k = os.environ.get("BANG_VIEC_API_KEY", "").strip()
    if not k and KEY_FILE.exists():
        k = KEY_FILE.read_text(encoding="utf-8").strip()
    if not k:
        die(
            f"chưa có API key: đặt BANG_VIEC_API_KEY hoặc tạo {KEY_FILE} (chmod 600). "
            "Có thể đọc bản cũ bằng --offline.",
            2,
        )
    return k


def call(action: str, agent: str = "bot", **body):
    payload = {
        "key": api_key(),
        "nguon": agent,
        "action": action,
        **{k: v for k, v in body.items() if v is not None},
    }
    req = urllib.request.Request(
        api_url(),
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            raw = r.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        die(f"HTTP {e.code} khi gọi Apps Script API ({e.reason}). Kiểm tra URL API hoặc dùng --offline.")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        die(f"không kết nối được tới Apps Script API ({e}). Có thể đọc bản chụp gần nhất bằng --offline.")

    try:
        out = json.loads(raw)
    except json.JSONDecodeError:
        stripped = raw.lstrip()[:80].lower()
        if stripped.startswith("<!doctype html") or stripped.startswith("<html"):
            die(
                "URL trả về trang HTML đăng nhập thay vì JSON. Hãy kiểm tra:\n"
                "  1) Đã dùng đúng URL /exec của dự án BangViec-API (không phải BangViec-UI) chưa?\n"
                "  2) Khi triển khai BangViec-API, mục 'Người có quyền truy cập' đã chọn 'Bất kỳ ai' (Anyone) chưa?"
            )
        die(f"phản hồi từ Apps Script không phải JSON hợp lệ: {raw[:200]}")

    if not out.get("ok", True) and out.get("loi"):
        die(f"API trả lỗi: {out.get('loi')}")
    return out


def cards_of(out: dict) -> list[dict]:
    for k in ("the", "ds", "data", "cards", "items"):
        v = out.get(k)
        if isinstance(v, list):
            return v
    lists = [
        v
        for v in out.values()
        if isinstance(v, list) and v and isinstance(v[0], dict) and "id" in v[0]
    ]
    return lists[0] if lists else []


def load_all(offline: bool = False) -> list[dict]:
    if offline:
        if not SNAP.exists():
            die("chưa có snapshot cục bộ")
        return json.loads(SNAP.read_text(encoding="utf-8"))["the"]
    cards = cards_of(call("doc", bang="all"))
    save_snapshot(cards)
    return cards


def last_hist(c: dict, n: int = 3) -> list[dict]:
    ls = c.get("lich_su") or []
    return ls[-n:] if isinstance(ls, list) else []


def save_snapshot(cards: list[dict]) -> None:
    ensure_state_dir()
    now = dt.datetime.now().isoformat(timespec="seconds")
    write_private_file(
        SNAP,
        json.dumps({"luc": now, "the": cards}, ensure_ascii=False, indent=1),
    )
    lines = [
        f"# Bảng việc — snapshot {now}",
        "",
        "Bản đọc nhanh cho AI Agent (tự sinh bởi `bang-viec`, không sửa tay). Nguồn thật: Google Sheet.",
        "",
    ]
    for bang in sorted({c.get("bang", "") for c in cards}):
        lines += [f"## Bảng `{bang}`", ""]
        for c in sorted(
            (c for c in cards if c.get("bang") == bang),
            key=lambda c: str(c.get("cap_nhat", "")),
            reverse=True,
        ):
            td = c.get("tien_do") or []
            done = sum(1 for x in td if isinstance(x, dict) and x.get("xong"))
            col_lbl = COT_TEN.get(c.get("cot"), c.get("cot"))
            lines.append(
                f"- **{c.get('id')}** [{col_lbl}] {c.get('viec','')}"
                f" — cập nhật {c.get('cap_nhat','')}"
                + (f" — tiến độ {done}/{len(td)}" if td else "")
            )
            if c.get("buoc_tiep"):
                lines.append(f"  - Bước tiếp: {c['buoc_tiep']}")
            for h in last_hist(c, 2):
                lines.append(f"  - {h.get('at','')}: {str(h.get('text',''))[:300]}")
        lines.append("")
    write_private_file(SNAP_MD, "\n".join(lines))


def show_card(c: dict, full: bool = False) -> None:
    col_lbl = COT_TEN.get(c.get("cot"), c.get("cot"))
    loai_tag = " [job nền]" if c.get("loai") == "nen" else ""
    print(f"[{c.get('bang')}] {c.get('id')}{loai_tag} — cột {col_lbl} — cập nhật {c.get('cap_nhat')}")
    print(f"  Việc: {c.get('viec')}")
    for k in ("luong", "ky", "han", "giu", "buoc_tiep", "leo_thang", "duong_dan"):
        val = c.get(k)
        if val and (not isinstance(val, list) or len(val) > 0):
            print(f"  {k}: {val}")
    for x in c.get("tien_do") or []:
        if isinstance(x, dict):
            print(f"  [{'x' if x.get('xong') else ' '}] {x.get('nhan')}")
    for h in (c.get("lich_su") or []) if full else last_hist(c):
        print(f"  · {h.get('at','')}: {h.get('text','')}")


def seen_file(agent: str) -> Path:
    safe = validate_agent_name(agent)
    return STATE / f"da_xem_{safe}.txt"


def cmd_moi(a) -> None:
    safe_agent = validate_agent_name(a.agent)
    cards = load_all(a.offline)
    sf = seen_file(safe_agent)
    since = a.tu or (sf.read_text(encoding="utf-8").strip() if sf.exists() else "")
    news = [c for c in cards if str(c.get("cap_nhat", "")) > since] if since else cards
    news.sort(key=lambda c: str(c.get("cap_nhat", "")))
    print(f"Thẻ thay đổi kể từ {since or '(lần đầu)'}: {len(news)}/{len(cards)}")
    for c in news:
        print()
        show_card(c)
    if not a.offline and not a.tu:
        max_ts = max((str(c.get("cap_nhat", "")) for c in cards), default="")
        now_utc = (
            dt.datetime.now(dt.timezone.utc)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z")
        )
        write_private_file(sf, max_ts or now_utc)


def cmd_doc(a) -> None:
    cards = load_all(a.offline)
    for c in sorted(cards, key=lambda c: str(c.get("cap_nhat", "")), reverse=True):
        if a.bang in ("all", c.get("bang")):
            col_lbl = COT_TEN.get(c.get("cot"), c.get("cot"))
            print(
                f"{str(c.get('cap_nhat',''))[:16]:16} | {str(c.get('bang','')):10} | "
                f"{str(col_lbl):13} | {c.get('id')} | {str(c.get('viec',''))[:90]}"
            )
    print(f"\nSnapshot: {SNAP_MD}")


def cmd_the(a) -> None:
    c = next((c for c in load_all(a.offline) if c.get("id") == a.id), None)
    if not c:
        die(f"không có thẻ {a.id}")
    show_card(c, full=True)


def cmd_tim(a) -> None:
    q = a.chuoi.lower()
    cards = load_all(a.offline)
    hits = [
        c
        for c in cards
        if a.bang in ("all", c.get("bang"))
        and q in json.dumps(c, ensure_ascii=False).lower()
    ]
    print(f"{len(hits)} thẻ có '{a.chuoi}'")
    for c in hits:
        print()
        show_card(c)
        for h in c.get("lich_su") or []:
            if q in str(h.get("text", "")).lower():
                print(f"  » khớp: {h.get('at','')}: {h.get('text','')}")
    if not a.offline and len(a.chuoi.strip()) >= 2:
        v2 = call("tim", agent="bot", q=a.chuoi, bang=a.bang)
        sc = v2.get("so_chot") or []
        cc = v2.get("can_cu") or []
        if sc:
            print(f"\nSố chốt liên quan ({len(sc)}):")
            for r in sc[:15]:
                print(f"  · [{r.get('the_id') or '-'}] {r.get('khoa_chuan')} = {r.get('gia_tri')} {r.get('don_vi') or ''} ({r.get('trang_thai')})")
        if cc:
            print(f"\nCăn cứ liên quan ({len(cc)}):")
            for r in cc[:15]:
                src_txt = r.get("duong_dan") or r.get("url") or ""
                print(f"  · [{r.get('the_id') or '-'}] {r.get('loai')}: {src_txt} {r.get('vi_tri') or ''} — {r.get('mo_ta') or ''}")


def write(action: str, a, **body) -> None:
    if getattr(a, "offline", False):
        die(f"lệnh '{action}' cần kết nối mạng (không hỗ trợ --offline)")
    if not a.agent or a.agent in ("bot",):
        die("lệnh ghi cần --agent <tên> (claude/agy/codex/...) để biết tác giả cập nhật")
    safe_agent = validate_agent_name(a.agent)
    out = call(action, agent=safe_agent, **body)
    write_private_file(
        LOG,
        json.dumps(
            {
                "luc": dt.datetime.now().isoformat(timespec="seconds"),
                "agent": safe_agent,
                "action": action,
                **{k: v for k, v in body.items() if v is not None},
            },
            ensure_ascii=False,
        )
        + "\n",
        append=True,
    )
    load_all()
    c = out.get("the") if isinstance(out.get("the"), dict) else None
    print("Đã ghi." if out.get("ok", True) else out)
    if c:
        show_card(c)


def parse_img_json(raw, flag: str):
    if not raw:
        return None
    try:
        v = json.loads(raw)
    except json.JSONDecodeError as e:
        die(f"{flag} không phải JSON hợp lệ: {e}")
    if not isinstance(v, list):
        die(f"{flag} phải là mảng JSON")
    return v


def cmd_ghi(a) -> None:
    them_anh = parse_img_json(getattr(a, "them_hinh_anh", None), "--them-hinh-anh")
    hinh_anh = parse_img_json(getattr(a, "hinh_anh", None), "--hinh-anh")
    ro_val = a.ro if a.ro is not None else getattr(a, "luong", None)
    write(
        "ghi",
        a,
        the=a.id,
        ghi_chu=a.ghi_chu,
        tick=a.tick or None,
        bo_tick=a.bo_tick or None,
        chuyen_cot=a.chuyen_cot,
        buoc_tiep=a.buoc_tiep,
        han=a.han,
        giu=a.giu,
        viec=a.viec,
        luong=ro_val,
        ky=a.ky,
        loai=a.loai,
        hinh_anh=hinh_anh,
        them_hinh_anh=them_anh,
    )


def cmd_them(a) -> None:
    td = [
        {"nhan": s.strip(), "xong": False}
        for s in (a.tien_do or "").split("|")
        if s.strip()
    ]
    ro_val = a.ro if a.ro is not None else a.luong
    write(
        "them_the",
        a,
        the=a.id,
        bang=a.bang,
        viec=a.viec,
        cot=a.cot,
        luong=ro_val,
        han=a.han,
        giu=a.giu,
        buoc_tiep=a.buoc_tiep,
        ky=a.ky,
        loai=a.loai,
        tien_do=td or None,
    )


def cmd_moc(a) -> None:
    if getattr(a, "offline", False):
        die("lệnh 'moc' cần kết nối mạng (không hỗ trợ --offline)")
    if a.buoc is None:
        r = call("ro_moc", agent="bot")
        for _, v in sorted((r.get("trang_thai") or {}).items()):
            tong = len((r.get("chuan") or {}).get(v["ro"], []))
            print(
                f"{v['ro']:22} {v['ky'] or '-':8} bước {v['buoc']}/{tong} · "
                f"{v['nhan']} · {v['cap_nhat'][:16]} {v['tac_gia']}"
            )
        return
    if not a.agent:
        die("ghi mốc cần --agent")
    safe_agent = validate_agent_name(a.agent)
    r = call("ro_moc", agent=safe_agent, ro=a.ro, ky=a.ky or "", buoc=a.buoc, nhan=a.nhan)
    print("Đã ghi mốc:", r.get("moc"))


def cmd_ro(a) -> None:
    if getattr(a, "offline", False):
        die("lệnh 'ro' cần kết nối mạng (không hỗ trợ --offline)")
    ten = a.them or a.sua
    if not ten:
        r = call("cau_hinh_ro", agent="bot", bang=a.bang)
        cfg = r.get("cau_hinh") or {}
        chuan = cfg.get("chuan") or {}
        print(f"Nguồn cấu hình: {cfg.get('nguon')} (tab = cau_hinh_ro; mac_dinh = hằng số trong code)")
        for b, hl in (cfg.get("hopLe") or {}).items():
            hien = (cfg.get("ro") or {}).get(b, [])
            mau = (cfg.get("mau") or {}).get(b, {})
            print(f"[{b}]")
            for i, x in enumerate(hl, 1):
                an_txt = "(ẩn) " if x not in hien else ""
                print(f"  {i:>2}. {x:24} {an_txt}{mau.get(x, ''):9} {len(chuan.get(x, []))} mốc")
        return
    if not a.agent:
        die("thêm/sửa rổ cần --agent")
    safe_agent = validate_agent_name(a.agent)
    if not a.bang:
        die("thêm/sửa rổ cần --bang")
    moc = None
    if a.moc is not None:
        moc = (
            "[]"
            if a.moc.strip() == "-"
            else json.dumps([x.strip() for x in a.moc.split("|") if x.strip()], ensure_ascii=False)
        )
    r = call(
        "them_ro" if a.them else "sua_ro",
        agent=safe_agent,
        tac_gia=safe_agent,
        bang=a.bang,
        ro=ten,
        thu_tu=a.thu_tu,
        mau=a.mau,
        an=a.an,
        moc_json=moc,
        ghi_chu=a.ghi_chu,
    )
    print("Đã ghi rổ:", json.dumps(r.get("ro"), ensure_ascii=False))


def main() -> None:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--offline", action="store_true", default=argparse.SUPPRESS)

    p = argparse.ArgumentParser(
        prog="bang-viec",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("--offline", action="store_true", default=False)
    sp = p.add_subparsers(dest="cmd", required=True)

    s = sp.add_parser("moi", parents=[common])
    s.add_argument("--agent", required=True)
    s.add_argument("--tu")
    s.set_defaults(f=cmd_moi)

    s = sp.add_parser("doc", parents=[common])
    s.add_argument("--bang", default="all")
    s.set_defaults(f=cmd_doc)

    s = sp.add_parser("the", parents=[common])
    s.add_argument("id")
    s.set_defaults(f=cmd_the)

    s = sp.add_parser("tim", parents=[common])
    s.add_argument("chuoi")
    s.add_argument("--bang", default="all")
    s.set_defaults(f=cmd_tim)

    s = sp.add_parser("ghi", parents=[common])
    s.add_argument("id")
    s.add_argument("--agent", required=True)
    for o in (
        "--ghi-chu",
        "--chuyen-cot",
        "--buoc-tiep",
        "--han",
        "--giu",
        "--viec",
        "--ro",
        "--luong",
        "--ky",
        "--hinh-anh",
        "--them-hinh-anh",
    ):
        s.add_argument(o)
    s.add_argument("--loai", choices=["viec", "nen"])
    s.add_argument("--tick", action="append")
    s.add_argument("--bo-tick", action="append")
    s.set_defaults(f=cmd_ghi)

    s = sp.add_parser("moc", parents=[common])
    s.add_argument("--ro")
    s.add_argument("--ky")
    s.add_argument("--buoc", type=int)
    s.add_argument("--nhan")
    s.add_argument("--agent")
    s.set_defaults(f=cmd_moc)

    s = sp.add_parser("ro", parents=[common])
    s.add_argument("--bang")
    g = s.add_mutually_exclusive_group()
    g.add_argument("--them")
    g.add_argument("--sua")
    s.add_argument("--agent")
    s.add_argument("--thu-tu", type=int)
    s.add_argument("--mau")
    s.add_argument("--an", choices=["0", "1"])
    s.add_argument("--moc")
    s.add_argument("--ghi-chu")
    s.set_defaults(f=cmd_ro)

    s = sp.add_parser("them", parents=[common])
    s.add_argument("id")
    s.add_argument("--agent", required=True)
    s.add_argument("--bang", required=True)
    s.add_argument("--viec", required=True)
    s.add_argument("--cot", required=True)
    for o in ("--ro", "--luong", "--han", "--giu", "--buoc-tiep", "--ky", "--tien-do"):
        s.add_argument(o)
    s.add_argument("--loai", choices=["viec", "nen"])
    s.set_defaults(f=cmd_them)

    a = p.parse_args()
    a.offline = bool(getattr(a, "offline", False))
    a.f(a)


if __name__ == "__main__":
    main()
