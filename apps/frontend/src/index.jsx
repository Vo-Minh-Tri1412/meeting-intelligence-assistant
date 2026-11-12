import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import App from "./app/App";
import { BrowserRouter } from "react-router-dom";
import { ApiProvider } from "./components/conextAPI/authContext";
import { PreferencesProvider } from "./preferences/PreferencesProvider";
import { I18nProvider } from "./i18n/I18nProvider";
import "./styles/theme.css";

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <React.StrictMode>
    <ApiProvider>
      <PreferencesProvider>
        <I18nProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </I18nProvider>
      </PreferencesProvider>
    </ApiProvider>
  </React.StrictMode>
);
