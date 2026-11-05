import AppRoutes from "./routes";
import { Link, useLocation } from "react-router-dom";
import "../App.css";

function App() {
  const { pathname } = useLocation();
  const isPreview = /^\/(calendar|history|meeting|media)(\/|$)/.test(pathname);
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-base-200 text-base-content">
      {isPreview && (
        <div role="note" className="shrink-0 bg-amber-100 px-4 py-2 text-center text-xs text-amber-950">
          UI thử nghiệm · Dữ liệu, AI và tiến trình xử lý đang mô phỏng; thay đổi chưa được lưu lên máy chủ.
          {" "}<Link to="/workspace" className="font-semibold underline">Mở workspace kết nối backend</Link>
        </div>
      )}
      <div className="min-h-0 flex-1"><AppRoutes /></div>
    </div>
  );
}

export default App;
