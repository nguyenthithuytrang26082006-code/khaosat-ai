// Doc file Excel / CSV ngay trong trinh duyet, tu nhan dien kieu cot va tinh thong ke bang code (khong dung AI).
// Dung chung cho: (1) "Tai file khao sat len" o trang Khao sat cua toi, (2) trang "Phan tich ket qua".
// Gan vao globalThis.FileImport de dung duoc ca trong trinh duyet lan khi kiem thu bang Node.
(function () {
  "use strict";
  const LIMITS = { rows: 5000, cols: 200, cell: 2000, bytes: 10 * 1024 * 1024 };
  const MIN_GROUP = 8; // nhom < 8 nguoi: chi hien so lieu, AI khong ket luan (giong phan tich khao sat)
  const MAMMOTH = "https://cdn.jsdelivr.net/npm/mammoth@1.6.0/mammoth.browser.min.js";
  const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
  const PDFJS_WORKER = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  const DOC_LIMITS = { bytes: 10 * 1024 * 1024, pages: 50, chars: 15000 };
  const SHEETJS = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";

  // Bo dau tieng Viet + chu thuong
  const nrm = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/đ/g, "d").replace(/\s+/g, " ").trim();
  const r2 = (x) => Math.round(x * 100) / 100;
  const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const isDate = (v) => Object.prototype.toString.call(v) === "[object Date]";

  // ---------------------------------------------------------------- doc file ----
  let sheetjs = null;
  function loadSheetJS() {
    if (globalThis.XLSX) return Promise.resolve(globalThis.XLSX);
    if (!sheetjs) {
      sheetjs = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = SHEETJS;
        s.onload = () => resolve(globalThis.XLSX);
        s.onerror = () => { sheetjs = null; reject(new Error("Không tải được thư viện đọc Excel. Kiểm tra kết nối mạng rồi thử lại.")); };
        document.head.append(s);
      });
    }
    return sheetjs;
  }

  // ---- Word / PDF: doc thanh van ban ngay trong trinh duyet (thu vien nap khi can) ----
  const libs = {};
  function loadScript(key, src, check, label) {
    if (check()) return Promise.resolve(check());
    if (!libs[key]) {
      libs[key] = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = src;
        s.onload = () => resolve(check());
        s.onerror = () => { libs[key] = null; reject(new Error(`Không tải được thư viện đọc ${label}. Kiểm tra kết nối mạng rồi thử lại.`)); };
        document.head.append(s);
      });
    }
    return libs[key];
  }
  const loadMammoth = () => loadScript("mammoth", MAMMOTH, () => globalThis.mammoth, "Word");
  const loadPdfJs = () => loadScript("pdfjs", PDFJS, () => globalThis.pdfjsLib, "PDF");

  // Gop cac dong, bo dong trong; giu thu tu
  function tidyLines(text) {
    return String(text || "").replace(/\u00a0/g, " ").split(/\r?\n/).map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  }

  // PDF: gom cac chu theo dong dua vao toa do y
  function pdfPageLines(items) {
    const rows = [];
    for (const it of items || []) {
      const str = it.str ?? "";
      if (!str.trim()) continue;
      const y = Math.round(it.transform?.[5] ?? 0), x = it.transform?.[4] ?? 0;
      let row = rows.find(r => Math.abs(r.y - y) <= 3);
      if (!row) rows.push(row = { y, parts: [] });
      row.parts.push({ x, str });
    }
    return rows.sort((a, b) => b.y - a.y).map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.str).join(" "));
  }

  // -> chuoi van ban cua file Word (.docx) / PDF / .txt
  async function readDocument(file) {
    if (!file) throw new Error("Chưa chọn file.");
    const name = file.name || "file";
    if (/\.(xlsx|xlsm|xls|csv|tsv)$/i.test(name)) throw new Error("Mục này chỉ nhận file Word (.docx) hoặc PDF. Để phân tích kết quả bằng Excel, hãy dùng mục “Phân tích kết quả”.");
    if (/\.doc$/i.test(name)) throw new Error("Chưa đọc được file Word cũ (.doc). Hãy mở file bằng Word rồi lưu lại thành .docx.");
    if (!/\.(docx|pdf|txt)$/i.test(name)) throw new Error("Chỉ nhận file Word (.docx), PDF hoặc .txt.");
    if (file.size > DOC_LIMITS.bytes) throw new Error("File quá lớn (tối đa 10 MB).");
    let lines;
    if (/\.txt$/i.test(name)) lines = tidyLines(await file.text());
    else if (/\.docx$/i.test(name)) {
      const mammoth = await loadMammoth();
      let res;
      try { res = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() }); }
      catch { throw new Error("Không đọc được file Word. File có thể bị hỏng hoặc có mật khẩu."); }
      lines = tidyLines(res.value);
    } else {
      const pdfjs = await loadPdfJs();
      pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      let pdf;
      try { pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise; }
      catch { throw new Error("Không đọc được file PDF. File có thể bị hỏng hoặc có mật khẩu."); }
      lines = [];
      for (let i = 1; i <= Math.min(pdf.numPages, DOC_LIMITS.pages); i++) {
        const content = await (await pdf.getPage(i)).getTextContent();
        lines.push(...tidyLines(pdfPageLines(content.items).join("\n")));
      }
    }
    if (lines.join("").length < 20) throw new Error("Không tìm thấy chữ trong file. Nếu là PDF scan (ảnh chụp), hãy dùng bản có thể chọn/sao chép chữ.");
    return lines.join("\n");
  }

  // Van ban -> doan gui AI
  function digestText(text, filename) {
    return `Tên file: ${filename || "(không rõ)"}\nĐây là văn bản của một bản khảo sát/bảng câu hỏi (Word/PDF).\n\n${String(text || "").trim()}`.slice(0, DOC_LIMITS.chars);
  }

  // -> [{ name, rows: mang 2 chieu }] (moi sheet mot phan tu)
  async function readFile(file) {
    if (!file) throw new Error("Chưa chọn file.");
    if (file.size > LIMITS.bytes) throw new Error("File quá lớn (tối đa 10 MB).");
    const name = file.name || "file";
    if (/\.txt$/i.test(name)) {
      const lines = (await file.text()).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      return [{ name: "Văn bản", rows: lines.map(l => [l]) }];
    }
    if (!/\.(xlsx|xlsm|xls|csv|tsv)$/i.test(name)) throw new Error("Chỉ nhận file Excel (.xlsx, .xls), .csv hoặc .txt.");
    const XLSX = await loadSheetJS();
    let wb;
    try {
      // CSV: doc nguyen chu (raw) de "6,5" khong bi hieu thanh 65 (dau phay hang nghin); isNum/toNum tu doi "6,5" -> 6.5
      wb = /\.(csv|tsv)$/i.test(name) ? XLSX.read(await file.text(), { type: "string", raw: true })
        : XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
    } catch { throw new Error("Không đọc được file. File có thể bị hỏng hoặc có mật khẩu."); }
    const sheets = wb.SheetNames.map(n => ({ name: n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "", raw: true, blankrows: false }) }));
    if (!sheets.length) throw new Error("File không có trang tính nào.");
    return sheets;
  }

  async function downloadTemplate() {
    const XLSX = await loadSheetJS();
    const L = ["Rất không đồng ý", "Không đồng ý", "Phân vân", "Đồng ý", "Hoàn toàn đồng ý"];
    const head = ["Dấu thời gian", "Phần A. Mức độ hài lòng [Tôi hài lòng với chất lượng sản phẩm.]", "Phần A. Mức độ hài lòng [Tôi hài lòng với giá cả sản phẩm.]",
      "Phần A. Mức độ hài lòng [Tôi sẽ giới thiệu sản phẩm cho người khác.]", "Phần B. Mức độ quan tâm (thang 1–7) [Mức quan tâm đến khuyến mãi]",
      "Bạn thuộc nhóm tuổi nào?", "Bạn quan tâm đến yếu tố nào? (chọn nhiều)", "Bạn muốn góp ý điều gì thêm?"];
    const ages = ["Dưới 25 tuổi", "25–35 tuổi", "Trên 35 tuổi"], opts = ["Giá, Chất lượng", "Chất lượng", "Giá, Khuyến mãi, Thương hiệu"];
    const rows = [head];
    for (let i = 0; i < 8; i++) {
      rows.push([`2026-12-0${(i % 5) + 1} 09:${10 + i}:00`, L[(i + 3) % 5], L[(i + 1) % 5], L[(i + 4) % 5], (i % 7) + 1, ages[i % 3], opts[i % 3], i % 2 ? "Giá nên thấp hơn" : "Hài lòng"]);
    }
    const guide = [["Hướng dẫn"], ["Dòng 1 của trang đầu tiên là tiêu đề (nội dung câu hỏi). Mỗi dòng bên dưới là câu trả lời của một người."],
      ["Thang đo tùy ý: chữ (Đồng ý, Hài lòng…), số (1–5, 1–7, 0–10) hoặc dạng \"1 - Rất tệ\". Số câu hỏi và số người trả lời không giới hạn trong 200 cột × 5.000 dòng."],
      ["Câu nhiều lựa chọn: các lựa chọn cách nhau bằng dấu phẩy hoặc chấm phẩy trong cùng một ô (như xuất từ Google Forms)."],
      ["Tiêu đề dạng \"Tên phần [Nội dung câu]\" sẽ được gom thành một nhóm câu hỏi để tính điểm trung bình nhóm."],
      ["Cột thời gian, email, họ tên, số điện thoại được tự động bỏ qua và không gửi cho AI."]];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Kết quả");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(guide), "Hướng dẫn");
    XLSX.writeFile(wb, "mau-ket-qua-khao-sat.xlsx");
  }

  // ------------------------------------------------------------- lam sach bang ----
  function cell(v) {
    if (v === null || v === undefined) return "";
    if (isDate(v)) return isNaN(v) ? "" : v.toISOString();
    if (typeof v === "number") return Number.isFinite(v) ? v : "";
    if (typeof v === "boolean") return v ? "Có" : "Không";
    return String(v).replace(/\r\n/g, "\n").trim().slice(0, LIMITS.cell);
  }

  // Dong dau = tieu de (cau hoi), cac dong sau = moi dong mot nguoi tra loi
  // Dong tieu de that: thuong la dong 1. Mot so file co dong ten phan / tieu de bang o tren (vd. "A. CÂU HỎI GẠN LỌC" trong o gop,
  // chi vai o co chu) -> lay dong ben duoi lam tieu de. Dong tieu de: co chu o gan du cac cot, hau het khong phai so, it trung nhau.
  const filled = (r) => r.filter(c => c !== "").length;
  function headerLike(r, width) {
    const v = r.filter(c => c !== "").map(String);
    if (v.length < Math.max(2, 0.6 * width)) return false;
    return v.filter(x => !isNum(x)).length >= 0.9 * v.length && new Set(v.map(nrm)).size >= 0.9 * v.length;
  }
  function findHeader(rows, width) {
    for (let h = 1; h < Math.min(4, rows.length - 1); h++) {
      const fh = filled(rows[h]);
      if (!headerLike(rows[h], width)) continue;
      // moi dong phia tren phai "thua" (it hon mot nua so o cua dong tieu de) va chi co chu, khong co so lieu
      if (rows.slice(0, h).every(r => filled(r) <= 0.5 * fh && r.every(c => c === "" || !isNum(c)))) return h;
      return 0;
    }
    return 0;
  }

  function parseTable(aoa) {
    let rows = (aoa || []).map(r => (Array.isArray(r) ? r : []).map(cell));
    while (rows.length && rows[0].every(c => c === "")) rows.shift();
    if (rows.length < 2) throw new Error("File cần có dòng tiêu đề (các câu hỏi) ở dòng đầu và ít nhất 1 dòng trả lời bên dưới.");
    let width = 0;
    for (const r of rows) if (r.length > width) width = r.length;
    const pad = (r) => Array.from({ length: width }, (_, j) => (r[j] === undefined ? "" : r[j]));
    rows = rows.map(pad);
    const h = filled(rows[0]) <= 0.5 * width ? findHeader(rows, width) : 0;
    // Ten phan (dong ngay tren dong tieu de, o gop -> chi o dau co chu): keo sang phai cho cac cot thuoc phan do
    let sect = null;
    if (h > 0 && filled(rows[h - 1]) > 0) {
      let cur = ""; sect = rows[h - 1].map(c => (c !== "" ? (cur = String(c).trim()) : cur));
    }
    const head = rows[h], data = rows.slice(h + 1).filter(r => r.some(c => c !== ""));
    if (!data.length) throw new Error("Không thấy dòng trả lời nào bên dưới dòng tiêu đề.");
    const keep = head.map((x, j) => x !== "" || data.some(r => r[j] !== ""));
    const headers = head.map((x, j) => (x === "" ? `Cột ${j + 1}` : String(x))).filter((_, j) => keep[j]);
    const out = data.map(r => r.filter((_, j) => keep[j]));
    if (headers.length > LIMITS.cols) throw new Error(`File có ${headers.length} cột, tối đa ${LIMITS.cols} cột.`);
    if (out.length > LIMITS.rows) throw new Error(`File có ${out.length} dòng trả lời, tối đa ${LIMITS.rows} dòng.`);
    const t = { headers, rows: out };
    if (h > 0) { t.headerRow = h + 1; if (sect) t.sections = sect.filter((_, j) => keep[j]); }
    return t;
  }

  // ------------------------------------------------------------- nhan dien cot ----
  const LIK = {
    // thang tan suat: Chua tung / Chua bao gio (1) - Hiem khi (2) - Thinh thoang (3) - Thuong xuyen (4) - Rat thuong xuyen / Luon luon (5)
    1: ["hoan toan khong dong y", "rat khong dong y", "hoan toan khong hai long", "rat khong hai long", "khong bao gio", "rat khong quan trong", "rat khong thuong xuyen",
      "chua tung", "chua bao gio", "chua lan nao", "khong lan nao",
      "strongly disagree", "very dissatisfied", "never", "rat thap", "rat te", "rat kem", "rat yeu", "rat khong tot"],
    2: ["khong dong y", "khong hai long", "hiem khi", "khong quan trong", "it quan trong", "disagree", "dissatisfied", "rarely", "thap", "te", "kem", "yeu", "khong tot", "it khi"],
    3: ["phan van", "trung lap", "binh thuong", "khong y kien", "khong co y kien", "thinh thoang", "neutral", "sometimes", "trung binh", "tam duoc", "tam on", "khong chac", "tuong doi"],
    4: ["dong y", "hai long", "thuong xuyen", "quan trong", "agree", "satisfied", "often", "cao", "tot", "kha", "kha tot"],
    5: ["hoan toan dong y", "rat dong y", "rat hai long", "hoan toan hai long", "luon luon", "rat quan trong", "strongly agree", "very satisfied", "always", "rat cao", "rat tot", "xuat sac", "rat thuong xuyen"],
  };
  const LIK_MAP = new Map();
  for (const [s, arr] of Object.entries(LIK)) for (const l of arr) LIK_MAP.set(l, +s);

  const PERSONAL_RE = new RegExp("(^|[^a-z0-9])(dau thoi gian|timestamp|e-?mail|ho va ten|ho ten|so dien thoai|dien thoai|sdt|phone|zalo|cccd|cmnd|stt|submitted" +
    "|ten nhan vien|ma nhan vien|ma so nhan vien|ma nv|msnv|ma so|ten nguoi tra loi|nguoi tra loi|full ?name|first name|last name|your name|employee( id| name| code)?" +
    "|username|ten dang nhap|ten tai khoan)([^a-z0-9]|$)");
  const PERSONAL_EXACT = new Set(["ten", "name", "id", "ma so", "thoi gian", "ngay", "ngay gui", "ten cua ban", "nhan vien", "ma", "ho va ten"]);
  const skipByHeader = (h) => { const n = nrm(h); return PERSONAL_EXACT.has(n) || (n.length <= 32 && PERSONAL_RE.test(n)); };
  // Noi dung giong ho ten nguoi (2-5 tu, moi tu viet hoa chu dau) hoac ma dinh danh (NV1001, EMP-023...)
  const NAME_RE = /^\p{Lu}\p{Ll}*(?: \p{Lu}\p{Ll}*){1,4}$/u;
  const ID_RE = /^[A-Za-z]{1,6}[-_.]?\d{2,}$/;
  // Cau dao chieu (phat bieu tieu cuc: diem cao = TE). Chi la goi y, nguoi dung bo chon duoc.
  const REVERSE_RE = /\b(kiet suc|cang thang|ap luc|met moi|chan nan|qua tai|stress|burn ?out|muon nghi|y dinh nghi|nghi viec|bo viec|lo lang|bat an|bat cong|thien vi|phan biet doi xu|xuc pham|quay roi|bi ep|that vong|bat man|uc che|muon roi|tim viec khac)\b/;
  const suggestReverse = (header) => { const n = nrm(header); return REVERSE_RE.test(n) && !/\bkhong (bi |thay |cam thay |he )?(kiet|cang|ap luc|met|chan|qua tai)/.test(n); };
  // Tieu de dang cau hoi mo (gop y, y kien, de xuat...)
  const OPEN_RE = /\b(gop y|y kien|de xuat|de nghi|kien nghi|chia se|nhan xet|mong muon|dieu gi|tai sao|vi sao|ly do|comments?|feedback|suggestions?|other)\b/;
  // eNPS / NPS: cau 0-10 hoi muc san long gioi thieu
  const NPS_RE = /(gioi thieu|\bnps\b|\benps\b|recommend)/;

  const isNum = (v) => typeof v === "number" || (typeof v === "string" && /^-?\d+([.,]\d+)?$/.test(v));
  const toNum = (v) => (typeof v === "number" ? v : parseFloat(v.replace(",", ".")));
  const isDateish = (v) => typeof v === "string" && (/^\d{4}-\d{2}-\d{2}([T ]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?Z?)?$/.test(v)
    || /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}([ T]\d{1,2}:\d{2}(:\d{2})?)?$/.test(v));
  const isEmail = (v) => typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

  // Quy diem ve 5: 1 + (v - lo) * 4 / (hi - lo)
  const to5 = (v, lo, hi) => 1 + ((v - lo) * 4) / (hi - lo);

  // Thang diem co thu tu: "1 - Rat te", "Dong y", ... -> { scores: Map(nhan -> diem), lo, hi } hoac null
  function likertInfo(vals) {
    const strs = vals.map(String);
    const distinct = [...new Set(strs)];
    if (distinct.length < 2 || distinct.length > 12) return null;
    const lead = /^(\d{1,2})\s*[-–—:.)=]\s*[^\d\s]/;
    const leadHit = strs.filter(v => lead.test(v)).length;
    if (leadHit / strs.length >= 0.8) {
      const scores = new Map();
      for (const l of distinct) { const m = lead.exec(l); if (m) scores.set(l, +m[1]); }
      const nums = [...scores.values()];
      const mx = Math.max(...nums), mn = Math.min(...nums);
      if (mx > mn) return { scores, lo: mn >= 1 ? 1 : 0, hi: mx };
    }
    const dictHit = strs.filter(v => LIK_MAP.has(nrm(v))).length;
    if (dictHit / strs.length >= 0.8) {
      const scores = new Map();
      for (const l of distinct) if (LIK_MAP.has(nrm(l))) scores.set(l, LIK_MAP.get(nrm(l)));
      if (new Set(scores.values()).size >= 2) return { scores, lo: 1, hi: 5 };
    }
    return null;
  }

  // Khoang thang diem cua cot so nguyen nho (1-5, 1-7, 1-10, 0-10); null neu la so lien tuc.
  // Tieu de co ghi "(1-7)", "thang 0-10"... thi uu tien khoang do (neu du lieu nam trong khoang).
  function scaleRange(nums, header = "") {
    if (!nums.length || !nums.every(Number.isInteger)) return null;
    const mn = Math.min(...nums), mx = Math.max(...nums);
    const m = /(?:^|[^\d])(\d{1,2})\s*(?:[-–—]|đến|den)\s*(\d{1,2})(?!\d)/.exec(String(header));
    if (m && [0, 1].includes(+m[1]) && [5, 7, 10].includes(+m[2]) && mn >= +m[1] && mx <= +m[2]) return [+m[1], +m[2]];
    if (mn < 0 || mx > 10) return null;
    if (mx <= 5) return mn >= 1 ? [1, 5] : [0, 5];
    if (mx <= 7) return mn >= 1 ? [1, 7] : null;
    return mn >= 1 ? [1, 10] : [0, 10];
  }

  // Tach o "A, B; C" thanh cac lua chon, khong tach dau phay trong ngoac
  function splitMulti(v) {
    const out = []; let depth = 0, cur = "";
    for (const ch of String(v)) {
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
      if (depth === 0 && (ch === ";" || ch === "," || ch === "\n")) { if (cur.trim()) out.push(cur.trim()); cur = ""; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function inferColumn(table, header, j) {
    const vals = table.rows.map(r => r[j]).filter(v => v !== "");
    const strs = vals.map(String);
    const set = new Set(strs);
    const col = { idx: j, header, group: "", label: header, answered: vals.length, distinct: set.size,
      sample: [...set].slice(0, 4).map(x => x.slice(0, 40)), likert: likertInfo(vals), kind: "text", reason: "", reverse: false, alone: false, scaled: false };
    const set_ = (kind, reason) => { col.kind = kind; col.reason = reason; return col; };
    const n = vals.length;
    if (skipByHeader(header)) return set_("skip", "Cột thời gian / thông tin cá nhân (không phân tích, không gửi cho AI)");
    if (!n) return set_("skip", "Cột trống");
    if (vals.filter(isDateish).length / n >= 0.8) return set_("skip", "Cột ngày giờ");
    if (vals.filter(isEmail).length / n >= 0.6) return set_("skip", "Cột email (không gửi cho AI)");
    // Kiem tra theo noi dung: tieu de khong ro nhung du lieu trong giong ten nguoi / ma nhan vien -> bo qua
    if (n >= 3 && set.size / n >= 0.6 && strs.filter(s => NAME_RE.test(s.normalize("NFC"))).length / n >= 0.9)
      return set_("skip", "Giống họ tên người (thông tin cá nhân, không phân tích, không gửi cho AI)");
    if (n >= 3 && set.size / n >= 0.9 && strs.every(s => ID_RE.test(s))) return set_("skip", "Giống mã định danh (không phân tích, không gửi cho AI)");
    const nums = vals.filter(isNum);
    if (nums.length / n >= 0.9) {
      const digits = strs.every(s => /^\d{7,}$/.test(s));
      if (n > 20 && set.size / n > 0.9 && digits) return set_("skip", "Giống số điện thoại / mã định danh");
      const nv = nums.map(toNum), range = scaleRange(nv, header);
      if (range && range[0] === 0 && range[1] === 10 && NPS_RE.test(nrm(header))) {
        col.alone = true;
        return set_("nps", "eNPS / NPS (0–10): tính riêng, không gộp vào điểm chung");
      }
      if (range) {
        col.reverse = suggestReverse(header);
        col.scaled = true;
        return set_("numeric", `Thang điểm ${range[0]}–${range[1]}` + (col.reverse ? " · gợi ý đảo chiều (điểm cao = tiêu cực)" : ""));
      }
      return set_("numeric", "Dữ liệu dạng số");
    }
    if (col.likert) {
      col.reverse = suggestReverse(header);
      return set_("likert", "Thang đo có thứ tự" + (col.reverse ? " · gợi ý đảo chiều (điểm cao = tiêu cực)" : ""));
    }
    const parts = strs.map(splitMulti), tok = parts.flat(), tokSet = new Set(tok);
    if (parts.filter(p => p.length > 1).length / n >= 0.15 && tokSet.size >= 2 && tokSet.size <= 30
      && tok.length / tokSet.size >= 2 && set.size > tokSet.size) return set_("multi", "Nhiều lựa chọn trong một ô");
    const avgLen = strs.reduce((s, x) => s + x.length, 0) / n;
    // Tieu de giong cau mo ("Điều gì…", "Lý do…") nhung chi co vai dap an ngan lap lai nhieu lan -> van la cau chon (vd. "Hiếm khi / Thường xuyên")
    const fewRepeated = set.size <= 12 && n / set.size >= 5 && avgLen <= 40;
    if (OPEN_RE.test(nrm(header)) && set.size >= 3 && avgLen >= 8 && !fewRepeated) return set_("text", "Câu trả lời tự do (tiêu đề dạng câu hỏi mở)");
    if (set.size <= 25 && set.size <= Math.max(3, n * 0.5) && avgLen <= 80) return set_("choice", "Chọn một đáp án");
    return set_("text", "Câu trả lời tự do");
  }

  // -> mang cot { idx, header, group, label, kind, reason, answered, distinct, sample, likert }
  // ------------------------------------------------- don du lieu (muc 18) ----
  // So thu tu dau tieu de: "1. ", "Câu 5:", "Q3)", "12 - " -> bo (ma cau do he thong tu cap)
  const NUM_PREFIX = /^\s*(?:câu|cau|question|q)?\s*\d{1,3}\s*[.:)\]–-]\s+/i;
  const stripNum = (h) => { const s = String(h).replace(NUM_PREFIX, "").trim(); return s || String(h).trim(); };
  const DEPT_RE = /\b(phong ban|bo phan|don vi|khoi|department|dept|team|phong)\b/;
  const DEPT_PREFIX = /^(phong ban|phong|p|bo phan|bp|ban|khoi|team|department|dept|don vi)\s+/;
  const keyOf = (v, dept) => { let k = nrm(v).replace(/[.,;:_/\\()\-–]+/g, " ").replace(/\s+/g, " ").trim(); if (dept) k = k.replace(DEPT_PREFIX, "").trim(); return k; };
  const initials = (k) => k.split(" ").map(w => w[0]).join("");

  // Gop cac cach viet khac nhau cua cung mot lua chon (hoa/thuong, dau cach, dau tieng Viet; cot phong ban: tien to "Phong", viet tat)
  // -> sua thang trong bang (moi buoc sau dung gia tri da gop). Tra ve [[ten chuan, [cac cach viet da gop]]]
  function mergeChoices(table, c) {
    const dept = DEPT_RE.test(nrm(c.header));
    const cnt = new Map();
    for (const r of table.rows) { const v = r[c.idx]; if (v !== "") cnt.set(String(v), (cnt.get(String(v)) || 0) + 1); }
    const groups = new Map();    // key -> { raws: Map(raw -> so lan) }
    for (const [raw, n] of cnt) { const k = keyOf(raw, dept) || nrm(raw); if (!groups.has(k)) groups.set(k, new Map()); groups.get(k).set(raw, n); }
    // viet tat (chi cot phong ban): "KT" -> nhom duy nhat co chu cai dau "kt" va dong hon; mo ho (Ky thuat / Ke toan) thi giu nguyen
    if (dept) {
      const total = (k) => [...groups.get(k).values()].reduce((s, x) => s + x, 0);
      for (const k of [...groups.keys()]) {
        if (!/^[a-z]{2,4}$/.test(k)) continue;
        const cand = [...groups.keys()].filter(o => o !== k && o.includes(" ") && initials(o) === k);
        if (cand.length === 1 && total(cand[0]) > total(k)) { for (const [raw, n] of groups.get(k)) groups.get(cand[0]).set(raw, n); groups.delete(k); }
      }
    }
    const merged = [], map = new Map();
    for (const raws of groups.values()) {
      // ten chuan: cach viet gap nhieu nhat (hoa: ngan hon / khong co tien to)
      const best = [...raws].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
      for (const raw of raws.keys()) map.set(raw, best);
      if (raws.size > 1) merged.push([best, [...raws.keys()].filter(r => r !== best)]);
    }
    if (!merged.length) return [];
    for (const r of table.rows) if (r[c.idx] !== "") r[c.idx] = map.get(String(r[c.idx]));
    return merged;
  }

  function infer(table) {
    const cols = table.headers.map((h, j) => inferColumn(table, h, j));
    const re = /^(.*?)\s*\[(.+)\]\s*$/, cnt = new Map();
    for (const c of cols) { const m = re.exec(c.header); if (m && m[1].trim()) cnt.set(m[1].trim(), (cnt.get(m[1].trim()) || 0) + 1); }
    for (const c of cols) {
      const m = re.exec(c.header);
      if (m && m[1].trim() && cnt.get(m[1].trim()) >= 2) { c.group = stripNum(m[1].trim()); c.label = stripNum(m[2].trim()); }
      else c.label = stripNum(c.header);
    }
    // Ten phan o dong tren tieu de: chi dung lam nhom cau hoi khi cac cau cham diem chia ra tu 2 phan tro len
    // (vd. "Phần A – Lương", "Phần B – Quản lý"). Neu ca thang do nam chung mot phan (vd. "B. CÂU HỎI THANG ĐO")
    // thi nhom do trung voi diem chung va lam mat so sanh theo tung cau -> bo qua.
    if (table.sections) {
      const scoredSec = new Set(cols.filter(c => (c.kind === "likert" || c.kind === "numeric") && table.sections[c.idx]).map(c => table.sections[c.idx]));
      if (scoredSec.size >= 2) for (const c of cols) if (!c.group && table.sections[c.idx]) c.group = stripNum(table.sections[c.idx]);
    }
    // Cot trung tieu de: trung ca du lieu -> bo cot sau; chi trung tieu de -> danh dau "(lan 2)" de khong lan
    const seen = new Map();
    for (const c of cols) {
      const k = nrm(`${c.group}|${c.label}`);
      const prev = seen.get(k);
      if (!prev) { seen.set(k, [c]); continue; }
      const same = prev.find(p => table.rows.every(r => String(r[p.idx]) === String(r[c.idx])));
      if (same) { c.kind = "skip"; c.reason = `Trùng hoàn toàn với cột ${same.idx + 1} (cùng tiêu đề, cùng dữ liệu)`; }
      else { c.label = `${c.label} (lần ${prev.length + 1})`; c.dup = true; }
      prev.push(c);
    }
    // Cot phong ban viet lon xon (nhieu cach viet) bi tuong la cau mo: dem lai so nhom sau khi chuan hoa
    for (const c of cols) {
      if (c.kind !== "text" || !DEPT_RE.test(nrm(c.header))) continue;
      const vals = table.rows.map(r => r[c.idx]).filter(v => v !== "").map(String);
      const keys = new Set(vals.map(v => keyOf(v, true)));
      const avgLen = vals.reduce((s, x) => s + x.length, 0) / (vals.length || 1);
      if (vals.length && keys.size <= 25 && keys.size <= Math.max(3, vals.length * 0.5) && avgLen <= 40) { c.kind = "choice"; c.reason = "Chọn một đáp án"; }
    }
    // Gop cach viet khac nhau trong cot chon mot (vd. ten phong ban)
    for (const c of cols) {
      if (c.kind !== "choice") continue;
      const merged = mergeChoices(table, c);
      if (!merged.length) continue;
      c.merged = merged;
      const set = new Set(table.rows.map(r => r[c.idx]).filter(v => v !== "").map(String));
      c.distinct = set.size; c.sample = [...set].slice(0, 4).map(x => x.slice(0, 40));
      c.reason = `Đã gộp cách viết khác nhau: ${merged.map(([to, from]) => `${from.map(f => `“${f}”`).join(", ")} → “${to}”`).join("; ")}`.slice(0, 300);
    }
    return cols;
  }

  const segmentCandidates = (cols) => cols.filter(c => c.kind === "choice" && c.distinct >= 2 && c.distinct <= 10);

  // ------------------------------------------------------------------ thong ke ----
  const variance = (a) => { const m = avg(a); return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1); };
  function cronbach(mat) {
    const k = mat[0]?.length || 0;
    if (k < 2 || mat.length < 5) return null;
    const total = variance(mat.map(r => r.reduce((a, b) => a + b, 0)));
    if (!(total > 0)) return null;
    let sum = 0;
    for (let j = 0; j < k; j++) sum += variance(mat.map(r => r[j]));
    return r2((k / (k - 1)) * (1 - sum / total));
  }
  const countMap = (arr) => { const m = new Map(); for (const v of arr) m.set(v, (m.get(v) || 0) + 1); return m; };
  const topDist = (m, max = 30) => {
    const all = [...m.entries()].sort((a, b) => b[1] - a[1]);
    if (all.length <= max) return all.map(([l, c]) => [l, c, null]);
    const rest = all.slice(max).reduce((s, [, c]) => s + c, 0);
    return [...all.slice(0, max).map(([l, c]) => [l, c, null]), [`Khác (${all.length - max} lựa chọn)`, rest, null]];
  };
  const fmt = (x) => String(r2(x));


  // Chuyen ket qua phan tich thanh cau hoi + cau tra loi de luu thanh khao sat (thang do quy ve thang 5)
  function toSurvey(table, columns, a) {
    const byIdx = new Map(columns.map(c => [c.idx, c]));
    const questions = [], pick = [];
    for (const st of a.stats) {
      if (questions.length >= 50) break;
      const c = byIdx.get(st.idx); if (!c) continue;
      const labels = (st.dist || []).map(d => String(d[0]));
      const aggregated = labels.some(l => /^Khác \(\d+ lựa chọn\)$/.test(l));
      const q = { id: st.id, question: String(st.group ? `${st.group} – ${st.question}` : st.question).slice(0, 500), options: [] };
      let get;
      if (st.reverse) q.reverse = true;   // luu diem goc; trang ket qua tu dao khi tinh chi so
      if (st.kind === "nps") {
        q.type = "nps"; get = (v) => (isNum(v) && Number.isInteger(toNum(v)) && toNum(v) >= 0 && toNum(v) <= 10 ? toNum(v) : undefined);
      } else if (st.kind === "likert" && c.likert) {
        const { scores, lo, hi } = c.likert;
        q.type = "rating"; get = (v) => (scores.has(String(v)) ? r2(to5(scores.get(String(v)), lo, hi)) : undefined);
      } else if (st.kind === "numeric" && st.scale) {
        q.type = "rating"; get = (v) => (isNum(v) ? r2(to5(toNum(v), st.scale[0], st.scale[1])) : undefined);
      } else if (st.kind === "numeric" || st.kind === "likert") continue;
      else if (st.kind === "choice" && labels.length >= 2 && labels.length <= 20 && !aggregated) {
        q.type = "single_choice"; q.options = labels; get = (v) => String(v);
      } else if (st.kind === "multi" && labels.length >= 2 && labels.length <= 20 && !aggregated) {
        q.type = "multiple_choice"; q.options = labels; get = (v) => [...new Set(splitMulti(v))];
      } else { q.type = "open_text"; get = (v) => String(v).slice(0, 2000); }
      questions.push(q); pick.push({ id: st.id, idx: st.idx, get });
    }
    const rows = table.rows.map(r => {
      const o = {};
      for (const p of pick) { const v = r[p.idx]; if (v === "" || v === undefined) continue; const x = p.get(v); if (x !== undefined && !(Array.isArray(x) && !x.length)) o[p.id] = x; }
      return o;
    }).filter(o => Object.keys(o).length);
    return { questions, rows };
  }

  function analyze(table, columns, opts = {}) {
    const N = table.rows.length;
    const stats = [], scored = [], skipped = [];
    let seq = 0;
    for (const c of columns) {
      if (c.kind === "skip") { skipped.push({ idx: c.idx, header: c.header, reason: c.reason }); continue; }
      const present = table.rows.map(r => r[c.idx]).filter(v => v !== "");
      if (!present.length) { skipped.push({ idx: c.idx, header: c.header, reason: "Không có câu trả lời" }); continue; }
      let kind = c.kind;
      if (kind === "likert" && !c.likert) kind = "choice";
      let nums = [];
      if (kind === "numeric" || kind === "nps") { nums = present.filter(isNum).map(toNum); if (!nums.length) kind = "choice"; }
      if (kind === "nps" && !nums.every(v => Number.isInteger(v) && v >= 0 && v <= 10)) kind = "numeric";
      const st = { id: `q${++seq}`, idx: c.idx, question: c.label, group: c.group, kind, answered: kind === "numeric" || kind === "nps" ? nums.length : present.length };
      // Cau dao chieu: diem quy ve thang 5 roi dao (6 - x) de "cao = tot" nhu cac cau khac. st.mean van la diem goc.
      const rev = !!c.reverse && (kind === "likert" || kind === "numeric");
      const s5 = (v, lo, hi) => { const x = to5(v, lo, hi); return rev ? 6 - x : x; };
      if (rev) st.reverse = true;
      if (c.alone || kind === "nps") st.alone = true;
      let get = null;
      if (kind === "likert") {
        const { scores, lo, hi } = c.likert, strs = present.map(String), cnt = countMap(strs);
        const labels = [...cnt.keys()].sort((a, b) => (scores.has(a) ? scores.get(a) : 1e9) - (scores.has(b) ? scores.get(b) : 1e9));
        st.dist = labels.map(l => [l, cnt.get(l), scores.has(l) ? r2(s5(scores.get(l), lo, hi)) : null]);
        const sc = strs.filter(v => scores.has(v)).map(v => scores.get(v));
        st.scale = [lo, hi];
        if (sc.length) {
          st.mean = r2(avg(sc));
          st.high_pct = Math.round(100 * sc.filter(v => s5(v, lo, hi) >= 4).length / sc.length);
          st.low_pct = Math.round(100 * sc.filter(v => s5(v, lo, hi) <= 2).length / sc.length);
          get = (row) => { const v = row[c.idx]; return v !== "" && scores.has(String(v)) ? s5(scores.get(String(v)), lo, hi) : null; };
        }
      } else if (kind === "nps") {
        // eNPS = % ung ho (9-10) - % phan doi (0-6)
        const cnt = countMap(nums);
        st.dist = [...Array(11).keys()].map(v => [String(v), cnt.get(v) || 0, r2(1 + v * 0.4)]);
        st.mean = r2(avg(nums)); st.scale = [0, 10];
        const p = nums.filter(v => v >= 9).length, d = nums.filter(v => v <= 6).length;
        st.groups = { promoters: p, passives: nums.length - p - d, detractors: d };
        st.nps = Math.round(100 * (p - d) / nums.length);
        st.high_pct = Math.round(100 * p / nums.length); st.low_pct = Math.round(100 * d / nums.length);
      } else if (kind === "numeric") {
        const sorted = [...nums].sort((a, b) => a - b), mid = sorted.length >> 1;
        st.mean = r2(avg(nums)); st.min = sorted[0]; st.max = sorted[sorted.length - 1];
        st.median = sorted.length % 2 ? sorted[mid] : r2((sorted[mid - 1] + sorted[mid]) / 2);
        st.sd = nums.length > 1 ? r2(Math.sqrt(variance(nums))) : 0;
        const range = scaleRange(nums, c.header);
        if (nums.every(Number.isInteger) && st.max - st.min <= 10) {
          const cnt = countMap(nums);
          st.dist = [...cnt.keys()].sort((a, b) => a - b).map(v => [String(v), cnt.get(v), range ? r2(s5(v, range[0], range[1])) : null]);
        } else if (st.max > st.min) {
          const bins = Array.from({ length: 6 }, () => 0), w = (st.max - st.min) / 6;
          for (const v of nums) bins[Math.min(5, Math.floor((v - st.min) / w))]++;
          st.dist = bins.map((c, i) => [`${fmt(st.min + i * w)}–${fmt(st.min + (i + 1) * w)}`, c, null]);
        } else st.dist = [[String(st.min), nums.length, null]];
        if (range) {
          st.scale = range;
          st.high_pct = Math.round(100 * nums.filter(v => s5(v, range[0], range[1]) >= 4).length / nums.length);
          st.low_pct = Math.round(100 * nums.filter(v => s5(v, range[0], range[1]) <= 2).length / nums.length);
          get = (row) => (isNum(row[c.idx]) ? s5(toNum(row[c.idx]), range[0], range[1]) : null);
        } else if (rev) delete st.reverse;
      } else if (kind === "multi") {
        st.dist = topDist(countMap(present.flatMap(v => [...new Set(splitMulti(v))])));
      } else if (kind === "choice") {
        st.dist = topDist(countMap(present.map(String)));
      } else {
        st.kind = "text";
        st.texts = present.map(String);
      }
      stats.push(st);
      if (kind === "nps") st.mean5 = r2(1 + st.mean * 0.4);
      else if (get && st.mean !== undefined) {
        st.mean5 = r2(s5(st.mean, st.scale[0], st.scale[1]));
        if (!st.alone) scored.push({ st, get });   // cau "tinh rieng" khong gop vao diem chung / nhom
      }
    }

    // Diem tong hop moi nguoi (quy ve thang 5)
    const comp = table.rows.map(row => { const v = scored.map(s => s.get(row)).filter(x => x !== null); return v.length ? avg(v) : null; });
    const compOk = comp.filter(x => x !== null);
    const overall = scored.length ? { mean: r2(avg(compOk)), items: scored.length } : null;

    // Nhom cau hoi (tieu de dang "Ten phan [Noi dung]") + he so Cronbach alpha
    const byGroup = new Map();
    for (const s of scored) if (s.st.group) { if (!byGroup.has(s.st.group)) byGroup.set(s.st.group, []); byGroup.get(s.st.group).push(s); }
    const sections = [];
    for (const [name, items] of byGroup) {
      if (items.length < 2) continue;
      const mat = table.rows.map(row => items.map(s => s.get(row))).filter(r => r.every(x => x !== null));
      sections.push({ id: `S${sections.length + 1}`, name, items: items.length, mean: r2(avg(items.map(s => s.st.mean5))), alpha: cronbach(mat), _items: items });
    }

    // So sanh giua cac nhom nguoi tra loi
    let segments = null;
    const sc = opts.segIdx !== null && opts.segIdx !== undefined ? columns.find(c => c.idx === opts.segIdx) : null;
    if (sc) {
      const cnt = countMap(table.rows.map(r => r[sc.idx]).filter(v => v !== "").map(String));
      const names = [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k]) => k);
      if (names.length >= 2) {
        const parts = sections.length ? sections.map(s => ({ id: s.id, name: s.name, items: s._items }))
          : scored.length <= 12 ? scored.map(s => ({ id: s.st.id, name: s.st.question, items: [s] })) : [];
        const groups = names.map(g => {
          const rowsIdx = []; table.rows.forEach((r, i) => { if (String(r[sc.idx]) === g) rowsIdx.push(i); });
          const idx = rowsIdx.map(i => comp[i]).filter(x => x !== null);
          const values = {};
          for (const p of parts) {
            const per = rowsIdx.map(i => { const v = p.items.map(s => s.get(table.rows[i])).filter(x => x !== null); return v.length ? avg(v) : null; }).filter(x => x !== null);
            if (per.length) values[p.id] = r2(avg(per));
          }
          return { group: g, n: rowsIdx.length, index: idx.length ? r2(avg(idx)) : null, enough: rowsIdx.length >= MIN_GROUP, values };
        });
        segments = { idx: sc.idx, question: sc.label, min_group: MIN_GROUP, cols: parts.map(p => ({ id: p.id, name: p.name })), groups };
      }
    }
    return { n: N, stats, sections: sections.map(({ _items, ...s }) => s), overall, segments, skipped };
  }

  // ---------------------------------------- tom tat file cho "Tao khao sat tu file" ----
  const KIND_VI = { likert: "thang đo có thứ tự", numeric: "số", nps: "NPS (0-10)", choice: "chọn một", multi: "chọn nhiều", text: "câu hỏi mở (trả lời tự do)" };
  function describeCol(table, c, i) {
    const head = `Cột ${i + 1}: "${c.header.slice(0, 160)}"`;
    if (c.kind === "skip") return head + " — (thời gian / thông tin cá nhân / trống, bỏ qua)";
    const vals = table.rows.map(r => r[c.idx]).filter(v => v !== "");
    const short = (x) => String(x).slice(0, 80);
    if (c.kind === "likert" && c.likert) {
      const order = [...new Set(vals.map(String))].sort((a, b) => (c.likert.scores.get(a) ?? 1e9) - (c.likert.scores.get(b) ?? 1e9));
      return `${head} — ${KIND_VI.likert}, các mức từ thấp đến cao: ${order.slice(0, 12).map(short).join(" < ")}`;
    }
    if (c.kind === "numeric" || c.kind === "nps") {
      const nums = vals.filter(isNum).map(toNum);
      return `${head} — ${KIND_VI[c.kind]}, từ ${Math.min(...nums)} đến ${Math.max(...nums)}`;
    }
    if (c.kind === "choice" || c.kind === "multi") {
      const m = c.kind === "multi" ? countMap(vals.flatMap(v => [...new Set(splitMulti(v))])) : countMap(vals.map(String));
      const list = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([l]) => short(l));
      return `${head} — ${KIND_VI[c.kind]}, các lựa chọn xuất hiện: ${list.join(" | ")}`;
    }
    return `${head} — ${KIND_VI.text}`;
  }

  // Chuyen toan bo file thanh doan van ban gui AI. Cot thoi gian / ca nhan bi che.
  function digest(sheets, filename) {
    const parts = [`Tên file: ${filename || "(không rõ)"}`];
    for (const sh of (sheets || []).slice(0, 5)) {
      let table;
      try { table = parseTable(sh.rows); } catch {
        const lines = (sh.rows || []).slice(0, 300).map(r => (Array.isArray(r) ? r : []).map(cell).filter(x => x !== "").join(" | ")).filter(Boolean);
        if (lines.length) parts.push(`\n### Trang "${sh.name}" (văn bản)\n${lines.join("\n")}`);
        continue;
      }
      const cols = infer(table);
      parts.push(`\n### Trang "${sh.name}": ${table.rows.length} dòng dữ liệu, ${cols.length} cột. Dòng đầu là tiêu đề.`);
      cols.forEach((c, i) => parts.push(describeCol(table, c, i)));
      if (table.rows.length <= 200 && table.headers.length <= 15) {
        const mask = (r) => r.map((v, j) => (cols[j].kind === "skip" ? "" : String(v).slice(0, 150))).join(" | ");
        parts.push("Các dòng dữ liệu:", table.headers.join(" | "), ...table.rows.slice(0, 120).map(mask));
      }
    }
    return parts.join("\n").slice(0, 15000);
  }

  globalThis.FileImport = { LIMITS, MIN_GROUP, nrm, readFile, readDocument, digestText, loadSheetJS, downloadTemplate, parseTable, infer, analyze, toSurvey, segmentCandidates, digest, splitMulti };
})();