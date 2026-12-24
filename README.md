# KhảoSát AI

Nền tảng tạo khảo sát trực tuyến có trợ lý AI, tập trung vào **khảo sát nhân sự và giữ chân nhân viên**. Đây là dự án học tập (bài tập cuối kỳ).

🔗 Bản chạy thật: **https://fptsurvey.pages.dev**. Địa chỉ cũ https://khaosat-ai-490.pages.dev tự chuyển sang địa chỉ mới, giữ nguyên đường dẫn.

## Tính năng

- **3 cách tạo khảo sát**
  - Từ ý tưởng: mô tả mục đích, AI gợi ý bộ câu hỏi (kèm câu hỏi phân nhóm phòng ban / thâm niên / cấp bậc).
  - Từ mẫu có sẵn: 30 mẫu nhân sự (eNPS, onboarding 30/90 ngày, stay interview, exit survey, kiệt sức, lương thưởng…).
  - Từ đầu: tự soạn câu hỏi.
- **Nhiều loại câu hỏi**: một lựa chọn, nhiều lựa chọn, thang đo đồng ý, đánh giá sao, NPS, câu hỏi mở.
- **Ẩn danh**: khảo sát nhân sự mặc định ẩn danh; người trả lời luôn được báo trước.
- **Chia sẻ**: link + mã QR, đóng/mở khảo sát, quản lý phiên bản.
- **Kết quả**: biểu đồ từng câu, xem từng câu trả lời, xuất CSV, thời gian làm bài trung bình.
- **Phân tích bằng AI**: tóm tắt, chủ đề nổi bật, **mức nguy cơ nghỉ việc** (có dẫn chứng) và **việc nên làm ngay**.
- **Hộp thư góp ý ẩn danh**: HR tạo mỗi phòng ban một hộp thư và gửi một link chung (kèm mã QR); nhân viên đăng nhập để gửi nhưng HR **không thấy** người gửi. HR đổi trạng thái, trả lời (nhân viên xem ở "Thư tôi đã gửi").
  - AI chấm **mức hài lòng 1–5 từng thư** (lưu lại, không chấm lại), web tự vẽ biểu đồ: phân bố, so sánh phòng ban, theo chủ đề, xu hướng theo tuần/tháng.
  - AI viết đánh giá tình hình cho tất cả phòng ban hoặc từng phòng: nguy cơ nghỉ việc, phòng cần chú ý, việc nên làm ngay (có trích dẫn thư làm bằng chứng).
- **Tài khoản**: đăng ký bằng email/mật khẩu hoặc **đăng nhập bằng Google** (OAuth 2.0 + PKCE).
- **Phân quyền**: Người dùng (tạo khảo sát, gửi góp ý) · **HR** (tạo hộp thư góp ý) · **Admin**. Admin tạo tài khoản HR (đăng nhập bằng tên đăng nhập, phân biệt hoa thường) hoặc bật quyền HR cho người dùng đã đăng ký. Mọi tài khoản có mật khẩu đều đổi được mật khẩu.
- **Quản trị**: xử lý báo cáo vi phạm, ẩn/xóa khảo sát, khóa tài khoản, chỉnh hạn mức AI, cấp quyền HR, đặt lại mật khẩu tài khoản HR.

## Công nghệ

| Phần | Công nghệ |
|---|---|
| Giao diện | HTML, CSS, JavaScript thuần (không framework) |
| Máy chủ | Cloudflare Pages Functions |
| Cơ sở dữ liệu | Cloudflare D1 (SQLite) |
| AI | Groq API (`openai/gpt-oss-120b`, đầu ra JSON có schema) |
| Đăng nhập | Mật khẩu băm PBKDF2, Google OAuth 2.0 |

## Cấu trúc thư mục

```
public/          Giao diện (các trang .html, assets/app.css, assets/app.js)
functions/       Điểm vào Cloudflare Pages Functions (chuyển tiếp sang src/)
src/
  app.js         Định tuyến API
  auth.js        Đăng ký, đăng nhập, phiên
  google.js      Đăng nhập Google
  db.js          Tạo/cập nhật bảng D1
  survey.js      Gợi ý câu hỏi và phân tích bằng AI
  feedback.js    Hộp thư góp ý: API, AI chấm mức hài lòng, thống kê
  llm.js         Gọi Groq / Gemini
  templates.js   30 mẫu khảo sát nhân sự
  questions.js   Kiểm tra dữ liệu câu hỏi, chủ đề
test/            Kiểm thử API (local.mjs) và giao diện (ui.mjs)
scripts/         create-account.mjs: tạo tài khoản admin/HR · seed-demo.mjs: nạp / xóa dữ liệu demo
schema.sql       Cấu trúc cơ sở dữ liệu
wrangler.toml    Cấu hình Cloudflare
```

