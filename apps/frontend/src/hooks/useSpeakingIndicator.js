import { useEffect, useState } from "react";

const SPEAKING_THRESHOLD = 0.04;
const SILENCE_HOLD_MS = 250;

let sharedAudioContext = null;
let audioContextUsers = 0;

function retainAudioContext() {
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) return null;

  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    sharedAudioContext = new AudioContextConstructor();
  }
  audioContextUsers += 1;
  return sharedAudioContext;
}

function releaseAudioContext(context) {
  audioContextUsers -= 1;
  if (audioContextUsers === 0 && sharedAudioContext === context) {
    sharedAudioContext = null;
    void context.close().catch((error) => {
      console.error("Unable to close meeting audio activity context.", error);
    });
  }
}

export function useSpeakingIndicator(stream, enabled = true) {
  const [isSpeaking, setIsSpeaking] = useState(false);

  useEffect(() => {
    setIsSpeaking(false);
    let disposed = false;
    let context = null;
    let source = null;
    let analyser = null;
    let silentGain = null;
    let animationFrame = 0;
    let monitoredTrack = null;
    let lastVoiceAt = 0;
    let speaking = false;

    const updateSpeaking = (next) => {
      if (speaking === next) return;
      speaking = next;
      setIsSpeaking(next);
    };

    const stopMonitor = () => {
      if (animationFrame) window.cancelAnimationFrame(animationFrame);
      animationFrame = 0;
      source?.disconnect();
      analyser?.disconnect();
      silentGain?.disconnect();
      source = null;
      analyser = null;
      silentGain = null;
      monitoredTrack = null;
      lastVoiceAt = 0;
    };

    const startMonitor = () => {
      const track = enabled
        ? stream?.getAudioTracks().find((item) => item.readyState === "live" && item.enabled)
        : null;
      if (!track) {
        stopMonitor();
        updateSpeaking(false);
        return;
      }
      if (track === monitoredTrack && analyser) return;

      stopMonitor();
      try {
        if (!context) context = retainAudioContext();
        if (!context) {
          updateSpeaking(false);
          return;
        }
        monitoredTrack = track;
        source = context.createMediaStreamSource(new MediaStream([track]));
        analyser = context.createAnalyser();
        analyser.fftSize = 512;
        silentGain = context.createGain();
        silentGain.gain.value = 0;
        source.connect(analyser);
        analyser.connect(silentGain);
        silentGain.connect(context.destination);

        if (context.state === "suspended") {
          void context.resume().catch((error) => {
            if (!disposed) console.error("Unable to resume meeting audio activity context.", error);
          });
        }

        const samples = new Uint8Array(analyser.fftSize);
        const detect = () => {
          if (disposed || !analyser) return;
          analyser.getByteTimeDomainData(samples);
          let sumSquares = 0;
          for (const sample of samples) {
            const amplitude = (sample - 128) / 128;
            sumSquares += amplitude * amplitude;
          }
          const rms = Math.sqrt(sumSquares / samples.length);
          const now = performance.now();
          if (rms >= SPEAKING_THRESHOLD) {
            lastVoiceAt = now;
            updateSpeaking(true);
          } else if (now - lastVoiceAt >= SILENCE_HOLD_MS) {
            updateSpeaking(false);
          }
          animationFrame = window.requestAnimationFrame(detect);
        };
        detect();
      } catch (error) {
        stopMonitor();
        updateSpeaking(false);
        console.error("Unable to analyze meeting audio activity.", error);
      }
    };

    stream?.addEventListener("addtrack", startMonitor);
    stream?.addEventListener("removetrack", startMonitor);
    startMonitor();
    return () => {
      disposed = true;
      stream?.removeEventListener("addtrack", startMonitor);
      stream?.removeEventListener("removetrack", startMonitor);
      stopMonitor();
      if (context) releaseAudioContext(context);
    };
  }, [stream, enabled]);

  return isSpeaking;
}
