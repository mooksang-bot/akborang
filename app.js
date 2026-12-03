import { COLORS, INKS, LABELS, VERSION, addSection, formLabel,
  measures, removeSection, repairSections, sectionRanges, uid } from './model.js';
import { applyFoundInfo, clearSongs, createSong, deleteSong, download, getSongs, makeBackup, putSongs, readBackup } from './storage.js';
import { mountScore } from './score.js';
import { findSongInfo } from './detection.js';
import { fromFilename } from './metadata.js';

const $ = id => document.getElementById(id);
const colors = ['초록', '파랑', '황토', '분홍', '보라', '청록'];
const inks = ['검정', '빨강', '파랑'];
const date = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
const state = {
  song: null, pageIndex: 0, mode: 'view', performance: false, halfTurn: false, half: 0,
  measureTool: 'system', selectedSystem: null, selectedBar: null,
  selection: [], activeSection: null, activeForm: null,
  sectionId: null, range: '', label: 'Intro', color: COLORS[0],
  inkTool: 'pen', inkColor: INKS[0], inkWidth: 0.004, reveal: false,
};
let songs = [];
let thumbs = [];
let undo = [];
let redo = [];
let toastTimer;
let modalBusy = false;
let modalCleanup;
let openingLibrary = 0;
const metadataJobs = new Map();

const score = mountScore(() => state, {
  system: createSystem, bar: selectOrAddBar, turn, measureTap, notice,
  stroke(stroke) {
    if (currentPage().strokes.length >= 10000) return notice('이 쪽의 펜 기록이 가득 찼습니다.');
    change(() => currentPage().strokes.push(stroke), { tools: false });
  },
  erase(ids) {
    change(() => { currentPage().strokes = currentPage().strokes.filter(stroke => !ids.has(stroke.id)); }, { tools: false });
  },
  text: placeText,
});

function el(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(text, action, options = {}) {
  const element = el('button', text, options.className);
  element.type = 'button';
  element.disabled = Boolean(options.disabled);
  if (options.label) element.setAttribute('aria-label', options.label);
  if (options.pressed !== undefined) element.setAttribute('aria-pressed', String(options.pressed));
  element.addEventListener('click', action);
  return element;
}

function field(label, input, className) {
  const wrapper = el('label', undefined, className);
  wrapper.append(el('span', label), input);
  return wrapper;
}

function input(attributes) {
  const element = el('input');
  Object.assign(element, attributes);
  return element;
}

const row = (...children) => {
  const element = el('div', undefined, 'tool-row');
  element.append(...children);
  return element;
};

function swatch(color, name, active, action) {
  const element = button('', action, { label: name, className: 'swatch', pressed: active });
  element.style.setProperty('--swatch', color);
  element.title = name;
  return element;
}

function notice(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3800);
}

function errorMessage(error) {
  if (error?.name === 'QuotaExceededError') return '기기의 저장 공간이 부족합니다.';
  return error?.message || '작업을 완료할 수 없습니다.';
}

function modal(title, ...elements) {
  modalCleanup?.();
  modalCleanup = undefined;
  $('modal-title').textContent = title;
  $('modal-body').replaceChildren(...elements);
  if (!$('modal').open) $('modal').showModal();
}

function closeModal() {
  if (!modalBusy) $('modal').close();
}

$('close-modal').addEventListener('click', closeModal);
$('modal').addEventListener('cancel', event => { if (modalBusy) event.preventDefault(); });
$('modal').addEventListener('close', () => {
  if ($('modal').open) return;
  modalCleanup?.();
  modalCleanup = undefined;
});
function busy(value) {
  modalBusy = value;
  $('close-modal').disabled = value;
}
function progressText(text, error = false) {
  const status = $('dialog-status');
  if (!status) return;
  status.textContent = text;
  status.classList.toggle('error', error);
}
function statusLine() {
  const line = el('p', '', 'dialog-status');
  line.id = 'dialog-status';
  line.setAttribute('role', 'status');
  return line;
}

function askConfirm(title, text, action, caption = '삭제') {
  const panel = el('div', undefined, 'settings-panel');
  panel.append(el('p', text), row(button('취소', closeModal), button(caption, async event => {
    const submit = event.currentTarget;
    submit.disabled = true;
    busy(true);
    try {
      await action();
      busy(false);
      closeModal();
    } catch (error) {
      progressText(errorMessage(error), true);
    } finally {
      busy(false);
      submit.disabled = false;
    }
  }, { className: 'danger' })), statusLine());
  modal(title, panel);
}

function metadata(song, full = false) {
  return [song.key && `키 ${song.key}`, song.bpm && `${song.bpm} BPM`,
    `${song.pages.length}쪽`, full && date.format(song.updated)].filter(Boolean).join(' · ');
}

function clearThumbs() {
  for (const url of thumbs) URL.revokeObjectURL(url);
  thumbs = [];
}

function renderLibrary() {
  clearThumbs();
  $('library-summary').textContent = `이 기기에 저장된 악보 ${songs.length}개`;
  $('empty').hidden = songs.length > 0;
  $('songs').replaceChildren(...songs.map(song => {
    const item = el('li', undefined, 'song-row');
    const link = button('', () => openSong(song), { className: 'song-open' });
    const thumbnail = el('img');
    thumbnail.alt = '';
    thumbnail.loading = 'lazy';
    thumbnail.src = URL.createObjectURL(song.pages[0].blob);
    thumbs.push(thumbnail.src);
    const details = el('span');
    details.append(el('strong', song.title), el('small', metadata(song, true)));
    link.append(thumbnail, details);
    const options = button('⋯', () => modal(song.title, row(
      button('정보 수정', () => songDialog(song)),
      button('파일로 저장', () => exportDialog([song], song.title)),
      button('삭제', () => removeSongDialog(song), { className: 'danger' }),
    )), { className: 'quiet icon', label: `${song.title} 관리` });
    item.append(link, options);
    return item;
  }));
}

