const UPDATE_EVENTS = ["participant-joined", "participant-updated", "participant-left", "track-started", "track-stopped"];
export const DAILY_BILLING_REQUIRED = "Daily requires a payment method for this account before calls can start.";
const JOIN_ERROR = "Could not connect to Daily. Try joining again.";

function dailyJoinMessage(error) {
  return [error?.errorMsg, error?.error?.type, error?.message, typeof error === "string" ? error : ""]
    .some((value) => typeof value === "string" && value.includes("account-missing-payment-method"))
    ? DAILY_BILLING_REQUIRED
    : JOIN_ERROR;
}

// Use a clone for publication so the SDK can replace or stop its input without
// stopping the original track that feeds the recording worklet.
export function createDailyTransport(call, { onParticipants, onLost, onError }) {
  let closed = false;
  let joined = false;
  let connectionFailure;
  let inputs = Promise.resolve();
  const sources = { audio: null, video: null };
  const wanted = { audio: null, video: null };
  let previous = [];

  const refresh = () => {
    if (closed) return;
    const next = Object.values(call.participants()).filter((peer) => !peer.local).map((peer) => {
      const tracks = ["audio", "video"].flatMap((kind) => {
        const media = peer.tracks[kind];
        const track = media?.track || media?.persistentTrack;
        return media?.state === "playable" && track ? [track] : [];
      });
      const current = previous.find(({ sessionId }) => sessionId === peer.session_id);
      if (current && current.tracks.length === tracks.length && tracks.every((track, i) => track === current.tracks[i])) {
        return current;
      }
      return { sessionId: peer.session_id, userId: peer.user_id, tracks, stream: new MediaStream(tracks) };
    });
    if (next.length !== previous.length || next.some((peer, index) => peer !== previous[index])) {
      previous = next;
      onParticipants(next);
    }
  };
  const lost = () => {
    if (!closed && joined) {
      joined = false;
      previous = [];
      onParticipants([]);
      onLost(connectionFailure);
    }
  };
  for (const event of UPDATE_EVENTS) call.on(event, refresh);
  call.on("left-meeting", lost);
  const onFatalError = (event) => {
    connectionFailure = dailyJoinMessage(event);
    lost();
  };
  call.on("error", onFatalError);

  async function syncInput(kind, setLocal, key) {
    const track = wanted[kind];
    const current = sources[kind];
    if (current?.original === track && current.clone.readyState === "live") return;
    if (!track && !current) return;
    setLocal(false);
    current?.clone.stop();
    sources[kind] = null;
    const clone = track?.readyState === "live" ? track.clone() : null;
    const source = clone ? { original: track, clone } : null;
    sources[kind] = source;
    try {
      await call.setInputDevicesAsync({ [key]: clone || false });
      if (!closed && clone?.readyState === "live" && wanted[kind] === track) setLocal(true);
    } catch (error) {
      clone?.stop();
      sources[kind] = null;
      throw error;
    }
  }

  return {
    async join({ url, token }) {
      try {
        await call.join({ url, token, audioSource: false, videoSource: false, startAudioOff: true, startVideoOff: true });
      } catch (error) {
        throw new Error(connectionFailure || dailyJoinMessage(error));
      }
      if (closed) return;
      const { topology } = await call.getNetworkTopology();
      if (topology !== "sfu") throw Error("Daily did not connect through SFU.");
      joined = true;
      refresh();
    },
    sync(audio, video) {
      wanted.audio = audio;
      wanted.video = video;
      for (const kind of ["audio", "video"]) {
        if (sources[kind] && sources[kind].original !== wanted[kind]) sources[kind].clone.stop();
      }
      inputs = inputs.then(async () => {
        if (closed || !joined) return;
        const results = await Promise.allSettled([
          syncInput("audio", (enabled) => call.setLocalAudio(enabled), "audioSource"),
          syncInput("video", (enabled) => call.setLocalVideo(enabled), "videoSource"),
        ]);
        if (results.some(({ status }) => status === "rejected") && !closed) onError();
      }).catch(() => { if (!closed) onError(); });
    },
    destroy() {
      if (closed) return Promise.resolve();
      closed = true;
      sources.audio?.clone.stop();
      sources.video?.clone.stop();
      for (const event of UPDATE_EVENTS) call.off(event, refresh);
      call.off("left-meeting", lost);
      call.off("error", onFatalError);
      return Promise.resolve(call.destroy()).catch(() => {});
    },
  };
}
