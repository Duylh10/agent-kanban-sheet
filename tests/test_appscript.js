#!/usr/bin/env node
/**
 * Bộ kiểm thử tự động cho Apps Script (du_lieu.gs + api/Code.gs) & MCP Cloudflare.
 * Chạy bằng: node tests/test_appscript.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

function createGasSandbox(scriptProps = {}, initialSheets = {}) {
  const logs = [];
  const sheets = {};

  function makeSheet(name, rows) {
    const data = rows.map((r) => r.slice());
    return {
      _data: data,
      getName: () => name,
      getLastRow: () => data.length,
      getLastColumn: () => (data[0] ? data[0].length : 0),
      getDataRange: () => ({
        getValues: () => data.map((r) => r.slice()),
      }),
      getRange: (row, col, numRows = 1, numCols = 1) => ({
        getValues: () => {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const srcRow = data[row - 1 + r] || [];
            const line = [];
            for (let c = 0; c < numCols; c++) {
              line.push(srcRow[col - 1 + c] !== undefined ? srcRow[col - 1 + c] : "");
            }
            out.push(line);
          }
          return out;
        },
        setNumberFormat: function () { return this; },
        setValue: function (v) {
          while (data.length < row) data.push([]);
          data[row - 1][col - 1] = v;
          return this;
        },
        setValues: function (vals) {
          for (let r = 0; r < vals.length; r++) {
            while (data.length < row + r) data.push([]);
            for (let c = 0; c < vals[r].length; c++) {
              data[row - 1 + r][col - 1 + c] = vals[r][c];
            }
          }
          return this;
        },
      }),
      appendRow: (arr) => {
        data.push(arr.slice());
      },
      setFrozenRows: () => {},
    };
  }

  for (const [k, rows] of Object.entries(initialSheets)) {
    sheets[k] = makeSheet(k, rows);
  }

  const propsStore = Object.assign({}, scriptProps);

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    LOCAL_SHEET_ID: "test_sheet_id_123",
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput: (txt) => ({
        _txt: txt,
        setMimeType: function () { return this; },
        getContent: function () { return this._txt; },
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (propsStore[k] !== undefined ? propsStore[k] : null),
        getProperties: () => Object.assign({}, propsStore),
        setProperty: (k, v) => { propsStore[k] = String(v); },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock: () => {},
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: () => null,
        put: () => {},
        removeAll: () => {},
      }),
    },
    Utilities: {
      formatDate: () => "2026-12-13 15:00:00",
      getUuid: () => "00000000-1111-2222-3333-444444444444",
      base64Decode: (b64) => Buffer.from(b64, "base64"),
      base64Encode: (buf) => Buffer.from(buf).toString("base64"),
      newBlob: (bytes, mime, name) => ({ getBytes: () => bytes, getContentType: () => mime, getName: () => name }),
    },
    SpreadsheetApp: {
      openById: () => ({
        getSheetByName: (n) => sheets[n] || null,
        insertSheet: (n) => {
          sheets[n] = makeSheet(n, []);
          return sheets[n];
        },
        getSheets: () => Object.values(sheets),
        deleteSheet: (sh) => { delete sheets[sh.getName()]; },
      }),
    },
    DriveApp: {
      getFolderById: () => ({
        getFoldersByName: () => ({ hasNext: () => false }),
        createFolder: () => ({
          createFile: (blob) => ({
            getId: () => "file_123",
            getName: () => blob.getName(),
            getUrl: () => "https://drive.google.com/file/d/file_123/view",
          }),
        }),
      }),
    },
    _sheets: sheets,
    _logs: logs,
  };

  vm.createContext(sandbox);
  const duLieuCode = fs.readFileSync(path.join(ROOT, "appscript/chung/du_lieu.gs"), "utf8");
  const apiCode = fs.readFileSync(path.join(ROOT, "appscript/api/Code.gs"), "utf8");
  vm.runInContext(duLieuCode, sandbox, { filename: "du_lieu.gs" });
  vm.runInContext(apiCode, sandbox, { filename: "Code.gs" });
  return sandbox;
}

// 1. Test escapeSheetCell_ (chống formula injection + cắt độ dài)
{
  const sb = createGasSandbox();
  assert.strictEqual(sb.escapeSheetCell_("=IMPORTXML(\"https://evil.example\",\"//a\")", 500), "'=IMPORTXML(\"https://evil.example\",\"//a\")");
  assert.strictEqual(sb.escapeSheetCell_("  +SUM(A1:A5)", 500), "'  +SUM(A1:A5)");
  assert.strictEqual(sb.escapeSheetCell_("-1+2", 500), "'-1+2");
  assert.strictEqual(sb.escapeSheetCell_("@cmd", 500), "'@cmd");
  assert.strictEqual(sb.escapeSheetCell_("\t=1+1", 500), "'\t=1+1");
  assert.strictEqual(sb.escapeSheetCell_("Bình thường", 500), "Bình thường");
  assert.strictEqual(sb.escapeSheetCell_("x".repeat(800), 500).length, 500);
  console.log("PASS 1: escapeSheetCell_ chống formula injection & cắt độ dài");
}

// 2. Test xác thực khóa riêng từng agent & chặn ghi log trước khi xác thực
{
  const fakeKeyClaude = "test_key_for_claude_only";
  const fakeKeyAgy = "test_key_for_agy_only";
  const sb = createGasSandbox(
    {
      AGENT_API_KEYS: JSON.stringify({ [fakeKeyClaude]: "claude" }),
      API_KEY_AGY: fakeKeyAgy,
    },
    {
      nhat_ky_api: [["thoi_gian", "nguon", "action", "doi_tuong", "ket_qua"]],
      meta: [["khoa", "gia_tri"], ["phien_ban", "1"]],
      the: [["id", "bang", "viec", "luong", "cot", "han", "giu", "nguon", "buoc_tiep", "leo_thang", "ky_hop", "cap_nhat", "skill", "duong_dan", "tien_do", "lich_su", "hinh_anh", "ky", "ma_tags", "loai"]],
    }
  );

  assert.strictEqual(sb.timAgentTheoApiKey_(fakeKeyClaude), "claude");
  assert.strictEqual(sb.timAgentTheoApiKey_(fakeKeyAgy), "agy");
  assert.strictEqual(sb.timAgentTheoApiKey_("wrong_key"), "");

  // Gửi JSON lỗi hoặc sai key -> KHÔNG được ghi dòng nào vào nhat_ky_api
  const rBadJson = JSON.parse(sb.doPost({ postData: { contents: "{bad" } }).getContent());
  assert.strictEqual(rBadJson.ok, false);
  const rBadKey = JSON.parse(sb.doPost({ postData: { contents: JSON.stringify({ key: "wrong", action: "ghi", the: "=IMPORTXML()" }) } }).getContent());
  assert.strictEqual(rBadKey.ok, false);
  assert.strictEqual(sb._sheets.nhat_ky_api._data.length, 1, "Không được ghi log khi chưa xác thực khóa");

  // Lệnh đọc hợp lệ -> không spam log nhat_ky_api
  const rDoc = JSON.parse(sb.doPost({ postData: { contents: JSON.stringify({ key: fakeKeyClaude, nguon: "fake_spoof", action: "doc", bang: "all" }) } }).getContent());
  assert.strictEqual(rDoc.ok, true);
  assert.strictEqual(sb._sheets.nhat_ky_api._data.length, 1, "Lệnh đọc thành công không ghi log");

  // Lệnh thêm thẻ -> máy chủ tự gán nguon='claude' theo khóa, bỏ qua nguon='fake_spoof' do client gửi
  const rThem = JSON.parse(sb.doPost({
    postData: {
      contents: JSON.stringify({
        key: fakeKeyClaude,
        nguon: "fake_spoof",
        action: "them_the",
        bang: "cong_viec",
        the: "card-1",
        viec: "=HYPERLINK(\"https://evil.example\")",
        cot: "nguoi_duyet",
      }),
    },
  }).getContent());
  assert.strictEqual(rThem.ok, true);
  assert.ok(rThem.the.lich_su[0].text.startsWith("[claude] "), "Phải dùng tên agent từ Script Properties thay vì client gửi");
  assert.strictEqual(sb._sheets.the._data[1][2], "'=HYPERLINK(\"https://evil.example\")", "Ô việc trong Sheet phải được escape dấu nháy đơn");
  assert.strictEqual(sb._sheets.nhat_ky_api._data.length, 2, "Lệnh ghi hợp lệ được ghi log 1 dòng");
  assert.strictEqual(sb._sheets.nhat_ky_api._data[1][1], "claude");
  console.log("PASS 2: Xác thực khóa riêng từng agent, bỏ qua nguon giả mạo, không log trước auth / khi đọc");
}

// 3. Test cắt lich_su dưới 40.000 ký tự, giới hạn ghi_chu 2.000 ký tự, và chặn ghi đè JSON hỏng
{
  const fakeKey = "test_key_history";
  const sb = createGasSandbox(
    { AGENT_API_KEYS: JSON.stringify({ [fakeKey]: "claude" }) },
    {
      nhat_ky_api: [["thoi_gian", "nguon", "action", "doi_tuong", "ket_qua"]],
      meta: [["khoa", "gia_tri"], ["phien_ban", "1"]],
      cau_hinh_ro: [["bang", "ro", "thu_tu", "mau", "an", "moc_json", "ghi_chu"]],
      the: [
        ["id", "bang", "viec", "luong", "cot", "han", "giu", "nguon", "buoc_tiep", "leo_thang", "ky_hop", "cap_nhat", "skill", "duong_dan", "tien_do", "lich_su", "hinh_anh", "ky", "ma_tags", "loai"],
        ["corrupt-card", "cong_viec", "Thẻ lỗi JSON", "", "nguoi_duyet", "", "", "", "", "", "", "", "", "", "{broken_json", "[]", "", "", "", "viec"],
        ["ok-card", "cong_viec", "Thẻ chuẩn", "", "nguoi_duyet", "", "", "", "", "", "", "", "", "", "[]", "[]", "", "", "", "viec"],
      ],
    }
  );

  // Cắt lich_su dưới 40.000 ký tự
  const bigHist = [];
  for (let i = 0; i < 60; i++) {
    bigHist.push({ at: "12:00 13/12", text: `[claude] mục ${i} ` + "a".repeat(1200) });
  }
  const trimmed = sb.catLichSuTheoDungLuong_(bigHist, 40000);
  const serialized = JSON.stringify(trimmed);
  assert.ok(serialized.length <= 40000, `lich_su phải <= 40000 ký tự, thực tế: ${serialized.length}`);
  assert.ok(trimmed[trimmed.length - 1].text.includes("mục 59"), "Phải giữ lại các dòng lịch sử mới nhất");

  // Từ chối ghi_chu > 2000 ký tự
  const rTooLong = JSON.parse(sb.doPost({
    postData: { contents: JSON.stringify({ key: fakeKey, action: "ghi", the: "ok-card", ghi_chu: "z".repeat(2001) }) },
  }).getContent());
  assert.strictEqual(rTooLong.ok, false);
  assert.ok(String(rTooLong.loi).includes("2000"));

  // Từ chối ghi đè thẻ có ô JSON hỏng
  const rCorrupt = JSON.parse(sb.doPost({
    postData: { contents: JSON.stringify({ key: fakeKey, action: "ghi", the: "corrupt-card", ghi_chu: "Cập nhật nhỏ" }) },
  }).getContent());
  assert.strictEqual(rCorrupt.ok, false);
  assert.ok(String(rCorrupt.loi).includes("JSON bị hỏng"));
  assert.strictEqual(sb._sheets.the._data[1][14], "{broken_json", "Không được ghi đè làm mất nội dung gốc của ô JSON hỏng");
  console.log("PASS 3: Cắt lich_su < 40.000 ký tự, chặn ghi_chu > 2.000 ký tự & bảo vệ ô JSON hỏng");
}

// 4. Test tick bước khớp chính xác ("Bước 1" KHÔNG tick nhầm "Bước 10") & allowlist gui_lenh
{
  const sb = createGasSandbox();
  const steps = [
    { id: "s1", nhan: "Bước 1", xong: false },
    { id: "s10", nhan: "Bước 10", xong: false },
    { nhan: "Bước 1: Khởi tạo", xong: false },
  ];
  const afterTick = sb.capNhatTienDoChinhXac_(steps, ["Bước 1"], []);
  assert.strictEqual(afterTick[0].xong, true, "'Bước 1' phải được tick");
  assert.strictEqual(afterTick[1].xong, false, "'Bước 10' KHÔNG được tick nhầm");
  assert.strictEqual(afterTick[2].xong, false, "'Bước 1: Khởi tạo' KHÔNG được tick nhầm theo chuỗi con");

  const afterTickById = sb.capNhatTienDoChinhXac_(afterTick, ["s10"], ["s1"]);
  assert.strictEqual(afterTickById[0].xong, false, "Bỏ tick theo id s1");
  assert.strictEqual(afterTickById[1].xong, true, "Tick chính xác theo id s10");

  // Allowlist workflow cmd
  assert.strictEqual(sb.kiemWfCmdHopLe_("run_step"), "run_step");
  assert.throws(() => sb.kiemWfCmdHopLe_("rm -rf /"), /không nằm trong danh sách|không hợp lệ/);
  assert.throws(() => sb.kiemWfCmdHopLe_("arbitrary_shell_cmd"), /không nằm trong danh sách cho phép/);
  console.log("PASS 4: Tick bước khớp chính xác (id / toàn chuỗi) & allowlist lệnh workflow gui_lenh");
}

console.log("ALL APPSCRIPT TESTS PASSED!");
