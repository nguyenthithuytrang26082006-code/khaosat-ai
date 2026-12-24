// Tien ich dung chung cho moi trang.
const APP_NAME = "KhảoSát AI";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fmtInt = (n) => Number(n || 0).toLocaleString("vi-VN");
const fmtDate = (ts) => (ts ? new Date(ts * 1000).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "–");
const qs = (k) => new URLSearchParams(location.search).get(k);

const TYPE_LABEL = { single_choice: "Chọn 1", multiple_choice: "Chọn nhiều", dropdown: "Danh sách thả xuống", scale: "Thang 1–5",
  rating: "Đánh giá sao", nps: "NPS 0–10", open_text: "Câu hỏi mở" };
const STATUS_LABEL = { draft: "Nháp", published: "Đang nhận trả lời", closed: "Đã đóng", archived: "Đã lưu trữ" };
const SENT = { tich_cuc: "tích cực", tieu_cuc: "tiêu cực", trung_lap: "trung lập" };
const SEV = { cao: "Cao", trung_binh: "Trung bình", thap: "Thấp" };
const RISK = { cao: "Cao", trung_binh: "Trung bình", thap: "Thấp", khong_ro: "Không rõ" };
const statusBadge = (s) => `<span class="badge ${esc(s)}">${STATUS_LABEL[s] || esc(s)}</span>`;

class ApiError extends Error { constructor(msg, status, code) { super(msg); this.status = status; if (code) this.code = code; } }

