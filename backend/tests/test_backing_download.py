import asyncio
import tempfile
from io import BytesIO
from threading import BoundedSemaphore
from uuid import uuid4

import numpy as np
import pytest
import soundfile as sf

from app.repositories import job_outputs, users
from app.routers import jobs
from tests.factories import create_test_job, create_test_upload, create_test_user


@pytest.fixture
def recording(tmp_path, test_session_factory, auth_headers):
    def create(status="completed", *, owned=True, omit=None):
        with test_session_factory() as session:
            owner = (
                users.get_user_by_email(session, "user@example.com")
                if owned
                else create_test_user(session, "another@example.com")
            )
            job = create_test_job(session, create_test_upload(session, owner), status)
            directory = tmp_path / str(job.id)
            directory.mkdir()
            for stem, value in {
                "vocals": 0.125,
                "bass": -0.125,
                "drums": 0.25,
                "piano": 0.0625,
                "other": 0.1875,
                "guitar": 0.50,
                "instrumental": 0.75,
            }.items():
                if stem == omit:
                    continue
                path = directory / f"recording_{stem}.wav"
                sf.write(path, np.array([[value, -value]]), 44100, subtype="FLOAT")
                job_outputs.create_job_output(session, job.id, stem, str(path))
            job_id = job.id
            session.commit()
        return f"/jobs/{job_id}/backing-tracks/without-guitar", directory

    return create


@pytest.fixture
def render_temp(tmp_path, monkeypatch):
    directory = tmp_path / "downloads"
    directory.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(directory))
    return directory


def test_downloads_owner_mix_and_cleans_up(
    client, recording, auth_headers, render_temp
):
    url, inputs = recording()
    for _ in range(2):
        response = client.get(url, headers=auth_headers)
        assert response.status_code == 200
        assert response.headers["content-type"] == "audio/wav"
        assert response.headers["content-disposition"] == (
            f'attachment; filename="{inputs.name}-without-guitar.wav"'
        )
        assert response.headers["cache-control"] == "private, no-store"
        audio, rate = sf.read(BytesIO(response.content))
        assert rate == 44100
        np.testing.assert_array_equal(audio, [[0.5, -0.5]])
        assert list(render_temp.iterdir()) == []


def test_backing_download_auth_and_ownership(client, recording, auth_headers):
    private_url, _ = recording(owned=False)
    assert client.get(private_url).status_code == 401
    hidden = client.get(private_url, headers=auth_headers)
    missing = client.get(
        f"/jobs/{uuid4()}/backing-tracks/without-guitar", headers=auth_headers
    )
    assert hidden.status_code == missing.status_code == 404
    assert hidden.json() == missing.json()


@pytest.mark.parametrize("status", ["pending", "processing", "failed"])
def test_backing_download_requires_completed_job(
    client, recording, auth_headers, status
):
    url, _ = recording(status)
    assert client.get(url, headers=auth_headers).status_code == 409


@pytest.mark.parametrize("missing", ["record", "file"])
def test_missing_stem_returns_404(client, recording, auth_headers, missing):
    url, directory = recording(omit="bass" if missing == "record" else None)
    if missing == "file":
        (directory / "recording_bass.wav").unlink()
    assert client.get(url, headers=auth_headers).status_code == 404


def test_unreadable_stem_cleans_up_and_allows_retry(
    client, recording, auth_headers, render_temp
):
    url, directory = recording()
    stem = directory / "recording_drums.wav"
    original = stem.read_bytes()
    stem.write_bytes(b"invalid")
    response = client.get(url, headers=auth_headers)
    assert response.status_code == 500
    assert response.json()["detail"] == "Could not render the backing track"
    assert list(render_temp.iterdir()) == []
    stem.write_bytes(original)
    assert client.get(url, headers=auth_headers).status_code == 200


def test_busy_backing_download_can_be_retried(
    client, recording, auth_headers, monkeypatch
):
    slot = BoundedSemaphore(1)
    monkeypatch.setattr(jobs, "_backing_download_slots", slot)
    url, _ = recording()
    with slot:
        assert client.get(url, headers=auth_headers).status_code == 503
    assert client.get(url, headers=auth_headers).status_code == 200


def test_interrupted_download_removes_temporary_audio(
    client, recording, auth_headers, render_temp
):
    url, _ = recording()
    scope = {
        "type": "http",
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": url,
        "query_string": b"",
        "headers": [(b"authorization", auth_headers["Authorization"].encode())],
    }

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        if message["type"] == "http.response.body":
            assert list(render_temp.glob("*/*.wav"))
            raise BrokenPipeError("download interrupted")

    with pytest.raises(BrokenPipeError):
        asyncio.run(client.app(scope, receive, send))
    assert list(render_temp.iterdir()) == []
