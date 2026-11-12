import { Component } from "react";
import AppRoutes from "./routes";
import "../App.css";
import { t } from "../i18n/I18nProvider";
import { t as i18nT } from "../i18n/I18nProvider";

class AppErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-6 text-center">
          <div className="max-w-md rounded-2xl border border-rose-200 bg-white p-6 shadow-lg">
            <h1 className="text-lg font-bold text-slate-900">{t("Something went wrong in the UI")}</h1>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              {this.state.error?.message || i18nT("Unexpected rendering error.")}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  window.localStorage.removeItem("mia_selected_project_id");
                  window.location.assign("/workspace");
                }}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                {t("Reload Workspace")}
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function App() {
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-base-200 text-base-content">
      <div className="min-h-0 flex-1">
        <AppErrorBoundary>
          <AppRoutes />
        </AppErrorBoundary>
      </div>
    </div>
  );
}

export default App;
