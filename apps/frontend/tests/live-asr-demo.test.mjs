import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyLiveStreamingEvents,
  computeTrackCursorProgress,
  formatReadableTranscript,
  maskProtectedText,
} from '../src/components/meeting/liveAsrDemoState.mjs';

test('live S01 state keys by track_id + segment_id, applies newer revisions, marks FINAL PENDING and handles RETRACTED',()=>{
  const initial=applyLiveStreamingEvents(new Map(),{
    mode:'LATEST',
    head_event_id:2,
    total_segments:2,
    has_more:true,
    segments:[
      {event_id:2,track_id:'t1',segment_id:'t1:10',revision:1,status:'PARTIAL',disposition:'CURRENT',text:'xin chao'},
      {event_id:1,track_id:'t0',segment_id:'t0:5',revision:1,status:'FINAL',disposition:'CURRENT',text:'bat dau cuoc hop'},
    ],
  });
  assert.equal(initial.head,2);
  assert.equal(initial.minId,1);
  assert.equal(initial.hasMore,true);
  assert.equal(initial.map.get('t1::t1:10').display_state,'FINAL_PENDING');
  assert.equal(initial.map.get('t0::t0:5').display_state,'FINAL');

  // Outdated revision is ignored; newer revision and retraction update state
  const delta=applyLiveStreamingEvents(initial.map,{
    mode:'DELTA',
    head_event_id:4,
    total_segments:3,
    has_more:false,
    segments:[
      {event_id:3,track_id:'t1',segment_id:'t1:10',revision:2,status:'PARTIAL',disposition:'RETRACTED',superseded_by:'t1:12',text:'xin chao'},
      {event_id:4,track_id:'t1',segment_id:'t1:12',revision:1,status:'FINAL',disposition:'CURRENT',text:'xin chao moi nguoi'},
    ],
  },initial.head,initial.minId);

  assert.equal(delta.head,4);
  assert.equal(delta.map.get('t1::t1:10').display_state,'RETRACTED');
  assert.equal(delta.map.get('t1::t1:12').display_state,'FINAL');
  assert.equal(delta.activeSegments.length,2);
  assert.deepEqual(delta.activeSegments.map(s=>s.segment_id),['t1:12','t0:5']);
});

test('track cursor progress separates persisted_samples from saved_source_end and flags gap in backlog',()=>{
  const progress=computeTrackCursorProgress(
    {sample_rate:16000,persisted_samples:16000,saved_source_end:20000,gaps:[{status:'MISSING_AUDIO',start:8000,end:12000}]},
    {processed:12000,finalized:8000}
  );
  assert.equal(progress.persistedSamples,16000);
  assert.equal(progress.savedSourceEnd,20000);
  assert.equal(progress.processedCursor,12000);
  assert.equal(progress.finalizedWatermark,8000);
  assert.equal(progress.includesGap,true);
  assert.equal(progress.backlogSamples,8000);
  assert.equal(progress.backlogSeconds,0.5);
});

test('readable transcript presentation and privacy mask preserve separation from raw ML payload',()=>{
  const text=formatReadableTranscript({
    meeting_id:'m1',
    request_id:'r1',
    status:'PARTIAL',
    policy:'INCLUDE_PARTIAL',
    segments:[{start_ms:100,end_ms:450,track_id:'t0',turn_id:'turn0',segment_id:'t0:1',revision:2,status:'FINAL',clock_status:'VALIDATED_RELATIVE',text:'cau 1'}],
    unmapped_segments:[{source_sample_start:0,source_sample_end:1600,source_sample_rate:16000,track_id:'t1',segment_id:'t1:2',revision:1,status:'PARTIAL',clock_status:'ESTIMATED',text:'cau 2'}],
  });
  assert.match(text,/READABLE_PRESENTATION_NOT_RAW_ML_PAYLOAD/);
  assert.match(text,/MAPPED 100\.0\.\.450\.0ms/);
  assert.match(text,/UNMAPPED samples=0\.\.1600@16000Hz/);
  assert.equal(maskProtectedText('secret transcript',true),'[REDACTED — PRIVACY MODE]');
  assert.equal(maskProtectedText('secret transcript',false),'secret transcript');
});
