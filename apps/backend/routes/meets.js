import { Router } from "express";
import { createMeet, joinMeet, getWorkspace } from "../controllers/meets.js";

const router = Router();

router.route("/createMeet").post(createMeet);
router.route("/join").post(joinMeet);
router.route("/workspace").get(getWorkspace);
router.route("/ice-config").get((req, res) => {
  if (!req.session?.user?.emailId) {
    return res.status(403).json({ msg: "Please sign in" });
  }
  const iceServers = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ];
  if (process.env.TURN_URL) {
    iceServers.push({
      urls: process.env.TURN_URL.split(",").map((u) => u.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME || undefined,
      credential: process.env.TURN_CREDENTIAL || undefined,
    });
  }
  return res.json({ iceServers });
});
router.route("/ping").get(async (req, res) => {
  if (req.session?.user?.meetId) {
    req.io.to(req.session.user.meetId).emit("user:Present", {
      emailId: req.session.user.emailId,
    });
  }
  return res.send("");
});

export default router;
