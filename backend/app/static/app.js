import { authenticate } from "./auth.js?v=workspace";
import { JobHistory } from "./history.js?v=workspace";
import { audioUploadBody, validateAudioFile } from "./uploads.js?v=audio-imports";
import { YouTubeImports, importFailure } from "./imports.js?v=youtube-imports";

const $ = (id) => document.getElementById(id);
const storage = {
  get(key) {
    try {
      return sessionStorage.getItem(`isojam.${key}`);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      sessionStorage.setItem(`isojam.${key}`, value);
    } catch {
      /* In-memory login still works. */
    }
  },
  remove(key) {
    try {
      sessionStorage.removeItem(`isojam.${key}`);
    } catch {
      /* Nothing persisted. */
    }
  },
};
const state = {
  token: storage.get("token"),
  email: storage.get("email"),
  savedJob: storage.get("job"),
  info: null,
  authMode: "login",
  authBusy: false,
  busy: false,
  epoch: 0,
  jobEpoch: 0,
  file: null,
  uploadId: null,
  key: null,
  source: "file",
  importViewEpoch: 0,
  accepted: false,
  job: null,
  jobName: null,
  timer: null,
  previewTrack: null,
  previewRequest: null,
  downloadRequest: null,
  downloadUrls: new Set(),
};
const stemOrder = [
  "vocals",
  "drums",
  "bass",
  "guitar",
  "piano",
  "other",
  "instrumental",
];
class CancelledOperation extends Error {}
const jobHistory = new JobHistory(jsonRequest, renderHistory);
const youtubeImports = new YouTubeImports(jsonRequest, renderImports, acceptImportedJob, storage);
const historyDateFormat = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function notice(message, error = false) {
  $("notice").textContent = message;
  $("notice").className = error ? "notice error" : "notice";
  $("notice").hidden = !message;
}
function report(error, epoch) {
  if (epoch === state.epoch && !(error instanceof CancelledOperation))
    notice(error.message, true);
}
function clearPreview() {
  state.previewRequest?.abort();
  state.previewRequest = null;
  $("player").pause();
  $("player").removeAttribute("src");
  $("player").load();
  if (state.previewTrack) URL.revokeObjectURL(state.previewTrack.url);
  state.previewTrack = null;
  $("player-panel").hidden = true;
}
function setDownloadBusy(busy) {
  for (const button of document.querySelectorAll(".download-button"))
    button.disabled = busy;
}
function clearRecordingAudio() {
  clearPreview();
  state.downloadRequest?.abort();
  state.downloadRequest = null;
  setDownloadBusy(false);
}
function clearJob() {
  clearTimeout(state.timer);
  state.jobEpoch += 1;
  state.job = null;
  state.jobName = null;
  state.uploadId = null;
  state.key = null;
  state.accepted = false;
  $("stems").replaceChildren();
  $("active-session").hidden = true;
  $("session-panel").hidden = true;
  $("session-title").textContent = "Recording";
  $("upload-title").textContent = "Separate a recording";
  $("upload-disclosure").open = true;
  $("job-details").open = false;
  $("job-status").hidden = true;
  clearRecordingAudio();
}
function clearSelectedFile() {
  state.file = null;
  $("audio-file").value = "";
  $("file-name").textContent = "Choose an audio file";
  $("file-detail").textContent = "WAV, MP3, M4A, AAC or FLAC";
}
function clearSession() {
  state.epoch += 1;
  state.token = null;
  state.email = null;
  state.savedJob = null;
  state.busy = false;
  state.authBusy = false;
  youtubeImports.connect(null);
  for (const key of ["token", "email", "job"]) storage.remove(key);
  for (const url of state.downloadUrls) URL.revokeObjectURL(url);
  state.downloadUrls.clear();
  clearJob();
  jobHistory.clear();
  clearSelectedFile();
  $("resume-id").value = "";
  $("job-id-lookup").open = false;
  $("signed-in").open = false;
  $("password").value = "";
  $("invitation-code").value = "";
  $("youtube-url").value = "";
  state.source = "file";
  state.authMode = "login";
  updateControls();
}
function updateControls() {
  const signedIn = Boolean(state.token);
  const canRegister = ["open", "invite"].includes(
    state.info?.registration_mode,
  );
  const registering = state.authMode === "register";
  const needsInvitation =
    registering && state.info?.registration_mode === "invite";
  const active =
    state.job && ["pending", "processing"].includes(state.job.status);
  const importing = youtubeImports.active;
  const canImport = state.info?.youtube_imports_enabled;
  const hasImports = youtubeImports.intent || youtubeImports.item || youtubeImports.items.length;
  $("source-tabs").hidden = !canImport && !hasImports;
  $("upload-form").hidden = state.source !== "file";
  $("youtube-panel").hidden = state.source !== "youtube";
  $("file-source").setAttribute("aria-pressed", String(state.source === "file"));
  $("youtube-source").setAttribute("aria-pressed", String(state.source === "youtube"));
  $("file-source").disabled = state.busy || importing;
  $("youtube-source").disabled = state.busy || importing;
  $("signed-in").hidden = !signedIn;
  $("signed-out").hidden = signedIn;
  $("account-panel").hidden = signedIn;
  $("account-email").textContent = state.email || "";
  $("login-tab").disabled = state.authBusy;
  $("register-tab").hidden = !canRegister;
  $("register-tab").disabled = state.authBusy || !canRegister;
  $("login-tab").classList.toggle("selected", !registering);
  $("register-tab").classList.toggle("selected", registering);
  $("login-tab").setAttribute("aria-pressed", String(!registering));
  $("register-tab").setAttribute("aria-pressed", String(registering));
  $("password").autocomplete = registering
    ? "new-password"
    : "current-password";
  $("password").minLength = registering ? 8 : 1;
  $("registration-note").textContent =
    {
      open: "Create an account or sign in to your existing account.",
      invite:
        "Have an invitation? Create an account with the email and code shared with you.",
      closed:
        "New account registration is closed. Existing accounts can still sign in.",
    }[state.info?.registration_mode] ||
    "Sign in below. Account creation is unavailable until the server settings load.";
  $("invitation-field").hidden = !needsInvitation;
  $("invitation-code").required = needsInvitation;
  $("invitation-code").disabled = !needsInvitation || state.authBusy;
  $("auth-submit").disabled = state.authBusy;
  $("auth-submit").textContent = state.authBusy
    ? "Please wait…"
    : state.authMode === "login"
      ? "Sign in"
      : "Create account";
  $("audio-file").disabled =
    !signedIn ||
    !state.info ||
    state.busy ||
    importing ||
    Boolean(active) ||
    state.info?.processing_mode === "disabled";
  $("separate").disabled =
    !signedIn ||
    !state.file ||
    !state.info ||
    state.info.processing_mode === "disabled" ||
    state.busy ||
    importing ||
    Boolean(active) ||
    state.accepted;
  $("separate").textContent = state.busy
    ? state.uploadId ? "Submitting…" : "Preparing audio…"
    : state.accepted
      ? "Submitted"
      : state.uploadId
        ? "Retry submission"
        : "Separate audio";
  const importUnavailable = !signedIn || !state.info || state.busy || Boolean(active) ||
    state.info.processing_mode === "disabled";
  $("youtube-url").disabled = importUnavailable || importing ||
    (!canImport && !youtubeImports.intent);
  $("youtube-submit").disabled = importUnavailable || youtubeImports.busy ||
    (!canImport && !youtubeImports.intent) || !$("youtube-url").value.trim() ||
    (importing && !youtubeImports.error) || youtubeImports.phase === "submitted";
  $("youtube-submit").textContent = youtubeImports.error
    ? youtubeImports.item?.status === "ready" ? "Retry separation" : "Retry import"
    : youtubeImports.phase === "failed" ? "Try import again"
      : youtubeImports.phase === "submitted" ? "Submitted"
      : youtubeImports.phase === "creating-job" ? "Submitting…"
        : importing ? "Preparing audio…" : "Separate audio";
  $("youtube-availability").hidden = Boolean(canImport);
  $("youtube-availability").textContent = "New YouTube imports are unavailable. Existing imports can still be opened.";
  $("youtube-recent").hidden = !signedIn;
  $("youtube-open-job").hidden = !youtubeImports.job || youtubeImports.job.id === state.job?.id;
  $("youtube-refresh").disabled = !signedIn || youtubeImports.loading;
  $("resume-submit").disabled = !signedIn || state.busy || youtubeImports.busy;
  $("history-refresh").hidden = !signedIn;
  $("history-refresh").disabled = jobHistory.loading;
  $("history-more").hidden = !signedIn || !jobHistory.nextCursor;
  $("history-more").disabled = jobHistory.loading;
  $("history-more").textContent = jobHistory.loading ? "Loading…" : "Load more";
  for (const button of document.querySelectorAll(".history-job")) {
    button.disabled = !signedIn || state.busy || youtubeImports.busy;
    if (button.dataset.jobId === state.job?.id)
      button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  }
  for (const button of document.querySelectorAll(".import-list button"))
    button.disabled = importUnavailable || youtubeImports.busy ||
      (!canImport && button.dataset.importStatus === "failed") ||
      (importing && button.dataset.importId !== youtubeImports.item?.id);
}

