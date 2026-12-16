// Kiem tra du lieu khao sat do nguoi dung gui len (khong tin du lieu tu trinh duyet).
import { HttpError } from "./http.js";

// Danh muc linh vuc -> chu de. Du lieu that nam trong D1 (bang fields, topics); day la ban mac dinh de nap vao DB lan dau
// va de cac ham dong bo dung duoc truoc khi DB duoc doc. TOPICS/TOPIC_INFO/FIELDS duoc cap nhat tai cho (setTaxonomy).
export const SEED_FIELDS = [
  { key: "hr", code: "HR", label: "HR – Nhân sự" },
  { key: "khac", code: "GEN", label: "Khác" },
];
export const SEED_TOPICS = [
  { key: "hai_long", field: "hr", code: "SAT", label: "Mức độ hài lòng trong công việc" },
  { key: "moi_truong", field: "hr", code: "WEN", label: "Môi trường làm việc & quan hệ đồng nghiệp" },
  { key: "gan_ket", field: "hr", code: "COM", label: "Sự gắn kết với tổ chức" },
  { key: "phat_trien", field: "hr", code: "CAR", label: "Cơ hội phát triển & thăng tiến" },
  { key: "luong_thuong", field: "hr", code: "COB", label: "Lương thưởng & phúc lợi" },
  { key: "can_bang", field: "hr", code: "WLB", label: "Cân bằng công việc & cuộc sống" },
  { key: "nghi_viec", field: "hr", code: "RET", label: "Ý định nghỉ việc & khả năng giữ chân" },
  { key: "tuyen_dung", field: "hr", code: "HIR", label: "Tuyển dụng & hội nhập" },
  { key: "quan_ly", field: "hr", code: "MGT", label: "Quản lý & đội nhóm" },
  // Chu de cu (truoc khi co danh muc): giu de khao sat cu van hien dung nhan, khong cho chon cho khao sat moi
  { key: "dai_ngo", field: "hr", code: "BEN", label: "Đãi ngộ & phát triển (cũ)", active: false },
  { key: "suc_khoe", field: "hr", code: "HLT", label: "Sức khỏe & cân bằng (cũ)", active: false },
  { key: "khac", field: "khac", code: "OTH", label: "Khác" },
];
export const TOPICS = {};      // key -> ten (moi chu de, ke ca chu de da an)
export const TOPIC_INFO = {};  // key -> { field, field_label, code, label, active }
export const FIELDS = {};      // key -> { code, label, active, topics: [key] }
export function setTaxonomy(fields, topics) {
  for (const o of [TOPICS, TOPIC_INFO, FIELDS]) for (const k of Object.keys(o)) delete o[k];
  for (const f of fields) FIELDS[f.key] = { code: f.code, label: f.label, active: f.active !== 0 && f.active !== false, topics: [] };
  for (const t of topics) {
    const field = t.field_key ?? t.field;
    TOPICS[t.key] = t.label;
    TOPIC_INFO[t.key] = { field, field_label: FIELDS[field]?.label || "", code: t.code, label: t.label, active: t.active !== 0 && t.active !== false };
    FIELDS[field]?.topics.push(t.key);
  }
}
setTaxonomy(SEED_FIELDS, SEED_TOPICS);
export const isActiveTopic = (t) => !!TOPIC_INFO[t]?.active && FIELDS[TOPIC_INFO[t].field]?.active !== false;
export const activeTopics = () => Object.fromEntries(Object.entries(TOPICS).filter(([k]) => isActiveTopic(k)));
// Phan tich danh rieng cho nhan su (nguy co nghi viec, viec nen lam ngay...) chi ap dung cho linh vuc HR
export const isHrTopic = (t) => TOPIC_INFO[t]?.field === "hr";

export const QTYPES = ["single_choice", "multiple_choice", "dropdown", "scale", "rating", "nps", "open_text"];
export const CHOICE_TYPES = ["single_choice", "multiple_choice", "dropdown"];
export const NUMERIC_TYPES = ["scale", "rating", "nps"];
const LIMITS = { questions: 50, questionText: 500, options: 20, optionText: 200, title: 200, description: 2000 };

const str = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// Bo dau tieng Viet + chu thuong -> tim "cang tin" ra "Căng tin"
export const searchNorm = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/\s+/g, " ").trim();

// ---- Danh muc chuan Phong ban / Doi tuong cua KHAO SAT: luu MA, hien NHAN. Dung chung cho form luu khao sat, trinh soan,
// bo loc Dashboard tong quan (qua /api/catalog). Gia tri cu go tay duoc nhan theo ma / nhan / tung phan cua nhan
// (vd. "Nhân viên" -> EMPLOYEE, "Kinh doanh" -> SALES); khong khop thi giu nguyen (khong mat du lieu).
export const CATALOG = {
  departments: [["HR", "HR – Nhân sự"], ["SALES", "Sales – Kinh doanh"], ["PURCHASING", "Purchasing – Mua hàng"], ["PRODUCTION", "Production – Sản xuất"],
    ["QUALITY", "Quality – Chất lượng"], ["FINANCE", "Finance – Tài chính"], ["IT", "IT – Công nghệ thông tin"], ["MARKETING", "Marketing"],
    ["LOGISTICS", "Logistics – Kho vận"], ["OTHER", "Khác"]],
  audiences: [["EMPLOYEE", "Nhân viên"], ["MANAGER", "Quản lý"], ["CANDIDATE", "Ứng viên"], ["NEW_HIRE", "Nhân viên mới"],
    ["LEAVER", "Nhân viên nghỉ việc"], ["OTHER", "Khác"]],
};
const CAT_KEYS = Object.fromEntries(Object.entries(CATALOG).map(([kind, list]) => [kind,
  new Map(list.flatMap(([code, label]) => [code, label, ...label.split(" – ")].map(k => [searchNorm(k), code])))]));
