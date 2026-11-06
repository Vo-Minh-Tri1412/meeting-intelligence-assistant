import AppRoutes from "./routes";
import "../App.css";

function App() {
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-base-200 text-base-content">
      <div className="min-h-0 flex-1">
        <AppRoutes />
      </div>
    </div>
  );
}

export default App;
