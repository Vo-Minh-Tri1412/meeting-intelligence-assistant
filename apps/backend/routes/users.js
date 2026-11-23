import { Router } from "express";
import { postLogin, postSignup, getLogout, getProfile, patchProfile, getFixtureAccounts } from "../controllers/users.js";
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

export default router;
