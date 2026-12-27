// Router API (Cloudflare Pages Functions).
// Vai tro: Khach (chua dang nhap) | Nguoi dung | HR (tao hop thu gop y) | Admin. Vai tro luu o cot users.role.
import { HttpError, json, readJson, now, randomHex, sha256, vnDay, cookies, randomToken, isHttps } from "./http.js";
import { ensureSchema } from "./db.js";
import { hashPassword, verifyPassword, DUMMY_HASH, normEmail, USERNAME_RE, usernameEmail, createSession, sessionCookie,
  currentUser, requireUser, requireAdmin, ipKey, countHits, addHit, limit, createEmailToken, useEmailToken } from "./auth.js";
import { mailEnabled, sendMail, verifyMail, resetMail, googleOnlyMail, surveyInvitationMail } from "./mail.js";
import { TOPICS, TOPIC_INFO, FIELDS, activeTopics, isActiveTopic, CHOICE_TYPES, NUMERIC_TYPES, searchNorm, validateMeta, assertPublishable, cleanAnswers } from "./questions.js";
import { loadTaxonomy, nextCode, codePrefix, adminTaxonomy } from "./taxonomy.js";
import { buildDashboard, MAX_RESPONSES } from "./dashboard.js";
import { autoMetric } from "./metrics.js";
import { suggestLabels } from "./labels.js";
import { buildCompare, compareSummary, setCriteria } from "./compare.js";
import { validateQuestions, REVERSIBLE } from "./questions.js";
import { config, listModels, LLMError, WaitSignal, chainLeft, chainOf, dailyLeft } from "./llm.js";
import { suggestQuestions, computeStats, analyzeOpenText, summarize } from "./survey.js";
import { surveyFromFile, analyzeFile, cleanTexts, FILE_LIMITS } from "./fileanalysis.js";
import { roundSummary, applyAnalysisEdit } from "./insights.js";
import { TEMPLATES, TOPIC_EN } from "./templates.js";
import { googleEnabled, googleStart, googleCallback, redirect } from "./google.js";
import { handleFeedback } from "./feedback.js";

const DEFAULT_QUOTA = { gen: 10, ana: 10, ana_user: 5 }; // ana = HR, ana_user = nguoi dung thuong
const PAGE_SIZE = 20;

// ------------------------------------------------------------ khao sat ----
async function loadSurvey(db, id) {
  if (!/^[a-f0-9]{10}$/.test(id || "")) return null;
  const s = await db.prepare(
    `SELECT s.*, u.name AS owner_name, u.locked AS owner_locked FROM surveys s JOIN users u ON u.id = s.owner_id WHERE s.id = ?`)
    .bind(id).first();
  if (!s) return null;
  s.questions = JSON.parse(s.questions);
  s.anonymous = !!s.anonymous;
  s.hidden = !!s.hidden;
  return s;
}

async function mustLoad(db, id) {
  const s = await loadSurvey(db, id);
  if (!s) throw new HttpError(404, "Không tìm thấy khảo sát.");
  return s;
}

const isOwner = (u, s) => !!u && u.id === s.owner_id;
const canManage = (u, s) => isOwner(u, s) || !!u?.is_admin;

function assertOwner(u, s) {
  if (!isOwner(u, s)) throw new HttpError(403, "Chỉ người tạo khảo sát mới được làm việc này.");
}
function assertManage(u, s) {
  if (!canManage(u, s)) throw new HttpError(403, "Bạn không có quyền với khảo sát này.");
}

const topicLabel = (t) => TOPICS[t] || TOPICS.khac;
const fieldOf = (t) => { const i = TOPIC_INFO[t] || TOPIC_INFO.khac || {}; return { field: i.field || "khac", field_label: i.field_label || "" }; };
const withTaxo = (r) => ({ ...r, topic_label: topicLabel(r.topic), ...fieldOf(r.topic) });
const searchText = (s) => searchNorm(`${s.title} ${s.description} ${s.code || ""}`);

async function getResponses(db, id) {
  const { results } = await db.prepare("SELECT answers FROM responses WHERE survey_id = ? ORDER BY id").bind(id).all();
  return results.map(r => JSON.parse(r.answers));
}

// Nguoi tra loi KHONG dang nhap: nhan dien bang cookie ngau nhien tren trinh duyet (khong luu ten/email).
// user_id luu so AM rieng cho (khao sat, trinh duyet) nen UNIQUE (survey_id, user_id) van chan tra loi 2 lan tren cung trinh duyet.
const GUEST_COOKIE = "ks_guest";
const guestToken = (request) => { const t = cookies(request)[GUEST_COOKIE]; return t && /^[A-Za-z0-9_-]{20,64}$/.test(t) ? t : null; };
async function guestUserId(env, token, surveyId) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${env.APP_SECRET || "khaosat"}|guest|${token}|${surveyId}`)));
  let n = 0; for (let i = 0; i < 6; i++) n = n * 256 + d[i];   // 48 bit < 2^53
  return -(n + 1);
}
const guestCookie = (request, token) => `${GUEST_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${365 * 86400}${isHttps(request) ? "; Secure" : ""}`;
const GUEST_LABEL = "Khách (không đăng nhập)";

// Loc theo ngay (gio Viet Nam): "YYYY-MM-DD" -> moc giay; sai dinh dang -> loi 400
function dayStart(v, name) {
  if (v === null || v === undefined || v === "") return null;
  const t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00+07:00`) : NaN;
  if (!Number.isFinite(t)) throw new HttpError(400, `Ngày "${name}" không hợp lệ (cần dạng năm-tháng-ngày).`);
  return Math.floor(t / 1000);
}
async function getResponsesRange(db, id, from, to) {
  const { results } = await db.prepare("SELECT answers FROM responses WHERE survey_id = ? AND created >= ? AND created < ? ORDER BY id")
    .bind(id, from ?? 0, to ?? 4e9).all();
  return results.map(r => JSON.parse(r.answers));
}

// Han chot: khao sat da qua closes_at -> chuyen sang "da dong" (lam luoi, khi co request lien quan; khong can tac vu dinh ky)
const closeExpired = (db) => db.prepare(`UPDATE surveys SET status = 'closed', closed_at = closes_at, updated = ?
  WHERE status = 'published' AND closes_at IS NOT NULL AND closes_at <= ?`).bind(now(), now()).run();
const MAX_DEADLINE_DAYS = 366;
function parseDeadline(v) {
  if (v === null || v === undefined || v === "") return null;
  const t = Math.floor(Number(v));
  if (!Number.isFinite(t) || t < now() + 60) throw new HttpError(400, "Hạn chót phải là một thời điểm trong tương lai.");
  if (t > now() + MAX_DEADLINE_DAYS * 86400) throw new HttpError(400, "Hạn chót tối đa 1 năm kể từ hôm nay.");
  return t;
}

const countResponses = async (db, id) =>
  (await db.prepare("SELECT COUNT(*) AS n FROM responses WHERE survey_id = ?").bind(id).first())?.n || 0;

// ------------------------------------------------------------- han muc ----
function quotaLimit(env, user, kind) {
  if (user.is_admin) return null; // khong gioi han
  const own = kind === "gen" ? user.quota_gen : user.quota_ana;
  if (own !== null && own !== undefined) return own;
  return defaultQuota(env, kind, user.is_hr);
}

// Muc mac dinh (khi admin chua dat rieng): phan tich AI chia theo vai tro (HR / nguoi dung thuong), goi y cau hoi dung chung
function defaultQuota(env, kind, hr) {
  if (kind === "gen") return parseInt(env.QUOTA_GEN, 10) || DEFAULT_QUOTA.gen;
  return hr ? parseInt(env.QUOTA_ANA, 10) || DEFAULT_QUOTA.ana : parseInt(env.QUOTA_ANA_USER, 10) || DEFAULT_QUOTA.ana_user;
}

async function usageToday(db, userId) {
  const { results } = await db.prepare("SELECT kind, count, tokens FROM ai_usage WHERE user_id = ? AND day = ?").bind(userId, vnDay()).all();
  const out = { gen: { count: 0, tokens: 0 }, ana: { count: 0, tokens: 0 } };
  for (const r of results) out[r.kind] = { count: r.count, tokens: r.tokens };
  return out;
}

async function quotaInfo(db, env, user) {
  const u = await usageToday(db, user.id);
  return { gen: { used: u.gen.count, limit: quotaLimit(env, user, "gen") }, ana: { used: u.ana.count, limit: quotaLimit(env, user, "ana") } };
}

async function assertQuota(db, env, user, kind) {
  const q = (await quotaInfo(db, env, user))[kind];
  if (q.limit !== null && q.used >= q.limit) {
    throw new HttpError(429, kind === "gen"
      ? `Bạn đã dùng hết ${q.limit} lượt AI gợi ý câu hỏi hôm nay. Hãy thử lại vào ngày mai hoặc tạo câu hỏi thủ công.`
      : `Bạn đã dùng hết ${q.limit} lượt phân tích AI hôm nay. Hãy thử lại vào ngày mai.`);
  }
}

async function addUsage(db, userId, kind, count, tokens) {
  await db.prepare(`INSERT INTO ai_usage (user_id, day, kind, count, tokens) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT (user_id, day, kind) DO UPDATE SET count = count + excluded.count, tokens = tokens + excluded.tokens`)
    .bind(userId, vnDay(), kind, count, tokens).run();
}

// Moi lan phan tich = 1 "run" (tinh 1 luot); cac buoc trong run bi gioi han so lan goi AI
async function checkRun(db, runId, s, user) {
  const run = await db.prepare("SELECT * FROM analysis_runs WHERE id = ?").bind(String(runId || "")).first();
  if (!run || run.survey_id !== s.id || run.user_id !== user.id || run.created < now() - 3600) {
    throw new HttpError(400, "Phiên phân tích không hợp lệ hoặc đã hết hạn. Hãy bấm phân tích lại.");
  }
  const maxSteps = s.questions.filter(q => q.type === "open_text").length * 2 + 3;
  if (run.steps >= maxSteps) throw new HttpError(429, "Phiên phân tích đã dùng quá số bước cho phép. Hãy bấm phân tích lại.");
  return run;
}

// Phien phan tich file ket qua (khong gan voi khao sat nao): survey_id = "file:<id nguoi dung>"
const FILE_MAX_STEPS = FILE_LIMITS.openQuestions + 3;
async function checkFileRun(db, runId, user) {
  const run = await db.prepare("SELECT * FROM analysis_runs WHERE id = ?").bind(String(runId || "")).first();
  if (!run || run.survey_id !== `file:${user.id}` || run.user_id !== user.id || run.created < now() - 3600) {
    throw new HttpError(400, "Phiên phân tích không hợp lệ hoặc đã hết hạn. Hãy bấm phân tích lại.");
  }
  if (run.steps >= FILE_MAX_STEPS) throw new HttpError(429, "Phiên phân tích đã dùng quá số bước cho phép. Hãy bấm phân tích lại.");
  return run;
}

// Chay mot buoc AI trong run: chi tinh buoc khi thuc su goi AI (khong tinh khi phai cho gioi han)
async function runStep(db, run, user, fn) {
  await db.prepare("UPDATE analysis_runs SET steps = steps + 1 WHERE id = ?").bind(run.id).run();
  const usage = { tokens: 0, calls: 0 };
  try {
    const result = await fn(usage);
    await addUsage(db, user.id, "ana", 0, usage.tokens);
    return { result, usage };
  } catch (e) {
    if (e instanceof WaitSignal) await db.prepare("UPDATE analysis_runs SET steps = steps - 1 WHERE id = ?").bind(run.id).run();
    if (usage.tokens) await addUsage(db, user.id, "ana", 0, usage.tokens);
    throw e;
  }
}

