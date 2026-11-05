import {getUser, addUser, newAddUser} from "../data/users.js"
import hash from "../utils/encryption.js";
import { validEmail, validPassword } from "../utils/validatiton.js";

export const postLogin = async(req, res)=>{  
    console.log("login route")
             
    //validate the input
    let {emaildId: email, password} = req.body;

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
    req.session.user = {emailId:user.emailId, id: user._id};
    //send login success.
   return res.status(200).json({status: "login successful"});
}

export const postSignup = async(req, res)=>{
    //validate the input
    let {emaildId: email, password} = req.body;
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
    let createUser;
    try {
        createUser = await newAddUser(email, password); 
    } catch (error) {
       console.error("Signup database write failed:", error);
       return res.status(503).json({msg:"The database is unavailable. Start MongoDB and try again."});
    }

    return res.status(201).json({msg: "sign up successful"});
}

export const getLogout = (req, res) => {
    req.session.destroy((error) => {
        if (error) return res.status(500).json({msg: "Could not end session"});
        res.clearCookie("AuthCookie");
        return res.status(200).json({msg: "Successfully logged out"});
    });
};
