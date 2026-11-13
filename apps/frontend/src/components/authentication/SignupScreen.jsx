import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";

import { signUpApiCall } from "../../service/apiCalls";
import { useForm } from "react-hook-form";
import { Link } from "react-router-dom";
import { useAuth } from "../conextAPI/authContext";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";

const SignUpForm = () => {
  const t = useT();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { loggedIn } = useAuth();
  const {
    register,
    handleSubmit,
    formState: { errors },
    watch,
  } = useForm();

  useEffect(() => {
    if (loggedIn) {
      return navigate("/workspace", { replace: true });
    }
  }, [loggedIn, navigate]);

  const sendSignUpCredentials = async (formData) => {
    const data = {
      displayName: (formData.displayName || "").trim(),
      emaildId: formData.emailId,
      password: formData.password,
    };
    try {
      setError("");
      setSubmitting(true);
      await signUpApiCall(data);
      navigate("/login", {
        replace: true,
        state: { message: t("Account created. Log in with your new account.") },
      });
    } catch (error) {
      setError(error.response?.data?.msg || (error.code === "ECONNABORTED"
        ? "Signup timed out. Make sure the backend and database are running."
        : "Unable to create your account. Check that the backend is running."));
    } finally {
      setSubmitting(false);
    }
  };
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
              <h1>{t("Create account")}</h1>
            </div>
          </div>

          <p className="auth-subtitle">
            {t("Set up your workspace and start organizing every meeting.")}
          </p>

          <form className="auth-form" onSubmit={handleSubmit(sendSignUpCredentials)}>
            <div className="auth-field">
              <label htmlFor="displayName" className="auth-label">
                {t("Display Name (shown in meetings & AI tasks)")}
              </label>
              <input
                type="text"
                id="displayName"
                className="auth-input"
                placeholder={t("e.g. Minh Trí / Hải Hiên")}
                {...register("displayName", {
                  required: t("Display name is required"),
                  validate: {
                    justSpaces: (val) =>
                      val.trim().length > 0 || t("Display name cannot be empty spaces"),
                  },
                })}
              />
              {errors && errors.displayName && (
                <p className="auth-error-inline">{errors.displayName.message}</p>
              )}
            </div>

            <div className="auth-field">
              <label htmlFor="emailId" className="auth-label">
                {t("Email Id:")}{" "}
              </label>
              <input
                type="email"
                id="emailId"
                className="auth-input"
                placeholder={t("Add Email Id")}
                {...register("emailId", {
                  required: t("Email address is required"),
                  validate: {
                    justSpaces: (name) => {
                      if (name.trim().length == 0) {
                        return t("email address can't be empty spaces");
                      }
                    },
                  },
                  pattern: {
                    value: /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i,
                    message: t("invalid email address"),
                  },
                })}
              />
              {errors && errors.emailId && (
                <p className="auth-error-inline">{errors.emailId.message}</p>
              )}
            </div>

            <div className="auth-field">
              <label htmlFor="password" className="auth-label">
                {t("Password")}{" "}
              </label>
              <input
                type="password"
                id="password"
                className="auth-input"
                placeholder={t("Add password")}
                {...register("password", {
                  required: t("Password is required"),
                  validate: {
                    justSpaces: (name) => {
                      if (name.trim().length == 0) {
                        return t("password can't be empty spaces");
                      }
                    },
                  },
                })}
              />
              {errors && errors.password && (
                <p className="auth-error-inline">{errors.password.message}</p>
              )}
            </div>

            <div className="auth-field">
              <label htmlFor="rePassword" className="auth-label">
                {t("Confirm Password")}{" "}
              </label>
              <input
                type="password"
                id="rePassword"
                className="auth-input"
                placeholder={t("Confirm password")}
                {...register("rePassword", {
                  required: t("Password is required"),
                  validate: (val) => {
                    if (watch("password") != val) {
                      return t("Passwords do no match");
                    }
                  },
                })}
              />
              {errors && errors.rePassword && (
                <p className="auth-error-inline">{errors.rePassword.message}</p>
              )}
            </div>

            <button className="auth-button" type="submit" disabled={submitting}>
              {submitting ? i18nT("Creating account...") : i18nT("Sign Up!")}
            </button>
          </form>

          <p className="auth-cta">
            {t("Already have an account?")} {" "}
            <Link to="/login" className="auth-link">{t("click here")}</Link>{" "}
            {t("to login")}
          </p>
        </div>

        {error && <p className="auth-error">{error}</p>}
      </div>
    </div>
  );
};
const SignupScreen = () => {
  return (
    <>
      <SignUpForm />
    </>
  );
};
export default SignupScreen;
