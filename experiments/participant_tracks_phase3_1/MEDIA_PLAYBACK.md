# Playback for processed audio recordings

The authorized media content route uses the existing normalized WAV for a Ready audio recording when available. The content URL carries the selected file version. Video and recordings without a ready WAV continue to use indexed WebM or the source file. Original files, track recordings and transcript results are preserved.

On the reported recording, FFmpeg decoded the original playback stream and measured audible signal levels. Chrome on loopback advanced beyond zero and successfully sought to 25 seconds using the Ready WAV served by the media route. The response was HTTP 206 with audio/wav. The original user's browser and Cloudflare path were not measured. The exact reason WebM was stalled in that browser remains unconfirmed.

The player shows Pause after the browser emits its playing event, and displays a playback error if decoding or starting fails.
