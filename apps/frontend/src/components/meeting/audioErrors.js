import { t } from "../../i18n/translate.js";

// User-facing text for live ASR errors (translated). The raw message stays available as a tooltip.
const RULES = [
  [/Microphone|track ended/i, "Can't access the microphone. Turn it on and try again."],
  [/16000|16 ?kHz/i, "This browser can't record at 16 kHz. Use a recent Chrome or Edge."],
  [/already has an ASR producer/i, "Someone else is already running ASR in this meeting."],
  [/disabled/i, "Live ASR is turned off on the server."],
  [/capacity occupied/i, "The ASR server is busy with another session."],
  [/overflow|overrun|no PCM credit/i, "The ASR server can't keep up; too much audio is queued."],
  [/timeout/i, "The ASR server is responding too slowly."],
  [/disconnect|connection failed|left/i, "Lost connection to the ASR server."],
  [/suspended|clock/i, "The browser paused recording (hidden tab or device change)."],
  [/Unauthorized|membership/i, "You're not in the meeting room or your session has expired."],
];

export function friendlyAudioError(message) {
  if (!message) return "";
  for (const [pattern, text] of RULES) if (pattern.test(message)) return t(text);
  return t("Live transcription ran into an error.");
}
