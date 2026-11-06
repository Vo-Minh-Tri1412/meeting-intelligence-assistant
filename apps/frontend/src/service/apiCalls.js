import axios from "axios";

const backend = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || `${window.location.protocol}//${window.location.hostname}:8000`,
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

const ping = async () => {
  let response = await backend.get("meeting/ping");
  return response;
};

const logoutApiCall = async () => {
  let response = await backend.get("/user/logout");
  return response;
};

const callApiCall = async (data) => {
  let response = await backend.post("call/call", data);
  return response;
};

const callAcceptApiCall = async (data) => {
  let response = await backend.post("call/callAccept", data);
  return response;
};

const callEndApiCall = async () => {
  let response = await backend.get("call/callEnd");
  return response;
};
const historyApiCall = async () => {
  let response = await backend.get("call/history");
  return response;
};
export {
  loginApiCall,
  historyApiCall,
  signUpApiCall,
  createMeetApiCall,
  workspaceApiCall,
  joinMeetApiCall,
  ping,
  logoutApiCall,
  callApiCall,
  callAcceptApiCall,
  callEndApiCall,
};
