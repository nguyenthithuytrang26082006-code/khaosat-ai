# Hướng dẫn chạy, triển khai và sao lưu

## 1. Chạy trên máy bằng VS Code

Yêu cầu: Node.js 20 trở lên (đã thử với Node 22), Git.

1. Giải nén `khaosat-ai-final.zip`, trong VS Code chọn **File → Open Folder** và mở thư mục vừa giải nén.
2. Mở Terminal (**Terminal → New Terminal**) rồi chạy:
   ```bash
   npm ci
   cp .dev.vars.example .dev.vars     # Windows: copy .dev.vars.example .dev.vars
   ```
3. Mở `.dev.vars` và điền `APP_SECRET` (chuỗi ngẫu nhiên dài), `GROQ_API_KEY` nếu muốn dùng AI thật. Chưa cấu hình Brevo thì khi chạy trên máy, nội dung email được in ra cửa sổ Terminal thay vì gửi thật.
4. Chạy thử: `npm test` (khoảng 15–20 giây).
5. Chạy website: `npm run dev`, mở http://localhost:8788. Dữ liệu cục bộ lưu trong thư mục `.wrangler/` (không ảnh hưởng dữ liệu production).

Tạo tài khoản admin cục bộ để thử (chạy `npm run dev` và mở http://localhost:8788 một lần trước, vì các bảng được tạo ở lần gọi API đầu tiên):
```bash
SQL=$(PASSWORD='mat-khau-manh' node scripts/create-account.mjs Admin_account "Quản trị viên" admin)
npx wrangler d1 execute khaosat-db --local --command "$SQL"
```
(Windows PowerShell: dùng `$env:PASSWORD='mat-khau-manh'` rồi `$SQL = node scripts/create-account.mjs ...`.)

## 2. Trước khi triển khai: SAO LƯU

Code và dữ liệu là hai thứ khác nhau. Lưu code lên Git **không** sao lưu dữ liệu khảo sát trong Cloudflare D1.

```bash
npx wrangler login
npx wrangler d1 export khaosat-db --remote --output=backup_$(date +%Y%m%d).sql
```
(PowerShell: `--output=backup_20261219.sql`, đặt tên tay.) Kiểm tra file `.sql` có dung lượng hợp lý, rồi cất ở nơi an toàn ngoài thư mục dự án. Không đưa file backup, `.dev.vars` hay API key lên GitHub.

Phục hồi (nên thử trên một database thử nghiệm trước):
```bash
npx wrangler d1 create khaosat-db-test
npx wrangler d1 execute khaosat-db-test --remote --file=backup_20261219.sql
```

Lưu code bằng Git:
```bash
git init && git add . && git commit -m "Hợp nhất chức năng 3, 4, 5, 6"
```

## 3. Triển khai lên Cloudflare

**Cảnh báo:** `.github/workflows/deploy.yml` tự động deploy lên production (https://khaosat-ai-490.pages.dev) mỗi khi có code mới trên nhánh `main`. Vì vậy:

- Đẩy code lên một **nhánh riêng** (ví dụ `tich-hop-3-6`) và mở Pull Request. Pull Request chỉ chạy kiểm thử, không deploy.
- Chỉ merge vào `main` sau khi đã sao lưu D1 (mục 2).

Triển khai tay (nếu không dùng GitHub Actions): `npm test` rồi `npm run deploy`.

Không đổi `database_id` trong `wrangler.toml` và không chạy `reset.sql` trên production, vì sẽ xóa dữ liệu. Các secret (`GROQ_API_KEY`, `APP_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `BREVO_API_KEY`, `MAIL_FROM`) đặt bằng `npx wrangler pages secret put <TÊN> --project-name khaosat-ai`, không ghi vào file code.

**Để tính năng gửi link qua email hoạt động trên web thật** cần đặt `BREVO_API_KEY` (khóa dạng `xkeysib-...`) và `MAIL_FROM` (địa chỉ người gửi đã xác minh trên Brevo). Thiếu hai biến này, lời mời không gửi được: API trả `ok: false` và mỗi địa chỉ kèm lỗi "Hệ thống chưa cấu hình gửi email".

## 4. Kiểm tra sau triển khai

Đăng nhập; tạo khảo sát từ mẫu; đổi tên; đăng; gửi mời tới email của chính bạn và mở link; trả lời; vào Dashboard tổng quan xem mức nguy cơ; thử bộ lọc thời gian bằng một ngày cũ; xem thư viện mẫu ở trang chủ trên điện thoại; mở một khảo sát cũ để chắc dữ liệu cũ còn.