// Danh muc gui cho trinh duyet: { departments: [{ code, label, keys }], ... } (keys: cac cach viet duoc nhan ra)
export const catalogJson = () => Object.fromEntries(Object.entries(CATALOG).map(([kind, list]) => [kind,
  list.map(([code, label]) => ({ code, label, keys: [...CAT_KEYS[kind]].filter(([, c]) => c === code).map(([k]) => k) }))]));
export function catCode(kind, v) {
  const t = String(v ?? "").replace(/\s+/g, " ").trim();
  return t ? CAT_KEYS[kind].get(searchNorm(t)) || t : "";
}
export const catLabel = (kind, v) => { const c = catCode(kind, v); return CATALOG[kind].find(([code]) => code === c)?.[1] || c; };

// Nhan chi so HR cua cau hoi. Cau chua gan nhan thi he thong tu nhan dang theo noi dung (xem metrics.js).
export const METRICS = {
  sat: "Hài lòng", eng: "Gắn kết", turnover: "Ý định nghỉ việc", env: "Môi trường & đồng nghiệp", career: "Phát triển & thăng tiến",
  comp: "Lương thưởng & phúc lợi", wlb: "Cân bằng công việc – cuộc sống", demo: "Phân nhóm người trả lời", none: "Không tính vào chỉ số",
};
// Cau co the dao chieu: cau cho diem (thang/sao/NPS) va cau chon 1 (dung cho y dinh nghi viec)
export const REVERSIBLE = ["scale", "rating", "nps", "single_choice", "dropdown"];

export function validateQuestions(input) {
  if (!Array.isArray(input)) throw new HttpError(400, "Danh sách câu hỏi không hợp lệ.");
  if (input.length > LIMITS.questions) throw new HttpError(400, `Tối đa ${LIMITS.questions} câu hỏi.`);
  const ids = new Set();
  return input.map((q, i) => {
    const n = i + 1;
    const type = QTYPES.includes(q?.type) ? q.type : null;
    if (!type) throw new HttpError(400, `Câu ${n}: loại câu hỏi không hợp lệ.`);
    const question = str(q.question, LIMITS.questionText);
    let id = /^q[\w-]{1,20}$/.test(q.id || "") && !ids.has(q.id) ? q.id : null;
    if (!id) { let k = n; while (ids.has(`q${k}`)) k++; id = `q${k}`; }
    ids.add(id);
    const item = { id, question, type, required: !!q.required, options: [] };
    if (CHOICE_TYPES.includes(type)) {
      const opts = [];
      for (const o of Array.isArray(q.options) ? q.options : []) {
        const t = str(o, LIMITS.optionText);
        if (t && !opts.includes(t)) opts.push(t);
      }
      item.options = opts.slice(0, LIMITS.options);
    }
    if (type === "scale") {
      const s = Array.isArray(q.scale) ? q.scale : [];
      item.scale = [str(s[0], 60) || "Rất thấp", str(s[1], 60) || "Rất cao"];
    }
    if (METRICS[q.metric]) {                       // nhan chi so do nguoi tao hoac AI gan
      item.metric = q.metric;
      item.label_by = q.label_by === "ai" ? "ai" : "owner";
      if (q.reverse && REVERSIBLE.includes(type) && q.metric !== "demo" && q.metric !== "none") item.reverse = true; // cau dao chieu (phat bieu tieu cuc)
    }
    return item;
  });
}

