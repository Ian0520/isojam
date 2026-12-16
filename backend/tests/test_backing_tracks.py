import numpy as np
import pytest
import soundfile as sf

from app.backing_tracks import mix_without_guitar


def write_stems(directory, samples):
    paths = {}
    for stem, values in samples.items():
        path = directory / f"{stem}.wav"
        sf.write(path, np.asarray(values, dtype="float32"), 48000, subtype="FLOAT")
        paths[stem] = path
    return paths


@pytest.fixture
def mono_stems(tmp_path):
    return write_stems(
        tmp_path,
        {
            "vocals": [0.10],
            "drums": [0.04],
            "bass": [0.03],
            "piano": [0.02],
            "other": [-0.01],
            "guitar": [0.30],
            "instrumental": [0.40],
        },
    )


def test_mix_without_guitar_uses_only_the_five_backing_stems(tmp_path, mono_stems):
    destination = tmp_path / "practice.wav"
    mix_without_guitar(mono_stems, destination)

    samples, rate = sf.read(destination, always_2d=True)
    assert rate == 48000
    np.testing.assert_allclose(samples, [[0.18]], atol=1e-7)


def test_late_peak_attenuates_entire_stereo_mix_equally(tmp_path):
    # The last frame is in a later block. Negative peaks count for clipping too.
    samples = np.zeros((70000, 2), dtype="float32")
    samples[0] = (0.25, -0.5)
    samples[-1] = (-1.0, 0.125)
    silence = np.zeros_like(samples)
    stems = write_stems(
        tmp_path,
        {
            "vocals": samples,
            "drums": samples,
            "bass": silence,
            "piano": silence,
            "other": silence,
        },
    )
    destination = tmp_path / "practice.wav"
    mix_without_guitar(stems, destination)

    # The two identical tracks sum to twice their input, with a peak of 2.
    mixed, rate = sf.read(destination)
    assert rate == 48000
    np.testing.assert_array_equal(mixed, samples)


@pytest.mark.parametrize(
    ("frames", "channels", "rate"), [(2, 1, 48000), (1, 2, 48000), (1, 1, 44100)]
)
def test_mismatched_layout_is_rejected(tmp_path, mono_stems, frames, channels, rate):
    sf.write(mono_stems["bass"], np.zeros((frames, channels)), rate)
    destination = tmp_path / "practice.wav"
    with pytest.raises(ValueError, match="matching audio layouts"):
        mix_without_guitar(mono_stems, destination)
    assert not destination.exists()


def test_missing_backing_stem_is_rejected(tmp_path, mono_stems):
    del mono_stems["other"]
    with pytest.raises(ValueError, match="Missing backing stem: other"):
        mix_without_guitar(mono_stems, tmp_path / "practice.wav")


def test_invalid_audio_does_not_publish_a_mix(tmp_path, mono_stems):
    sf.write(mono_stems["bass"], np.array([np.nan]), 48000, subtype="FLOAT")
    destination = tmp_path / "practice.wav"
    with pytest.raises(ValueError, match="non-finite"):
        mix_without_guitar(mono_stems, destination)
    assert not destination.exists()


def test_destination_cannot_overwrite_an_original_stem(mono_stems):
    destination = mono_stems["guitar"]
    before = destination.read_bytes()
    with pytest.raises(FileExistsError):
        mix_without_guitar(mono_stems, destination)
    assert destination.read_bytes() == before
