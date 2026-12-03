const NOTE = '[A-Ga-g](?:[#b♯♭])?';
const KEY = NOTE + '(?:\\s*(?:minor|major|maj|min|m|장조|단조))?';
const KEY_LABEL = '(?:key(?:\\s+of)?|원키|조성|키|코드)';
const keyEnd = '(?=$|[\\s,.;:)\\]/|–—_-])';
const keyStart = '(?:^|[\\s(\\[.,:;|–—_-])';
const explicitBefore = new RegExp(keyStart + KEY_LABEL + '\\s*(?:[:=：-]\\s*|\\s*)(' + KEY + ')' + keyEnd, 'i');
const explicitAfter = new RegExp(keyStart + '(' + KEY + ')\\s*' + KEY_LABEL + keyEnd, 'i');
const filenameKey = new RegExp('[([]\\s*(' + KEY + ')\\s*[)\\]]|[_-]\\s*(' + KEY + ')\\s*(?=$|[_-])', 'i');
const loneKey = new RegExp('^\\s*(' + KEY + ')\\s*$', 'i');
const chordPattern = /^([A-G](?:[#b♯♭])?)((?:m(?:aj)?|maj|min|sus|add|dim|aug|M|[+°ø-])?(?:\d{1,2})?(?:sus[24]|add[269])?)(?:\/([A-G](?:[#b♯♭])?))?$/;
const clean = text => text.normalize('NFC').trim().replace(/\s+/g, ' ');
const letter = /\p{L}/u;
const credits = /(?:작사|작곡|편곡|역사\s*:|번역\s*:|copyright|all rights reserved|CCLI|\b(?:lyrics|words|music|arranged)\s+(?:by|and music)\b|^[©ⓒ]|^\s*(?:tempo|bpm|capo|카포|page|페이지)\b|[♩♪]\s*=?\s*\d|\bBPM\b|^q\s*=\s*\d)/i;

export function candidate(value, source, confidence) {
  return { value, source, confidence };
}

function normalizeKey(text) {
  const match = /^([A-Ga-g])([#b♯♭]?)(.*)$/i.exec(text.trim());
  if (!match) return '';
  const [, note, accidental, mode] = match;
  const flatOrSharp = accidental.replace('♭', 'b').replace('♯', '#').toLowerCase();
  return note.toUpperCase() + flatOrSharp + (/^(?:m|min|minor|단조)$/i.test(mode.trim()) ? 'm' : '');
}

function explicitKey(text) {
  return explicitBefore.exec(text) || explicitAfter.exec(text);
}

export function fromFilename(name) {
  const base = name.replace(/\.[^.]+$/, '').normalize('NFC')
    .replace(/[_-]+(?=(?:key|키|원키|조성|코드)\b)/gi, ' ');
  const decorated = explicitKey(base) || filenameKey.exec(base);
  const key = decorated && normalizeKey(decorated[1] ?? decorated[2]);
  let title = decorated ? base.replace(decorated[0], ' ') : base;
  title = title.replace(/^\s*(?:\d{1,8}[_. -]+)+/, '').replace(/[_]+/g, ' ');
  const noise = /(?:^|[\s([])(?:악보|score|sheet music|final|최종|수정본|복사본)(?=$|[\s)\]])/gi;
  title = clean(title.replace(noise, ' ').replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/^[\s.-]+|[\s.-]+$/g, ''));
  const generic = /^(?:(?:img|dsc|scan|image|photo|untitled|screenshot|사진|스캔|문서)(?:[\s-]*\d+)*|\d+)$/i;
  return {
    title: title && letter.test(title) && !generic.test(title) ? candidate(title.slice(0, 100), '파일 이름', '보통') : null,
    key: key ? candidate(key, '파일 이름', '높음') : null,
  };
}

function pitch(note) {
  const steps = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const accidental = note[1];
  return (steps[note[0]] + 12 + (accidental === '#' || accidental === '♯' ? 1 :
    accidental === 'b' || accidental === '♭' ? -1 : 0)) % 12;
}

function chordsIn(text) {
  return text.replace(/\s+\/\s+/g, '/').split(/[\s,.;:()[\]{}|–—]+/)
    .map(word => chordPattern.exec(word))
    .filter(Boolean).map(([, note, suffix]) => ({
      pitch: pitch(note),
      spelling: note.replace('♭', 'b').replace('♯', '#'),
      quality: /^(?:dim|°|ø)/i.test(suffix) ? 'dim' :
        /^(?:m(?!aj)|min|-)/.test(suffix) ? 'minor' :
        /^(?:sus|add|aug|\+)/i.test(suffix) ? 'other' : 'major',
    }));
}

export function inferKey(chords) {
  if (chords.length < 3 || new Set(chords.map(chord => chord.pitch)).size < 3) return null;
  const major = [[0, 'major'], [2, 'minor'], [4, 'minor'], [5, 'major'],
    [7, 'major'], [9, 'minor'], [11, 'dim']];
  const minor = [[0, 'minor'], [2, 'dim'], [3, 'major'], [5, 'minor'],
    [7, 'minor'], [8, 'major'], [10, 'major']];
  const scored = [];
  const canon = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  for (let root = 0; root < 12; root++) {
    for (const isMinor of [false, true]) {
      const fit = new Map(isMinor ? minor : major);
      let score = 0;
      let matched = 0;
      for (const [index, chord] of chords.entries()) {
        const degree = (chord.pitch - root + 12) % 12;
        const quality = fit.get(degree);
        const agrees = chord.quality === quality || (quality && chord.quality === 'other') ||
          (isMinor && degree === 7 && chord.quality === 'major');
        if (agrees) matched++;
        score += agrees ? 2 : quality ? -0.4 : -1.6;
        if (degree === 0 && agrees) {
          score += 1.1 + (index === 0 ? 2.6 : 0) + (index === chords.length - 1 ? 3 : 0);
        }
        if (degree === 7 && agrees) score += 0.45;
      }
      const tonic = chords.find(chord => chord.pitch === root);
      scored.push({ score, matched, value: (tonic?.spelling ?? canon[root]) + (isMinor ? 'm' : '') });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const [best, rival] = scored;
  const fit = best.matched / chords.length;
  if (fit < 0.6 || best.score - rival.score < 0.7) return null;
  return candidate(best.value, '코드 추정', fit >= 0.85 && best.score - rival.score >= 2 ? '보통' : '낮음');
}

function chordLine(line) {
  const result = chordsIn(line.text);
  if (!result.length || explicitKey(line.text) || credits.test(line.text)) return [];
  const words = line.text.split(/\s+/).filter(word => /\p{L}/u.test(word));
  // Sparse scores often provide one chord per PDF item. A lyric line needs to be mostly chord tokens.
  return result.length >= Math.max(1, words.length * 0.75) ? result : [];
}

export function fromLines(lines, source, { chordLines = lines, titleLimit = 0.25 } = {}) {
  const ocr = source === '사진 글자 인식';
  const ordered = [...lines].sort((a, b) => a.y - b.y || a.x - b.x);
  const header = ordered.filter(line => line.y <= titleLimit && !credits.test(line.text));
  const titleChoice = header.flatMap(line => {
    const key = explicitKey(line.text);
    const value = clean((key ? line.text.replace(key[0], ' ') : line.text)
      .replace(/\(\s*\)|\[\s*\]/g, ' ').replace(/[\s·:–—-]+$/, ''));
    return value.length >= 1 && value.length <= 100 && letter.test(value) &&
      !loneKey.test(value) && !chordLine(line).length && (!ocr || line.confidence >= 32) ? [{ line, value }] : [];
  }).sort((a, b) => b.line.size - a.line.size || a.line.y - b.line.y)[0];
  const titleLine = titleChoice?.line;
  const confidence = line => !ocr || line.confidence >= 78 ? '높음' :
    line.confidence >= 52 ? '보통' : '낮음';
  const keyLine = ordered.find(line => explicitKey(line.text));
  let key = keyLine ? candidate(normalizeKey(explicitKey(keyLine.text)[1]), source, confidence(keyLine)) : null;
  if (!key && titleLine) {
    const lone = header.find(line => line !== titleLine && Math.abs(line.y - titleLine.y) <= 0.1 &&
      (line.y < titleLine.y || line.y + line.size < 0.23) && Math.abs(line.x - titleLine.x) <= 0.25 &&
      !header.some(other => other !== line && Math.abs(line.y - other.y) < 0.012 && chordLine(other).length) &&
      loneKey.test(line.text) && (!ocr || line.confidence >= 65));
    if (lone) key = candidate(normalizeKey(loneKey.exec(lone.text)[1]), source, '보통');
  }
  const detectedChords = [...chordLines].sort((a, b) => a.y - b.y || a.x - b.x)
    .filter(line => !ocr || line.confidence >= 32)
    .flatMap(line => line === titleLine ? [] : chordLine(line));
  return {
    title: titleLine ? candidate(titleChoice.value, source, confidence(titleLine)) : null,
    key,
    inferred: key ? null : inferKey(detectedChords),
  };
}

export function preferSuggestions(filename, detected) {
  const title = detected.title?.confidence === '낮음' && filename.title ? filename.title : detected.title ?? filename.title;
  return { title, key: detected.key ?? filename.key ?? detected.inferred ?? null };
}
