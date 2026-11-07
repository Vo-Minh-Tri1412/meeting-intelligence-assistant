import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";

import { signUpApiCall } from "../../service/apiCalls";
import { useForm } from "react-hook-form";
import { Link } from "react-router-dom";
import { useAuth } from "../conextAPI/authContext";

const SignUpForm = () => {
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
        state: { message: "Account created. Log in with your new account." },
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
    <div className="flex justify-center min-h-screen items-center py-8">
      <div className="card md:w-1/3 w-full bg-neutral md:rounded-2xl rounded-none text-neutral-content shadow-lg py-10 px-5">
        <div className="card-body items-center text-center">
          <h2 className="card-title mb-3 text-3xl">Sign Up</h2>
          <form
            className="form-control w-full max-w-xs"
            onSubmit={handleSubmit(sendSignUpCredentials)}
          >
            <div className="mb-2">
              <label htmlFor="displayName" className="label">
                Display Name (shown in meetings & AI tasks)
              </label>
              <input
                type="text"
                id="displayName"
                className="input input-bordered w-full max-w-xs bg-white text-gray-800 placeholder:text-gray-500"
                placeholder="e.g. Minh Trí / Hải Hiên"
                {...register("displayName", {
                  required: "Display name is required",
                  validate: {
                    justSpaces: (val) =>
                      val.trim().length > 0 || "Display name cannot be empty spaces",
                  },
                })}
              />
              {errors && errors.displayName && (
                <p className="label text-orange-600">
                  {errors.displayName.message}
                </p>
              )}
            </div>

            <div className="mb-2">
              <label htmlFor="emailId" className="label">
                Email Id:{" "}
              </label>
              <input
                type="email"
                id="emailId"
                className="input input-bordered w-full max-w-xs bg-white text-gray-800 placeholder:text-gray-500"
                placeholder="Add Email Id"
                {...register("emailId", {
                  required: "Email address is required",
                  validate: {
                    justSpaces: (name) => {
                      if (name.trim().length == 0) {
                        return "email address can't be empty spaces";
                      }
                    },
                  },
                  pattern: {
                    value: /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i,
                    message: "invalid email address",
                  },
                })}
              />
              {errors && errors.emailId && (
                <p className="label text-orange-600">
                  {errors.emailId.message}
                </p>
              )}
            </div>

            <div className="mb-8">
              <label htmlFor="password" className="label">
                Password{" "}
              </label>
              <input
                type="password"
                id="password"
                className="input input-bordered w-full max-w-xs bg-white text-gray-800 placeholder:text-gray-500"
                placeholder="Add password"
                {...register("password", {
                  required: "Password is required",
                  validate: {
                    justSpaces: (name) => {
                      if (name.trim().length == 0) {
                        return "password can't be empty spaces";
                      }
                    },
                  },
                })}
              />
              {errors && errors.password && (
                <p className="label text-orange-600">
                  {errors.password.message}
                </p>
              )}
            </div>
            <div className="mb-8">
              <label htmlFor="rePassword" className="label">
                Confirm Password{" "}
              </label>
              <input
                type="password"
                id="rePassword"
                className="input input-bordered w-full max-w-xs bg-white text-gray-800 placeholder:text-gray-500"
                placeholder="Confirm password"
                {...register("rePassword", {
                  required: "Password is required",
                  validate: (val) => {
                    if (watch("password") != val) {
                      return "Passwords do no match";
                    }
                  },
                })}
              />
              {errors && errors.rePassword && (
                <p className="label text-orange-600">
                  {errors.rePassword.message}
                </p>
              )}
            </div>
            <button className="btn w-2/4 self-center mb-6" type="submit" disabled={submitting}>
              {submitting ? "Creating account..." : "Sign Up!"}
            </button>
          </form>
          <p className="text-base">
            {" "}
            Already have an account?{" "}
            <Link
              to="/login"
              className="text-lime-600 hover:text-lime-400 hover:cursor-pointer"
            >
              click here
            </Link>{" "}
            to login
          </p>
        </div>
        {error && <p className="text-orange-600">{error}</p>}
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
