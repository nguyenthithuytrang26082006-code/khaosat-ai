// Kiem thu giao dien bang trinh duyet that (Playwright + Chromium) tren may, khong can Cloudflare.
//   npm run e2e      (can: playwright da cai san; khong nam trong `npm test`)
// May chu trong tien trinh: phuc vu public/ (URL gon, /s/:id) va chuyen /api/* vao router that
// voi D1 gia lap bang node:sqlite va Groq gia lap.
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, extname } from "node:path";
import assert from "node:assert/strict";
import { handle } from "../src/app.js";
import { hashPassword } from "../src/auth.js";

let chromium;
try {
  const req = createRequire(import.meta.url);
  try { ({ chromium } = req("playwright")); }
  catch { ({ chromium } = createRequire(join(process.env.NODE_PATH || "", "x.js"))("playwright")); }
} catch { console.log("Bỏ qua e2e: chưa cài playwright."); process.exit(0); }

class Stmt {
  constructor(db, sql, p = []) { this.db = db; this.sql = sql; this.p = p; }
  bind(...p) { return new Stmt(this.db, this.sql, p.map(v => v === undefined ? null : v)); }
  async first(c) { const r = this.db.prepare(this.sql).get(...this.p); return r ? (c ? r[c] : { ...r }) : null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.p).map(r => ({ ...r })) }; }
  async run() { const i = this.db.prepare(this.sql).run(...this.p); return { meta: { changes: i.changes, last_row_id: Number(i.lastInsertRowid) } }; }
}
class D1 {
  constructor() { this.db = new DatabaseSync(":memory:"); }
  prepare(s) { return new Stmt(this.db, s); }
  async batch(st) { this.db.exec("BEGIN"); try { const o = []; for (const s of st) o.push(await s.run()); this.db.exec("COMMIT"); return o; } catch (e) { this.db.exec("ROLLBACK"); throw e; } }
}
const MOCK = "https://mock.groq.test/openai/v1";
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init = {}) => {
  if (!String(url).startsWith(MOCK)) return realFetch(url, init);
  const body = JSON.parse(init.body), props = body.response_format.json_schema.schema.properties;
  const out = props.labels ? { labels: [{ id: "q2", metric: "sat", reverse: false }, { id: "q3", metric: "turnover", reverse: true }] }
    : { summary: "Tóm tắt.", limitations: "", highlights: [], issues: [], positives: [], notable: [], recommendations: [] };
  return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }),
    { headers: { "x-ratelimit-remaining-tokens": "7000", "x-ratelimit-reset-tokens": "1s", "x-ratelimit-limit-tokens": "8000" } }));
};
const env = { DB: new D1(), APP_SECRET: "e2e", GROQ_API_KEY: "gsk_test", GROQ_URL: MOCK, MAIL_OUTBOX: [] };
await handle(new Request("https://x.test/api/topics"), env);
await env.DB.prepare("INSERT INTO users (email, name, pass_hash, username, role, terms_at, created) VALUES (?, ?, ?, ?, ?, 1, 1)")
  .bind("@adm", "Quản trị", await hashPassword("Admin-pass-1"), "Admin_e2e", "admin").run();

const PUB = new URL("../public/", import.meta.url).pathname;
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
const server = createServer(async (rq, rs) => {
  const u = new URL(rq.url, "http://localhost");
  if (u.pathname.startsWith("/api/")) {
    const chunks = []; for await (const c of rq) chunks.push(c);
    const headers = new Headers({ "cf-connecting-ip": "10.9.9." + (1 + Number(rq.headers["x-test-ip"] || 1)) });
    for (const k of ["cookie", "content-type"]) if (rq.headers[k]) headers.set(k, rq.headers[k]);
    const body = chunks.length && !["GET", "HEAD"].includes(rq.method) ? Buffer.concat(chunks) : undefined;
    const r = await handle(new Request("https://khaosat.test" + u.pathname + u.search, { method: rq.method, headers, body }), env);
    const out = {}; for (const [k, v] of r.headers) if (k !== "set-cookie") out[k] = v;
    out["set-cookie"] = r.headers.getSetCookie().map(c => c.replace(/;\s*Secure/i, ""));
    rs.writeHead(r.status, out); return rs.end(Buffer.from(await r.arrayBuffer()));
  }
  let p = u.pathname.startsWith("/s/") ? "/answer" : u.pathname;
  let f = join(PUB, p); if (!extname(f)) f += ".html"; if (p === "/") f = join(PUB, "index.html");
  if (!existsSync(f)) { rs.writeHead(404); return rs.end("404"); }
  rs.writeHead(200, { "content-type": MIME[extname(f)] || "application/octet-stream" }); rs.end(readFileSync(f));
});
await new Promise(r => server.listen(0, r));
const BASE = "http://localhost:" + server.address().port;