// Kiem tra han muc AI trong ngay (ca chuoi Gemini -> Groq) TRUOC khi bat dau mot luot phan tich, de khong dung giua chung.
// open: so cau hoi mo (moi cau ~1-2 lan goi nhom chu de); tom tat ~1 lan (Gemini) den ~4 lan (Groq chia phan).
async function assertAiBudget(db, cfg, llm, open) {
  const need = { calls: Math.ceil(open * 1.5) + 4, tokens: open * 6000 + 30000 };
  const left = await chainLeft(db, cfg, llm);
  const short = (left.calls !== null && need.calls > left.calls) || (left.tokens !== null && need.tokens > left.tokens);
  if (short) throw new HttpError(429, `Hôm nay không đủ hạn mức AI để phân tích (cần khoảng ${need.calls} lần gọi; còn ${left.calls ?? "không giới hạn"} lần` +
    `${left.tokens === null ? "" : `, ${Math.round(left.tokens / 1000)}k token`}). Hãy thử lại vào ngày mai.`);
}

// ---------------------------------------------------------- tien ich ----
const publicUser = (u, extra = {}) => (u ? { id: u.id, name: u.name, email: u.email, username: u.username, role: u.role,
  is_admin: u.is_admin, is_hr: u.is_hr, has_password: u.has_password, avatar: u.avatar || null, via: u.via, needs_terms: !u.terms_at, verified: !!u.verified, ...extra } : null);

const noMail = (env) => { if (!mailEnabled(env)) throw new HttpError(503, "Hệ thống hiện chưa bật gửi email nên chưa dùng được chức năng này.", "no_mail"); };

// Gui link xac minh email (24 gio, 1 lan). next: trang mo sau khi xac minh.
async function sendVerifyMail(env, request, db, u, next = "/dashboard") {
  const token = await createEmailToken(db, u.id, "verify");
  const link = `${new URL(request.url).origin}/verify?token=${token}${next && next !== "/dashboard" ? `&next=${encodeURIComponent(next)}` : ""}`;
  await sendMail(env, request, { to: u.email, ...verifyMail(u.name, link) });
}
// Chi chuyen huong ve duong dan noi bo (chong open redirect)
const safeNext = (n) => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/dashboard");

function filterResponses(responses, questions, fq, fv) {
  const q = questions.find(q => q.id === fq);
  if (!q || fv === null || fv === undefined || fv === "") return responses;
  if (q.type === "multiple_choice") return responses.filter(r => Array.isArray(r[fq]) && r[fq].includes(fv));
  if (NUMERIC_TYPES.includes(q.type)) return responses.filter(r => r[fq] === Number(fv));
  return responses.filter(r => r[fq] === fv);
}

