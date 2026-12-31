const $ = (id) => document.getElementById(id);
const video = $('video');
const audio = $('audio');

const TABS = [
  ['review', 'To review', (reel) => !['approved', 'rejected'].includes(reel.status)],
  ['approved', 'Approved', (reel) => reel.status === 'approved' && !allPosted(reel)],
  ['posted', 'Posted', (reel) => reel.status === 'approved' && allPosted(reel)],
  ['rejected', 'Rejected', (reel) => reel.status === 'rejected'],
];
const PLATFORMS = [['tiktok', 'TikTok'], ['youtube', 'YouTube Shorts'], ['instagram', 'Instagram Reels']];
const STATUS_LABEL = {
  pending: 'Ranking', queued: 'Waiting to render', rendering: 'Rendering', ready: 'To review',
  approved: 'Approved', rejected: 'Rejected', failed: 'Failed',
};

let data = null;
let tab = 'review';
let selectedId = null;
let shown = null; // signature of what the editor currently shows
let draft = null; // music choice being previewed for the selected reel
let draftDirty = false; // true once you change it, until saved
let lastJson = '';

function allPosted(reel) {
  return PLATFORMS.every(([key]) => reel.posted[key]);
}

async function api(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json', 'x-studio': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? response.statusText);
  return result;
}

const visible = () => (data?.reels ?? []).filter(TABS.find(([key]) => key === tab)[2]);
const selected = () => data?.reels.find((reel) => reel.id === selectedId) ?? null;

