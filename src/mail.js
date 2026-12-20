// Gui email (xac minh email, dat lai mat khau) qua Brevo (HTTP API v3).
// Cau hinh: BREVO_API_KEY (bi mat, dang "xkeysib-..."), MAIL_FROM (dia chi nguoi gui da xac minh tren Brevo), MAIL_FROM_NAME (tuy chon).
// Chua co khoa: chi khi chay tren may (localhost) moi in link ra log de thu; tren web that thi bao loi, KHONG in ma ra log.
// Kiem thu: env.MAIL_OUTBOX = [] -> thu duoc luu vao mang thay vi gui.
import { HttpError } from "./http.js";

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isLocal = (request) => { try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname); } catch { return false; } };

export const mailConfigured = (env) => !!(env.BREVO_API_KEY && env.MAIL_FROM);
// Che do gui email BAT khi da cau hinh Brevo (hoac dang kiem thu voi MAIL_OUTBOX). TAT: khong xac minh email, khong co quen mat khau.
export const mailEnabled = (env) => mailConfigured(env) || Array.isArray(env.MAIL_OUTBOX);

export async function sendMail(env, request, { to, subject, text, html }) {
  if (Array.isArray(env.MAIL_OUTBOX)) { env.MAIL_OUTBOX.push({ to, subject, text, html }); return; }
  if (!mailConfigured(env)) {
    if (isLocal(request)) { console.log(`\n[mail:dev] Chưa cấu hình BREVO_API_KEY/MAIL_FROM -> không gửi thật.\n  Tới: ${to}\n  Tiêu đề: ${subject}\n${text}\n`); return; }
    throw new HttpError(503, "Hệ thống chưa cấu hình gửi email. Vui lòng liên hệ quản trị viên.");
  }
  let res;
  try {
    res = await fetch(BREVO_URL, {
      method: "POST",
      headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { email: env.MAIL_FROM, name: env.MAIL_FROM_NAME || "KhảoSát AI" }, to: [{ email: to }], subject, textContent: text, htmlContent: html }),
    });
  } catch { throw new HttpError(502, "Không kết nối được dịch vụ gửi email. Vui lòng thử lại sau."); }
  if (!res.ok) {
    // Chi ghi ma loi + noi dung loi cua Brevo (khong co khoa, khong co link)
    console.log(`[mail] Brevo trả lỗi ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
    throw new HttpError(502, "Không gửi được email. Vui lòng thử lại sau ít phút.");
  }
}

// ------------------------------------------------------------- mau thu ----
function layout(title, intro, link, button, outro) {
  const text = `${intro}\n\n${button}: ${link}\n\n${outro}\n\n— KhảoSát AI`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f7fb;font-family:Arial,Helvetica,sans-serif;color:#1c2a3a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:12px;padding:28px">
<tr><td><h2 style="margin:0 0 12px;color:#0a2a57">${esc(title)}</h2>
<p style="line-height:1.55">${esc(intro).replace(/\n/g, "<br>")}</p>
<p style="margin:24px 0"><a href="${esc(link)}" style="background:#f36f21;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold;display:inline-block">${esc(button)}</a></p>
<p style="font-size:13px;color:#5b6b7e;line-height:1.5">Nếu nút không bấm được, hãy mở link sau:<br><a href="${esc(link)}" style="color:#005baa;word-break:break-all">${esc(link)}</a></p>
<p style="font-size:13px;color:#5b6b7e;line-height:1.5">${esc(outro).replace(/\n/g, "<br>")}</p>
<p style="font-size:13px;color:#5b6b7e">— KhảoSát AI</p></td></tr></table></td></tr></table></body></html>`;
  return { text, html };
}

export const verifyMail = (name, link) => ({
  subject: "Xác minh email đăng ký KhảoSát AI",
  ...layout("Xác minh email của bạn", `Chào ${name},\nBạn vừa đăng ký tài khoản KhảoSát AI. Hãy bấm nút bên dưới để xác minh email và bắt đầu sử dụng.`,
    link, "Xác minh email", "Link có hiệu lực trong 24 giờ và chỉ dùng được một lần.\nNếu bạn không đăng ký, hãy bỏ qua email này."),
});

export const resetMail = (name, link) => ({
  subject: "Đặt lại mật khẩu KhảoSát AI",
  ...layout("Đặt lại mật khẩu", `Chào ${name},\nChúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản KhảoSát AI của bạn.`,
    link, "Đặt mật khẩu mới", "Link có hiệu lực trong 30 phút và chỉ dùng được một lần.\nNếu bạn không yêu cầu, hãy bỏ qua email này: mật khẩu của bạn vẫn giữ nguyên."),
});

// Tai khoan chi dang nhap bang Google ma bam "Quen mat khau"
export const googleOnlyMail = (name, link) => ({
  subject: "Đăng nhập KhảoSát AI bằng Google",
  ...layout("Tài khoản của bạn dùng Google", `Chào ${name},\nBạn vừa yêu cầu đặt lại mật khẩu, nhưng tài khoản KhảoSát AI của bạn đăng nhập bằng Google nên không có mật khẩu riêng.`,
    link, "Đăng nhập bằng Google", "Nếu bạn không yêu cầu, hãy bỏ qua email này."),
});


// Thu moi tham gia khao sat. Link duoc tao boi backend, khong nhan link tuy y tu frontend.
export const surveyInvitationMail = (title, description, link, closesAt = null) => {
  const intro = description
    ? `Bạn được mời tham gia khảo sát “${title}”.\n\n${description}`
    : `Bạn được mời tham gia khảo sát “${title}”.`;
  const deadline = closesAt
    ? `Khảo sát dự kiến đóng lúc ${new Date(closesAt * 1000).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}.`
    : "Khảo sát hiện chưa đặt hạn chót.";
  return {
    subject: `Mời tham gia khảo sát: ${title}`,
    ...layout(`Mời tham gia khảo sát: ${title}`, intro, link, "Tham gia khảo sát",
      `${deadline}\nNếu bạn không muốn tham gia, bạn có thể bỏ qua email này.`),
  };
};