async function api(path, body, method) {
  const opts = body === undefined && !method ? {} :
    { method: method || "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) };
  let res;
  try { res = await fetch(path, opts); } catch { throw new ApiError("Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.", 0); }
  const data = await res.json().catch(() => ({ error: "Phản hồi không hợp lệ từ máy chủ." }));
  const note = res.headers.get("x-ai-note");
  if (note) { try { aiNotice(decodeURIComponent(note)); } catch { /* bo qua header hong */ } }
  if (!res.ok || data.error) throw new ApiError(data.error || res.statusText, res.status, data.code);
  return data;
}

// Thong bao co dinh khi AI phai chay bang nha cung cap du phong (vd. Groq thay Gemini): ly do + co the cham hon.
// Nguoi dung dong thi khong hien lai cung noi dung do tren trang nay.
function aiNotice(text) {
  if (!text || aiNotice.closed === text) return;
  let el = $("aiNote");
  if (!el) {
    el = document.createElement("div");
    el.id = "aiNote"; el.className = "ai-note"; el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  if (el.dataset.text === text) return;
  el.dataset.text = text;
  el.innerHTML = `<span class="ai-note-ic" aria-hidden="true">⚠</span><span class="ai-note-tx">${esc(text)}</span><button type="button" class="ai-note-x" aria-label="Đóng thông báo">×</button>`;
  el.querySelector("button").onclick = () => { aiNotice.closed = text; el.remove(); };
}

// Goi mot buoc dung AI; neu server bao "cho" (gioi han toc do cua Groq) thi dem nguoc roi goi lai.
// Buoc lon (nhieu lo y kien, file dai) goi AI nhieu lan, moi lan phai cho ~1 phut (goi mien phi 8.000 token/phut);
// cac lan da xong duoc may chu luu tam nen goi lai khong lam lai tu dau.
async function aiStep(path, body, onStatus) {
  let waited = 0;
  for (;;) {
    const r = await api(path, body);
    if (!r.wait) return { r, waited };
    if (r.wait > 300 || waited + r.wait > 1800) throw new Error(`${r.label}: phải chờ giới hạn quá lâu, hãy thử lại sau ít phút.`);
    // reason: AI qua tai / dang chuyen sang model du phong; khong co -> cho gioi han toc do
    for (let left = r.wait; left > 0; left--) {
      onStatus?.(r.reason ? `${r.reason}… còn ${left} giây` : `Đang chờ giới hạn tốc độ của ${r.label}… còn ${left} giây (dữ liệu lớn nên AI xử lý theo từng phần)`);
      await sleep(1000);
    }
    waited += r.wait;
  }
}

async function busy(btn, label, fn) {
  const old = btn.innerHTML; btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> ${esc(label)}`;
  try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = old; }
}

// ------------------------------------------------------------ dieu huong ----
let ME = null, GOOGLE = false, MAIL = true;   // MAIL: he thong da bat gui email (Brevo)
const ICON = {
  list: '<path d="M7 4h12M7 12h12M7 20h12"/><circle cx="3" cy="4" r="1"/><circle cx="3" cy="12" r="1"/><circle cx="3" cy="20" r="1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  tpl: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  check: '<path d="M4 12l5 5L20 6"/>',
  idea: '<path d="M9 18h6M10 21h4M12 3a6 6 0 00-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0012 3z"/>',
  pen: '<path d="M4 20l4-1 11-11-3-3L5 16z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  grid: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="11" width="8" height="10" rx="1.5"/><rect x="3" y="14" width="8" height="7" rx="1.5"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 016.5 3H20v16H6.5A2.5 2.5 0 014 16.5z"/><path d="M4 16.5A2.5 2.5 0 016.5 14H20M8 7h8M8 10h6"/>',
};
const svgI = (k, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
const initials = (name) => String(name || "?").trim().split(/[\s@.]+/).filter(Boolean).slice(-2).map(w => w[0]).join("").toUpperCase();
const avatar = (u) => u.avatar ? `<img src="${esc(u.avatar)}" alt="" referrerpolicy="no-referrer">` : esc(initials(u.name));

// ---------------------------------------------------- nut hien/an mat khau ----
// Gan nut 👁 vao moi o mat khau (goi lai duoc: o da co nut thi bo qua)
function pwToggles(root = document) {
  for (const inp of root.querySelectorAll('input[type="password"]:not([data-pw])')) {
    inp.dataset.pw = "1";
    const wrap = document.createElement("div"); wrap.className = "pw-wrap";
    inp.parentNode.insertBefore(wrap, inp); wrap.append(inp);
    const b = document.createElement("button");
    b.type = "button"; b.className = "pw-eye"; b.textContent = "👁"; b.title = "Hiện mật khẩu"; b.setAttribute("aria-label", "Hiện mật khẩu"); b.setAttribute("aria-pressed", "false");
    b.onclick = () => {
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      b.title = show ? "Ẩn mật khẩu" : "Hiện mật khẩu"; b.setAttribute("aria-label", b.title); b.setAttribute("aria-pressed", String(show));
      b.classList.toggle("on", show); inp.focus();
    };
    wrap.append(b);
  }
}

// Khung "kiem tra email" sau khi dang ky / khi dang nhap tai khoan chua xac minh, co nut gui lai
function checkEmailBox(el, email, next) {
  el.innerHTML = `<div class="notice ok-box"><b>📧 Kiểm tra hộp thư của bạn</b><br>Chúng tôi đã gửi link xác minh tới <b>${esc(email)}</b>.
    Bấm link trong email để kích hoạt tài khoản (link có hiệu lực 24 giờ).<br><span class="muted">Không thấy email? Hãy kiểm tra cả mục <b>Thư rác / Spam</b> và <b>Quảng cáo</b>.</span>
    <div class="actions" style="margin-top:.6rem"><button type="button" class="ghost small" id="btnResend">Gửi lại email xác minh</button><span class="muted" id="resendMsg"></span></div></div>`;
  el.querySelector("#btnResend").onclick = () => busy(el.querySelector("#btnResend"), "Đang gửi…", async () => {
    try { await api("/api/verify/resend", { email, next }); el.querySelector("#resendMsg").textContent = "Đã gửi lại. Kiểm tra cả mục Thư rác."; }
    catch (e) { el.querySelector("#resendMsg").textContent = e.message; }
  });
}

// Cau hoi de lo danh tinh trong khao sat an danh (giong src/questions.js IDENTITY_RULES)
const IDENTITY_RULES = [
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
function identityRisks(questions) {
  const n = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/\s+/g, " ");
  const out = [];
  (questions || []).forEach((q, i) => { const hit = IDENTITY_RULES.find(([re]) => re.test(n(q.question))); if (hit) out.push({ index: i, question: q.question, reason: hit[1] }); });
  return out;
}

async function initPage({ active = "", requireLogin = false, requireAdmin = false, sidebar = "" } = {}) {
  const me = await api("/api/me").catch(() => ({ user: null, google: false }));
  ME = me.user; GOOGLE = !!me.google; MAIL = me.mail !== false;
  const here = encodeURIComponent(location.pathname + location.search);
  const tab = (href, text, key) => `<a class="tn ${active === key ? "on" : ""}" href="${href}">${text}</a>`;
  const roleTabs = !ME ? "" : ME.is_admin
    ? tab("/admin?view=users", "Quản lý người dùng", "adminUsers") + tab("/admin?view=surveys", "Quản lý khảo sát", "adminSurveys") + tab("/admin", "Quản trị hệ thống", "admin")
    : ME.is_hr
      ? tab("/hr-surveys", "Quản lý khảo sát", "hrSurveys") + tab("/analyze", "Phân tích", "analyze") + tab("/feedback", "Hộp thư góp ý", "feedback")
      : tab("/dashboard", "Khảo sát của tôi", "dashboard") + tab("/answered", "Khảo sát đã trả lời", "answered");
  const bar = document.createElement("header");
  bar.className = "ab";
  bar.innerHTML = `<a class="logo" href="/"><img src="/assets/fpt-telecom.png" alt="FPT Telecom" class="logoimg"><span class="brand-wordmark">FPT Survey</span></a>
    ${tab("/", "Trang chủ", "search")}
    ${roleTabs}
    ${ME ? `<div class="mnav"><div class="who"><b>${esc(ME.name)}</b><span>${esc(ME.email)}</span></div>
      <a href="/create">+ Tạo khảo sát</a><a href="/my-feedback">Thư góp ý tôi đã gửi</a><a href="/account">Tài khoản, đổi mật khẩu</a>
      <button class="navLogout">Đăng xuất</button></div>` : ""}
    <div class="ar">
      ${ME ? `<a class="btn ol small" href="/create">+ Tạo khảo sát</a>
        <div class="dd" id="userMenu"><span class="avt" tabindex="0" title="${esc(ME.name)}">${avatar(ME)}</span>
          <div class="dm2"><div class="who"><b>${esc(ME.name)}</b><span>${esc(ME.email)}</span></div>
            <a href="/dashboard">Khảo sát của tôi</a><a href="/overview">Dashboard tổng quan</a><a href="/compare">So sánh khảo sát</a><a href="/create">Tạo khảo sát</a><a href="/create?mode=tpl">Thư viện mẫu</a><a href="/analyze">Phân tích kết quả</a><a href="/answered">Khảo sát đã trả lời</a>${ME.can_feedback ? '<a href="/feedback">Hộp thư góp ý</a>' : ""}<a href="/my-feedback">Thư góp ý tôi đã gửi</a><a href="/account">Tài khoản, đổi mật khẩu</a>${ME.is_admin ? '<a href="/admin?view=users">Quản lý người dùng</a><a href="/admin?view=surveys">Quản lý khảo sát</a><a href="/admin">Quản trị hệ thống</a>' : ME.is_hr ? '<a href="/hr-surveys">Quản lý khảo sát</a>' : ""}
            <button class="navLogout">Đăng xuất</button></div></div>`
        : `<a class="lk" href="/login?next=${here}">Đăng nhập</a><a class="btn small" href="/register?next=${here}">Đăng ký miễn phí</a>`}
      ${ME || active === "search" ? `<button class="navtog" id="navTog" aria-label="Mở menu">☰</button>` : ""}
    </div>`;
  document.body.prepend(bar);
  $("navTog")?.addEventListener("click", () => bar.classList.toggle("open"));
  $("userMenu")?.addEventListener("click", (e) => { if (!e.target.closest(".dm2")) $("userMenu").classList.toggle("open"); });
  document.addEventListener("click", (e) => { if (!e.target.closest("#userMenu")) $("userMenu")?.classList.remove("open"); });
  document.querySelectorAll(".navLogout").forEach(b => b.addEventListener("click", async () => { await api("/api/logout", {}).catch(() => {}); location.href = "/"; }));

  if (sidebar && ME) {
    const item = (href, icon, text, key) => `<a class="si2 ${sidebar === key ? "on" : ""}" href="${href}">${svgI(icon)}${text}</a>`;
    const main = document.querySelector("main"), app = document.createElement("div");
    app.className = "app";
    app.innerHTML = `<aside class="sd">${item("/dashboard", "list", "Khảo sát của tôi", "dashboard")}${item("/overview", "grid", "Dashboard tổng quan", "overview")}${item("/compare", "chart", "So sánh khảo sát", "compare")}${item("/create", "plus", "Tạo khảo sát", "create")}${item("/analyze", "chart", "Phân tích kết quả", "analyze")}
      ${item("/create?mode=tpl", "tpl", "Thư viện mẫu", "templates")}${item("/answered", "check", "Đã trả lời", "answered")}${ME.can_feedback ? item("/feedback", "mail", "Hộp thư góp ý", "feedback") : ""}
      ${!ME.is_admin ? item("/guide", "book", "Hướng dẫn", "guide") : ""}
      <div class="quota" id="sideQuota"></div></aside>`;
    main.before(app); main.classList.add("mc"); app.append(main);
    api("/api/my/quota").then(q => {
      const f = (x) => (x.limit === null ? "không giới hạn" : `còn ${Math.max(0, x.limit - x.used)}/${x.limit}`);
      $("sideQuota").innerHTML = `<b>Lượt AI hôm nay</b><br>Gợi ý câu hỏi: ${f(q.gen)}<br>Phân tích: ${f(q.ana)}`;
    }).catch(() => {});
  }
  pwToggles();
  setTimeout(() => { document.documentElement.dataset.ready = "1"; }); // danh dau trang da khoi tao xong (dung cho kiem thu)
  // Khong du quyen: chuyen huong / bao loi roi dung han script cua trang (promise khong bao gio xong, khong nem loi)
  const halt = () => new Promise(() => {});
  // Tai khoan moi tao bang Google: phai dong y dieu khoan truoc khi dung
  if (ME?.needs_terms && !/^\/(welcome|terms|privacy)/.test(location.pathname)) { location.href = `/welcome?next=${here}`; return halt(); }
  if ((requireLogin || requireAdmin) && !ME) { location.href = `/login?next=${here}`; return halt(); }
  if (requireAdmin && !ME.is_admin) { document.querySelector("main").innerHTML = `<div class="card empty">Chỉ quản trị viên mới truy cập được trang này.</div>`; return halt(); }
  return ME;
}

// Thanh tren cac trang cua mot khao sat: 1. Thiet ke -> 2. Chia se -> 3. Ket qua
function surveyBar(S, step) {
  const draft = S.status === "draft";
  const steps = [
    ["Thiết kế", draft ? `/edit?id=${S.id}` : `/s/${S.id}`],
    ["Chia sẻ", `/share?id=${S.id}`],
    ["Kết quả", draft ? null : `/results?id=${S.id}`],
  ].map(([label, href], i) => i === step ? `<a class="on" href="${href}" aria-current="page">${i + 1}. ${label}</a>`
    : href ? `<a href="${href}">${i + 1}. ${label}</a>` : `<span title="Đăng khảo sát để xem kết quả">${i + 1}. ${label}</span>`).join("");
  const el = document.createElement("div");
  el.className = "sbar";
  el.innerHTML = `<div class="sbt"><a class="crumb" href="${S.is_owner === false ? "/admin" : "/dashboard"}">${S.is_owner === false ? "Quản trị" : "Khảo sát của tôi"} ›</a>
    <b>${esc(S.title || "(Chưa có tiêu đề)")}</b>${S.code ? `<span class="badge code" title="Mã khảo sát">${esc(S.code)}</span>` : ""}${statusBadge(S.status)}${S.anonymous ? '<span class="badge anon">Ẩn danh</span>' : ""}
    ${S.version > 1 ? `<span class="badge">Phiên bản ${S.version}</span>` : ""}</div><nav class="st4">${steps}</nav>`;
  document.querySelector("main").before(el);
}

async function copyText(btn, text) {
  const old = btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = "Đã sao chép ✓"; }
  catch { btn.textContent = "Nhấn Ctrl+C để sao chép"; }
  setTimeout(() => { btn.textContent = old; }, 2000);
}

const fmtDuration = (sec) => {
  if (!sec && sec !== 0) return "–";
  const m = Math.floor(sec / 60), s = sec % 60;
  return m ? `${m} phút ${String(s).padStart(2, "0")} giây` : `${s} giây`;
};

// Han chot khao sat: "con 3 ngay 4 gio" / "con 5 gio 20 phut"
function fmtLeft(ts) {
  const sec = ts - Date.now() / 1000;
  if (sec <= 0) return "đã hết hạn";
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.max(1, Math.floor((sec % 3600) / 60));
  return d ? `còn ${d} ngày${h ? ` ${h} giờ` : ""}` : h ? `còn ${h} giờ${m ? ` ${m} phút` : ""}` : `còn ${m} phút`;
}
// <input type="datetime-local"> <-> giay (theo gio may nguoi dung)
const toLocalInput = (ts) => { const d = new Date(ts * 1000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const fromLocalInput = (v) => (v ? Math.floor(new Date(v).getTime() / 1000) : null);

// Chi chuyen huong ve duong dan noi bo (chong open redirect)
const safeNext = (n) => (n && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/dashboard");

// Nut "Dang nhap bang Google" (chi hien khi server da cau hinh Google)
const GOOGLE_SVG = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
function googleButton(el, label, next) {
  if (!GOOGLE) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="or"><span>HOẶC</span></div>
    <a class="sb" id="btnGoogle" href="/api/auth/google/start?next=${encodeURIComponent(next)}">${GOOGLE_SVG}${label}</a>`;
}
const OAUTH_ERRORS = {
  cancelled: "Bạn đã hủy đăng nhập bằng Google.",
  state: "Phiên đăng nhập Google đã hết hạn hoặc không hợp lệ. Hãy thử lại.",
  token: "Không xác thực được với Google. Hãy thử lại sau.",
  unverified: "Email Google của bạn chưa được xác minh.",
  locked: "Tài khoản của bạn đã bị quản trị viên khóa.",
  linked: "Email này đã được liên kết với một tài khoản Google khác.",
};

// ---------------------------------------------- hien thi cau hoi (tra loi) ----
function renderQuestionInputs(container, questions) {
  container.innerHTML = questions.map((q, i) => {
    const name = esc(q.id);
    let body;
    if (q.type === "single_choice" || q.type === "multiple_choice") {
      const t = q.type === "single_choice" ? "radio" : "checkbox";
      body = q.options.map(o => `<label class="opt"><input type="${t}" name="${name}" value="${esc(o)}"><span>${esc(o)}</span></label>`).join("");
    } else if (q.type === "dropdown") {
      body = `<select name="${name}" style="max-width:420px"><option value="">— Chọn —</option>${q.options.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>`;
    } else if (q.type === "scale") {
      const [lo, hi] = q.scale || ["Rất thấp", "Rất cao"];
      body = `<div class="scale" role="radiogroup">${[1, 2, 3, 4, 5].map(n => `<label><input type="radio" name="${name}" value="${n}" aria-label="${n}"><span>${n}</span></label>`).join("")}</div>
        <div class="scale-hint"><span>1 = ${esc(lo)}</span><span>5 = ${esc(hi)}</span></div>`;
    } else if (q.type === "rating") {
      body = `<div class="stars" role="radiogroup">${[5, 4, 3, 2, 1].map(n => `<input type="radio" id="${name}-s${n}" name="${name}" value="${n}"><label for="${name}-s${n}" title="${n} sao" aria-label="${n} sao">★</label>`).join("")}</div>`;
    } else if (q.type === "nps") {
      body = `<div class="scale nps" role="radiogroup">${[...Array(11).keys()].map(n => `<label><input type="radio" name="${name}" value="${n}" aria-label="${n}"><span>${n}</span></label>`).join("")}</div>
        <div class="scale-hint"><span>0 = Chắc chắn không</span><span>10 = Chắc chắn có</span></div>`;
    } else {
      body = `<textarea name="${name}" maxlength="2000" placeholder="Nhập câu trả lời của bạn…"></textarea>`;
    }
    return `<div class="q" data-q="${name}"><div class="q-title">${i + 1}. ${esc(q.question)}${q.required ? '<span class="req" title="Bắt buộc">*</span>' : ""}</div>${body}</div>`;
  }).join("");
}

function collectAnswers(form, questions) {
  const fd = new FormData(form), a = {};
  for (const q of questions) {
    if (q.type === "multiple_choice") a[q.id] = fd.getAll(q.id);
    else {
      const v = fd.get(q.id);
      a[q.id] = ["scale", "rating", "nps"].includes(q.type) && v !== null && v !== "" ? Number(v) : v;
    }
  }
  return a;
}

// Danh dau cau bat buoc chua tra loi; tra ve so thu tu cac cau thieu
function checkRequired(form, questions, answers) {
  const missing = [];
  questions.forEach((q, i) => {
    const v = answers[q.id];
    const empty = v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
    form.querySelector(`[data-q="${q.id}"]`)?.classList.toggle("invalid", q.required && empty);
    if (q.required && empty) missing.push(i + 1);
  });
  return missing;
}

// -------------------------------------------------------- bieu do ket qua ----
const PAL = ["#005BAA", "#F36F21", "#1fc16b", "#f2c230", "#3bb4c1", "#9b6fd0", "#4a7fd0", "#f08a4b"];
const pctText = (p) => String(Math.round(p * 10) / 10).replace(".", ",");

// rows: [nhan, so luong, mau?]; total: so nguoi tra loi cau hoi
function chart(rows, total, mode = "h") {
  const data = rows.map(([label, c, color], k) => {
    const p = total ? (100 * c / total) : 0;
    return { label, c, p, color: color || PAL[k % PAL.length],
      tip: `${label}: ${pctText(p)}% (${c} phản hồi) trong tổng số ${total} câu trả lời` };
  });
  if (mode === "v") {
    const max = Math.max(1, ...data.map(d => d.p));
    return `<div class="vch">${data.map(d => `<div title="${esc(d.tip)}"><b>${pctText(d.p)}%</b><i style="height:${Math.max(1, 85 * d.p / max)}%;background:${d.color}"></i><span>${esc(d.label)}</span></div>`).join("")}</div>`;
  }
  return data.map(d => `<div class="hr" title="${esc(d.tip)}"><span>${esc(d.label)}</span><div class="hb"><i style="width:${d.p}%;background:${d.color}"></i></div>
    <b>${pctText(d.p)}% <small>(${d.c})</small></b></div>`).join("");
}

function renderStat(st, mode = "h") {
  const a = st.answered || 0;
  if (st.counts) return chart(Object.entries(st.counts), a, mode);
  if (st.type === "nps") {
    const g = st.groups;
    return `<div class="row" style="margin-bottom:.4rem"><span class="kpi">${st.nps ?? "–"}</span><span class="muted">Điểm ${st.question.includes("công ty") ? "eNPS" : "NPS"} (−100 → 100) · TB ${st.mean ?? "–"}/10</span></div>` +
      (mode === "v" ? chart(Object.entries(st.distribution).map(([k, v]) => [k, v, +k >= 9 ? "#1fc16b" : +k >= 7 ? "#9aa7b5" : "#d9534f"]), a, "v")
        : chart([["Ủng hộ (9–10)", g.promoters, "#1fc16b"], ["Trung lập (7–8)", g.passives, "#9aa7b5"], ["Phản đối (0–6)", g.detractors, "#d9534f"]], a));
  }
  if (st.distribution) {
    const [lo, hi] = st.scale || ["Rất thấp", "Rất cao"];
    const label = (k) => (st.type === "rating" ? k : k === "1" ? `1 – ${lo}` : k === "5" ? `5 – ${hi}` : k);
    return `<div class="muted" style="margin-bottom:.3rem">Trung bình: <b style="color:var(--bd);font-size:1.05rem">${st.mean ?? "–"}</b>/5${st.type === "rating" ? "" : ` · 1 = ${esc(lo)}, 5 = ${esc(hi)}`}</div>` +
      chart(Object.entries(st.distribution).map(([k, v]) => [label(k), v]), a, mode);
  }
  if (st.texts) return st.texts.length ? `<div class="texts">${st.texts.map(t => `<div class="quote">“${esc(t)}”</div>`).join("")}</div>` : `<p class="muted">Chưa có ý kiến.</p>`;
  return "";
}

// ---- So lieu tung cau cua ket qua phan tich FILE (dinh dang "kind": likert/numeric/nps/choice/multi/text).
// Dung o trang Phan tich ket qua va o trang ket qua khao sat luu tu file (chua phan tich lai tren khao sat).
const fileScoreColor = (s5) => (s5 === null || s5 === undefined ? undefined : SAT_COLOR[Math.max(1, Math.min(5, Math.round(s5)))]);
const FILE_KIND_LABEL = { likert: "Thang đo", numeric: "Số", nps: "eNPS / NPS", choice: "Chọn một", multi: "Chọn nhiều", text: "Câu mở" };

function fileStatBlock(st) {
  if (st.kind === "text") return "";
  const bits = [];
  if (st.kind === "nps") {
    const g = st.groups;
    bits.push(`eNPS: <b style="color:var(--bd);font-size:1.05rem">${st.nps > 0 ? "+" : ""}${st.nps}</b> (ủng hộ 9–10: ${g.promoters} · trung lập 7–8: ${g.passives} · phản đối 0–6: ${g.detractors})`);
    bits.push(`trung bình ${st.mean}/10`);
  } else {
    if (st.mean !== undefined) bits.push(`Trung bình: <b style="color:var(--bd);font-size:1.05rem">${st.mean}</b>${st.scale ? ` (thang ${st.scale[0]}–${st.scale[1]})` : ""}`);
    if (st.median !== undefined) bits.push(`trung vị ${st.median}`);
    if (st.sd !== undefined) bits.push(`độ lệch chuẩn ${st.sd}`);
    // Cau dao chieu: % muc cao / thap tinh SAU khi dao (theo huong tot / xau)
    if (st.high_pct !== undefined) bits.push(st.reverse ? `${st.high_pct}% trả lời theo hướng tích cực` : `${st.high_pct}% mức cao`);
    if (st.low_pct !== undefined) bits.push(st.reverse ? `${st.low_pct}% theo hướng tiêu cực` : `${st.low_pct}% mức thấp`);
  }
  let note = "";
  if (st.reverse) note += `<div class="notice" style="margin:.3rem 0">↺ <b>Câu đảo chiều</b>: điểm gốc cao = tiêu cực. Khi tính chỉ số đã đảo điểm → <b>${st.mean5}/5</b> (cao = tốt).</div>`;
  if (st.alone) note += `<div class="muted" style="margin:.2rem 0">Tính riêng: không gộp vào điểm tổng hợp và điểm nhóm câu hỏi.</div>`;
  const rows = st.dist.map(d => [d[0], d[1], fileScoreColor(d[2])]);
  return note + (bits.length ? `<div class="muted" style="margin-bottom:.3rem">${bits.join(" · ")}</div>` : "") + chart(rows, st.kind === "multi" || st.kind === "choice" ? st.answered : rows.reduce((s, r) => s + r[1], 0));
}
// Ket qua AI luu tu luc phan tich file (khi "Luu thanh khao sat co ma"): stats co "kind", khong co "type"
const isFileAnalysis = (a) => (a?.stats || []).some(st => st && st.kind && !st.type);

// ------------------------------------------------- bieu do duong (SVG) ----
// Dung chung: xu huong hop thu gop y, so sanh khao sat theo cau hoi, phan tich ket qua theo tieu chi / theo ky.
// opts: { x: [nhan truc X], series: [{ name, code?, color?, values: [so | null] }], unit: "/5" | "%" | "",
//         min, max, decimals, xTitle, yTitle, labels (hien so tren diem), empty (chu khi khong co du lieu) }
// Gia tri null = khong co du lieu o diem do: duong bi ngat, KHONG noi qua va khong tu tao so lieu.
const LC_COLORS = ["#005BAA", "#F36F21", "#1fc16b", "#B3261E", "#7c3aed", "#0891b2", "#a16207", "#db2777"];
const lcNum = (v, d) => String(Math.round(v * 10 ** d) / 10 ** d).replace(".", ",");
function lineChartHtml(o) {
  const series = (o.series || []).map((s, i) => ({ ...s, color: s.color || LC_COLORS[i % LC_COLORS.length] }));
  const x = o.x || [], d = o.decimals ?? (o.unit === "%" ? 0 : 2), unit = o.unit || "";
  const vals = series.flatMap(s => s.values).filter(v => v !== null && v !== undefined && Number.isFinite(v));
  if (!x.length || !series.length || !vals.length) return `<p class="muted">${esc(o.empty || "Chưa có dữ liệu để vẽ biểu đồ.")}</p>`;
  const min = o.min ?? Math.min(0, ...vals), max = o.max ?? Math.max(...vals, min + 1);
  const W = 720, H = o.height || 280, L = 46, R = 18, T = 22, B = x.length > 6 ? 70 : 46, PAD = 28; // PAD: diem dau/cuoi khong dinh mep truc
  const step = x.length > 1 ? (W - L - R - 2 * PAD) / (x.length - 1) : 0;
  const px = (i) => (x.length > 1 ? L + PAD + i * step : (L + W - R) / 2), py = (v) => T + (H - T - B) * (1 - (v - min) / (max - min || 1));
  // Moc truc Y "tron" (1, 2, 5 x 10^k), toi da ~6 moc
  const raw = (max - min) / 5, mag = 10 ** Math.floor(Math.log10(raw || 1));
  const tstep = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => (max - min) / k <= 6) || raw;
  const ticks = [];
  for (let t = Math.ceil(min / tstep) * tstep; t <= max + 1e-9; t += tstep) ticks.push(Math.round(t * 1e6) / 1e6);
  const fmt = (v) => `${lcNum(v, d)}${unit}`;
  const showLabels = o.labels ?? (series.length <= 2 && x.length <= 10); // nhieu duong: xem so bang tooltip (tranh chong chu)
  const xMax = Math.max(6, Math.floor((x.length > 1 ? step : W) / (x.length > 6 ? 5 : 7.5)));
  const cut = (t) => (t.length > xMax ? t.slice(0, xMax - 1) + "…" : t);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.title || "Biểu đồ đường")}" preserveAspectRatio="xMidYMid meet">`;
  svg += ticks.map(t => `<line class="lc-grid" x1="${L}" x2="${W - R}" y1="${py(t)}" y2="${py(t)}"/><text class="lc-ytick" x="${L - 6}" y="${py(t) + 4}">${lcNum(t, tstep < 1 ? 1 : 0)}</text>`).join("");
  svg += x.map((t, i) => x.length > 6
    ? `<text class="lc-xtick rot" transform="translate(${px(i)},${H - B + 14}) rotate(-35)">${esc(cut(String(t)))}<title>${esc(t)}</title></text>`
    : `<text class="lc-xtick" x="${px(i)}" y="${H - B + 18}">${esc(cut(String(t)))}<title>${esc(t)}</title></text>`).join("");
  if (o.yTitle) svg += `<text class="lc-axis" x="${L - 40}" y="${T - 8}">${esc(o.yTitle)}</text>`;
  if (o.xTitle) svg += `<text class="lc-axis" x="${W - R}" y="${H - 4}" text-anchor="end">${esc(o.xTitle)}</text>`;
  // Nhan so cua 2 diem cung moc qua gan nhau -> diem thap hon dat nhan ben duoi (khong de chong chu)
  const below = new Set();
  if (showLabels) x.forEach((_, i) => {
    const pts = series.map((s, si) => [si, s.values[i]]).filter(([, v]) => v !== null && v !== undefined && Number.isFinite(v)).sort((a, b) => b[1] - a[1]);
    for (let k = 1; k < pts.length; k++) if (Math.abs(py(pts[k][1]) - py(pts[k - 1][1])) < 30) below.add(`${pts[k][0]}:${i}`);
  });
  series.forEach((s, si) => {
    let path = "", pen = false;
    s.values.forEach((v, i) => {
      if (v === null || v === undefined || !Number.isFinite(v)) { pen = false; return; }
      path += `${pen ? "L" : "M"}${px(i).toFixed(1)},${py(v).toFixed(1)}`; pen = true;
    });
    svg += `<g class="lc-s" data-s="${si}"><path d="${path}" fill="none" stroke="${s.color}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`;
    s.values.forEach((v, i) => {
      const head = `${s.name}${s.code ? ` (${s.code})` : ""}`;
      if (v === null || v === undefined || !Number.isFinite(v)) return;
      const tip = `${head}\n${x[i]}: ${fmt(v)}${s.notes?.[i] ? `\n${s.notes[i]}` : ""}`;
      svg += `<circle class="lc-pt" cx="${px(i)}" cy="${py(v)}" r="5" fill="#fff" stroke="${s.color}" stroke-width="2.4" tabindex="0" data-tip="${esc(tip)}"><title>${esc(tip)}</title></circle>`;
      if (showLabels) svg += `<text class="lc-val" x="${px(i)}" y="${py(v) + (below.has(`${si}:${i}`) ? 20 : -10)}" fill="${s.color}">${lcNum(v, d)}</text>`;
    });
    svg += `</g>`;
  });
  svg += `</svg>`;
  const legend = `<div class="lc-leg">${series.map((s, si) => `<button type="button" class="lc-key" data-s="${si}" aria-pressed="true" title="Bấm để ẩn/hiện đường này">
    <i style="background:${s.color}"></i>${s.code ? `<span class="code">${esc(s.code)}</span>` : ""}${esc(s.name)}</button>`).join("")}</div>`;
  const gaps = series.filter(s => s.values.some(v => v === null || v === undefined));
  const gapNote = o.gapNote !== false && gaps.length
    ? `<p class="muted lc-note">Đường bị ngắt: câu hỏi / chỉ số không có dữ liệu ở đợt đó (không tự tạo số liệu).</p>` : "";
  return `<div class="lnc">${svg}<div class="lc-tip hidden" role="tooltip"></div>${legend}${gapNote}</div>`;
}
// Tooltip + an/hien duong (gan mot lan cho ca trang, bieu do ve lai bang innerHTML van chay)
(function lcEvents() {
  if (typeof document === "undefined") return;
  const show = (pt) => {
    const box = pt.closest(".lnc"), tip = box?.querySelector(".lc-tip");
    if (!tip) return;
    tip.textContent = pt.dataset.tip; tip.classList.remove("hidden");
    const r = box.getBoundingClientRect(), c = pt.getBoundingClientRect();
    tip.style.left = `${Math.max(0, Math.min(r.width - 220, c.left - r.left - 100))}px`;
    tip.style.top = `${Math.max(0, c.top - r.top - tip.offsetHeight - 10)}px`;
  };
  const hide = (pt) => pt.closest(".lnc")?.querySelector(".lc-tip")?.classList.add("hidden");
  document.addEventListener("mouseover", (e) => { const pt = e.target.closest?.(".lc-pt"); if (pt) show(pt); });
  document.addEventListener("mouseout", (e) => { const pt = e.target.closest?.(".lc-pt"); if (pt) hide(pt); });
  document.addEventListener("focusin", (e) => { const pt = e.target.closest?.(".lc-pt"); if (pt) show(pt); });
  document.addEventListener("focusout", (e) => { const pt = e.target.closest?.(".lc-pt"); if (pt) hide(pt); });
  document.addEventListener("click", (e) => {
    const k = e.target.closest?.(".lc-key"); if (!k) return;
    const g = k.closest(".lnc").querySelector(`.lc-s[data-s="${k.dataset.s}"]`);
    const off = !k.classList.contains("off");
    k.classList.toggle("off", off); k.setAttribute("aria-pressed", String(!off)); g?.classList.toggle("off", off);
  });
})();