// ------------------------------------------- cau hoi de lo danh tinh ----
// Khao sat an danh khong nen hoi: ho ten, email, SDT, ma nhan vien, ngay sinh, CCCD, dia chi, ten quan ly... (so sanh khong dau)
// Dung chung voi trinh duyet (public/assets/app.js: IDENTITY_RULES) -> sua o day thi sua ca o do.
export const IDENTITY_RULES = [
  [/\b(ho va ten|ho ten|ten day du|ten cua ban|ban ten (la )?gi|ten (anh|chi|em) la|full ?name|your name)\b/, "họ tên"],
  [/\b(e-?mail|gmail|dia chi thu)\b/, "email"],
  [/\b(so dien thoai|dien thoai|sdt|so dt|zalo|phone)\b/, "số điện thoại"],
  [/\b(ma nhan vien|ma so nhan vien|ma nv|msnv|employee id|ma the)\b/, "mã nhân viên"],
  [/\b(ngay sinh|nam sinh|sinh ngay|sinh nhat|date of birth)\b/, "ngày sinh"],
  [/\b(cccd|cmnd|can cuoc|chung minh nhan dan|ho chieu|so bao hiem|ma so thue)\b/, "giấy tờ tùy thân"],
  [/\b(dia chi nha|noi o|dia chi thuong tru|dia chi tam tru)\b/, "địa chỉ nhà"],
  [/\b(ten (quan ly|truong phong|truong nhom|sep|cap tren|leader)|quan ly (cua ban|truc tiep) la ai)\b/, "tên quản lý (dễ suy ra nhóm rất nhỏ)"],
  [/\b(chuc danh|chuc vu) (cu the|chinh xac|cua ban la gi)\b/, "chức danh cụ thể"],
];
const nrmQ = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/\s+/g, " ");
export function identityRisks(questions) {
  const out = [];
  (questions || []).forEach((q, i) => {
    const t = nrmQ(q.question);
    const hit = IDENTITY_RULES.find(([re]) => re.test(t));
    if (hit) out.push({ index: i, id: q.id, question: q.question, reason: hit[1] });
  });
  return out;
}

// Kiem tra chat hon khi dang khao sat
export function assertPublishable(s) {
  if (!s.title.trim()) throw new HttpError(400, "Khảo sát cần có tiêu đề trước khi đăng.");
  if (!s.questions.length) throw new HttpError(400, "Khảo sát cần ít nhất 1 câu hỏi.");
  s.questions.forEach((q, i) => {
    if (!q.question) throw new HttpError(400, `Câu ${i + 1} chưa có nội dung.`);
    if (CHOICE_TYPES.includes(q.type) && q.options.length < 2) throw new HttpError(400, `Câu ${i + 1} cần ít nhất 2 đáp án.`);
  });
}

// "YYYY-MM-DD" (gio Viet Nam) -> giay Unix; rong -> null
export function dayToTs(v, label = "Ngày") {
  if (v === null || v === undefined || v === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new HttpError(400, `${label} không hợp lệ.`);
  const t = Date.parse(`${v}T00:00:00+07:00`);
  if (!Number.isFinite(t)) throw new HttpError(400, `${label} không hợp lệ.`);
  return Math.floor(t / 1000);
}

export function validateMeta(b) {
  const out = {};
  if ("title" in b) out.title = str(b.title, LIMITS.title);
  if ("description" in b) out.description = String(b.description ?? "").trim().slice(0, LIMITS.description);
  if ("topic" in b) out.topic = TOPICS[b.topic] ? b.topic : "khac"; // chu de da an van hop le (giu khao sat cu); chon chu de moi chi liet ke chu de dang dung
  if ("visibility" in b) out.visibility = b.visibility === "link" ? "link" : "public";
  if ("anonymous" in b) out.anonymous = b.anonymous ? 1 : 0;
  if ("require_login" in b) out.require_login = b.require_login ? 1 : 0;
  if ("purpose" in b) out.purpose = str(b.purpose, 1000);
  if ("decision" in b) out.decision = str(b.decision, 500);
  if ("audience" in b) out.audience = catCode("audiences", str(b.audience, 200));       // luu ma chuan (gia tri la giu nguyen)
  if ("department" in b) out.department = catCode("departments", str(b.department, 100));
  if ("starts_at" in b) out.starts_at = dayToTs(b.starts_at, "Ngày bắt đầu");
  if ("invited" in b) {
    const n = b.invited === null || b.invited === "" ? null : Number(b.invited);
    if (n !== null && (!Number.isInteger(n) || n < 1 || n > 1000000)) throw new HttpError(400, "Số người được mời phải là số nguyên từ 1 đến 1.000.000.");
    out.invited = n;
  }
  if ("questions" in b) out.questions = validateQuestions(b.questions);
  return out;
}

// Cau tra loi: loc theo cau hoi, kiem tra cau bat buoc
export function cleanAnswers(questions, raw) {
  const answers = {}, missing = [];
  questions.forEach((q, i) => {
    const v = raw?.[q.id];
    if (q.type === "single_choice" || q.type === "dropdown") {
      if (q.options.includes(v)) answers[q.id] = v;
    } else if (q.type === "multiple_choice") {
      if (Array.isArray(v)) {
        const picked = q.options.filter(o => v.includes(o));
        if (picked.length) answers[q.id] = picked;
      }
    } else if (q.type === "scale" || q.type === "rating") {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 1 && n <= 5) answers[q.id] = n;
    } else if (q.type === "nps") {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 0 && n <= 10 && v !== "" && v !== null) answers[q.id] = n;
    } else {
      const t = String(v ?? "").trim();
      if (t) answers[q.id] = t.slice(0, 2000);
    }
    if (q.required && !(q.id in answers)) missing.push(i + 1);
  });
  if (missing.length) throw new HttpError(400, `Vui lòng trả lời các câu bắt buộc: ${missing.join(", ")}.`);
  if (!Object.keys(answers).length) throw new HttpError(400, "Bạn chưa trả lời câu nào.");
  return answers;
}