function fmt(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function ago(ms) {
  const minutes = Math.round((Date.now() - ms) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

async function refresh() {
  try {
    const next = await api('/api/state');
    const json = JSON.stringify(next);
    if (json === lastJson) return;
    lastJson = json;
    data = next;
    render();
  } catch (error) {
    $('status').innerHTML = `<span class="error">Studio server unreachable: ${error.message}</span>`;
  }
}

function render() {
  renderStatus();
  renderTabs();
  const list = visible();
  if (!selectedId || !data.reels.some((reel) => reel.id === selectedId)) selectedId = list[0]?.id ?? null;
  renderList(list);
  renderDetail();
}

function renderStatus() {
  const { sync, worker, waiting, gemini, tracks, paths } = data;
  const parts = [];
  if (!sync.configured) parts.push(`<span>Sync off: set REELS_TOKEN in studio/.env</span>`);
  else if (sync.running) parts.push(`<span>Syncing ${sync.url}…</span>`);
  else if (sync.error) parts.push(`<span class="error">Sync failed: ${escape(sync.error)}</span>`);
  else if (sync.at) parts.push(`<span>Synced ${ago(sync.at)} from ${escape(sync.url)} (${sync.added} new)</span>`);
  parts.push(worker
    ? `<span>Working: ${worker.type} “${escape(worker.prompt)}” ${worker.type === 'render' ? Math.round(worker.progress * 100) + '%' : ''}</span>`
    : `<span>Idle</span>`);
  if (waiting) parts.push(`<span>${waiting} waiting</span>`);
  parts.push(`<span>Ranking: ${gemini ? 'Gemini' : 'heuristic'}</span>`);
  parts.push(`<span title="${escape(paths.music)}">${tracks.length} music track${tracks.length === 1 ? '' : 's'}</span>`);
  $('status').innerHTML = parts.join('');
  $('sync').disabled = !sync.configured || sync.running;
  const missing = data.reels.some((reel) => reel.music.mixedAt && !reel.music.track && !reel.music.chosen);
  $('fill-music').hidden = !(tracks.length && missing);
}

function renderTabs() {
  $('tabs').innerHTML = TABS.map(([key, label, test]) => {
    const count = data.reels.filter(test).length;
    return `<button type="button" data-tab="${key}" aria-pressed="${key === tab}">${label} (${count})</button>`;
  }).join('');
}

function renderList(list) {
  $('list').innerHTML = list.map((reel) => {
    const thumb = reel.cover ? `<img src="${reel.cover}" alt="" loading="lazy">` : '<span class="thumb"></span>';
    const flags = [STATUS_LABEL[reel.status]];
    if (reel.music.mixedAt && !reel.music.track) flags.push('no music');
    if (reel.rank?.flag) flags.push('⚑ flagged');
    return `<li><button type="button" data-id="${reel.id}" aria-current="${reel.id === selectedId}">
      ${thumb}
      <span><strong>${escape(reel.prompt)}</strong><small>${escape(reel.names.join(' vs '))}</small><small>${flags.join(' · ')} · ${ago(reel.createdAt)}</small></span>
      <span class="score" title="Review rank">${reel.rank ? reel.rank.score : '…'}</span>
    </button></li>`;
  }).join('') || `<li class="hint" style="padding:12px">Nothing here.</li>`;
}

function escape(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function renderDetail() {
  const reel = selected();
  $('empty').hidden = Boolean(reel);
  $('editor').hidden = !reel;
  if (!reel) {
    stopPreview();
    shown = null;
    $('empty-copy').textContent = data.reels.length
      ? 'Nothing in this tab.'
      : data.sync.configured
        ? 'Rounds appear here after they are played on the game server. Sync pulls new ones.'
        : 'Set DRAWOFF_URL and REELS_TOKEN in studio/.env to pull real rounds, or try a sample round.';
    $('sample').hidden = data.reels.length > 0;
    return;
  }

  const selectionChanged = shown?.id !== reel.id;
  if (selectionChanged || !draftDirty) {
    draftDirty = false;
    draft = { track: reel.music.track, offset: reel.music.offset, volume: reel.music.volume };
  }
  if (selectionChanged) {
    $('hook').value = reel.render.hook;
    $('names').checked = reel.render.showNames;
    $('caption').value = reel.rank?.caption ?? '';
  }

  // Media only reloads when the reel or its files change, so polling never
  // interrupts playback.
  const mediaKey = `${reel.id}|${reel.silent}|${reel.cover}`;
  if (selectionChanged || shown?.mediaKey !== mediaKey) {
    stopPreview();
    if (reel.silent) {
      video.src = reel.silent;
      video.hidden = false;
      $('cover').hidden = true;
    } else {
      video.removeAttribute('src');
      video.load();
      video.hidden = true;
      $('cover').hidden = !reel.cover;
      if (reel.cover) $('cover').src = reel.cover;
    }
  }
  const wanted = draft.track ? `/music/${encodeURIComponent(draft.track)}` : '';
  if (selectionChanged || !audio.src.endsWith(wanted) || (!wanted && audio.src)) loadTrack();
  shown = { id: reel.id, mediaKey };

  let note = '';
  if (reel.status === 'failed') note = `Failed: ${reel.error ?? 'unknown error'}`;
  else if (!reel.silent) note = data.worker?.id === reel.id && data.worker.type === 'render'
    ? `Rendering ${Math.round(data.worker.progress * 100)}%`
    : STATUS_LABEL[reel.status] + '…';
  $('frame-note').textContent = note;
  $('play').disabled = !reel.silent;

  $('prompt').textContent = reel.prompt;
  const badge = $('state-badge');
  badge.textContent = STATUS_LABEL[reel.status];
  badge.className = `badge ${reel.status}`;
  renderMeta(reel);
  renderRank(reel);
  renderMusic(reel);
  $('use-hook').hidden = !reel.rank?.hook || reel.rank.hook === $('hook').value;
  $('rerender').disabled = reel.status === 'rendering' || reel.status === 'pending';

  const rendered = Boolean(reel.render.renderedAt);
  $('approve').disabled = !rendered || reel.status === 'approved';
  $('reject').disabled = !rendered || reel.status === 'rejected';
  $('unreview').hidden = !['approved', 'rejected'].includes(reel.status);
  $('export-note').innerHTML = reel.exported
    ? `Saved as <code>studio/out/${escape(reel.exported)}</code>`
    : 'Approving copies the final video into studio/out/.';
  $('download').hidden = !reel.final;
  if (reel.final) $('download').href = `${reel.final}&download`;
  $('reveal').disabled = !reel.final;
  $('posted').innerHTML = PLATFORMS.map(([key, label]) => `<label class="check"><input type="checkbox" data-platform="${key}" ${reel.posted[key] ? 'checked' : ''} ${reel.status === 'approved' ? '' : 'disabled'}> ${label}</label>`).join('');
}

function renderMeta(reel) {
  $('meta').textContent = `${reel.names[0]} (top) vs ${reel.names[1]} (bottom) · played ${ago(reel.createdAt)}${reel.render.duration ? ` · ${reel.render.duration.toFixed(1)}s` : ''}`;
}

function renderRank(reel) {
  const rank = reel.rank;
  $('rank').innerHTML = rank
    ? `<strong>Rank ${rank.score}/100</strong> (${rank.source}) · ${escape(rank.reason)}${rank.flag ? ' <span class="flag">⚑ Gemini flagged this for a closer look.</span>' : ''}`
    : 'Not ranked yet.';
}

function sameMusic(reel) {
  return draft.track === reel.music.track
    && Math.abs(draft.offset - reel.music.offset) < 0.01
    && Math.abs(draft.volume - reel.music.volume) < 0.01;
}

function renderMusic(reel) {
  const tracks = data.tracks;
  const options = [`<option value="">No music</option>`]
    .concat(tracks.map((track) => `<option value="${escape(track)}">${escape(track)}</option>`));
  if (draft.track && !tracks.includes(draft.track)) options.push(`<option value="${escape(draft.track)}">${escape(draft.track)} (missing)</option>`);
  const html = options.join('');
  if ($('track').dataset.html !== html) {
    $('track').innerHTML = html;
    $('track').dataset.html = html;
  }
  $('track').value = draft.track ?? '';
  $('offset').value = draft.offset;
  $('offset-out').textContent = `${Number(draft.offset).toFixed(1)}s`;
  $('volume').value = draft.volume;
  $('offset').disabled = $('volume').disabled = !draft.track;

  $('music-hint').innerHTML = tracks.length
    ? 'Pick a track and press Play to preview it with the video. Nothing changes until you save.'
    : `No tracks yet. Drop .mp3, .m4a, or .wav files into <code>${escape(data.paths.music)}</code>, then pick one here. Reels made meanwhile have no music.`;

  const working = data.worker?.id === reel.id && ['mix', 'render'].includes(data.worker.type);
  let message;
  if (working) message = 'Working on the video…';
  else if (!sameMusic(reel)) message = '<span class="unsaved">Preview only: save to put it in the video.</span>';
  else if (!reel.music.mixedAt) message = 'Music is added after rendering.';
  else if (!reel.music.track) message = 'The final video has no music.';
  else message = reel.music.chosen ? 'In the final video.' : 'Picked automatically. It is in the final video.';
  $('music-state').innerHTML = message;
  $('save-music').disabled = working || sameMusic(reel);
}

// --- Preview: the silent video plays with the chosen track in sync. --------

function loadTrack() {
  audio.pause();
  if (!draft?.track) {
    audio.removeAttribute('src');
    audio.load();
    return;
  }
  audio.src = `/music/${encodeURIComponent(draft.track)}`;
  audio.loop = true;
}

audio.addEventListener('loadedmetadata', () => {
  if (Number.isFinite(audio.duration)) $('offset').max = Math.max(0, Math.floor(audio.duration - 1));
  syncAudio(true);
});

function audioTarget() {
  const at = draft.offset + video.currentTime;
  return Number.isFinite(audio.duration) && audio.duration > 0 ? at % audio.duration : at;
}

function syncAudio(force) {
  if (!draft?.track || !audio.src) return;
  const target = audioTarget();
  if (force || Math.abs(audio.currentTime - target) > 0.15) audio.currentTime = target;
  // Same fades as the final mix.
  const d = video.duration || 0;
  const fadeIn = Math.min(1, video.currentTime / 0.3);
  const fadeOut = d ? Math.min(1, Math.max(0, (d - video.currentTime) / 1.5)) : 1;
  audio.volume = Math.max(0, Math.min(1, draft.volume * fadeIn * fadeOut));
  if (!video.paused && audio.paused) audio.play().catch(() => {});
}

let frame = 0;
function tick() {
  syncAudio(false);
  $('time').textContent = `${fmt(video.currentTime)} / ${fmt(video.duration)}`;
  if (!video.paused) frame = requestAnimationFrame(tick);
}

video.addEventListener('play', () => {
  $('play').textContent = 'Pause';
  syncAudio(true);
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(tick);
});
video.addEventListener('pause', () => {
  $('play').textContent = 'Play';
  audio.pause();
});
video.addEventListener('seeked', () => syncAudio(true));
video.addEventListener('loadedmetadata', () => tick());

function stopPreview() {
  video.pause();
  audio.pause();
}

function togglePlay() {
  if (!video.src) return;
  if (video.paused) video.play().catch(() => {});
  else video.pause();
}

// --- Actions ---------------------------------------------------------------

async function act(path, body = {}) {
  try {
    await api(path, body);
  } catch (error) {
    alert(error.message);
  }
  lastJson = '';
  await refresh();
}

function move(step) {
  const list = visible();
  const index = list.findIndex((reel) => reel.id === selectedId);
  const next = list[Math.min(list.length - 1, Math.max(0, index + step))];
  if (next) select(next.id);
}

function select(id) {
  selectedId = id;
  render();
  document.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
}

async function review(status) {
  const reel = selected();
  if (!reel || !reel.render.renderedAt) return;
  const list = visible();
  const index = list.findIndex((item) => item.id === reel.id);
  const after = list[index + 1] ?? list[index - 1];
  await act(`/api/reels/${reel.id}/status`, { status });
  if (!visible().some((item) => item.id === reel.id) && after) select(after.id);
}

$('tabs').addEventListener('click', (event) => {
  const key = event.target.closest('[data-tab]')?.dataset.tab;
  if (!key) return;
  tab = key;
  selectedId = null;
  render();
});
$('list').addEventListener('click', (event) => {
  const id = event.target.closest('[data-id]')?.dataset.id;
  if (id) select(id);
});
$('sync').addEventListener('click', () => act('/api/sync'));
$('sample').addEventListener('click', () => act('/api/sample'));
$('fill-music').addEventListener('click', () => act('/api/music/fill'));
$('play').addEventListener('click', togglePlay);

$('track').addEventListener('change', () => {
  draftDirty = true;
  draft.track = $('track').value || null;
  draft.offset = 0;
  loadTrack();
  renderMusic(selected());
  if (draft.track && video.paused && video.src) {
    video.currentTime = 0;
    video.play().catch(() => {});
  }
});
$('offset').addEventListener('input', () => {
  draftDirty = true;
  draft.offset = Number($('offset').value);
  syncAudio(true);
  renderMusic(selected());
});
$('volume').addEventListener('input', () => {
  draftDirty = true;
  draft.volume = Number($('volume').value);
  syncAudio(false);
  renderMusic(selected());
});
$('save-music').addEventListener('click', async () => {
  await act(`/api/reels/${selectedId}/music`, draft);
  draftDirty = false;
});

$('use-hook').addEventListener('click', () => {
  $('hook').value = selected()?.rank?.hook ?? '';
  $('use-hook').hidden = true;
});
$('rerender').addEventListener('click', () => act(`/api/reels/${selectedId}/render`, { hook: $('hook').value, showNames: $('names').checked }));
$('approve').addEventListener('click', () => review('approved'));
$('reject').addEventListener('click', () => review('rejected'));
$('unreview').addEventListener('click', () => act(`/api/reels/${selectedId}/status`, { status: 'ready' }));
$('copy-caption').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('caption').value);
  $('copy-caption').textContent = 'Copied';
  setTimeout(() => { $('copy-caption').textContent = 'Copy caption'; }, 1200);
});
$('reveal').addEventListener('click', () => act(`/api/reels/${selectedId}/reveal`));
$('posted').addEventListener('change', (event) => {
  const platform = event.target.dataset.platform;
  if (platform) act(`/api/reels/${selectedId}/posted`, { platform, posted: event.target.checked });
});

document.addEventListener('keydown', (event) => {
  if (event.target.closest('input, textarea, select') || event.metaKey || event.ctrlKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === 'arrowdown' || key === 'j') move(1);
  else if (key === 'arrowup' || key === 'k') move(-1);
  else if (key === 'a') review('approved');
  else if (key === 'x') review('rejected');
  else if (key === ' ') togglePlay();
  else return;
  event.preventDefault();
});

await refresh();
setInterval(refresh, 1500);
