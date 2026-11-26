import { Router } from "express";
import {
  postLogin, postSignup, getLogout, getProfile, patchProfile, getFixtureAccounts, putAvatar, deleteAvatar, getAvatar,
  getRecentAvatars, getRecentAvatarImage,
} from "../controllers/users.js";
import { preferencesHandlers } from "../controllers/preferences.js";
import { users } from "../config/mongoCollections.js";
const router = Router();
const preferences = preferencesHandlers(users);

router.route("/preferences").get(preferences.get).put(preferences.put);
router.route("/fixture-accounts").get(getFixtureAccounts);
router.route("/login").post(postLogin);
router.route("/signup").post(postSignup);
router.route("/profile").get(getProfile).patch(patchProfile);
router.route("/logout").get(getLogout);
router.route("/avatar").put(putAvatar).delete(deleteAvatar);
// "recent" routes first so they are not read as an email.
router.route("/avatar/recent").get(getRecentAvatars);
router.route("/avatar/recent/:id").get(getRecentAvatarImage);
router.route("/avatar/:email").get(getAvatar);

export default router;
