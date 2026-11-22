import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { MediaJobs } from "../media/jobs.js";
import { mediaRouter } from "../media/routes.js";

function cleanup(root) {
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('meeting-media-'));
  fs.rmSync(root, { recursive: true, force: true });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-media-"));
  const workers = [];
  const jobs = new MediaJobs({ root, maxPending: 2, launch: () => {
    const child = new EventEmitter(); workers.push(child); return child;
  } });
  const documents = new Map();
  const matches = (row, query) => Object.entries(query).every(([key, value]) => row[key] === value);
  const collection = async () => ({
    insertOne: async (row) => documents.set(row.id, row),
    deleteOne: async ({ id }) => documents.delete(id),
    findOne: async (query) => [...documents.values()].find((row) => matches(row, query)),
    updateOne: async ({ id }, update) => Object.assign(documents.get(id), update.$set),
    find: (query) => ({ sort() { return this; }, limit() { return this; },
      async toArray() { return [...documents.values()].filter((row) => matches(row, query)); } }),
  });
  const app = express(); app.use(express.json());
  app.use((req, _, next) => { if (req.headers['x-user']) req.session = { user: { emailId: req.headers['x-user'] } }; next(); });
  app.use('/media', mediaRouter({ jobs, collection, maxBytes: 64 }));
  return { root, jobs, workers, app };
}

test('media requires authentication and isolates source, result and library by owner', async () => {
  const { root, jobs, workers, app } = fixture();
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/media`;
  const owner = { 'x-user': 'owner@example.test' };
  const other = { 'x-user': 'other@example.test' };
  try {
    assert.equal((await fetch(base)).status, 403);
    assert.equal((await fetch(base+'/uploads', { method:'POST', headers: { ...owner, 'x-file-name':'x.exe' }, body:'x' })).status,415);
    assert.equal((await fetch(base+'/uploads', { method:'POST', headers: { ...owner, 'x-file-name':'x.mp4' }, body:'x'.repeat(65) })).status,413);
    const uploaded = await fetch(base+'/uploads?invoke_llm=true', { method:'POST', headers: { ...owner, 'x-file-name':'meeting.mp4' }, body:'actual-file-bytes' });
    assert.equal(uploaded.status,202); const media = await uploaded.json();
    assert.equal(media.status,'queued'); assert.equal(workers.length,1);
    for (const suffix of ['', '/content']) assert.equal((await fetch(base+'/'+media.id+suffix,{headers:other})).status,404);
    assert.equal((await fetch(base+'/'+media.id+'/retry',{method:'POST',headers:other})).status,404);
    assert.deepEqual(await (await fetch(base,{headers:other})).json(),[]);
    const bytes = await fetch(base+'/'+media.id+'/content',{headers:{...owner,Range:'bytes=0-3'}});
    assert.equal(bytes.status,206); assert.equal(await bytes.text(),'actu');
    jobs.write(media.id,'result.json',{transcripts:[{segment_id:'s1',start_ms:0,end_ms:1000,text:'Fictional'}],assistant_status:'failed',assistant_error:'Fixture quota'});
    jobs.write(media.id,'status.json',{status:'ready',durationSec:1280,kind:'video'});
    workers[0].emit('close',0);
    const reopened = await (await fetch(base+'/'+media.id,{headers:owner})).json();
    assert.equal(reopened.transcript[0].text,'Fictional'); assert.equal(reopened.assistantStatus,'failed');
    assert.equal(reopened.durationSec,1280); assert.equal(reopened.ownerEmail,undefined);
    const retry = () => fetch(base+'/'+media.id+'/retry',{method:'POST',headers:{...owner,'content-type':'application/json'},body:JSON.stringify({analysisOnly:true,profile:'deep'})});
    const retryResponses = await Promise.all([retry(), retry()]);
    assert.deepEqual(retryResponses.map(({ status }) => status).sort(), [202, 409]);
    assert.equal(workers.length,2);
    assert.equal(jobs.read(media.id,'request.json').profile,'deep');
    workers[1].emit('close',1);
    assert.equal((await (await fetch(base+'/'+media.id,{headers:owner})).json()).status,'failed');
  } finally { await new Promise((resolve) => server.close(resolve)); cleanup(root); }
});

test('media worker queue is bounded and runs only one process at a time', () => {
  const { root, jobs, workers } = fixture();
  const ids = ['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222','33333333-3333-3333-3333-333333333333'];
  try {
    ids.forEach((id) => fs.mkdirSync(jobs.directory(id)));
    jobs.enqueue(ids[0]); jobs.enqueue(ids[1]);
    assert.equal(workers.length,1); assert.throws(()=>jobs.enqueue(ids[2]),error=>error.status===429);
    jobs.write(ids[0],'status.json',{status:'ready'}); workers[0].emit('close',0);
    assert.equal(workers.length,2);
    workers[1].emit('error',new Error('Fixture missing Python'));
    assert.equal(jobs.state(ids[1]).status,'failed');
    assert.throws(()=>jobs.directory('../outside'),error=>error.status===404);
  } finally { cleanup(root); }
});

test('indexed playback replaces the streamed source with authenticated byte-range access', async () => {
  const { root, jobs, workers, app } = fixture();
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/media`;
  const owner = { 'x-user': 'owner@example.test' };
  try {
    const uploaded = await fetch(`${base}/uploads`, {
      method: 'POST', headers: { ...owner, 'x-file-name': 'meeting.webm' }, body: 'streamed-source',
    });
    const media = await uploaded.json();
    const directory = jobs.directory(media.id);
    fs.writeFileSync(path.join(directory, 'playback.webm'), 'indexed-playback');
    jobs.write(media.id, 'status.json', { status: 'ready' });
    workers[0].emit('close', 0);
    const view = await (await fetch(`${base}/${media.id}`, { headers: owner })).json();
    assert.match(view.src, /\/content\?v=\d+$/);
    const response = await fetch(`${base}/${media.id}/content`, { headers: { ...owner, Range: 'bytes=8-11' } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), 'bytes 8-11/16');
    assert.equal(await response.text(), 'play');
    assert.equal(fs.readFileSync(path.join(directory, 'source.webm'), 'utf8'), 'streamed-source');
    const wav = Buffer.alloc(64,42);
    fs.writeFileSync(path.join(directory,'audio.wav'),wav);
    jobs.write(media.id,'status.json',{status:'ready',kind:'audio'});
    const updated = await (await fetch(`${base}/${media.id}`,{headers:owner})).json();
    assert.match(updated.src, /\/content\?v=\d+-wav$/);
    const pcm = await fetch(`${base}/${media.id}/content`,{headers:{...owner,Range:'bytes=44-47'}});
    assert.equal(pcm.status,206);
    assert.match(pcm.headers.get('content-type'),/audio\/(?:x-)?wav/);
    assert.deepEqual(Buffer.from(await pcm.arrayBuffer()),wav.subarray(44,48));
    jobs.write(media.id,'status.json',{status:'ready',kind:'video'});
    assert.equal(await (await fetch(`${base}/${media.id}/content`,{headers:owner})).text(),'indexed-playback');
    const denied = await fetch(`${base}/${media.id}/content`, { headers: { 'x-user': 'other@example.test' } });
    assert.equal(denied.status, 404);
  } finally { await new Promise(resolve => server.close(resolve)); cleanup(root); }
});