function renderImports() {
  const current = youtubeImports;
  if (current.intent && (current.active || !$("youtube-url").value))
    $("youtube-url").value = current.intent.url;
  $("youtube-progress").hidden = current.phase === "idle";
  $("youtube-progress").classList.toggle("error", Boolean(current.error) || current.phase === "failed");
  $("youtube-status").textContent = {
    submitting: "Requesting audio", pending: "Waiting to prepare audio",
    processing: "Downloading and preparing audio", ready: "Audio ready",
    "creating-job": "Queuing separation", submitted: "Audio prepared",
    rejected: "Import could not be accepted", failed: "Import failed",
  }[current.phase] || "";
  $("youtube-message").textContent = current.error || (current.phase === "failed"
    ? importFailure(current.item?.error_code)
    : {
      submitting: "Submitting your link. Retrying will check the same request.",
      pending: "Waiting for the audio importer. Separation follows once the audio is ready.",
      processing: "Downloading the audio, converting it to WAV and checking it before separation.",
      ready: "The audio is prepared. Retry separation when the processor is available.",
      "creating-job": "The audio is ready. Sending it for instrument separation.",
      submitted: "Follow separation progress in your recording. You can reopen it from Recent recordings.",
    }[current.phase] || "");
  $("youtube-indicator").hidden = !current.active || Boolean(current.error);
  $("youtube-reset").hidden = current.busy ||
    !["failed", "rejected", "submitted", "ready"].includes(current.phase);
  $("youtube-open-job").hidden = !current.job || current.job.id === state.job?.id;
  const focusedId = document.activeElement?.dataset.importId;
  const list = $("youtube-imports");
  list.replaceChildren();
  list.setAttribute("aria-busy", String(current.loading));
  for (const item of current.items) {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.importId = item.id;
    button.dataset.importStatus = item.status;
    const name = document.createElement("span");
    name.className = "import-name";
    name.textContent = item.filename || `YouTube · ${item.video_id}`;
    const status = document.createElement("span");
    status.className = "muted";
    status.textContent = { ready: "Continue", failed: "Retry import", pending: "Waiting", processing: "Preparing" }[item.status];
    button.append(name, status);
    button.addEventListener("click", () => beginImport(() => item.status === "failed"
      ? youtubeImports.start(`https://www.youtube.com/watch?v=${item.video_id}`)
      : youtubeImports.open(item)));
    row.append(button);
    list.append(row);
    if (item.id === focusedId) button.focus({ preventScroll: true });
  }
  $("youtube-list-message").textContent = current.listError || (current.loading
    ? "Loading imports…" : !current.items.length ? "No YouTube imports yet." : "");
  $("youtube-list-message").hidden = !$("youtube-list-message").textContent;
  updateControls();
}

