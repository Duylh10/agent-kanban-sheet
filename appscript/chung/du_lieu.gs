// du_lieu.gs — lớp dữ liệu Bảng việc (dùng chung cho Web App Giao diện và Web App API).
// Nguồn duy nhất: 1 Google Sheet (cấu hình qua file sheet_id.local -> sheet_id.gs không commit, hoặc Script Properties khóa SHEET_ID).
// Mỗi thẻ = 1 dòng trong tab "the"; các cột mảng lưu dạng JSON.
const SHEET_ID = "<PASTE_YOUR_GOOGLE_SHEET_ID_HERE>";
const TAB_THE = "the", TAB_SKILL = "skill", TAB_META = "meta", TAB_CAU_HINH = "cau_hinh", TAB_NHAT_KY = "nhat_ky_api", TAB_WF = "workflow_chay", TAB_WF_MAU = "wf_mau";
const COT_THE = ["id", "bang", "viec", "luong", "cot", "han", "giu", "nguon", "buoc_tiep", "leo_thang", "ky_hop", "cap_nhat", "skill", "duong_dan", "tien_do", "lich_su", "hinh_anh", "ky", "ma_tags", "loai"];

const BANG_MAC_DINH = "cong_viec";
const BANG_HOP_LE = { cong_viec: 1, du_an: 1 };
const COT_HOP_LE = {
  cong_viec: ["nguoi_duyet", "agent_1", "ben_ngoai", "doi_tac", "tu_dong", "xong"],
  du_an: ["nguoi_duyet", "agent_1", "agent_2", "doi_tac", "moc_sap_toi", "xong"]
};

// RO_HOP_LE / MOC_CHUAN là cấu hình mặc định (fallback) khi chưa có tab cau_hinh_ro.
// Khi vận hành thật, có thể thêm/sửa rổ trực tiếp qua CLI `bang-viec ro` mà không cần sửa code.
const RO_HOP_LE = {
  cong_viec: ["Đối soát & Số liệu", "Khách hàng & Đối tác", "Vận hành định kỳ", "Kiểm soát chất lượng", "Hạ tầng & Tự động hóa", "Công cụ mới"],
  du_an: ["Sản phẩm A", "Đào tạo nội bộ", "Tài liệu & Quy trình", "Thử nghiệm / R&D"]
};
const COT_JSON = { skill: 1, duong_dan: 1, tien_do: 1, lich_su: 1, hinh_anh: 1 };
const MAX_GHI_CHU_LEN = 2000;
const MAX_LICH_SU_CHARS = 40000;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

/** Danh sách lệnh workflow gui_lenh được phép đẩy vào hàng đợi worker (có thể cấu hình thêm qua Script Properties khóa WORKFLOW_CMD_ALLOWLIST, phân tách dấu phẩy). */
const DEFAULT_WF_CMD_ALLOWLIST = ["run_step", "retry_step", "approve_gate", "revise_step", "finalize"];

function layWfCmdAllowlist_() {
  const map = {};
  DEFAULT_WF_CMD_ALLOWLIST.forEach(c => { map[c] = 1; });
  try {
    const raw = PropertiesService.getScriptProperties().getProperty("WORKFLOW_CMD_ALLOWLIST");
    if (raw) {
      raw.split(",").map(s => s.trim()).filter(Boolean).forEach(c => { map[c] = 1; });
    }
  } catch (e) {}
  return map;
}

function kiemWfCmdHopLe_(cmd, allowMapOpt) {
  const c = String(cmd || "").trim();
  if (!c) throw new Error("gui_lenh thiếu tên lệnh cmd");
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(c)) throw new Error("Tên lệnh cmd không hợp lệ");
  const allow = allowMapOpt || layWfCmdAllowlist_();
  if (!allow[c]) {
    throw new Error("Lệnh workflow '" + c + "' không nằm trong danh sách cho phép (WORKFLOW_CMD_ALLOWLIST)");
  }
  return c;
}

/** Cắt mảng lich_su giữ các dòng mới nhất sao cho tổng kích thước JSON luôn dưới ~40.000 ký tự (dưới trần 50.000 ký tự/ô của Sheet). */
function catLichSuTheoDungLuong_(ls, maxChars) {
  const limit = maxChars || MAX_LICH_SU_CHARS;
  let arr = Array.isArray(ls) ? ls.slice(-120) : [];
  while (arr.length > 1 && JSON.stringify(arr).length > limit) {
    arr.shift();
  }
  if (arr.length === 1 && JSON.stringify(arr).length > limit) {
    const one = Object.assign({}, arr[0]);
    const budget = Math.max(200, limit - 120);
    one.text = String(one.text || "").slice(0, budget);
    arr = [one];
  }
  return arr;
}

/** Chống formula injection khi ghi dữ liệu do người dùng / agent gửi vào Google Sheet. */
function escapeSheetCell_(val, maxLen) {
  if (val === undefined || val === null) return "";
  let s = String(val);
  if (maxLen && maxLen > 0 && s.length > maxLen) s = s.slice(0, maxLen);
  if (/^[\s]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function laySheetId_() {
  const localId = (typeof LOCAL_SHEET_ID === "string" && LOCAL_SHEET_ID.trim()) ? LOCAL_SHEET_ID.trim() : "";
  const prop = PropertiesService.getScriptProperties().getProperty("SHEET_ID");
  const id = localId || ((prop && prop.trim()) ? prop.trim() : SHEET_ID);
  if (!id || id.indexOf("PASTE_YOUR") !== -1) {
    throw new Error("Chưa cấu hình SHEET_ID. Ghi ID Google Sheet vào file sheet_id.local rồi chạy ./appscript/dong_bo_du_lieu.sh (hoặc đặt Script Properties khóa SHEET_ID).");
  }
  return id;
}

function ss_() { return SpreadsheetApp.openById(laySheetId_()); }
function tab_(ten) { const s = ss_().getSheetByName(ten); if (!s) throw new Error("Thiếu tab " + ten + " (chạy hàm khoiTaoSheetMau() trong Apps Script Editor lần đầu)"); return s; }

/** Chạy 1 lần đầu tiên trong Apps Script Editor để tự tạo đủ các tab chuẩn và sinh khóa API ngẫu nhiên. */
function khoiTaoSheetMau() {
  const ss = ss_();
  function ensureTab(name, headers) {
    let sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, headers.length).setNumberFormat("@").setValues([headers]);
      sh.setFrozenRows(1);
    }
    return sh;
  }
  ensureTab(TAB_THE, COT_THE);
  ensureTab(TAB_SKILL, ["ten", "json"]);
  const shMeta = ensureTab(TAB_META, ["khoa", "gia_tri"]);
  if (shMeta.getLastRow() < 2) {
    const ts = String(Date.now());
    shMeta.getRange(2, 1, 2, 2).setNumberFormat("@").setValues([["phien_ban", ts], ["ver_the", ts]]);
  }
  ensureTab(TAB_CAU_HINH, ["khoa", "gia_tri"]);
  ensureTab(TAB_NHAT_KY, ["thoi_gian", "nguon", "action", "doi_tuong", "ket_qua"]);
  tabCauHinhRo_();
  // Khởi tạo sẵn map khóa riêng cho từng agent trong Script Properties nếu chưa có (không lưu khóa trong Sheet)
  const sp = PropertiesService.getScriptProperties();
  if (!sp.getProperty("AGENT_API_KEYS") && !Object.keys(sp.getProperties()).some(k => k.indexOf("API_KEY_") === 0)) {
    const sampleKeys = {};
    ["claude", "agy", "codex", "mcp"].forEach(function (ag) {
      sampleKeys["bv_" + ag + "_" + Utilities.getUuid().replace(/-/g, "")] = ag;
    });
    sp.setProperty("AGENT_API_KEYS", JSON.stringify(sampleKeys));
  }
  ["Sheet1", "Trang tính1"].forEach(function (defName) {
    const defSh = ss.getSheetByName(defName);
    if (defSh && defSh.getLastRow() === 0 && ss.getSheets().length > 1) {
      try { ss.deleteSheet(defSh); } catch (e) {}
    }
  });
  return "Đã khởi tạo xong các tab chuẩn trên Google Sheet và sinh AGENT_API_KEYS trong Script Properties (xem Cài đặt dự án -> Thuộc tính tập lệnh).";
}

function kiemCotHopLe_(bang, cot) {
  const ds = COT_HOP_LE[bang];
  if (!ds) return;
  if (ds.indexOf(cot) === -1) {
    throw new Error("Cột '" + cot + "' không thuộc bảng '" + bang + "'. Các cột hợp lệ: " + ds.join(", "));
  }
}

