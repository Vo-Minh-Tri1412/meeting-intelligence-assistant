import {
    getUser, addUser, updateUserProfile, cleanDisplayName, publicProfileFields,
    updateUserAvatar, clearUserAvatar, getUserAvatar, updateUserProfileColor, cleanProfileColor,
    listRecentAvatars, getRecentAvatar, useRecentAvatar,
} from "../data/users.js";
import hash from "../utils/encryption.js";
import { validEmail, validPassword } from "../utils/validatiton.js";
import { forgetAccount, rememberAccount } from "../accounts/savedAccounts.js";
import { accountTokens } from "../accounts/defaultTokens.js";
import { FIXTURE_ACCOUNTS, fixtureModeEnabled } from "../config/fixtureMode.js";
import { users } from "../config/mongoCollections.js";

export const getFixtureAccounts = async (_req, res) => {
  if (!fixtureModeEnabled()) {
    return res.status(404).json({ msg: "Fixture accounts are disabled." });
  }
  return res.json({
    accounts: FIXTURE_ACCOUNTS.map(({ emailId, displayName, password }) => ({
      emailId,
      displayName,
      password,
    })),
  });
};

export const postLogin = async(req, res)=>{  
    console.log("login route")
             
    //validate the input
    let {emaildId: email, password} = req.body;

    if (fixtureModeEnabled()) {
        email = String(email || "").trim().toLowerCase();
        password = String(password || "").trim();
        const fixture = FIXTURE_ACCOUNTS.find(
            (account) => account.emailId === email && account.password === password,
        );
        if (!fixture) {
            return res.status(400).json({ msg: "Email id or password is incorrect" });
        }
        req.session.user = {
            emailId: fixture.emailId,
            id: fixture.emailId,
            displayName: fixture.displayName,
        };
        await rememberAccount(accountTokens, req, res, fixture.emailId).catch((error) => {
            console.warn("Could not remember fixture account:", error.message);
        });
        return res.status(200).json({
            status: "login successful",
            user: { emailId: fixture.emailId, displayName: fixture.displayName },
        });
    }

    try { 
        email = validEmail(email);
        password = validPassword(password); 
    } catch (error) {
        return res.status(400).json({msg:"Provide valid format for Email id or password"});
    }

 
    let user;
    //check if email exist
    try {
        user = await getUser(email);
    } catch (error) {
        if (error.code !== "USER_NOT_FOUND") {
            console.error("Login database lookup failed:", error);
            return res.status(503).json({msg:"The database is unavailable. Start MongoDB and try again."});
        }
        return res.status(400).json({msg:"Email id or password is incorrect"});
    }
    //compare password
    const result = await hash.compareHash(password, user.password);
    if(!result){
        return res.status(400).json({msg:"Email id or password is incorrect"});
    }

    // set session
    req.session.user = {
        emailId: user.emailId,
        id: user._id,
        displayName: user.displayName || "",
    };
    // Keep this account in the browser's saved-account list for quick switching.
    await rememberAccount(accountTokens, req, res, user.emailId).catch((error) => {
        console.warn("Could not remember account:", error.message);
    });
    //send login success.
   return res.status(200).json({
       status: "login successful",
       user: { emailId: user.emailId, displayName: user.displayName || "" },
   });
}

export const postSignup = async(req, res)=>{
    //validate the input
    let {emaildId: email, password, displayName} = req.body;
    if (fixtureModeEnabled()) {
        email = String(email || "").trim().toLowerCase();
        password = String(password || "").trim();
        displayName = cleanDisplayName(displayName);
        if (!email || !password) {
            return res.status(400).json({ msg: "Provide an email and password." });
        }
        try {
            await getUser(email);
            return res.status(409).json({ msg: "This email is already registered. Please log in instead." });
        } catch (error) {
            if (error?.code !== "USER_NOT_FOUND") throw error;
        }
        await (await users()).insertOne({
            emailId: email,
            displayName,
            password,
            meetId: "",
        });
        return res.status(201).json({ msg: "sign up successful" });
    }
    try {
        email = validEmail(email);
        password = validPassword(password);  
    } catch (error) {
        return res.status(400).json({msg:error});  
    }


    //fetch user
    try {
        await getUser(email);
        return res.status(409).json({msg:"This email is already registered. Please log in instead."});
    } catch (error) {
        if (error.code !== "USER_NOT_FOUND") {
            console.error(error);
            return res.status(503).json({msg:"The database is unavailable. Start MongoDB and try again."});
        }
    }
    
    //Create user
    try {
        await addUser(email, password, cleanDisplayName(displayName));
    } catch (error) {
       console.error("Signup database write failed:", error);
       return res.status(503).json({msg:"The database is unavailable. Start MongoDB and try again."});
    }

    return res.status(201).json({msg: "sign up successful"});
}

