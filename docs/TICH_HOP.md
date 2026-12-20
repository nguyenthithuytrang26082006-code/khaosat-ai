# Báo cáo hợp nhất khaosat-ai (chức năng 3, 4, 5, 6)

Bản này lấy `khaosat-ai-main.zip` làm nền, áp lần lượt 4 bản chức năng, sửa các lỗi phát hiện khi ghép và bổ sung kiểm thử.
Không có thay đổi cấu trúc cơ sở dữ liệu: `schema.sql` và `src/db.js` giữ nguyên, **không cần migration**, dữ liệu D1 hiện có dùng tiếp được.

## 1. Nguồn gốc từng chức năng

| ZIP đầu vào | Chức năng | File khác bản gốc |
|---|---|---|
| `khaosat-ai-main.zip` | Nền | – |
| `khaosat-ai-main-upgraded.zip` | 3. Đánh giá nguy cơ nghỉ việc | `src/dashboard.js`, `public/overview.html`, `public/assets/{app.js,app.css,insights.js}`, `package.json`, `test/dashboard.mjs` (mới) |
| `khaosat-ai-main-email-feature.zip` | 4. Gửi link khảo sát qua email | `src/app.js`, `src/mail.js`, `public/share.html` |
| `khaosat-ai-main-updated.zip` | 5. Quản lý khảo sát | `src/app.js`, `src/questions.js`, `public/dashboard.html`, `public/edit.html`, `test/local.mjs` |
| `khaosat-ai-thu-vien-mau.zip` | 6. Thư viện mẫu | `src/templates.js`, `public/index.html`, `public/create.html`, `README.md`, `package.json`, `test/templates.mjs` (mới) |

File bị nhiều bản cùng sửa: `src/app.js` (chức năng 4 và 5, áp chồng sạch vì sửa khác vị trí) và `package.json` (chức năng 3 và 6, ghép tay dòng `test`).

## 2. Lỗi phát hiện khi ghép và cách xử lý

1. **Gửi email, regex bị escape thừa** (`src/app.js`, `public/share.html`, `src/mail.js`). Dấu `\\` làm danh sách email bị tách ở chữ `n`/`r`, email có chữ `s` bị coi là không hợp lệ (`user@example.com` bị từ chối), nội dung thư lẫn ký tự `\n`. Đã sửa.
2. **Quản lý khảo sát, `duplicateIds` chưa được khai báo** trong `public/dashboard.html`, nên danh sách "Khảo sát của tôi" lỗi JavaScript và không hiện gì; bộ lọc "Quản lý" chưa được áp dụng. Đã hoàn thiện (xem mục 3).
3. **Quy tắc ngày quá khứ đặt trong hàm dùng chung `dayToTs`** (`src/questions.js`), làm bộ lọc "Từ ngày/Đến ngày" của Dashboard trả lỗi 400 khi chọn ngày cũ. Đã tách thành `assertNotPastDay`, chỉ áp dụng cho ngày bắt đầu khảo sát. Ngày bắt đầu đã lưu mà không đổi vẫn được phép lưu (bản nháp cũ không bị kẹt khi ngày đó trôi vào quá khứ).
4. **Thư viện mẫu ở trang chủ, regex bỏ dấu sai** (`public/index.html`, `[\\u0300-\\u036f]`), nên tìm không dấu không hoạt động. Đã sửa.
5. **Test cũ kỳ vọng 20 mẫu / 6–10 câu**, trong khi thư viện nay có 30 mẫu / 6–15 câu. Đã cập nhật `test/local.mjs`, `test/ui.mjs`.
6. Test cũ `from=2026-12-05&to=2026-12-01` từng "đạt" vì sai lý do (ngày đã ở quá khứ nên bị lỗi do lỗi số 3). Nay đã có test riêng cho cả hai trường hợp.

## 3. Hành vi mới đáng chú ý

- **Khảo sát có khả năng trùng** (chỉ cảnh báo, không tự xóa/gộp): cùng tên (không phân biệt hoa thường, dấu, khoảng trắng), cùng chủ đề, cùng đối tượng và phòng ban, và không phải các phiên bản của cùng một khảo sát. Có bộ lọc "Quản lý: Có khả năng trùng / Chủ đề không hoạt động / Bị quản trị viên ẩn".
- **Xóa khảo sát đã có phản hồi**: API `POST /api/surveys/:id/delete` trả `409` nếu khảo sát có câu trả lời mà body không có `"confirm_delete_responses": true`. Giao diện (Dashboard, trang chia sẻ, trang admin) gửi cờ này sau khi người dùng xác nhận; Dashboard hỏi xác nhận hai lần khi có phản hồi và gợi ý dùng "Lưu trữ". **Ai gọi API này trực tiếp (script, công cụ khác) cần thêm cờ.**
- **Gửi email mời**: tối đa 20 địa chỉ/lần, 50 lời mời/giờ/tài khoản, 100/giờ/IP; chỉ chủ khảo sát, chỉ khi khảo sát đang mở; loại trùng không phân biệt hoa thường; giao diện hiện danh sách người nhận để xác nhận; nếu có địa chỉ lỗi, ô nhập chỉ giữ lại các địa chỉ lỗi để thử lại, tránh gửi trùng.
- **Đổi tên khảo sát**: `POST /api/surveys/:id/rename` (chỉ chủ khảo sát), mã khảo sát không đổi.
- **Ngày bắt đầu** không được ở quá khứ (giờ Việt Nam), kiểm tra cả giao diện (`edit.html`) và server.

## 4. Thư viện mẫu theo bảng mã chủ đề

