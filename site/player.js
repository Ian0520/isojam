const audio = document.querySelector("#audio");
const comparison = document.querySelector("#comparison");
const trackButtons = [...comparison.querySelectorAll("[data-src]")];
const play = document.querySelector("#play");
const seek = document.querySelector("#seek");
const time = document.querySelector("#time");
const waveform = document.querySelector("#waveform");
const errorMessage = document.querySelector("#playback-error");
const duration = Number(seek.max);

let selectedTrack = trackButtons[0];
let playing = false;
let playbackRequest = 0;
let pendingPosition = null;

function showWaveform() {
  const bars = selectedTrack.dataset.waveform.split(",").map((level) => {
    const bar = document.createElement("span");
    bar.style.height = `${Math.min(100, Math.max(6, Number(level) * 3))}%`;
    return bar;
  });
  waveform.replaceChildren(...bars);
}

function renderPlayer() {
  const position = Math.min(duration, pendingPosition ?? audio.currentTime);
  const seconds = Math.floor(position);
  seek.value = position;
  seek.setAttribute("aria-valuetext", `${seconds} seconds of ${duration}`);
  time.textContent = `0:${String(seconds).padStart(2, "0")} / 0:${duration}`;
  play.firstElementChild.textContent = playing ? "❚❚" : "▶";
  play.setAttribute("aria-label", playing ? "Pause" : "Play");
  const marker = position / duration * waveform.children.length;
  for (const [index, bar] of [...waveform.children].entries())
    bar.classList.toggle("played", index + 1 <= marker);
}

function reportFailure() {
  playing = false;
  errorMessage.textContent = "Audio could not play. Select another version or try again.";
  errorMessage.hidden = false;
  renderPlayer();
}

async function startPlayback() {
  const request = ++playbackRequest;
  errorMessage.hidden = true;
  playing = true;
  renderPlayer();
  try {
    await audio.play();
  } catch {
    if (request === playbackRequest) reportFailure();
  }
}

function scrub(position) {
  if (audio.readyState === HTMLMediaElement.HAVE_NOTHING) pendingPosition = position;
  audio.currentTime = position;
  renderPlayer();
}

play.addEventListener("click", () => {
  if (playing) {
    playbackRequest += 1;
    audio.pause();
    playing = false;
    renderPlayer();
  } else {
    if (audio.ended) scrub(0);
    if (audio.error) {
      pendingPosition ??= audio.currentTime;
      audio.load();
      scrub(pendingPosition);
    }
    startPlayback();
  }
});

seek.addEventListener("input", () => scrub(Number(seek.value)));

for (const track of trackButtons) {
  track.addEventListener("click", () => {
    if (track === selectedTrack) return;
    const position = audio.ended ? 0 : pendingPosition ?? audio.currentTime;
    playbackRequest += 1;
    selectedTrack.setAttribute("aria-pressed", "false");
    track.setAttribute("aria-pressed", "true");
    selectedTrack = track;
    errorMessage.hidden = true;
    pendingPosition = position;
    audio.src = track.dataset.src;
    scrub(position);
    showWaveform();
    renderPlayer();
    if (playing) startPlayback();
  });
}

audio.addEventListener("loadedmetadata", () => {
  if (pendingPosition !== null) {
    audio.currentTime = Math.min(pendingPosition, duration);
    pendingPosition = null;
  }
  renderPlayer();
});
audio.addEventListener("timeupdate", renderPlayer);
audio.addEventListener("ended", () => {
  playing = false;
  renderPlayer();
});
audio.addEventListener("error", reportFailure);

showWaveform();
renderPlayer();
audio.hidden = true;
comparison.hidden = false;