async function showLibrary() {
  ++openingLibrary;
  score.cancel();
  state.song = null;
  state.performance = false;
  document.body.classList.remove('editing', 'performance');
  $('editor').hidden = true;
  $('library').hidden = false;
  score.render();
  document.title = '악보랑';
  await refreshLibrary();
}

async function refreshLibrary() {
  const request = openingLibrary;
  try {
    const all = await getSongs();
    if (request !== openingLibrary) return;
    songs = all.sort((a, b) => b.updated - a.updated);
    renderLibrary();
  } catch {
    if (request === openingLibrary) notice('이 브라우저에서 악보 저장소를 열 수 없습니다.');
  }
}

function openSong(song) {
  ++openingLibrary;
  clearThumbs();
  Object.assign(state, {
    song, pageIndex: 0, mode: 'view', performance: false, half: 0, activeSection: null, activeForm: null,
    measureTool: song.pages[0].systems.length ? 'bar' : 'system',
    selectedSystem: null, selectedBar: null, reveal: false, inkTool: 'pen',
  });
  resetSection();
  undo = [];
  redo = [];
  $('library').hidden = true;
  $('editor').hidden = false;
  score.cancel();
  renderEditor();
  score.resetZoom();
  score.position();
}

function renderMetadataJob() {
  const slot = $('metadata-job');
  const panel = metadataJobs.get(state.song?.id)?.panel;
  if (panel && panel.parentNode !== slot) slot.replaceChildren(panel);
  else if (!panel) slot.replaceChildren();
  slot.hidden = !panel;
}

function songInfoFinder(existing, fields) {
  const names = Object.keys(fields);
  const confirmed = new Set();
  const touched = new Set();
  const filled = {};
  const hints = Object.fromEntries(names.map(name => [name, el('span', '', 'metadata-hint')]));
  const progress = el('progress');
  progress.max = 100;
  progress.setAttribute('aria-label', '악보 정보 찾기 진행률');
  const message = el('span', '', 'metadata-message');
  message.setAttribute('role', 'status');
  const cancel = button('찾기 취소', () => stop(true), { className: 'quiet' });
  const panel = row(message, progress, cancel);
  panel.classList.add('metadata-search');
  panel.hidden = true;
  const local = el('div');
  local.append(panel);
  const confirm = button('확인', () => {
    for (const name of names) {
      const match = matches[name];
      if (!match || touched.has(name)) continue;
      fields[name].value = match.value;
      filled[name] = match;
      confirmed.add(name);
    }
    renderHints();
  });
  const actions = row(confirm);
  confirm.hidden = true;
  let matches = {};
  let controller;
  let attached;
  let lastSource;

  function renderHints() {
    for (const name of names) {
      const match = !touched.has(name) && (confirmed.has(name) ? filled[name] :
        matches[name] || existing?.autoInfo?.[name]);
      const hint = hints[name];
      hint.hidden = !match;
      if (!match) continue;
      const agrees = fields[name].value.trim() === match.value;
      hint.textContent = `자동: ${match.source} · ${match.confidence}${agrees ? '' : ` · 후보 ${match.value}`}${confirmed.has(name) ? ' · 확인됨' : ''}`;
    }
    confirm.hidden = !names.some(name => matches[name] && !touched.has(name) && !confirmed.has(name));
  }

  function autoInfo() {
    return Object.fromEntries(names.flatMap(name => {
      const match = !touched.has(name) && (filled[name] || existing?.autoInfo?.[name]);
      return match && fields[name].value.trim() === match.value ? [[name, match]] : [];
    }));
  }

  function syncAttached() {
    if (!attached) return;
    const findings = {};
    const expected = {};
    const active = state.song?.id === attached.id ? state.song : attached;
    for (const [field, match] of Object.entries(autoInfo())) {
      if (attached[field] === match.value || active[field] !== attached[field]) continue;
      expected[field] = attached[field];
      findings[field] = match;
      attached[field] = active[field] = match.value;
      active.autoInfo = { ...active.autoInfo, [field]: match };
    }
    if (!Object.keys(findings).length) return;
    if (state.song === active) renderEditor(false);
    void applyFoundInfo(attached.id, expected, findings)
      .then(() => { if (!state.song) return refreshLibrary(); })
      .catch(error => notice(`찾은 악보 정보를 저장하지 못했습니다. ${errorMessage(error)}`));
  }

  function finish(text) {
    if (attached) {
      metadataJobs.delete(attached.id);
      renderMetadataJob();
      return;
    }
    message.textContent = text;
    progress.hidden = cancel.hidden = true;
    panel.hidden = !text;
  }

  function stop(showMessage = false) {
    if (!controller) return;
    controller.abort();
    controller = undefined;
    finish(showMessage ? '찾기를 취소했습니다.' : '');
  }

  function start(source, replace = false) {
    if (replace && lastSource === source?.file) return;
    lastSource = source?.file;
    stop();
    matches = {};
    if (replace) {
      for (const name of names) {
        if (touched.has(name) || confirmed.has(name)) continue;
        if (filled[name]?.value === fields[name].value) fields[name].value = '';
        delete filled[name];
      }
    }
    renderHints();
    if (!source) return;
    const job = new AbortController();
    controller = job;
    panel.hidden = progress.hidden = cancel.hidden = false;
    progress.value = 0;
    message.textContent = '악보 정보 찾는 중… 0%';
    const deadline = setTimeout(() => {
      if (controller !== job) return;
      stop();
      finish('글자 인식 시간이 길어졌어요. 악보 정보를 직접 입력할 수 있어요.');
    }, 45000);
    void findSongInfo(source, job.signal, percent => {
      if (controller !== job) return;
      progress.value = percent;
      message.textContent = `악보 정보 찾는 중… ${percent}%`;
    }, suggestions => {
      if (controller !== job) return;
      matches = { ...suggestions };
      for (const name of names) {
        const match = matches[name];
        const control = fields[name];
        if (!match || touched.has(name) || confirmed.has(name)) continue;
        if (!control.value || control.value === filled[name]?.value) {
          control.value = match.value;
          filled[name] = match;
        }
      }
      renderHints();
      syncAttached();
    }).then(() => {
      if (controller !== job) return;
      controller = undefined;
      finish(Object.values(matches).some(Boolean) ? '' : '제목과 키를 찾지 못했어요. 직접 입력할 수 있어요.');
    }).catch(() => {
      if (controller !== job) return;
      controller = undefined;
      finish('파일의 글자 인식을 완료하지 못했어요. 악보 정보를 직접 입력할 수 있어요.');
    }).finally(() => clearTimeout(deadline));
  }

  for (const name of names) fields[name].addEventListener('input', () => {
    touched.add(name);
    renderHints();
  });
  if (existing) {
    actions.prepend(button('다시 찾기', () => start({ page: existing.pages[0], name: existing.sourceName })));
  }
  local.append(actions);
  renderHints();
  return {
    hints, local, start, autoInfo, stop,
    dismiss() { if (!attached) stop(); },
    detach(song) {
      attached = song;
      syncAttached();
      if (controller) metadataJobs.set(song.id, { panel, stop });
    },
  };
}