Bảng mã chủ đề của hệ thống (khớp ảnh bạn cung cấp) đã có sẵn trong `SEED_TOPICS` của `src/questions.js`: SAT, WEN, COM, CAR, COB, WLB, RET (cùng tiền tố lĩnh vực HR, ví dụ mã khảo sát `HR-SAT-001`). Cả 7 chủ đề đều đã có mẫu trong thư viện, nên **không thêm mẫu trùng lặp**. Phần được bổ sung:

- `GET /api/templates` trả thêm `topic_code` (ví dụ `HR-SAT`) và `topic_en` (tên tiếng Anh: Employee Satisfaction, Work Environment & Relationships, Organizational Commitment, Career Development, Compensation & Benefits, Work-Life Balance, Turnover Intention & Employee Retention). Tên tiếng Anh nằm trong `TOPIC_EN` (`src/templates.js`).
- Thẻ mẫu hiện huy hiệu mã chủ đề, nhãn lọc có dạng `SAT · Mức độ hài lòng…`, hộp xem trước hiện mã và tên tiếng Anh (cả trang chủ lẫn trang tạo khảo sát).
- Ô tìm kiếm nhận cả mã (`HR-SAT`, hoặc `HR-SAT-001` thì bỏ số thứ tự) và tên tiếng Anh.
- Dùng mẫu để tạo khảo sát thì mã khảo sát được cấp tự động theo chủ đề (mẫu hài lòng → `HR-SAT-nnn`, mẫu nghỉ việc → `HR-RET-nnn`).

## 5. Kết quả kiểm thử (ngày 20/12/2026, Node 22)

`npm test` chạy 8 nhóm: `fileanalysis`, `testdata`, `guard`, `dashboard`, `insights`, `local` (API, giả lập D1 và email), `ui` (jsdom), `templates`. Kết quả: **đạt toàn bộ**, mã thoát 0.

Test mới thêm: gửi email (quyền, bản nháp, định dạng, loại trùng, giới hạn 20, nội dung và link), ngày bắt đầu quá khứ, chặn xóa khảo sát có phản hồi, lọc Dashboard bằng ngày cũ, thư viện mẫu trang chủ (đủ 30 mẫu, tìm có/không dấu, lọc chủ đề, xem trước), quản lý khảo sát (đánh dấu trùng, lọc, đổi tên).

Kiểm tra thủ công bổ sung trên `wrangler pages dev` (D1 cục bộ): đăng ký, đăng nhập, tạo từ mẫu, đổi tên, chặn ngày quá khứ, đăng, chặn gửi mời khi còn là bản nháp, gửi mời (2 địa chỉ sau khi loại trùng), lọc Dashboard theo ngày cũ.

Kiểm tra bằng Chromium thật (Playwright) trên `wrangler pages dev`, màn hình 1280 px và 390 px (điện thoại), 6 trang (trang chủ, tạo từ mẫu, khảo sát của tôi, chia sẻ, tổng quan, trình soạn): không có lỗi JavaScript, không trang nào tràn ngang; thư viện mẫu tìm theo mã, lọc, xem trước đều đúng; gửi email hiện hộp xác nhận danh sách người nhận rồi báo "2/2"; trang tổng quan xuất được PDF bằng Chromium. (Các lỗi `ERR_NAME_NOT_RESOLVED` trong môi trường thử là Google Fonts và CDN, vì môi trường thử không có internet.)

Luồng phân tích AI và nguy cơ nghỉ việc, chạy bằng Chromium thật với **máy chủ Groq giả** (`GROQ_URL` trỏ về máy chủ giả trả kết quả cố định): tạo khảo sát từ mẫu "Nguy cơ nghỉ việc" (mã `HR-RET-001`), 12 người trả lời, bấm "Phân tích bằng AI" trên giao diện. Kết quả: báo cáo hiện "Mức nguy cơ nghỉ việc: Cao" kèm lý do, bằng chứng và cảnh báo "Mẫu nhỏ (12 người): không nên khái quát"; PDF báo cáo 16 trang, đọc lại bằng `pdftotext` thấy đủ số liệu từng câu hỏi và mục "Phân tích bằng AI" (không mất nội dung); tab "AI Insights" của Dashboard tổng quan hiện số khảo sát theo từng mức nguy cơ và danh sách "Khảo sát có nguy cơ nghỉ việc cao"; lọc Dashboard theo mã khảo sát và theo ngày (kể cả ngày quá khứ) trả đúng. Lưu ý: nội dung phân tích là do máy chủ giả sinh ra, nên bước này chỉ chứng minh luồng ghép nối hoạt động, không đánh giá chất lượng phân tích của Groq thật.

**Ghi chú về thiết kế gốc (không phải lỗi do ghép):** các ô "Điểm hài lòng", "Điểm gắn kết", "Có ý định nghỉ việc" ở tab Tổng quan chỉ có số liệu khi câu hỏi được gắn nhãn chỉ số (trong trình soạn, hoặc AI gợi ý nhãn) hoặc có từ khóa nhận diện (hài lòng, gắn kết, nghỉ việc…). Các mẫu trong thư viện (cả mẫu cũ lẫn mới) chưa gắn nhãn sẵn, nên khảo sát tạo từ mẫu thường hiện "chưa có dữ liệu" ở các ô này cho đến khi chủ khảo sát gắn nhãn.

## 6. Chưa được kiểm tra

- Gửi email thật qua Brevo (đã thử qua hộp thư giả lập và log dev).
- Phân tích AI thật qua Groq (test dùng AI giả lập).
- Đăng nhập Google thật.
- Chất lượng phân tích AI thật từ Groq (mới thử với máy chủ giả), và giao diện trên điện thoại thật (mới thử bằng giả lập 390 px).
- Triển khai lên Cloudflare thật.
