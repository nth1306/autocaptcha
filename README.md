# AutoCaptcha (Hobuu ERP)

Chrome Extension tự động đọc và điền mã captcha ảnh hoàn toàn **offline trên máy** bằng ONNX Runtime WebAssembly và model `ddddocr` (MIT License).

## Tính năng
- Chạy 100% local trên trình duyệt, không gửi ảnh captcha hay dữ liệu người dùng ra ngoài.
- Tự nhận diện captcha dạng `<img>`, `<canvas>`, `<svg>` (kèm làm sạch nét nhiễu), và `background-image`.
- Hỗ trợ tùy chỉnh bật/tắt theo từng trang web, chọn bộ ký tự (`Chữ + số`, `Số`, `Chữ`, `Tất cả`) và kiểu chữ (`Tự động`, `HOA`, `thường`).

## Hướng dẫn cài đặt
1. Tải mã nguồn về máy (bấm **Code → Download ZIP**) và giải nén.
2. Mở Chrome, truy cập `chrome://extensions`.
3. Bật **Developer mode** (Chế độ dành cho nhà phát triển) ở góc trên bên phải.
4. Bấm **Load unpacked** (Tải tiện ích đã giải nén) và chọn thư mục vừa giải nén (chứa file `manifest.json`).
