import axios from "axios";
import { resolveBackendOrigin } from "./backendOrigin";

const backend = axios.create({
  baseURL: resolveBackendOrigin(),
  withCredentials: true,
  timeout: 8000,
});

const loginApiCall = async (data) => {
  let response = await backend.post("/user/login", data);
  return response;
};
const signUpApiCall = async (data) => {
  let response = await backend.post("/user/signup", data);
  return response;
};

const createMeetApiCall = async (data) => {
  let response = await backend.post("meeting/createMeet", data);
  return response;
};
const workspaceApiCall = async () => {
  let response = await backend.get("meeting/workspace");
  return response;
};

const joinMeetApiCall = async (data) => {
  let response = await backend.post("meeting/join", data);
  return response;
};

/** Soft-delete meetings (host only). Returns { ids, undoUntil, undoWindowMs }. */
const trashMeetingsApiCall = async (ids) => (await backend.post("meeting/trash", { ids })).data;
const restoreMeetingsApiCall = async (ids) => (await backend.post("meeting/restore", { ids })).data;

// Saved accounts (quick switch). Tokens live in an httpOnly cookie the page cannot read.
const listAccountsApiCall = async () => (await backend.get("/user/accounts")).data.accounts || [];
const switchAccountApiCall = async (emailId) => (await backend.post("/user/switch", { emailId })).data;
const forgetAccountApiCall = async (emailId) => (await backend.post("/user/accounts/forget", { emailId })).data;

const ping = async () => {
  let response = await backend.get("meeting/ping");
  return response;
};

const logoutApiCall = async () => {
  let response = await backend.get("/user/logout");
  return response;
};

const getProfileApiCall = async () => {
  let response = await backend.get("/user/profile");
  return response.data;
};

const updateProfileApiCall = async (data) => {
  let response = await backend.patch("/user/profile", data);
  return response.data;
};

export {
  loginApiCall,
  signUpApiCall,
  createMeetApiCall,
  workspaceApiCall,
  joinMeetApiCall,
  trashMeetingsApiCall,
  listAccountsApiCall,
  switchAccountApiCall,
  forgetAccountApiCall,
  restoreMeetingsApiCall,
  ping,
  logoutApiCall,
  getProfileApiCall,
  updateProfileApiCall,
};