function songDialog(existing, initialFiles = []) {
  if (existing) metadataJobs.get(existing.id)?.stop();
  const form = el('form', undefined, 'dialog-form');
  const title = input({ name: 'title', maxLength: 100, value: existing?.title ?? '' });
  const key = input({ name: 'key', maxLength: 20, placeholder: '예: G', value: existing?.key ?? '' });
  const bpm = input({ name: 'bpm', type: 'number', inputMode: 'numeric', min: 1, max: 400, value: existing?.bpm ?? '' });
  const files = input({ type: 'file', multiple: true, accept: 'image/*,.heic,.heif,.pdf,application/pdf' });
  const fileLabel = field('악보 파일', files);
  const filenames = el('ol');
  const finder = songInfoFinder(existing, { title, key });
  let orderedFiles = [...initialFiles];
  const findFirst = () => finder.start(orderedFiles[0] && { file: orderedFiles[0] }, true);
  files.addEventListener('change', () => {
    orderedFiles = [...files.files];
    listFiles();
    findFirst();
  });
  function listFiles() {
    filenames.hidden = orderedFiles.length < 2 && !initialFiles.length;
    filenames.replaceChildren(...orderedFiles.map((file, i) => {
      const item = el('li');
      const move = direction => {
        [orderedFiles[i + direction], orderedFiles[i]] = [orderedFiles[i], orderedFiles[i + direction]];
        listFiles();
        findFirst();
      };
      item.append(row(el('span', file.name), button('↑', () => move(-1), { label: '앞쪽으로', disabled: !i }),
        button('↓', () => move(1), { label: '뒤쪽으로', disabled: i === orderedFiles.length - 1 })));
      return item;
    }));
  }
  listFiles();
  const submit = el('button', existing ? '저장' : '추가', 'primary');
  submit.type = 'submit';
  const titleLabel = field('제목', title);
  const keyLabel = field('키 (코드, 선택)', key);
  titleLabel.append(finder.hints.title);
  keyLabel.append(finder.hints.key);
  form.append(titleLabel, keyLabel, field('BPM (선택)', bpm));
  if (!existing) form.append(fileLabel, filenames);
  const actions = row(button('취소', closeModal), submit);
  actions.classList.add('actions');
  form.append(finder.local, statusLine(), actions);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!existing && !orderedFiles.length) {
      progressText('악보 파일을 선택해 주세요.', true);
      return;
    }
    submit.disabled = true;
    busy(true);
    try {
      const details = () => ({
        title: title.value.trim() || existing?.title || fromFilename(orderedFiles[0]?.name ?? '').title?.value || '제목 없는 악보',
        key: key.value.trim(), bpm: bpm.value ? Number(bpm.value) : null, autoInfo: finder.autoInfo(),
      });
      const song = existing ? { ...existing, ...details(), updated: Date.now() } :
        await createSong(details(), orderedFiles, progressText);
      if (!existing) Object.assign(song, details());
      await putSongs([song]);
      if (!existing) finder.detach(song);
      else finder.stop();
      busy(false);
      closeModal();
      if (!existing) openSong(song);
      else if (state.song?.id === song.id) {
        Object.assign(state.song, song);
        renderEditor();
      } else await showLibrary();
    } catch (error) {
      progressText(errorMessage(error), true);
    } finally {
      busy(false);
      submit.disabled = false;
    }
  });
  modal(existing ? '악보 정보 수정' : '악보 추가', form);
  modalCleanup = finder.dismiss;
  if (initialFiles.length) findFirst();
}