// O chon nhieu muc co tim kiem (cau hoi / tieu chi) cho bieu do. items: [{ key, label, code?, hint? }]
// onChange(keys) duoc goi moi khi chon / bo chon. Toi da `max` muc de bieu do khong roi.
const pickNorm = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
function mountPicker(el, items, selected, onChange, { max = 8, placeholder = "Tìm theo nội dung hoặc mã câu hỏi…", label = "câu hỏi" } = {}) {
  let sel = selected.filter(k => items.some(i => i.key === k)).slice(0, max);
  el.classList.add("pk");
  el.innerHTML = `<div class="pk-head"><input type="search" class="pk-q" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}">
      <span class="pk-n muted"></span><button type="button" class="ghost small pk-clear">Bỏ chọn hết</button></div>
    <div class="pk-list" role="group" aria-label="Chọn ${esc(label)}">${items.map(i => `<label class="pk-it" data-k="${esc(i.key)}" data-s="${esc(pickNorm(`${i.code || ""} ${i.label} ${i.hint || ""}`))}">
      <input type="checkbox" value="${esc(i.key)}">${i.code ? `<span class="code">${esc(i.code)}</span>` : ""}<span>${esc(i.label)}</span>${i.hint ? `<small class="muted">${esc(i.hint)}</small>` : ""}</label>`).join("")}</div>
    <div class="pk-err err"></div>`;
  const sync = () => {
    el.querySelectorAll(".pk-it input").forEach(c => { c.checked = sel.includes(c.value); });
    el.querySelector(".pk-n").textContent = `Đã chọn ${sel.length}/${Math.min(max, items.length)}`;
  };
  el.querySelector(".pk-q").addEventListener("input", (e) => {
    const q = pickNorm(e.target.value).trim();
    el.querySelectorAll(".pk-it").forEach(r => r.classList.toggle("hidden", !!q && !q.split(/\s+/).every(w => r.dataset.s.includes(w))));
  });
  el.querySelector(".pk-list").addEventListener("change", (e) => {
    const c = e.target; if (!c.matches("input[type=checkbox]")) return;
    el.querySelector(".pk-err").textContent = "";
    if (c.checked && sel.length >= max) { c.checked = false; el.querySelector(".pk-err").textContent = `Chọn tối đa ${max} ${label} để biểu đồ không bị rối.`; return; }
    sel = c.checked ? [...sel, c.value] : sel.filter(k => k !== c.value);
    sync(); onChange(sel);
  });
  el.querySelector(".pk-clear").addEventListener("click", () => { sel = []; el.querySelector(".pk-err").textContent = ""; sync(); onChange(sel); });
  sync();
  return { get: () => sel, set: (keys) => { sel = keys.slice(0, max); sync(); onChange(sel); } };
}

