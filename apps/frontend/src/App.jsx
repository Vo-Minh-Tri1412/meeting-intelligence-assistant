import { Route, Routes, useNavigate } from "react-router-dom";
import LoginScreen from "./components/authentication/LoginScreen";
import SignupScreen from "./components/authentication/SignupScreen";
import Call from "./components/call/Call";
import { NotFound } from "./NotFound";
import Workspace from "./components/workspace/Workspace";
import { useAuth } from "./components/conextAPI/authContext";
import "./App.css";

function App() {
  const { loggedIn, logoutHandle } = useAuth();
  const navigate = useNavigate();

  const username = localStorage.getItem("username") ?? "";

  const handleLogout = () => {
    logoutHandle();
    localStorage.removeItem("username");
    navigate("/login");
  };

  return (
    <main className="App flex flex-col h-screen overflow-hidden">
      {/* Header */}
      <div className="hidden md:flex shrink-0 h-12 justify-between items-center bg-neutral text-neutral-content px-4 text-sm font-normal">
        <span className="font-semibold">Meeting Intelligence</span>
        <span className="flex items-center gap-4">
          {loggedIn && (
            <span className="mx-2 hover:cursor-pointer" onClick={() => navigate("/workspace")}>
              Workspace
            </span>
          )}
          {loggedIn && (
            <span className="mx-2 hover:cursor-pointer" onClick={() => navigate("/")}>
              Live call
            </span>
          )}
          {loggedIn ? (
            <>
              <span className="opacity-80">{username}</span>
              <span className="mx-2 hover:cursor-pointer" onClick={handleLogout}>Đăng xuất</span>
            </>
          ) : (
            <>
              <span className="mx-2 hover:cursor-pointer" onClick={() => navigate("/login")}>Đăng nhập</span>
              <span className="mx-2 hover:cursor-pointer" onClick={() => navigate("/signup")}>Đăng ký</span>
            </>
          )}
        </span>
      </div>

      {/* Nội dung trang */}
      <div className="flex-1 overflow-hidden">
        <Routes>
          <Route path="/login" element={<LoginScreen />} />
          <Route path="/signup" element={<SignupScreen />} />
          <Route path="/" element={<Call />} />
          <Route path="/workspace" element={<Workspace />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </div>
    </main>
  );
}

export default App;