test('multi-track deferred upload attaches isolated speaker tracks before enqueueing worker', async () => {
  const { root, jobs, workers, app } = fixture();
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/media`;
  const owner = { 'x-user': 'tri@example.test' };
  try {
    const initRes = await fetch(
      `${base}/uploads?invoke_llm=true&defer_enqueue=true&expected_speakers=2&participants=${encodeURIComponent('tri@example.test,quan@example.test')}`,
      { method: 'POST', headers: { ...owner, 'x-file-name': 'master.webm' }, body: 'master-bytes' },
    );
    assert.equal(initRes.status, 202);
    const created = await initRes.json();
    assert.equal(created.status, 'uploading_tracks');
    assert.equal(workers.length, 0);

    const t0 = await fetch(`${base}/${created.id}/speaker-track?speaker_id=tri@example.test&offset_ms=0`, {
      method: 'POST', headers: { ...owner, 'x-file-name': 'tri.webm' }, body: 'tri-audio',
    });
    assert.equal(t0.status, 201);
    const t1 = await fetch(`${base}/${created.id}/speaker-track?speaker_id=quan@example.test&offset_ms=1400`, {
      method: 'POST', headers: { ...owner, 'x-file-name': 'quan.webm' }, body: 'quan-audio',
    });
    assert.equal(t1.status, 201);

    const fin = await fetch(`${base}/${created.id}/finalize`, { method: 'POST', headers: owner });
    assert.equal(fin.status, 202);
    assert.equal(workers.length, 1);

    const reqJson = jobs.read(created.id, 'request.json');
    assert.equal(reqJson.expectedSpeakers, 2);
    assert.deepEqual(reqJson.participants, ['tri@example.test', 'quan@example.test']);
    assert.equal(reqJson.speakerTracks.length, 2);
    assert.equal(reqJson.speakerTracks[1].speakerId, 'quan@example.test');
    assert.equal(reqJson.speakerTracks[1].offsetMs, 1400);
    workers[0].emit('close', 0);
  } finally { await new Promise((resolve) => server.close(resolve)); cleanup(root); }
});