const csvCell = (v) => {
  const t = Array.isArray(v) ? v.join("; ") : String(v ?? "");
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const fmtTime = (ts) => new Date((ts + 7 * 3600) * 1000).toISOString().replace("T", " ").slice(0, 19);

function likeTerms(q) {
  return searchNorm(q).split(" ").filter(Boolean).slice(0, 5).map(w => `%${w.replace(/[\\%_]/g, c => "\\" + c)}%`);
}

// -------------------------------------------------------------- routes ----
async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;
  const db = env.DB;
  if (!db) throw new HttpError(500, "Chưa gắn database D1 (binding DB).");
  await ensureSchema(db);
  await loadTaxonomy(db);
  if (/^\/api\/(search|public\/|my\/|surveys|admin\/)/.test(path)) await closeExpired(db);
  const cfg = config(env);
  const llm = { provider: cfg.defaultProvider, model: cfg.models[cfg.defaultProvider] };
  let m;

  // ======================= Tai khoan =======================
  if (path === "/api/me" && method === "GET") {
    const u = await currentUser(request, env);
    // Hop thu gop y: HR tao duoc; nguoi bi go quyen HR van quan ly duoc hop thu cu
    const boxes = u && !u.is_hr ? (await db.prepare("SELECT COUNT(*) AS n FROM fb_boxes WHERE owner_id = ?").bind(u.id).first()).n : 0;
    return json({ user: publicUser(u, u ? { can_feedback: u.is_hr || boxes > 0 } : {}), google: googleEnabled(env), mail: mailEnabled(env) });
  }

  // ---- Dang nhap Google ----
  if (path === "/api/auth/google/start" && method === "GET") {
    return googleStart(request, env, safeNext(url.searchParams.get("next")));
  }
  if (path === "/api/auth/google/callback" && method === "GET") {
    let g;
    try { g = await googleCallback(request, env); }
    catch (e) { if (e.oauth) return redirect(`/login?error=${e.oauth}`, { "Set-Cookie": e.clear }); throw e; }
    const { profile: p, clear } = g;
    let u = await db.prepare("SELECT id, locked, avatar, terms_at FROM users WHERE google_sub = ?").bind(p.sub).first();
    if (!u) {
      // Gmail da co tai khoan (dang ky bang mat khau) -> gop vao tai khoan cu
      u = await db.prepare("SELECT id, locked, avatar, terms_at, google_sub, email_verified FROM users WHERE email = ?").bind(p.email).first();
      if (u && u.google_sub) return redirect("/login?error=linked", { "Set-Cookie": clear });
      if (u) {
        // Google da xac minh chu email -> tai khoan coi nhu da xac minh. Neu tai khoan nay dang ky bang mat khau nhung CHUA tung
        // xac minh email thi co the do nguoi khac dang ky truoc bang email nay -> bo mat khau do (chu email dat lai sau neu can).
        const dropPw = u.email_verified === 0;
        await db.prepare(`UPDATE users SET google_sub = ?, avatar = COALESCE(avatar, ?), email_verified = 1${dropPw ? ", pass_hash = ''" : ""} WHERE id = ?`)
          .bind(p.sub, p.picture, u.id).run();
        if (dropPw) await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id).run();
      } else {
        const r = await db.prepare("INSERT INTO users (email, name, pass_hash, avatar, google_sub, created, email_verified) VALUES (?, ?, '', ?, ?, ?, 1)")
          .bind(p.email, p.name, p.picture, p.sub, now()).run();
        u = { id: r.meta.last_row_id, locked: 0, terms_at: null };
      }
    } else if (p.picture && p.picture !== u.avatar) {
      await db.prepare("UPDATE users SET avatar = ? WHERE id = ?").bind(p.picture, u.id).run();
    }
    if (u.locked) return redirect("/login?error=locked", { "Set-Cookie": clear });
    const token = await createSession(db, u.id, "google");
    const headers = new Headers({ Location: u.terms_at ? g.next : `/welcome?next=${encodeURIComponent(g.next)}`, "Cache-Control": "no-store" });
    headers.append("Set-Cookie", sessionCookie(request, token));
    headers.append("Set-Cookie", clear);
    return new Response(null, { status: 302, headers });
  }

  if (path === "/api/register" && method === "POST") {
    const ipk = `reg:${await ipKey(env, request)}`;
    await limit(db, ipk, 10, 3600, "Bạn đã đăng ký quá nhiều tài khoản. Vui lòng thử lại sau.");
    const b = await readJson(request);
    const name = String(b.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
    const email = normEmail(b.email);
    const password = String(b.password || "");
    if (name.length < 2) throw new HttpError(400, "Họ tên cần ít nhất 2 ký tự.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new HttpError(400, "Email không hợp lệ.");
    if (password.length < 8 || password.length > 200) throw new HttpError(400, "Mật khẩu cần từ 8 đến 200 ký tự.");
    if (b.accept_terms !== true) throw new HttpError(400, "Bạn cần đồng ý với Điều khoản sử dụng và Chính sách quyền riêng tư.");
    const exists = await db.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first();
    if (exists) throw new HttpError(409, "Email này đã được đăng ký.");
    // Tai khoan moi: chua xac minh (email_verified = 0) -> chua dang nhap duoc cho toi khi bam link trong email
    const mailOn = mailEnabled(env);   // chua co Brevo: email_verified = NULL (dang nhap duoc ngay; khi bat Brevo se duoc nhac xac minh)
    const r = await db.prepare("INSERT INTO users (email, name, pass_hash, terms_at, created, email_verified) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(email, name, await hashPassword(password), now(), now(), mailOn ? 0 : null).run();
    await addHit(db, ipk);
    if (!mailOn) {
      // Chua co Brevo: khong gui email, khong yeu cau xac minh -> dang nhap luon
      const token = await createSession(db, r.meta.last_row_id);
      return json({ verify: false, email }, 200, { "Set-Cookie": sessionCookie(request, token) });
    }
    await sendVerifyMail(env, request, db, { id: r.meta.last_row_id, name, email }, safeNext(b.next));
    return json({ verify: true, email });
  }

  // ---- Xac minh email / quen mat khau ----
  if (path === "/api/verify" && method === "POST") {
    const b = await readJson(request);
    const uid = await useEmailToken(db, b.token, "verify");
    if (!uid) throw new HttpError(400, "Link xác minh không hợp lệ hoặc đã hết hạn. Hãy đăng nhập để gửi lại email xác minh.", "bad_token");
    const u = await db.prepare("SELECT id, locked FROM users WHERE id = ?").bind(uid).first();
    if (!u) throw new HttpError(400, "Tài khoản không còn tồn tại.");
    await db.prepare("UPDATE users SET email_verified = 1 WHERE id = ?").bind(uid).run();
    if (u.locked) throw new HttpError(403, "Tài khoản của bạn đã bị quản trị viên khóa.");
    const token = await createSession(db, uid);   // bam link xong la dang nhap luon
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(request, token) });
  }

  // Gui lai email xac minh (chua dang nhap duoc vi chua xac minh). Luon tra loi giong nhau de khong do duoc email nao da dang ky.
  if (path === "/api/verify/resend" && method === "POST") {
    noMail(env);
    const b = await readJson(request);
    const email = normEmail(b.email);
    const ipk = `vres:${await ipKey(env, request)}`, ek = `vres-email:${await sha256(email)}`;
    await limit(db, ipk, 10, 3600, "Bạn đã yêu cầu gửi lại quá nhiều lần. Vui lòng thử lại sau.");
    await limit(db, ek, 3, 3600, "Email này đã được gửi lại nhiều lần. Hãy kiểm tra cả mục Thư rác, hoặc thử lại sau 1 giờ.");
    await addHit(db, ipk); await addHit(db, ek);
    const u = await db.prepare("SELECT id, name, email, email_verified FROM users WHERE email = ? AND username IS NULL").bind(email).first();
    if (u && u.email_verified !== 1) await sendVerifyMail(env, request, db, u, safeNext(b.next));
    return json({ ok: true });
  }

  if (path === "/api/password/forgot" && method === "POST") {
    noMail(env);
    const b = await readJson(request);
    const email = normEmail(b.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new HttpError(400, "Email không hợp lệ.");
    const ipk = `forgot:${await ipKey(env, request)}`, ek = `forgot-email:${await sha256(email)}`;
    await limit(db, ipk, 10, 3600, "Bạn đã yêu cầu quá nhiều lần. Vui lòng thử lại sau.");
    await limit(db, ek, 3, 3600, "Email này đã được gửi link nhiều lần. Hãy kiểm tra cả mục Thư rác, hoặc thử lại sau 1 giờ.");
    await addHit(db, ipk); await addHit(db, ek);
    const u = await db.prepare("SELECT id, name, email, pass_hash, locked FROM users WHERE email = ? AND username IS NULL").bind(email).first();
    if (u && !u.locked) {
      const origin = new URL(request.url).origin;
      if (u.pass_hash) {
        const link = `${origin}/reset?token=${await createEmailToken(db, u.id, "reset")}`;
        await sendMail(env, request, { to: u.email, ...resetMail(u.name, link) });
      } else await sendMail(env, request, { to: u.email, ...googleOnlyMail(u.name, `${origin}/login`) });   // tai khoan chi dung Google
    }
    // Khong cho biet email co tai khoan hay khong
    return json({ ok: true });
  }

  if (path === "/api/password/reset" && method === "POST") {
    const b = await readJson(request);
    const pw = String(b.password || "");
    if (pw.length < 8 || pw.length > 200) throw new HttpError(400, "Mật khẩu mới cần từ 8 đến 200 ký tự.");
    const uid = await useEmailToken(db, b.token, "reset");
    if (!uid) throw new HttpError(400, "Link đặt lại mật khẩu không hợp lệ hoặc đã hết hạn (link chỉ dùng được 1 lần, trong 30 phút). Hãy yêu cầu link mới.", "bad_token");
    const u = await db.prepare("SELECT id, locked FROM users WHERE id = ?").bind(uid).first();
    if (!u) throw new HttpError(400, "Tài khoản không còn tồn tại.");
    // Dat mat khau moi; nhan duoc link qua email = da xac minh email; dang xuat MOI phien cu; xoa cac link dat lai khac
    await db.batch([
      db.prepare("UPDATE users SET pass_hash = ?, email_verified = 1 WHERE id = ?").bind(await hashPassword(pw), uid),
      db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(uid),
      db.prepare("DELETE FROM email_tokens WHERE user_id = ? AND kind = 'reset'").bind(uid),
    ]);
    if (u.locked) throw new HttpError(403, "Mật khẩu đã được đổi, nhưng tài khoản của bạn đang bị quản trị viên khóa.");
    const token = await createSession(db, uid);
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(request, token) });
  }

  if (path === "/api/login" && method === "POST") {
    const b = await readJson(request);
    // O dang nhap nhan email HOAC ten dang nhap. Ten dang nhap phan biet hoa thuong (so sanh chinh xac).
    const ident = String(b.email ?? "").trim().slice(0, 200);
    const email = normEmail(ident);
    const ipk = `login:${await ipKey(env, request)}`, ek = `login-email:${await sha256(ident.includes("@") ? email : ident)}`;
    for (const k of [ipk, ek]) await limit(db, k, 10, 900, "Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 15 phút.");
    const u = ident.includes("@")
      ? await db.prepare("SELECT id, name, email, pass_hash, locked, email_verified FROM users WHERE email = ? AND username IS NULL").bind(email).first()
      : await db.prepare("SELECT id, name, email, pass_hash, locked, email_verified FROM users WHERE username = ?").bind(ident).first();
    const ok = await verifyPassword(String(b.password || ""), u?.pass_hash || DUMMY_HASH);
    if (!u || !ok) {
      await addHit(db, ipk); await addHit(db, ek);
      if (u && !u.pass_hash) throw new HttpError(401, "Tài khoản này đăng nhập bằng Google. Hãy bấm \"Đăng nhập bằng Google\".");
      throw new HttpError(401, "Tên đăng nhập / email hoặc mật khẩu không đúng.");
    }
    if (u.locked) throw new HttpError(403, "Tài khoản của bạn đã bị quản trị viên khóa.");
    // Dang ky moi chua bam link xac minh (tai khoan cu: email_verified = NULL van dang nhap duoc)
    if (u.email_verified === 0) throw new HttpError(403, "Email chưa được xác minh. Hãy mở email chúng tôi đã gửi (kiểm tra cả mục Thư rác) và bấm link xác minh.", "unverified");
    const token = await createSession(db, u.id);
    return json({ user: { id: u.id, name: u.name, email: u.email } }, 200,
      { "Set-Cookie": sessionCookie(request, token) });
  }

  if (path === "/api/logout" && method === "POST") {
    const u = await currentUser(request, env);
    if (u) await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(u.token)).run();
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(request, "", 0) });
  }

  // ======================= Cong khai =======================
  if (path === "/api/topics" && method === "GET") return json(activeTopics());
  if (path === "/api/taxonomy" && method === "GET") {
    return json(Object.entries(FIELDS).filter(([, f]) => f.active).map(([key, f]) => ({ key, code: f.code, label: f.label,
      topics: f.topics.filter(isActiveTopic).map(k => ({ key: k, code: TOPIC_INFO[k].code, label: TOPIC_INFO[k].label })) })));
  }

  if (path === "/api/templates" && method === "GET") {
    const { results } = await db.prepare("SELECT key, value FROM kv WHERE key LIKE 'tpl_used:%'").all();
    const used = Object.fromEntries(results.map(r => [r.key.slice(9), parseInt(r.value, 10) || 0]));
    const topicCode = (k) => { const i = TOPIC_INFO[k]; return i && FIELDS[i.field] ? `${FIELDS[i.field].code}-${i.code}` : ""; };
    const items = Object.values(TEMPLATES).map(t => ({ ...t, topic_label: topicLabel(t.topic), topic_code: topicCode(t.topic), topic_en: TOPIC_EN[t.topic] || "", used: used[t.key] || 0 }));
    // "Pho bien": 3 mau duoc dung nhieu nhat (it nhat 3 lan)
    const top = [...items].sort((a, b) => b.used - a.used).filter(t => t.used >= 3).slice(0, 3).map(t => t.key);
    return json(items.map(t => ({ ...t, popular: top.includes(t.key) })));
  }

  if (path === "/api/search" && method === "GET") {
    const user = await currentUser(request, env);
    const terms = likeTerms(url.searchParams.get("q") || "");
    const topic = TOPICS[url.searchParams.get("topic")] ? url.searchParams.get("topic") : "";
    const fieldKey = FIELDS[url.searchParams.get("field")] ? url.searchParams.get("field") : "";
    const inField = fieldKey ? FIELDS[fieldKey].topics : null;
    const sort = url.searchParams.get("sort") === "popular" ? "n DESC, s.published_at DESC" : "s.published_at DESC";
    const page = Math.max(0, parseInt(url.searchParams.get("page"), 10) || 0);
    const where = ["s.status = 'published'", "s.visibility = 'public'", "s.hidden = 0", "u.locked = 0",
      ...terms.map(() => "s.search_text LIKE ? ESCAPE '\\'"), ...(topic ? ["s.topic = ?"] : []),
      ...(inField ? [`s.topic IN (${inField.map(() => "?").join(",") || "''"})`] : [])];
    const { results } = await db.prepare(
      `SELECT s.id, s.code, s.title, s.description, s.topic, s.published_at, s.closes_at, s.anonymous, u.name AS owner_name,
              (SELECT COUNT(*) FROM responses r WHERE r.survey_id = s.id) AS n,
              EXISTS (SELECT 1 FROM responses r2 WHERE r2.survey_id = s.id AND r2.user_id = ?) AS answered
       FROM surveys s JOIN users u ON u.id = s.owner_id
       WHERE ${where.join(" AND ")} ORDER BY ${sort} LIMIT ? OFFSET ?`)
      .bind(user?.id || 0, ...terms, ...(topic ? [topic] : []), ...(inField || []), PAGE_SIZE + 1, page * PAGE_SIZE).all();
    return json({
      items: results.slice(0, PAGE_SIZE).map(r => ({ ...withTaxo(r), description: r.description.slice(0, 200),
        anonymous: !!r.anonymous, answered: !!r.answered })),
      more: results.length > PAGE_SIZE, page,
    });
  }

  m = /^\/api\/public\/surveys\/([a-f0-9]{10})(?:\/(responses|report))?$/.exec(path);
  if (m) {
    const [, id, sub] = m;
    const user = await currentUser(request, env);
    const s = await loadSurvey(db, id);
    if (!s || s.owner_locked) throw new HttpError(404, "Không tìm thấy khảo sát.");
    const owner = isOwner(user, s);
    if (s.status === "draft" && !owner) throw new HttpError(404, "Không tìm thấy khảo sát.");

    if (method === "GET" && !sub) {
      let successor = null;
      if (s.successor_id) {
        const nx = await db.prepare("SELECT id, status FROM surveys WHERE id = ?").bind(s.successor_id).first();
        if (nx && nx.status !== "draft") successor = nx.id;
      }
      const gt = user ? null : guestToken(request);
      const answered = user ? !!await db.prepare("SELECT 1 FROM responses WHERE survey_id = ? AND user_id = ?").bind(id, user.id).first()
        : gt ? !!await db.prepare("SELECT 1 FROM responses WHERE survey_id = ? AND user_id = ?").bind(id, await guestUserId(env, gt, id)).first() : false;
      const reported = user ? !!await db.prepare("SELECT 1 FROM reports WHERE survey_id = ? AND user_id = ?").bind(id, user.id).first() : false;
      return json({ id, code: s.code, title: s.title, description: s.description, topic_label: topicLabel(s.topic), ...fieldOf(s.topic), starts_at: s.starts_at, questions: s.questions,
        status: s.status, anonymous: s.anonymous, owner_name: s.owner_name, successor, preview: s.status === "draft", closes_at: s.closes_at,
        require_login: !!s.require_login,
        viewer: { logged_in: !!user, verified: !!user?.verified, is_owner: owner, answered, reported } });
    }
    if (method !== "POST") throw new HttpError(405, "Phương thức không hỗ trợ.");

    if (sub === "responses") {
      if (owner) throw new HttpError(403, "Bạn là người tạo khảo sát nên không thể tự trả lời. Hãy dùng chế độ Xem trước.");
      if (s.status !== "published" || (s.closes_at && s.closes_at <= now())) throw new HttpError(403, "Khảo sát này đã đóng, không nhận thêm câu trả lời.");
      if (s.starts_at && s.starts_at > now()) throw new HttpError(403, "Khảo sát chưa đến ngày bắt đầu nhận trả lời.");
      // Khao sat bat buoc dang nhap: chi tai khoan Google / email da xac minh / tai khoan do admin cap (1 nguoi = 1 tai khoan = 1 lan tra loi)
      if (s.require_login && !user) throw new HttpError(401, "Khảo sát này yêu cầu đăng nhập để trả lời (mỗi người chỉ trả lời 1 lần).", "login_required");
      if (s.require_login && !user.verified) throw new HttpError(403, "Khảo sát này yêu cầu tài khoản đã xác minh email. Hãy xác minh email (hoặc đăng nhập bằng Google) rồi trả lời.", "unverified");
      const body = await readJson(request);
      const answers = cleanAnswers(s.questions, body.answers);
      const d = parseInt(body.duration, 10);
      const duration = Number.isFinite(d) && d > 0 ? Math.min(d, 86400) : null; // do trinh duyet do, chi de tham khao
      // Khong dang nhap: dung cookie rieng cua trinh duyet; gioi han theo IP de chong spam (so lon vi ca van phong co the dung chung 1 IP)
      let rid = user?.id, token = null, setCookie = {};
      const hitKeys = [];
      if (!user) {
        const ipk = await ipKey(env, request);
        hitKeys.push(`guest:${ipk}:${id}`, `guest-all:${ipk}`);
        await limit(db, hitKeys[0], 150, 3600, "Có quá nhiều câu trả lời từ mạng của bạn trong 1 giờ. Hãy thử lại sau.");
        await limit(db, hitKeys[1], 400, 3600, "Có quá nhiều câu trả lời từ mạng của bạn trong 1 giờ. Hãy thử lại sau.");
        token = guestToken(request);
        const fresh = !token;
        if (fresh) token = randomToken(24);
        rid = await guestUserId(env, token, id);
        if (fresh) setCookie = { "Set-Cookie": guestCookie(request, token) };
      }
      const r = await db.prepare("INSERT OR IGNORE INTO responses (survey_id, user_id, answers, created, duration) VALUES (?, ?, ?, ?, ?)")
        .bind(id, rid, JSON.stringify(answers), now(), duration).run();
      if (!r.meta.changes) throw new HttpError(409, "Bạn đã trả lời khảo sát này rồi. Cảm ơn bạn!");
      for (const k of hitKeys) await addHit(db, k);
      return json({ ok: true }, 200, setCookie);
    }
    if (sub === "report") {
      if (!user) throw new HttpError(401, "Bạn cần đăng nhập để báo cáo khảo sát.");
      const reason = String((await readJson(request)).reason || "").trim().slice(0, 500);
      if (reason.length < 5) throw new HttpError(400, "Hãy mô tả lý do báo cáo (ít nhất 5 ký tự).");
      const r = await db.prepare("INSERT OR IGNORE INTO reports (survey_id, user_id, reason, created) VALUES (?, ?, ?, ?)")
        .bind(id, user.id, reason, now()).run();
      if (!r.meta.changes) throw new HttpError(409, "Bạn đã báo cáo khảo sát này rồi.");
      return json({ ok: true });
    }
  }

  // ======================= Hop thu gop y (src/feedback.js) =======================
  if (path.startsWith("/api/fb/")) {
    return handleFeedback({ request, env, url, path, method, db, cfg, llm, quota: {
      assert: (u, kind) => assertQuota(db, env, u, kind),
      add: (userId, kind, count, tokens) => addUsage(db, userId, kind, count, tokens),
      info: (u) => quotaInfo(db, env, u),
    } });
  }

  // ======================= Nguoi dung =======================
  if (!path.startsWith("/api/")) throw new HttpError(404, "Không tìm thấy.");
  const user = await requireUser(request, env);

  // HR co trang quan ly khao sat rieng: cung bo loc / bang danh sach voi Admin,
  // nhung chi co quyen xoa cac khao sat do chinh HR tao.
  if (path === "/api/hr/surveys" && method === "GET") {
    if (!user.is_hr) throw new HttpError(403, "Chỉ tài khoản HR mới truy cập được mục quản lý khảo sát.");
    const terms = likeTerms(url.searchParams.get("q") || "");
    const status = ["draft", "published", "closed", "archived"].includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "";
    const where = [...terms.map(() => "s.search_text LIKE ? ESCAPE '\\'"), ...(status ? ["s.status = ?"] : [])];
    const { results } = await db.prepare(
      `SELECT s.id, s.code, s.topic, s.title, s.status, s.visibility, s.hidden, s.created, s.published_at, s.owner_id,
              u.name AS owner_name, u.email AS owner_email,
              (SELECT COUNT(*) FROM responses r WHERE r.survey_id = s.id) AS n,
              (SELECT COUNT(*) FROM reports p WHERE p.survey_id = s.id AND p.resolved = 0) AS reports
       FROM surveys s JOIN users u ON u.id = s.owner_id ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY s.updated DESC LIMIT 300`).bind(...terms, ...(status ? [status] : [])).all();
    return json(results.map(r => ({ ...r, hidden: !!r.hidden, is_owner: r.owner_id === user.id, topic_label: topicLabel(r.topic) })));
  }
  m = /^\/api\/hr\/surveys\/([a-f0-9]{10})\/delete$/.exec(path);
  if (m && method === "POST") {
    if (!user.is_hr) throw new HttpError(403, "Chỉ tài khoản HR mới được quản lý khảo sát.");
    const survey = await mustLoad(db, m[1]);
    const nResp = (await db.prepare("SELECT COUNT(*) AS n FROM responses WHERE survey_id = ?").bind(survey.id).first())?.n || 0;
    const del = await readJson(request).catch(() => ({}));
    if (nResp > 0 && del.confirm_delete_responses !== true)
      throw new HttpError(409, `Khảo sát này đã có ${nResp} câu trả lời. Hãy xác nhận xóa cùng toàn bộ câu trả lời.`);
    await db.batch([
      ...["responses", "analyses", "reports", "analysis_runs"].map(t => db.prepare(`DELETE FROM ${t} WHERE survey_id = ?`).bind(survey.id)),
      db.prepare("UPDATE surveys SET successor_id = NULL WHERE successor_id = ?").bind(survey.id),
      db.prepare("UPDATE surveys SET parent_id = NULL WHERE parent_id = ?").bind(survey.id),
      db.prepare("DELETE FROM surveys WHERE id = ?").bind(survey.id),
    ]);
    return json({ ok: true });
  }
  m = /^\/api\/hr\/surveys\/([a-f0-9]{10})$/.exec(path);
  if (m && method === "POST") {
    if (!user.is_hr) throw new HttpError(403, "Chỉ tài khoản HR mới được quản lý khảo sát.");
    const survey = await mustLoad(db, m[1]);
    const body = await readJson(request);
    if (typeof body.hidden !== "boolean") throw new HttpError(400, "Yêu cầu ẩn/hiện khảo sát không hợp lệ.");
    await db.prepare("UPDATE surveys SET hidden = ?, updated = ? WHERE id = ?").bind(body.hidden ? 1 : 0, now(), survey.id).run();
    return json({ ok: true });
  }

  if (path === "/api/my/quota" && method === "GET") return json(await quotaInfo(db, env, user));

  if (path === "/api/me/password" && method === "POST") {
    const b = await readJson(request);
    const row = await db.prepare("SELECT pass_hash FROM users WHERE id = ?").bind(user.id).first();
    if (!row.pass_hash) throw new HttpError(400, "Tài khoản này đăng nhập bằng Google nên không có mật khẩu để đổi.");
    const k = `pw:${user.id}`;
    await limit(db, k, 10, 900, "Nhập sai mật khẩu hiện tại quá nhiều lần. Vui lòng thử lại sau 15 phút.");
    if (!await verifyPassword(String(b.current || ""), row.pass_hash)) { await addHit(db, k); throw new HttpError(400, "Mật khẩu hiện tại không đúng."); }
    const pw = String(b.password || "");
    if (pw.length < 8 || pw.length > 200) throw new HttpError(400, "Mật khẩu mới cần từ 8 đến 200 ký tự.");
    if (pw === b.current) throw new HttpError(400, "Mật khẩu mới phải khác mật khẩu hiện tại.");
    // Dang xuat moi phien khac (giu phien hien tai)
    await db.batch([
      db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").bind(await hashPassword(pw), user.id),
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").bind(user.id, await sha256(user.token)),
    ]);
    return json({ ok: true });
  }

  // ---- Tu xoa tai khoan: chi nguoi dung thuong (khong phai HR / admin / tai khoan admin cap ten dang nhap) ----
  const deleteBlock = () => user.role || user.username
    ? "Tài khoản HR và quản trị viên do admin cấp nên không tự xóa được. Hãy liên hệ quản trị viên." : null;

  if (path === "/api/me/delete-info" && method === "GET") {
    const one = async (sql) => (await db.prepare(sql).bind(user.id).first()).n;
    const reason = deleteBlock();
    return json({ can_delete: !reason, reason, needs_password: !!user.has_password,
      surveys: await one("SELECT COUNT(*) AS n FROM surveys WHERE owner_id = ?"),
      responses_received: await one("SELECT COUNT(*) AS n FROM responses WHERE survey_id IN (SELECT id FROM surveys WHERE owner_id = ?)"),
      boxes: await one("SELECT COUNT(*) AS n FROM fb_boxes WHERE owner_id = ?"),
      answered: await one("SELECT COUNT(*) AS n FROM responses WHERE user_id = ?"),
      letters: await one("SELECT COUNT(*) AS n FROM fb_letters WHERE user_id = ?") });
  }

  if (path === "/api/me/delete" && method === "POST") {
    const reason = deleteBlock();
    if (reason) throw new HttpError(403, reason);
    const b = await readJson(request);
    if (String(b.confirm || "").trim().toUpperCase().replace("Ó", "O") !== "XOA") throw new HttpError(400, "Hãy gõ XOA để xác nhận xóa tài khoản.");
    const row = await db.prepare("SELECT pass_hash, google_sub, created, name, email FROM users WHERE id = ?").bind(user.id).first();
    if (!row) throw new HttpError(404, "Không tìm thấy tài khoản.");
    if (row.pass_hash) { // co mat khau -> bat buoc nhap dung mat khau (chong nguoi khac dung may dang nhap san)
      const k = `del:${user.id}`;
      await limit(db, k, 5, 900, "Nhập sai mật khẩu quá nhiều lần. Vui lòng thử lại sau 15 phút.");
      if (!await verifyPassword(String(b.password || ""), row.pass_hash)) { await addHit(db, k); throw new HttpError(400, "Mật khẩu không đúng."); }
    } else if (user.via !== "google") throw new HttpError(403, "Hãy đăng nhập lại bằng Google rồi thử lại.");
    const mine = "(SELECT id FROM surveys WHERE owner_id = ?)", box = "(SELECT id FROM fb_boxes WHERE owner_id = ?)", id = user.id;
    await db.batch([
      // 1. Luu vet cho admin: ten, email, ngay tao, ngay xoa (khong luu ma tai khoan cu)
      db.prepare("INSERT INTO deleted_accounts (email, name, via, created, deleted_at) VALUES (?, ?, ?, ?, ?)")
        .bind(row.email, row.name, row.google_sub ? "google" : "password", row.created, now()),
      // 2. Xoa khao sat do nguoi nay tao cung moi du lieu di kem
      ...["responses", "analyses", "reports", "analysis_runs"].map(t => db.prepare(`DELETE FROM ${t} WHERE survey_id IN ${mine}`).bind(id)),
      db.prepare("DELETE FROM surveys WHERE owner_id = ?").bind(id),
      // 3. Hop thu gop y con lai (truong hop da bi go quyen HR)
      db.prepare(`DELETE FROM fb_letters WHERE box_id IN ${box}`).bind(id),
      db.prepare("DELETE FROM fb_analyses WHERE owner_id = ?").bind(id),
      db.prepare("DELETE FROM fb_boxes WHERE owner_id = ?").bind(id),
      // 4. Cau tra loi, thu gop y, bao cao nguoi nay da gui cho nguoi khac: giu lai de khong sai so lieu nhung CAT lien ket
      //    voi tai khoan (user_id am, duy nhat cho moi nguoi, khong con tro ve ai)
      db.prepare("UPDATE responses SET user_id = -user_id WHERE user_id = ?").bind(id),
      db.prepare("UPDATE fb_letters SET user_id = -user_id WHERE user_id = ?").bind(id),
      db.prepare("UPDATE reports SET user_id = -user_id WHERE user_id = ?").bind(id),
      // 5. Xoa phien dang nhap, ma email, luot AI va chinh tai khoan
      db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
      db.prepare("DELETE FROM email_tokens WHERE user_id = ?").bind(id),
      db.prepare("DELETE FROM ai_usage WHERE user_id = ?").bind(id),
      db.prepare("DELETE FROM users WHERE id = ?").bind(id),
    ]);
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(request, "", 0) });
  }

  // Tai khoan cu (chua xac minh) tu gui email xac minh cho minh
  if (path === "/api/me/verify" && method === "POST") {
    if (user.verified) return json({ ok: true, already: true });
    noMail(env);
    if (!user.email || user.email.startsWith("@")) throw new HttpError(400, "Tài khoản này không có email để xác minh.");
    const k = `vme:${user.id}`;
    await limit(db, k, 3, 3600, "Bạn đã yêu cầu gửi email xác minh nhiều lần. Hãy kiểm tra cả mục Thư rác, hoặc thử lại sau 1 giờ.");
    await addHit(db, k);
    await sendVerifyMail(env, request, db, user, safeNext((await readJson(request)).next));
    return json({ ok: true });
  }

  if (path === "/api/me/terms" && method === "POST") {
    if ((await readJson(request)).accept !== true) throw new HttpError(400, "Bạn cần đồng ý với điều khoản để tiếp tục.");
    await db.prepare("UPDATE users SET terms_at = COALESCE(terms_at, ?) WHERE id = ?").bind(now(), user.id).run();
    return json({ ok: true });
  }

  if (path === "/api/my/surveys" && method === "GET") {
    const { results } = await db.prepare(
      `SELECT id, code, audience, department, starts_at, invited, title, status, visibility, anonymous, topic, hidden, created, updated, published_at, closed_at, closes_at, root_id, parent_id,
              (SELECT COUNT(*) FROM responses r WHERE r.survey_id = s.id) AS n,
              ROW_NUMBER() OVER (PARTITION BY root_id ORDER BY created) AS version
       FROM surveys s WHERE owner_id = ? ORDER BY updated DESC`).bind(user.id).all();
    return json(results.map(r => ({ ...withTaxo(r), topic_active: isActiveTopic(r.topic), anonymous: !!r.anonymous, hidden: !!r.hidden, rate: r.invited ? Math.min(100, Math.round(100 * r.n / r.invited)) : null })));
  }

  if (path === "/api/my/answered" && method === "GET") {
    const { results } = await db.prepare(
      `SELECT s.id, s.title, s.status, u.name AS owner_name, r.created FROM responses r
       JOIN surveys s ON s.id = r.survey_id JOIN users u ON u.id = s.owner_id
       WHERE r.user_id = ? ORDER BY r.created DESC`).bind(user.id).all();
    return json(results);
  }

  if (path === "/api/ai/suggest" && method === "POST") {
    await assertQuota(db, env, user, "gen");
    const b = await readJson(request);
    const purpose = String(b.purpose || "").trim().slice(0, 1000);
    if (purpose.length < 5) throw new HttpError(400, "Hãy mô tả mục đích khảo sát (ít nhất 5 ký tự).");
    const count = Math.max(3, Math.min(15, parseInt(b.count, 10) || 8));
    const usage = { tokens: 0, calls: 0 };
    const out = await suggestQuestions({ db, cfg, usage }, llm, {
      purpose, count, audience: String(b.audience || "").trim().slice(0, 300), decision: String(b.decision || "").trim().slice(0, 500),
    });
    await addUsage(db, user.id, "gen", 1, usage.tokens);
    return json({ ...out, quota: await quotaInfo(db, env, user) });
  }

  // Tao khao sat tu file tai len (trinh duyet doc file, chi gui ban tom tat da bo cot ca nhan)
  if (path === "/api/ai/from-file" && method === "POST") {
    await assertQuota(db, env, user, "gen");
    const b = await readJson(request);
    const usage = { tokens: 0, calls: 0 };
    const out = await surveyFromFile({ db, cfg, usage, cache: `ff${user.id}` }, llm, String(b.digest || ""));
    await addUsage(db, user.id, "gen", 1, usage.tokens);
    return json({ ...out, quota: await quotaInfo(db, env, user) });
  }

  // Phan tich file ket qua: start -> themes (moi cau mo) -> summary
  if (path.startsWith("/api/file/analyze/") && method === "POST") {
    const action = path.slice("/api/file/analyze/".length);
    const b = await readJson(request, 2 * 1024 * 1024);
    if (action === "start") {
      await assertQuota(db, env, user, "ana");
      await assertAiBudget(db, cfg, llm, Math.max(0, Math.min(FILE_LIMITS.openQuestions, parseInt(b.open, 10) || 0)));
      const run = randomHex(8);
      await db.batch([
        db.prepare("INSERT INTO analysis_runs (id, survey_id, user_id, created) VALUES (?, ?, ?, ?)").bind(run, `file:${user.id}`, user.id, now()),
        db.prepare("DELETE FROM analysis_runs WHERE created < ?").bind(now() - 86400),
      ]);
      await addUsage(db, user.id, "ana", 1, 0);
      return json({ run, quota: await quotaInfo(db, env, user) });
    }
    if (action !== "themes" && action !== "summary") throw new HttpError(404, "Không tìm thấy.");
    const run = await checkFileRun(db, b.run, user);
    const purpose = String(b.purpose || "").trim().slice(0, 1000);
    if (action === "themes") {
      const texts = cleanTexts(b.texts);
      if (!texts.length) return json({ themes: [], no_content: 0, usage: { tokens: 0, calls: 0 } });
      const question = String(b.question || "Câu hỏi mở").trim().slice(0, 300);
      const { result, usage } = await runStep(db, run, user, (usage) => analyzeOpenText({ db, cfg, usage, cache: run.id }, llm, purpose || question, question, texts));
      return json({ ...result, usage });
    }
    if (action === "summary") {
      const { result, usage } = await runStep(db, run, user, (usage) => analyzeFile({ db, cfg, usage, cache: run.id }, llm, b));
      const prev = b.usage || {};
      result.usage = {
        tokens: usage.tokens + (parseInt(prev.tokens, 10) || 0), calls: usage.calls + (parseInt(prev.calls, 10) || 0),
        waited: Math.max(0, parseFloat(prev.waited) || 0), seconds: Math.max(0, parseFloat(prev.seconds) || 0),
      };
      return json(result);
    }
    throw new HttpError(404, "Không tìm thấy.");
  }

  // Luu ket qua da phan tich tu file thanh mot khao sat (da dong) co ma, de vao Dashboard va so sanh
  if (path === "/api/surveys/import" && method === "POST") {
    const b = await readJson(request, 12 * 1024 * 1024);
    const rows = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length) throw new HttpError(400, "Không có câu trả lời nào để lưu.");
    if (rows.length > MAX_RESPONSES) throw new HttpError(400, `Chỉ lưu tối đa ${MAX_RESPONSES.toLocaleString("vi-VN")} câu trả lời cho mỗi khảo sát.`);
    const fname = String(b.filename || "").slice(0, 120);
    const meta = validateMeta({ title: b.title || fname || "Khảo sát nhập từ file", topic: isActiveTopic(b.topic) ? b.topic : "khac",
      description: `Nhập từ file ${fname || "kết quả"}. Điểm các câu thang đo đã quy về thang 5.`, purpose: b.purpose || "",
      questions: b.questions, anonymous: true, visibility: "link",
      ...["audience", "department", "invited", "period"].filter(k => k in b).reduce((o, k) => ({ ...o, [k]: b[k] }), {}) });
    if (!meta.questions.length) throw new HttpError(400, "Không có câu hỏi nào để lưu.");
    // Cau dao chieu do nguoi dung danh dau o trang phan tich file (validateQuestions chi giu "reverse" khi da co nhan chi so)
    const revIds = new Set((Array.isArray(b.questions) ? b.questions : []).filter(q => q && q.reverse === true).map(q => String(q.id)));
    for (const q of meta.questions) { // gan nhan chi so tu dong theo noi dung; nguoi tao co the sua o trang chi so/so sanh sau
      if (!q.metric) { const m = autoMetric(q); if (m !== "none") { q.metric = m; q.label_by = "ai"; } }
      if (revIds.has(q.id) && REVERSIBLE.includes(q.type) && q.metric && q.metric !== "demo" && q.metric !== "none") q.reverse = true;
    }
    const byId = new Map(meta.questions.map(q => [q.id, q]));
    const clean = rows.map(r => {
      const a = {};
      for (const [k, v] of Object.entries(r || {})) {
        const q = byId.get(k); if (!q) continue;
        if (q.type === "rating") { const n = Number(v); if (Number.isFinite(n) && n >= 1 && n <= 5) a[k] = Math.round(n * 10) / 10; }
        else if (q.type === "nps") { const n = Number(v); if (Number.isInteger(n) && n >= 0 && n <= 10) a[k] = n; }
        else if (q.type === "multiple_choice") { const l = (Array.isArray(v) ? v : []).filter(o => q.options.includes(o)); if (l.length) a[k] = l; }
        else if (CHOICE_TYPES.includes(q.type)) { if (q.options.includes(v)) a[k] = v; }
        else { const t = String(v ?? "").trim(); if (t) a[k] = t.slice(0, 2000); }
      }
      return a;
    }).filter(a => Object.keys(a).length);
    if (!clean.length) throw new HttpError(400, "Không có câu trả lời hợp lệ để lưu.");
    const id = randomHex(5), t = now();
    const code = await nextCode(db, meta.topic);
    const stmts = [db.prepare(`INSERT INTO surveys (id, owner_id, status, title, description, topic, visibility, anonymous, purpose, questions, search_text, root_id,
                                 created, updated, published_at, closed_at, code, audience, department, invited, period)
                      VALUES (?, ?, 'closed', ?, ?, ?, 'link', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, user.id, meta.title, meta.description, meta.topic, meta.purpose, JSON.stringify(meta.questions), searchText({ ...meta, code }), id,
        t, t, t, t, code, meta.audience ?? "", meta.department ?? "", meta.invited ?? null, meta.period ?? null)];
    clean.forEach((a, i) => stmts.push(db.prepare("INSERT INTO responses (survey_id, user_id, answers, created, duration) VALUES (?, ?, ?, ?, NULL)")
      .bind(id, -(i + 1), JSON.stringify(a), t)));
    if (b.analysis && typeof b.analysis === "object" && b.analysis.summary) {
      stmts.push(db.prepare("INSERT INTO analyses (survey_id, data, created) VALUES (?, ?, ?)").bind(id, JSON.stringify(b.analysis).slice(0, 900000), t));
    }
    await db.batch(stmts);
    return json({ id, code, n: clean.length });
  }

  if (path === "/api/surveys" && method === "POST") {
    const b = await readJson(request);
    let src = b;
    if (b.template !== undefined) {
      const t = TEMPLATES[b.template];
      if (!t) throw new HttpError(400, "Mẫu khảo sát không tồn tại.");
      src = { title: t.title, description: t.description, topic: t.topic, purpose: t.description, questions: t.questions, anonymous: true };
    }
    const meta = validateMeta({ title: src.title || "", description: src.description || "", topic: src.topic || "khac",
      purpose: src.purpose || "", questions: src.questions || [], anonymous: !!src.anonymous,
      ...(b.template === undefined ? ["audience", "department", "starts_at", "invited"].filter(k => k in b).reduce((o, k) => ({ ...o, [k]: b[k] }), {}) : {}) });
    if (!isActiveTopic(meta.topic)) meta.topic = TOPICS[meta.topic] && meta.topic === "khac" ? "khac" : (isActiveTopic(src.topic) ? src.topic : "khac");
    const id = randomHex(5);
    const code = await nextCode(db, meta.topic); // cap ma tu dong, khong trung ke ca khi nhieu nguoi tao cung luc
    // Mac dinh an toan: chi ai co link moi thay, phai dang nhap (Google / email da xac minh) moi tra loi duoc
    const stmts = [db.prepare(`INSERT INTO surveys (id, owner_id, title, description, topic, anonymous, purpose, questions, search_text, root_id, created, updated,
                                 code, audience, department, starts_at, invited, visibility, require_login)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'link', 1)`)
      .bind(id, user.id, meta.title, meta.description, meta.topic, meta.anonymous, meta.purpose, JSON.stringify(meta.questions),
        searchText({ ...meta, code }), id, now(), now(), code, meta.audience ?? "", meta.department ?? "", meta.starts_at ?? null, meta.invited ?? null)];
    if (b.template !== undefined) {
      stmts.push(db.prepare(`INSERT INTO kv (key, value) VALUES (?, '1')
                             ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`).bind(`tpl_used:${b.template}`));
    }
    await db.batch(stmts);
    return json({ id, code });
  }

  if (path === "/api/dashboard" && method === "GET") return json(await buildDashboard(db, user, url.searchParams));
  if (path === "/api/compare" && method === "GET") return json(await buildCompare(db, user, url.searchParams.get("ids")));
  // Xep cau cho diem vao tieu chi con cua chu de, cho moi khao sat dang so sanh: { ids, labels? }
  //  co labels -> nguoi dung sua (khong ton luot); khong co -> AI xep cac cau chua co tieu chi (1 luot goi y)
  if (path === "/api/compare/criteria" && method === "POST") {
    const b = await readJson(request);
    const ids = Array.isArray(b.ids) ? b.ids.join(",") : "";
    if (b.labels) return json({ ok: true, ...(await setCriteria({ db, cfg }, llm, user, ids, b.labels)) });
    await buildCompare(db, user, ids);   // kiem tra quyen / cung chu de truoc khi tinh luot
    await assertQuota(db, env, user, "gen");
    const usage = { tokens: 0, calls: 0 };
    const r = await setCriteria({ db, cfg, usage, cache: `cr${user.id}` }, llm, user, ids, null);
    if (usage.calls) await addUsage(db, user.id, "gen", 1, usage.tokens);
    return json({ ok: true, ...r, quota: await quotaInfo(db, env, user) });
  }
  if (path === "/api/compare/summary" && method === "POST") {
    const b = await readJson(request);
    const data = await buildCompare(db, user, Array.isArray(b.ids) ? b.ids.join(",") : "");
    await assertQuota(db, env, user, "ana");
    const usage = { tokens: 0, calls: 0 };
    const out = await compareSummary({ db, cfg, usage }, llm, data);
    await addUsage(db, user.id, "ana", 1, usage.tokens);
    const note = data.surveys.some(x => x.n < data.min_group) ? `Có khảo sát dưới ${data.min_group} người trả lời: chỉ mang tính tham khảo.` : null;
    return json({ ...out, note, quota: await quotaInfo(db, env, user) });
  }

  m = /^\/api\/surveys\/([a-f0-9]{10})(?:\/([a-z/-]+))?$/.exec(path);
  if (m) {
    const [, id, action = ""] = m;
    const s = await mustLoad(db, id);

    if (!action && method === "GET") {
      assertManage(user, s);
      const { results: versions } = await db.prepare(
        `SELECT id, status, created, published_at, (SELECT COUNT(*) FROM responses r WHERE r.survey_id = v.id) AS n,
                ROW_NUMBER() OVER (ORDER BY created) AS version
         FROM surveys v WHERE root_id = ? ORDER BY created`).bind(s.root_id).all();
      const a = await db.prepare("SELECT data FROM analyses WHERE survey_id = ?").bind(id).first();
      const { search_text, owner_locked, ...rest } = s;
      return json({ ...rest, ...withTaxo(rest), rate: s.invited ? Math.min(100, Math.round(100 * (await countResponses(db, id)) / s.invited)) : null, responses: await countResponses(db, id), versions,
        version: versions.find(v => v.id === id)?.version || 1, is_owner: isOwner(user, s), analysis: a ? JSON.parse(a.data) : null });
    }

    // Ky khao sat + so nguoi duoc moi: sua duoc ca khi khao sat da dang / da dong / luu tu file (khong dong toi cau hoi, cau tra loi)
    if (method === "POST" && action === "info") {
      assertManage(user, s);
      const b = await readJson(request);
      const meta = validateMeta(Object.fromEntries(["invited", "period"].filter(k => k in b).map(k => [k, b[k]])));
      if (!Object.keys(meta).length) throw new HttpError(400, "Không có thông tin nào để lưu.");
      await db.prepare(`UPDATE surveys SET ${Object.keys(meta).map(k => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...Object.values(meta), id).run();
      return json({ ok: true, ...meta });
    }

    if (method === "POST" && action === "rename") {
      assertOwner(user, s);
      const body = await readJson(request);
      const title = String(body.title ?? "").replace(/\s+/g, " ").trim();
      if (!title) throw new HttpError(400, "Tên khảo sát không được để trống.");
      if (title.length > 200) throw new HttpError(400, "Tên khảo sát tối đa 200 ký tự.");
      const merged = { ...s, title };
      await db.prepare("UPDATE surveys SET title = ?, search_text = ?, updated = ? WHERE id = ? AND owner_id = ?")
        .bind(title, searchText(merged), now(), id, user.id).run();
      return json({ ok: true, title, updated: now() });
    }

    if (!action && method === "PUT") {
      assertOwner(user, s);
      if (s.status !== "draft") throw new HttpError(409, "Khảo sát đã đăng không thể sửa. Hãy dùng \"Sửa nội dung\" để tạo phiên bản mới.");
      const meta = validateMeta(await readJson(request), { currentStartsAt: s.starts_at });
      if ("topic" in meta && meta.topic !== s.topic && !isActiveTopic(meta.topic)) meta.topic = s.topic; // khong chuyen sang chu de da an
      // Ban nhap doi chu de -> doi tien to ma (chua ai dung ma nay). Ma khong doi khi sua ten; khong doi sau khi dang.
      if ("topic" in meta && meta.topic !== s.topic && !s.parent_id) {
        const i = TOPIC_INFO[meta.topic];
        if (i && `${FIELDS[i.field]?.code}-${i.code}` !== codePrefix(s.code)) meta.code = await nextCode(db, meta.topic);
      }
      const merged = { ...s, ...meta };
      const cols = Object.keys(meta);
      const vals = cols.map(c => (c === "questions" ? JSON.stringify(meta.questions) : meta[c]));
      await db.prepare(`UPDATE surveys SET ${[...cols.map(c => `${c} = ?`), "search_text = ?", "updated = ?"].join(", ")} WHERE id = ?`)
        .bind(...vals, searchText(merged), now(), id).run();
      if (meta.code) await db.prepare("UPDATE surveys SET code = ? WHERE root_id = ?").bind(meta.code, s.root_id).run();
      return json({ ok: true, questions: merged.questions, code: merged.code });
    }

    if (method === "POST" && action === "publish") {
      assertOwner(user, s);
      if (s.status !== "draft") throw new HttpError(409, "Khảo sát này đã được đăng.");
      assertPublishable(s);
      const stmts = [db.prepare("UPDATE surveys SET status = 'published', published_at = ?, updated = ? WHERE id = ?").bind(now(), now(), id)];
      if (s.parent_id) {
        // Phien ban cu tu dong dong khi phien ban moi duoc dang
        stmts.push(db.prepare(`UPDATE surveys SET status = CASE WHEN status = 'published' THEN 'closed' ELSE status END,
                               closed_at = COALESCE(closed_at, ?), successor_id = ?, updated = ? WHERE id = ? AND owner_id = ?`)
          .bind(now(), id, now(), s.parent_id, user.id));
      }
      await db.batch(stmts);
      return json({ ok: true });
    }

    // Gui link moi tham gia khao sat qua email (chi chu so huu duoc gui).
    if (method === "POST" && action === "send-email") {
      assertOwner(user, s);
      await closeExpired(db);
      const current = await mustLoad(db, id);
      if (current.status !== "published" || (current.closes_at && current.closes_at <= now())) {
        throw new HttpError(409, "Chỉ gửi lời mời cho khảo sát đang mở và nhận câu trả lời.");
      }
      const b = await readJson(request, 16 * 1024);
      let raw = b.emails;
      if (typeof raw === "string") raw = raw.split(/[;,\n\r]+/);
      if (!Array.isArray(raw)) throw new HttpError(400, "Danh sách email không hợp lệ.");
      const emails = [...new Set(raw.map(x => String(x || "").trim().toLowerCase()).filter(Boolean))];
      if (!emails.length) throw new HttpError(400, "Hãy nhập ít nhất một địa chỉ email.");
      if (emails.length > 20) throw new HttpError(400, "Mỗi lần chỉ gửi tối đa 20 địa chỉ email.");
      const invalid = emails.filter(e => e.length > 200 || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(e));
      if (invalid.length) throw new HttpError(400, `Email không hợp lệ: ${invalid.slice(0, 3).join(", ")}${invalid.length > 3 ? "…" : ""}`);

      const userKey = `survey-mail:user:${user.id}`;
      const ipk = `survey-mail:ip:${await ipKey(env, request)}`;
      if (await countHits(db, userKey, 3600) + emails.length > 50) {
        throw new HttpError(429, "Bạn chỉ được gửi tối đa 50 lời mời trong 1 giờ. Vui lòng thử lại sau.");
      }
      if (await countHits(db, ipk, 3600) + emails.length > 100) {
        throw new HttpError(429, "Mạng của bạn đã gửi quá nhiều lời mời trong 1 giờ. Vui lòng thử lại sau.");
      }
      for (let i = 0; i < emails.length; i++) {
        await addHit(db, userKey);
        await addHit(db, ipk);
      }

      const link = `${new URL(request.url).origin}/s/${id}`;
      const results = [];
      for (const email of emails) {
        try {
          await sendMail(env, request, { to: email, ...surveyInvitationMail(current.title, current.description, link, current.closes_at) });
          results.push({ email, ok: true });
        } catch (e) {
          results.push({ email, ok: false, error: e instanceof HttpError ? e.message : "Không gửi được email." });
        }
      }
      const sent = results.filter(x => x.ok).length;
      return json({ ok: sent === emails.length, sent, failed: emails.length - sent, results });
    }

    if (method === "POST" && action === "close") {
      assertManage(user, s);
      if (s.status !== "published") throw new HttpError(409, "Chỉ khảo sát đang nhận trả lời mới đóng được.");
      await db.prepare("UPDATE surveys SET status = 'closed', closed_at = ?, updated = ? WHERE id = ?").bind(now(), now(), id).run();
      return json({ ok: true });
    }

    // Dat / doi / bo han chot (khao sat dang nhan tra loi)
    if (method === "POST" && action === "deadline") {
      assertManage(user, s);
      if (s.status !== "published") throw new HttpError(409, "Chỉ đặt hạn chót cho khảo sát đang nhận trả lời.");
      const closes = parseDeadline((await readJson(request)).closes_at);
      await db.prepare("UPDATE surveys SET closes_at = ?, updated = ? WHERE id = ?").bind(closes, now(), id).run();
      return json({ ok: true, closes_at: closes });
    }

    // Mo lai khao sat da dong (gia han), tru khi da co phien ban moi duoc dang
    if (method === "POST" && action === "reopen") {
      assertManage(user, s);
      if (s.status !== "closed") throw new HttpError(409, "Chỉ mở lại được khảo sát đã đóng.");
      if (s.successor_id) {
        const nx = await db.prepare("SELECT status FROM surveys WHERE id = ?").bind(s.successor_id).first();
        if (nx && nx.status !== "draft") throw new HttpError(409, "Khảo sát này đã có phiên bản mới được đăng nên không mở lại được.");
      }
      const closes = parseDeadline((await readJson(request)).closes_at);
      await db.prepare("UPDATE surveys SET status = 'published', closed_at = NULL, closes_at = ?, updated = ? WHERE id = ?").bind(closes, now(), id).run();
      return json({ ok: true, closes_at: closes });
    }

    if (method === "POST" && action === "revise") {
      assertOwner(user, s);
      if (s.status === "draft") throw new HttpError(409, "Bản nháp có thể sửa trực tiếp.");
      const existing = await db.prepare("SELECT id FROM surveys WHERE parent_id = ? AND status = 'draft'").bind(id).first();
      if (existing) return json({ id: existing.id, existing: true });
      const nid = randomHex(5);
      await db.prepare(`INSERT INTO surveys (id, owner_id, status, title, description, topic, visibility, anonymous, purpose, decision,
                          questions, search_text, root_id, parent_id, created, updated, code, audience, department, starts_at, invited, require_login)
                        VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(nid, user.id, s.title, s.description, s.topic, s.visibility, s.anonymous ? 1 : 0, s.purpose, s.decision,
          JSON.stringify(s.questions), s.search_text, s.root_id, id, now(), now(), s.code, s.audience, s.department, null, s.invited, s.require_login ? 1 : 0).run();
      return json({ id: nid, existing: false });
    }

    // AI goi y nhan chi so cho cau hoi (chi goi y; nguoi tao xem lai roi luu)
    if (method === "POST" && action === "suggest-labels") {
      assertManage(user, s);
      await assertQuota(db, env, user, "gen");
      const b = await readJson(request);
      const qs = validateQuestions(Array.isArray(b.questions) ? b.questions : s.questions).filter(q => q.question);
      if (!qs.length) throw new HttpError(400, "Chưa có câu hỏi nào để gắn nhãn.");
      const usage = { tokens: 0, calls: 0 };
      const labels = await suggestLabels({ db, cfg, usage, cache: `lb${user.id}` }, llm, qs);
      await addUsage(db, user.id, "gen", 1, usage.tokens);
      return json({ labels, quota: await quotaInfo(db, env, user) });
    }

    // Luu tru: khong nhan them tra loi, an khoi trang chu, GIU NGUYEN phan hoi. Bo luu tru -> quay lai "da dong".
    if (method === "POST" && action === "archive") {
      assertManage(user, s);
      if (s.status === "draft") throw new HttpError(409, "Bản nháp chưa đăng nên chưa cần lưu trữ (có thể xóa).");
      if (s.status === "archived") throw new HttpError(409, "Khảo sát đã được lưu trữ.");
      await db.prepare("UPDATE surveys SET status = 'archived', closed_at = COALESCE(closed_at, ?), updated = ? WHERE id = ?").bind(now(), now(), id).run();
      return json({ ok: true });
    }
    if (method === "POST" && action === "unarchive") {
      assertManage(user, s);
      if (s.status !== "archived") throw new HttpError(409, "Khảo sát chưa được lưu trữ.");
      await db.prepare("UPDATE surveys SET status = 'closed', updated = ? WHERE id = ?").bind(now(), id).run();
      return json({ ok: true });
    }

    if (method === "POST" && action === "delete") {
      assertManage(user, s);
      // Khao sat da co phan hoi chi xoa khi nguoi dung xac nhan ro rang (tranh xoa nham du lieu).
      const nResp = (await db.prepare("SELECT COUNT(*) AS n FROM responses WHERE survey_id = ?").bind(id).first())?.n || 0;
      const del = await readJson(request).catch(() => ({}));
      if (nResp > 0 && del.confirm_delete_responses !== true)
        throw new HttpError(409, `Khảo sát này đã có ${nResp} câu trả lời. Hãy lưu trữ khảo sát để giữ dữ liệu, hoặc xác nhận xóa cùng toàn bộ câu trả lời.`);
      await db.batch([
        ...["responses", "analyses", "reports", "analysis_runs"].map(t => db.prepare(`DELETE FROM ${t} WHERE survey_id = ?`).bind(id)),
        db.prepare("UPDATE surveys SET successor_id = NULL WHERE successor_id = ?").bind(id),
        db.prepare("UPDATE surveys SET parent_id = NULL WHERE parent_id = ?").bind(id),
        db.prepare("DELETE FROM surveys WHERE id = ?").bind(id),
      ]);
      return json({ ok: true });
    }

    if (method === "GET" && action === "results") {
      assertManage(user, s);
      const all = await getResponses(db, id);
      const fq = url.searchParams.get("fq"), fv = url.searchParams.get("fv");
      const fromDay = url.searchParams.get("from") || null, toDay = url.searchParams.get("to") || null;
      const from = dayStart(fromDay, "từ ngày"), toS = dayStart(toDay, "đến ngày"), to = toS === null ? null : toS + 86400; // "den ngay" tinh het ngay do
      if (from !== null && to !== null && from >= to) throw new HttpError(400, "“Từ ngày” phải trước hoặc bằng “đến ngày”.");
      const ranged = from === null && to === null ? all : await getResponsesRange(db, id, from, to);
      const filtered = filterResponses(ranged, s.questions, fq, fv);
      const stats = computeStats(s.questions, filtered).map(st => (st.texts ? { ...st, texts: st.texts.slice(-200).reverse() } : st));
      const dur = await db.prepare("SELECT AVG(duration) AS avg FROM responses WHERE survey_id = ? AND duration IS NOT NULL").bind(id).first();
      return json({ total: all.length, n: filtered.length, filter: fq && fv ? { qid: fq, value: fv } : null,
        range: from !== null || to !== null ? { from: fromDay, to: toDay } : null,
        avg_duration: dur?.avg ? Math.round(dur.avg) : null, stats });
    }

    // So sanh cac ky: moi phien ban (cung root_id) la mot ky; chi tinh cau thang diem / sao / NPS
    if (method === "GET" && action === "compare") {
      assertManage(user, s);
      const { results: vs } = await db.prepare(
        `SELECT id, title, status, published_at, created, ROW_NUMBER() OVER (ORDER BY created) AS version
         FROM surveys WHERE root_id = ? ORDER BY created`).bind(s.root_id).all();
      const rounds = [];
      for (const v of vs.filter(v => v.status !== "draft").slice(-6)) {
        const sv = v.id === id ? s : await loadSurvey(db, v.id);
        if (!sv) continue;
        const rs = await getResponses(db, v.id);
        if (!rs.length) continue;
        rounds.push(roundSummary({ id: v.id, version: v.version, title: v.title, at: v.published_at || v.created, current: v.id === id }, sv.questions, rs));
      }
      return json({ rounds });
    }

    // HR chinh sua ket qua phan tich AI (chi loi viet, khong sua so lieu)
    if (method === "POST" && action === "analysis/edit") {
      assertManage(user, s);
      const row = await db.prepare("SELECT data FROM analyses WHERE survey_id = ?").bind(id).first();
      if (!row) throw new HttpError(404, "Khảo sát này chưa có bản phân tích AI để chỉnh sửa.");
      const updated = applyAnalysisEdit(JSON.parse(row.data), await readJson(request), user.name);
      await db.prepare("UPDATE analyses SET data = ? WHERE survey_id = ?").bind(JSON.stringify(updated), id).run();
      return json(updated);
    }

    // Tung cau tra loi (moi nhat truoc). Khao sat an danh: khong co ten/email.
    if (method === "GET" && action === "responses") {
      assertManage(user, s);
      const page = Math.max(0, parseInt(url.searchParams.get("page"), 10) || 0), size = 50;
      const total = await countResponses(db, id);
      const { results } = await db.prepare(
        `SELECT r.answers, r.created, r.duration, u.name, u.email FROM responses r LEFT JOIN users u ON u.id = r.user_id
         WHERE r.survey_id = ? ORDER BY r.id DESC LIMIT ? OFFSET ?`).bind(id, size, page * size).all();
      return json({ total, page, more: (page + 1) * size < total, anonymous: s.anonymous,
        items: results.map((r, i) => ({ no: total - page * size - i, created: r.created, duration: r.duration,
          answers: JSON.parse(r.answers), ...(s.anonymous ? {} : { name: r.name ?? GUEST_LABEL, email: r.email ?? "" }) })) });
    }

    if (method === "GET" && action === "respondents") {
      assertManage(user, s);
      if (s.anonymous) throw new HttpError(403, "Khảo sát ẩn danh: không hiển thị danh tính người trả lời.");
      const { results } = await db.prepare(
        "SELECT u.name, u.email, r.created FROM responses r LEFT JOIN users u ON u.id = r.user_id WHERE r.survey_id = ? ORDER BY r.created DESC")
        .bind(id).all();
      return json(results.map(r => ({ ...r, name: r.name ?? GUEST_LABEL, email: r.email ?? "" })));
    }

    if (method === "GET" && action === "export") {
      assertManage(user, s);
      const { results } = await db.prepare(
        "SELECT r.answers, r.created, u.name, u.email FROM responses r LEFT JOIN users u ON u.id = r.user_id WHERE r.survey_id = ? ORDER BY r.id")
        .bind(id).all();
      const head = ["Thời gian", ...(s.anonymous ? [] : ["Họ tên", "Email"]), ...s.questions.map((q, i) => `${i + 1}. ${q.question}`)];
      const rows = results.map(r => {
        const a = JSON.parse(r.answers);
        return [fmtTime(r.created), ...(s.anonymous ? [] : [r.name ?? GUEST_LABEL, r.email ?? ""]), ...s.questions.map(q => a[q.id] ?? "")];
      });
      const csv = "﻿" + [head, ...rows].map(row => row.map(csvCell).join(",")).join("\r\n");
      return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="khaosat-${id}.csv"` } });
    }

    if (method === "POST" && action.startsWith("analyze/")) {
      assertManage(user, s);
      if (s.status === "draft") throw new HttpError(400, "Khảo sát chưa được đăng.");
      const b = await readJson(request);

      if (action === "analyze/start") {
        if (!await countResponses(db, id)) throw new HttpError(400, "Chưa có câu trả lời nào để phân tích.");
        await assertQuota(db, env, user, "ana");
        await assertAiBudget(db, cfg, llm, s.questions.filter(q => q.type === "open_text").length);
        const run = randomHex(8);
        await db.batch([
          db.prepare("INSERT INTO analysis_runs (id, survey_id, user_id, created) VALUES (?, ?, ?, ?)").bind(run, id, user.id, now()),
          db.prepare("DELETE FROM analysis_runs WHERE created < ?").bind(now() - 86400),
        ]);
        await addUsage(db, user.id, "ana", 1, 0);
        return json({ run, open_questions: s.questions.filter(q => q.type === "open_text").map(q => q.id), quota: await quotaInfo(db, env, user) });
      }

      const run = await checkRun(db, b.run, s, user);
      const responses = await getResponses(db, id);
      const purpose = s.purpose || `${s.title}. ${s.description}`.trim();

      if (action === "analyze/themes") {
        const q = s.questions.find(q => q.id === b.qid && q.type === "open_text");
        if (!q) throw new HttpError(400, "Câu hỏi mở không hợp lệ.");
        const texts = computeStats([q], responses)[0].texts;
        if (!texts.length) return json({ themes: [], no_content: 0, usage: { tokens: 0, calls: 0 } });
        const { result, usage } = await runStep(db, run, user, (usage) => analyzeOpenText({ db, cfg, usage, cache: run.id }, llm, purpose, q.question, texts));
        return json({ ...result, usage });
      }

      if (action === "analyze/summary") {
        const seg = b.segment || null;
        if (seg && !s.questions.some(q => q.id === seg && (q.type === "single_choice" || q.type === "dropdown"))) {
          throw new HttpError(400, "Câu hỏi dùng để so sánh nhóm không hợp lệ.");
        }
        const decision = String(b.decision ?? s.decision ?? "").trim().slice(0, 500);
        const { result: analysis, usage } = await runStep(db, run, user,
          (usage) => summarize({ db, cfg, usage, cache: run.id }, llm, s, responses, b.themes || {}, decision, seg));
        const prev = b.usage || {};
        analysis.usage = {
          tokens: usage.tokens + (parseInt(prev.tokens, 10) || 0), calls: usage.calls + (parseInt(prev.calls, 10) || 0),
          waited: Math.max(0, parseFloat(prev.waited) || 0), seconds: Math.max(0, parseFloat(prev.seconds) || 0),
        };
        await db.prepare(`INSERT INTO analyses (survey_id, data, created) VALUES (?, ?, ?)
                          ON CONFLICT (survey_id) DO UPDATE SET data = excluded.data, created = excluded.created`)
          .bind(id, JSON.stringify(analysis), now()).run();
        return json(analysis);
      }
    }
    throw new HttpError(404, "Không tìm thấy.");
  }

  // ======================= Admin =======================
  if (path.startsWith("/api/admin/")) {
    const admin = await requireAdmin(request, env);

    if (path === "/api/admin/stats" && method === "GET") {
      const one = async (sql, ...p) => (await db.prepare(sql).bind(...p).first())?.n || 0;
      const { results: ai } = await db.prepare("SELECT kind, SUM(count) AS count, SUM(tokens) AS tokens FROM ai_usage WHERE day = ? GROUP BY kind")
        .bind(vnDay()).all();
      return json({
        users: await one("SELECT COUNT(*) AS n FROM users"),
        locked_users: await one("SELECT COUNT(*) AS n FROM users WHERE locked = 1"),
        surveys: { draft: await one("SELECT COUNT(*) AS n FROM surveys WHERE status = 'draft'"),
          published: await one("SELECT COUNT(*) AS n FROM surveys WHERE status = 'published'"),
          closed: await one("SELECT COUNT(*) AS n FROM surveys WHERE status = 'closed'"),
          archived: await one("SELECT COUNT(*) AS n FROM surveys WHERE status = 'archived'") },
        responses: await one("SELECT COUNT(*) AS n FROM responses"),
        fb_boxes: await one("SELECT COUNT(*) AS n FROM fb_boxes"),
        fb_letters: await one("SELECT COUNT(*) AS n FROM fb_letters"),
        open_reports: await one("SELECT COUNT(*) AS n FROM reports WHERE resolved = 0"),
        ai_today: Object.fromEntries(ai.map(r => [r.kind, { count: r.count, tokens: r.tokens }])),
        day: vnDay(),
      });
    }

    if (/^\/api\/admin\/(taxonomy|fields|topics)/.test(path)) {
      const r = await adminTaxonomy(db, { method, path, body: method === "POST" ? await readJson(request) : {} });
      if (r) return json(r);
    }

    if (path === "/api/admin/ai" && method === "GET") {
      // Chuoi model: Gemini chinh -> Gemini du phong -> Groq; trang thai tung model (co khoa, ket noi, tam bo, con lai trong ngay)
      const conn = {};
      // Hoi cac nha cung cap va doc trang thai tung model cung luc (lan luot thi khung nay mat ~3 giay)
      await Promise.all([...new Set(chainOf(cfg, llm).map(m => m.provider))].map(async p => { conn[p] = await listModels(cfg, p); }));
      const chain = await Promise.all(chainOf(cfg, llm).map(async m => {
        const down = await db.prepare("SELECT value FROM kv WHERE key = ?").bind(`down:${m.provider}:${m.model}`).first();
        const d = down ? JSON.parse(down.value) : null;
        return { ...m, ok: conn[m.provider].ok && (m.provider !== "gemini" || conn.gemini.models.includes(m.model)), error: conn[m.provider].error,
          down_until: d && d.until > now() ? Math.round(d.until) : null, why: d && d.until > now() ? d.why : null,
          msg: d && d.until > now() ? d.msg || null : null, left: await dailyLeft(db, cfg, m) };
      }));
      const first = chain[0] || {};
      return json({ provider: llm.provider, model: llm.model, ok: chain.some(c => c.ok), error: chain.find(c => !c.ok)?.error || null,
        models: conn[first.provider]?.models || [], chain,
        defaults: { gen: defaultQuota(env, "gen"), ana: defaultQuota(env, "ana", true), ana_user: defaultQuota(env, "ana", false) } });
    }

    if (path === "/api/admin/users" && method === "GET") {
      const terms = likeTerms(url.searchParams.get("q") || "");
      const where = terms.map(() => "(LOWER(u.email) LIKE ? ESCAPE '\\' OR LOWER(u.name) LIKE ? ESCAPE '\\')");
      const { results } = await db.prepare(
        `SELECT u.id, u.email, u.name, u.username, u.role, u.locked, u.quota_gen, u.quota_ana, u.created, u.pass_hash != '' AS has_password,
                (SELECT COUNT(*) FROM surveys s WHERE s.owner_id = u.id) AS surveys,
                (SELECT COUNT(*) FROM responses r WHERE r.user_id = u.id) AS answered,
                (SELECT COUNT(*) FROM fb_boxes f WHERE f.owner_id = u.id) AS boxes,
                (SELECT COALESCE(SUM(count), 0) FROM ai_usage a WHERE a.user_id = u.id AND a.day = ? AND a.kind = 'gen') AS gen_today,
                (SELECT COALESCE(SUM(count), 0) FROM ai_usage a WHERE a.user_id = u.id AND a.day = ? AND a.kind = 'ana') AS ana_today
         FROM users u ${where.length ? "WHERE " + where.join(" AND ") : ""}
         ORDER BY u.created DESC LIMIT 300`)
        .bind(vnDay(), vnDay(), ...terms.flatMap(t => [t, t])).all();
      return json(results.map(r => ({ ...r, locked: !!r.locked, has_password: !!r.has_password,
        is_admin: r.role === "admin", is_hr: r.role === "admin" || r.role === "hr" })));
    }

    // Tai khoan da tu xoa: chi con ten, email, ngay tao, ngay xoa
    if (path === "/api/admin/deleted-users" && method === "GET") {
      const terms = likeTerms(url.searchParams.get("q") || "");
      const where = terms.map(() => "(LOWER(email) LIKE ? ESCAPE '\\' OR LOWER(name) LIKE ? ESCAPE '\\')");
      const { results } = await db.prepare(
        `SELECT id, email, name, via, created, deleted_at FROM deleted_accounts ${where.length ? "WHERE " + where.join(" AND ") : ""}
         ORDER BY deleted_at DESC LIMIT 300`).bind(...terms.flatMap(t => [t, t])).all();
      return json(results);
    }

    // Admin tao tai khoan HR (dang nhap bang ten dang nhap, khong can email)
    if (path === "/api/admin/users" && method === "POST") {
      const b = await readJson(request);
      const username = String(b.username ?? "").trim();
      const name = String(b.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
      const password = String(b.password || "");
      if (!USERNAME_RE.test(username)) throw new HttpError(400, "Tên đăng nhập gồm 3–32 ký tự: chữ không dấu, số, dấu chấm, gạch dưới, gạch ngang.");
      if (name.length < 2) throw new HttpError(400, "Tên hiển thị cần ít nhất 2 ký tự.");
      if (password.length < 8 || password.length > 200) throw new HttpError(400, "Mật khẩu cần từ 8 đến 200 ký tự.");
      // Khong cho 2 ten chi khac nhau o hoa/thuong (de tranh nham lan), du dang nhap phan biet hoa thuong
      if (await db.prepare("SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)").bind(username).first()) {
        throw new HttpError(409, "Tên đăng nhập này đã có người dùng.");
      }
      const r = await db.prepare("INSERT INTO users (email, name, pass_hash, username, role, created) VALUES (?, ?, ?, ?, 'hr', ?)")
        .bind(usernameEmail(username), name, await hashPassword(password), username, now()).run();
      return json({ id: r.meta.last_row_id });
    }

    m = /^\/api\/admin\/users\/(\d+)$/.exec(path);
    if (m && method === "POST") {
      const target = await db.prepare("SELECT id, email, role, username FROM users WHERE id = ?").bind(+m[1]).first();
      if (!target) throw new HttpError(404, "Không tìm thấy người dùng.");
      const b = await readJson(request);
      const stmts = [];
      if ("locked" in b) {
        if (b.locked && (target.id === admin.id || target.role === "admin")) throw new HttpError(400, "Không thể khóa tài khoản quản trị viên.");
        stmts.push(db.prepare("UPDATE users SET locked = ? WHERE id = ?").bind(b.locked ? 1 : 0, target.id));
        if (b.locked) stmts.push(db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(target.id)); // dang xuat ngay
      }
      if ("hr" in b) {
        if (target.role === "admin") throw new HttpError(400, "Quản trị viên luôn có quyền HR.");
        stmts.push(db.prepare("UPDATE users SET role = ? WHERE id = ?").bind(b.hr ? "hr" : null, target.id));
      }
      if ("password" in b) {
        // Chi dat lai mat khau cho tai khoan dang nhap bang ten (do admin tao); khong dong vao tai khoan email/Google cua nguoi khac
        if (!target.username || target.role === "admin") throw new HttpError(400, "Chỉ đặt lại được mật khẩu cho tài khoản đăng nhập bằng tên đăng nhập (do quản trị viên tạo).");
        const pw = String(b.password || "");
        if (pw.length < 8 || pw.length > 200) throw new HttpError(400, "Mật khẩu cần từ 8 đến 200 ký tự.");
        stmts.push(db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").bind(await hashPassword(pw), target.id));
        stmts.push(db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(target.id)); // dang xuat moi phien cu
      }
      for (const k of ["quota_gen", "quota_ana"]) {
        if (k in b) {
          const v = b[k] === null || b[k] === "" ? null : Math.max(0, Math.min(1000, parseInt(b[k], 10) || 0));
          stmts.push(db.prepare(`UPDATE users SET ${k} = ? WHERE id = ?`).bind(v, target.id));
        }
      }
      if (stmts.length) await db.batch(stmts);
      return json({ ok: true });
    }

    if (path === "/api/admin/surveys" && method === "GET") {
      const terms = likeTerms(url.searchParams.get("q") || "");
      const status = ["draft", "published", "closed", "archived"].includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "";
      const where = [...terms.map(() => "s.search_text LIKE ? ESCAPE '\\'"), ...(status ? ["s.status = ?"] : [])];
      const { results } = await db.prepare(
        `SELECT s.id, s.code, s.topic, s.title, s.status, s.visibility, s.hidden, s.created, s.published_at, u.name AS owner_name, u.email AS owner_email,
                (SELECT COUNT(*) FROM responses r WHERE r.survey_id = s.id) AS n,
                (SELECT COUNT(*) FROM reports p WHERE p.survey_id = s.id AND p.resolved = 0) AS reports
         FROM surveys s JOIN users u ON u.id = s.owner_id ${where.length ? "WHERE " + where.join(" AND ") : ""}
         ORDER BY s.updated DESC LIMIT 300`).bind(...terms, ...(status ? [status] : [])).all();
      return json(results.map(r => ({ ...r, hidden: !!r.hidden, topic_label: topicLabel(r.topic) })));
    }

    m = /^\/api\/admin\/surveys\/([a-f0-9]{10})$/.exec(path);
    if (m && method === "POST") {
      const s = await mustLoad(db, m[1]);
      const b = await readJson(request);
      if ("hidden" in b) await db.prepare("UPDATE surveys SET hidden = ? WHERE id = ?").bind(b.hidden ? 1 : 0, s.id).run();
      return json({ ok: true });
    }

    if (path === "/api/admin/reports" && method === "GET") {
      const resolved = url.searchParams.get("resolved") === "1" ? 1 : 0;
      const { results } = await db.prepare(
        `SELECT p.id, p.reason, p.created, p.resolved, s.id AS survey_id, s.title, s.hidden, COALESCE(u.name, 'Tài khoản đã xóa') AS reporter_name, COALESCE(u.email, '') AS reporter_email
         FROM reports p JOIN surveys s ON s.id = p.survey_id LEFT JOIN users u ON u.id = p.user_id
         WHERE p.resolved = ? ORDER BY p.created DESC LIMIT 300`).bind(resolved).all();
      return json(results.map(r => ({ ...r, hidden: !!r.hidden, resolved: !!r.resolved })));
    }

    m = /^\/api\/admin\/reports\/(\d+)$/.exec(path);
    if (m && method === "POST") {
      const b = await readJson(request);
      await db.prepare("UPDATE reports SET resolved = ? WHERE id = ?").bind(b.resolved ? 1 : 0, +m[1]).run();
      return json({ ok: true });
    }
  }
  throw new HttpError(404, "Không tìm thấy.");
}

export async function handle(request, env) {
  try {
    return await route(request, env);
  } catch (e) {
    if (e instanceof WaitSignal) return json({ wait: Math.ceil(e.wait), label: e.label, ...(e.reason ? { reason: e.reason } : {}) });
    if (e instanceof HttpError) return json({ error: e.message, ...(e.code ? { code: e.code } : {}) }, e.status);
    if (e instanceof LLMError) return json({ error: e.message }, 502);
    if (e?.status) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: `Lỗi server: ${e?.message || e}` }, 500);
  }
}