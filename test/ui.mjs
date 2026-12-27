// Kiem thu giao dien bang jsdom: mo tung trang, bam nut / dien form nhu nguoi dung that.
// API duoc noi thang vao router (src/app.js) voi D1 gia lap va Groq gia lap. Chay: node test/ui.mjs
import jsdom from "jsdom";
const { JSDOM, VirtualConsole, requestInterceptor } = jsdom;
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { handle } from "../src/app.js";
import { hashPassword } from "../src/auth.js";

const BASE = "https://khaosat.test";
const PUBLIC = new URL("../public/", import.meta.url);

// ---------------------------------------------------------- D1 + Groq gia lap ----
class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...p) { return new Stmt(this.db, this.sql, p.map(v => (v === undefined ? null : v))); }
  async first(col) { const r = this.db.prepare(this.sql).get(...this.params); return r ? (col ? r[col] : { ...r }) : null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.params).map(r => ({ ...r })) }; }
  async run() { const i = this.db.prepare(this.sql).run(...this.params); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; }
}
class D1 {
  constructor() { this.db = new DatabaseSync(":memory:"); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) { this.db.exec("BEGIN"); try { for (const s of stmts) await s.run(); this.db.exec("COMMIT"); } catch (e) { this.db.exec("ROLLBACK"); throw e; } }
}
const MOCK = "https://mock.groq.test/openai/v1";
const env = { MAIL_OUTBOX: [], DB: new D1(), APP_SECRET: "x", GROQ_API_KEY: "gsk_test", GROQ_URL: MOCK,
  GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "sec" };
const googleProfiles = {};
const nodeFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (String(url) === "https://oauth2.googleapis.com/token") {
    const p = googleProfiles[new URLSearchParams(init.body).get("code")];
    const jwt = ["e30", Buffer.from(JSON.stringify({ iss: "accounts.google.com", aud: "cid", exp: Date.now() / 1000 + 600, email_verified: true, ...p })).toString("base64url"), "s"].join(".");
    return Response.json({ id_token: jwt });
  }
  if (!String(url).startsWith(MOCK)) return nodeFetch(url, init);
  if (String(url).endsWith("/models")) return Response.json({ data: [{ id: "openai/gpt-oss-120b" }] });
  const body = JSON.parse(init.body), p = body.response_format.json_schema.schema.properties, prompt = body.messages[1].content;
  const codes = [...prompt.matchAll(/\[(T\d+)\]/g)].map(m => m[1]);
  const out = p.items ? { items: [...prompt.matchAll(/^\[(\d+)\] \([^)]*\) (.*)$/gm)].map(([, id, t]) => ({ id: +id, sat: /tệ/.test(t) ? "khong_hai_long" : "hai_long", topic: "quan_ly",
      issue: "Vấn đề theo nội dung thư", cause: "Chưa đủ thông tin từ nội dung góp ý để xác định.",
      impact: "Chưa đủ thông tin từ nội dung góp ý để xác định.", impact_level: "khong_ro",
      recommendation: "Xác minh trực tiếp phản ánh với bộ phận liên quan.", evidence: t.slice(0, 70) })) }
    : p.overview ? { overview: "Tình hình góp ý kiểm thử.", issues: [{ text: "Quản lý chưa lắng nghe", severity: "cao", evidence: [codes[0]] }], positives: [],
        retention_risk: { level: "trung_binh", reason: "Có thư bức xúc", evidence: [codes[0]] }, quick_actions: [{ text: "Họp với trưởng phòng", evidence: [] }],
        departments: [{ name: "Phòng Kỹ thuật", main_issue: "Quản lý" }], focus: { name: "Phòng Kỹ thuật", reason: "Chỉ số thấp nhất" }, limitations: "Ít thư." }
    : p.questions ? { title: "Khảo sát căng tin (AI)", description: "Mô tả do AI viết", topic: "gan_ket", questions: [
      { question: "Bạn học năm mấy?", type: "single_choice", options: ["Năm 1", "Năm 2"], scale_min_label: "", scale_max_label: "" },
      { question: "Chấm điểm chất lượng", type: "rating", options: [], scale_min_label: "", scale_max_label: "" }] }
    : p.themes ? { themes: [{ name: "Giá cả", description: "Giá cao", sentiment: "tieu_cuc", ids: [0] }] }
    : p.assign ? { assign: [...prompt.matchAll(/^\[(\d+)\] /gm)].map(([, i]) => ({ i: +i, crit: p.assign.items.properties.crit.enum[0] })) }
    : { retention_risk: { level: "trung_binh", reason: "Một số người chưa chắc gắn bó", evidence: ["q1"] }, quick_actions: [],
        summary: "Tóm tắt kiểm thử.", limitations: "", highlights: [{ text: "Giá cao", evidence: ["C1"] }], issues: [], positives: [], notable: [], recommendations: [] };
  return Response.json({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { total_tokens: 500 } });
};

// --------------------------------------------------------------- trinh duyet ----
// Script/CSS cua trang doc tu thu muc public; thu vien QR (cdnjs) thay bang ban gia
const resources = { interceptors: [requestInterceptor((request) => {
  const js = { headers: { "Content-Type": "application/javascript" } };
  if (request.url.startsWith(BASE)) {
    const path = new URL(request.url).pathname;
    return new Response(readFileSync(new URL("." + path, PUBLIC)), path.endsWith(".css") ? { headers: { "Content-Type": "text/css" } } : js);
  }
  if (request.url.includes("qrcode")) return new Response("window.qrcode=()=>({addData(){},make(){},getModuleCount:()=>21,isDark:()=>false});", js);
  return new Response("", { status: 404 });
})] };

class Browser {
  constructor(ip) { this.ip = ip; this.jar = {}; this.errors = []; }
  async request(url, init = {}) {
    const headers = new Headers(init.headers || {});
    headers.set("cf-connecting-ip", this.ip);
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.set("cookie", cookie);
    const res = await handle(new Request(new URL(url, BASE), { ...init, headers }), env);
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(";"); const i = kv.indexOf("=");
      if (/Max-Age=0/.test(c)) delete this.jar[kv.slice(0, i)]; else this.jar[kv.slice(0, i)] = kv.slice(i + 1);
    }
    return res;
  }
  // Mo mot trang (file .html tuong ung voi duong dan, giong Cloudflare Pages)
  async open(path) {
    const u = new URL(path, BASE);
    let file = u.pathname === "/" ? "index" : u.pathname.slice(1);
    if (file.startsWith("s/")) file = "answer";
    const html = readFileSync(new URL(`${file}.html`, PUBLIC), "utf8");
    const vc = new VirtualConsole();
    vc.on("jsdomError", (e) => { if (!/navigation|showModal|getContext|Could not load link/i.test(e.message)) this.errors.push(`${path}: ${e.message}`); });
    vc.on("error", (e) => this.errors.push(`${path}: ${e}`));
    this.navigatedTo = null;
    const dom = new JSDOM(html, { url: u.href, runScripts: "dangerously", resources, virtualConsole: vc, pretendToBeVisual: true,
      beforeParse: (w) => {
        w.fetch = (url, init) => this.request(url, init);
        w.confirm = () => true; w.alert = (m) => { this.lastAlert = m; };
        w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
        w.HTMLDialogElement.prototype.close = function () { this.open = false; };
        w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
        w.HTMLCanvasElement.prototype.getContext = () => ({ fillRect() {} });
        w.HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,";
        w.HTMLElement.prototype.animate = () => {};
      } });
    this.dom = dom; this.w = dom.window; this.d = dom.window.document;
    await new Promise(r => dom.window.addEventListener("load", r));
    await this.waitFor(() => this.d.documentElement.dataset.ready, `khởi tạo trang ${path}`);
    await new Promise(r => setTimeout(r, 20)); // cho script cua trang gan xong cac xu ly su kien
    return this;
  }
  $(sel) { return this.d.querySelector(sel); }
  text(sel) { return this.$(sel)?.textContent.replace(/\s+/g, " ").trim() || ""; }
  type(sel, value) { const el = this.$(sel); assert.ok(el, `không thấy ${sel}`); el.value = value; el.dispatchEvent(new this.w.Event("input", { bubbles: true })); el.dispatchEvent(new this.w.Event("change", { bubbles: true })); }
  click(sel) { const el = typeof sel === "string" ? this.$(sel) : sel; assert.ok(el, `không thấy ${sel}`); el.click(); }
  submit(sel) { this.$(sel).dispatchEvent(new this.w.Event("submit", { bubbles: true, cancelable: true })); }
  async waitFor(fn, msg, ms = 5000) {
    const t = Date.now();
    for (;;) { try { const v = fn(); if (v) return v; } catch { /* thu lai */ } if (Date.now() - t > ms) throw new Error(`Hết thời gian chờ: ${msg}` + (this.errors.length ? `\nLỗi trên trang: ${this.errors.join(" | ")}` : "")); await new Promise(r => setTimeout(r, 30)); }
  }
}

const ok = (m) => console.log("  ✓", m);
// Dang nhap Google: trinh duyet bam nut -> Google (gia lap) -> callback cua server
let gcode = 0;
async function googleLogin(b, profile, next = "/dashboard") {
  const start = await b.request(`/api/auth/google/start?next=${encodeURIComponent(next)}`);
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const code = `c${++gcode}`; googleProfiles[code] = profile;
  return (await b.request(`/api/auth/google/callback?code=${code}&state=${state}`)).headers.get("location");
}
const db = (sql, ...p) => env.DB.db.prepare(sql).get(...p);

// ----------------------------------------------------------------- kich ban ----
console.log("== Kiểm thử giao diện (jsdom)");
const alice = new Browser("10.0.0.1"), bob = new Browser("10.0.0.2"), admin = new Browser("10.0.0.3"), guest = new Browser("10.0.0.4");

