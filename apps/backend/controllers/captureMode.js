export const captureModeHandler=loadMeeting=>async(req,res)=>{
  if(!req.session?.user?.emailId)return res.sendStatus(401);
  try{
    const meeting=await loadMeeting(req.params.id);
    if(!meeting||meeting.deletedAt)return res.sendStatus(404);
    const mode=meeting.captureMode??'LEGACY';
    if(!['LEGACY','MULTITRACK'].includes(mode))return res.sendStatus(409);
    return res.set('Cache-Control','no-store').json({meeting_id:meeting.meetId,mode,
      ...(mode==='MULTITRACK'&&meeting.mediaTransport==='daily'?{media_transport:'daily'}:{})});
  }catch{return res.sendStatus(404);}
};