// ------------------------------------------------------ hop thu gop y ----
// Mau 5 muc: van dung cho bieu do thang diem cua phan tich file (fileScoreColor)
const SAT_COLOR = { 1: "#d9534f", 2: "#f08a4b", 3: "#9aa7b5", 4: "#7cc96b", 5: "#1fc16b" };
// Hop thu gop y: 3 muc hai long, xep tu tieu cuc den tich cuc
const SAT = { 1: "Không hài lòng", 2: "Bình thường", 3: "Hài lòng" };
const SAT_EMO = { 1: "😟", 2: "😐", 3: "🙂" };
const FB_COLOR = { 1: "#d9534f", 2: "#9aa7b5", 3: "#1fc16b" };
const SAT_KEYS = [1, 2, 3];
// Ban danh gia luu tu truoc khi doi sang 3 muc (thang 5 muc) -> doi diem trich dan de hien dung nhan
const sat5to3 = (k) => (k ? (k <= 2 ? 1 : k === 3 ? 2 : 3) : k);
const FB_STATUS = { new: "Mới", doing: "Đang xử lý", done: "Đã xử lý" };
const satBadge = (k) => (SAT[k] ? `<span class="satb s${k}" title="${SAT[k]}">${SAT_EMO[k]} ${SAT[k]}</span>` : `<span class="satb">Chưa phân loại</span>`);
const fmtDay = (d) => (d ? d.split("-").reverse().join("/") : "–");
const pctCell = (v) => (v === null || v === undefined ? "–" : `${v}%`);