function connectImports() {
  youtubeImports.connect(state.token ? state.email : null);
  if (youtubeImports.intent) state.source = "youtube";
  state.importViewEpoch = state.jobEpoch;
  youtubeImports.restore();
  updateControls();
}

function beginImport(operation) {
  if (!state.token || state.busy || youtubeImports.busy ||
      ["pending", "processing"].includes(state.job?.status)) return;
  state.source = "youtube";
  clearJob();
  clearSelectedFile();
  state.importViewEpoch = state.jobEpoch;
  notice("");
  operation();
}

function acceptImportedJob(job, item) {
  jobHistory.load();
  // Keep an explicitly selected history recording in view while import finishes.
  if (state.jobEpoch !== state.importViewEpoch) return;
  clearSelectedFile();
  state.accepted = true;
  state.uploadId = item.upload_id;
  state.jobEpoch += 1;
  showJob(job);
  state.jobName = item.filename;
  updateRecordingTitle();
  notice("");
  schedulePoll();
}

$("file-source").addEventListener("click", () => {
  if (!youtubeImports.active && !state.busy) { state.source = "file"; updateControls(); }
});
$("youtube-source").addEventListener("click", () => {
  if (!state.busy) { state.source = "youtube"; updateControls(); }
});
$("youtube-url").addEventListener("input", () => {
  if (youtubeImports.phase === "submitted") youtubeImports.reset();
  updateControls();
});
$("youtube-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!$("youtube-submit").disabled)
    beginImport(() => youtubeImports.start($("youtube-url").value));
});
$("youtube-reset").addEventListener("click", () => {
  youtubeImports.reset();
  if (youtubeImports.phase === "idle") { $("youtube-url").value = ""; updateControls(); }
});
$("youtube-open-job").addEventListener("click", () => {
  if (youtubeImports.job) openSession(youtubeImports.job.id);
});
$("youtube-refresh").addEventListener("click", () => youtubeImports.refresh());