function docThe_(sh, opts) {
  const strictJson = !!(opts && opts.strictJson);
  const onlyId = opts && opts.onlyId ? String(opts.onlyId).trim() : "";
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  const lastCol = Math.min(Math.max(sh.getLastColumn(), COT_THE.length), 30);

  let v;
  let rowOffset = 0;
  if (onlyId) {
    // Chỉ đọc cột A (id) để định vị đúng dòng cần tìm, tránh kéo toàn bộ bảng
    const idCol = sh.getRange(2, 1, lastRow - 1, 1).getValues();
    let hitRow = -1;
    for (let i = 0; i < idCol.length; i++) {
      if (String(idCol[i][0] || "").trim() === onlyId) { hitRow = i + 2; break; }
    }
    if (hitRow === -1) return [];
    const header = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    const rowData = sh.getRange(hitRow, 1, 1, lastCol).getValues()[0];
    v = [header, rowData];
    rowOffset = hitRow - 2;
  } else {
    v = sh.getRange(1, 1, lastRow, lastCol).getValues();
  }

  const h = v[0];
  const out = [];
  for (let i = 1; i < v.length; i++) {
    if (!v[i][0]) continue;
    const realRow = i + 1 + rowOffset;
    const c = { _row: realRow };
    const badCols = [];
    h.forEach((k, j) => {
      let x = v[i][j];
      if (x === "" || x === null) return;
      if (x instanceof Date) x = Utilities.formatDate(x, "Asia/Ho_Chi_Minh", "yyyy-MM-dd");
      if (COT_JSON[k]) {
        try {
          x = JSON.parse(x);
        } catch (e) {
          badCols.push(k);
          if (strictJson) {
            throw new Error("Dữ liệu JSON bị hỏng ở thẻ '" + String(v[i][0]) + "' (dòng " + realRow + ", cột '" + k + "'). Từ chối ghi đè để bảo vệ dữ liệu gốc.");
          }
          return;
        }
      }
      c[k] = (k === "han" || k === "ky_hop") ? String(x) : x;
    });
    if (badCols.length) c._corrupt_json_cols = badCols;
    out.push(c);
  }
  return out;
}

function ghiDong_(sh, row, c) {
  if (c && Array.isArray(c._corrupt_json_cols) && c._corrupt_json_cols.length) {
    throw new Error("Thẻ '" + c.id + "' có cột JSON hỏng (" + c._corrupt_json_cols.join(", ") + "); không ghi đè thành rỗng.");
  }
  damBaoCotThe_(sh);
  const vals = COT_THE.map(k => {
    const x = c[k];
    if (x === undefined || x === null) return "";
    if (COT_JSON[k]) {
      const s = JSON.stringify(x);
      if (s.length > 49500) throw new Error("Cột JSON '" + k + "' vượt giới hạn an toàn 49.500 ký tự của một ô Google Sheet");
      return s;
    }
    return escapeSheetCell_(x);
  });
  sh.getRange(row, 1, 1, COT_THE.length).setNumberFormat("@").setValues([vals]);
}

function tangPhienBan_() {
  const p = PropertiesService.getScriptProperties();
  const n = Number(p.getProperty("phien_ban") || 0) + 1;
  p.setProperty("phien_ban", String(n));
  const ts = String(Date.now());
  const m = tab_(TAB_META), v = m.getDataRange().getValues();
  for (let i = 0; i < v.length; i++) {
    if (v[i][0] === "phien_ban") {
      xoaCache_(String(v[i][1]));
      m.getRange(i + 1, 2).setNumberFormat("@").setValue(ts);
      return;
    }
  }
  xoaCache_("0");
  m.appendRow(["phien_ban", ts]);
  m.getRange(m.getLastRow(), 1, 1, 2).setNumberFormat("@");
}

function xoaCache_(ver) {
  try {
    const v = ver || phienBan();
    const keys = ["skills_v1"];
    Object.keys(BANG_HOP_LE).forEach(b => {
      keys.push("bd_" + b + "_" + v, "bd_" + b);
    });
    CacheService.getScriptCache().removeAll(keys);
  } catch (e) {}
}

function docMetaRows_() {
  const m = tab_(TAB_META);
  const lastRow = m.getLastRow();
  if (lastRow < 1) return [];
  return m.getRange(1, 1, lastRow, 2).getValues();
}

function phienBan() {
  const v = docMetaRows_();
  for (const r of v) if (r[0] === "phien_ban") return String(r[1]);
  return "0";
}

function docHeartbeat_() {
  try {
    const v = docMetaRows_();
    for (const r of v) {
      if (r[0] === "worker_heartbeat" && r[1]) {
        return JSON.parse(String(r[1]));
      }
    }
  } catch (e) {}
  return null;
}

function capNhatHeartbeat(hb) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error("Hệ thống đang bận, thử lại sau vài giây");
  try {
    const m = tab_(TAB_META);
    const lastRow = Math.max(m.getLastRow(), 1);
    const v = m.getRange(1, 1, lastRow, 2).getValues();
    const payload = Object.assign({}, hb || {}, { ts: new Date().toISOString() });
    const raw = JSON.stringify(payload);
    for (let i = 0; i < v.length; i++) {
      if (v[i][0] === "worker_heartbeat") {
        m.getRange(i + 1, 2).setNumberFormat("@").setValue(raw);
        return payload;
      }
    }
    m.appendRow(["worker_heartbeat", raw]);
    m.getRange(m.getLastRow(), 1, 1, 2).setNumberFormat("@");
    return payload;
  } finally {
    lock.releaseLock();
  }
}

function phienBanVaHb() {
  const v = docMetaRows_();
  let ver = "0", hb = null;
  for (const r of v) {
    if (r[0] === "phien_ban") ver = String(r[1]);
    else if (r[0] === "worker_heartbeat" && r[1]) {
      try { hb = JSON.parse(String(r[1])); } catch (e) {}
    }
  }
  return { ver: ver, hb: hb };
}

function stamp_() { return Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "HH:mm dd/MM"); }

/** Đọc toàn bộ dữ liệu 1 bảng: thẻ + skill + meta + workflow. */
function layDuLieu(bang, boQuaCache) {
  if (!BANG_HOP_LE[bang]) bang = BANG_MAC_DINH;
  const ver = phienBan();
  const cache = CacheService.getScriptCache();
  let skillsData = null;
  if (!boQuaCache) {
    try {
      const hitBd = cache.get("bd_" + bang + "_" + ver);
      if (hitBd) return JSON.parse(hitBd);
      const hitSk = cache.get("skills_v1");
      if (hitSk) skillsData = JSON.parse(hitSk);
    } catch (e) {}
  }

  const cards = docThe_(tab_(TAB_THE)).filter(c => c.bang === bang).map(c => { delete c._row; return c; });
  if (!skillsData) {
    const shSk = ss_().getSheetByName(TAB_SKILL);
    const sv = shSk ? shSk.getDataRange().getValues() : [];
    const skills = [];
    let meta = null;
    for (let i = 1; i < sv.length; i++) {
      if (!sv[i][0]) continue;
      let d; try { d = JSON.parse(sv[i][1]); } catch (e) { continue; }
      if (sv[i][0] === "_meta") meta = d; else skills.push(d);
    }
    skillsData = { skills: skills, meta: meta };
    try {
      const skJson = JSON.stringify(skillsData);
      if (Utilities.newBlob(skJson).getBytes().length < 98000) cache.put("skills_v1", skJson, 300);
    } catch (e) {}
  }

  const out = { bang: bang, cards: cards, skills: skillsData.skills, meta: skillsData.meta, wfRuns: layWorkflow_(), workerHb: docHeartbeat_(), phienBan: ver, verThe: docMeta_("ver_the"), roMoc: (function () { try { return layMoc(); } catch (e) { return null; } })() };
  try {
    const bdJson = JSON.stringify(out);
    if (Utilities.newBlob(bdJson).getBytes().length < 98000) cache.put("bd_" + bang + "_" + ver, bdJson, 300);
  } catch (e) {}
  return out;
}

/** Xóa cache ScriptCache và đọc mới trực tiếp từ Google Sheet. */
function lamMoiCache(bang) {
  xoaCache_();
  return layDuLieu(bang, true);
}

