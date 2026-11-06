import axios from "axios";

const origin = import.meta.env.VITE_API_BASE_URL || `${window.location.protocol}//${window.location.hostname}:8000`;
const api = axios.create({ baseURL: origin, withCredentials: true, timeout: 15000 });
const normalize = (media) => ({ ...media, src: new URL(media.src, origin).href });
export const mediaError = (error) => error.response?.data?.msg || "Không kết nối được dịch vụ media. Hãy thử lại.";
export async function mediaLimits() { return (await api.get("/media/limits")).data; }
export async function listMedia() { return (await api.get("/media")).data.map(normalize); }
export async function getMedia(id) { return normalize((await api.get(`/media/${encodeURIComponent(id)}`)).data); }
export async function retryMedia(id, options = {}) {
  return normalize((await api.post(`/media/${encodeURIComponent(id)}/retry`, options)).data);
}
export async function uploadMedia(file, { title, invokeLlm, profile, onProgress, signal }) {
  const response = await api.post("/media/uploads", file, {
    timeout: 0, signal, params: { title, invoke_llm: invokeLlm, profile },
    headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) },
    onUploadProgress: (event) => onProgress?.(Math.round(100 * event.loaded / (event.total || file.size))),
  });
  return normalize(response.data);
}
