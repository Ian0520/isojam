import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import test from "node:test";

import { browserPage, settle } from "./browser_harness.mjs";

const id = "33333333-3333-4333-8333-333333333333";
const jobPath = `/jobs/${id}`;
const backingPath = `${jobPath}/backing-tracks/without-guitar`;
const outputs = Object.fromEntries(
  ["vocals", "drums", "bass", "piano", "other", "guitar", "instrumental"]
    .map((stem) => [stem, `${jobPath}/outputs/${stem}`]),
);
const completed = { id, status: "completed", outputs };
const ok = (body) => ({ status: 200, body });
const audio = new Blob(["test audio"], { type: "audio/wav" });

async function openRecording({ job = completed, media = () => ok(audio) } = {}) {
  return browserPage((path, options) => {
    if (path instanceof URL) return media(path.pathname, options);
    if (path === jobPath) return ok(job);
    if (path === "/ui-info") return ok({
      processing_mode: "disabled", registration_mode: "closed",
      max_upload_bytes: 1024, max_audio_duration_seconds: 60, audio_upload_types: {},
    });
    if (path.startsWith("/jobs?")) return ok({ items: [], next_cursor: null });
    if (path.startsWith("/imports?")) return ok([]);
    if (path === "/jobs/next") return ok({ id: "next", status: "pending", outputs: {} });
    throw Error(`Unexpected request: ${path}`);
  }, new Map([["isojam.token", "test-token"], ["isojam.email", "owner@example.com"], ["isojam.job", id]]));
}

function trackButtons(page, name) {
  const row = page.nodes.get("stems").children.find((row) => row.children[0].textContent === name);
  return row?.children[1].children;
}

test("previews the authenticated mix and downloads the same bytes without rendering twice", async (t) => {
  const page = await openRecording();
  t.after(page.close);
  const [preview, download] = trackButtons(page, "Practice without guitar");
  await preview.click();
  const requests = () => page.calls.filter(({ path }) => path instanceof URL);
  assert.equal(requests().length, 1);
  assert.equal(requests()[0].path.pathname, backingPath);
  assert.equal(requests()[0].headers.Authorization, "Bearer test-token");
  assert.equal(page.nodes.get("player-panel").hidden, false);
  assert.equal(page.nodes.get("playing-stem").textContent, "Practice without guitar");
  assert.equal(await resolveObjectURL(page.nodes.get("player").src).text(), "test audio");
  await download.click();
  assert.equal(requests().length, 1);
  assert.equal(page.downloads[0].filename, `${id}-without-guitar.wav`);
  assert.equal(await resolveObjectURL(page.downloads[0].url).text(), "test audio");
  const [guitarPreview] = trackButtons(page, "guitar");
  await guitarPreview.click();
  assert.equal(requests().at(-1).path.pathname, outputs.guitar);
  assert.equal(page.nodes.get("playing-stem").textContent, "guitar");
});

test("a busy download reports the error and retries directly without starting playback", async (t) => {
  let tries = 0;
  const page = await openRecording({ media(path) {
    assert.equal(path, backingPath);
    return ++tries === 1 ? { status: 503, body: { detail: "Backing track downloads are busy" } } : ok(audio);
  } });
  t.after(page.close);
  const [, download] = trackButtons(page, "Practice without guitar");
  await download.click();
  assert.match(page.nodes.get("notice").textContent, /downloads are busy/);
  assert.equal(download.disabled, false);
  await download.click();
  assert.equal(page.downloads.length, 1);
  assert.equal(page.nodes.get("notice").hidden, true);
  assert.equal(page.nodes.get("player-panel").hidden, true);
});

for (const job of [{ ...completed, outputs: { guitar: outputs.guitar } }, { ...completed, status: "processing" }]) {
  test(`hides the mix for a ${job.status} job without a usable bundle`, async (t) => {
    const page = await openRecording({ job });
    t.after(page.close);
    assert.equal(trackButtons(page, "Practice without guitar"), undefined);
    if (job.status === "completed") assert.ok(trackButtons(page, "guitar"));
  });
}

for (const [action, button] of [["preview", 0], ["download", 1]]) {
  test(`switching songs cancels an outstanding backing ${action}`, async (t) => {
    let finish;
    const page = await openRecording({ media: () => new Promise((resolve) => { finish = resolve; }) });
    t.after(page.close);
    const pending = trackButtons(page, "Practice without guitar")[button].click();
    const signal = page.calls.at(-1).signal;
    page.nodes.get("resume-id").value = "next";
    page.nodes.get("resume-form").dispatch("submit");
    await settle();
    assert.equal(signal.aborted, true);
    finish(ok(audio));
    await pending;
    assert.equal(page.nodes.get("job-id").textContent, "next");
    assert.equal(page.nodes.get("player-panel").hidden, true);
    assert.equal(page.downloads.length, 0);
    assert.equal(page.nodes.get("notice").hidden, true);
  });
}