function wfTab_(createIfMissing) {
  let sh = ss_().getSheetByName(TAB_WF);
  if (!sh && createIfMissing) {
    sh = ss_().insertSheet(TAB_WF);
    sh.getRange(1, 1, 1, 9).setNumberFormat("@").setValues([["skill", "trang_thai", "buoc_hien_tai", "bat_dau", "cap_nhat", "cac_buoc", "the_id", "nguon", "du_lieu"]]);
  } else if (sh && createIfMissing && sh.getLastColumn() < 9) {
    sh.getRange(1, 9).setNumberFormat("@").setValue("du_lieu");
  }
  return sh;
}

function layWorkflow_(skillOpt) {
  const sh = wfTab_(false);
  if (!sh) return skillOpt ? null : {};
  const v = sh.getDataRange().getValues();
  const out = {};
  for (let i = 1; i < v.length; i++) {
    const sk = String(v[i][0] || "").trim();
    if (!sk) continue;
    let steps = {};
    try { steps = v[i][5] ? JSON.parse(v[i][5]) : {}; } catch (e) { steps = {}; }
    let duLieu = {};
    try { duLieu = v[i][8] ? JSON.parse(v[i][8]) : {}; } catch (e) { duLieu = {}; }
    const obj = {
      skill: sk,
      trang_thai: String(v[i][1] || "cho"),
      buoc_hien_tai: String(v[i][2] || ""),
      bat_dau: String(v[i][3] || ""),
      cap_nhat: String(v[i][4] || ""),
      cac_buoc: steps,
      the_id: String(v[i][6] || ""),
      nguon: String(v[i][7] || ""),
      du_lieu: duLieu,
      _row: i + 1
    };
    if (skillOpt && sk === skillOpt) return obj;
    out[sk] = obj;
  }
  return skillOpt ? null : out;
}

function capNhatWorkflow(skill, lenh, buocMa, opts, tacGia) {
  if (!skill) throw new Error("Thiếu tên skill");
  opts = opts || {};
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error("Hệ thống đang bận, thử lại sau vài giây");
  try {
    const sh = wfTab_(true);
    const cur = layWorkflow_(skill);
    const now = new Date();
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const rowIdx = cur ? cur._row : (sh.getLastRow() + 1);
    let run = cur ? Object.assign({}, cur) : { skill: skill, trang_thai: "cho", buoc_hien_tai: "", bat_dau: "", cap_nhat: nowIso, cac_buoc: {}, the_id: "", nguon: "", du_lieu: {} };
    delete run._row;
    let steps = Object.assign({}, run.cac_buoc || {});
    let duLieu = Object.assign({}, run.du_lieu || {});

    function closeStep(ma, tt, note) {
      const s = steps[ma] ? Object.assign({}, steps[ma]) : { tt: tt, bat_dau: nowIso };
      const stMs = s.bat_dau ? Date.parse(s.bat_dau) : nowMs;
      s.tt = tt;
      s.ket_thuc = nowIso;
      s.ms = Math.max(0, nowMs - (isNaN(stMs) ? nowMs : stMs));
      if (note !== undefined && note !== "") s.ghi_chu = String(note);
      steps[ma] = s;
    }

    function appendLog(msg, b) {
      if (!msg) return;
      const logs = Array.isArray(duLieu.logs) ? duLieu.logs.slice() : [];
      logs.push({ t: nowMs, at: stamp_(), buoc: b || buocMa || run.buoc_hien_tai || "", msg: String(msg).slice(0, 400) });
      duLieu.logs = logs.slice(-25);
    }

    const revs = Object.assign({}, duLieu._rev || {});
    function bumpRev(k) {
      if (!k || k === "_rev" || k === "logs" || k === "tien_do") return;
      revs[k] = Number(revs[k] || 0) + 1;
    }

    if (lenh === "dat_lai") {
      run = { skill: skill, trang_thai: "cho", buoc_hien_tai: "", bat_dau: "", cap_nhat: nowIso, cac_buoc: {}, the_id: opts.the_id || "", nguon: tacGia || "ui", du_lieu: {} };
      duLieu = {};
    } else if (lenh === "bat_dau" || lenh === "chay") {
      if (!run.bat_dau || run.trang_thai === "xong" || run.trang_thai === "loi" || run.trang_thai === "cho") {
        run.bat_dau = nowIso;
        steps = {};
      }
      Object.keys(steps).forEach(k => {
        if (k !== buocMa && (steps[k].tt === "dang_chay" || steps[k].tt === "cho_duyet")) closeStep(k, "xong");
      });
      if (buocMa) {
        const tt = opts.trang_thai === "cho_duyet" ? "cho_duyet" : "dang_chay";
        steps[buocMa] = { tt: tt, bat_dau: nowIso, ghi_chu: String(opts.ghi_chu || "") };
        run.buoc_hien_tai = buocMa;
        run.trang_thai = tt;
      } else {
        run.trang_thai = "dang_chay";
      }
      run.cac_buoc = steps;
    } else if (lenh === "gui_lenh") {
      const validCmd = kiemWfCmdHopLe_(opts.cmd);
      if (!run.bat_dau || run.trang_thai === "xong" || run.trang_thai === "loi" || run.trang_thai === "cho" || opts.reset_steps) {
        run.bat_dau = nowIso;
        steps = {};
      }
      if (opts.mark_done && Array.isArray(opts.mark_done)) {
        opts.mark_done.forEach(m => {
          if (steps[m] && (steps[m].tt === "dang_chay" || steps[m].tt === "cho_duyet")) closeStep(m, "xong");
          else if (!steps[m]) steps[m] = { tt: "xong", bat_dau: nowIso, ket_thuc: nowIso, ms: 0 };
        });
      }
      Object.keys(steps).forEach(k => {
        if (k !== buocMa && (steps[k].tt === "dang_chay" || steps[k].tt === "cho_duyet")) closeStep(k, "xong");
      });
      if (buocMa) {
        const tt = opts.trang_thai || "dang_chay";
        steps[buocMa] = { tt: tt, bat_dau: nowIso, ghi_chu: String(opts.ghi_chu || "Đang chờ Worker nhận...") };
        run.buoc_hien_tai = buocMa;
        run.trang_thai = tt;
      }
      run.cac_buoc = steps;
      duLieu.pending_cmd = {
        id: Utilities.getUuid().slice(0, 8),
        cmd: validCmd,
        buoc: String(buocMa || ""),
        payload: opts.payload || {},
        at: nowIso
      };
      bumpRev("pending_cmd");
    } else if (lenh === "xong_buoc") {
      if (buocMa) closeStep(buocMa, "xong", opts.ghi_chu);
      if (opts.buoc_tiep) {
        const ttNext = opts.cho_duyet ? "cho_duyet" : "dang_chay";
        steps[opts.buoc_tiep] = { tt: ttNext, bat_dau: nowIso, ghi_chu: String(opts.ghi_chu_tiep || "") };
        run.buoc_hien_tai = opts.buoc_tiep;
        run.trang_thai = ttNext;
      } else if (opts.ket_thuc) {
        run.buoc_hien_tai = "";
        run.trang_thai = "xong";
      }
      run.cac_buoc = steps;
    } else if (lenh === "loi") {
      if (buocMa) closeStep(buocMa, "loi", opts.ghi_chu);
      run.trang_thai = "loi";
      run.cac_buoc = steps;
      duLieu.pending_cmd = null;
      bumpRev("pending_cmd");
    } else if (lenh === "ket_thuc") {
      Object.keys(steps).forEach(k => {
        if (steps[k].tt === "dang_chay" || steps[k].tt === "cho_duyet") closeStep(k, "xong", opts.ghi_chu);
      });
      run.buoc_hien_tai = "";
      run.trang_thai = "xong";
      run.cac_buoc = steps;
      duLieu.pending_cmd = null;
      bumpRev("pending_cmd");
    }

    if (lenh !== "dat_lai") {
      if (opts.du_lieu && typeof opts.du_lieu === "object") {
        duLieu = Object.assign({}, opts.du_lieu);
        Object.keys(duLieu).forEach(bumpRev);
      }
      if (opts.du_lieu_patch && typeof opts.du_lieu_patch === "object") {
        Object.keys(opts.du_lieu_patch).forEach(k => {
          duLieu[k] = opts.du_lieu_patch[k];
          bumpRev(k);
        });
      }
      if (opts.clear_cmd) { duLieu.pending_cmd = null; bumpRev("pending_cmd"); }
      if (opts.log_msg) appendLog(opts.log_msg);
      duLieu._rev = revs;
    }

    run.du_lieu = duLieu;
    run.cap_nhat = nowIso;
    if (opts.the_id) run.the_id = String(opts.the_id);
    if (tacGia) run.nguon = String(tacGia);

    let duLieuStr = JSON.stringify(run.du_lieu || {});
    if (duLieuStr.length > 49000) {
      duLieuStr = catJsonDuLieu_(duLieu, 49000);
      run.du_lieu = JSON.parse(duLieuStr);
    }

    const rowVals = [
      escapeSheetCell_(run.skill, 200),
      escapeSheetCell_(run.trang_thai, 60),
      escapeSheetCell_(run.buoc_hien_tai, 60),
      escapeSheetCell_(run.bat_dau, 60),
      escapeSheetCell_(run.cap_nhat, 60),
      JSON.stringify(run.cac_buoc || {}),
      escapeSheetCell_(run.the_id || "", 200),
      escapeSheetCell_(run.nguon || "", 120),
      duLieuStr
    ];
    sh.getRange(rowIdx, 1, 1, 9).setNumberFormat("@").setValues([rowVals]);
    tangPhienBan_();
    return run;
  } finally { lock.releaseLock(); }
}