function removeSongDialog(song) {
  askConfirm('악보 삭제', `‘${song.title}’ 악보를 이 기기에서 삭제할까요?`, async () => {
    metadataJobs.get(song.id)?.stop();
    await deleteSong(song.id);
    await showLibrary();
    notice('악보를 삭제했습니다.');
  });
}

function exportDialog(entries, name) {
  if (!entries.length) return notice('저장할 악보가 없습니다.');
  const panel = el('div', undefined, 'settings-panel');
  panel.append(statusLine());
  const actions = row();
  panel.append(actions);
  modal('파일로 저장', panel);
  busy(true);
  progressText('백업 파일을 만드는 중…');
  void makeBackup(entries, name).then(file => {
    progressText(file.name);
    const save = button('다운로드', () => download(file));
    if (navigator.canShare?.({ files: [file] })) {
      actions.append(button('공유 / 파일에 저장', async () => {
        try {
          await navigator.share({ files: [file] });
          notice('파일을 공유했습니다.');
        } catch (error) {
          if (error.name !== 'AbortError') download(file);
        }
      }, { className: 'primary' }));
    }
    actions.append(save);
  }).catch(error => progressText(errorMessage(error), true)).finally(() => busy(false));
}

$('backup-picker').addEventListener('change', async event => {
  const picker = event.currentTarget;
  const file = picker.files[0];
  picker.value = '';
  if (!file) return;
  if (/^(?:image\/|application\/pdf$)/i.test(file.type) || /\.(?:pdf|jpe?g|png|webp|heic|heif)$/i.test(file.name)) {
    const preview = el('div', undefined, 'settings-panel');
    preview.append(el('p', file.name), row(
      button('취소', closeModal),
      button('이 파일로 새 곡 만들기', () => songDialog(undefined, [file]), { className: 'primary' }),
    ));
    modal('악보 파일 선택', preview);
    return;
  }
  modal('악보랑 파일 불러오기', statusLine());
  busy(true);
  try {
    const imported = await readBackup(file, progressText);
    await putSongs(imported);
    busy(false);
    closeModal();
    await showLibrary();
    notice(`악보 ${imported.length}개를 불러왔습니다.`);
  } catch (error) {
    progressText(errorMessage(error), true);
  } finally {
    busy(false);
  }
});

function showSettings() {
  const panel = el('div', undefined, 'settings-panel');
  const stats = el('p', '저장 공간 확인 중…', 'muted');
  panel.append(el('p', `악보랑 ${VERSION}`), stats,
    button('전체 백업', async () => {
      try { exportDialog(await getSongs(), '악보랑 전체 백업'); }
      catch (error) { notice(errorMessage(error)); }
    }),
    button('모든 악보 지우기', () => askConfirm('모든 악보 지우기',
      '이 기기에 저장된 모든 악보와 편집 기록을 삭제할까요?', async () => {
        await clearSongs();
        await showLibrary();
        notice('모든 악보를 지웠습니다.');
      }), { className: 'danger' }));
  modal('설정', panel);
  void getSongs().then(all => {
    const files = all.flatMap(song => song.pages).reduce((total, page) => total + page.blob.size, 0);
    const size = value => `${(value / 1048576).toLocaleString('ko-KR', { maximumFractionDigits: 2 })} MB`;
    stats.textContent = `악보 ${all.length}개 · 페이지 파일 ${size(files)}`;
    return navigator.storage?.estimate?.().then(result => {
      if (result.usage !== undefined) stats.textContent += ` · 사이트 사용량 ${size(result.usage)}`;
    });
  }).catch(() => { if (stats.textContent === '저장 공간 확인 중…') stats.textContent = '사용량을 확인할 수 없습니다.'; });
}

const currentPage = () => state.song.pages[state.pageIndex];

function snapshot() {
  const { pickup, pages, sections, form } = state.song;
  return structuredClone({
    pickup, sections, form, pages: pages.map(({ systems, strokes }) => ({ systems, strokes })),
  });
}

function change(mutate, { tools = true } = {}) {
  const before = snapshot();
  try {
    mutate();
  } catch (error) {
    applySnapshot(before);
    notice(errorMessage(error));
    return false;
  }
  undo.push(before);
  if (undo.length > 35) undo.shift();
  redo.length = 0;
  persist();
  renderEditor(tools);
  return true;
}

function applySnapshot(previous) {
  Object.assign(state.song, {
    pickup: previous.pickup, sections: previous.sections, form: previous.form,
    pages: state.song.pages.map((page, index) => ({ ...page, ...previous.pages[index] })),
  });
}

function history(from, to) {
  if (!from.length) return;
  to.push(snapshot());
  applySnapshot(from.pop());
  if (state.sectionId && !state.song.sections.some(section => section.id === state.sectionId)) resetSection();
  else if (state.sectionId) {
    const range = sectionRanges(state.song).find(item => item.section.id === state.sectionId);
    if (range) loadSection(range, false);
  }
  persist();
  renderEditor();
}