## Chạy trên máy

Yêu cầu: Node.js 20+.

```bash
npm install
cp .dev.vars.example .dev.vars   # điền GROQ_API_KEY, APP_SECRET
npm run dev                      # mở http://localhost:8788
```

Chạy kiểm thử:

```bash
npm test
```

## Triển khai lên Cloudflare

```bash
npx wrangler login
npx wrangler d1 create khaosat-db          # rồi cập nhật database_id trong wrangler.toml
npx wrangler pages secret put GROQ_API_KEY --project-name fptsurvey
npx wrangler pages secret put APP_SECRET   --project-name fptsurvey
# Tùy chọn, để bật đăng nhập Google:
npx wrangler pages secret put GOOGLE_CLIENT_ID     --project-name fptsurvey
npx wrangler pages secret put GOOGLE_CLIENT_SECRET --project-name fptsurvey
npm run deploy
```

Các bảng trong D1 được tạo tự động ở lần gọi API đầu tiên. Sau đó tạo tài khoản admin (mật khẩu đọc từ biến môi trường, không ghi vào file):

```bash
SQL=$(PASSWORD='mat-khau-manh' node scripts/create-account.mjs Admin_account "Quản trị viên" admin)
npx wrangler d1 execute khaosat-db --remote --command "$SQL"
```

Với đăng nhập Google, tạo OAuth client loại *Web application* trên Google Cloud và thêm Authorized redirect URI:
`https://<ten-mien-cua-ban>/api/auth/google/callback`

### Địa chỉ cũ khaosat-ai-490.pages.dev

