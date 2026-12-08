const $ = (id) => document.getElementById(id);
const audio = $('audio');
const video = $('picture');
const canvas = $('wave');
const labels = {clip: 'Playback', dialogue: 'Dialogue', action: 'Loud event'};
const trackButtons = [...document.querySelectorAll('[data-track]')];
const tuning = [
  ['max_boost_db', 'Dialogue boost', 0, 9, .5, 5],
  ['max_cut_db', 'Maximum loud cut', 0, 20, .5, 14],
  ['loud_threshold_dbfs', 'Loud threshold', -32, -12, .5, -22],
];
let mode = 'file';
let selectedFile, result, ranges, movingTo, pendingTrack;
let track = 'comfortmix';
let busy = false;
const manual = new Set();
const tuningEdits = new Set();
const lanes = {};

function message(id, text, error = false) {
  const element = $(id);
  element.textContent = text;
  element.classList.toggle('error', error);
  if (id === 'status') element.hidden = !text;
}

function selectMode(next) {
  mode = next;
  for (const key of ['file', 'url']) {
    $('tab-' + key).setAttribute('aria-pressed', key === next);
    $(key + '-panel').hidden = key !== next;
  }
  if (next === 'url') $('url').focus();
}
$('tab-file').onclick = () => selectMode('file');
$('tab-url').onclick = () => selectMode('url');

function setFile(file) {
  if (!file) return;
  selectedFile = file;
  $('filename').textContent = file.name;
  message('status', '');
}
$('file').onchange = () => setFile($('file').files[0]);
$('drop').ondragover = (event) => {
  event.preventDefault();
  $('drop').classList.add('dragging');
};
$('drop').ondragleave = () => $('drop').classList.remove('dragging');
$('drop').ondrop = (event) => {
  event.preventDefault();
  $('drop').classList.remove('dragging');
  setFile(event.dataTransfer.files[0]);
};

for (const [key, label, min, max, step, value] of tuning) {
  const row = document.createElement('label');
  row.className = 'setting';
  row.innerHTML = `<span>${label}</span><output>${value} dB</output>
    <input type="range" min="${min}" max="${max}" step="${step}" value="${value}" id="${key}">`;
  $('settings').append(row);
  $(key).oninput = () => {
    tuningEdits.add(key);
    row.querySelector('output').textContent = $(key).value + ' dB';
    message('range-status', 'Select Reapply ComfortMix to use the new settings.');
  };
}

function clock(seconds, decimals = 0) {
  const rounded = Math.round(seconds * 10 ** decimals) / 10 ** decimals;
  return Math.floor(rounded / 60) + ':' + (rounded % 60).toFixed(decimals).padStart(decimals ? decimals + 3 : 2, '0');
}

function exists(key) {
  return key === 'clip' || manual.has(key) || Boolean(result?.windows[key]);
}

function limits(key, edge) {
  const gap = Math.min(.05, result.duration / 3);
  return edge === 0 ? [0, ranges[key][1] - gap] : [ranges[key][0] + gap, result.duration];
}
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function checkOverlap() {
  return exists('dialogue') && exists('action')
    && Math.max(ranges.dialogue[0], ranges.action[0]) < Math.min(ranges.dialogue[1], ranges.action[1]);
}

function changed(key) {
  if (key === 'clip') {
    seek(audio.currentTime);
  } else {
    manual.add(key);
    const overlaps = checkOverlap();
    message('range-status', overlaps ? 'Dialogue and loud windows overlap.' : 'Select Reapply ComfortMix to use your edits.', overlaps);
  }
  renderTimeline();
}

