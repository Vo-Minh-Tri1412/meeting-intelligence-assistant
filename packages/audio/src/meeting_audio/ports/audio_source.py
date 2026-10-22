"""Abstract port for audio input sources in the hexagonal architecture.

Concrete adapters (e.g., WebSocket receiver, microphone capture, WAV file reader)
implement this interface, allowing the pipeline to be agnostic about where audio
bytes originate.
"""

from abc import ABC, abstractmethod
from collections.abc import AsyncIterator


class AudioSourcePort(ABC):
    """Async interface for streaming raw PCM audio chunks into the pipeline."""

    @abstractmethod
    async def stream_chunks(self) -> AsyncIterator[bytes]:
        """Yield raw PCM audio chunks as they become available.

        Each chunk is a bytes object containing contiguous int16 or float32
        PCM samples at the configured sample rate.

        Yields
        ------
        bytes
            Raw PCM audio data.
        """
        # pragma: no cover — abstract method
        yield b""  # noqa: B027  # required for AsyncIterator type hint