// Thanh xep chong ty le 3 muc hai long (dist: {1..3: so thu}). Bam vao doan -> data-sat
function satStack(dist, extra = "") {
  const total = SAT_KEYS.reduce((a, k) => a + (dist[k] || 0), 0);
  if (!total) return `<div class="stk empty"><i style="width:100%"></i></div>`;
  return `<div class="stk">${SAT_KEYS.filter(k => dist[k]).map(k => {
    const p = 100 * dist[k] / total;
    return `<i style="width:${p}%;background:${FB_COLOR[k]}" data-sat="${k}" ${extra}
      title="${SAT[k]}: ${dist[k]} thư (${pctText(p)}%)">${p >= 12 ? Math.round(p) + "%" : ""}</i>`;
  }).join("")}</div>`;
}

// Bieu do + bao cao danh gia hop thu (dung chung cho trang Hop thu gop y va trang in bao cao)
function weekLabel(t, unit) {
  if (unit === "month") { const [y, m] = t.key.split("-"); return `${m}/${y}`; }
  const [, m, d] = t.key.split("-"); return `Tuần ${d}/${m}`;
}

// Danh dau phong ban / chu de co % khong hai long cao nhat (🔴) va % hai long cao nhat (🟢)
function fbRankMarks(rows) {
  const rated = rows.filter(r => r.scored);
  if (rated.length < 2) return { neg: null, pos: null };
  const negMax = Math.max(...rated.map(r => r.pct[1])), posMax = Math.max(...rated.map(r => r.pct[3]));
  return { neg: rated.filter(r => r.pct[1] === negMax).length < rated.length && negMax > 0 ? negMax : null,
    pos: rated.filter(r => r.pct[3] === posMax).length < rated.length && posMax > 0 ? posMax : null };
}
function fbPctTable(rows, { first, rowAttr, link, extraHead = "", extraCell = () => "" }) {
  const mk = fbRankMarks(rows);
  return `<div class="tbl-wrap"><table class="cmp"><thead><tr><th>${first}</th><th class="n">Số thư</th><th class="n">😟 Không hài lòng</th><th class="n">🙂 Hài lòng</th>
      <th style="min-width:200px">Tỷ lệ 3 mức</th>${extraHead}</tr></thead><tbody>` +
    rows.map(r => `<tr ${rowAttr(r)}><td>${link(r)}</td><td class="n">${r.n}</td>
      <td class="n ${r.scored && r.pct[1] === mk.neg ? "lo" : ""}">${r.scored ? pctCell(r.pct[1]) : "–"}${r.scored && r.pct[1] === mk.neg ? " 🔴" : ""}</td>
      <td class="n ${r.scored && r.pct[3] === mk.pos ? "hi" : ""}">${r.scored ? pctCell(r.pct[3]) : "–"}${r.scored && r.pct[3] === mk.pos ? " 🟢" : ""}</td>
      <td>${r.scored ? satStack(r.dist) : '<span class="muted">chưa có</span>'}</td>${extraCell(r)}</tr>`).join("") + `</tbody></table></div>`;
}

