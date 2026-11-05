import { createMeetingJoin } from "./meetingJoin.js";
import { v4 as uuidV4 } from "uuid"
import {storeMeetId, getStoredMeetId, updateStoredMeetInfo, getMeetingsForUser} from "../data/meets.js"
import { getHistoryByEmailId } from "../data/call.js";
import { getUser } from "../data/users.js";
import { validString, validUUID } from "../utils/validatiton.js";
import hash from "../utils/encryption.js"

export const createMeet = async(req, res)=>{

    //  check if the user is logged in;
    if(!req.session.user ||  !req.session.user.emailId){
        return res.status(403).json({msg: "Please log in"});
    };

    
    //validating input
    let {password, name} = req.body;
    try {
        password = validString(password, "password", 6);
    } catch (error) {
        return res.status(400).json({msg:error});
    }

    //creating meetId
    const meetId = uuidV4();

    //adding it to the database; 
    try {
        await storeMeetId(meetId,req.session.user.emailId, password, typeof name === "string" ? name.trim() : "");
    } catch (error) {
       return res.status(400).json({msg: error});
    }

    req.session.user.meetId = meetId;
   return res.status(200).json({meetId: meetId}); //send the meet id;
} 

export const getWorkspace = async (req, res) => {
    if (!req.session.user || !req.session.user.emailId) {
        return res.status(403).json({msg: "Please log in"});
    }

    try {
        const emailId = req.session.user.emailId;
        const user = await getUser(emailId);
        const meetings = await getMeetingsForUser(emailId);
        const callHistory = await getHistoryByEmailId(emailId);
        const currentMeetingId = user.currentCalll && user.currentCalll.meetId
            ? user.currentCalll.meetId
            : user.meetId || req.session.user.meetId || "";

        return res.status(200).json({
            user: {emailId},
            currentMeeting: meetings.find((meeting) => meeting.meetId === currentMeetingId) || null,
            meetings,
            callHistory
        });
    } catch (error) {
        console.error(error);
        return res.status(500).json({msg: "Could not load workspace"});
    }
};

export const joinMeet = createMeetingJoin({
    getMeeting: getStoredMeetId,
    claimParticipant: updateStoredMeetInfo,
    comparePassword: hash.compareHash,
    validUUID,
    validPassword: (value) => validString(value, "password", 6),
});