function renderHistory() {
  const focusedId = document.activeElement?.dataset.jobId;
  const list = $("job-history");
  list.replaceChildren();
  list.setAttribute("aria-busy", String(jobHistory.loading));
  for (const item of jobHistory.items) {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "history-job";
    button.dataset.jobId = item.id;
    const filename = document.createElement("span");
    filename.className = "history-filename";
    filename.textContent = item.filename;
    const date = document.createElement("time");
    date.dateTime = item.created_at;
    date.textContent = historyDateFormat.format(new Date(item.created_at));
    const status = document.createElement("span");
    status.className = `status-badge ${item.status}`;
    status.textContent = item.status;
    button.append(filename, date, status);
    button.addEventListener("click", () => {
      if (!state.busy) openSession(item.id);
    });
    row.append(button);
    list.append(row);
    if (item.id === focusedId) button.focus({ preventScroll: true });
  }
  const message = $("history-message");
  message.textContent = !state.token
    ? "Sign in to see your recordings."
    : jobHistory.error
      ? `Could not load recordings. ${jobHistory.error}`
      : jobHistory.loading
        ? "Loading recordings…"
        : jobHistory.loaded && !jobHistory.items.length
          ? "No recordings yet. Submit a recording to get started."
          : "";
  message.hidden = !message.textContent;
  message.classList.toggle("error", Boolean(jobHistory.error));
  updateRecordingTitle();
  updateControls();
}

function updateRecordingTitle() {
  if (!state.job) return;
  const item = jobHistory.items.find((item) => item.id === state.job.id);
  if (item) state.jobName = item.filename;
  else if (state.uploadId === state.job.upload_id && state.file)
    state.jobName = state.file.name;
  $("session-title").textContent = state.jobName || "Recording";
}

$("history-refresh").addEventListener("click", () => {
  if (state.token) jobHistory.load();
});
$("history-more").addEventListener("click", () => {
  if (state.token) jobHistory.load({ more: true });
});