function fbChartsHtml(s, all) {
  if (!s.n) return `<div class="card empty"><div class="ico">✉</div><p>Chưa có thư góp ý nào trong phạm vi và khoảng thời gian này.</p></div>`;
  const kpi = (k) => `<div class="stat"><div class="label">${SAT_EMO[k]} ${SAT[k]}</div>
    <div class="kpi" style="color:${k === 1 && (s.pct?.[1] ?? 0) >= 50 ? "var(--bad)" : "var(--bd)"}">${pctCell(s.pct?.[k])}
      <span class="muted" style="font-size:1rem">(${s.dist?.[k] ?? 0})</span></div></div>`;
  let html = `<div class="stat-grid" style="margin-bottom:1rem">
    <div class="stat"><div class="label">Số thư góp ý</div><div class="kpi">${fmtInt(s.n)}</div></div>
    ${SAT_KEYS.map(kpi).join("")}
    <div class="stat"><div class="label">AI đã phân tích</div><div class="kpi">${s.n - (s.pending ?? 0)}<span class="muted" style="font-size:1rem">/${s.n}</span></div></div></div>`;
  if (s.pending) html += `<div class="notice">${s.pending} thư chưa được AI phân tích (thư mới gửi, hoặc thư phân tích bằng cách cũ). Bấm <b>✨ Phân tích bằng AI</b> để phân tích.</div>`;
  if (s.pending_outside) html += `<div class="notice">Còn ${s.pending_outside} thư chưa được AI phân tích nằm ngoài khoảng thời gian đang chọn. Chọn <b>“Toàn bộ thời gian”</b> để phân tích cả các thư này.</div>`;
  if (!s.scored) {
    return html + `<div class="card empty"><p>Chưa có thư nào được phân loại mức hài lòng. Bấm <b>✨ Phân tích bằng AI</b> để AI phân loại từng thư và vẽ biểu đồ.</p></div>`;
  }

  // 1. Phan bo (thu tu: Khong hai long -> Binh thuong -> Hai long)
  html += `<div class="qc"><div class="qh"><small>Biểu đồ 1 · Bấm vào một dòng để xem các thư</small></div><h3>Phân bố mức hài lòng</h3>` +
    SAT_KEYS.map(k => {
      const p = 100 * s.dist[k] / s.scored;
      return `<div class="hr click" data-sat="${k}" title="${SAT[k]}: ${s.dist[k]} thư (${pctText(p)}%)"><span>${SAT_EMO[k]} ${SAT[k]}</span>
        <div class="hb"><i style="width:${p}%;background:${FB_COLOR[k]}"></i></div><b>${pctText(p)}% <small>(${s.dist[k]})</small></b></div>`;
    }).join("") + `</div>`;

  // 2. So sanh phong ban
  let no = 2;
  if (all && s.by_box.length) {
    html += `<div class="qc"><div class="qh"><small>Biểu đồ ${no++} · Bấm vào tên phòng hoặc một đoạn màu để xem thư</small></div><h3>So sánh giữa các phòng ban</h3>` +
      fbPctTable(s.by_box, { first: "Phòng ban", rowAttr: b => `data-box="${b.id}"`, link: b => `<a href="#letters" data-box-link="${b.id}">${esc(b.name)}</a>`,
        extraHead: "<th>Chủ đề nổi bật</th>", extraCell: b => `<td>${esc(b.top_topic || "–")}</td>` }) +
      `<p class="muted" style="margin-bottom:0">🔴 % không hài lòng cao nhất · 🟢 % hài lòng cao nhất. Phòng ít thư thì tỷ lệ dễ dao động, hãy xem kèm cột “Số thư”.</p></div>`;
  }

  // 3. Theo chu de
  html += `<div class="qc"><div class="qh"><small>Biểu đồ ${no++}</small></div><h3>Theo chủ đề</h3>` +
    fbPctTable([...s.by_topic].sort((a, b) => b.n - a.n), { first: "Chủ đề", rowAttr: t => `data-topic="${t.key}"`, link: t => esc(t.label) }) + `</div>`;

  // 4. Xu huong: % khong hai long va % hai long theo tuan / thang
  const tr = s.trend.filter(t => t.scored);
  const unitName = s.unit === "month" ? "tháng" : "tuần";
  html += `<div class="qc"><div class="qh"><small>Biểu đồ ${no}</small></div><h3>Xu hướng mức hài lòng theo ${unitName}</h3>` +
    (tr.length ? lineChartHtml({ title: `Xu hướng mức hài lòng theo ${unitName}`, x: tr.map(t => weekLabel(t, s.unit)), unit: "%", min: 0, max: 100, yTitle: "% số thư",
      series: [
        { name: "Không hài lòng", color: FB_COLOR[1], values: tr.map(t => t.pct[1]), notes: tr.map(t => `${t.dist[1]}/${t.scored} thư đã phân loại`) },
        { name: "Hài lòng", color: FB_COLOR[3], values: tr.map(t => t.pct[3]), notes: tr.map(t => `${t.dist[3]}/${t.scored} thư đã phân loại`) }] }) +
      (tr.length < 2 ? `<p class="muted" style="margin-bottom:0">Cần dữ liệu từ ít nhất 2 ${unitName} để thấy xu hướng.</p>` : "")
      : `<p class="muted">Chưa có dữ liệu.</p>`) + `</div>`;
  return html;
}


