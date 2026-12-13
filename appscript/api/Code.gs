function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Xác thực khóa API theo từng Agent từ Script Properties (KHÔNG đọc khóa từ tab cau_hinh!B2).
 * Hỗ trợ 2 cách khai báo trong Script Properties của dự án BangViec-API:
 *   1) Khóa AGENT_API_KEYS chứa JSON map: {"<key_rieng_1>": "claude", "<key_rieng_2>": "agy", ...}
 *   2) Các khóa lẻ API_KEY_<AGENT> = "<key_rieng>", ví dụ API_KEY_CLAUDE -> agent "claude"
 * Trả về tên agent đã xác thực (lowercase), hoặc "" nếu khóa không hợp lệ.
 */
function timAgentTheoApiKey_(gotKey, propsObjOpt) {
  var k = String(gotKey || "").trim();
  if (!k) return "";
  var props = propsObjOpt || PropertiesService.getScriptProperties().getProperties();
  if (props && props.AGENT_API_KEYS) {
    try {
      var map = JSON.parse(String(props.AGENT_API_KEYS));
      if (map && typeof map === "object" && Object.prototype.hasOwnProperty.call(map, k)) {
        var name = String(map[k] || "").trim().toLowerCase();
        if (/^[a-z0-9_-]{1,32}$/.test(name)) return name;
      }
    } catch (e) {}
  }
  if (props) {
    var keys = Object.keys(props);
    for (var i = 0; i < keys.length; i++) {
      var pk = keys[i];
      if (pk.indexOf("API_KEY_") === 0) {
        var expected = String(props[pk] || "").trim();
        if (expected && expected === k) {
          var ag = pk.slice("API_KEY_".length).trim().toLowerCase();
          if (/^[a-z0-9_-]{1,32}$/.test(ag)) return ag;
        }
      }
    }
  }
  return "";
}

function ghiNhatKy_(nguon, action, theId, ketQua) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    locked = lock.tryLock(5000);
    if (!locked) return;
    var sh = tab_(TAB_NHAT_KY);
    var ts = Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd HH:mm:ss");
    var row = [
      ts,
      escapeSheetCell_(nguon || "", 500),
      escapeSheetCell_(action || "", 500),
      escapeSheetCell_(theId || "", 500),
      escapeSheetCell_(ketQua || "", 500)
    ];
    sh.appendRow(row);
  } catch (e) {
  } finally {
    if (locked) {
      try { lock.releaseLock(); } catch (e2) {}
    }
  }
}

/** So khớp chính xác bước tiến độ theo id (nếu có) hoặc toàn chuỗi nhãn (không khớp chuỗi con để tránh "Bước 1" tick nhầm "Bước 10"). */
function capNhatTienDoChinhXac_(tienDo, ticks, boTicks) {
  if (!Array.isArray(tienDo)) return [];
  var norm = function (s) { return String(s === undefined || s === null ? "" : s).trim().toLowerCase(); };
  var tickSet = {};
  var boSet = {};
  (Array.isArray(ticks) ? ticks : []).forEach(function (q) { var k = norm(q); if (k) tickSet[k] = 1; });
  (Array.isArray(boTicks) ? boTicks : []).forEach(function (q) { var k = norm(q); if (k) boSet[k] = 1; });
  return tienDo.map(function (x) {
    var item = Object.assign({}, x);
    var idKey = item.id !== undefined && item.id !== null ? norm(item.id) : "";
    var nhanKey = norm(item.nhan || "");
    if ((idKey && tickSet[idKey]) || (nhanKey && tickSet[nhanKey])) item.xong = true;
    if ((idKey && boSet[idKey]) || (nhanKey && boSet[nhanKey])) item.xong = false;
    return item;
  });
}

function doGet(e) {
  return jsonOut_({ ok: true });
}