export const getProfile = async (req, res) => {
    if (!req.session?.user?.emailId) {
        return res.status(403).json({ msg: "Please sign in." });
    }
    try {
        const user = await getUser(req.session.user.emailId);
        return res.status(200).json({
            user: { emailId: user.emailId, displayName: user.displayName || "", ...publicProfileFields(user) },
        });
    } catch {
        return res.status(500).json({ msg: "Unable to load profile." });
    }
};

export const patchProfile = async (req, res) => {
    if (!req.session?.user?.emailId) {
        return res.status(403).json({ msg: "Please sign in." });
    }
    const email = req.session.user.emailId;
    const hasName = req.body?.displayName !== undefined;
    const hasColor = req.body?.profileColor !== undefined;
    const displayName = cleanDisplayName(req.body?.displayName);
    if (hasName && !displayName) {
        return res.status(400).json({ msg: "Display name cannot be empty." });
    }
    if (!hasName && !hasColor) {
        return res.status(400).json({ msg: "Display name cannot be empty." });
    }
    if (hasColor && req.body.profileColor !== null && !cleanProfileColor(req.body.profileColor)) {
        return res.status(400).json({ msg: "Pick a valid color." });
    }
    try {
        if (hasColor) await updateUserProfileColor(email, req.body.profileColor);
        const updated = hasName ? await updateUserProfile(email, { displayName }) : await getUser(email);
        req.session.user.displayName = updated.displayName || "";
        return res.status(200).json({
            user: { emailId: updated.emailId, displayName: updated.displayName || "", ...publicProfileFields(updated) },
        });
    } catch {
        return res.status(500).json({ msg: "Unable to update display name." });
    }
};

/**
 * PUT /user/avatar { dataUrl, profileColor } — a new picture (already cropped/resized by the browser), or
 * PUT /user/avatar { recentId } — switch back to one of the last 6 uploads.
 */
export const putAvatar = async (req, res) => {
    if (!req.session?.user?.emailId) return res.status(403).json({ msg: "Please sign in." });
    try {
        const email = req.session.user.emailId;
        const saved = req.body?.recentId
            ? await useRecentAvatar(email, String(req.body.recentId))
            : await updateUserAvatar(email, { dataUrl: req.body?.dataUrl, profileColor: req.body?.profileColor });
        return res.status(200).json({ user: { emailId: email, ...saved } });
    } catch (error) {
        const known = ["Upload a PNG, JPEG or WebP image.", "The picture is too large.", "That picture is no longer available."];
        if (known.includes(error?.message)) return res.status(400).json({ msg: error.message });
        return res.status(500).json({ msg: "Unable to save the picture." });
    }
};

export const deleteAvatar = async (req, res) => {
    if (!req.session?.user?.emailId) return res.status(403).json({ msg: "Please sign in." });
    try {
        await clearUserAvatar(req.session.user.emailId);
        return res.status(200).json({ user: { emailId: req.session.user.emailId, avatarVersion: null } });
    } catch {
        return res.status(500).json({ msg: "Unable to remove the picture." });
    }
};

/** GET /user/avatar/:email?v=<version> — any signed-in user; the versioned URL is cached for a long time. */
export const getAvatar = async (req, res) => {
    if (!req.session?.user?.emailId) return res.status(403).json({ msg: "Please sign in." });
    const avatar = await getUserAvatar(req.params.email).catch(() => null);
    if (!avatar) return res.status(404).json({ msg: "No picture." });
    res.set("Content-Type", avatar.type);
    res.set("Cache-Control", req.query.v ? "private, max-age=31536000, immutable" : "private, no-cache");
    res.set("X-Content-Type-Options", "nosniff");
    return res.status(200).send(avatar.buffer);
};

/** GET /user/avatar/recent — your last uploads (ids + colours; images via /user/avatar/recent/:id). */
export const getRecentAvatars = async (req, res) => {
    if (!req.session?.user?.emailId) return res.status(403).json({ msg: "Please sign in." });
    const recent = await listRecentAvatars(req.session.user.emailId).catch(() => []);
    return res.set("Cache-Control", "no-store").status(200).json({ recent });
};

export const getRecentAvatarImage = async (req, res) => {
    if (!req.session?.user?.emailId) return res.status(403).json({ msg: "Please sign in." });
    const item = await getRecentAvatar(req.session.user.emailId, req.params.id).catch(() => null);
    if (!item) return res.status(404).json({ msg: "No picture." });
    res.set("Content-Type", item.type);
    res.set("Cache-Control", "private, max-age=31536000, immutable");
    res.set("X-Content-Type-Options", "nosniff");
    return res.status(200).send(item.buffer);
};

export const getLogout = async (req, res) => {
    // Sign out = leave this account and forget it here; other saved accounts stay available.
    const email = req.session?.user?.emailId;
    if (email) await forgetAccount(accountTokens, req, res, email).catch(() => {});
    req.session.destroy((error) => {
        if (error) return res.status(500).json({msg: "Could not end session"});
        res.clearCookie("AuthCookie");
        return res.status(200).json({msg: "Successfully logged out"});
    });
};