function fbReportHtml(a) {
  const s = a.summary, r = s.retention_risk, old = a.scale !== 3;
  const pct = a.pct ? ` · ${SAT_KEYS.map(k => `${SAT[k]} ${pctCell(a.pct[k])}`).join(" · ")}` : "";
  let html = `<h2 style="margin-bottom:.2rem">Đánh giá tình hình: ${esc(a.scope_name)}</h2>
    <p class="muted" style="margin-top:0">${esc(a.period_label)} · ${a.n} thư (${a.scored} đã phân loại)${pct} · Phân tích bởi AI lúc ${fmtDate(a.at)}` +
    (a.usage ? ` · ${fmtInt(a.usage.tokens)} token, ${a.usage.calls} lần gọi AI` : "") + `</p>`;
  if (old) html += `<div class="notice warn">Bản đánh giá này làm theo thang 5 mức cũ. Hãy bấm <b>✨ Phân tích bằng AI</b> để phân tích lại theo 3 mức Không hài lòng / Bình thường / Hài lòng.</div>`;
  if (s.note) html += `<div class="notice warn">${esc(s.note)}</div>`;
  html += `<div class="risk ${esc(r.level)}"><b>Mức nguy cơ nghỉ việc:</b><span class="lvl">${RISK[r.level] || "Không rõ"}</span>
    <p>${esc(r.reason) || "Chưa đủ dữ liệu trong thư góp ý để đánh giá."}${evChips(r.evidence)}</p></div>`;
  html += `<h3>Tổng quan</h3><p class="summary">${esc(s.overview)}</p>`;
  if (s.focus) html += `<div class="notice warn"><b>Phòng cần chú ý nhất: ${esc(s.focus.name)}.</b> ${esc(s.focus.reason)}</div>`;
  html += `<div class="actions-box"><h3>Đề xuất cải thiện <span class="muted" style="font-weight:400">(làm được ngay trong 30 ngày tới)</span></h3>${reportItems(s.quick_actions)}</div>`;
  if (s.departments.length) html += `<h3>Vấn đề chính của từng phòng ban</h3><div class="tbl-wrap"><table><thead><tr><th>Phòng ban</th><th>Vấn đề chính</th></tr></thead><tbody>` +
    s.departments.map(d => `<tr><td>${esc(d.name)}</td><td>${esc(d.main_issue)}</td></tr>`).join("") + `</tbody></table></div>`;
  const issues = (s.issues || []).map(it => ({ ...it, text: it.cause ? `${it.text} (Nguyên nhân: ${it.cause})` : it.text }));
  html += `<h3 class="sent-tieu_cuc">Vấn đề nhân viên chưa hài lòng <span class="muted" style="font-weight:400">(xếp theo mức nghiêm trọng)</span></h3>${reportItems(issues, true)}
    <h3 class="sent-tich_cuc">Nội dung được đánh giá tích cực</h3>${reportItems(s.positives)}`;
  if (s.limitations) html += `<h3>Hạn chế của dữ liệu</h3><p class="muted" style="font-size:14px">${esc(s.limitations)}</p>`;
  const q = Object.entries(a.quotes || {});
  if (q.length) html += `<h3 style="margin-top:28px">Thư được trích dẫn</h3><p class="muted">Bấm vào mã như <span class="code">T12</span> ở trên để nhảy tới thư tương ứng.</p>` +
    q.map(([code, t]) => `<div class="theme" id="ev-${esc(code)}"><div class="theme-head"><span><span class="code">${esc(code)}</span>${esc(t.box)} · ${esc(t.topic)}</span>
      <span style="font-size:13px">${satBadge(old ? sat5to3(t.sat) : t.sat)} · ${fmtDay(t.day)}</span></div><div class="quote" style="white-space:pre-wrap">${esc(t.text)}</div></div>`).join("");
  return html;
}


// ------------------------------------------------------- bao cao AI ----
const evChips = (ev) => ev && ev.length
  ? `<span class="ev">${ev.map(c => `<a href="#ev-${esc(c)}" data-ev="${esc(c)}" title="Xem bằng chứng ${esc(c)}">${esc(c)}</a>`).join("")}</span>` : "";

// Con so AI viet khong khop so lieu (kiem tra bang code o may chu)
const unvHtml = (list) => (list && list.length
  ? `<span class="unv" title="Con số này không khớp số liệu đã tính của các mã bằng chứng. Hãy kiểm tra lại trước khi dùng.">⚠ chưa khớp số liệu: ${esc(list.join(", "))}</span>` : "");

function reportItems(list, withSev) {
  if (!list || !list.length) return `<p class="muted">Không có</p>`;
  return `<ul class="list">${list.map(it => {
    const sev = withSev && it.severity ? `<span class="sev sev-${esc(it.severity)}">${SEV[it.severity] || esc(it.severity)}</span>` : "";
    const tags = (it.auto ? `<span class="tag-auto" title="AI bỏ sót, hệ thống tự thêm từ ý kiến nghiêm trọng phát hiện theo từ khóa">hệ thống thêm</span>` : "") +
      (it.softened ? `<span class="tag-auto" title="Mẫu quá nhỏ nên hạ từ mức Cao">đã hạ mức (mẫu nhỏ)</span>` : "");
    return `<li>${sev}${esc(it.text)}${evChips(it.evidence)}${tags}${unvHtml(it.unverified)}</li>`;
  }).join("")}</ul>`;
}

// Chu de y kien mo: dem theo nhom (phong ban...) va khoi "y kien nghiem trong"
const byGroupHtml = (bg) => (bg && Object.keys(bg).length
  ? `<div class="theme-bg">Theo nhóm: ${Object.entries(bg).sort((a, b) => b[1] - a[1]).map(([g, c]) => `${esc(g)} <b>${c}</b>`).join(" · ")}</div>` : "");
function seriousHtml(s) {
  if (!s) return "";
  return `<div class="theme serious" id="ev-${esc(s.code)}"><div class="theme-head"><span><span class="code">${esc(s.code)}</span>⚠ Ý kiến nghiêm trọng</span>
    <span class="sent-tieu_cuc" style="font-size:13px">${s.count} người</span></div>
    <div class="theme-desc">Hệ thống tự phát hiện theo từ khóa (xúc phạm, quấy rối, ép buộc, an toàn…). Cần xác minh và xử lý riêng, bảo vệ người phản ánh.</div>
    ${byGroupHtml(s.by_group)}${(s.quotes || []).map(q => `<div class="quote">“${esc(q)}”</div>`).join("")}</div>`;
}