function persist() {
  state.song.updated = Date.now();
  void putSongs([state.song]).catch(error => notice(`저장하지 못했습니다. ${errorMessage(error)}`));
}

function renderEditor(tools = true) {
  const { song, mode, performance, pageIndex, halfTurn } = state;
  if (!song) return;
  renderMetadataJob();
  document.body.classList.toggle('editing', true);
  document.body.classList.toggle('performance', performance);
  document.title = `${song.title} · 악보랑`;
  $('song-title').textContent = song.title;
  $('song-meta').textContent = metadata(song);
  $('toggle-view').textContent = performance ? '편집으로' : '전체 화면';
  $('toggle-view').setAttribute('aria-pressed', String(performance));
  for (const tab of $('mode-bar').querySelectorAll('[data-mode]')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.mode === mode));
  }
  $('undo').disabled = !undo.length;
  $('redo').disabled = !redo.length;
  $('page-number').textContent = `${pageIndex + 1} / ${song.pages.length}${halfTurn ? state.half ? ' 하' : ' 상' : ''}`;
  $('prev').disabled = !pageIndex && !(halfTurn && state.half);
  $('next').disabled = pageIndex === song.pages.length - 1 && (!halfTurn || state.half);
  $('half').setAttribute('aria-pressed', String(halfTurn));
  renderForm();
  if (tools) renderTools();
  score.render();
}

function renderForm() {
  const { song, activeSection, activeForm } = state;
  const ranges = sectionRanges(song);
  const strip = $('form-strip');
  const position = strip.scrollLeft;
  const nodes = [el('span', '송폼', 'form-title')];
  if (!song.form.length) nodes.push(el('span', '송폼이 비어 있어요'));
  for (const [index, item] of song.form.entries()) {
    if (index) nodes.push(el('span', '–'));
    const active = activeForm === item.id || (!activeForm && item.sectionId && item.sectionId === activeSection);
    const chip = button(formLabel(item, ranges), () => activateForm(item), {
      className: active ? 'current' : 'quiet', pressed: Boolean(active),
    });
    chip.dataset.formId = item.id;
    nodes.push(chip);
  }
  strip.replaceChildren(...nodes);
  strip.scrollLeft = position;
}

function focusForm() {
  const strip = $('form-strip');
  const active = strip.querySelector('.current');
  if (!active) return;
  const outer = strip.getBoundingClientRect();
  const inner = active.getBoundingClientRect();
  if (inner.left < outer.left || inner.right > outer.right) {
    strip.scrollLeft += inner.left - outer.left - (outer.width - inner.width) / 2;
  }
}

function setMode(mode) {
  state.mode = mode;
  score.cancel();
  if (mode === 'measure' && !currentPage().systems.length) state.measureTool = 'system';
  renderEditor();
}

function togglePerformance() {
  state.performance = !state.performance;
  setMode('view');
}

function jump(index, half = 0, relativeY) {
  const changedPage = index !== state.pageIndex;
  state.pageIndex = index;
  state.half = half;
  if (changedPage) {
    state.selectedSystem = state.selectedBar = null;
    if (state.mode === 'measure') state.measureTool = currentPage().systems.length ? 'bar' : 'system';
  }
  score.cancel();
  renderEditor();
  score.position(half, relativeY);
  focusForm();
}

function turn(direction) {
  if (!state.song) return;
  let { pageIndex, half } = state;
  if (state.halfTurn && ((direction > 0 && !half) || (direction < 0 && half))) {
    half = direction > 0 ? 1 : 0;
  } else {
    pageIndex += direction;
    if (!state.song.pages[pageIndex]) return;
    half = state.halfTurn && direction < 0 ? 1 : 0;
  }
  if (state.mode === 'view') {
    const list = measures(state.song);
    const slice = list.filter(m => m.pageIndex === pageIndex && (!state.halfTurn ||
      (m.system.y + m.system.h / 2 >= 0.5 ? 1 : 0) === half));
    const match = direction < 0 ? slice.at(-1) : slice[0];
    if (match) activateAtMeasure(match, false);
    else if (pageIndex !== state.pageIndex) state.activeSection = state.activeForm = null;
  }
  jump(pageIndex, half);
}

function activateAtMeasure(measure, render = true) {
  const list = measures(state.song);
  const index = list.findIndex(item => item.id === measure.id);
  const range = sectionRanges(state.song, list).find(item => item.start <= index && item.end >= index);
  const id = range?.section.id ?? null;
  if (state.activeSection !== id) state.activeForm = null;
  state.activeSection = id;
  if (render) {
    renderEditor(false);
    focusForm();
  }
}

function activateForm(item) {
  state.activeForm = item.id;
  state.activeSection = item.sectionId ?? null;
  if (!item.sectionId) {
    renderEditor(false);
    focusForm();
    return;
  }
  const list = measures(state.song);
  const range = sectionRanges(state.song, list).find(entry => entry.section.id === item.sectionId);
  if (!range) return;
  const measure = list[range.start];
  const half = state.halfTurn && measure.system.y + measure.system.h / 2 >= 0.5 ? 1 : 0;
  jump(measure.pageIndex, half, measure.system.y);
}

function renderTools() {
  const panel = $('tools');
  const previous = panel.scrollTop;
  const horizontal = panel.querySelector('.form-edit')?.scrollLeft ?? 0;
  panel.hidden = state.mode === 'view';
  const tools = {
    measure: measureTools, section: sectionTools, form: formTools, ink: inkTools,
  };
  panel.replaceChildren(...(tools[state.mode]?.() ?? []));
  panel.scrollTop = previous;
  const list = panel.querySelector('.form-edit');
  if (list) list.scrollLeft = horizontal;
}