function doPost(e) {
  var body = {};
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : "{}";
    body = JSON.parse(raw);
  } catch (err) {
    // Không ghi vào Sheet trước khi xác thực khóa để chống spam và formula injection từ bên ngoài.
    return jsonOut_({ ok: false, loi: "json" });
  }

  var action = String(body.action || "").trim();
  var theId = String(body.the || body.id || "").trim();

  var nguon = timAgentTheoApiKey_(body.key);
  if (!nguon) {
    // Chỉ trả lỗi xác thực, tuyệt đối không ghi Sheet khi khóa chưa hợp lệ.
    return jsonOut_({ ok: false, loi: "key" });
  }
  // Máy chủ tự gán nguon theo khóa đã xác thực, bỏ qua body.nguon / body.tac_gia do client tự khai.

  try {
    if (action === "doc") {
      if (theId) {
        var found = docThe_(tab_(TAB_THE), { onlyId: theId }).map(function (c) { delete c._row; return c; })[0];
        if (!found) {
          ghiNhatKy_(nguon, action, theId, "khong_tim_thay");
          return jsonOut_({ ok: false, loi: "khong_tim_thay" });
        }
        return jsonOut_({ ok: true, the: found, phienBan: phienBan() });
      }
      var tatCa = docThe_(tab_(TAB_THE)).map(function (c) { delete c._row; return c; });
      var bang = String(body.bang || BANG_MAC_DINH).trim();
      var ds = (bang === "all") ? tatCa : tatCa.filter(function (c) { return c.bang === bang; });
      return jsonOut_({ ok: true, bang: bang, count: ds.length, cards: ds, phienBan: phienBan() });
    }

    if (action === "ghi") {
      if (!theId) {
        ghiNhatKy_(nguon, action, "", "thieu_id");
        return jsonOut_({ ok: false, loi: "thieu_the" });
      }
      var patch = {};
      var ticks = Array.isArray(body.tick) ? body.tick.map(String) : [];
      var boTicks = Array.isArray(body.bo_tick) ? body.bo_tick.map(String) : [];
      if (ticks.length || boTicks.length) {
        var cur = docThe_(tab_(TAB_THE), { strictJson: true, onlyId: theId })[0];
        if (!cur) {
          ghiNhatKy_(nguon, action, theId, "khong_tim_thay");
          return jsonOut_({ ok: false, loi: "khong_tim_thay" });
        }
        patch.tien_do = capNhatTienDoChinhXac_(cur.tien_do, ticks, boTicks);
      }
      if (body.chuyen_cot !== undefined && body.chuyen_cot !== null && String(body.chuyen_cot).trim() !== "") {
        patch.cot = String(body.chuyen_cot).trim();
      }
      if (body.han !== undefined && body.han !== null) {
        patch.han = String(body.han);
      }
      if (body.buoc_tiep !== undefined && body.buoc_tiep !== null) {
        patch.buoc_tiep = String(body.buoc_tiep);
      }
      if (body.giu !== undefined && body.giu !== null) {
        patch.giu = String(body.giu);
      }
      // Rổ: nhận cả body.luong hoặc body.ro để thống nhất giữa them_the và ghi
      var roVal = (body.luong !== undefined && body.luong !== null) ? body.luong : body.ro;
      if (roVal !== undefined && roVal !== null && String(roVal).trim() !== "") patch.luong = String(roVal).trim();
      if (body.ky !== undefined && body.ky !== null) patch.ky = String(body.ky).trim();
      if (body.loai !== undefined && body.loai !== null) patch.loai = (String(body.loai).trim() === "nen") ? "nen" : "viec";
      if (body.leo_thang !== undefined && body.leo_thang !== null) {
        patch.leo_thang = String(body.leo_thang);
      }
      if (body.viec !== undefined && body.viec !== null && String(body.viec).trim() !== "") {
        patch.viec = String(body.viec);
      }
      var kiemAnh = function (arr) {
        return arr.map(function (it) {
          var s = typeof it === "string" ? it : String((it && (it.data_url || it.src || it.url)) || "");
          if (/^data:/i.test(s)) throw new Error("hinh_anh chỉ nhận file_id Drive hoặc https://, không nhận data_url");
          return it;
        });
      };
      if (Array.isArray(body.hinh_anh)) {
        patch.hinh_anh = kiemAnh(body.hinh_anh);
      } else if (Array.isArray(body.them_hinh_anh) && body.them_hinh_anh.length) {
        patch._them_hinh_anh = kiemAnh(body.them_hinh_anh);
      }
      if (Array.isArray(body.duong_dan)) {
        patch.duong_dan = body.duong_dan;
      }
      var ghiChu = body.ghi_chu ? String(body.ghi_chu).trim() : "";
      if (ghiChu.length > MAX_GHI_CHU_LEN) {
        ghiNhatKy_(nguon, action, theId, "ghi_chu_qua_dai");
        return jsonOut_({ ok: false, loi: "ghi_chu vượt quá " + MAX_GHI_CHU_LEN + " ký tự" });
      }
      if (!ghiChu && patch.cot && !ticks.length && !boTicks.length) {
        ghiChu = "Chuyển cột: " + patch.cot;
      }
      if (body.loai_su_kien) patch._loai_su_kien = String(body.loai_su_kien);
      var updated = capNhatThe(theId, patch, ghiChu, nguon);
      var canhBaoGhi = updated._warnings || []; delete updated._warnings;
      ghiNhatKy_(nguon, action, theId, canhBaoGhi.length ? "ok warn:" + canhBaoGhi.join(",") : "ok");
      return jsonOut_({ ok: true, the: updated, warnings: canhBaoGhi, phienBan: phienBan() });
    }

    if (action === "them_the") {
      var bangMoi = String(body.bang || BANG_MAC_DINH).trim();
      var roMoi = (body.luong !== undefined && body.luong !== null) ? body.luong : (body.ro || "");
      var cardBody = {
        viec: body.viec || "",
        luong: roMoi,
        cot: body.cot || "nguoi_duyet",
        han: body.han || "",
        giu: body.giu || "",
        buoc_tiep: body.buoc_tiep || "",
        leo_thang: body.leo_thang || "",
        nguon: body.nguon_the || ""
      };
      if (theId) cardBody.id = theId;
      if (body.ky !== undefined && body.ky !== null && String(body.ky).trim() !== "") cardBody.ky = String(body.ky).trim();
      if (body.loai !== undefined && body.loai !== null) cardBody.loai = (String(body.loai).trim() === "nen") ? "nen" : "viec";
      if (Array.isArray(body.tien_do)) cardBody.tien_do = body.tien_do;
      if (Array.isArray(body.duong_dan)) cardBody.duong_dan = body.duong_dan;
      if (Array.isArray(body.hinh_anh)) {
        cardBody.hinh_anh = body.hinh_anh.map(function (it) {
          var s = typeof it === "string" ? it : String((it && (it.data_url || it.src || it.url)) || "");
          if (/^data:/i.test(s)) throw new Error("hinh_anh chỉ nhận file_id Drive hoặc https://, không nhận data_url");
          return it;
        });
      }
      if (Array.isArray(body.skill)) cardBody.skill = body.skill;
      if (body.ky_hop) cardBody.ky_hop = String(body.ky_hop);
      var created = themThe(bangMoi, cardBody, nguon);
      var canhBaoThem = created._warnings || []; delete created._warnings;
      ghiNhatKy_(nguon, action, created.id, canhBaoThem.length ? "ok warn:" + canhBaoThem.join(",") : "ok");
      return jsonOut_({ ok: true, the: created, warnings: canhBaoThem, phienBan: phienBan() });
    }

    if (action === "heartbeat") {
      var hb = capNhatHeartbeat({
        host: String(body.host || "local-worker"),
        pid: body.pid || 0,
        busy_skill: String(body.busy_skill || ""),
        busy_step: String(body.busy_step || ""),
        input_files: Array.isArray(body.input_files) ? body.input_files.slice(0, 40) : [],
        note: String(body.note || "")
      });
      return jsonOut_({ ok: true, hb: hb, phienBan: phienBan() });
    }

    if (action === "workflow") {
      var lenh = String(body.lenh || "chay").trim();
      var sk = String(body.skill || "").trim();
      if (lenh === "doc") {
        var wfData = sk ? layWorkflow_(sk) : layWorkflow_();
        return jsonOut_({ ok: true, workflow: wfData, phienBan: phienBan() });
      }
      if (lenh === "luu_mau") {
        var savedMau = luuMau(body);
        ghiNhatKy_(nguon, action, sk + ":luu_mau", "ok");
        return jsonOut_({ ok: true, mau: savedMau });
      }
      if (lenh === "lay_mau") {
        var mauRes = body.id ? layMauChiTiet(body.id) : layMauList(sk);
        return jsonOut_({ ok: true, mau: mauRes });
      }
      var run = capNhatWorkflow(sk, lenh, String(body.buoc || "").trim(), {
        trang_thai: body.trang_thai || "",
        buoc_tiep: body.buoc_tiep || "",
        cho_duyet: !!body.cho_duyet,
        ket_thuc: !!body.ket_thuc,
        ghi_chu: body.ghi_chu || "",
        ghi_chu_tiep: body.ghi_chu_tiep || "",
        du_lieu: body.du_lieu || null,
        du_lieu_patch: body.du_lieu_patch || null,
        clear_cmd: !!body.clear_cmd,
        log_msg: body.log_msg || "",
        cmd: body.cmd || "",
        payload: body.payload || null,
        mark_done: body.mark_done || null,
        reset_steps: !!body.reset_steps,
        the_id: theId
      }, nguon);
      ghiNhatKy_(nguon, action, sk + (body.buoc ? ":" + body.buoc : "") + ":" + lenh, "ok");
      return jsonOut_({ ok: true, run: run, phienBan: phienBan() });
    }

    if (action === "upload_drive") {
      var rootFolderId = String(PropertiesService.getScriptProperties().getProperty("UPLOAD_ROOT_FOLDER_ID") || "").trim();
      if (!rootFolderId) {
        ghiNhatKy_(nguon, action, "", "chua_cau_hinh_upload_folder");
        return jsonOut_({ ok: false, loi: "chua_cau_hinh_UPLOAD_ROOT_FOLDER_ID" });
      }
      var folderSlug = String(body.folder_slug || "default").trim();
      if (!/^[a-zA-Z0-9._-]{1,80}$/.test(folderSlug)) {
        return jsonOut_({ ok: false, loi: "folder_slug_khong_hop_le" });
      }
      var fname = String(body.filename || "file.bin").trim().replace(/[\/\\]/g, "_").slice(0, 180);
      var mimeType = String(body.mime_type || "application/octet-stream").trim();
      var b64 = String(body.data_b64 || "").trim();
      if (!b64) return jsonOut_({ ok: false, loi: "thieu_data_b64" });
      // Kiểm sơ bộ độ dài chuỗi base64 trước khi giải mã để chặn tải trọng > 10 MB
      if (b64.length > Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 64) {
        ghiNhatKy_(nguon, action, fname, "vuot_10mb");
        return jsonOut_({ ok: false, loi: "kich_thuoc_vuot_10mb" });
      }
      var bytes = Utilities.base64Decode(b64);
      if (bytes.length > MAX_UPLOAD_BYTES) {
        ghiNhatKy_(nguon, action, fname, "vuot_10mb");
        return jsonOut_({ ok: false, loi: "kich_thuoc_vuot_10mb" });
      }
      var upLock = LockService.getScriptLock();
      if (!upLock.tryLock(10000)) {
        return jsonOut_({ ok: false, loi: "he_thong_ban" });
      }
      var f;
      try {
        var rootFolder = DriveApp.getFolderById(rootFolderId);
        var subIt = rootFolder.getFoldersByName(folderSlug);
        var subFolder = subIt.hasNext() ? subIt.next() : rootFolder.createFolder(folderSlug);
        var blob = Utilities.newBlob(bytes, mimeType, fname);
        f = subFolder.createFile(blob);
      } finally {
        upLock.releaseLock();
      }
      ghiNhatKy_(nguon, action, f.getId(), "ok:" + bytes.length + "B");
      return jsonOut_({ ok: true, id: f.getId(), name: f.getName(), webViewLink: f.getUrl() });
    }

    // ===== v2: truy nguồn gốc & tra cứu =====
    if (action === "su_kien") {
      var rsk = ghiSuKien({ the_id: theId || body.the_id, ky: body.ky, tac_gia: nguon, loai: body.loai, noi_dung: body.noi_dung, can_cu: body.can_cu, so_chot: body.so_chot, thoi_gian: body.thoi_gian, ma_tags: body.ma_tags });
      ghiNhatKy_(nguon, action, theId, "ok:" + rsk.su_kien.id + (rsk.warnings.length ? " warn:" + rsk.warnings.join(",") : ""));
      return jsonOut_({ ok: true, su_kien: rsk.su_kien, can_cu_moi: rsk.can_cu_moi, so_chot_moi: rsk.so_chot_moi, warnings: rsk.warnings, phienBan: phienBan() });
    }
    if (action === "can_cu") {
      var rcc = ghiCanCu(Object.assign({}, body, { the_id: theId || body.the_id, tac_gia: nguon, key: undefined }));
      ghiNhatKy_(nguon, action, theId, "ok:" + rcc.can_cu.id);
      return jsonOut_({ ok: true, can_cu: rcc.can_cu });
    }
    if (action === "so_chot") {
      var rsc = ghiSoChot(Object.assign({}, body, { the_id: theId || body.the_id, tac_gia: nguon, key: undefined }));
      ghiNhatKy_(nguon, action, theId, "ok:" + rsc.so_chot.id);
      return jsonOut_({ ok: true, so_chot: rsc.so_chot, replaced_id: rsc.replaced_id, warnings: rsc.warnings });
    }
    if (action === "chi_tiet_the") {
      return jsonOut_(Object.assign({ ok: true }, layChiTietThe(theId)));
    }
    if (action === "dong_thoi_gian") {
      return jsonOut_(Object.assign({ ok: true }, dongThoiGian({ the_id: theId, ky: body.ky, loai: body.loai, tac_gia: body.tac_gia, limit: body.limit })));
    }
    if (action === "truy_nguon_so") {
      return jsonOut_(Object.assign({ ok: true }, truyNguonSo(String(body.khoa_chuan || body.so_chot_id || ""))));
    }
    if (action === "ro_moc") {
      if (body.buoc !== undefined && body.buoc !== null && body.buoc !== "") {
        var rm = ghiMoc(String(body.ro || ""), String(body.ky || ""), body.buoc, body.nhan, nguon);
        ghiNhatKy_(nguon, action, rm.ro + "|" + rm.ky, "ok:" + rm.buoc + "/" + rm.tong);
        return jsonOut_({ ok: true, moc: rm });
      }
      return jsonOut_(Object.assign({ ok: true }, layMoc()));
    }
    if (action === "tim") {
      var rt = timKiem(body.q, body.bang, body.limit);
      return jsonOut_(Object.assign({ ok: true }, rt));
    }

    if (action === "cau_hinh_ro") {
      var cfg = docCauHinhRo_();
      var bLoc = String(body.bang || "").trim();
      var outCfg = bLoc ? { ro: { [bLoc]: cfg.ro[bLoc] || [] }, hopLe: { [bLoc]: cfg.hopLe[bLoc] || [] }, mau: { [bLoc]: cfg.mau[bLoc] || {} }, chuan: cfg.chuan, nguon: cfg.nguon } : cfg;
      return jsonOut_({ ok: true, cau_hinh: outCfg, phienBan: phienBan() });
    }
    if (action === "them_ro" || action === "sua_ro") {
      var kq = action === "them_ro" ? themRo(body, nguon) : suaRo(body, nguon);
      ghiNhatKy_(nguon, action, kq.bang + "|" + kq.ro, "ok");
      return jsonOut_({ ok: true, ro: kq, phienBan: phienBan() });
    }

    if (action === "clear_cache") {
      xoaCache_();
      ghiNhatKy_(nguon, action, "", "ok");
      return jsonOut_({ ok: true, phienBan: phienBan() });
    }

    ghiNhatKy_(nguon, action, theId, "action_khong_hop_le");
    return jsonOut_({ ok: false, loi: "action" });
  } catch (err2) {
    ghiNhatKy_(nguon, action, theId, "loi: " + (err2 && err2.message ? err2.message : String(err2)));
    return jsonOut_({ ok: false, loi: err2 && err2.message ? err2.message : String(err2) });
  }
}