for (const [key, label] of Object.entries(labels)) {
  const row = document.createElement('div');
  row.className = 'range-field ' + key;
  const name = document.createElement('strong');
  name.textContent = label;
  row.append(name);
  const lane = document.createElement('div');
  lane.className = 'lane ' + key;
  const band = document.createElement('span');
  band.className = 'band';
  lane.append(band);
  const handles = [], fields = [];

  function enableDrag(element, move) {
    let drag;
    element.onpointerdown = (event) => {
      if (!result || event.button !== 0 || (busy && key !== 'clip')) return;
      element.setPointerCapture(event.pointerId);
      drag = {x: event.clientX, initial: [...ranges[key]]};
    };
    element.onpointermove = (event) => {
      if (!drag) return;
      move(drag.initial, (event.clientX - drag.x) / lane.clientWidth * result.duration);
      renderTimeline();
    };
    element.onpointerup = (event) => {
      if (!drag) return;
      element.onpointermove(event);
      drag = null;
      changed(key);
    };
    element.onpointercancel = () => {
      if (!drag) return;
      ranges[key] = drag.initial;
      drag = null;
      renderTimeline();
    };
  }
  enableDrag(band, ([start, end], delta) => {
    const offset = clamp(delta, -start, result.duration - end);
    ranges[key] = [start + offset, end + offset];
  });

  for (const [edge, side] of ['start', 'end'].entries()) {
    const field = document.createElement('input');
    field.type = 'number';
    field.step = '.01';
    field.inputMode = 'decimal';
    field.setAttribute('aria-label', label + ' ' + side + ' in seconds');
    field.onchange = () => {
      const value = field.valueAsNumber;
      const [min, max] = limits(key, edge);
      if (!Number.isFinite(value) || value < min - .0005 || value > max + .0005) {
        message('range-status', `Use a time between ${min.toFixed(2)} and ${max.toFixed(2)} seconds.`, true);
        field.value = Number(ranges[key][edge].toFixed(3));
        return;
      }
      ranges[key][edge] = clamp(value, min, max);
      changed(key);
    };
    fields.push(field);
    row.append(field);

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'handle ' + side;
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', label + ' ' + side);
    handle.setAttribute('aria-orientation', 'horizontal');
    enableDrag(handle, (initial, delta) => {
      ranges[key][edge] = clamp(initial[edge] + delta, ...limits(key, edge));
    });
    handle.onkeydown = (event) => {
      const directions = {ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1};
      const [min, max] = limits(key, edge);
      const position = ranges[key][edge];
      const delta = directions[event.key] * (event.shiftKey ? .5 : .05);
      const time = event.key === 'Home' ? min : event.key === 'End' ? max : position + delta;
      if (!Number.isFinite(time)) return;
      event.preventDefault();
      ranges[key][edge] = clamp(time, min, max);
      changed(key);
    };
    handles.push(handle);
    lane.append(handle);
  }
  $('lanes').append(lane);
  $('range-fields').append(row);
  lanes[key] = {lane, handles, fields};
}

function renderTimeline() {
  if (!result) return;
  for (const [key, {lane, handles, fields}] of Object.entries(lanes)) {
    const [start, end] = ranges[key];
    lane.style.setProperty('--start', (100 * start / result.duration) + '%');
    lane.style.setProperty('--end', (100 * end / result.duration) + '%');
    lane.classList.toggle('unmarked', !exists(key));
    for (const [edge, handle] of handles.entries()) {
      const position = ranges[key][edge];
      const [min, max] = limits(key, edge);
      handle.setAttribute('aria-valuemin', min.toFixed(3));
      handle.setAttribute('aria-valuemax', max.toFixed(3));
      handle.setAttribute('aria-valuenow', position.toFixed(3));
      handle.setAttribute('aria-valuetext', clock(position, 2));
      handle.disabled = fields[edge].disabled = busy && key !== 'clip';
      if (document.activeElement !== fields[edge]) fields[edge].value = Number(position.toFixed(3));
    }
  }
  draw();
}