function measureTools() {
  const selected = currentPage().systems.find(system => system.id === state.selectedSystem);
  const choose = tool => {
    state.measureTool = tool;
    state.selectedBar = null;
    score.cancel();
    renderEditor();
  };
  return [
    row(
      button('보표 줄 추가', () => choose('system'), { pressed: state.measureTool === 'system' }),
      button('마디선 추가 / 선택', () => choose('bar'), { pressed: state.measureTool === 'bar' }),
      button('마디선 삭제', deleteBar, { disabled: !state.selectedBar || !selected?.bars.some(bar => bar.id === state.selectedBar) }),
      button('보표 줄 삭제', deleteSystem, { disabled: !selected }),
      button('첫 마디를 0으로', () => change(() => { state.song.pickup = !state.song.pickup; }), { pressed: state.song.pickup }),
      button('번호 다시 매기기', () => { renderEditor(); notice('쪽과 보표 줄 순서대로 번호를 매겼습니다.'); }),
    ),
    el('p', state.measureTool === 'system'
      ? '한 줄의 악보를 왼쪽 위에서 오른쪽 아래로 감싸세요. 두 모서리를 차례로 터치해도 됩니다.'
      : '보표 줄 안에서 마디선을 터치해 추가하세요. 표시된 마디선을 다시 터치하면 선택됩니다.', 'tool-note'),
  ];
}

function createSystem(a, b) {
  const [left, top] = a.map((value, axis) => Math.min(value, b[axis]));
  const w = Math.abs(a[0] - b[0]);
  const h = Math.abs(a[1] - b[1]);
  if (w < 0.035 || h < 0.006) return notice('보표 한 줄을 위아래로 충분히 감싸 주세요.');
  const page = currentPage();
  if (page.systems.length >= 500) return notice('이 쪽의 보표 줄 표시가 가득 찼습니다.');
  const system = { id: uid(), x: left, y: top, w, h, bars: [] };
  if (page.systems.some(s => s.x < left + w && s.x + s.w > left && s.y < top + h && s.y + s.h > top)) {
    return notice('기존 보표 줄과 겹칩니다.');
  }
  change(() => {
    page.systems.push(system);
    state.selectedSystem = system.id;
    state.selectedBar = null;
    state.measureTool = 'bar';
  });
}

function selectOrAddBar([left, top]) {
  const system = currentPage().systems.find(s => left >= s.x && left <= s.x + s.w && top >= s.y && top <= s.y + s.h);
  if (!system) return notice('먼저 보표 줄 안을 터치하세요.');
  state.selectedSystem = system.id;
  const found = system.bars.find(bar => Math.abs(left - bar.x) < 0.012);
  if (found || left - system.x < 0.012 || system.x + system.w - left < 0.012) {
    state.selectedBar = found?.id ?? null;
    renderEditor();
    return;
  }
  if (system.bars.length >= 500) return notice('이 줄의 마디선 표시가 가득 찼습니다.');
  change(() => {
    const id = uid();
    system.bars.push({ x: left, id });
    system.bars.sort((a, b) => a.x - b.x);
    state.selectedBar = id;
  });
}

function previousRanges() {
  const list = measures(state.song);
  return { list, ranges: sectionRanges(state.song, list) };
}

function deleteBar() {
  const system = currentPage().systems.find(s => s.id === state.selectedSystem);
  if (!system) return;
  change(() => {
    const previous = previousRanges();
    system.bars = system.bars.filter(bar => bar.id !== state.selectedBar);
    state.selectedBar = null;
    repairSections(state.song, previous);
  });
}

function deleteSystem() {
  change(() => {
    const previous = previousRanges();
    currentPage().systems = currentPage().systems.filter(s => s.id !== state.selectedSystem);
    state.selectedSystem = state.selectedBar = null;
    repairSections(state.song, previous);
  });
}

function resetSection() {
  Object.assign(state, { sectionId: null, selection: [], range: '', label: 'Intro', color: COLORS[0] });
}

function measureTap(measure) {
  if (state.mode === 'view') {
    activateAtMeasure(measure);
    return;
  }
  const list = measures(state.song);
  if (state.selection.length !== 1) {
    state.selection = [measure.id];
    state.range = String(measure.number);
  } else {
    state.selection.push(measure.id);
    const numbers = state.selection.map(id => list.find(m => m.id === id)?.number ?? measure.number).sort((a, b) => a - b);
    state.range = numbers.join('-');
  }
  renderEditor();
}

function numbersFromInput() {
  const match = /^\s*(\d+)\s*(?:[-–~]\s*(\d+)\s*)?$/.exec(state.range);
  if (!match) throw new Error('마디 범위를 5-12처럼 입력해 주세요.');
  return [Number(match[1]), Number(match[2] ?? match[1])];
}

function storeSection() {
  try {
    const [first, last] = numbersFromInput();
    if (!state.label.trim()) throw new Error('구간 이름을 입력해 주세요.');
    if (!state.sectionId && state.song.sections.length >= 5000) throw new Error('구간이 가득 찼습니다.');
    const ok = change(() => addSection(state.song, first, last, state.label.trim(), state.color, state.sectionId ?? undefined));
    if (ok) {
      resetSection();
      renderEditor();
    }
  } catch (error) {
    notice(errorMessage(error));
  }
}