Từ 24/12/2026 web chạy trên dự án Pages `fptsurvey` (https://fptsurvey.pages.dev) ở **tài khoản Cloudflare mới**, với CSDL D1 riêng (dữ liệu chép từ CSDL cũ lúc chuyển). GitHub Actions deploy bằng 2 secret `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` của tài khoản mới.

Dự án cũ `khaosat-ai` (tài khoản cũ) chỉ còn bản chuyển hướng `scripts/chuyen-huong/`: mọi đường dẫn được chuyển sang địa chỉ mới (GET 301, POST 308, giữ nguyên tham số), nên link khảo sát và mã QR đã gửi vẫn dùng được. Deploy lại bản này (đăng nhập tài khoản cũ): `sh scripts/chuyen-huong/deploy.sh`. CSDL D1 cũ giữ nguyên làm bản sao lưu, không còn được ghi.


## Lưu ý

- Kết quả do AI gợi ý và phân tích chỉ mang tính tham khảo.
- Không có khóa bí mật nào trong mã nguồn; tất cả được lưu dưới dạng secret của Cloudflare.

### Thư viện mẫu trên trang chủ

Trang chủ hiển thị riêng các mẫu có sẵn từ `/api/templates`, hỗ trợ tìm kiếm có dấu/không dấu, lọc chủ đề, xem trước và chuyển đến trang tạo khảo sát (cần đăng nhập). Chạy `node test/templates.mjs` để kiểm tra dữ liệu mẫu.

### Quản lý khảo sát, gửi lời mời qua email (bản hợp nhất)

Xem `docs/TICH_HOP.md` (nguồn gốc từng chức năng, lỗi đã sửa, kết quả kiểm thử) và `docs/HUONG_DAN.md` (chạy trên máy, sao lưu D1, triển khai).
Điểm cần nhớ: gửi lời mời qua email cần `BREVO_API_KEY` và `MAIL_FROM`; ngày bắt đầu khảo sát không được ở quá khứ; xóa khảo sát đã có phản hồi bắt buộc phải xác nhận (`confirm_delete_responses: true`).

### Hộp thư góp ý: phân tích AI 3 mức, giới hạn token

- AI phân loại từng thư theo 3 mức **Không hài lòng → Bình thường → Hài lòng** và phân tích: vấn đề, nguyên nhân, ảnh hưởng, mức độ, hướng xử lý, kèm một câu trích nguyên văn trong thư. Trích dẫn không khớp đúng thư thì kết quả bị loại và thư được gửi lại AI một lần (chống nhầm mã thư). Phần nào thư không nói tới ghi "Chưa đủ thông tin…".
- Số liệu (tỷ lệ % từng mức, theo phòng ban / chủ đề / tuần) do code tính từ mức của từng thư. Điểm 5 mức cũ được đổi tự động một lần: 1–2 → Không hài lòng, 3 → Bình thường, 4–5 → Hài lòng.
- Mỗi lần gọi AI: phần gửi đi (ước lượng 2,5 ký tự/token, phía an toàn) + phần AI viết ra (`max_completion_tokens`) ≤ `LLM_TOKEN_CAP` (8.000). Lô thư tự thu nhỏ theo độ dài thư. Trước khi chạy, hệ thống kiểm tra hạn mức trong ngày (`GROQ_DAILY_TOKENS`, `GROQ_DAILY_CALLS`, số lần gọi còn lại Groq báo về) và báo ngay nếu không đủ.

### Nhà cung cấp AI: Gemini Flash Lite → Gemini 3.1 Flash Lite → Groq

- Mặc định (`wrangler.toml`): `LLM_PROVIDER = "gemini"`, `GEMINI_MODEL = "gemini-3.5-flash-lite"`, `GEMINI_FALLBACK_MODEL = "gemini-3.1-flash-lite"`, dự phòng cuối là Groq (`GROQ_MODEL`). Cần secret `GEMINI_API_KEY` (và `GROQ_API_KEY`) trên Cloudflare Pages; thiếu khóa Gemini thì chỉ dùng Groq.
- Gói Gemini miễn phí (project KhaoSatAI): Flash Lite 15 lần/phút, 250.000 token/phút, **500 lần/ngày mỗi model**. Gemini 3.x Flash (không Lite) chỉ 20 lần/ngày và hay quá tải nên không dùng.
- Mỗi model: quá tải (503), lỗi máy chủ (500/502/504), treo quá 60 giây hoặc mất kết nối → chờ 5, 10, 15, 20 giây rồi thử lại (`LLM_RETRY_WAITS`); lỗi lần thứ 5 liên tiếp → tạm bỏ model 15 phút (`LLM_DOWN_MINUTES`) và chuyển sang model sau. Hết hạn mức ngày → tạm bỏ tới khi được cấp lại, chuyển ngay. Lỗi khóa / quyền / model (401, 403 vd. project không được dùng gói miễn phí, 404 model không còn, 400 "API key not valid") → tạm bỏ 60 phút, chuyển ngay. Trạng thái lưu ở bảng `kv` (`fail:*`, `down:*`), xem được ở trang Quản trị.
- Khi chuyển model, trình duyệt gọi lại bước đang làm; dữ liệu được chia lại theo trần của model mới (Gemini 30.000 token/lần, Groq 8.000), các phần đã xong lấy lại từ bộ nhớ tạm.
- Trước khi phân tích (file kết quả, khảo sát trên web, hộp thư) hệ thống kiểm tra hạn mức ngày của cả chuỗi và báo ngay nếu không đủ.
- Gói Gemini miễn phí: Google có thể dùng nội dung gửi lên để cải thiện sản phẩm (đã ghi ở trang Quyền riêng tư). Dữ liệu nhân sự thật nên dùng gói trả phí.

### Đọc file kết quả có dòng tên phần / tiêu đề bảng

- Dòng 1 chỉ có vài ô chữ (vd. "A. CÂU HỎI GẠN LỌC" trong ô gộp, hoặc "KẾT QUẢ KHẢO SÁT 2026") và dòng ngay dưới có chữ ở gần đủ các cột → dòng dưới là tiêu đề (`parseTable` trong `public/assets/fileimport.js`). Tên phần chỉ thành nhóm câu hỏi khi các câu chấm điểm chia ra từ 2 phần trở lên.
- Câu chọn có tiêu đề giống câu mở ("Điều gì…", "Lý do…") nhưng chỉ có vài đáp án ngắn lặp lại vẫn là câu chọn (code đếm chính xác, không gửi AI).

### Trần token cho MỌI lần gọi AI

- Mọi lần gọi AI (gợi ý câu hỏi, tạo khảo sát từ file, nhóm chủ đề câu mở, tóm tắt kết quả, phân tích file, so sánh, gợi ý nhãn, hộp thư) đều có trần phần AI viết ra và được kiểm tra trước khi gửi: phần gửi đi (ước lượng) + phần AI viết ra ≤ 95% trần của model đang dùng (Groq `LLM_TOKEN_CAP` 8.000, Gemini `GEMINI_TOKEN_CAP` 30.000). Không bao giờ gửi yêu cầu mà nhà cung cấp sẽ từ chối (lỗi 413).
- Dữ liệu lớn không bị bỏ, chỉ xử lý thành nhiều lần gọi (`src/fit.js`):
  - Ý kiến câu mở: thường cả câu hỏi trong 1 lần gọi (tối đa 120 ý kiến, vượt trần thì chia lô theo độ dài); lô bị cắt ngang thì chia đôi gọi lại; ý kiến AI chưa xếp vào chủ đề nào được gửi lại 1 lần (kèm tên chủ đề đã có); nhiều chủ đề thì gộp theo nhiều vòng.
  - Tóm tắt kết quả (khảo sát trên web và file tải lên): thử bản mô tả đầy đủ → bản gọn → bản rất gọn; vẫn không vừa thì AI nhận xét từng phần câu hỏi rồi viết nhận xét tổng từ các nhận xét đó. Con số vẫn do code tính và được đối chiếu như cũ.
  - Tạo khảo sát từ file Word/PDF dài: chia văn bản thành nhiều phần (cắt trước câu hỏi mới, không tách câu hỏi khỏi các lựa chọn), ghép câu hỏi và bỏ câu trùng.
- Một bước gọi AI nhiều lần thì mỗi lần thường phải chờ ~1 phút (8.000 token/phút). Kết quả từng lần được lưu tạm 1 giờ (bảng `kv`, khóa `aic:`), nên khi trình duyệt chờ xong và gọi lại, các lần đã xong không bị gọi lại.
- Lỗi từ Groq hiển thị bằng tiếng Việt, đã bỏ mã tổ chức (`org_…`) và lời quảng cáo nâng cấp.

### Biểu đồ đường

- **So sánh khảo sát**: chỉ số chung và điểm từng câu hỏi theo các khảo sát (trục ngang theo thời gian).
  - **Chỉ số chính của chủ đề** ở dòng đầu (vd. chủ đề WEN: *Điểm môi trường làm việc*): trung bình các câu cho điểm **có ở mọi khảo sát đang so sánh** (câu chỉ có ở một số kỳ không được tính và được báo). Không cần từ khóa hay nhãn.
  - **Thứ tự các kỳ** theo *Kỳ khảo sát* (năm hoặc tháng/năm, nhập ở form “Lưu thành khảo sát có mã”, điền sẵn năm trong tên file); chưa nhập thì lấy năm ghi trong tên khảo sát (vd. `HR-WEN_2024`); không có thì theo lúc đăng/lưu (có cảnh báo).
  - Chỉ số không có dữ liệu ở khảo sát nào (vd. hài lòng/gắn kết/nghỉ việc khi không có câu tương ứng, tỷ lệ phản hồi khi chưa nhập số người được mời) không hiện thành dòng “—” mà ghi lý do ở cuối bảng, và không gửi cho AI tóm tắt.
  - **Tiêu chí con theo chủ đề** (`src/criteria.js`, 9 chủ đề HR, vd. WEN: Không gian, thiết bị & an toàn · Thông tin & phối hợp · Hợp tác & hỗ trợ · Tôn trọng & an toàn khi góp ý; thêm *Đánh giá chung* cho câu “Nhìn chung…”). Nút **✨ AI xếp câu vào tiêu chí** xếp các câu chưa có tiêu chí của mọi khảo sát đang so sánh trong một lần (câu giống nội dung gộp lại, tốn 1 lượt gợi ý), lưu vào câu hỏi (`q.crit`, `q.crit_by`). “Xem / sửa câu thuộc từng tiêu chí” để sửa tay; AI không đè cách xếp đã sửa. Câu xếp “Không thuộc tiêu chí nào” không tính vào điểm chung. Điểm tiêu chí = TB các câu thuộc tiêu chí có ở mọi khảo sát.
  - Nút ✎ dưới tên khảo sát: sửa **Kỳ khảo sát** và **Số người được mời** cả khi khảo sát đã đăng, đã đóng hoặc lưu từ file (`POST /api/surveys/:id/info`).
  - Chỉ ghép câu có nội dung giống nhau (bỏ qua hoa/thường, dấu câu, khoảng trắng) và cùng loại câu; câu không có ở khảo sát nào được báo rõ, đường bị ngắt, không tự tạo số liệu.
- **Phân tích kết quả / Dashboard phân tích**: điểm trung bình hoặc % đồng thuận theo nhóm tiêu chí hay từng câu hỏi (1 kỳ), và theo các kỳ (khi có file kỳ trước / phiên bản trước).
- Có chú giải (bấm để ẩn/hiện đường), tooltip khi rê chuột, ô chọn câu hỏi có tìm kiếm, tối đa 8 đường. Vẽ bằng SVG (`lineChartHtml` trong `public/assets/app.js`), không dùng thư viện ngoài.
