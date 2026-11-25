// Kiem thu giao dien bang jsdom: mo tung trang, bam nut / dien form nhu nguoi dung that.
// API duoc noi thang vao router (src/app.js) voi D1 gia lap va Groq gia lap. Chay: node test/ui.mjs
import jsdom from "jsdom";
const { JSDOM, VirtualConsole, requestInterceptor } = jsdom;
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { handle } from "../src/app.js";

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
const env = { DB: new D1(), ADMIN_EMAIL: "admin@test.vn", APP_SECRET: "x", GROQ_API_KEY: "gsk_test", GROQ_URL: MOCK,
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
  const p = JSON.parse(init.body).response_format.json_schema.schema.properties;
  const out = p.questions ? { title: "Khảo sát căng tin (AI)", description: "Mô tả do AI viết", topic: "gan_ket", questions: [
      { question: "Bạn học năm mấy?", type: "single_choice", options: ["Năm 1", "Năm 2"], scale_min_label: "", scale_max_label: "" },
      { question: "Chấm điểm chất lượng", type: "rating", options: [], scale_min_label: "", scale_max_label: "" }] }
    : p.themes ? { themes: [{ name: "Giá cả", description: "Giá cao", sentiment: "tieu_cuc", ids: [0] }] }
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
await alice.waitFor(() => db("SELECT 1 FROM users WHERE email = 'alice@test.vn'") && alice.jar.ks_sess, "đăng ký Alice");
for (const [b, name, email] of [[bob, "Bob Trần", "bob@test.vn"], [admin, "Quản trị", "admin@test.vn"]]) {
  await b.request("/api/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, email, password: "matkhau123", accept_terms: true }) });
}
await googleLogin(admin, { sub: "g-admin", email: "admin@test.vn", name: "Quản trị" }); // quyen admin chi co khi dang nhap Google
await guest.open("/register");
guest.type("#name", "Khách"); guest.type("#email", "guest@test.vn"); guest.type("#password", "matkhau123"); guest.type("#password2", "khac123456");
guest.submit("#form");
await guest.waitFor(() => guest.text("#err").includes("không khớp"), "báo mật khẩu không khớp");
guest.jar = {};
ok("đăng ký qua form (bắt buộc đồng ý điều khoản, báo lỗi khi 2 mật khẩu không khớp)");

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
await alice.waitFor(() => alice.d.querySelectorAll("#tplList .mcard").length === 20, "20 mẫu nhân sự");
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
ok("tạo khảo sát: thư viện 20 mẫu (tìm, xem trước, dùng mẫu), từ ý tưởng bằng AI, từ đầu; thanh bên");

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
ok("chia sẻ: link, mã QR tải về được, thông báo vừa đăng");

// Tim kiem cong khai
await guest.open("/");
await guest.waitFor(() => guest.d.querySelectorAll(".scard").length === 1, "thấy khảo sát trên trang chủ");
guest.type("#q", "cang tin"); guest.submit("#searchForm");
await guest.waitFor(() => guest.d.querySelectorAll(".scard").length === 1 && guest.text(".scard h4").includes("căng tin"), "tìm không dấu");
guest.click('.chip[data-t="suc_khoe"]');
await guest.waitFor(() => !guest.$("#empty").classList.contains("hidden"), "lọc chủ đề khác → rỗng");
guest.click('.chip[data-t="gan_ket"]');
await guest.waitFor(() => guest.d.querySelectorAll(".scard").length === 1, "lọc đúng chủ đề nhân sự");
ok("trang chủ: hiện khảo sát công khai, tìm không dấu, lọc chủ đề nhân sự");

// Khach mo link -> phai dang nhap
await guest.open(`/s/${sid}`);
await guest.waitFor(() => !guest.$("#message").classList.contains("hidden"), "thông báo cần đăng nhập");
assert.match(guest.text("#msgText"), /cần đăng nhập/);
assert.ok(guest.$("#msgActions a").href.includes(`/login?next=${encodeURIComponent(`/s/${sid}`)}`));
ok("khách mở link: yêu cầu đăng nhập, quay lại đúng khảo sát sau khi đăng nhập");

// Bob tra loi
await bob.open(`/s/${sid}`);
await bob.waitFor(() => !bob.$("#surveyView").classList.contains("hidden"), "hiện bảng câu hỏi");
assert.match(bob.text("#privacy"), /sẽ thấy họ tên và email/);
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
alice.click("#indTable tr[data-i]");
assert.ok(!alice.$("#drawer").classList.contains("hidden") && alice.text("#drawer").includes("Giá đắt quá"), "ngăn kéo câu trả lời đầy đủ");
alice.click('#drawer [data-a="close"]');
alice.click('#view button[data-v="one"]');
assert.ok(!alice.$("#indOne").classList.contains("hidden") && alice.text("#indOne").includes("1 / 1"), "xem từng người");
alice.click('.stab button[data-tab="sum"]');
alice.$("#fq").value = saved[0].id; alice.$("#fq").dispatchEvent(new alice.w.Event("change"));
await alice.waitFor(() => alice.$("#fv option"), "chọn giá trị lọc");
alice.$("#fv").value = "Năm 1"; alice.$("#fv").dispatchEvent(new alice.w.Event("change"));
await alice.waitFor(() => alice.text("#stats").includes("Không có câu trả lời nào khớp"), "lọc Năm 1 → 0");
alice.click('.stab button[data-tab="ai"]');
assert.match(alice.text("#hrNote"), /nguy cơ nghỉ việc/);
alice.click("#btnAnalyze");
await alice.waitFor(() => alice.text("#report").includes("Tóm tắt kiểm thử."), "báo cáo AI");
assert.ok(alice.$('#report a[data-ev="C1"]'), "mã bằng chứng C1");
assert.ok(alice.$("#report .risk"), "khối nguy cơ nghỉ việc");
ok("kết quả: KPI, đổi kiểu biểu đồ, phản hồi cá nhân (bảng, ngăn kéo, từng người), lọc, phân tích AI nhân sự");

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

// Bao cao + admin
await bob.open(`/s/${v2}`);
await bob.waitFor(() => !bob.$("#surveyView").classList.contains("hidden"), "mở v2");
bob.click("#btnReport"); bob.type("#reason", "Nội dung thử nghiệm báo cáo"); bob.click("#btnSendReport");
await bob.waitFor(() => bob.$("#btnReport").disabled, "đã gửi báo cáo");
await alice.open("/admin");
await alice.waitFor(() => alice.text("main").includes("Chỉ quản trị viên"), "người thường bị chặn khỏi trang admin");
await admin.open("/admin");
await admin.waitFor(() => admin.text("#kpis").includes("Người dùng"), "admin tổng quan");
assert.match(admin.text(".ab"), /Quản trị/);
admin.click('.stab button[data-tab="reports"]');
await admin.waitFor(() => admin.text("#reports").includes("Nội dung thử nghiệm báo cáo"), "danh sách báo cáo");
admin.click('#reports [data-act="hide"]');
await admin.waitFor(() => db("SELECT hidden FROM surveys WHERE id = ?", v2).hidden === 1, "ẩn khảo sát");
admin.click('.stab button[data-tab="users"]');
await admin.waitFor(() => admin.text("#users").includes("bob@test.vn"), "danh sách người dùng");
const bobRow = [...admin.d.querySelectorAll("#users tr")].find(tr => tr.textContent.includes("bob@test.vn"));
bobRow.querySelector('[data-k="quota_gen"]').value = "3";
bobRow.querySelector('[data-k="quota_gen"]').dispatchEvent(new admin.w.Event("change", { bubbles: true }));
await admin.waitFor(() => db("SELECT quota_gen FROM users WHERE email = 'bob@test.vn'").quota_gen === 3, "đặt hạn mức");
bobRow.querySelector("[data-lock]").click();
await admin.waitFor(() => db("SELECT locked FROM users WHERE email = 'bob@test.vn'").locked === 1, "khóa Bob");
ok("báo cáo vi phạm → admin ẩn khảo sát, chỉnh hạn mức, khóa tài khoản; người thường không vào được trang admin");

// Dang xuat
await alice.open("/dashboard");
await alice.waitFor(() => alice.$("#navLogout"), "nút đăng xuất");
alice.click("#navLogout");
await alice.waitFor(() => !alice.jar.ks_sess, "đăng xuất");
ok("đăng xuất");

const errs = [alice, bob, admin, guest].flatMap(b => b.errors);
assert.deepEqual(errs, [], "không có lỗi JavaScript trên trang");
console.log("\nKhông có lỗi JavaScript nào trên các trang. Tất cả kiểm thử giao diện đều đạt.");
process.exit(0);