function loadSection(range, render = true) {
  const list = measures(state.song);
  const { section, start, end } = range;
  Object.assign(state, {
    sectionId: section.id, label: section.label, color: section.color, selection: [section.first, section.last],
    range: start === end ? String(list[start].number) : `${list[start].number}-${list[end].number}`,
  });
  if (render) renderEditor();
}

function sectionTools() {
  const list = measures(state.song);
  const ranges = sectionRanges(state.song, list);
  const index = ranges.findIndex(range => range.section.id === state.sectionId);
  const selected = ranges[index];
  const next = ranges[index + 1];
  const range = input({ value: state.range, placeholder: '예: 5-12', maxLength: 24 });
  range.addEventListener('input', () => {
    state.range = range.value;
    try {
      const [first, last] = numbersFromInput();
      state.selection = [first, last].map(number => list.find(m => m.number === number)?.id).filter(Boolean);
    } catch { state.selection = []; }
    score.render();
  });
  range.addEventListener('keydown', event => { if (event.key === 'Enter') storeSection(); });
  const custom = input({ value: LABELS.includes(state.label) ? '' : state.label, maxLength: 40, placeholder: '직접 입력' });
  custom.addEventListener('input', () => {
    state.label = custom.value;
    preset.querySelectorAll('button').forEach(chip => chip.setAttribute('aria-pressed', 'false'));
  });
  custom.addEventListener('keydown', event => { if (event.key === 'Enter') storeSection(); });
  const preset = row(...LABELS.map(label => button(label, () => { state.label = label; renderTools(); },
    { pressed: label === state.label })), field('구간 이름', custom, 'tool-field'));
  const entries = el('ul', undefined, 'section-list');
  for (const range of ranges) {
    const item = el('li', undefined, 'section-entry');
    item.style.setProperty('--swatch', range.section.color);
    item.append(button(`${range.section.label} · ${list[range.start].number}–${list[range.end].number}`,
      () => loadSection(range), { pressed: range.section.id === state.sectionId, className: 'quiet' }));
    entries.append(item);
  }
  const operations = selected ? [
    button('새 구간', () => { resetSection(); renderEditor(); }),
    button('나누기', () => splitDialog(selected), { disabled: selected.start === selected.end }),
    button('다음 구간과 합치기', () => mergeSections(selected, next), { disabled: next?.start !== selected.end + 1 }),
    button('구간 삭제', () => change(() => { removeSection(state.song, selected.section.id); resetSection(); }), { className: 'danger' }),
  ] : [];
  return [
    row(field('마디 범위', range, 'tool-field'),
      ...COLORS.map((color, i) => swatch(color, colors[i], state.color === color, () => { state.color = color; renderTools(); })),
      button(selected ? '수정 저장' : '구간 추가', storeSection, { className: 'primary' }), ...operations),
    preset, entries,
  ];
}

function mergeSections(first, second) {
  if (!second || first.end + 1 !== second.start) return;
  change(() => {
    first.section.last = second.section.last;
    for (const item of state.song.form) {
      if (item.sectionId === second.section.id) item.sectionId = first.section.id;
    }
    removeSection(state.song, second.section.id);
    const updated = sectionRanges(state.song).find(range => range.section.id === first.section.id);
    loadSection(updated, false);
  });
}

function splitDialog(range) {
  if (state.song.sections.length >= 5000) return notice('구간이 가득 찼습니다.');
  const list = measures(state.song);
  const min = list[range.start + 1].number;
  const max = list[range.end].number;
  const form = el('form', undefined, 'dialog-form');
  const at = input({ type: 'number', required: true, min, max, value: Math.ceil((min + max) / 2) });
  const label = input({ required: true, maxLength: 40, value: range.section.label });
  const submit = el('button', '나누기', 'primary');
  form.append(field('새 구간의 첫 마디', at), field('새 구간 이름', label), row(submit));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const index = list.findIndex(m => m.number === Number(at.value));
    if (index <= range.start || index > range.end || !label.value.trim()) return;
    const ok = change(() => {
      const id = uid();
      const last = range.section.last;
      range.section.last = list[index - 1].id;
      state.song.sections.push({ id, first: list[index].id, last, label: label.value.trim(), color: range.section.color });
      loadSection(sectionRanges(state.song).find(item => item.section.id === id), false);
    });
    if (ok) closeModal();
  });
  modal('구간 나누기', form);
}

function addFormItem(item) {
  if (state.song.form.length >= 5000) return notice('송폼 항목이 가득 찼습니다.');
  change(() => state.song.form.push({ id: uid(), ...item }));
  const list = $('tools').querySelector('.form-edit');
  if (list) list.scrollLeft = list.scrollWidth;
}

function reorder(id, target) {
  const order = state.song.form;
  const index = order.findIndex(item => item.id === id);
  if (index < 0 || target < 0 || target >= order.length || target === index) return;
  change(() => {
    const [item] = order.splice(index, 1);
    order.splice(target, 0, item);
  });
}

