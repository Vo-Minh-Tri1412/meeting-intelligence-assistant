import { getPreferences, savePreferences } from "../data/preferences.js";

export function preferencesHandlers(usersCollection) {
  const email = (req, res) => {
    const value = req.session?.user?.emailId;
    if (!value) res.status(403).json({ msg: "Vui lòng đăng nhập." });
    return value;
  };
  return {
    get: async (req, res) => {
      const user = email(req, res);
      if (!user) return;
      try {
        res.set("Cache-Control", "no-store").json({ preferences: await getPreferences(user, usersCollection) });
      } catch {
        res.status(500).json({ msg: "Không tải được cài đặt." });
      }
    },
    put: async (req, res) => {
      const user = email(req, res);
      if (!user) return;
      if (JSON.stringify(req.body || {}).length > 4000) {
        return res.status(413).json({ msg: "Cài đặt quá lớn." });
      }
      try {
        res.json({ preferences: await savePreferences(user, req.body?.preferences, usersCollection) });
      } catch {
        res.status(500).json({ msg: "Không lưu được cài đặt." });
      }
    },
  };
}
