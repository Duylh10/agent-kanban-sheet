# Quy tắc phối hợp qua Bảng việc cho mọi AI Agent

1. **Nguồn trạng thái công việc duy nhất:** Bảng việc trên Google Sheet. Mọi Agent (Claude Code, Antigravity `agy`, Codex, script tự động) đọc và ghi qua lệnh `bang-viec` (chi tiết tại `skill/bang-viec/SKILL.md`).
2. **Đầu mỗi phiên làm việc:**
   - Chạy `bang-viec moi --agent <tên_agent>` để xem những thẻ mà người phụ trách hoặc Agent khác vừa cập nhật.
   - Tra cứu theo mã hồ sơ / kỳ / từ khóa bằng `bang-viec tim <chuỗi>`.
   - Coi trường `buoc_tiep` + dòng lịch sử cuối cùng của thẻ là **nội dung đã thống nhất mới nhất**. Nếu dữ liệu trong file cục bộ khác với thẻ, phải báo người phụ trách xác nhận chứ không tự ý chọn một bên.
3. **Sau khi hoàn thành một bước, có số liệu mới, hoặc người phụ trách chốt quyết định:**
   - Ghi ngay vào thẻ:
     ```bash
     bang-viec ghi <mã_thẻ> --agent <tên_agent> --ghi-chu "<đã làm gì, số liệu, nguồn file/sheet/ô>"
     ```
   - Nếu chưa có thẻ cho đầu việc mới, tạo thẻ bằng `bang-viec them ...`.
4. **An toàn & Bảo mật:**
   - Tuyệt đối không xóa thẻ, không ghi mật khẩu, API key, token hoặc thông tin bí mật vào thẻ hay commit lên Git.
   - Khi sửa `appscript/chung/du_lieu.gs`, luôn chạy `./appscript/dong_bo_du_lieu.sh` để đồng bộ sang cả `appscript/api/` và `appscript/ui/`.
