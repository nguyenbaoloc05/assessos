# Triển khai AssessOS lên Render

Tạo một **Web Service** từ repo GitHub của bạn, chọn nhánh chứa `Dockerfile`, chọn runtime **Docker** và giữ thư mục gốc là thư mục gốc của repo. Dùng gói có hỗ trợ ổ đĩa lưu bền. Render cấp URL dạng `https://ten-dich-vu.onrender.com`.

Trong cấu hình dịch vụ:

| Mục | Giá trị |
|---|---|
| Disk mount path | `/var/data` |
| Health check path | `/api/health` |
| `OMR_WEB_DATA` | `/var/data` |
| `OMR_USERNAME` | Tên đăng nhập bạn chọn |
| `OMR_PASSWORD` | Mật khẩu riêng ít nhất 16 ký tự, nhập trong Render |

Render cung cấp `RENDER_EXTERNAL_URL` cho URL mặc định. Nếu dùng tên miền riêng, đặt `OMR_PUBLIC_URL` bằng địa chỉ HTTPS chính xác của tên miền đó. `PORT` do Render cung cấp. Mật khẩu dùng chung cho bản demo, nên chỉ cấp cho người cần truy cập và đổi sau buổi demo. Đừng lưu mật khẩu vào Git.

Mở URL bằng cửa sổ riêng tư và kiểm tra trình duyệt yêu cầu đăng nhập. Đăng nhập, chấm phiếu mẫu rồi xác nhận mục lịch sử vẫn có bài sau khi khởi động lại dịch vụ. Ổ đĩa mới bắt đầu với cơ sở dữ liệu mới. Để chuyển dữ liệu cũ, sao lưu thư mục `outputs/web_submissions/` khi ứng dụng nguồn đã dừng, rồi khôi phục dữ liệu vào ổ đĩa của bản triển khai.

- [Web Services của Render](https://render.com/docs/web-services)
- [Ổ đĩa lưu bền của Render](https://render.com/docs/disks)
