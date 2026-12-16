"""Render a guitar-free practice WAV from a completed job's published stems."""

from collections.abc import Iterator, Mapping
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import soundfile as sf

BACKING_STEMS = ("vocals", "drums", "bass", "piano", "other")
BLOCK_FRAMES = 65536


def _mixed_blocks(tracks: list[sf.SoundFile]) -> Iterator[np.ndarray]:
    frames = tracks[0].frames
    for start in range(0, frames, BLOCK_FRAMES):
        count = min(BLOCK_FRAMES, frames - start)
        mixed = np.zeros((count, tracks[0].channels), dtype=np.float64)
        for track in tracks:
            block = track.read(count, dtype="float64", always_2d=True)
            if len(block) != count:
                raise ValueError("Incomplete backing stem")
            mixed += block
        if not np.isfinite(mixed).all():
            raise ValueError("Backing mix contains non-finite samples")
        yield mixed


def mix_without_guitar(stem_paths: Mapping[str, Path], destination: Path) -> None:
    """Create a new float32 WAV, attenuating the whole song only if needed."""
    with ExitStack() as stack:
        tracks = []
        for stem in BACKING_STEMS:
            if stem not in stem_paths:
                raise ValueError(f"Missing backing stem: {stem}")
            tracks.append(stack.enter_context(sf.SoundFile(stem_paths[stem])))

        first = tracks[0]
        layout = (first.samplerate, first.channels, first.frames)
        if first.frames == 0 or first.channels not in (1, 2):
            raise ValueError("Expected nonempty mono or stereo backing stems")
        for track in tracks:
            if track.format not in {"WAV", "WAVEX"}:
                raise ValueError("Expected WAV backing stems")
            if (track.samplerate, track.channels, track.frames) != layout:
                raise ValueError("Backing stems must have matching audio layouts")

        # Measure the whole song so a loud passage cannot change the stereo
        # balance or cause the volume to jump at a block boundary.
        peak = max(np.max(np.abs(block)) for block in _mixed_blocks(tracks))
        divisor = max(1.0, peak)
        for track in tracks:
            track.seek(0)

        with TemporaryDirectory(dir=destination.parent) as workdir:
            staged = Path(workdir) / "mix.wav"
            with sf.SoundFile(
                staged, "w", first.samplerate, first.channels, subtype="FLOAT"
            ) as output:
                for block in _mixed_blocks(tracks):
                    output.write(block / divisor)
            # Publish only the finished file, preserving any existing destination.
            destination.hardlink_to(staged)
