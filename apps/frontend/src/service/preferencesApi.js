import axios from "axios";
import { resolveBackendOrigin } from "./backendOrigin";

const api = axios.create({ baseURL: resolveBackendOrigin(), withCredentials: true, timeout: 15000 });

export async function fetchPreferences() {
  return (await api.get("/user/preferences")).data.preferences || {};
}

export async function savePreferences(preferences) {
  return (await api.put("/user/preferences", { preferences })).data.preferences;
}