// Dang ky qua giao dien
await alice.open("/register?next=/dashboard");
alice.type("#name", "Alice Nguyễn"); alice.type("#email", "alice@test.vn"); alice.type("#password", "matkhau123"); alice.type("#password2", "matkhau123");
assert.ok(alice.$("#btnGoogle")?.href.includes("/api/auth/google/start?next=%2Fdashboard"), "nút Đăng ký bằng Google");
alice.submit("#form");
await alice.waitFor(() => alice.text("#err").includes("Điều khoản"), "phải đồng ý điều khoản");
alice.$("#terms").checked = true;
alice.submit("#form");
// Dang ky xong: chua dang nhap, hien khung "kiem tra hop thu"; mo link trong email -> bam "Xac minh" -> dang nhap
await alice.waitFor(() => db("SELECT 1 FROM users WHERE email = 'alice@test.vn'") && alice.text("#sent").includes("Kiểm tra hộp thư"), "đăng ký Alice → kiểm tra email");
assert.ok(!alice.jar.ks_sess, "chưa đăng nhập trước khi xác minh");
assert.ok(alice.$("#sent #btnResend"), "nút gửi lại email xác minh");
const linkOf = (to, kind) => { const m = [...env.MAIL_OUTBOX].reverse().find(x => x.to === to && x.text.includes(`/${kind}?token=`)); return new URL(m.text.match(/https?:\/\/\S+/)[0]); };
// dang nhap khi chua xac minh: bao loi + nut gui lai
await alice.open("/login");
alice.type("#email", "alice@test.vn"); alice.type("#password", "matkhau123"); alice.submit("#form");
await alice.waitFor(() => alice.text("#verifyBox").includes("Kiểm tra hộp thư"), "đăng nhập khi chưa xác minh → gửi lại email");
assert.ok(alice.$("#form .forgot a[href^='/forgot']"), "link quên mật khẩu");
assert.ok(alice.$("#form .pw-eye"), "nút hiện/ẩn mật khẩu");
alice.click("#form .pw-eye"); assert.equal(alice.$("#password").type, "text", "bấm 👁 → hiện mật khẩu");
alice.click("#form .pw-eye"); assert.equal(alice.$("#password").type, "password", "bấm lần nữa → ẩn");
const vl = linkOf("alice@test.vn", "verify");
await alice.open(vl.pathname + vl.search);
await alice.waitFor(() => alice.$("#btn"), "trang xác minh");
alice.click("#btn");
await alice.waitFor(() => alice.jar.ks_sess, "xác minh → đăng nhập");
await bob.request("/api/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Bob Trần", email: "bob@test.vn", password: "matkhau123", accept_terms: true }) });
await bob.request("/api/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: linkOf("bob@test.vn", "verify").searchParams.get("token") }) });
// Tai khoan admin tao thang trong CSDL; dang nhap qua form bang ten dang nhap (phan biet hoa thuong)
env.DB.db.prepare("INSERT INTO users (email, name, pass_hash, username, role, terms_at, created) VALUES (?, ?, ?, ?, 'admin', 1, 1)")
  .run("@Admin_account", "Quản trị viên", await hashPassword("Mat-khau-admin-1"), "Admin_account");
await admin.open("/login?next=/admin");
admin.type("#email", "admin_account"); admin.type("#password", "Mat-khau-admin-1"); admin.submit("#form");
await admin.waitFor(() => admin.text("#err").includes("không đúng"), "sai hoa thường → báo lỗi");
admin.type("#email", "Admin_account"); admin.submit("#form");
await admin.waitFor(() => admin.jar.ks_sess, "admin đăng nhập bằng tên đăng nhập");
await guest.open("/register");
guest.type("#name", "Khách"); guest.type("#email", "guest@test.vn"); guest.type("#password", "matkhau123"); guest.type("#password2", "khac123456");
guest.submit("#form");
await guest.waitFor(() => guest.text("#err").includes("không khớp"), "báo mật khẩu không khớp");
guest.jar = {};
ok("đăng ký qua form (bắt buộc đồng ý điều khoản, báo lỗi khi 2 mật khẩu không khớp); admin đăng nhập bằng tên đăng nhập (phân biệt hoa thường)");

// Dang nhap Google lan dau -> man hinh dong y dieu khoan
const dung = new Browser("10.0.0.5");
await dung.open("/login?next=/create&error=cancelled");
assert.match(dung.text("#err"), /hủy đăng nhập/); assert.ok(dung.$("#btnGoogle").href.includes("next=%2Fcreate"));
assert.equal(await googleLogin(dung, { sub: "g-dung", email: "dung@gmail.com", name: "Dũng Võ", picture: "https://lh3.googleusercontent.com/a/d" }, "/create"),
  `/welcome?next=${encodeURIComponent("/create")}`);
await dung.open("/welcome?next=/create");
await dung.waitFor(() => dung.text("#hello").includes("Dũng Võ"), "màn hình chào mừng");
assert.ok(dung.$("#avt img")?.src.includes("googleusercontent"), "ảnh đại diện Google"); assert.equal(dung.$("#btn").disabled, true);
dung.click("#c1"); assert.equal(dung.$("#btn").disabled, false);
dung.click("#btn");
await dung.waitFor(() => db("SELECT terms_at FROM users WHERE email = 'dung@gmail.com'").terms_at, "lưu đồng ý điều khoản");
await dung.open("/terms"); assert.match(dung.text("h1"), /Điều khoản/);
await dung.open("/privacy"); assert.match(dung.text("main"), /openid, email, profile/);
ok("Google: nút đăng nhập, báo lỗi, tài khoản mới → đồng ý điều khoản (ảnh đại diện Google); trang Điều khoản, Quyền riêng tư");

// Dashboard trong -> trang tao khao sat (3 cach)
await alice.open("/dashboard");
await alice.waitFor(() => !alice.$("#empty").classList.contains("hidden"), "dashboard trống");
assert.match(alice.text(".ab"), /Alice Nguyễn/);
assert.ok(!alice.text(".ab").includes("Quản trị"), "người thường không thấy menu Quản trị");
assert.ok(alice.$(".sd .si2.on")?.textContent.includes("Khảo sát của tôi"), "thanh bên");
await alice.open("/create?mode=tpl");
assert.ok(alice.d.body.classList.contains("create-page"), "trang thư viện mẫu có vùng style riêng");
await alice.waitFor(() => alice.d.querySelectorAll("#tplList .mcard").length === 30, "30 mẫu nhân sự");
alice.type("#tq", "exit survey");
await alice.waitFor(() => alice.d.querySelectorAll("#tplList .mcard").length === 1, "tìm mẫu không dấu");
alice.click('#tplList [data-a="preview"]');
assert.equal(alice.$("#tplDialog").open, true); assert.ok(alice.d.querySelectorAll("#dQuestions .pvq").length >= 6, "xem trước câu hỏi");
alice.click("#dUse");
await alice.waitFor(() => db("SELECT COUNT(*) AS n FROM surveys").n === 1, "tạo từ mẫu");
let row = db("SELECT * FROM surveys");
assert.equal(row.title, "Khảo sát nghỉ việc (exit survey)"); assert.equal(row.anonymous, 1); assert.equal(row.topic, "nghi_viec");
await alice.open("/create");
alice.type("#idea", "Vì sao nhân viên mới hay nghỉ");
alice.click("#btnIdea");
await alice.waitFor(() => db("SELECT COUNT(*) AS n FROM surveys").n === 2, "tạo bằng AI");
row = db("SELECT * FROM surveys ORDER BY created DESC, rowid DESC");
assert.equal(row.title, "Khảo sát căng tin (AI)"); assert.equal(JSON.parse(row.questions).length, 2); assert.equal(row.purpose, "Vì sao nhân viên mới hay nghỉ");
await alice.open("/create");
alice.click("#mScratch");
await alice.waitFor(() => db("SELECT COUNT(*) AS n FROM surveys").n === 3, "tạo từ đầu");
const sid = db("SELECT id FROM surveys WHERE questions = '[]'").id;
ok("tạo khảo sát: thư viện 30 mẫu (tìm, xem trước, dùng mẫu), từ ý tưởng bằng AI, từ đầu; thanh bên");

// Trinh soan: AI goi y + sua cau hoi + tu dong luu + dang
await alice.open(`/edit?id=${sid}`);
await alice.waitFor(() => alice.$("#topic option"), "trình soạn tải xong");
assert.equal(alice.text(".st4 .on"), "1. Thiết kế"); assert.ok(alice.$(".st4 span"), "chưa đăng: bước Kết quả bị khóa");
alice.type("#purpose", "Đánh giá căng tin trường");
alice.click("#btnSuggest");
await alice.waitFor(() => !alice.$("#sugBox").classList.contains("hidden"), "hiện gợi ý AI");
assert.equal(alice.d.querySelectorAll("#sugList .sug-item").length, 2);
alice.click("#sugAppend");
await alice.waitFor(() => alice.d.querySelectorAll(".qedit").length === 2, "thêm 2 câu gợi ý");
assert.equal(alice.$("#title").value, "Khảo sát căng tin (AI)", "điền sẵn tiêu đề gợi ý khi đang trống");
alice.$("#newType").value = "open_text"; alice.click("#btnAdd");
alice.type('.qedit[data-i="2"] textarea[data-f="question"]', "Bạn muốn cải thiện gì?");
alice.click('.qedit[data-i="0"] [data-a="opt-add"]');
alice.type('.qedit[data-i="0"] [data-opt="2"]', "Năm 3");
const req = alice.$('.qedit[data-i="0"] [data-f="required"]'); req.checked = true; req.dispatchEvent(new alice.w.Event("change", { bubbles: true }));
alice.click('.qedit[data-i="2"] [data-a="up"]');
alice.type("#visibility", "public");
alice.type("#topic", "gan_ket");
await alice.waitFor(() => alice.text("#saveState").startsWith("Đã lưu lúc"), "tự động lưu", 6000);
assert.equal(alice.text(".sbt b"), "Khảo sát căng tin (AI)", "thanh khảo sát cập nhật tiêu đề");
let saved = JSON.parse(db("SELECT questions FROM surveys WHERE id = ?", sid).questions);
assert.deepEqual(saved.map(q => q.type), ["single_choice", "open_text", "rating"], "đổi thứ tự câu hỏi");
assert.deepEqual(saved[0].options, ["Năm 1", "Năm 2", "Năm 3"]); assert.equal(saved[0].required, true);
alice.click("#btnPublish");
await alice.waitFor(() => db("SELECT status FROM surveys WHERE id = ?", sid).status === "published", "đăng khảo sát");
ok("trình soạn: thanh bước, AI gợi ý → chọn câu → thêm/sửa đáp án, bắt buộc, đổi thứ tự → tự lưu → đăng");

// Chia se
await alice.open(`/share?id=${sid}&published=1`);
await alice.waitFor(() => !alice.$("#liveBox").classList.contains("hidden"), "trang chia sẻ");
assert.ok(alice.$("#link").value.endsWith(`/s/${sid}`)); assert.equal(alice.text(".st4 .on"), "2. Chia sẻ");
assert.ok(!alice.$("#pubNote").classList.contains("hidden")); assert.ok(alice.$("#qrDownload").href.startsWith("data:image/png"), "mã QR");
alice.$("#dlInput").value = alice.w.eval("toLocalInput(Date.now() / 1000 + 3 * 86400 + 120)");
alice.click("#btnDl");
await alice.waitFor(() => db("SELECT closes_at FROM surveys WHERE id = ?", sid).closes_at > Date.now() / 1000 + 2 * 86400, "đặt hạn chót");
await alice.waitFor(() => alice.text("#dlState").includes("còn 3 ngày"), "hiện thời gian còn lại");
ok("chia sẻ: link, mã QR tải về được, thông báo vừa đăng, đặt hạn chót tự đóng");

// Gui link khao sat qua email (trang chia se)
assert.ok(!alice.$("#emailInviteCard").classList.contains("hidden"), "khung gửi email hiện với chủ khảo sát đang mở");
const outBefore = env.MAIL_OUTBOX.length;
alice.type("#inviteEmails", "sai-dinh-dang");
alice.click("#btnSendInvite");
await alice.waitFor(() => alice.text("#inviteErr").includes("không hợp lệ"), "báo email sai định dạng");
assert.equal(env.MAIL_OUTBOX.length, outBefore, "email sai định dạng: không gửi gì");
alice.type("#inviteEmails", "Ngoc@Corp.vn; nam.rs@corp.vn\nngoc@corp.vn");
assert.match(alice.text("#inviteCount"), /^2 /, "đếm email duy nhất (không phân biệt hoa thường)");
alice.click("#btnSendInvite");
await alice.waitFor(() => alice.text("#inviteResult").includes("2/2"), "gửi thành công 2/2 email");
assert.deepEqual(env.MAIL_OUTBOX.slice(outBefore).map(m => m.to).sort(), ["nam.rs@corp.vn", "ngoc@corp.vn"], "mỗi người nhận đúng một email");
assert.ok(env.MAIL_OUTBOX.slice(outBefore).every(m => m.text.includes(`/s/${sid}`)), "link khảo sát đúng");
assert.equal(alice.$("#inviteEmails").value, "", "gửi hết thành công thì xóa ô nhập");
ok("chia sẻ qua email: kiểm tra định dạng, loại trùng, xác nhận danh sách, gửi đúng link, báo kết quả");

// Trang chu: thu vien mau (mac dinh moi chu de 1 mau; go tu khoa thi loc, khong can go dau)
await guest.open("/");
await guest.waitFor(() => guest.d.querySelectorAll("#tplList .mcard").length >= 5, "trang chủ hiện mẫu khảo sát");
const noAcc = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").toLowerCase();
guest.type("#q", "luong"); guest.submit("#searchForm");
await guest.waitFor(() => { const c = [...guest.d.querySelectorAll("#tplList .mcard")]; return c.length >= 1 && c.every(x => noAcc(x.textContent).includes("luong")); }, "tìm mẫu không dấu");
guest.type("#q", "zzzkhongco"); guest.submit("#searchForm");
await guest.waitFor(() => !guest.$("#tplEmpty").classList.contains("hidden"), "không có mẫu phù hợp → báo rỗng");
// Thu vien 30 mau: tim theo ma / ten tieng Anh, loc theo chu de co dem so mau
guest.type("#q", "HR-SAT-001"); guest.submit("#searchForm");
await guest.waitFor(() => { const c = [...guest.d.querySelectorAll("#tplList .mcard")]; return c.length >= 1 && c.every(x => x.textContent.includes("HR-SAT")); }, "gõ mã HR-SAT-001 → các mẫu thuộc HR-SAT");
guest.type("#q", "turnover intention"); guest.submit("#searchForm");
await guest.waitFor(() => { const c = [...guest.d.querySelectorAll("#tplList .mcard")]; return c.length >= 1 && c.every(x => x.textContent.includes("HR-RET")); }, "tìm theo tên tiếng Anh");
guest.type("#q", ""); guest.submit("#searchForm");
await guest.waitFor(() => { const n = guest.d.querySelectorAll("#tplList .mcard").length; return n >= 5 && n < 30; }, "mặc định hiện một số mẫu đại diện");
assert.equal(+guest.text("#tplCount"), 30, "tổng số mẫu hiện có: 30");
assert.equal(guest.$("#tplTopics"), null, "trang chủ không hiển thị công cụ lọc thư viện mẫu");
assert.equal(guest.$(".hero2 #searchForm"), null, "thanh tìm kiếm không còn ở hero");
assert.ok(guest.$(".home-library .secH").compareDocumentPosition(guest.$("#searchForm")) & 4, "thanh tìm kiếm nằm ngay dưới tiêu đề thư viện mẫu");
assert.equal(guest.d.querySelectorAll(".solution-grid .solution-card").length, 4, "trang chủ có đủ bốn giải pháp nhân sự");
assert.ok(!/Khám phá thêm/.test(guest.$(".home-solutions").textContent), "bốn thẻ giải pháp không còn liên kết Khám phá thêm");
assert.equal(guest.d.querySelectorAll(".ai-feature-grid .ai-feature-card").length, 3, "trang chủ có đủ ba thẻ tính năng AI");
assert.ok(guest.$(".home-trust").textContent.includes("Cam kết dùng AI có trách nhiệm"), "giữ cam kết AI có trách nhiệm");
assert.ok(guest.$(".home-footer").textContent.includes("Sản phẩm") && guest.$(".home-footer").textContent.includes("Tài khoản") && guest.$(".home-footer").textContent.includes("Pháp lý"), "giữ các nhóm liên kết cuối trang chủ");
const homepageCss = readFileSync(new URL("../public/assets/app.css", import.meta.url), "utf8");
assert.match(homepageCss, /\.home-page \.brand-wordmark \{ color: #075ca4; \}/, "wordmark cùng màu xanh với tab đang chọn");
assert.match(homepageCss, /\.create-page #pTpl \.mcard \.row > button\[data-a="use"\][^{]*\{\s*background: #0872b9/s, "nút dùng mẫu ở thư viện trong có màu xanh");
assert.match(homepageCss, /\.home-page \.home-template-card p \{ font-size: .84rem;/, "chữ mô tả mẫu trang chủ tăng kích thước");
assert.match(homepageCss, /\.home-footer \.fc \{[\s\S]*?background: #e5f3fc;/, "dải footer xanh da trời nhạt phủ toàn chiều ngang");
assert.match(homepageCss, /\.home-footer \.fc b \{ color: #075ca4;/, "tiêu đề nhóm footer xanh da trời đậm");
ok("trang chủ: mẫu đại diện không có bộ lọc, tìm kiếm đặt tại thư viện mẫu; màu sắc, kiểu chữ và footer theo tinh chỉnh mới");

// Khao sat moi mac dinh bat buoc dang nhap: khach thay loi moi dang nhap / dang ky
await guest.open(`/s/${sid}`);
await guest.waitFor(() => !guest.$("#message").classList.contains("hidden"), "khách thấy yêu cầu đăng nhập");
assert.match(guest.text("#message"), /yêu cầu đăng nhập/);
assert.ok(guest.$('#msgActions a[href^="/login?next="]') && guest.$('#msgActions a[href^="/register?next="]'), "nút đăng nhập / đăng ký");
// Nguoi tao tat "bat buoc dang nhap" -> khach mo link thay luon bang cau hoi
env.DB.db.prepare("UPDATE surveys SET require_login = 0 WHERE id = ?").run(sid);
await guest.open(`/s/${sid}`);
await guest.waitFor(() => !guest.$("#surveyView").classList.contains("hidden"), "khách thấy bảng câu hỏi");
assert.ok(guest.$("#message").classList.contains("hidden"), "không chặn đăng nhập");
ok("khách mở link: mặc định phải đăng nhập; người tạo tắt yêu cầu thì khách trả lời luôn");

// Bob tra loi
await bob.open(`/s/${sid}`);
await bob.waitFor(() => !bob.$("#surveyView").classList.contains("hidden"), "hiện bảng câu hỏi");
assert.match(bob.text("#privacy"), /sẽ thấy họ tên và email/);
assert.match(bob.text("#deadline"), /Hạn chót.*còn 3 ngày/, "người trả lời thấy hạn chót");
bob.click("#btnSubmit");
await bob.waitFor(() => bob.text("#err").includes("bắt buộc"), "báo thiếu câu bắt buộc");
bob.click('#questions .q:first-child input[value="Năm 2"]');
bob.type('textarea[name]', "Giá đắt quá");
bob.click(bob.d.querySelector('.stars label[title="4 sao"]'));
bob.click("#btnSubmit");
await bob.waitFor(() => bob.text("#msgTitle") === "Cảm ơn bạn!", "gửi thành công");
const ansRow = db("SELECT answers, duration FROM responses");
const ans = JSON.parse(ansRow.answers);
assert.equal(ans[saved[0].id], "Năm 2"); assert.equal(Object.values(ans).includes(4), true, "chấm 4 sao");
assert.ok(ansRow.duration === null || ansRow.duration >= 0, "ghi thời gian làm bài");
await bob.open(`/s/${sid}`);
await bob.waitFor(() => bob.text("#msgTitle").includes("đã trả lời"), "mở lại → đã trả lời");
await bob.open("/answered");
await bob.waitFor(() => bob.d.querySelectorAll("#list tr").length === 1, "trang đã trả lời");
ok("trả lời: thông báo quyền riêng tư, báo câu bắt buộc, chọn sao, gửi; mở lại thấy 'đã trả lời'");

// Nguoi tao mo link cua minh
await alice.open(`/s/${sid}`);
await alice.waitFor(() => alice.text("#previewNote").includes("người tạo"), "người tạo không tự trả lời");
ok("người tạo mở link: chỉ xem giao diện, không có nút gửi");

// Ket qua + phan tich AI
await alice.open(`/results?id=${sid}`);
await alice.waitFor(() => alice.text("#kpis").includes("1"), "KPI tổng câu trả lời");
assert.equal(alice.text(".st4 .on"), "3. Kết quả");
assert.ok(alice.d.querySelectorAll("#stats .qc .hr").length > 0, "biểu đồ thanh ngang");
const ct = alice.$("#stats select[data-ct]"); ct.value = "v"; ct.dispatchEvent(new alice.w.Event("change", { bubbles: true }));
await alice.waitFor(() => alice.$("#stats .vch"), "đổi sang cột dọc");
alice.click('.stab button[data-tab="ind"]');
await alice.waitFor(() => alice.text("#indTable").includes("Bob Trần"), "bảng phản hồi cá nhân");
const rq = saved.find(q => q.type === "rating");
assert.ok(rq && !/\d\s*sao\b/.test(alice.text("#indTable")), "bảng phản hồi cá nhân: câu đánh giá chỉ hiện số, không có chữ sao");
alice.click("#indTable tr[data-i]");
assert.ok(!alice.$("#drawer").classList.contains("hidden") && alice.text("#drawer").includes("Giá đắt quá"), "ngăn kéo câu trả lời đầy đủ");
alice.click('#drawer [data-a="close"]');
alice.click('#view button[data-v="one"]');
assert.ok(!alice.$("#indOne").classList.contains("hidden") && alice.text("#indOne").includes("1 / 1"), "xem từng người");
assert.ok(!/\d\s*sao\b/.test(alice.text("#indOne")), "xem từng người: không có chữ sao");
alice.click('.stab button[data-tab="sum"]');
alice.$("#fq").value = saved[0].id; alice.$("#fq").dispatchEvent(new alice.w.Event("change"));
await alice.waitFor(() => alice.$("#fv option"), "chọn giá trị lọc");
alice.$("#fv").value = "Năm 1"; alice.$("#fv").dispatchEvent(new alice.w.Event("change"));
await alice.waitFor(() => alice.text("#stats").includes("Không có câu trả lời nào khớp"), "lọc Năm 1 → 0");
alice.$("#fq").value = rq.id; alice.$("#fq").dispatchEvent(new alice.w.Event("change"));
await alice.waitFor(() => alice.$("#stats .qc"), "lọc theo câu đánh giá");
assert.deepEqual([...alice.$("#fv").options].map(o => o.textContent), ["Tất cả", "1", "2", "3", "4", "5"], "ô lọc: Tất cả + số, không có chữ sao");
assert.ok(!/\d\s*sao\b/.test(alice.text("#stats")), "biểu đồ Tóm tắt câu hỏi: số không kèm chữ sao (tên loại câu \"Đánh giá sao\" giữ nguyên)");
alice.click('.stab button[data-tab="ai"]');
assert.match(alice.text("#hrNote"), /nguy cơ nghỉ việc/);
alice.click("#btnAnalyze");
await alice.waitFor(() => alice.text("#report").includes("Tóm tắt kiểm thử."), "báo cáo AI");
assert.ok(alice.$('#report a[data-ev="C1"]'), "mã bằng chứng C1");
assert.ok(alice.$("#report .risk"), "khối nguy cơ nghỉ việc");
assert.match(alice.text("#report"), /Phân tích bởi AI ·/); assert.ok(!/gpt|llama|gemini/i.test(alice.text("#report")), "không hiện tên model");
assert.ok(alice.$("#btnPdf").href.endsWith(`/report?id=${sid}`), "nút báo cáo PDF");
alice.click('.stab button[data-tab="ix"]');
await alice.waitFor(() => alice.text("#ixBody").includes("Vấn đề nổi bật"), "tab dashboard phân tích");
// Dashboard: 4 khoi trong tam o tren, chi so chi tiet o duoi
const ixt = alice.text("#ixBody");
for (const t of ["1. Tóm tắt kết quả", "Tóm tắt kiểm thử.", "2. Vấn đề nổi bật", "3. Nhóm chủ đề ý kiến mở", "4. Đề xuất giữ chân nhân viên", "Mức nguy cơ nghỉ việc",
  "Chỉ số chi tiết", "Điểm gắn kết", "Biểu đồ cảm xúc", "Từ khóa nổi bật", "Cảnh báo", "So sánh các kỳ khảo sát"]) assert.ok(ixt.includes(t), `dashboard: ${t}`);
assert.ok(ixt.indexOf("1. Tóm tắt kết quả") < ixt.indexOf("2. Vấn đề nổi bật") && ixt.indexOf("3. Nhóm chủ đề") < ixt.indexOf("Chỉ số chi tiết"), "thứ tự khối");
assert.ok(alice.$('#ixBody .ix-th a[data-ev="C1"]'), "nhóm chủ đề có mã C1 bấm được");
assert.match(ixt, /\d+ lượt · [\d,]+%/, "chủ đề có số lượt và %");
assert.ok(alice.$("#ixBody .ix-chip"), "cột cảm xúc ở vấn đề nổi bật");
assert.ok(alice.$("#btnXlsx"), "nút xuất Excel");
alice.click('.stab button[data-tab="ai"]');
alice.click("#btnEdit");
assert.ok(alice.$("#editor .ie") && !alice.$("#editor").classList.contains("hidden"), "form chỉnh sửa kết quả AI");
alice.click("#edCancel");
await alice.open(`/report?id=${sid}`);
await alice.waitFor(() => alice.text("#doc").includes("Tóm tắt kiểm thử."), "trang báo cáo in: có phân tích AI");
assert.match(alice.text("#doc"), /Kết quả từng câu hỏi/); assert.match(alice.text(".pmeta"), /Số câu trả lời\s*1/);
assert.ok(alice.$("#btnPrint"), "nút In / Lưu PDF");
ok("kết quả: KPI, đổi kiểu biểu đồ, phản hồi cá nhân (bảng, ngăn kéo, từng người), lọc, phân tích AI nhân sự; báo cáo PDF");

// Sua noi dung -> phien ban moi
await alice.open(`/share?id=${sid}`);
await alice.waitFor(() => !alice.$("#liveBox").classList.contains("hidden"), "trang chia sẻ");
alice.click("#btnRevise");
await alice.waitFor(() => db("SELECT COUNT(*) AS n FROM surveys WHERE parent_id = ?", sid).n === 1, "tạo phiên bản mới");
const v2 = db("SELECT id FROM surveys WHERE parent_id = ?", sid).id;
await alice.open(`/edit?id=${v2}`);
await alice.waitFor(() => !alice.$("#revNote").classList.contains("hidden"), "ghi chú phiên bản");
assert.match(alice.text("#revNote"), /phiên bản 2/);
alice.click("#btnPublish");
await alice.waitFor(() => db("SELECT status FROM surveys WHERE id = ?", sid).status === "closed", "bản cũ tự đóng");
await bob.open(`/s/${sid}`);
await bob.waitFor(() => bob.text("#msgText").includes("phiên bản mới"), "link cũ trỏ sang bản mới");
assert.ok(bob.$("#msgActions a").href.endsWith(`/s/${v2}`));
ok("sửa nội dung → bản nháp v2 → đăng → bản cũ đóng, link cũ trỏ sang bản mới");

// Danh sach khao sat cua toi
await alice.open("/dashboard");
await alice.waitFor(() => alice.d.querySelectorAll("#list .item").length === 4, "4 khảo sát");
alice.$("#fStatus").value = "draft"; alice.$("#fStatus").dispatchEvent(new alice.w.Event("change"));
assert.equal(alice.d.querySelectorAll("#list .item").length, 2, "lọc nháp");
alice.$("#fStatus").value = ""; alice.type("#fText", "nghi viec");
assert.equal(alice.d.querySelectorAll("#list .item").length, 1, "tìm không dấu");
ok("khảo sát của tôi: lọc theo trạng thái, tìm không dấu");

// Quan ly khao sat: phat hien trung, loc theo tinh trang quan ly, doi ten
const mkTpl = async () => (await (await alice.request("/api/surveys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ template: "yeu_to_gan_ket" }) })).json()).id;
const dupA = await mkTpl(), dupB = await mkTpl();
await alice.open("/dashboard");
await alice.waitFor(() => alice.d.querySelectorAll("#list .item").length === 6, "6 khảo sát (gồm 2 khảo sát cùng mẫu)");
const flagged = () => [...alice.d.querySelectorAll("#list .item")].filter(el => el.textContent.includes("Có thể trùng")).map(el => el.dataset.id).sort();
const flag1 = flagged();
assert.ok(flag1.includes(dupA) && flag1.includes(dupB), "đánh dấu 2 khảo sát cùng mẫu là có khả năng trùng");
const textOf = (id) => alice.$(`#list .item[data-id="${id}"]`).textContent;
const exitId = db("SELECT id FROM surveys WHERE title LIKE 'Khảo sát nghỉ việc%' AND owner_id = (SELECT id FROM users WHERE email = 'alice@test.vn')").id;
assert.ok(!flag1.includes(exitId), "khảo sát tên khác không bị đánh dấu");
// 'Khao sat can tin (AI)': 1 ban nhap rieng cung ten voi khao sat da co (v1 + v2) -> bi danh dau; v1/v2 cung mot khao sat khong tu danh dau nhau
assert.equal(flag1.length, 5, "5 khảo sát bị đánh dấu: 2 khảo sát cùng mẫu + 3 khảo sát 'căng tin' (1 bản nháp riêng cùng tên + v1, v2)");
alice.$("#fManage").value = "duplicates"; alice.$("#fManage").dispatchEvent(new alice.w.Event("change"));
assert.equal(alice.d.querySelectorAll("#list .item").length, 5, "lọc 'Có khả năng trùng'");
alice.w.prompt = () => "  Gắn kết nhân viên — phòng Kinh doanh  ";
alice.click(`#list [data-rename="${dupB}"]`);
await alice.waitFor(() => db("SELECT title FROM surveys WHERE id = ?", dupB).title === "Gắn kết nhân viên — phòng Kinh doanh", "đổi tên khảo sát");
await alice.waitFor(() => alice.d.querySelectorAll("#list .item").length === 3, "đổi tên xong: chỉ còn 3 khảo sát 'căng tin' bị đánh dấu");
assert.ok(!flagged().includes(dupA) && !flagged().includes(dupB), "đổi tên giải quyết trùng, không xóa gì");
alice.$("#fManage").value = "inactive"; alice.$("#fManage").dispatchEvent(new alice.w.Event("change"));
assert.equal(alice.d.querySelectorAll("#list .item").length, 0, "không có khảo sát thuộc chủ đề đã ẩn");
alice.$("#fManage").value = "";
for (const id of [dupA, dupB]) await alice.request(`/api/surveys/${id}/delete`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
ok("quản lý khảo sát: đánh dấu khảo sát có khả năng trùng (không tự xóa), lọc theo tình trạng quản lý, đổi tên");

// Bao cao + admin
await bob.open(`/s/${v2}`);
await bob.waitFor(() => !bob.$("#surveyView").classList.contains("hidden"), "mở v2");
bob.click("#btnReport"); bob.type("#reason", "Nội dung thử nghiệm báo cáo"); bob.click("#btnSendReport");
await bob.waitFor(() => bob.$("#btnReport").disabled, "đã gửi báo cáo");
await alice.open("/admin");
await alice.waitFor(() => alice.text("main").includes("Chỉ quản trị viên"), "người thường bị chặn khỏi trang admin");
await admin.open("/admin");
await admin.waitFor(() => admin.text("#kpis").includes("Người dùng"), "admin tổng quan");
await admin.open("/");
assert.ok(admin.$("#homeStepsSection").classList.contains("hidden"), "Admin không hiển thị khối hướng dẫn trên trang chủ");
assert.ok(!admin.text(".ab").includes("Hướng dẫn"), "Admin không có hướng dẫn trên thanh ngang");
await admin.open("/admin");
await admin.waitFor(() => admin.text("#kpis").includes("Người dùng"), "quay lại quản trị hệ thống");
assert.match(admin.text(".ab"), /Quản lý người dùng/);
assert.match(admin.text(".ab"), /Quản lý khảo sát/);
assert.match(admin.text(".ab"), /Quản trị hệ thống/);
assert.equal(admin.$('.stab button[data-tab="users"]')?.classList.contains("hidden"), true, "quản lý người dùng không còn lồng trong quản trị hệ thống");
assert.equal(admin.$('.stab button[data-tab="surveys"]')?.classList.contains("hidden"), true, "quản lý khảo sát không còn lồng trong quản trị hệ thống");
admin.click('.stab button[data-tab="reports"]');
await admin.waitFor(() => admin.text("#reports").includes("Nội dung thử nghiệm báo cáo"), "danh sách báo cáo");
admin.click('#reports [data-act="hide"]');
await admin.waitFor(() => db("SELECT hidden FROM surveys WHERE id = ?", v2).hidden === 1, "ẩn khảo sát");
await admin.open("/admin?view=users");
await admin.waitFor(() => admin.text("#users").includes("bob@test.vn"), "danh sách người dùng tách riêng");
assert.equal(admin.$("main h1").textContent, "Quản lý người dùng");
assert.equal(admin.$("#tab-surveys").classList.contains("hidden"), true);
await admin.open("/admin?view=surveys");
await admin.waitFor(() => admin.d.querySelectorAll("#surveys tr[data-s]").length > 0, "trang quản lý khảo sát tách riêng");
assert.equal(admin.$("main h1").textContent, "Quản lý khảo sát");
assert.equal(admin.$("#tab-users").classList.contains("hidden"), true);
await admin.open("/admin?view=users");
await admin.waitFor(() => admin.text("#users").includes("bob@test.vn"), "quay lại quản lý người dùng");
await admin.waitFor(() => /10 gợi ý; phân tích: HR 10, người dùng 5/.test(admin.text("#defQuota")), "mặc định hạn mức theo vai trò");
const bobRow = [...admin.d.querySelectorAll("#users tr")].find(tr => tr.textContent.includes("bob@test.vn"));
bobRow.querySelector('[data-k="quota_gen"]').value = "3";
bobRow.querySelector('[data-k="quota_gen"]').dispatchEvent(new admin.w.Event("change", { bubbles: true }));
await admin.waitFor(() => db("SELECT quota_gen FROM users WHERE email = 'bob@test.vn'").quota_gen === 3, "đặt hạn mức");
bobRow.querySelector("[data-lock]").click();
await admin.waitFor(() => db("SELECT locked FROM users WHERE email = 'bob@test.vn'").locked === 1, "khóa Bob");
ok("báo cáo vi phạm → admin ẩn khảo sát, chỉnh hạn mức, khóa tài khoản; người thường không vào được trang admin");

// Chi HR moi tao hop thu: Alice chua co quyen -> admin cap quyen HR o trang Quan tri
await alice.open("/dashboard");
assert.deepEqual([...alice.d.querySelectorAll(".ab .tn")].map(x => x.textContent.trim()), ["Trang chủ", "Khảo sát của tôi", "Khảo sát đã trả lời"]);
assert.ok(alice.$('.sd a[href="/guide"]'), "Hướng dẫn nằm trong thanh bên của người dùng");
await alice.open("/feedback");
await alice.waitFor(() => !alice.$("#notHr").classList.contains("hidden"), "chưa phải HR: thông báo");
assert.ok(!alice.text(".ab").includes("Hộp thư góp ý"), "không có tab Hộp thư góp ý");
await admin.open("/admin?view=users");
await admin.waitFor(() => admin.text("#users").includes("alice@test.vn"), "danh sách người dùng riêng");
const aliceRow = [...admin.d.querySelectorAll("#users tr")].find(tr => tr.textContent.includes("alice@test.vn"));
aliceRow.querySelector("[data-hr]").checked = true;
aliceRow.querySelector("[data-hr]").dispatchEvent(new admin.w.Event("change", { bubbles: true }));
await admin.waitFor(() => db("SELECT role FROM users WHERE email = 'alice@test.vn'").role === "hr", "cấp quyền HR");
await alice.open("/dashboard");
const hrNav = [...alice.d.querySelectorAll(".ab .tn")].map(x => x.textContent.trim());
assert.deepEqual(hrNav, ["Trang chủ", "Quản lý khảo sát", "Phân tích", "Hộp thư góp ý"]);
assert.ok(alice.$('.sd a[href="/guide"]'), "Hướng dẫn chuyển vào thanh bên cho HR");
await alice.open("/hr-surveys");
await alice.waitFor(() => alice.d.querySelectorAll("#surveys tr[data-s]").length > 0, "trang quản lý khảo sát HR riêng và tải được danh sách");
assert.ok(alice.text(".ab").includes("Quản lý khảo sát"));
assert.ok(alice.d.querySelectorAll('#surveys tr[data-s] [data-hide]').length > 0, "HR có thể ẩn/hiện khảo sát từ trang riêng");
assert.ok(alice.d.querySelectorAll('#surveys tr[data-s] [data-del]').length > 0, "HR có thể xóa khảo sát từ trang riêng");
// Admin tao tai khoan HR moi; HR dang nhap, doi mat khau
admin.type("#hrUser", "Hr_account"); admin.type("#hrName", "Phòng Nhân sự"); admin.type("#hrPass", "Hr-mat-khau-1"); admin.submit("#newHr");
await admin.waitFor(() => !admin.$("#hrOk").classList.contains("hidden"), "tạo tài khoản HR");
await admin.waitFor(() => admin.text("#users").includes("@Hr_account"), "HR hiện trong danh sách");
const hrB = new Browser("10.0.0.7");
await hrB.open("/login?next=/feedback");
hrB.type("#email", "Hr_account"); hrB.type("#password", "Hr-mat-khau-1"); hrB.submit("#form");
await hrB.waitFor(() => hrB.jar.ks_sess, "HR đăng nhập");
await hrB.open("/welcome?next=/account"); // tai khoan moi: dong y dieu khoan truoc
await hrB.waitFor(() => hrB.text("#hello").includes("Phòng Nhân sự"), "chào mừng HR");
hrB.click("#c1"); hrB.click("#btn");
await hrB.waitFor(() => db("SELECT terms_at FROM users WHERE username = 'Hr_account'").terms_at, "HR đồng ý điều khoản");
await hrB.open("/account");
assert.match(hrB.text("#ident"), /Hr_account/); assert.match(hrB.text("#roleLine"), /HR/);
hrB.type("#current", "Hr-mat-khau-1"); hrB.type("#password", "Moi-mat-khau-2"); hrB.type("#password2", "Moi-mat-khau-2"); hrB.submit("#form");
await hrB.waitFor(() => !hrB.$("#done").classList.contains("hidden"), "đổi mật khẩu");
ok("phân quyền HR: người thường không thấy hộp thư; admin cấp quyền HR, tạo tài khoản HR; HR đăng nhập, đổi mật khẩu");

// Hop thu gop y: HR tao hop -> nhan vien gui an danh -> HR tra loi -> AI cham + bieu do
await alice.open("/feedback");
await alice.waitFor(() => alice.$("#hubLink").value.includes("/gopy?h="), "link chung");
assert.ok(alice.$(".sd .si2.on")?.textContent.includes("Hộp thư góp ý"), "thanh bên");
assert.ok(alice.$("#qrDownload").href.startsWith("data:image/png"), "mã QR");
assert.ok(!alice.$("#noBox").classList.contains("hidden"), "chưa có hộp thư");
for (const name of ["Phòng Kỹ thuật", "Phòng Kinh doanh"]) {
  alice.type("#nbName", name); alice.submit("#newBox");
  await alice.waitFor(() => alice.text("#boxList").includes(name), `tạo ${name}`);
}
alice.type("#hubTitle", "Công ty ABC"); alice.click("#btnTitle");
await alice.waitFor(() => db("SELECT fb_title FROM users WHERE email = 'alice@test.vn'").fb_title === "Công ty ABC", "lưu tên công ty");
const hubUrl = new URL(alice.$("#hubLink").value);
await guest.open(hubUrl.pathname + hubUrl.search);
await guest.waitFor(() => guest.d.querySelectorAll("#hubBoxes a").length === 2, "trang chọn hộp thư");
assert.equal(guest.text("#hubTitle"), "Công ty ABC");
const ktLink = [...guest.d.querySelectorAll("#hubBoxes a")].find(a => a.textContent.includes("Kỹ thuật")).getAttribute("href");
await guest.open(ktLink);
await guest.waitFor(() => !guest.$("#boxView").classList.contains("hidden"), "trang gửi góp ý");
assert.ok(!guest.$("#loginBox").classList.contains("hidden") && guest.$("#form").classList.contains("hidden"), "khách phải đăng nhập");
assert.ok(guest.$("#btnLogin").href.includes("next=%2Fgopy"), "đăng nhập xong quay lại hộp thư");
await dung.open(ktLink);
await dung.waitFor(() => !dung.$("#form").classList.contains("hidden"), "form góp ý");
assert.match(dung.text("#boxView .notice"), /không thấy/);
dung.click('#topics [data-topic="quan_ly"]');
dung.type("#content", "ngắn"); dung.submit("#form");
await dung.waitFor(() => dung.text("#err").includes("10 ký tự"), "báo nội dung quá ngắn");
dung.type("#content", "Trưởng phòng không lắng nghe ý kiến, làm việc rất tệ"); dung.submit("#form");
await dung.waitFor(() => dung.text("#msgTitle").includes("Đã gửi"), "gửi thành công");
await dung.open(ktLink.replace(/b=[a-f0-9]+/, "b=" + db("SELECT id FROM fb_boxes WHERE name = 'Phòng Kinh doanh'").id));
await dung.waitFor(() => !dung.$("#form").classList.contains("hidden"), "form hộp 2");
dung.type("#content", "Cảm ơn công ty, môi trường làm việc rất tốt"); dung.submit("#form");
await dung.waitFor(() => dung.text("#msgTitle").includes("Đã gửi"), "gửi thư 2");
assert.equal(db("SELECT topic FROM fb_letters WHERE content LIKE 'Trưởng phòng%'").topic, "quan_ly");
await alice.open(ktLink);
await alice.waitFor(() => !alice.$("#ownerNote").classList.contains("hidden"), "HR mở hộp của mình: chỉ xem");
assert.equal(alice.$("#btnSend").disabled, true);
ok("hộp thư: HR tạo hộp theo phòng ban + link chung/QR; nhân viên chọn hộp, chọn chủ đề, gửi (khách phải đăng nhập)");

await alice.open("/feedback#letters");
await alice.waitFor(() => alice.d.querySelectorAll("#letters .fbl").length === 2, "HR thấy 2 thư");
assert.ok(!alice.text("#letters").includes("Dũng") && !alice.text("#letters").includes("dung@gmail.com"), "HR không thấy người gửi");
assert.match(alice.text("#newCount"), /2 mới/);
const fbl = [...alice.d.querySelectorAll("#letters .fbl")].find(x => x.textContent.includes("Trưởng phòng"));
fbl.querySelector('[data-act="reply"]').click();
fbl.querySelector("textarea").value = "Cảm ơn bạn, mình sẽ trao đổi với trưởng phòng.";
fbl.querySelector("form").dispatchEvent(new alice.w.Event("submit", { bubbles: true, cancelable: true }));
await alice.waitFor(() => db("SELECT status FROM fb_letters WHERE content LIKE 'Trưởng phòng%'").status === "done", "trả lời → đã xử lý");
await alice.waitFor(() => alice.text("#letters").includes("Phản hồi của bạn"), "hiện phản hồi");
alice.$("#fBox").value = db("SELECT id FROM fb_boxes WHERE name = 'Phòng Kinh doanh'").id; alice.$("#fBox").dispatchEvent(new alice.w.Event("change"));
await alice.waitFor(() => alice.d.querySelectorAll("#letters .fbl").length === 1 && alice.text("#lCount").includes("khớp bộ lọc"), "lọc theo hộp thư");
await dung.open("/my-feedback");
await dung.waitFor(() => dung.d.querySelectorAll("#list .fbl").length === 2, "thư tôi đã gửi");
assert.match(dung.text("#list"), /Cảm ơn bạn, mình sẽ trao đổi/);
ok("HR đọc thư (không thấy người gửi), lọc, trả lời; nhân viên thấy phản hồi ở “Thư tôi đã gửi”");

await alice.open("/feedback#ana");
await alice.waitFor(() => alice.text("#charts").includes("Chưa có thư nào được phân loại"), "chưa phân loại");
assert.deepEqual([...alice.$("#fSat").options].map(o => o.textContent).slice(1), ["😟 Không hài lòng", "😐 Bình thường", "🙂 Hài lòng", "Chưa phân loại"], "lọc theo 3 mức");
alice.click("#btnAnalyze");
await alice.waitFor(() => alice.text("#report").includes("Tình hình góp ý kiểm thử."), "báo cáo AI hộp thư");
await alice.waitFor(() => alice.text("#charts").includes("So sánh giữa các phòng ban"), "biểu đồ so sánh phòng ban");
assert.deepEqual(db("SELECT GROUP_CONCAT(sat) AS s FROM (SELECT sat FROM fb_letters ORDER BY id)").s, "1,3");
assert.ok(alice.$("#charts .stk i[data-sat]"), "thanh xếp chồng 3 mức");
assert.deepEqual([...alice.d.querySelectorAll("#charts .hr.click")].map(x => x.dataset.sat), ["1", "2", "3"], "phân bố xếp Không hài lòng → Bình thường → Hài lòng");
assert.match(alice.text("#charts .stat-grid"), /Không hài lòng\s*50%/); assert.match(alice.text("#charts .stat-grid"), /Hài lòng\s*50%/);
assert.ok(!alice.text("#charts").includes("Chỉ số hài lòng (1–5)"), "không còn chỉ số /5");
assert.ok(alice.$("#charts .lnc svg path"), "xu hướng vẽ bằng biểu đồ đường");
assert.deepEqual([...alice.d.querySelectorAll("#charts .lc-key")].map(k => k.textContent.trim()), ["Không hài lòng", "Hài lòng"], "chú giải 2 đường");
const pt = alice.$("#charts .lc-pt");
pt.dispatchEvent(new alice.w.MouseEvent("mouseover", { bubbles: true }));
assert.match(alice.text("#charts .lc-tip"), /Tuần .*: \d+%/, "rê chuột vào điểm → tooltip");
alice.$("#charts .lc-key").click();
assert.ok(alice.$('#charts .lc-s[data-s="0"]').classList.contains("off"), "bấm chú giải → ẩn đường");
assert.ok(alice.$('#report a[data-ev^="T"]'), "mã thư trích dẫn");
assert.match(alice.text("#report"), /Phòng cần chú ý nhất: Phòng Kỹ thuật/);
assert.match(alice.text("#charts"), /Xu hướng/);
alice.click('#charts .hr.click[data-sat="1"]');
await alice.waitFor(() => !alice.$("#tab-letters").classList.contains("hidden") && alice.$("#fSat").value === "1"
  && alice.d.querySelectorAll("#letters .fbl").length === 1, "bấm cột biểu đồ → danh sách thư mức 1");
const analyzedLetter = [...alice.d.querySelectorAll("#letters .fbl")].find(x => x.textContent.includes("Trưởng phòng"));
assert.ok(analyzedLetter?.querySelector(".fb-ai-analysis"), "mỗi thư có khung phân tích AI");
assert.match(analyzedLetter.textContent, /Vấn đề theo nội dung thư/);
assert.equal(analyzedLetter.querySelector('select[data-act="sat"]'), null, "HR không có công cụ tự chỉnh mức hài lòng");
assert.equal(db("SELECT sat_by FROM fb_letters WHERE content LIKE 'Trưởng phòng%'").sat_by, "ai3");
assert.match(analyzedLetter.textContent, /Không hài lòng/);
assert.ok(!alice.text("#anaAiNote").includes("bạn sửa được mức hài lòng"), "giao diện không cho HR sửa kết luận AI");
await alice.open("/feedback-report?scope=all&period=30");
await alice.waitFor(() => alice.text("#doc").includes("Tình hình góp ý kiểm thử."), "báo cáo PDF hộp thư");
assert.match(alice.text("#doc"), /So sánh giữa các phòng ban/); assert.match(alice.text(".pmeta"), /Công ty ABC/);
ok("đánh giá tình hình: AI phân loại và phân tích từng thư, HR chỉ xem kết luận; biểu đồ và báo cáo vẫn hoạt động");

const aliceId = db("SELECT id FROM users WHERE email = 'alice@test.vn'").id;
await admin.open(`/feedback?owner=${aliceId}`);
await admin.waitFor(() => !admin.$("#adminNote").classList.contains("hidden") && admin.text("#boxList").includes("Phòng Kỹ thuật"), "admin xem hộp thư của Alice");
await admin.open("/admin");
await admin.waitFor(() => admin.text("#kpis").includes("Thư góp ý"), "thống kê thư góp ý");
ok("admin: xem hộp thư của người dùng, thống kê thư góp ý");

// Dang xuat
await alice.open("/dashboard");
await alice.waitFor(() => alice.$(".navLogout"), "nút đăng xuất");
alice.click(".navLogout");
await alice.waitFor(() => !alice.jar.ks_sess, "đăng xuất");
ok("đăng xuất");

// Quen mat khau -> link trong email -> dat mat khau moi -> dang nhap
await alice.open("/login");
alice.type("#email", "alice@test.vn");
await alice.open(alice.$("#toForgot")?.getAttribute("href") || "/forgot?email=alice%40test.vn");
await alice.waitFor(() => alice.$("#email").value === "alice@test.vn", "trang quên mật khẩu điền sẵn email");
alice.submit("#form");
await alice.waitFor(() => alice.text("#done").includes("Đã gửi yêu cầu"), "gửi link đặt lại");
const rl = linkOf("alice@test.vn", "reset");
await alice.open(rl.pathname + rl.search);
await alice.waitFor(() => alice.$("#form .pw-eye"), "trang đặt mật khẩu mới có nút hiện/ẩn");
alice.type("#password", "matkhau-moi-99"); alice.type("#password2", "khac-hoan-toan"); alice.submit("#form");
await alice.waitFor(() => alice.text("#err").includes("không khớp"), "báo 2 mật khẩu không khớp");
alice.type("#password2", "matkhau-moi-99"); alice.submit("#form");
await alice.waitFor(() => alice.jar.ks_sess, "đặt mật khẩu mới → đăng nhập");
ok("quên mật khẩu: gửi link (không lộ email), đặt mật khẩu mới, nút hiện/ẩn mật khẩu");

// Trinh soan: o "bat buoc dang nhap" mac dinh bat; khao sat an danh co cau hoi ho ten -> canh bao
const { id: did } = await (await alice.request("/api/surveys", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ title: "Kiểm tra ẩn danh", anonymous: true, questions: [{ question: "Họ và tên của bạn?", type: "open_text" }, { question: "Bạn hài lòng không?", type: "rating" }] }) })).json();
await alice.open(`/edit?id=${did}`);
await alice.waitFor(() => alice.$("#require_login"), "trình soạn");
assert.equal(alice.$("#require_login").checked, true, "bắt buộc đăng nhập: mặc định bật");
assert.equal(alice.$("#visibility").value, "link", "mặc định chỉ ai có link");
await alice.waitFor(() => !alice.$("#idWarn").classList.contains("hidden"), "cảnh báo câu hỏi lộ danh tính");
assert.match(alice.text("#idWarn"), /Câu 1.*họ tên/);
alice.$("#anonymous").checked = false; alice.$("#anonymous").dispatchEvent(new alice.w.Event("change"));
assert.ok(alice.$("#idWarn").classList.contains("hidden"), "không ẩn danh → không cảnh báo");
ok("trình soạn: mặc định chỉ ai có link + bắt buộc đăng nhập; cảnh báo câu hỏi lộ danh tính khi ẩn danh");

// Dashboard tong quan -> AI Insights: chia theo chu de, "Xem them"; ket qua luu tu file: khong "undefined", co nhac phan tich lai
const mkS = async (topic) => {
  const s = await (await alice.request("/api/surveys", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "UI " + topic, topic, anonymous: true, questions: [{ question: "Bạn hài lòng không?", type: "scale" }] }) })).json();
  await alice.request(`/api/surveys/${s.id}/publish`, { method: "POST" });
  return s;
};
const putAi = (id, data) => env.DB.db.prepare("INSERT OR REPLACE INTO analyses (survey_id, data, created) VALUES (?, ?, ?)").run(id, JSON.stringify(data), 1);
const uiL = await mkS("luong_thuong"), uiP = await mkS("phat_trien");
putAi(uiL.id, { n: 9, summary: { issues: Array.from({ length: 5 }, (_, i) => ({ text: `UI lương ${i}`, severity: "trung_binh", evidence: ["q1"] })),
  positives: [], recommendations: [], retention_risk: { level: "cao", reason: "UI nguy cơ lương", evidence: ["q1"] } } });
putAi(uiP.id, { n: 9, summary: { issues: [{ text: "UI phát triển", severity: "cao", evidence: ["q1"] }], positives: [{ text: "UI tích cực", evidence: ["q1"] }], recommendations: [] } });
await alice.open("/overview");
await alice.waitFor(() => alice.$("#tab-l1:not(.hidden)"), "dashboard tổng quan");
alice.click('.stab button[data-tab="l3"]');
const grpOf = (txt) => [...alice.d.querySelectorAll("#aiIssues .ov-grp")].find(g => g.textContent.includes(txt));
const gL = await alice.waitFor(() => grpOf("UI lương 0"), "nhóm Lương thưởng trong Top vấn đề");
assert.ok(alice.d.querySelectorAll("#aiIssues .ov-grp").length >= 2, "chia theo nhiều chủ đề");
assert.match(gL.querySelector("h3").textContent, /Lương thưởng/);
assert.equal(gL.querySelectorAll("li:not(.hidden)").length, 3, "nhiều nhóm: mỗi nhóm hiện 3 mục");
const more = gL.querySelector("button[data-toggle]"); assert.match(more.textContent, /Xem thêm \(2\)/);
more.click(); assert.equal(gL.querySelectorAll("li.hidden").length, 0, "Xem thêm → hiện hết"); assert.equal(more.textContent, "Thu gọn");
assert.ok(alice.text("#aiLeave").includes("UI nguy cơ lương") && alice.text("#aiLeave").includes("Nguy cơ cao"), "ô nghỉ việc: nhận định nguy cơ");
assert.ok(alice.text("#aiPos").includes("UI tích cực"), "ô gắn kết & giữ chân: điểm tích cực");
alice.$("#fTopic").value = "luong_thuong"; alice.$("#fTopic").dispatchEvent(new alice.w.Event("change"));
await alice.waitFor(() => !alice.text("#aiIssues").includes("UI phát triển") && alice.text("#aiIssues").includes("UI lương 4"), "lọc 1 chủ đề");
assert.equal(alice.d.querySelectorAll("#aiIssues li.hidden").length, 0, "lọc 1 chủ đề: hiện hết, không cần Xem thêm");
// Ket qua AI luu tu file (dinh dang "kind") tren trang ket qua khao sat
putAi(uiL.id, { model: "test", n: 9, at: 1, threshold: 2, summary: { summary: "Tóm tắt file", highlights: [], issues: [], positives: [], notable: [], recommendations: [] },
  stats: [{ id: "q1", question: "Bạn hài lòng không?", group: "Phần A", kind: "likert", answered: 9, dist: [["1", 2, 1], ["5", 7, 5]], mean: 4.1, mean5: 4.1, high_pct: 78, low_pct: 22, scale: [1, 5] },
    { id: "q2", question: "Ý kiến khác?", group: "", kind: "text", answered: 3, themes: [], no_content: 0 }] });
await alice.open(`/results?id=${uiL.id}`);
await alice.waitFor(() => alice.$("#report #fileHint"), "nhắc phân tích lại kết quả lưu từ file");
assert.match(alice.text("#fileHint"), /chưa có mức nguy cơ nghỉ việc/);
assert.ok(!alice.text("#report").includes("undefined"), "không còn chữ undefined");
assert.match(alice.text("#ev-q1"), /Thang đo · 9 trả lời.*Phần A – Bạn hài lòng không\?.*Trung bình: 4.1/);
assert.match(alice.text("#ev-q2"), /Câu mở/);
// Trang "Phan tich ket qua" van hien so lieu tung cau bang ham dung chung (fileStatBlock chuyen sang app.js)
await alice.open("/analyze");
alice.w.renderResult({ model: "test", filename: "f.xlsx", at: 1, n: 9, threshold: 2, sections: [], segments: null, skipped: [], overall: null,
  summary: { summary: "S", highlights: [], issues: [], positives: [], notable: [], recommendations: [] },
  stats: [{ id: "q1", question: "Bạn hài lòng không?", group: "", kind: "likert", answered: 9, dist: [["1", 2, 1], ["5", 7, 5]], mean: 4.1, mean5: 4.1, high_pct: 78, low_pct: 22, scale: [1, 5] }] });
assert.match(alice.text("#ev-q1"), /Thang đo · 9 trả lời.*Trung bình: 4.1/, "trang phân tích file: số liệu từng câu");
assert.ok(!alice.text("#result").includes("undefined"));
// Bieu do duong theo tieu chi (1 file): doi truc ngang / chi so, chon nhom, tim kiem
const ixStat = (id, question, group, mean5, pos, neg) => ({ id, question, group, kind: "likert", answered: 10, dist: [["1", neg, 1], ["3", 10 - pos - neg, 3], ["5", pos, 5]],
  mean: mean5, mean5, high_pct: pos * 10, low_pct: neg * 10, scale: [1, 5] });
alice.w.renderResult({ model: "test", filename: "f.xlsx", at: 1, n: 10, threshold: 2, sections: [], segments: null, skipped: [], overall: null,
  summary: { summary: "S", highlights: [], issues: [], positives: [], notable: [], recommendations: [] },
  stats: [ixStat("q1", "Lương tương xứng công sức", "Lương thưởng", 2.6, 2, 5), ixStat("q2", "Thưởng minh bạch", "Lương thưởng", 3.0, 3, 3),
    ixStat("q3", "Quản lý lắng nghe", "Quản lý", 3.8, 7, 1), ixStat("q4", "Đồng nghiệp hỗ trợ", "Môi trường", 4.2, 8, 0)] });
const lcw = alice.$("#result .ix-lcw");
assert.ok(lcw?.querySelector(".lnc svg"), "biểu đồ đường theo tiêu chí");
const xt = () => [...lcw.querySelectorAll(".lc-xtick")].map(t => t.firstChild.textContent);
assert.deepEqual(xt(), ["Lương thưởng", "Quản lý", "Môi trường"], "trục X = nhóm tiêu chí theo thứ tự câu hỏi");
const chg = (el) => el.dispatchEvent(new alice.w.Event("change", { bubbles: true }));
const q = (sel) => alice.$(`#result .ix-lcw ${sel}`);
q('select[data-ixm="metric"]').value = "agree"; chg(q('select[data-ixm="metric"]'));
assert.match(alice.text("#result .ix-lcw .lc-key"), /% đồng thuận/, "đổi chỉ số → % đồng thuận");
assert.ok([...alice.d.querySelectorAll("#result .ix-lcw .lc-val")].map(t => t.textContent).includes("25"), "% đồng thuận nhóm Lương thưởng = (2+3)/20");
q('select[data-ixm="mode"]').value = "q"; chg(q('select[data-ixm="mode"]'));
assert.equal(alice.d.querySelectorAll("#result .ix-lcw .pk-it").length, 4, "trục ngang theo từng câu hỏi");
assert.equal(alice.d.querySelectorAll("#result .ix-lcw .lc-pt").length, 4);
const box1 = alice.d.querySelector('#result .ix-lcw .pk-it input[value="q1"]'); box1.checked = false; chg(box1);
assert.equal(alice.d.querySelectorAll("#result .ix-lcw .lc-pt").length, 3, "bỏ chọn 1 câu → biểu đồ cập nhật");
const sq = q("[data-ixq]"); sq.value = "dong nghiep"; sq.dispatchEvent(new alice.w.Event("input", { bubbles: true }));
assert.equal(alice.d.querySelectorAll("#result .ix-lcw .pk-it:not(.hidden)").length, 1, "tìm câu hỏi không dấu");
alice.click(q("[data-ixall]"));
assert.equal(alice.d.querySelectorAll("#result .ix-lcw .lc-pt").length, 4, "chọn lại mặc định");
// Nhieu ky: truc X = cac ky, moi cau mot duong + diem gan ket chung; cau thieu o mot ky -> ngat
const host = alice.d.createElement("div"); alice.d.body.append(host);
const vRound = alice.w.Insights.viewFromFile({ n: 10, stats: [ixStat("q1", "Lương tương xứng công sức", "", 3.1, 3, 2)], summary: null });
host.innerHTML = alice.w.Insights.panelHtml(vRound, { summary: false, rounds: [
  { label: "Kỳ trước", n: 30, index: 3.2, items: [{ question: "Lương tương xứng công sức", mean5: 2.6 }, { question: "Câu chỉ có kỳ trước", mean5: 3.5 }] },
  { label: "Kỳ này", n: 10, index: 3.1, items: [{ question: "Lương tương xứng công sức", mean5: 3.1 }] }] });
const tw = [...host.querySelectorAll(".ix-lcw")].at(-1);
assert.deepEqual([...tw.querySelectorAll(".lc-xtick")].map(t => t.firstChild.textContent), ["Kỳ trước (30 người)", "Kỳ này (10 người)"], "trục X = các kỳ");
assert.ok([...tw.querySelectorAll(".lc-key")].some(k => k.textContent.includes("Điểm gắn kết chung")));
const only = [...tw.querySelectorAll(".pk-it")].find(l => l.textContent.includes("Câu chỉ có kỳ trước")).querySelector("input");
if (!only.checked) { only.checked = true; chg(only); }
const sIdx = [...tw.querySelectorAll(".lc-key")].findIndex(k => k.textContent.includes("Câu chỉ có kỳ trước"));
assert.equal(tw.querySelectorAll(`.lc-s[data-s="${sIdx}"] .lc-pt`).length, 1, "câu không có ở kỳ này: chỉ 1 điểm, không tự tạo số liệu");
assert.match(tw.textContent, /Đường bị ngắt/);
host.remove();
assert.ok(!alice.text("#result").includes("undefined") && !alice.text("#result").includes("NaN"));
ok("Dashboard tổng quan: AI Insights chia theo chủ đề (Xem thêm/Thu gọn, lọc 1 chủ đề hiện hết, ô nghỉ việc & gắn kết); kết quả lưu từ file hiện đủ số liệu + nhắc phân tích lại");

// So sanh khao sat: bieu do duong chi so chung + theo tung cau hoi (chon cau, tim kiem, cau thieu o dot khac)
const mkC = async (title, questions, rows) => {
  const s = await (await alice.request("/api/surveys", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title, topic: "can_bang", anonymous: true, questions }) })).json();
  await alice.request(`/api/surveys/${s.id}/publish`, { method: "POST" });
  const qs = (await (await alice.request(`/api/surveys/${s.id}`)).json()).questions;
  rows.forEach((r, i) => env.DB.db.prepare("INSERT INTO responses (survey_id, user_id, answers, created) VALUES (?, ?, ?, ?)")
    .run(s.id, -(9000 + i + title.length * 100), JSON.stringify(Object.fromEntries(r.map((v, k) => [qs[k].id, v]))), 1));
  return s;
};
const y1 = await mkC("Cân bằng 2025", [{ question: "Bạn hài lòng với thời gian làm việc?", type: "scale" }, { question: "Khối lượng công việc hợp lý?", type: "scale" }],
  [[3, 2], [4, 3], [3, 2], [2, 3]]);
const y2 = await mkC("Cân bằng 2026", [{ question: "Khối lượng công việc hợp lý", type: "scale" }, { question: "Bạn hài lòng với thời gian làm việc?", type: "scale" },
  { question: "Công ty hỗ trợ làm việc linh hoạt?", type: "scale" }], [[4, 4, 5], [3, 5, 4], [4, 4, 4]]);
await alice.open(`/compare?ids=${y1.id},${y2.id}`);
await alice.waitFor(() => !alice.$("#result").classList.contains("hidden") && alice.$("#qChart .lnc svg"), "so sánh: biểu đồ theo câu hỏi");
assert.ok(alice.$("#lineScore .lnc svg") || alice.text("#lineScore").includes("chưa có dữ liệu"), "biểu đồ đường chỉ số chung");
// Chi so chinh cua chu de o dong dau (kem cach tinh); chi so khong co du lieu khong hien thanh dong "—" ma ghi ly do; ky lay tu nam trong ten
const cpRows = [...alice.d.querySelectorAll("#tBody tr")];
assert.match(cpRows[1].textContent, /Điểm cân bằng công việc – cuộc sống/);
assert.match(cpRows[1].textContent.replace(/\s+/g, " "), /Trung bình 2 câu cho điểm có ở cả 2 khảo sát/);
assert.match(alice.text("#cpHidden"), /Tỷ lệ phản hồi \(chưa nhập “Số người được mời”\)/);
assert.match(alice.text("#cpHidden"), /Điểm gắn kết/);
assert.ok(!cpRows.slice(1, -1).some(r => /Điểm gắn kết|Tỷ lệ phản hồi/.test(r.textContent)), "chỉ số trống không hiện thành dòng");
assert.match(alice.text("#tBody"), /Kỳ 2025.*Kỳ 2026/, "kỳ lấy từ năm trong tên");
assert.ok(alice.$("#lineScore .lnc svg") && !alice.$("#lineRate").textContent.trim(), "nhóm tỷ lệ không có dữ liệu thì ẩn cả nhóm");
// Tieu chi con: chua xep -> nut AI; bam -> dong tieu chi "↳ Giờ làm & làm thêm giờ" (2 cau) + bieu do tieu chi
assert.match(alice.text("#critBox"), /Tiêu chí con của chủ đề: Giờ làm & làm thêm giờ · Tôn trọng thời gian cá nhân/);
assert.match(alice.text("#critBox"), /2 câu cho điểm .* chưa được xếp vào tiêu chí con/);
alice.click("#btnCrit");
await alice.waitFor(() => alice.$("#tBody .cp-crit"), "dòng tiêu chí con sau khi AI xếp câu");
assert.match(alice.text("#tBody .cp-crit"), /↳ Giờ làm & làm thêm giờ\s*2 câu/);
assert.ok(alice.$("#lineCrit .lnc svg"), "biểu đồ theo tiêu chí con");
assert.match(alice.text("#critBox"), /Đã xếp 2\/2 câu \(2 câu do AI xếp\)/);
// Xem / sua: doi cau "hài lòng với thời gian" sang "Nghỉ ngơi & nghỉ phép" -> 2 dong tieu chi, moi dong 1 cau
alice.click("#btnCritEdit");
const sels = [...alice.d.querySelectorAll("#critEdit select[data-crit]")];
assert.equal(sels.length, 2, "liệt kê câu có ở mọi khảo sát");
const selH = sels.find(x => /hài lòng/.test(x.closest("tr").textContent));
selH.value = "nghi_ngoi"; selH.dispatchEvent(new alice.w.Event("change", { bubbles: true }));
alice.click("#critSave");
await alice.waitFor(() => alice.d.querySelectorAll("#tBody .cp-crit").length === 2, "lưu cách xếp → 2 tiêu chí");
assert.deepEqual([...alice.d.querySelectorAll("#tBody .cp-crit")].map(r => r.textContent.replace(/\s+/g, " ").match(/↳ ([^0-9]+?)\s*1 câu/)?.[1].trim()), ["Giờ làm & làm thêm giờ", "Nghỉ ngơi & nghỉ phép"]);
assert.match(alice.text("#critBox"), /1 câu bạn đã sửa/);
// Sua ky / so nguoi duoc moi cua khao sat da dang: nut ✎ duoi ten khao sat
alice.click('#tBody [data-info="0"]');
assert.equal(alice.$("#infoDlg").open, true); assert.equal(alice.$("#iPeriod").value, "2025", "điền sẵn kỳ hiện tại");
alice.type("#iInvited", "8");
alice.click("#iSave");
await alice.waitFor(() => /Tỷ lệ phản hồi/.test(alice.text("#tBody").replace(/Không hiển thị.*$/, "")), "có số người mời → hiện tỷ lệ phản hồi");
assert.match(alice.text("#tBody"), /mời 8/); assert.equal(alice.$("#infoDlg").open, false);
alice.click('#tBody [data-info="1"]'); alice.type("#iPeriod", "13/2026"); alice.click("#iSave");
await alice.waitFor(() => alice.text("#iErr"), "kỳ sai → báo lỗi trong hộp thoại");
assert.match(alice.text("#iErr"), /Kỳ khảo sát phải có dạng/); alice.click("#iCancel");
const pickItems = [...alice.d.querySelectorAll("#qPick .pk-it")];
assert.equal(pickItems.length, 3, "3 câu cho điểm (ghép câu giống nội dung dù khác vị trí, dấu câu)");
assert.equal(alice.d.querySelectorAll("#qChart .lc-key").length, 2, "mặc định: các câu có ở cả 2 khảo sát");
assert.deepEqual([...alice.d.querySelectorAll("#qChart .lc-s")].map(g => g.querySelectorAll(".lc-pt").length), [2, 2]);
// Tim kiem trong o chon cau
alice.type("#qPick .pk-q", "linh hoat");
assert.deepEqual([...alice.d.querySelectorAll("#qPick .pk-it:not(.hidden)")].map(x => x.textContent.includes("linh hoạt")), [true], "tìm không dấu");
// Chon cau chi co o 2026 -> bao thieu, duong chi co 1 diem (khong tu tao so lieu)
const flex = alice.d.querySelector("#qPick .pk-it:not(.hidden) input");
flex.checked = true; flex.dispatchEvent(new alice.w.Event("change", { bubbles: true }));
assert.equal(alice.d.querySelectorAll("#qChart .lc-key").length, 3, "chọn thêm câu → thêm 1 đường");
assert.match(alice.text("#qMissing"), /không có câu tương đương ở .*Cân bằng 2025|không có câu tương đương ở/);
assert.equal(alice.d.querySelectorAll('#qChart .lc-s[data-s="2"] .lc-pt').length, 1, "câu thiếu ở đợt trước: chỉ 1 điểm");
const tip = alice.$('#qChart .lc-s[data-s="0"] .lc-pt');
tip.dispatchEvent(new alice.w.MouseEvent("mouseover", { bubbles: true }));
assert.match(alice.text("#qChart .lc-tip"), /\(C\d\)/, "tooltip có mã câu"); assert.match(alice.text("#qChart .lc-tip"), /\/5/); assert.match(alice.text("#qChart .lc-tip"), /người trả lời/);
// Bo chon het -> nhac chon cau
alice.click("#qPick .pk-clear");
assert.match(alice.text("#qChart"), /Chọn ít nhất một câu hỏi/);
assert.ok(!alice.text("#result").includes("undefined") && !alice.text("#result").includes("NaN"));
ok("so sánh khảo sát: chỉ số chính của chủ đề ở dòng đầu, ẩn chỉ số trống (ghi lý do), kỳ theo năm trong tên; AI xếp câu vào tiêu chí con + sửa tay; sửa kỳ / số người mời bằng nút ✎; biểu đồ đường theo từng câu hỏi (ghép đúng nội dung, chọn/tìm câu, câu thiếu được báo rõ, tooltip có mã câu)");

// Loi giao dien nho (12/2026): trang 404, thanh tren cung cua khach, anh dai dien, ten dich vu AI
const khach = new Browser("10.0.0.77");
await khach.open("/404");
assert.match(khach.text("main"), /Không tìm thấy trang/);
assert.equal(khach.$('main a[href="/"]').textContent, "Về trang chủ");
assert.ok([...khach.d.querySelectorAll('link[rel="stylesheet"], script[src]')].every(e => /^(\/|https:)/.test(e.getAttribute("href") || e.getAttribute("src"))), "trang 404 hiện ở mọi đường dẫn nên phải dùng địa chỉ tuyệt đối");
assert.ok(khach.$("header.ab.guest"), "khách: thanh trên cùng có kiểu riêng cho điện thoại");
assert.equal(khach.text('.ar a[href^="/register"]'), "Đăng ký miễn phí");
const ini = (n) => khach.w.eval(`initials(${JSON.stringify(n)})`);
assert.deepEqual(["Nguyễn Văn An", "Claude kiểm thử (tự xóa)", "Hr_demo", "lan.anh@x.vn", "Đỗ Ơn", "(HR)", "", "!!!"].map(ini), ["VA", "KT", "HD", "XV", "ĐƠ", "H", "?", "?"]);
await admin.open("/admin");
await admin.waitFor(() => admin.$("#ai ol") && admin.$("#kpis .stat"), "quản trị: số liệu và trạng thái AI");
assert.equal(admin.text("#tab-overview h2"), "Trạng thái AI");
assert.ok(!readFileSync(new URL("answer.html", PUBLIC), "utf8").includes("AI (Groq)"), "trang trả lời ghi đúng dịch vụ AI");
ok("trang 404; thanh trên cùng của khách; ảnh đại diện không lấy dấu câu; tên dịch vụ AI đúng ở trang trả lời và quản trị");

const errs = [alice, bob, admin, guest, dung, hrB, khach].flatMap(b => b.errors);
assert.deepEqual(errs, [], "không có lỗi JavaScript trên trang");
console.log("\nKhông có lỗi JavaScript nào trên các trang. Tất cả kiểm thử giao diện đều đạt.");
process.exit(0);