function draw() {
  if (!result || !canvas.clientWidth) return;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  const density = devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * density) || canvas.height !== Math.round(height * density)) {
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(density, 0, 0, density, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const x = (time) => time / result.duration * width;
  for (const [key, color] of [['dialogue', '#4989b142'], ['action', '#ca7b5038']]) {
    if (!exists(key)) continue;
    const [start, end] = ranges[key];
    ctx.fillStyle = color;
    ctx.fillRect(x(start), 0, x(end - start), height);
  }
  ctx.strokeStyle = '#35434e';
  ctx.beginPath();
  ctx.moveTo(0, height / 2);
  ctx.lineTo(width, height / 2);
  for (let mark = 1; mark < 8; mark++) {
    ctx.moveTo(width * mark / 8, 0);
    ctx.lineTo(width * mark / 8, height);
  }
  ctx.stroke();
  const trace = result.waves[track];
  const peak = Math.max(1, 10 ** (result.original.peak / 20), 10 ** (result.comfortmix.peak / 20));
  ctx.strokeStyle = track === 'original' ? '#8ac7ff' : '#a6ebce';
  ctx.beginPath();
  trace.forEach(([low, high], index) => {
    const pixel = (index + .5) * width / trace.length;
    ctx.moveTo(pixel, height / 2 - low * height * .47 / peak);
    ctx.lineTo(pixel, height / 2 - high * height * .47 / peak - .5);
  });
  ctx.stroke();
  const [start, end] = ranges.clip;
  ctx.fillStyle = '#090d12aa';
  ctx.fillRect(0, 0, x(start), height);
  ctx.fillRect(x(end), 0, width - x(end), height);
  ctx.fillStyle = '#f4fbff';
  ctx.fillRect(x(movingTo ?? audio.currentTime), 0, 1, height);
}

function setBusy(next) {
  busy = next;
  for (const id of ['apply', 'demo', 'reapply', 'detect', 'back']) $(id).disabled = next;
  renderTimeline();
}

async function processClip(payload, file, update = false, auto = false) {
  if (busy) return;
  if (file?.size > 256 * 1024 * 1024) {
    message('status', 'Choose a video up to 256 MB.', true);
    return;
  }
  setBusy(true);
  message(update ? 'range-status' : 'status', 'Detecting and processing the soundtrack…');
  const headers = {
    'Content-Type': file ? 'application/octet-stream' : 'application/json',
    'X-ComfortMix': '1',
    'X-Tuning': JSON.stringify(Object.fromEntries([...tuningEdits].map((key) => [key, Number($(key).value)]))),
  };
  if (file) headers['X-Filename'] = encodeURIComponent(file.name);
  try {
    const response = await fetch('/api/process', {method: 'POST', headers,
      body: file || JSON.stringify(payload)});
    const received = await response.json();
    if (!response.ok) throw new Error(received.error || 'Could not process the video.');
    showResult(received, update, auto);
    message('status', '');
  } catch (error) {
    message(update ? 'range-status' : 'status', error.message, true);
  } finally {
    setBusy(false);
  }
}

$('apply').onclick = () => {
  const source = $('url').value.trim();
  if (mode === 'file' ? !selectedFile : !source) {
    message('status', 'Choose a video file or enter a direct video URL.', true);
    return;
  }
  processClip({source}, mode === 'file' ? selectedFile : null);
};
$('url').onkeydown = (event) => { if (event.key === 'Enter') $('apply').click(); };
$('demo').onclick = () => processClip({source: 'demo'});
$('reapply').onclick = () => {
  if (checkOverlap()) {
    message('range-status', 'Separate the dialogue and loud windows before reapplying.', true);
    return;
  }
  const sections = Object.fromEntries([...manual].map((key) => [key, ranges[key]]));
  processClip({sourceId: result.sourceId, sections}, null, true);
};
$('detect').onclick = () => processClip({sourceId: result.sourceId}, null, true, true);
$('back').onclick = () => {
  audio.pause();
  $('workspace').hidden = true;
  $('launcher').hidden = false;
  $('tab-file').focus();
};

function showResult(next, update, auto) {
  const time = update ? movingTo ?? audio.currentTime : 0;
  const resume = update && (!audio.paused || pendingTrack?.resume);
  const hadMatched = update && Boolean(result?.matchedTracks);
  if (!update || auto) manual.clear();
  result = next;
  for (const [key] of tuning) {
    $(key).value = next.settings[key];
    $(key).closest('.setting').querySelector('output').textContent = next.settings[key] + ' dB';
  }
  const duration = next.duration;
  ranges = {
    clip: update ? ranges.clip : [0, duration],
    dialogue: [...(next.windows.dialogue || [duration * .14, duration * .34])],
    action: [...(next.windows.action || [duration * .58, duration * .78])],
  };
  $('launcher').hidden = true;
  $('workspace').hidden = false;
  $('title').textContent = next.name;
  $('meta').textContent = `${duration.toFixed(2)} s · ${next.sample_rate.toLocaleString()} Hz · ${next.channels} ch`;
  $('download').href = next.downloadUrl;
  $('download').download = 'comfortmix.wav';
  $('credit').hidden = !next.demo;
  $('mid').textContent = clock(duration / 2);
  $('end').textContent = clock(duration);
  $('seek').max = duration;
  $('match').disabled = !next.matchedTracks;
  if (!hadMatched || !next.matchedTracks) $('match').checked = Boolean(next.matchedTracks);
  if (!update) $('loop').checked = false;
  if (!update) {
    $('video-error').hidden = true;
    video.hidden = false;
    $('screen-play').hidden = false;
    video.src = next.videoUrl;
  }
  const metrics = [['Dialogue', 'dialogue'], ['Loud event', 'action'], ['Level gap', 'gap'], ['Peak', 'peak']];
  $('metrics').replaceChildren(...metrics.map(([label, key]) => {
    const row = document.createElement('tr');
    const title = document.createElement('th');
    title.scope = 'row';
    title.textContent = label;
    row.append(title);
    for (const version of ['original', 'comfortmix']) {
      const value = next[version][key];
      row.insertCell().textContent = value === undefined ? '—' : value.toFixed(1) + ' dB';
    }
    return row;
  }));
  message('range-status', !next.windows.dialogue || !next.windows.action
    ? 'A window was not detected. Drag its faded handles to mark it.'
    : (manual.size ? 'Manual windows applied.' : 'Dialogue and loud windows detected.'));
  loadTrack(update ? track : 'comfortmix', time, resume);
  renderTimeline();
  drawGain();
  if (!update) $('back').focus();
}

function seek(time) {
  const position = clamp(time, ...ranges.clip);
  if (pendingTrack) {
    pendingTrack.time = position;
    movingTo = position;
  } else if (audio.readyState >= 1) {
    audio.currentTime = position;
    syncPicture(true);
  }
  updatePosition();
}

function loadTrack(next, position, resume) {
  track = next;
  movingTo = clamp(position, ...ranges.clip);
  pendingTrack = {time: movingTo, resume};
  const urls = $('match').checked && result.matchedTracks ? result.matchedTracks : result.tracks;
  audio.src = urls[track];
  for (const button of trackButtons) button.setAttribute('aria-pressed', button.dataset.track === track);
  $('peak').textContent = result[track].peak.toFixed(1) + ' dBFS peak';
  updatePosition();
}
audio.onloadedmetadata = () => {
  if (!pendingTrack) return;
  const {time, resume} = pendingTrack;
  pendingTrack = null;
  movingTo = null;
  seek(time);
  if (resume) startAudio();
};
audio.onerror = () => {
  pendingTrack = null;
  movingTo = null;
  message('range-status', 'Could not load the selected soundtrack.', true);
};

function syncPicture(force = false) {
  if (!result || video.hidden || video.readyState < 1 || !Number.isFinite(video.duration)) return;
  const position = Math.min(movingTo ?? audio.currentTime, video.duration);
  if (force || Math.abs(video.currentTime - position) > .13) video.currentTime = position;
  const playing = !pendingTrack && !audio.paused && !audio.ended && position < video.duration;
  if (playing && video.paused) video.play().catch(() => {});
  if (!playing && !video.paused) video.pause();
}
video.onloadedmetadata = () => syncPicture(true);
video.onerror = () => {
  video.hidden = true;
  $('screen-play').hidden = true;
  $('video-error').hidden = false;
};

function updatePosition() {
  const position = movingTo ?? audio.currentTime;
  $('seek').value = position;
  $('time').textContent = clock(position, 1);
  draw();
}

function startAudio() {
  audio.play().catch((error) => message('range-status', error.message, true));
}
function playPause() {
  if (!result) return;
  if (pendingTrack) {
    pendingTrack.resume = !pendingTrack.resume;
    return;
  }
  if (!audio.paused) return audio.pause();
  if (audio.currentTime >= ranges.clip[1] || audio.currentTime < ranges.clip[0]) seek(ranges.clip[0]);
  startAudio();
}
$('play').onclick = $('screen-play').onclick = playPause;
$('seek').oninput = () => seek(Number($('seek').value));
canvas.onclick = (event) => { if (result) seek(event.offsetX / canvas.clientWidth * result.duration); };

for (const button of trackButtons) {
  button.onclick = () => {
    if (button.dataset.track !== track) {
      loadTrack(button.dataset.track, movingTo ?? audio.currentTime, pendingTrack?.resume ?? !audio.paused);
    }
  };
}
$('match').onchange = () => loadTrack(track, movingTo ?? audio.currentTime, pendingTrack?.resume ?? !audio.paused);

function enforceWindow() {
  if (!result || pendingTrack || (audio.paused && !audio.ended) || audio.currentTime + .002 < ranges.clip[1]) return;
  if ($('loop').checked) {
    const ended = audio.ended;
    seek(ranges.clip[0]);
    if (ended) startAudio();
  } else if (!audio.paused) {
    audio.pause();
    seek(ranges.clip[1]);
  }
}

audio.ontimeupdate = () => { enforceWindow(); syncPicture(); updatePosition(); };
audio.onended = enforceWindow;
audio.onseeked = () => syncPicture(true);
audio.onwaiting = () => video.pause();
for (const event of ['playing', 'pause', 'ended']) {
  audio.addEventListener(event, () => {
    syncPicture();
    const playing = !audio.paused;
    $('play').textContent = playing ? '❚❚' : '▶';
    $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('screen-play').classList.toggle('playing', playing);
    $('screen-play').setAttribute('aria-label', playing ? 'Pause scene' : 'Play scene');
  });
}
new ResizeObserver(draw).observe(canvas);

function drawGain() {
  const plot = $('gain');
  if (!result || !plot.clientWidth) return;
  const width = plot.clientWidth;
  const height = plot.clientHeight;
  const density = devicePixelRatio || 1;
  plot.width = Math.round(width * density);
  plot.height = Math.round(height * density);
  const ctx = plot.getContext('2d');
  ctx.setTransform(density, 0, 0, density, 0, 0);
  const values = result.gain.flat();
  const min = Math.min(-6, ...values), max = Math.max(6, ...values);
  const y = (value) => (max - value) / (max - min) * (height - 14) + 7;
  ctx.strokeStyle = '#43515d';
  ctx.beginPath();
  ctx.moveTo(29, y(0));
  ctx.lineTo(width, y(0));
  ctx.stroke();
  ctx.fillStyle = '#a8b4bf';
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillText('0 dB', 2, y(0) - 3);
  ctx.strokeStyle = '#a6ebce';
  ctx.beginPath();
  result.gain.forEach(([low, high], index) => {
    const x = 30 + (index + .5) * (width - 30) / result.gain.length;
    ctx.moveTo(x, y(low));
    ctx.lineTo(x, y(high) - .6);
  });
  ctx.stroke();
}
new ResizeObserver(drawGain).observe($('gain'));
