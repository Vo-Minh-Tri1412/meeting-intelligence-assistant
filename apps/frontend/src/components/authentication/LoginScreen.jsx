import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { listAccountsApiCall, loginApiCall, switchAccountApiCall } from "../../service/apiCalls";
import { useAuth } from "../conextAPI/authContext";
import { useI18n } from "../../i18n/I18nProvider";
import { accountInitials, accountLabel } from "../shell/accounts";

const LoginForm = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const addingAccount = searchParams.get("add") === "1";
  const { t, tServer } = useI18n();
  const [error, setError] = useState("");
  const [message, setMessage] = useState(location.state?.message || "");
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState([]);
  const { loggedIn, loginHandle } = useAuth();
  const { register, handleSubmit, formState: { errors } } = useForm();

  useEffect(() => {
    if (loggedIn && !addingAccount) navigate("/workspace", { replace: true });
  }, [loggedIn, addingAccount, navigate]);

  // Accounts saved in this browser (other than the signed-in one) can continue without a password.
  useEffect(() => {
    listAccountsApiCall().then((list) => setSaved(list.filter((account) => !account.current))).catch(() => {});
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
    <div className="flex justify-center h-screen items-center">
      <div className="card md:w-1/3 w-full md:min-h-[600px] h-full md:h-auto bg-neutral md:rounded-2xl rounded-none text-neutral-content shadow-lg md:py-12 py-[120px] px-5">
        <div className="card-body items-center text-center">
          <h2 className="card-title mb-5 text-3xl">{addingAccount ? t("Add another account") : t("Sign in")}</h2>

          {saved.length > 0 && !addingAccount && (
            <div className="mb-6 w-full max-w-xs text-left">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide opacity-60">{t("Continue as")}</p>
              <div className="space-y-2">
                {saved.map((account) => (
                  <button key={account.emailId} type="button" disabled={submitting} onClick={() => continueAs(account)}
                    className="flex w-full items-center gap-3 rounded-xl border border-white/15 px-3 py-2 text-left hover:bg-white/10 disabled:opacity-50">
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary-300 text-xs font-bold text-neutral">
                      {accountInitials(account)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm">{accountLabel(account)}</span>
                      <span className="block truncate text-xs opacity-60">{account.emailId}</span>
                    </span>
                  </button>
                ))}
              </div>
              <p className="mt-4 text-center text-xs opacity-60">{t("or sign in with another account")}</p>
            </div>
          )}

          <form className="form-control w-full max-w-xs" onSubmit={handleSubmit(sendLoginCredentials)}>
            <div className="mb-2">
              <label htmlFor="emailId" className="label">{t("Email")}</label>
              <input
                type="email"
                id="emailId"
                className="input input-bordered w-full max-w-xs text-black"
                placeholder={t("Your email address")}
                {...register("emailId", {
                  required: t("Email address is required"),
                  validate: { justSpaces: notBlank("Email address can't be empty spaces") },
                  pattern: { value: /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i, message: t("Invalid email address") },
                })}
              />
              {errors?.emailId && <p className="label text-orange-600">{errors.emailId.message}</p>}
            </div>

            <div className="mb-8">
              <label htmlFor="password" className="label">{t("Password")}</label>
              <input
                type="password"
                id="password"
                className="input input-bordered w-full max-w-xs text-black"
                placeholder={t("Your password")}
                {...register("password", {
                  required: t("Password is required"),
                  validate: { justSpaces: notBlank("Password can't be empty spaces") },
                })}
              />
              {errors?.password && <p className="label text-orange-600">{errors.password.message}</p>}
            </div>
            <button className="btn w-2/4 self-center mb-6" type="submit" disabled={submitting}>
              {submitting ? t("Signing in…") : t("Sign in")}
            </button>
          </form>
          {addingAccount ? (
            <button type="button" className="text-base text-lime-600 hover:text-lime-400" onClick={() => navigate(-1)}>
              {t("Cancel")}
            </button>
          ) : (
            <p className="text-base">
              {t("Don't have an account?")}{" "}
              <Link to="/signup" className="text-lime-600 hover:text-lime-400 hover:cursor-pointer">{t("Create one")}</Link>
            </p>
          )}
        </div>
        {message && <p className="text-lime-500">{t(message)}</p>}
        {error && <p className="text-orange-600">{error}</p>}
      </div>
    </div>
  );
};

const LoginScreen = () => <div><LoginForm /></div>;
export default LoginScreen;
