import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { listAccountsApiCall, loginApiCall, switchAccountApiCall } from "../../service/apiCalls";
import { useAuth } from "../conextAPI/authContext";
import { useI18n } from "../../i18n/I18nProvider";
import { accountInitials, accountLabel } from "../shell/accounts";
import { resolveBackendOrigin } from "../../service/backendOrigin";

const LoginForm = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const addingAccount = searchParams.get("add") === "1";
  const { t, tServer, lang } = useI18n();
  const [error, setError] = useState("");
  const [message, setMessage] = useState(location.state?.message || "");
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState([]);
  const [fixtureAccounts, setFixtureAccounts] = useState([]);
  const { loggedIn, loginHandle } = useAuth();
  const { register, handleSubmit, formState: { errors } } = useForm();

  useEffect(() => {
    if (loggedIn && !addingAccount) navigate("/workspace", { replace: true });
  }, [loggedIn, addingAccount, navigate]);

  // Accounts saved in this browser (other than the signed-in one) can continue without a password.
  useEffect(() => {
    listAccountsApiCall().then((list) => setSaved(list.filter((account) => !account.current))).catch(() => {});
  }, []);

  useEffect(() => {
    fetch(`${resolveBackendOrigin()}/user/fixture-accounts`, { credentials: "include" })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => setFixtureAccounts(Array.isArray(data?.accounts) ? data.accounts : []))
      .catch(() => setFixtureAccounts([]));
  }, []);

  const enter = (emailId) => {
    loginHandle();
    localStorage.setItem("username", emailId);
    // Full reload so preferences, sockets and cached data all belong to this account.
    window.location.assign("/workspace");
  };

  const continueAs = async (account) => {
    try {
      setError("");
      setSubmitting(true);
      await switchAccountApiCall(account.emailId);
      enter(account.emailId);
    } catch (requestError) {
      setError(tServer(requestError.response?.data?.msg) || t("Could not switch account."));
      setSaved((list) => list.filter((item) => item.emailId !== account.emailId));
      setSubmitting(false);
    }
  };

  const continueWithFixture = async (account) => {
    try {
      setError("");
      setSubmitting(true);
      await loginApiCall({ emaildId: account.emailId, password: account.password });
      enter(account.emailId);
    } catch (requestError) {
      setError(tServer(requestError.response?.data?.msg) || t("Unable to log in. Check that the backend is running."));
      setSubmitting(false);
    }
  };

  const sendLoginCredentials = async (formData) => {
    try {
      setError("");
      setMessage("");
      setSubmitting(true);
      await loginApiCall({ emaildId: formData.emailId, password: formData.password });
      enter(formData.emailId.trim().toLowerCase());
    } catch (requestError) {
      setError(tServer(requestError.response?.data?.msg) || (requestError.code === "ECONNABORTED"
        ? t("Login timed out. Make sure the backend and database are running.")
        : t("Unable to log in. Check that the backend is running.")));
      setSubmitting(false);
    }
  };

  const notBlank = (text) => (value) => (value.trim().length === 0 ? t(text) : undefined);
  return (
    <div className="auth-page">
      <div className="auth-orb auth-orb-one" />
      <div className="auth-orb auth-orb-two" />
      <div className="auth-orb auth-orb-three" />

      <div className="auth-card">
        <div className="auth-panel">
          <div className="auth-brand">
            <div className="auth-brand-mark">M</div>
            <div>
              <p className="auth-kicker">Meeting Intelligence</p>
              <h1>{addingAccount ? t("Add another account") : t("Welcome back")}</h1>
            </div>
          </div>

          <p className="auth-subtitle">
            {addingAccount ? t("Connect a different workspace account.") : t("Sign in to continue your meeting flow.")}
          </p>

          {fixtureAccounts.length > 0 && !addingAccount && (
            <div className="auth-accounts">
              <p className="auth-label">{t("Continue as")}</p>
              <div className="space-y-2">
                {fixtureAccounts.map((account) => (
                  <button
                    key={account.emailId}
                    type="button"
                    disabled={submitting}
                    onClick={() => continueWithFixture(account)}
                    className="auth-account-item disabled:opacity-50"
                  >
                    <span className="auth-account-avatar">
                      {accountInitials(account)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{account.displayName}</span>
                      <span className="block truncate text-xs opacity-70">
                        {account.emailId} · {t("Password")}: {account.password}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
              <p className="auth-divider">{t("or sign in with another account")}</p>
            </div>
          )}

          {saved.length > 0 && !addingAccount && (
            <div className="auth-accounts">
              <p className="auth-label">{t("Continue as")}</p>
              <div className="space-y-2">
                {saved.map((account) => (
                  <button key={account.emailId} type="button" disabled={submitting} onClick={() => continueAs(account)}
                    className="auth-account-item disabled:opacity-50">
                    <span className="auth-account-avatar">
                      {accountInitials(account)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{accountLabel(account)}</span>
                      <span className="block truncate text-xs opacity-70">{account.emailId}</span>
                    </span>
                  </button>
                ))}
              </div>
              <p className="auth-divider">{t("or sign in with another account")}</p>
            </div>
          )}

          <form className="auth-form" onSubmit={handleSubmit(sendLoginCredentials)}>
            <div className="auth-field">
              <label htmlFor="emailId" className="auth-label">{t("Email")}</label>
              <input
                type="email"
                id="emailId"
                className="auth-input"
                placeholder={t("Your email address")}
                {...register("emailId", {
                  required: t("Email address is required"),
                  validate: { justSpaces: notBlank("Email address can't be empty spaces") },
                  pattern: { value: /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i, message: t("Invalid email address") },
                })}
              />
              {errors?.emailId && <p className="auth-error-inline">{errors.emailId.message}</p>}
            </div>

            <div className="auth-field">
              <label htmlFor="password" className="auth-label">{t("Password")}</label>
              <input
                type="password"
                id="password"
                className="auth-input"
                placeholder={t("Your password")}
                {...register("password", {
                  required: t("Password is required"),
                  validate: { justSpaces: notBlank("Password can't be empty spaces") },
                })}
              />
              {errors?.password && <p className="auth-error-inline">{errors.password.message}</p>}
            </div>

            <button className="auth-button" type="submit" disabled={submitting}>
              {submitting ? t("Signing in…") : t("Sign in")}
            </button>
          </form>

          {addingAccount ? (
            <button type="button" className="auth-tertiary" onClick={() => navigate(-1)}>
              {t("Cancel")}
            </button>
          ) : (
            <>
              <p className="auth-cta">
                {t("Don't have an account?")} {" "}
                <Link to="/signup" className="auth-link">{t("Create one")}</Link>
              </p>
              <details className="auth-tour">
                <summary>{t("Watch the 12-second introduction")}</summary>
                <video controls playsInline preload="none" aria-label={t("Watch the 12-second introduction")}>
                  <source src="/intro/workspace-tour.webm" type="video/webm" />
                  <track kind="captions" srcLang="en" src="/intro/workspace-tour.en.vtt" label="English" default={lang !== "vi"} />
                  <track kind="captions" srcLang="vi" src="/intro/workspace-tour.vi.vtt" label="Tiếng Việt" default={lang === "vi"} />
                </video>
              </details>
            </>
          )}
        </div>

        {message && <p className="auth-message">{t(message)}</p>}
        {error && <p className="auth-error">{error}</p>}
      </div>
    </div>
  );
};

const LoginScreen = () => <div><LoginForm /></div>;
export default LoginScreen;