async function jsonRequest(path, { method = "GET", body, auth = true, headers: customHeaders = {} } = {}) {
  const token = state.token;
  const epoch = state.epoch;
  const headers = { ...customHeaders };
  if (auth && token) headers.Authorization = `Bearer ${token}`;
  if (body && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, { method, body, headers, cache: "no-store" });
  } catch {
    throw new Error(
      "Could not reach the server. Check your connection and try again.",
    );
  }
  const data = await response.json().catch(() => ({}));
  if (auth && (epoch !== state.epoch || token !== state.token))
    throw new CancelledOperation();
  if (!response.ok) {
    if (auth && response.status === 401 && token === state.token) {
      clearSession();
      notice(
        "Your sign-in expired. Sign in again to access your recordings.",
        true,
      );
      throw new CancelledOperation();
    }
    const detail = Array.isArray(data.detail)
      ? data.detail.map((item) => item.msg).join(". ")
      : data.detail;
    const error = new Error(
      typeof detail === "string"
        ? detail
        : `Request failed (${response.status}).`,
    );
    error.status = response.status;
    throw error;
  }
  return data;
}
function setAuthMode(mode) {
  if (
    state.authBusy ||
    (mode === "register" &&
      !["open", "invite"].includes(state.info?.registration_mode))
  )
    return;
  state.authMode = mode;
  if (mode === "login") $("invitation-code").value = "";
  updateControls();
}
$("login-tab").addEventListener("click", () => setAuthMode("login"));
$("register-tab").addEventListener("click", () => setAuthMode("register"));
$("auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.authBusy) return;
  const registering = state.authMode === "register";
  if (
    registering &&
    !["open", "invite"].includes(state.info?.registration_mode)
  )
    return;
  const epoch = state.epoch;
  state.authBusy = true;
  updateControls();
  notice("");
  const credentials = {
    email: $("email").value.trim(),
    password: $("password").value,
  };
  try {
    const result = await authenticate(
      jsonRequest,
      {
        ...credentials,
        invitationCode:
          registering && state.info.registration_mode === "invite"
            ? $("invitation-code").value
            : undefined,
      },
      {
        register: registering,
        onRegistered() {
          if (epoch !== state.epoch) return;
          $("invitation-code").value = "";
          state.authMode = "login";
          updateControls();
        },
      },
    );
    if (epoch !== state.epoch) return;
    state.token = result.access_token;
    state.email = credentials.email.toLowerCase();
    storage.set("token", state.token);
    storage.set("email", state.email);
    $("password").value = "";
    notice("");
    jobHistory.load();
    connectImports();
  } catch (error) {
    report(error, epoch);
  } finally {
    if (epoch === state.epoch) {
      state.authBusy = false;
      updateControls();
    }
  }
});
$("logout").addEventListener("click", () => {
  clearSession();
  notice("Signed out. Accepted work continues in the background.");
});
$("audio-file").addEventListener("change", () => {
  if (youtubeImports.active) return;
  clearJob();
  state.savedJob = null;
  storage.remove("job");
  const file = $("audio-file").files[0];
  state.file = null;
  notice("");
  $("file-name").textContent = file?.name || "Choose an audio file";
  $("file-detail").textContent = file
    ? `${(file.size / 1024 / 1024).toFixed(1)} MiB`
    : "WAV, MP3, M4A, AAC or FLAC";
  if (file) {
    try {
      validateAudioFile(file, state.info);
      state.file = file;
      state.key = crypto.randomUUID();
    } catch (error) {
      notice(error.message, true);
    }
  }
  updateControls();
});
$("upload-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (
    !state.file ||
    !state.token ||
    !state.info ||
    state.info.processing_mode === "disabled" ||
    state.busy ||
    youtubeImports.active ||
    state.accepted ||
    ["pending", "processing"].includes(state.job?.status)
  )
    return;
  const epoch = state.epoch;
  state.busy = true;
  updateControls();
  notice("");
  try {
    if (!state.uploadId) {
      const body = audioUploadBody(state.file, state.info);
      const upload = await jsonRequest("/uploads", { method: "POST", body });
      if (epoch !== state.epoch) return;
      state.uploadId = upload.id;
      updateControls();
    }
    // Preserve this key after an ambiguous response; retry retrieves the original job.
    const response = await fetch("/jobs", {
      method: "POST",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${state.token}`,
        "Idempotency-Key": state.key,
      },
      body: JSON.stringify({ upload_id: state.uploadId }),
    });
    const data = await response.json().catch(() => null);
    if (epoch !== state.epoch) return;
    if (response.status === 401) {
      clearSession();
      notice("Your sign-in expired. Sign in again to continue.", true);
      return;
    }
    if (!response.ok)
      throw new Error(
        typeof data?.detail === "string"
          ? data.detail
          : `Submission failed (${response.status}).`,
      );
    if (
      !data ||
      typeof data.id !== "string" ||
      !["pending", "processing", "completed", "failed"].includes(data.status) ||
      !data.outputs ||
      typeof data.outputs !== "object"
    )
      throw new Error(
        "The submission response was incomplete. Retry submission to retrieve the same job.",
      );
    state.accepted = true;
    state.jobEpoch += 1;
    showJob(data);
    notice("");
    jobHistory.load();
    schedulePoll();
  } catch (error) {
    if (error instanceof TypeError)
      error = new Error(
        "The submission response was lost. Retry submission to retrieve the same job.",
      );
    report(error, epoch);
  } finally {
    if (epoch === state.epoch) {
      state.busy = false;
      updateControls();
    }
  }
});
function showJob(job) {
  if (state.job?.id !== job.id) {
    clearRecordingAudio();
    state.jobName = null;
    $("upload-disclosure").open = false;
    $("job-details").open = false;
  }
  state.job = job;
  updateRecordingTitle();
  state.savedJob = job.id;
  storage.set("job", job.id);
  $("resume-id").value = job.id;
  $("job-id").textContent = job.id;
  $("session-panel").hidden = false;
  $("upload-title").textContent = "Separate another recording";
  $("active-session").hidden = false;
  $("job-status").hidden = false;
  $("job-status").textContent = job.status;
  $("job-status").className = `status-badge ${job.status}`;
  const active = ["pending", "processing"].includes(job.status);
  $("processing-indicator").hidden = !active;
  $("job-message").textContent =
    {
      pending: "Queued. Processing will start when the processor is available.",
      processing:
        "Separating tracks. You can return to this recording from the sidebar.",
      completed: "Tracks ready. Preview a track or download its WAV file.",
      failed:
        "Separation failed. You can submit the recording again. The job ID is available under Details.",
    }[job.status] || "Checking recording status…";
  if (job.status === "completed") renderTracks(job);
  else {
    $("stems").replaceChildren();
    clearRecordingAudio();
  }
  jobHistory.updateJob(job);
  updateControls();
}
function schedulePoll() {
  clearTimeout(state.timer);
  if (!state.job || !["pending", "processing"].includes(state.job.status))
    return;
  const epoch = state.epoch,
    jobEpoch = state.jobEpoch;
  state.timer = setTimeout(() => pollJob(epoch, jobEpoch), 1500);
}
async function pollJob(epoch = state.epoch, jobEpoch = state.jobEpoch) {
  clearTimeout(state.timer);
  if (!state.job || !state.token) return;
  const id = state.job.id;
  try {
    const job = await jsonRequest(`/jobs/${encodeURIComponent(id)}`);
    if (epoch !== state.epoch || jobEpoch !== state.jobEpoch) return;
    showJob(job);
    schedulePoll();
  } catch (error) {
    report(error, epoch);
  }
}
$("refresh-job").addEventListener("click", () => pollJob());
async function openSession(id) {
  if (!state.token) {
    notice("Sign in to open a recording.", true);
    return;
  }
  const epoch = state.epoch;
  const jobEpoch = ++state.jobEpoch;
  clearTimeout(state.timer);
  clearRecordingAudio();
  state.busy = true;
  updateControls();
  try {
    const job = await jsonRequest(`/jobs/${encodeURIComponent(id)}`);
    if (epoch !== state.epoch || jobEpoch !== state.jobEpoch) return;
    showJob(job);
    notice("");
    schedulePoll();
  } catch (error) {
    report(error, epoch);
  } finally {
    if (epoch === state.epoch) {
      state.busy = false;
      updateControls();
    }
  }
}
$("resume-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!state.busy) openSession($("resume-id").value.trim());
});
$("copy-job").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(state.job.id);
    notice("Job ID copied.");
  } catch {
    notice("Select the job ID under Details and copy it manually.");
  }
});
async function audioBlob(path, epoch, signal) {
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || !url.pathname.startsWith("/jobs/"))
    throw new Error("The audio URL is invalid.");
  const token = state.token;
  if (!token) throw new CancelledOperation();
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal,
  });
  if (signal.aborted || epoch !== state.epoch) throw new CancelledOperation();
  if (response.status === 401) {
    clearSession();
    notice("Your sign-in expired. Sign in again to listen or download.", true);
    throw new CancelledOperation();
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(typeof data?.detail === "string"
      ? data.detail : `Audio is unavailable (${response.status}). Try again.`);
  }
  const blob = await response.blob();
  if (signal.aborted || epoch !== state.epoch) throw new CancelledOperation();
  return blob;
}
function renderTracks(job) {
  $("stems").replaceChildren();
  const tracks = Object.entries(job.outputs)
    .sort(([a], [b]) => stemOrder.indexOf(a) - stemOrder.indexOf(b))
    .map(([stem, path]) => ({
      name: stem, path, filename: `${stem.replace(/[^a-z0-9_-]/gi, "")}-${job.id}.wav`,
    }));
  if (["vocals", "drums", "bass", "piano", "other"].every((stem) => job.outputs[stem])) {
    tracks.unshift({
      name: "Practice without guitar",
      path: `/jobs/${encodeURIComponent(job.id)}/backing-tracks/without-guitar`,
      filename: `${job.id}-without-guitar.wav`,
      backing: true,
    });
  }
  for (const track of tracks) {
    const row = document.createElement("div");
    row.className = track.backing ? "stem-row backing-track" : "stem-row";
    const label = document.createElement("div");
    const name = document.createElement("span");
    name.className = "stem-name";
    name.textContent = track.name;
    label.append(name);
    const actions = document.createElement("div");
    actions.className = "stem-actions";
    const preview = document.createElement("button");
    preview.type = "button";
    preview.className = "button secondary";
    preview.textContent = "Preview";
    preview.setAttribute("aria-label", `Preview ${track.name}`);
    preview.addEventListener("click", async () => {
      const epoch = state.epoch;
      clearPreview();
      const request = new AbortController();
      state.previewRequest = request;
      notice("");
      preview.disabled = true;
      preview.textContent = track.backing ? "Preparing…" : "Loading…";
      try {
        const blob = await audioBlob(track.path, epoch, request.signal);
        if (request.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        state.previewTrack = { path: track.path, blob, url };
        $("player").src = url;
        $("playing-stem").textContent = track.name;
        $("player-panel").hidden = false;
        await $("player")
          .play()
          .catch(() => {});
      } catch (error) {
        if (!request.signal.aborted) report(error, epoch);
      } finally {
        if (state.previewRequest === request) state.previewRequest = null;
        preview.disabled = false;
        preview.textContent = "Preview";
      }
    });
    const download = document.createElement("button");
    download.type = "button";
    download.className = "button secondary download-button";
    download.textContent = "Download";
    download.setAttribute("aria-label", `Download ${track.name}`);
    download.disabled = Boolean(state.downloadRequest);
    download.addEventListener("click", async () => {
      if (state.downloadRequest) return;
      const epoch = state.epoch;
      const request = new AbortController();
      state.downloadRequest = request;
      setDownloadBusy(true);
      download.textContent = "Preparing…";
      notice("");
      try {
        const blob = state.previewTrack?.path === track.path
          ? state.previewTrack.blob
          : await audioBlob(track.path, epoch, request.signal);
        if (request.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        state.downloadUrls.add(url);
        const link = document.createElement("a");
        link.href = url;
        link.download = track.filename;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => {
          URL.revokeObjectURL(url);
          state.downloadUrls.delete(url);
        }, 10000);
      } catch (error) {
        if (!request.signal.aborted) report(error, epoch);
      } finally {
        download.textContent = "Download";
        if (state.downloadRequest === request) {
          state.downloadRequest = null;
          setDownloadBusy(false);
        }
      }
    });
    actions.append(preview, download);
    row.append(label, actions);
    $("stems").append(row);
  }
}
async function initialize() {
  updateControls();
  if (state.token) jobHistory.load();
  try {
    state.info = await jsonRequest("/ui-info", { auth: false });
    const mode = state.info.processing_mode;
    $("service-status").textContent = {
      local: "Separation ready",
      queued: "Separation available",
      disabled: "Playback only",
    }[mode];
    $("mode-note").textContent = {
      local: "Separate a recording into individual instrument tracks.",
      queued:
        "Separate a recording into instrument tracks. Queued separation continues if you leave this page.",
      disabled:
        "New separation is unavailable. Sign in to preview or download your saved tracks.",
    }[mode];
    $("audio-file").accept = Object.keys(state.info.audio_upload_types).join(",");
    $("upload-limits").textContent =
      `Up to ${Math.floor(state.info.max_upload_bytes / 1024 / 1024)} MiB · ${Math.floor(state.info.max_audio_duration_seconds / 60)} min · mono or stereo`;
    $("youtube-limits").textContent = $("upload-limits").textContent;
    updateControls();
    if (state.token && state.savedJob) await openSession(state.savedJob);
    connectImports();
  } catch (error) {
    $("service-status").textContent = "Service unavailable";
    notice(error.message, true);
  }
}
window.addEventListener("pagehide", () => {
  $("invitation-code").value = "";
  clearTimeout(state.timer);
  youtubeImports.pause();
  clearRecordingAudio();
  for (const url of state.downloadUrls) URL.revokeObjectURL(url);
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) { schedulePoll(); youtubeImports.restore(); }
});
initialize();