/** Cắt JSON du_lieu dưới trần 50.000 ký tự/ô của Google Sheet mà vẫn giữ JSON hợp lệ. */
function catJsonDuLieu_(obj, maxChars) {
  const cap = maxChars || 49000;
  let d;
  try { d = JSON.parse(JSON.stringify(obj || {})); } catch (_) { d = {}; }
  let s = JSON.stringify(d);
  if (s.length <= cap) return s;
  const trimStr = (v, n) => (typeof v === "string" && v.length > n ? v.slice(0, Math.max(0, n - 3)) + "..." : v);
  if (Array.isArray(d.logs)) d.logs = d.logs.slice(-5);
  s = JSON.stringify(d);
  if (s.length <= cap) return s;
  Object.keys(d).forEach(k => {
    if (k === "_rev" || k === "pending_cmd" || k === "tien_do") return;
    if (typeof d[k] === "string") d[k] = trimStr(d[k], 300);
    else if (k !== "ket_qua" && k !== "input") delete d[k];
  });
  s = JSON.stringify(d);
  if (s.length <= cap) return s;
  return JSON.stringify({ _rev: d._rev || {}, pending_cmd: d.pending_cmd, _truncated: true });
}

function layWfNhe(skill, clientRevs) {
  const metaInfo = phienBanVaHb();
  const run = layWorkflow_(skill);
  if (!run) return { ver: metaInfo.ver, hb: metaInfo.hb, found: false };
  const dl = run.du_lieu || {};
  const srvRevs = dl._rev || {};
  const cli = clientRevs || {};
  const thayDoi = {};
  Object.keys(dl).forEach(k => {
    if (k === "_rev" || k === "logs" || k === "tien_do") return;
    const sv = Number(srvRevs[k] || 1);
    const cv = Number(cli[k] || 0);
    if (sv > cv) thayDoi[k] = dl[k];
  });
  return {
    ver: metaInfo.ver,
    hb: metaInfo.hb,
    found: true,
    skill: run.skill,
    trang_thai: run.trang_thai,
    buoc_hien_tai: run.buoc_hien_tai,
    bat_dau: run.bat_dau,
    cap_nhat: run.cap_nhat,
    cac_buoc: run.cac_buoc || {},
    nguon: run.nguon || "",
    tien_do: dl.tien_do || null,
    logs: Array.isArray(dl.logs) ? dl.logs.slice(-8) : [],
    rev: srvRevs,
    thay_doi: thayDoi
  };
}

function wfMauTab_(createIfMissing) {
  let sh = ss_().getSheetByName(TAB_WF_MAU);
  if (!sh && createIfMissing) {
    sh = ss_().insertSheet(TAB_WF_MAU);
    sh.getRange(1, 1, 1, 10).setNumberFormat("@").setValues([["id", "ten", "skill", "slug", "tao_luc", "tong_ms", "cac_buoc", "du_lieu", "su_kien", "an"]]);
  }
  return sh;
}

function luuMau(body) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error("Hệ thống đang bận, thử lại sau vài giây");
  try {
    const sh = wfMauTab_(true);
    const v = sh.getDataRange().getValues();
    const id = String(body.id || Utilities.getUuid().slice(0, 8)).trim();
    const skill = String(body.skill || "sample-workflow").trim();
    const slug = String(body.slug || "").trim();
    const ten = String(body.ten || slug || id).trim();
    const taoLuc = String(body.tao_luc || new Date().toISOString());
    const tongMs = Number(body.tong_ms || 0);
    const cacBuocStr = JSON.stringify(body.cac_buoc || {});
    let dlObj = Object.assign({}, body.du_lieu || {});
    delete dlObj.pending_cmd;
    const dlStr = catJsonDuLieu_(dlObj, 45000);
    let skList = Array.isArray(body.su_kien) ? body.su_kien : [];
    let skStr = JSON.stringify(skList);
    while (skStr.length > 45000 && skList.length > 5) {
      skList = skList.slice(-Math.floor(skList.length * 0.8));
      skStr = JSON.stringify(skList);
    }
    let rowIdx = sh.getLastRow() + 1;
    for (let i = 1; i < v.length; i++) {
      if (String(v[i][0] || "") === id || (slug && String(v[i][2] || "") === skill && String(v[i][3] || "") === slug)) {
        rowIdx = i + 1;
        break;
      }
    }
    const vals = [
      escapeSheetCell_(id, 120),
      escapeSheetCell_(ten, 300),
      escapeSheetCell_(skill, 200),
      escapeSheetCell_(slug, 200),
      escapeSheetCell_(taoLuc, 60),
      String(tongMs),
      cacBuocStr,
      dlStr,
      skStr,
      body.an ? "1" : ""
    ];
    sh.getRange(rowIdx, 1, 1, 10).setNumberFormat("@").setValues([vals]);
    return { id: id, ten: ten, skill: skill, slug: slug, tao_luc: taoLuc, tong_ms: tongMs };
  } finally { lock.releaseLock(); }
}

function layMauList(skillOpt) {
  const sh = wfMauTab_(false);
  if (!sh) return [];
  const v = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < v.length; i++) {
    const id = String(v[i][0] || "").trim();
    if (!id || String(v[i][9] || "") === "1") continue;
    const sk = String(v[i][2] || "").trim();
    if (skillOpt && sk !== skillOpt) continue;
    out.push({
      id: id,
      ten: String(v[i][1] || id),
      skill: sk,
      slug: String(v[i][3] || ""),
      tao_luc: String(v[i][4] || ""),
      tong_ms: Number(v[i][5] || 0)
    });
  }
  return out.reverse();
}

function layMauChiTiet(id) {
  const sh = wfMauTab_(false);
  if (!sh) return null;
  const v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0] || "").trim() === String(id || "").trim()) {
      let cb = {}, dl = {}, ev = [];
      try { cb = v[i][6] ? JSON.parse(v[i][6]) : {}; } catch (e) {}
      try { dl = v[i][7] ? JSON.parse(v[i][7]) : {}; } catch (e) {}
      try { ev = v[i][8] ? JSON.parse(v[i][8]) : []; } catch (e) {}
      return {
        id: String(v[i][0]),
        ten: String(v[i][1] || ""),
        skill: String(v[i][2] || ""),
        slug: String(v[i][3] || ""),
        tao_luc: String(v[i][4] || ""),
        tong_ms: Number(v[i][5] || 0),
        cac_buoc: cb,
        du_lieu: dl,
        su_kien: ev
      };
    }
  }
  return null;
}