function renderSegments(seg) {
  if (!seg) return "";
  // Khao sat nhap tu file: bang so sanh luu theo dinh dang trang "Phan tich ket qua" (cols / values / index)
  if (!Array.isArray(seg.scale_questions) && Array.isArray(seg.cols)) {
    let h = `<h3>So sánh theo nhóm</h3><p class="muted">Theo câu: ${esc(seg.question || "")}. Điểm quy về thang 5. Nhóm dưới ${seg.min_group} người được làm mờ: chỉ để tham khảo, AI không kết luận dựa trên các nhóm này.</p>
      <div class="tbl-wrap"><table><thead><tr><th>Nhóm</th><th class="n">Số người</th><th class="n">Điểm chung</th>` +
      seg.cols.map(c => `<th class="n" title="${esc(c.name)}">${esc(c.name.length > 28 ? c.name.slice(0, 27) + "…" : c.name)} [${esc(c.id)}]</th>`).join("") + `</tr></thead><tbody>`;
    for (const g of seg.groups || []) {
      h += `<tr class="${g.enough ? "" : "dim"}"><td>${esc(g.group)}</td><td class="n">${g.n}</td><td class="n">${g.index ?? "–"}</td>` +
        seg.cols.map(c => `<td class="n">${g.values?.[c.id] ?? "–"}</td>`).join("") + `</tr>`;
    }
    return h + `</tbody></table></div>`;
  }
  let html = `<h3>So sánh theo nhóm</h3><p class="muted">Theo câu [${esc(seg.qid)}] ${esc(seg.question)}. ` +
    `Nhóm dưới ${seg.min_group} người được làm mờ: chỉ để tham khảo, AI không kết luận dựa trên các nhóm này.</p>`;
  if (!seg.scale_questions.length) return html + `<p class="muted">Khảo sát không có câu thang điểm / sao / NPS để so sánh.</p>`;
  html += `<div class="tbl-wrap"><table><thead><tr><th>Nhóm</th><th class="n">Số người</th>` +
    seg.scale_questions.map(q => `<th class="n" title="${esc(q.question)}">TB [${esc(q.id)}]</th>`).join("") + `</tr></thead><tbody>`;
  for (const g of seg.groups) {
    html += `<tr class="${g.enough ? "" : "dim"}"><td>${esc(g.group)}</td><td class="n">${g.n}</td>` +
      seg.scale_questions.map(q => `<td class="n">${g.means[q.id] ?? "–"}</td>`).join("") + `</tr>`;
  }
  return html + `</tbody></table></div>`;
}

// opts.rerunHint: chu nhac phan tich lai khi ket qua la ban luu tu file (trang ket qua khao sat)
function renderReport(el, a, { rerunHint = "" } = {}) {
  const s = a.summary, u = a.usage, fromFile = isFileAnalysis(a);
  let html = `<p class="muted">Phân tích bởi AI · ${a.n} câu trả lời · ${fmtDate(a.at)}` +
    (u ? ` · ${fmtInt(u.tokens)} token, ${u.calls} lần gọi AI, ${u.seconds} giây` + (u.waited ? ` (chờ giới hạn ${Math.round(u.waited)} giây)` : "") : "") + `</p>`;
  if (a.decision) html += `<p class="muted">Quyết định cần đưa ra: <b>${esc(a.decision)}</b></p>`;
  if (fromFile && rerunHint) html += `<div class="notice warn" id="fileHint">${rerunHint}</div>`;
  if (s.note) html += `<div class="notice warn">${esc(s.note)}</div>`;
  if (a.edited) html += `<div class="notice">✎ Phần chữ của bản phân tích này đã được <b>${esc(a.edited.by)}</b> chỉnh sửa lúc ${fmtDate(a.edited.at)}. Số liệu vẫn do hệ thống tính.</div>`;
  if (s.retention_risk) {
    const r = s.retention_risk;
    html += `<div class="risk ${esc(r.level)}"><b>Mức nguy cơ nghỉ việc:</b><span class="lvl">${RISK[r.level] || "Không rõ"}</span>
      <p>${esc(r.reason) || (r.level === "khong_ro" ? "Khảo sát chưa có câu hỏi đủ để đánh giá nguy cơ nghỉ việc (vd. ý định gắn bó, eNPS)." : "")}${evChips(r.evidence)}${unvHtml(r.unverified)}</p></div>`;
  } else if (a.hr) {
    html += `<div class="risk khong_ro"><b>Đánh giá nguy cơ nghỉ việc:</b><span class="lvl">Chưa đủ dữ liệu</span>
      <p>Bản phân tích chưa có kết luận nguy cơ nghỉ việc. Cần kiểm tra câu hỏi liên quan và chạy phân tích AI lại nếu phù hợp.</p></div>`;
  }
  html += `<h3>Tóm tắt</h3><p class="summary">${esc(s.summary)}${unvHtml(s.summary_unverified)}</p>`;
  if (s.quick_actions) html += `<div class="actions-box"><h3>Việc nên làm ngay <span class="muted" style="font-weight:400">(30 ngày tới)</span></h3>${reportItems(s.quick_actions)}</div>`;
  html += `
    <h3>Điểm nổi bật</h3>${reportItems(s.highlights)}
    <h3 class="sent-tieu_cuc">Vấn đề <span class="muted" style="font-weight:400">(xếp theo mức nghiêm trọng)</span></h3>${reportItems(s.issues, true)}
    <h3 class="sent-tich_cuc">Điểm tích cực</h3>${reportItems(s.positives)}
    <h3>Ý kiến đáng chú ý</h3>${reportItems(s.notable)}
    <h3>Đề xuất dài hạn</h3>${reportItems(s.recommendations)}`;
  if (s.limitations) html += `<h3>Hạn chế của dữ liệu</h3><p class="muted" style="font-size:14px">${esc(s.limitations)}</p>`;
  html += renderSegments(a.segments);
  html += `<h3 style="margin-top:28px">Bằng chứng chi tiết</h3>
    <p class="muted">Ngưỡng "nổi bật": từ ${a.threshold} người trở lên. Bấm vào mã như <span class="code">q3</span>, <span class="code">C1</span> ở trên để nhảy tới đây.</p>`;
  for (const st of a.stats) {
    html += `<div class="qc" id="ev-${esc(st.id)}"><div class="qh"><small><span class="code">${esc(st.id)}</span>${TYPE_LABEL[st.type] || FILE_KIND_LABEL[st.kind] || "Câu hỏi"} · ${fmtInt(st.answered || 0)} trả lời</small></div>
      <h3>${esc(st.group ? `${st.group} – ${st.question}` : st.question)}</h3>`;
    if (st.type === "open_text" || st.kind === "text") {
      html += (st.themes || []).length ? st.themes.map(t => `<div class="theme" id="ev-${esc(t.code)}">
        <div class="theme-head"><span><span class="code">${esc(t.code)}</span>${esc(t.name)}</span>
        <span class="sent-${esc(t.sentiment)}" style="font-size:13px">${SENT[t.sentiment] || ""} · ${t.count} người</span></div>
        ${t.description ? `<div class="theme-desc">${esc(t.description)}</div>` : ""}${byGroupHtml(t.by_group)}
        ${t.examples.map(e => `<div class="quote">“${esc(e)}”</div>`).join("")}</div>`).join("") : `<p class="muted">Không có ý kiến cụ thể.</p>`;
      html += seriousHtml(st.serious);
      if (st.no_content) html += `<p class="muted">${st.no_content} người trả lời không có nội dung cụ thể (vd. "không có ý kiến").</p>`;
    } else html += st.kind && !st.type ? fileStatBlock(st) : renderStat(st);
    html += `</div>`;
  }
  el.innerHTML = html;
}

// Bam ma bang chung -> cuon toi muc chi tiet
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-ev]");
  if (!a) return;
  e.preventDefault();
  const el = document.getElementById("ev-" + a.dataset.ev);
  if (!el) {
    // Chua co muc chi tiet (vd. chua chay phan tich AI o trang ket qua): mo tab AI de thay nut phan tich
    const ai = document.querySelector('.stab button[data-tab="ai"]');
    if (ai) { ai.click(); window.scrollTo({ top: 0, behavior: "smooth" }); }
    return;
  }
  // Muc chi tiet nam trong tab dang an (vd. bam ma o tab "Chi so nhan su", chi tiet o tab AI) -> mo tab do truoc
  const tab = el.closest("section[id^='tab-']");
  if (tab && tab.classList.contains("hidden")) document.querySelector(`.stab button[data-tab="${tab.id.slice(4)}"]`)?.click();
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
});

// ------------------------------------------------------------- ma QR ----
// Dung thu vien qrcode-generator (nap tu cdnjs) roi ve len canvas de tai ve dang PNG
function drawQR(canvas, text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), margin = 3, scale = 8, size = (n + margin * 2) * scale;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
}