import { Router } from "express";
import {captureModeHandler} from "../controllers/captureMode.js";
import { createMeet, joinMeet, getWorkspace } from "../controllers/meets.js";

import { meets } from '../config/mongoCollections.js';
import { getStoredMeetId } from "../data/meets.js";
const router = Router();
router.post('/:id/moderators',async(req,res)=>{
  const email=req.session?.user?.emailId, member=req.body?.participant_id;
  if(!email)return res.sendStatus(401);
  if(typeof member!=='string'||typeof req.body?.enabled!=='boolean')return res.sendStatus(400);
  try{
    const db=await meets();
    const updated=await db.updateOne({meetId:req.params.id,'owner.emailId':email,participants:member,deletedAt:null},
      req.body.enabled?{$addToSet:{moderators:member}}:{$pull:{moderators:member}});
    if(!updated.matchedCount)return res.sendStatus(403);
    req.app.locals.updateModerator?.(req.params.id,member,req.body.enabled);
    return res.sendStatus(204);
  }catch{return res.sendStatus(503);}
});
router.get("/:id/capture-mode",captureModeHandler(getStoredMeetId));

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