let pass = 0;
const ok = (m) => { pass++; console.log("  ✓", m); };
const browser = await chromium.launch();
const errors = [];
async function newPage(ctx) {
  await ctx.route(u => !/^http:\/\/localhost/.test(u.href), r => r.abort());
  const pg = await ctx.newPage();
  pg.on("pageerror", e => errors.push(pg.url() + " " + e.message));
  pg.on("console", m => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(pg.url() + " " + m.text()); });
  pg.on("dialog", d => d.accept());
  return pg;
}
const api = (pg, path, body, method = "POST") => pg.evaluate(async ([p, b, m]) => {
  const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, body: m === "GET" ? undefined : JSON.stringify(b || {}) });
  return { status: r.status, data: await r.json().catch(() => null) };
}, [path, body, method]);
const QS = [
  { id: "q1", question: "Bạn thuộc phòng nào?", type: "single_choice", options: ["IT", "Kế toán"], required: true },
  { id: "q2", question: "Bạn hài lòng với công việc?", type: "scale", scale: ["Rất tệ", "Rất tốt"], required: true },
  { id: "q3", question: "Bạn có định nghỉ việc?", type: "single_choice", options: ["Có", "Không"] },
];

try {
  // ---- 1. Dang ky / dang nhap / phan quyen -------------------------------------
  const ctx = await browser.newContext(); const pg = await newPage(ctx);
  await pg.goto(BASE + "/dashboard");
  await pg.waitForURL(/\/login/);
  ok("khách vào /dashboard bị chuyển sang /login");
  await pg.goto(BASE + "/register");
  await pg.fill("#name", "Lan HR"); await pg.fill("#email", "lan@e2e.vn"); await pg.fill("#password", "matkhau123");
  await pg.fill("#password2", "matkhau123"); await pg.check("#terms"); await pg.click("#btn");
  // Dang ky xong: kiem tra email -> mo link xac minh trong email -> bam nut -> dang nhap
  await pg.waitForSelector("#sent #btnResend", { timeout: 10000 });
  const vm = env.MAIL_OUTBOX.findLast(x => x.to === "lan@e2e.vn");
  await pg.goto(BASE + new URL(vm.text.match(/https?:\/\/\S+/)[0]).pathname + new URL(vm.text.match(/https?:\/\/\S+/)[0]).search);
  await pg.click("#btn");
  await pg.waitForURL(u => !/verify/.test(u.pathname), { timeout: 10000 }).catch(async e => { throw new Error(e.message + " | " + await pg.locator("body").innerText()); });
  ok("đăng ký tài khoản mới qua giao diện + xác minh email");
  await pg.goto(BASE + "/admin");
  await pg.waitForURL(u => !/\/admin/.test(u.pathname), { timeout: 10000 }).catch(() => {});
  assert.ok(!(await pg.locator(".stab").count()), "người thường không thấy trang admin");
  ok("người thường không vào được /admin");
  await api(pg, "/api/logout"); await pg.goto(BASE + "/login");
  await pg.fill("#email", "lan@e2e.vn"); await pg.fill("#password", "sai-mat-khau"); await pg.click("#btn");
  await pg.waitForTimeout(500); assert.ok(/\/login/.test(pg.url()));
  await pg.fill("#password", "matkhau123"); await pg.click("#btn");
  await pg.waitForURL(u => !/\/login/.test(u.pathname), { timeout: 10000 });
  ok("đăng nhập: sai mật khẩu bị từ chối, đúng thì vào được");

  // ---- 2. Tao + sua khao sat ----------------------------------------------------
  const mk = async (title, topic) => {
    const { data: { id } } = await api(pg, "/api/surveys", { title });
    const r = await api(pg, `/api/surveys/${id}`, { title, topic, visibility: "public", questions: QS, audience: "Toàn công ty", invited: 4 }, "PUT");
    assert.equal(r.status, 200, JSON.stringify(r.data)); return id;
  };
  const s1 = await mk("Khảo sát nghỉ việc Q1", "nghi_viec");
  await pg.goto(`${BASE}/edit?id=${s1}`);
  await pg.waitForSelector("#title");
  await pg.waitForFunction(() => document.querySelector("#title").value.length > 0);
  assert.equal(await pg.inputValue("#title"), "Khảo sát nghỉ việc Q1");
  const code = await pg.textContent("#codeShow"); assert.match(code, /HR-RET-001/);
  await pg.fill("#title", "Khảo sát nghỉ việc Q1 (sửa)"); await pg.fill("#department", "Kỹ thuật");
  await pg.click("#btnLabels"); await pg.waitForSelector("#labOk:not(:empty)", { timeout: 10000 });
  let got;
  for (let i = 0; i < 40; i++) { got = (await api(pg, `/api/surveys/${s1}`, null, "GET")).data; if (got.title.endsWith("(sửa)") && got.questions.some(q => q.reverse)) break; await pg.waitForTimeout(250); }
  got = (await api(pg, `/api/surveys/${s1}`, null, "GET")).data;
  assert.equal(got.title, "Khảo sát nghỉ việc Q1 (sửa)"); assert.equal(got.department, "Kỹ thuật");
  assert.equal(got.questions.find(q => q.id === "q3").reverse, true);
  assert.equal(got.questions.find(q => q.id === "q2").metric, "sat");
  ok("sửa nháp: tiêu đề/phòng ban tự lưu, AI gợi ý nhãn (hài lòng, nghỉ việc đảo chiều) được lưu");
  // Mac dinh bat buoc dang nhap; khao sat nay cho khach tra loi -> bo chon trong trinh soan (tu luu)
  assert.equal(await pg.isChecked("#require_login"), true, "mặc định bắt buộc đăng nhập");
  await pg.uncheck("#require_login"); await pg.waitForTimeout(1800);
  assert.equal((await api(pg, `/api/surveys/${s1}`, null, "GET")).data.require_login, 0, "bỏ chọn được lưu");
  await pg.click("#btnPublish");
  await pg.waitForURL(/share/, { timeout: 10000 });
  got = (await api(pg, `/api/surveys/${s1}`, null, "GET")).data; assert.equal(got.status, "published");
  ok("đăng khảo sát");

  // ---- 3. Khach tra loi khong dang nhap ----------------------------------------
  const gctx = await browser.newContext(); const gp = await newPage(gctx);
  await gp.goto(`${BASE}/s/${s1}`);
  await gp.waitForSelector("#btnSubmit");
  await gp.locator("label", { hasText: "IT" }).first().click();
  await gp.locator("[data-v='5'], .scale button, .scale label").last().click();
  await gp.click("#btnSubmit");
  await gp.waitForFunction(() => /cảm ơn|Cảm ơn|đã gửi/i.test(document.body.innerText), null, { timeout: 10000 });
  const n = (await api(pg, `/api/surveys/${s1}/results`, null, "GET")).data;
  assert.equal(n.n ?? n.total ?? n.count, 1);
  ok("khách không đăng nhập trả lời được; chủ khảo sát thấy 1 phản hồi");

  // ---- 4. Dashboard: loc, luu tru, khoi phuc, xoa -------------------------------
  const s2 = await mk("Khảo sát lương thưởng", "luong_thuong");
  await pg.goto(BASE + "/dashboard"); await pg.waitForSelector(".item[data-id]");
  assert.equal(await pg.locator(".item[data-id]").count(), 2);
  await pg.fill("#fText", "HR-RET-001"); await pg.waitForTimeout(200);
  assert.equal(await pg.locator(".item[data-id]").count(), 1);
  await pg.fill("#fText", ""); await pg.selectOption("#fTopic", "luong_thuong"); await pg.waitForTimeout(200);
  assert.equal(await pg.locator(".item[data-id]").count(), 1);
  await pg.selectOption("#fTopic", ""); await pg.selectOption("#fStatus", "draft"); await pg.waitForTimeout(200);
  assert.equal(await pg.locator(".item[data-id]").count(), 1);
  ok("danh sách khảo sát: tìm theo mã, lọc theo chủ đề và trạng thái");
  await pg.selectOption("#fStatus", "published"); await pg.waitForTimeout(200);
  await pg.locator(`.item[data-id="${s1}"] summary`).click();
  await pg.click(`[data-arch="do"][data-id="${s1}"], [data-arch][data-id="${s1}"]`);
  await pg.waitForTimeout(500);
  assert.equal((await api(pg, `/api/surveys/${s1}`, null, "GET")).data.status, "archived");
  const rs = await api(pg, `/api/public/surveys/${s1}/responses`, { answers: { q1: "IT", q2: 3 } });
  assert.notEqual(rs.status, 200); ok("lưu trữ: khảo sát ngừng nhận trả lời");
  await pg.selectOption("#fStatus", "archived"); await pg.waitForTimeout(200);
  await pg.locator(`.item[data-id="${s1}"] summary`).click();
  await pg.click(`[data-arch="un"][data-id="${s1}"]`); await pg.waitForTimeout(500);
  assert.equal((await api(pg, `/api/surveys/${s1}`, null, "GET")).data.status, "closed");
  assert.equal((await api(pg, `/api/surveys/${s1}/results`, null, "GET")).data.n ?? 1, 1);
  ok("khôi phục: về trạng thái đã đóng, phản hồi vẫn còn");
  await pg.selectOption("#fStatus", "all").catch(() => pg.selectOption("#fStatus", ""));
  await pg.waitForTimeout(200);
  await pg.locator(`.item[data-id="${s2}"] summary`).click();
  await pg.click(`[data-del="${s2}"]`); await pg.waitForTimeout(500);
  assert.equal((await api(pg, `/api/surveys/${s2}`, null, "GET")).status, 404);
  ok("xóa bản nháp qua giao diện");

  // ---- 5. Tong quan + So sanh ---------------------------------------------------
  const s3 = await mk("Khảo sát nghỉ việc Q2", "nghi_viec");
  await api(pg, `/api/surveys/${s3}`, { require_login: false }, "PUT");   // khach tra loi
  await api(pg, `/api/surveys/${s3}/publish`, {});
  const g2 = await newPage(await browser.newContext());
  await g2.goto(BASE + "/privacy");
  for (const v of [2, 4]) await api(g2, `/api/public/surveys/${s3}/responses`, { answers: { q1: "IT", q2: v, q3: "Không" } }).catch(() => {});
  await pg.goto(BASE + "/overview"); await pg.waitForSelector(".tabs, [data-tab]");
  await pg.waitForTimeout(800);
  assert.ok((await pg.textContent("body")).includes("HR-RET"), "tổng quan liệt kê mã khảo sát");
  for (const t of await pg.locator("[data-tab]").all()) await t.click();
  ok("Dashboard tổng quan mở được, chuyển đủ 3 tab, không lỗi");
  await pg.goto(BASE + "/compare"); await pg.waitForSelector("select");
  await pg.selectOption("select >> nth=0", "nghi_viec"); await pg.waitForTimeout(500);
  const boxes = pg.locator("input[type=checkbox]"); assert.ok((await boxes.count()) >= 2);
  await boxes.nth(0).check(); await boxes.nth(1).check();
  await pg.getByRole("button", { name: /so sánh/i }).first().click(); await pg.waitForTimeout(1000);
  const cb = await pg.locator("body").innerText(); assert.ok(/hài lòng/i.test(cb), cb.slice(0, 800));
  ok("so sánh 2 khảo sát cùng chủ đề hiển thị chỉ số");

  // ---- 5b. Phan tich ket qua -> luu thanh khao sat co ma ---------------------------
  await pg.goto(BASE + "/analyze"); await pg.waitForSelector("#dz");
  await pg.waitForFunction(() => typeof TAX !== "undefined" && TAX);
  await pg.evaluate(() => {
    const rows = [["Phòng", "Bạn hài lòng với công việc?", "Góp ý"], ["IT", "Hài lòng", "Tốt"], ["IT", "Rất hài lòng", ""], ["Kế toán", "Không hài lòng", "Lương thấp"]];
    TABLE = FileImport.parseTable(rows); COLS = FileImport.infer(TABLE); FILE_NAME = "ketqua.xlsx";
    const a = FileImport.analyze(TABLE, COLS, {});
    IMPORT = { table: TABLE, cols: COLS, a };
    renderResult({ n: a.n, stats: a.stats.map(({ texts, ...r }) => r), sections: [], overall: a.overall, segments: null, skipped: [], filename: FILE_NAME, model: "m", at: 1,
      summary: { summary: "Tóm tắt", highlights: [], issues: [], positives: [], notable: [], recommendations: [], topic: "luong_thuong" }, usage: { tokens: 0, calls: 0 } });
  });
  await pg.waitForSelector("#savePanel");
  assert.equal(await pg.inputValue("#svTopic"), "luong_thuong", "AI gợi ý chủ đề được chọn sẵn");
  await pg.fill("#svInvited", "10"); await pg.click("#svBtn");
  await pg.waitForFunction(() => /Đã lưu thành khảo sát/.test(document.body.innerText), null, { timeout: 10000 });
  assert.match(await pg.locator("#result").innerText(), /HR-COB-\d{3}/);
  await pg.goto(BASE + "/dashboard"); await pg.waitForSelector(".item[data-id]");
  assert.ok((await pg.locator("body").innerText()).includes("ketqua"), "khảo sát nhập xuất hiện trong danh sách");
  ok("phân tích file → lưu thành khảo sát có mã, hiện trong 'Khảo sát của tôi'");

  // ---- 6. Admin: danh muc ------------------------------------------------------
  const actx = await browser.newContext(); const ap = await newPage(actx);
  await ap.goto(BASE + "/login"); await ap.fill("#email", "Admin_e2e"); await ap.fill("#password", "Admin-pass-1"); await ap.click("#btn");
  await ap.waitForURL(u => !/login/.test(u.pathname), { timeout: 10000 });
  await ap.goto(BASE + "/admin"); await ap.waitForSelector(".stab button[data-tab]");
  await ap.click(".stab button[data-tab='taxo']"); await ap.waitForTimeout(800);
  assert.ok((await ap.textContent("#taxo")).includes("HR"));
  ok("admin mở được tab Danh mục (lĩnh vực/chủ đề)");

  // ---- 7. Chuc nang cu: trang chu, tim kiem, tao tu mau ------------------------
  await pg.goto(BASE + "/"); await pg.waitForTimeout(800);
  for (const p of ["/create", "/account", "/analyze", "/my-feedback", "/privacy"]) {
    await pg.goto(BASE + p); await pg.waitForTimeout(400);
    assert.ok((await pg.textContent("body")).length > 50, p);
  }
  ok("các trang cũ (trang chủ, tạo, tài khoản, phân tích, góp ý, quyền riêng tư) vẫn mở được");

  assert.deepEqual(errors, [], "Lỗi JS trên trình duyệt:\n" + errors.join("\n"));
  ok("không có lỗi JavaScript trong suốt phiên");
  console.log(`\nTất cả ${pass} kiểm thử giao diện đều đạt`);
} catch (e) {
  console.error("\n✗ THẤT BẠI:", e.message); process.exitCode = 1;
} finally { await browser.close(); server.close(); }