function formDrag(handle, entry, list, id) {
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const pointer = event.pointerId;
    let target = -1;
    handle.setPointerCapture(pointer);
    entry.classList.add('dragging');
    const siblings = [...list.children];
    const move = e => {
      const box = list.getBoundingClientRect();
      if (e.clientX < box.left + 30) list.scrollLeft -= 22;
      if (e.clientX > box.right - 30) list.scrollLeft += 22;
      siblings[target]?.classList.remove('drop-target');
      target = siblings.findIndex(item => e.clientX < item.getBoundingClientRect().right);
      if (target < 0) target = siblings.length - 1;
      if (siblings[target] !== entry) siblings[target]?.classList.add('drop-target');
    };
    const done = e => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', done);
      handle.removeEventListener('pointercancel', done);
      entry.classList.remove('dragging');
      siblings[target]?.classList.remove('drop-target');
      if (e.type === 'pointerup') reorder(id, target);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', done, { once: true });
    handle.addEventListener('pointercancel', done, { once: true });
  });
}

function formTools() {
  const { song } = state;
  const ranges = sectionRanges(song);
  const addText = input({ value: '', maxLength: 80, placeholder: '예: 기도, Key↑' });
  const commitText = () => {
    if (addText.value.trim()) addFormItem({ text: addText.value.trim() });
  };
  addText.addEventListener('keydown', event => { if (event.key === 'Enter') commitText(); });
  const choices = row(...ranges.map(({ section, start, end }) =>
    button(`${section.label} · ${end - start + 1}마디`, () => addFormItem({ sectionId: section.id }))));
  if (!ranges.length) choices.append(el('p', '구간을 만들면 여기에 추가 버튼이 나타납니다.', 'tool-note'));
  choices.append(field('자유 항목', addText, 'tool-field'), button('추가', commitText));
  const list = el('ol', undefined, 'form-edit');
  for (const [index, item] of song.form.entries()) {
    const entry = el('li', undefined, 'form-entry');
    const label = formLabel(item, ranges);
    const name = el('b', label);
    const handle = button('⠿', () => {}, { className: 'icon quiet drag', label: `${label} 끌어서 이동` });
    handle.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const target = index + (event.key === 'ArrowLeft' ? -1 : 1);
      reorder(item.id, target);
      $('tools').querySelectorAll('.drag')[target]?.focus();
    });
    formDrag(handle, entry, list, item.id);
    entry.append(handle, name);
    if (item.sectionId) {
      const showCount = item.count ?? ranges.some(range => range.section.id === item.sectionId && range.section.label === 'Intro');
      entry.append(button('#', () => change(() => { item.count = !showCount; }), {
        className: 'quiet', label: `${label} 마디 수 표시`, pressed: showCount,
      }));
    }
    entry.append(button('×', () => change(() => { song.form = song.form.filter(value => value.id !== item.id); }),
      { className: 'quiet icon', label: `${label} 제거` }));
    list.append(entry);
  }
  return [choices, list];
}

function inkTools() {
  const choose = (key, value) => { state[key] = value; renderEditor(); };
  const tools = [['pen', '펜'], ['highlight', '형광펜'], ['text', '글 메모'], ['eraser', '지우개'], ['cover', '가리기 (흰 펜)']];
  return [
    row(...tools.map(([kind, text]) => button(text, () => choose('inkTool', kind), { pressed: state.inkTool === kind }))),
    row(...INKS.map((ink, index) => swatch(ink, inks[index], state.inkColor === ink, () => choose('inkColor', ink))),
      button('가는 선', () => choose('inkWidth', 0.004), { pressed: state.inkWidth === 0.004 }),
      button('굵은 선', () => choose('inkWidth', 0.009), { pressed: state.inkWidth === 0.009 }),
      button('가린 부분 모두 보이기', () => choose('reveal', !state.reveal), { pressed: state.reveal })),
  ];
}

function placeText(point) {
  if (currentPage().strokes.length >= 10000) return notice('이 쪽의 펜 기록이 가득 찼습니다.');
  const form = el('form', undefined, 'dialog-form');
  const text = input({ required: true, maxLength: 160 });
  form.append(field('메모', text), el('button', '악보에 쓰기', 'primary'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!text.value.trim()) return;
    change(() => currentPage().strokes.push({
      id: uid(), type: 'text', text: text.value.trim(), points: [point], ink: state.inkColor, width: 0.028,
    }));
    closeModal();
  });
  modal('글 메모', form);
}

$('home').addEventListener('click', showLibrary);
$('back').addEventListener('click', showLibrary);
$('settings').addEventListener('click', showSettings);
$('add').addEventListener('click', () => songDialog());
$('import').addEventListener('click', () => $('backup-picker').click());
$('edit-details').addEventListener('click', () => songDialog(state.song));
$('export').addEventListener('click', () => exportDialog([state.song], state.song.title));
$('toggle-view').addEventListener('click', togglePerformance);
$('prev').addEventListener('click', () => turn(-1));
$('next').addEventListener('click', () => turn(1));
$('half').addEventListener('click', () => {
  state.halfTurn = !state.halfTurn;
  state.half = 0;
  renderEditor();
  score.position();
});
$('zoom-out').addEventListener('click', () => score.zoomBy(-0.25));
$('zoom-in').addEventListener('click', () => score.zoomBy(0.25));
$('zoom-reset').addEventListener('click', score.resetZoom);
$('undo').addEventListener('click', () => history(undo, redo));
$('redo').addEventListener('click', () => history(redo, undo));
$('mode-bar').addEventListener('click', event => {
  const mode = event.target.closest('[data-mode]')?.dataset.mode;
  if (mode) setMode(mode);
});

if ('serviceWorker' in navigator) void navigator.serviceWorker.register('./sw.js').catch(console.error);
void showLibrary();
