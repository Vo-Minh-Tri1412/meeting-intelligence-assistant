import {createHash} from 'node:crypto';

const endOfSentence = /[.!?…]["'”’)]*$/u;
const crossTalk = row => row.cross_talk_suspected === true || row.cross_talk_risk === true
  || typeof row.cross_talk_risk === 'string' && !['NONE','NO','NO_EVIDENCE'].includes(row.cross_talk_risk);
const verified = row => Boolean(row.speaker_id && row.speaker_attribution === 'VERIFIED' && !crossTalk(row));

function safeBoundary(left, right, track) {
  const rate = left.source_sample_rate;
  const times = [left.source_start_sample,left.source_end_sample,right.source_start_sample,right.source_end_sample];
  return left.track_id === track && right.track_id === track && left.recording_epoch === right.recording_epoch
    && left.participant_id === right.participant_id
    && verified(left) && verified(right) && left.speaker_id === right.speaker_id
    && Number.isSafeInteger(rate) && rate > 0 && rate === right.source_sample_rate
    && times.every(Number.isSafeInteger)
    && times[0] >= 0 && times[0] < times[1] && times[1] <= times[2] && times[2] < times[3]
    && times[2]-times[1] <= 8*rate && !endOfSentence.test(left.text.trim());
}

function continuous(left, right) {
  const a = left.text.trim().toLocaleLowerCase('vi');
  const b = right.text.trim().toLocaleLowerCase('vi');
  if (!a || !b || /^\s*(vâng|dạ|cảm ơn|xin chào|tiếp theo)(?:[\s,.!?]|$)/u.test(b)) return false;
  if (/(?:^|\s)(ngày|tháng|năm|lúc|khoảng)\s*\d+$/u.test(a) && /^(tháng|năm|giờ|phút|nghìn|triệu|tỷ)(?:\s|$)/u.test(b)) return true;
  if (/(?:^|\s)(tháng|năm|lúc|khoảng|bằng|là)\s*$/u.test(a) && /^\d/u.test(b)) return true;
  // Explicit open clause, rather than temporal proximity or topic similarity.
  return /(?:^|\s)(chúng ta sẽ|chúng tôi sẽ|tôi sẽ|anh sẽ|em sẽ|mình sẽ|cần phải|bởi vì|để cho|tôi chưa|tôi không|chúng ta chưa|chúng ta không)$/u.test(a)
    && !/^(hôm nay|ngày mai|tôi|chúng ta|chúng tôi)(?:\s|$)/u.test(b);
}

export function sourceDigest(doc) {
  return createHash('sha256').update(JSON.stringify([doc.track_id,doc.status,doc.segments])).digest('hex');
}

export function displayGroups(doc, proposal) {
  const rows=doc.segments;
  const ids=rows.map(row=>row.source_segment_id);
  const eligible=doc.status==='COMPLETE' && ids.every(id=>typeof id==='string' && id)
    && new Set(ids).size===ids.length && rows.every(row=>row.is_final!==false && row.track_id===doc.track_id);
  let partitions=rows.map(row=>[row]), status=eligible?'DETERMINISTIC':'RAW_FALLBACK';
  if (eligible && proposal !== undefined) {
    status='RAW_FALLBACK';
    const request=proposal?.groups;
    if (proposal && Object.keys(proposal).length===2 && proposal.source_digest===sourceDigest(doc)
        && Array.isArray(request) && request.every(group=>Array.isArray(group)&&group.length>0&&group.length<=6)) {
      const flattened=request.flat();
      if (flattened.length===ids.length && flattened.every((id,index)=>id===ids[index])) {
        let cursor=0;
        const proposed=request.map(group=>{const part=rows.slice(cursor,cursor+group.length);cursor+=group.length;return part;});
        if (proposed.every(group=>group.every((row,i)=>i===0||safeBoundary(group[i-1],row,doc.track_id)))) {
          partitions=proposed;
          status='VALIDATED_BOUNDARY_PROPOSAL';
        }
      }
    }
  } else if (eligible) {
    partitions=[];
    for (const row of rows) {
      const group=partitions.at(-1), previous=group?.at(-1);
      if (previous && group.length<6 && safeBoundary(previous,row,doc.track_id) && continuous(previous,row)) group.push(row);
      else partitions.push([row]);
    }
  }
  return partitions.map((group,index)=>{
    const first=group[0], last=group.at(-1);
    return {
      display_group_id:`${doc.track_id}:display:${index+1}`,source_segment_ids:group.map(r=>r.source_segment_id),
      source_track_id:doc.track_id,track_owner:doc.participant_id,
      bounding_start_sample:first.source_start_sample,bounding_end_sample:last.source_end_sample,
      source_sample_rate:first.source_sample_rate,
      speaker_id:first.speaker_id??null,speaker_attribution_status:verified(first)?'VERIFIED':'UNVERIFIED',
      grouping_method:group.length===1?'SINGLE_SOURCE':status,
      grouping_status:status,
      display_text:group.map(r=>r.text).join('\n'),
      source_spans:group.map(r=>({
        source_segment_id:r.source_segment_id,track_id:r.track_id,recording_epoch:r.recording_epoch,
        start_sample:r.source_start_sample,end_sample:r.source_end_sample,revision:r.revision,
        text:r.text,speaker_id:r.speaker_id??null,speaker_attribution:r.speaker_attribution,
        audio_source:r.audio_source,individual_transcript:r.individual_transcript,raw_s02_reference:r.raw_s02_reference,
      })),
    };
  });
}
