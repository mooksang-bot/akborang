export const VERSION = '1.1.0';
export const LABELS = ['Intro', 'A', 'B', 'C', 'Pre-chorus', 'Bridge', 'Interlude', 'Outro', 'Tag', 'Ending'];
export const COLORS = ['#158672', '#4066b8', '#b06b16', '#a93b69', '#7351a6', '#157f9e'];
export const INKS = ['#202633', '#bf263e', '#1855bf'];
export const uid = () => crypto.randomUUID();
export const clamp = (n, min = 0, max = 1) => Math.max(min, Math.min(max, n));

export function newSong(details, pages) {
  return {
    ...details, id: uid(), updated: Date.now(), pages, pickup: false,
    sections: [], form: [],
  };
}

export function measures(song) {
  let number = song.pickup ? 0 : 1;
  return song.pages.flatMap((page, pageIndex) => [...page.systems]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .flatMap(system => {
      const lefts = [{ id: system.id, x: system.x }, ...[...system.bars].sort((a, b) => a.x - b.x)];
      return lefts.map((left, i) => ({
        id: left.id, pageIndex, system, number: number++,
        x: left.x, end: lefts[i + 1]?.x ?? system.x + system.w,
      }));
    }));
}

export function sectionRanges(song, list = measures(song)) {
  const positions = new Map(list.map((m, index) => [m.id, index]));
  return song.sections.flatMap(section => {
    const start = positions.get(section.first);
    const end = positions.get(section.last);
    return start === undefined || end === undefined || start > end ? [] : [{ section, start, end }];
  }).sort((a, b) => a.start - b.start);
}

export function addSection(song, first, last, label, color, id = uid()) {
  const list = measures(song);
  const a = list.findIndex(m => m.number === first);
  const b = list.findIndex(m => m.number === last);
  if (a < 0 || b < a) throw new Error('악보에 있는 마디 번호로 범위를 입력해 주세요.');
  if (sectionRanges(song, list).some(range => range.section.id !== id && range.start <= b && range.end >= a)) {
    throw new Error('이미 구간이 지정된 마디가 포함되어 있습니다.');
  }
  const section = { id, first: list[a].id, last: list[b].id, label, color };
  song.sections = [...song.sections.filter(item => item.id !== id), section];
  return section;
}

export function removeSection(song, id) {
  song.sections = song.sections.filter(section => section.id !== id);
  song.form = song.form.filter(item => item.sectionId !== id);
}

export function repairSections(song, previous) {
  const remaining = new Set(measures(song).map(m => m.id));
  for (const { section, start, end } of previous.ranges) {
    const survivors = previous.list.slice(start, end + 1).filter(m => remaining.has(m.id));
    if (!survivors.length) {
      removeSection(song, section.id);
      continue;
    }
    section.first = survivors[0].id;
    section.last = survivors.at(-1).id;
  }
}

export function formLabel(item, ranges) {
  if (!item.sectionId) return item.text;
  const range = ranges.find(entry => entry.section.id === item.sectionId);
  if (!range) return '';
  const { label } = range.section;
  const short = label === 'Intro' ? 'Int' : label === 'Outro' ? 'Out' : label;
  const count = item.count ?? label === 'Intro';
  return short + (count ? `(${range.end - range.start + 1})` : '');
}