/** Sửa 1 thẻ. patch: các trường cần đổi; themLichSu: chuỗi ghi chú thêm vào lịch sử. */
function capNhatThe(id, patch, themLichSu, tacGia) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error("Hệ thống đang bận, thử lại sau vài giây");
  try {
    const sh = tab_(TAB_THE);
    const c = docThe_(sh, { strictJson: true, onlyId: id })[0];
    if (!c) throw new Error("Không có thẻ " + id);
    if (themLichSu && String(themLichSu).length > MAX_GHI_CHU_LEN) {
      throw new Error("ghi_chu vượt quá giới hạn " + MAX_GHI_CHU_LEN + " ký tự (" + String(themLichSu).length + " ký tự)");
    }
    if (patch && patch.cot !== undefined && patch.cot !== null && String(patch.cot).trim() !== "") {
      kiemCotHopLe_(c.bang, String(patch.cot).trim());
    }
    Object.keys(patch || {}).forEach(k => {
      if (k === "_them_hinh_anh") return;
      if (COT_THE.indexOf(k) > 0 && k !== "bang") c[k] = patch[k];
    });
    if (Array.isArray(patch && patch._them_hinh_anh) && patch._them_hinh_anh.length) {
      const oldImgs = Array.isArray(c.hinh_anh) ? c.hinh_anh.slice() : [];
      const seenImg = {};
      const imgKey = it => typeof it === "string" ? it : String((it && (it.file_id || it.url)) || "");
      oldImgs.forEach(it => { const k = imgKey(it); if (k) seenImg[k] = true; });
      patch._them_hinh_anh.forEach(it => {
        const k = imgKey(it);
        if (k && !seenImg[k]) { seenImg[k] = true; oldImgs.push(it); }
      });
      c.hinh_anh = oldImgs;
    }
    if (themLichSu) {
      const ls = Array.isArray(c.lich_su) ? c.lich_su.slice() : [];
      ls.push({ at: stamp_(), text: (tacGia ? "[" + tacGia + "] " : "") + String(themLichSu).slice(0, MAX_GHI_CHU_LEN) });
      c.lich_su = catLichSuTheoDungLuong_(ls, MAX_LICH_SU_CHARS);
    }
    c.cap_nhat = new Date().toISOString();
    if (!c.ky) c.ky = trichKy_([c.viec, c.luong, c.buoc_tiep].join(" "));
    c.ma_tags = trichMa_([c.viec, c.luong, c.buoc_tiep, themLichSu || "", c.ky || ""].join(" "), c.ma_tags);
    ghiDong_(sh, c._row, c);
    const canhBao = [];
    if (themLichSu && String(themLichSu).trim()) {
      try { ghiSuKienNoLock_({ the_id: id, ky: c.ky, tac_gia: tacGia || "ui", loai: (patch && patch._loai_su_kien) || "viec_lam", noi_dung: themLichSu }); }
      catch (e) { ghiLoiV2_(tacGia, "capNhatThe", id, e); canhBao.push("v2_su_kien_loi"); }
    }
    if (luongNgoaiRo_(c.bang, c.luong)) canhBao.push("luong_ngoai_danh_sach_ro");
    tangPhienBanThe_();
    delete c._row;
    if (canhBao.length) c._warnings = canhBao;
    return c;
  } finally { lock.releaseLock(); }
}

/** Thêm thẻ mới vào bảng. */
function themThe(bang, body, tacGia) {
  if (!BANG_HOP_LE[bang]) throw new Error("Bảng không hợp lệ: " + bang);
  if (!body || !String(body.viec || "").trim()) throw new Error("Thiếu tên việc");
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error("Hệ thống đang bận, thử lại sau vài giây");
  try {
    const sh = tab_(TAB_THE);
    const c = Object.assign({}, body);
    c.id = c.id || (bang + "-" + Utilities.getUuid().slice(0, 8));
    if (docThe_(sh, { onlyId: c.id }).length > 0) throw new Error("Trùng mã thẻ " + c.id);
    c.bang = bang;
    c.cot = String(c.cot || "nguoi_duyet").trim();
    kiemCotHopLe_(bang, c.cot);
    if (c.loai !== undefined && c.loai !== null) c.loai = (String(c.loai).trim() === "nen") ? "nen" : "viec";
    c.lich_su = [{ at: stamp_(), text: (tacGia ? "[" + tacGia + "] " : "") + "Tạo thẻ" }];
    c.cap_nhat = new Date().toISOString();
    if (!c.ky) c.ky = trichKy_([c.viec, c.luong, c.buoc_tiep].join(" "));
    c.ma_tags = trichMa_([c.viec, c.luong, c.buoc_tiep, c.ky || ""].join(" "), c.ma_tags);
    ghiDong_(sh, sh.getLastRow() + 1, c);
    try { ghiSuKienNoLock_({ the_id: c.id, ky: c.ky, tac_gia: tacGia || "ui", loai: "viec_lam", noi_dung: "Tạo thẻ: " + c.viec }); }
    catch (e) { ghiLoiV2_(tacGia, "themThe", c.id, e); c._warnings = ["v2_su_kien_loi"]; }
    if (luongNgoaiRo_(c.bang, c.luong)) c._warnings = (c._warnings || []).concat(["luong_ngoai_danh_sach_ro"]);
    tangPhienBanThe_();
    return c;
  } finally { lock.releaseLock(); }
}

/** Ảnh lưu trên Drive (hinh_anh: [{caption, file_id}]) -> data URL để hiện trong trang. */
function layAnh(fileIds) {
  return (fileIds || []).slice(0, 12).map(id => {
    try {
      const b = DriveApp.getFileById(id).getBlob();
      return "data:" + b.getContentType() + ";base64," + Utilities.base64Encode(b.getBytes());
    } catch (e) { return ""; }
  });
}

// =====================================================================================
// v2 — truy nguồn gốc & tra cứu: su_kien / can_cu / so_chot + ma_tags
// =====================================================================================
const TAB_SK = "su_kien", TAB_CC = "can_cu", TAB_SC = "so_chot";
const COT_SK = ["id", "the_id", "ky", "tac_gia", "loai", "noi_dung", "can_cu_ids", "so_chot_ids", "ma_tags", "thoi_gian", "thieu_can_cu"];
const COT_CC = ["id", "the_id", "loai", "may", "duong_dan", "url", "vi_tri", "sha256", "mo_ta", "ma_tags", "ky", "luc_tao", "tac_gia"];
const COT_SC = ["id", "the_id", "ky", "khoa_chuan", "chi_tieu", "vi_tri_hien_thi", "gia_tri", "don_vi", "cach_tinh", "trang_thai", "su_kien_id", "can_cu_ids", "thay_the_id", "ma_tags", "cap_nhat", "tac_gia", "thieu_can_cu"];
const LOAI_SK = { quyet_dinh: 1, so_lieu: 1, viec_lam: 1, canh_bao: 1, hoi: 1 };
const LOAI_CC = { file: 1, o_sheet: 1, mail: 1, chung_tu: 1, anh: 1, drive: 1, chat: 1, transcript: 1, web: 1 };
const MAY_CC = { LOCAL: 1, SERVER: 1, CLOUD: 1, DRIVE: 1, WEB: 1, MAIL: 1, CHAT: 1 };
const TT_SC = { gia_dinh: 1, da_duyet: 1, doi_tac_xac_nhan: 1, cho_doi_tac: 1, do_tinh: 1, da_huy: 1 };
const JSON_V2 = { can_cu_ids: 1, so_chot_ids: 1 };

let _cotTheOk = false;
function damBaoCotThe_(sh) {
  if (_cotTheOk) return;
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const h = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  COT_THE.forEach((k, j) => { if (String(h[j] || "") !== k) sh.getRange(1, j + 1).setNumberFormat("@").setValue(k); });
  _cotTheOk = true;
}

function tabV2_(ten, cot) {
  const ss = ss_();
  let sh = ss.getSheetByName(ten);
  if (!sh) {
    sh = ss.insertSheet(ten);
    sh.getRange(1, 1, 1, cot.length).setNumberFormat("@").setValues([cot]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function docMeta_(khoa) {
  const v = tab_(TAB_META).getDataRange().getValues();
  for (const r of v) if (r[0] === khoa) return String(r[1]);
  return "0";
}

function tangVerThe_() {
  const m = tab_(TAB_META), v = m.getDataRange().getValues(), ts = String(Date.now());
  for (let i = 0; i < v.length; i++) if (v[i][0] === "ver_the") { m.getRange(i + 1, 2).setNumberFormat("@").setValue(ts); return ts; }
  m.appendRow(["ver_the", ts]);
  m.getRange(m.getLastRow(), 1, 1, 2).setNumberFormat("@");
  return ts;
}

/** Trích mã tra cứu tổng quát (mã hồ sơ/hợp đồng, phiếu, kỳ K1-T12 / Q1-2026). Có thể tùy biến regex theo nghiệp vụ. */
function trichMa_(text, coSan) {
  const s = String(text || "");
  const pats = [
    /\b[A-Z]{2,5}-\d{3,8}\b/g,            // mã phiếu / chứng từ dạng HD-00123, INV-202601
    /\b(?:K[12]-T\d{1,2}|Q[1-4]-\d{4})\b/g // kỳ công việc / quý
  ];
  const set = {};
  String(coSan || "").split("|").forEach(x => { if (x) set[x] = 1; });
  pats.forEach(p => (s.match(p) || []).forEach(x => { set[x] = 1; }));
  return Object.keys(set).slice(0, 200).join("|");
}

function tangPhienBanThe_() {
  const m = tab_(TAB_META), v = m.getDataRange().getValues(), ts = String(Date.now());
  let coPb = false, coVt = false;
  for (let i = 0; i < v.length; i++) {
    if (v[i][0] === "phien_ban") { xoaCache_(String(v[i][1])); m.getRange(i + 1, 2).setNumberFormat("@").setValue(ts); coPb = true; }
    else if (v[i][0] === "ver_the") { m.getRange(i + 1, 2).setNumberFormat("@").setValue(ts); coVt = true; }
  }
  if (!coPb) { xoaCache_("0"); m.appendRow(["phien_ban", ts]); m.getRange(m.getLastRow(), 1, 1, 2).setNumberFormat("@"); }
  if (!coVt) { m.appendRow(["ver_the", ts]); m.getRange(m.getLastRow(), 1, 1, 2).setNumberFormat("@"); }
}

function ghiLoiV2_(nguon, ham, theId, e) {
  try {
    const ts = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm:ss");
    const msg = String(ham) + ": " + String(e && e.message ? e.message : e);
    tab_(TAB_NHAT_KY).appendRow([
      ts,
      escapeSheetCell_(nguon || "", 500),
      "v2_su_kien_loi",
      escapeSheetCell_(theId || "", 500),
      escapeSheetCell_(msg, 500)
    ]);
  } catch (x) {}
}

function trichKy_(text) {
  const m = String(text || "").match(/\b(?:K[12]-T\d{1,2}|Q[1-4]-\d{4})\b/);
  return m ? m[0] : "";
}

function idV2_(tienTo) {
  return tienTo + "-" + Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyyMMdd-HHmmss") + "-" + Utilities.getUuid().slice(0, 4);
}

function docV2_(ten, cot) {
  const sh = ss_().getSheetByName(ten);
  if (!sh) return [];
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  const lastCol = Math.min(Math.max(sh.getLastColumn(), cot ? cot.length : 1), 30);
  const v = sh.getRange(1, 1, lastRow, lastCol).getValues(), h = v[0], out = [];
  for (let i = 1; i < v.length; i++) {
    if (!v[i][0]) continue;
    const o = {};
    h.forEach((k, j) => {
      let x = v[i][j];
      if (x === "" || x === null) return;
      if (x instanceof Date) x = x.toISOString();
      if (JSON_V2[k]) { try { x = JSON.parse(x); } catch (e) { x = []; } }
      o[k] = x;
    });
    out.push(o);
  }
  return out;
}

function themDongV2_(ten, cot, rows) {
  if (!rows.length) return;
  const sh = tabV2_(ten, cot);
  const vals = rows.map(o => cot.map(k => {
    const x = o[k];
    if (x === undefined || x === null) return "";
    return JSON_V2[k] ? JSON.stringify(x) : escapeSheetCell_(x);
  }));
  sh.getRange(sh.getLastRow() + 1, 1, vals.length, cot.length).setNumberFormat("@").setValues(vals);
}

function chuanCanCu_(cc, macDinh) {
  const o = Object.assign({}, cc || {});
  o.id = o.id || idV2_("cc");
  o.the_id = o.the_id || macDinh.the_id || "";
  o.ky = o.ky || macDinh.ky || "";
  o.loai = LOAI_CC[o.loai] ? o.loai : "file";
  o.may = MAY_CC[String(o.may || "").toUpperCase()] ? String(o.may).toUpperCase() : (o.url ? "WEB" : "LOCAL");
  o.luc_tao = new Date().toISOString();
  o.tac_gia = o.tac_gia || macDinh.tac_gia || "";
  o.mo_ta = String(o.mo_ta || "").slice(0, 2000);
  o.ma_tags = trichMa_([o.duong_dan, o.url, o.vi_tri, o.mo_ta, o.ky].join(" "), o.ma_tags);
  return o;
}

function ghiSuKienNoLock_(body) {
  const b = body || {};
  if (!String(b.noi_dung || "").trim()) throw new Error("Thiếu nội dung sự kiện");
  const macDinh = { the_id: b.the_id || "", ky: b.ky || trichKy_(b.noi_dung), tac_gia: b.tac_gia || "" };
  const ccMoi = [], ccIds = [];
  (Array.isArray(b.can_cu) ? b.can_cu : (b.can_cu ? [b.can_cu] : [])).forEach(x => {
    if (typeof x === "string") ccIds.push(x);
    else { const o = chuanCanCu_(x, macDinh); ccMoi.push(o); ccIds.push(o.id); }
  });
  const sk = {
    id: b.id || idV2_("sk"),
    the_id: macDinh.the_id, ky: macDinh.ky, tac_gia: macDinh.tac_gia,
    loai: LOAI_SK[b.loai] ? b.loai : "viec_lam",
    noi_dung: String(b.noi_dung).slice(0, 20000),
    can_cu_ids: ccIds, so_chot_ids: [],
    thoi_gian: b.thoi_gian || new Date().toISOString()
  };
  const scMoi = (Array.isArray(b.so_chot) ? b.so_chot : (b.so_chot ? [b.so_chot] : [])).map(x => chuanSoChot_(x, { the_id: sk.the_id, ky: sk.ky, tac_gia: sk.tac_gia, su_kien_id: sk.id, can_cu_ids: ccIds }));
  sk.so_chot_ids = scMoi.map(x => x.id);
  sk.ma_tags = trichMa_([sk.noi_dung, sk.ky].concat(scMoi.map(x => x.khoa_chuan + " " + x.chi_tieu)).join(" "), b.ma_tags);
  const canCanCu = sk.loai === "quyet_dinh" || sk.loai === "so_lieu";
  sk.thieu_can_cu = canCanCu && !ccIds.length ? "1" : "0";
  themDongV2_(TAB_CC, COT_CC, ccMoi);
  themDongV2_(TAB_SC, COT_SC, scMoi);
  themDongV2_(TAB_SK, COT_SK, [sk]);
  const warnings = [];
  if (sk.thieu_can_cu === "1") warnings.push("thieu_can_cu");
  scMoi.forEach(x => { if (x.thieu_can_cu === "1") warnings.push("thieu_can_cu:" + x.khoa_chuan); });
  return { su_kien: sk, can_cu_moi: ccMoi, so_chot_moi: scMoi, warnings: warnings };
}

function chuanSoChot_(x, macDinh) {
  const o = Object.assign({}, x || {});
  if (!o.khoa_chuan) throw new Error("Số chốt thiếu khoa_chuan (ky|chi_tieu|nhom)");
  if (o.gia_tri === undefined || o.gia_tri === null || String(o.gia_tri) === "") throw new Error("Số chốt thiếu gia_tri");
  o.id = o.id || idV2_("sc");
  o.the_id = o.the_id || macDinh.the_id || "";
  o.ky = o.ky || String(o.khoa_chuan).split("|")[0] || macDinh.ky || "";
  o.trang_thai = TT_SC[o.trang_thai] ? o.trang_thai : "gia_dinh";
  o.su_kien_id = o.su_kien_id || macDinh.su_kien_id || "";
  o.can_cu_ids = Array.isArray(o.can_cu_ids) && o.can_cu_ids.length ? o.can_cu_ids : (macDinh.can_cu_ids || []);
  o.cap_nhat = new Date().toISOString();
  o.tac_gia = o.tac_gia || macDinh.tac_gia || "";
  if (!o.thay_the_id) {
    const cu = docV2_(TAB_SC, COT_SC).filter(r => r.khoa_chuan === o.khoa_chuan);
    if (cu.length) o.thay_the_id = cu[cu.length - 1].id;
  }
  o.ma_tags = trichMa_([o.khoa_chuan, o.chi_tieu, o.vi_tri_hien_thi, o.cach_tinh, o.ky].join(" "), o.ma_tags);
  o.thieu_can_cu = o.can_cu_ids.length ? "0" : "1";
  return o;
}

function voiLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error("Hệ thống đang bận, thử lại sau vài giây");
  try { const r = fn(); tangVerThe_(); return r; } finally { lock.releaseLock(); }
}

function ghiSuKien(body) { return voiLock_(() => ghiSuKienNoLock_(body)); }

function ghiCanCu(body) {
  return voiLock_(() => {
    const o = chuanCanCu_(body, { the_id: body && body.the_id, ky: body && body.ky, tac_gia: body && body.tac_gia });
    themDongV2_(TAB_CC, COT_CC, [o]);
    return { can_cu: o };
  });
}

function ghiSoChot(body) {
  return voiLock_(() => {
    const o = chuanSoChot_(body, { the_id: body && body.the_id, ky: body && body.ky, tac_gia: body && body.tac_gia });
    themDongV2_(TAB_SC, COT_SC, [o]);
    return { so_chot: o, replaced_id: o.thay_the_id || "", warnings: o.thieu_can_cu === "1" ? ["thieu_can_cu"] : [] };
  });
}

function soChotHienHanh_(ds) {
  const biThay = {};
  ds.forEach(r => { if (r.thay_the_id) biThay[r.thay_the_id] = 1; });
  return ds.filter(r => !biThay[r.id] && r.trang_thai !== "da_huy");
}

function layChiTietThe(theId) {
  const sk = docV2_(TAB_SK, COT_SK).filter(r => r.the_id === theId).sort((a, b) => String(b.thoi_gian).localeCompare(String(a.thoi_gian)));
  const cc = docV2_(TAB_CC, COT_CC).filter(r => r.the_id === theId);
  const sc = docV2_(TAB_SC, COT_SC).filter(r => r.the_id === theId);
  return { the_id: theId, su_kien: sk, can_cu: cc, so_chot_hien_hanh: soChotHienHanh_(sc), so_chot_tat_ca: sc };
}

function dongThoiGian(q) {
  q = q || {};
  const lim = Math.min(Number(q.limit || 50), 300);
  const ds = docV2_(TAB_SK, COT_SK).filter(r =>
    (!q.the_id || r.the_id === q.the_id) && (!q.ky || r.ky === q.ky) &&
    (!q.loai || r.loai === q.loai) && (!q.tac_gia || r.tac_gia === q.tac_gia)
  ).sort((a, b) => String(b.thoi_gian).localeCompare(String(a.thoi_gian)));
  const can = {}; ds.slice(0, lim).forEach(r => (r.can_cu_ids || []).forEach(id => { can[id] = 1; }));
  const ccMap = {}; docV2_(TAB_CC, COT_CC).forEach(c => { if (can[c.id]) ccMap[c.id] = c; });
  return { total: ds.length, items: ds.slice(0, lim), can_cu_map: ccMap };
}

function truyNguonSo(khoaHoacId) {
  const all = docV2_(TAB_SC, COT_SC);
  const goc = all.find(r => r.id === khoaHoacId);
  const khoa = goc ? goc.khoa_chuan : khoaHoacId;
  const ds = all.filter(r => r.khoa_chuan === khoa);
  if (!ds.length) return { khoa_chuan: khoa, hien_hanh: null, phien_ban: [], su_kien: [], can_cu: [] };
  const hh = soChotHienHanh_(ds);
  const skIds = {}, ccIds = {};
  ds.forEach(r => { if (r.su_kien_id) skIds[r.su_kien_id] = 1; (r.can_cu_ids || []).forEach(i => { ccIds[i] = 1; }); });
  const sk = docV2_(TAB_SK, COT_SK).filter(r => skIds[r.id]);
  sk.forEach(r => (r.can_cu_ids || []).forEach(i => { ccIds[i] = 1; }));
  return {
    khoa_chuan: khoa,
    hien_hanh: hh.length ? hh[hh.length - 1] : null,
    phien_ban: ds.slice().reverse(),
    su_kien: sk,
    can_cu: docV2_(TAB_CC, COT_CC).filter(r => ccIds[r.id])
  };
}

function timKiem(q, bang, limit) {
  const raw = String(q || "").trim();
  if (raw.length < 2) return { query: raw, the: [], su_kien: [], can_cu: [], so_chot: [] };
  const kw = raw.replace(/^(hd|phieu|ky|ma|ct):/i, "").toLowerCase();
  const lim = Math.min(Number(limit || 40), 200);
  const hit = (o, keys) => keys.some(k => o[k] !== undefined && String(typeof o[k] === "object" ? JSON.stringify(o[k]) : o[k]).toLowerCase().indexOf(kw) !== -1);
  const the = docThe_(tab_(TAB_THE)).filter(c => (!bang || bang === "all" || c.bang === bang) && hit(c, ["id", "viec", "luong", "buoc_tiep", "ma_tags", "lich_su", "duong_dan", "ky"]))
    .map(c => ({ id: c.id, bang: c.bang, cot: c.cot, viec: c.viec, ky: c.ky || "", cap_nhat: c.cap_nhat || "" }));
  return {
    query: raw,
    the: the.slice(0, lim),
    su_kien: docV2_(TAB_SK, COT_SK).filter(r => hit(r, ["noi_dung", "ma_tags", "the_id"])).slice(-lim).reverse(),
    can_cu: docV2_(TAB_CC, COT_CC).filter(r => hit(r, ["duong_dan", "url", "vi_tri", "mo_ta", "ma_tags", "sha256"])).slice(-lim).reverse(),
    so_chot: soChotHienHanh_(docV2_(TAB_SC, COT_SC)).filter(r => hit(r, ["khoa_chuan", "chi_tieu", "gia_tri", "cach_tinh", "ma_tags", "vi_tri_hien_thi"])).slice(0, lim)
  };
}

function laySkills() {
  const shSk = ss_().getSheetByName(TAB_SKILL);
  const sv = shSk ? shSk.getDataRange().getValues() : [];
  const skills = []; let meta = null;
  for (let i = 1; i < sv.length; i++) {
    if (!sv[i][0]) continue;
    let d; try { d = JSON.parse(sv[i][1]); } catch (e) { continue; }
    if (sv[i][0] === "_meta") meta = d; else skills.push(d);
  }
  return { skills: skills, meta: meta };
}

// =====================================================================================
// Rổ & mốc kỳ: trạng thái "đang ở bước mấy" lưu tab ro_moc (1 dòng / rổ / kỳ).
// =====================================================================================
const TAB_MOC = "ro_moc";
const COT_MOC = ["ro", "ky", "buoc", "nhan", "cap_nhat", "tac_gia"];
const MOC_CHUAN = {
  "Đối soát & Số liệu": ["Thu thập dữ liệu", "Đối chiếu & Kiểm lệch", "Gửi đối tác", "Đối tác xác nhận", "Ký chốt", "Lưu trữ kỳ"],
  "Khách hàng & Đối tác": ["Tiếp nhận yêu cầu", "Phân tích & Đề xuất", "Phản hồi", "Nghiệm thu"],
  "Vận hành định kỳ": ["Kéo số liệu", "Họp rà soát", "Đôn đốc đơn vị", "Đóng kỳ"]
};

function layMoc() {
  const sh = ss_().getSheetByName(TAB_MOC);
  const out = {};
  if (sh && sh.getLastRow() > 1) {
    sh.getDataRange().getValues().slice(1).forEach(r => {
      if (!r[0]) return;
      out[String(r[0]) + "|" + String(r[1])] = { ro: String(r[0]), ky: String(r[1]), buoc: Number(r[2] || 0), nhan: String(r[3] || ""), cap_nhat: String(r[4] || ""), tac_gia: String(r[5] || "") };
    });
  }
  const cfg = docCauHinhRo_();
  return { chuan: cfg.chuan, ro: cfg.ro, mau: cfg.mau, nguon_cau_hinh: cfg.nguon, trang_thai: out };
}

function ghiMoc(ro, ky, buoc, nhan, tacGia) {
  const MC = docCauHinhRo_().chuan;
  if (!MC[ro]) throw new Error("Rổ không có mốc chuẩn: " + ro);
  const n = Number(buoc);
  if (!(n >= 1 && n <= MC[ro].length)) throw new Error("Bước phải từ 1 đến " + MC[ro].length);
  return voiLock_(() => {
    const sh = tabV2_(TAB_MOC, COT_MOC);
    const v = sh.getDataRange().getValues();
    let row = sh.getLastRow() + 1;
    for (let i = 1; i < v.length; i++) if (String(v[i][0]) === ro && String(v[i][1]) === String(ky || "")) { row = i + 1; break; }
    const vals = [
      escapeSheetCell_(ro, 120),
      escapeSheetCell_(ky || "", 60),
      String(n),
      escapeSheetCell_(String(nhan || MC[ro][n - 1]).slice(0, 60), 60),
      new Date().toISOString(),
      escapeSheetCell_(tacGia || "", 120)
    ];
    sh.getRange(row, 1, 1, COT_MOC.length).setNumberFormat("@").setValues([vals]);
    try { ghiSuKienNoLock_({ the_id: "", ky: ky, tac_gia: tacGia, loai: "viec_lam", noi_dung: "Mốc rổ " + ro + (ky ? " " + ky : "") + ": bước " + n + "/" + MC[ro].length + " — " + vals[3] }); } catch (e) { ghiLoiV2_(tacGia, "ghiMoc", ro, e); }
    return { ro: ro, ky: String(ky || ""), buoc: n, tong: MC[ro].length, nhan: vals[3] };
  });
}

// =====================================================================================
// Cấu hình rổ động (tab cau_hinh_ro: bang | ro | thu_tu | mau | an | moc_json | ghi_chu)
// =====================================================================================
const TAB_CAU_HINH_RO = "cau_hinh_ro";
const COT_CAU_HINH_RO = ["bang", "ro", "thu_tu", "mau", "an", "moc_json", "ghi_chu"];
let CFG_RO_MEMO_ = null;

function docCauHinhRo_() {
  if (CFG_RO_MEMO_) return CFG_RO_MEMO_;
  const ro = {}, hopLe = {}, mau = {}, chuan = Object.assign({}, MOC_CHUAN);
  Object.keys(BANG_HOP_LE).forEach(b => { ro[b] = (RO_HOP_LE[b] || []).slice(); hopLe[b] = ro[b].slice(); mau[b] = {}; });
  let nguon = "mac_dinh";
  try {
    const sh = ss_().getSheetByName(TAB_CAU_HINH_RO);
    if (sh && sh.getLastRow() > 1) {
      const v = sh.getDataRange().getValues();
      const h = v[0].map(String), ix = k => h.indexOf(k);
      const theoBang = {};
      for (let i = 1; i < v.length; i++) {
        const r = v[i], b = String(r[ix("bang")] || "").trim(), ten = String(r[ix("ro")] || "").trim();
        if (!b || !ten || !BANG_HOP_LE[b]) continue;
        (theoBang[b] = theoBang[b] || []).push({ ro: ten, thu_tu: Number(r[ix("thu_tu")]) || 999, mau: String(r[ix("mau")] || "").trim(), an: String(r[ix("an")]).trim() === "1", moc: String(r[ix("moc_json")] || "").trim(), i: i });
      }
      Object.keys(theoBang).forEach(b => {
        const ds = theoBang[b].sort((a, c) => a.thu_tu - c.thu_tu || a.i - c.i);
        ro[b] = ds.filter(x => !x.an).map(x => x.ro);
        hopLe[b] = ds.map(x => x.ro);
        mau[b] = {};
        ds.forEach(x => {
          if (x.mau && /^(--l\d{1,2}|#[0-9a-fA-F]{6})$/.test(x.mau)) mau[b][x.ro] = x.mau;
          if (!x.moc) return;
          try {
            const m = JSON.parse(x.moc);
            if (!Array.isArray(m) || m.some(t => typeof t !== "string")) throw new Error("moc_json phải là mảng chuỗi");
            if (m.length) chuan[x.ro] = m.map(t => t.slice(0, 40)); else delete chuan[x.ro];
          } catch (e) { ghiLoiV2_("cau_hinh_ro", "docCauHinhRo_", b + "|" + x.ro, e); }
        });
      });
      if (Object.keys(theoBang).length) nguon = "tab";
    }
  } catch (e) { ghiLoiV2_("cau_hinh_ro", "docCauHinhRo_", "", e); }
  CFG_RO_MEMO_ = { ro: ro, hopLe: hopLe, mau: mau, chuan: chuan, nguon: nguon };
  return CFG_RO_MEMO_;
}

function luongNgoaiRo_(bang, luong) {
  if (!luong) return false;
  const hl = docCauHinhRo_().hopLe[bang];
  return !!hl && hl.indexOf(luong) === -1;
}

function tabCauHinhRo_() {
  let sh = ss_().getSheetByName(TAB_CAU_HINH_RO);
  if (sh) return sh;
  sh = tabV2_(TAB_CAU_HINH_RO, COT_CAU_HINH_RO);
  const rows = [];
  Object.keys(BANG_HOP_LE).forEach(b => (RO_HOP_LE[b] || []).forEach((r, i) =>
    rows.push([b, r, String(i + 1), "", "0", MOC_CHUAN[r] ? JSON.stringify(MOC_CHUAN[r]) : "", "gieo từ mặc định trong code"])));
  if (rows.length) sh.getRange(2, 1, rows.length, COT_CAU_HINH_RO.length).setNumberFormat("@").setValues(rows);
  sh.getRange(1, 1, Math.max(sh.getMaxRows(), 200), COT_CAU_HINH_RO.length).setNumberFormat("@");
  return sh;
}

function kiemMocJson_(s) {
  if (!s) return "";
  let m;
  try { m = JSON.parse(s); } catch (e) { throw new Error("moc_json không phải JSON"); }
  if (!Array.isArray(m) || m.some(x => typeof x !== "string" || !x.trim())) throw new Error("moc_json phải là mảng chuỗi khác rỗng");
  if (m.length > 12) throw new Error("Tối đa 12 mốc");
  return JSON.stringify(m.map(x => x.trim().slice(0, 40)));
}

function ghiRo_(body, tacGia, laThem) {
  body = body || {};
  const bang = String(body.bang || "").trim(), ten = String(body.ro || "").trim();
  if (!BANG_HOP_LE[bang]) throw new Error("Bảng không hợp lệ: " + bang);
  if (!ten || ten.length > 40) throw new Error("Tên rổ trống hoặc dài quá 40 ký tự");
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error("Hệ thống đang bận, thử lại sau vài giây");
  try {
    const sh = tabCauHinhRo_();
    const v = sh.getDataRange().getValues();
    let row = -1, maxTT = 0;
    for (let i = 1; i < v.length; i++) {
      if (String(v[i][0]) !== bang) continue;
      maxTT = Math.max(maxTT, Number(v[i][2]) || 0);
      if (String(v[i][1]) === ten) row = i + 1;
    }
    if (laThem && row > 0) throw new Error("Rổ đã có trong bảng " + bang + ": " + ten);
    if (!laThem && row < 0) throw new Error("Không có rổ " + ten + " trong bảng " + bang);
    const cu = row > 0 ? v[row - 1].slice(0, COT_CAU_HINH_RO.length).map(x => String(x)) : [bang, ten, String(maxTT + 1), "", "0", "", ""];
    const co = k => body[k] !== undefined && body[k] !== null;
    if (co("thu_tu")) { const n = Number(body.thu_tu); if (!(n >= 1 && n <= 99)) throw new Error("thu_tu phải từ 1 đến 99"); cu[2] = String(n); }
    if (co("mau")) { const m = String(body.mau).trim(); if (m && !/^(--l\d{1,2}|#[0-9a-fA-F]{6})$/.test(m)) throw new Error("mau phải dạng --lN hoặc #RRGGBB"); cu[3] = m; }
    if (co("an")) cu[4] = (body.an === true || String(body.an) === "1") ? "1" : "0";
    if (co("moc_json")) cu[5] = kiemMocJson_(String(body.moc_json).trim());
    if (co("ghi_chu")) cu[6] = String(body.ghi_chu).slice(0, 200);
    if (cu[5]) for (let i = 1; i < v.length; i++)
      if (String(v[i][1]) === ten && String(v[i][0]) !== bang && String(v[i][5] || "") && String(v[i][5]) !== cu[5])
        throw new Error("Rổ cùng tên ở bảng " + v[i][0] + " đang có mốc khác (tab ro_moc chưa tách theo bảng)");
    const safeCu = cu.map((val, idx) => (idx === 5 ? String(val || "") : escapeSheetCell_(val)));
    sh.getRange(row > 0 ? row : sh.getLastRow() + 1, 1, 1, COT_CAU_HINH_RO.length).setNumberFormat("@").setValues([safeCu]);
    CFG_RO_MEMO_ = null;
    tangPhienBan_();
    try { ghiSuKienNoLock_({ the_id: "", ky: "", tac_gia: tacGia || "api", loai: "viec_lam", noi_dung: (laThem ? "Thêm" : "Sửa") + " rổ " + bang + " / " + ten }); }
    catch (e) { ghiLoiV2_(tacGia, "ghiRo_", bang + "|" + ten, e); }
    const out = {};
    COT_CAU_HINH_RO.forEach((k, j) => out[k] = cu[j]);
    return out;
  } finally { lock.releaseLock(); }
}
function themRo(body, tacGia) { return ghiRo_(body, tacGia, true); }
function suaRo(body, tacGia) { return ghiRo_(body, tacGia, false); }
