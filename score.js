import { clamp, measures, sectionRanges, uid } from './model.js';

const ns = 'http://www.w3.org/2000/svg';
const W = 1000;
const $ = id => document.getElementById(id);

function svg(tag, attributes, text) {
  const element = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function distanceToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx ** 2 + dy ** 2 || 1));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export function mountScore(getState, actions) {
  const scroll = $('score-scroll');
  const sheet = $('sheet');
  const image = $('score-image');
  const overlay = $('overlay');
  const ink = $('ink-layer');
  const mark = $('mark-layer');
  const preview = $('preview-layer');
  let displayedBlob;
  let imageURL;
  let zoom = 1;
  let height = W;
  let running;
  let pinch;
  let touch;
  let touchCorner;

  const page = () => getState().song?.pages[getState().pageIndex];
  const y = value => value * height;
  const x = value => value * W;

  function baseWidth() {
    return Math.max(1, Math.min(900, scroll.clientWidth - 18));
  }

  function layout() {
    sheet.style.setProperty('--sheet-width', `${baseWidth() * zoom}px`);
    scroll.dataset.zoomed = String(zoom > 1);
    const { halfTurn } = getState();
    const extra = halfTurn ? Math.max(0, scroll.clientHeight - sheet.offsetHeight / 2 - 8) : 0;
    scroll.style.paddingBottom = `${Math.max(9, extra)}px`;
    $('zoom-reset').textContent = `${Math.round(zoom * 100)}%`;
    $('zoom-out').disabled = zoom <= 1;
    $('zoom-in').disabled = zoom >= 4;
  }

  function setZoom(value, cx, cy) {
    const previous = sheet.getBoundingClientRect();
    const viewport = scroll.getBoundingClientRect();
    cx ??= viewport.x + viewport.width / 2;
    cy ??= viewport.y + viewport.height / 2;
    const px = (cx - previous.x) / previous.width;
    const py = (cy - previous.y) / previous.height;
    zoom = clamp(value, 1, 4);
    layout();
    const rect = sheet.getBoundingClientRect();
    scroll.scrollLeft += rect.x + rect.width * px - cx;
    scroll.scrollTop += rect.y + rect.height * py - cy;
  }

  function point(clientX, clientY) {
    const rect = sheet.getBoundingClientRect();
    return [clamp((clientX - rect.x) / rect.width), clamp((clientY - rect.y) / rect.height)];
  }

  function inkNode(stroke) {
    const { points, type } = stroke;
    if (type === 'text') {
      const [left, top] = points[0];
      return svg('text', {
        x: x(left), y: y(top), fill: stroke.ink, 'font-size': x(stroke.width),
        'font-weight': 700, 'dominant-baseline': 'hanging',
      }, stroke.text);
    }
    const coords = points.map(([a, b]) => `${x(a).toFixed(2)},${y(b).toFixed(2)}`);
    if (coords.length === 1) coords.push(`${x(points[0][0]) + 0.01},${y(points[0][1])}`);
    return svg('polyline', {
      points: coords.join(' '), fill: 'none', stroke: stroke.ink,
      'stroke-width': x(stroke.width), 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      opacity: type === 'highlight' ? 0.34 : 1,
    });
  }

  function redrawInk() {
    const current = page();
    if (!current) return;
    const { reveal } = getState();
    ink.replaceChildren(...current.strokes.filter(stroke =>
      (stroke.type !== 'cover' || !reveal) && !running?.erased?.has(stroke.id)).map(inkNode));
  }

  function renderMarks() {
    const { song, pageIndex, mode, selectedSystem, selectedBar, selection, activeSection } = getState();
    const list = measures(song);
    const ranges = sectionRanges(song, list);
    const positions = new Map(list.map((m, i) => [m.id, i]));
    const rangesBySystem = new Map();
    const local = list.filter(m => m.pageIndex === pageIndex);
    const nodes = [];
    const selecting = selection.length ? selection.map(id => positions.get(id)).filter(i => i !== undefined) : [];
    for (const m of local) {
      if (!rangesBySystem.has(m.system.id)) rangesBySystem.set(m.system.id, []);
      rangesBySystem.get(m.system.id).push(m);
    }

    for (const group of rangesBySystem.values()) {
      const system = group[0].system;
      const top = y(system.y);
      if (mode === 'measure') {
        const active = system.id === selectedSystem;
        nodes.push(svg('rect', {
          x: x(system.x), y: top, width: x(system.w), height: y(system.h),
          fill: '#297d65', 'fill-opacity': active ? 0.12 : 0.035,
          stroke: '#297d65', 'stroke-width': active ? 3 : 1.4, 'stroke-dasharray': active ? 'none' : '5 4',
        }));
      }
      for (const range of ranges) {
        const first = Math.max(range.start, positions.get(group[0].id));
        const last = Math.min(range.end, positions.get(group.at(-1).id));
        if (last < first) continue;
        const active = range.section.id === activeSection;
        const start = x(list[first].x);
        const end = x(list[last].end);
        if (active && mode === 'view') {
          nodes.push(svg('rect', {
            x: start, y: top, width: end - start, height: y(system.h),
            fill: range.section.color, 'fill-opacity': 0.095,
            stroke: range.section.color, 'stroke-opacity': 0.7, 'stroke-width': 2,
          }));
        }
        const labelY = top >= 45 ? top - 44 : top;
        nodes.push(svg('rect', {
          x: start, y: labelY, width: end - start, height: 23, rx: 4,
          fill: range.section.color, 'fill-opacity': active ? 0.47 : 0.25,
        }));
        const label = svg('text', {
          x: start + 5, y: labelY + 16, fill: '#182421', 'font-weight': 750, 'font-size': 15,
        }, range.section.label);
        const clipId = `label-${first}`;
        const clip = svg('clipPath', { id: clipId });
        clip.append(svg('rect', { x: start, y: labelY, width: end - start, height: 23 }));
        label.setAttribute('clip-path', `url(#${clipId})`);
        nodes.push(clip, label);
      }

      for (const [index, m] of group.entries()) {
        const position = positions.get(m.id);
        if (mode === 'section' && selecting.length && position >= Math.min(...selecting) && position <= Math.max(...selecting)) {
          nodes.push(svg('rect', {
            x: x(m.x), y: top, width: x(m.end - m.x), height: y(system.h),
            fill: '#16866d', 'fill-opacity': 0.19, stroke: '#16866d', 'stroke-width': 2,
          }));
        }
        if (mode === 'measure' && index) {
          nodes.push(svg('line', {
            x1: x(m.x), x2: x(m.x), y1: top, y2: top + y(system.h),
            stroke: m.id === selectedBar ? '#bb243a' : '#28725d', 'stroke-width': m.id === selectedBar ? 4 : 2.2,
          }));
        }
        nodes.push(svg('text', {
          x: x(m.x) + 3, y: Math.max(14, top - 4),
          fill: '#163d32', stroke: '#fff', 'stroke-width': 3, 'paint-order': 'stroke',
          'font-weight': 700, 'font-size': 15,
        }, m.number));
      }
    }
    mark.replaceChildren(...nodes);
  }

  function render() {
    const current = page();
    if (!current) {
      image.removeAttribute('src');
      if (imageURL) URL.revokeObjectURL(imageURL);
      displayedBlob = imageURL = undefined;
      return;
    }
    const { mode, pageIndex } = getState();
    sheet.dataset.mode = mode;
    scroll.dataset.mode = mode;
    if (displayedBlob !== current.blob) {
      if (imageURL) URL.revokeObjectURL(imageURL);
      displayedBlob = current.blob;
      imageURL = URL.createObjectURL(current.blob);
      height = W * current.height / current.width;
      image.width = current.width;
      image.height = current.height;
      image.alt = `악보 ${pageIndex + 1}쪽`;
      image.src = imageURL;
      overlay.setAttribute('viewBox', `0 0 ${W} ${height}`);
    }
    layout();
    redrawInk();
    renderMarks();
    showPreview();
  }

  function showPreview() {
    preview.replaceChildren();
    const corners = running?.kind === 'system' ? [running.start, running.last] :
      touchCorner ? [touchCorner, touchCorner] : null;
    if (corners) {
      const [a, b] = corners;
      preview.append(svg('rect', {
        x: x(Math.min(a[0], b[0])), y: y(Math.min(a[1], b[1])),
        width: Math.max(8, x(Math.abs(a[0] - b[0]))), height: Math.max(8, y(Math.abs(a[1] - b[1]))),
        fill: '#297d6550', stroke: '#246655', 'stroke-width': 3, 'stroke-dasharray': '6 4',
      }));
    }
    if (running?.stroke) preview.append(inkNode(running.stroke));
  }

  function tap(location, clientX) {
    const { song, mode, pageIndex, measureTool } = getState();
    if (!song) return;
    if (mode === 'measure' && measureTool === 'system') {
      if (touchCorner) {
        const first = touchCorner;
        touchCorner = undefined;
        actions.system(first, location);
      } else {
        touchCorner = location;
        actions.notice('오른쪽 아래 모서리를 터치하세요.');
      }
      showPreview();
      return;
    }
    if (mode === 'measure') {
      actions.bar(location);
      return;
    }
    if (mode === 'view' && zoom === 1) {
      const rect = scroll.getBoundingClientRect();
      const ratio = (clientX - rect.x) / rect.width;
      if (ratio < 0.12 || ratio > 0.88) {
        if (clientX >= rect.x && clientX <= rect.right) actions.turn(ratio < 0.12 ? -1 : 1);
        return;
      }
    }
    if (mode === 'view' || mode === 'section') {
      const list = measures(song);
      const hit = list.find(m => m.pageIndex === pageIndex && location[0] >= m.x &&
        location[0] <= m.end && location[1] >= m.system.y - 44 / height &&
        location[1] <= m.system.y + m.system.h);
      if (hit) actions.measureTap(hit);
    }
  }

  function eraseAt(location, gesture) {
    const target = [x(location[0]), y(location[1])];
    for (const stroke of page().strokes) {
      if (gesture.erased.has(stroke.id) || (getState().reveal && stroke.type === 'cover')) continue;
      const points = stroke.points.map(([a, b]) => [x(a), y(b)]);
      const radius = 13 + x(stroke.width) / 2;
      const [left, top] = points[0];
      const hit = stroke.type === 'text'
        ? target[0] >= left - radius && target[0] <= left + x(stroke.width) * stroke.text.length + radius &&
          Math.abs(target[1] - top - x(stroke.width) / 2) <= radius
        : points.some((value, i) => distanceToSegment(target, points[i - 1] ?? value, value) <= radius);
      if (hit) {
        gesture.erased.add(stroke.id);
        gesture.inkDirty = true;
      }
    }
  }

  overlay.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' || event.button !== 0 || running || !page()) return;
    const state = getState();
    const start = point(event.clientX, event.clientY);
    if (state.mode === 'ink' && state.inkTool === 'text') {
      actions.text(start);
      return;
    }
    const kind = state.mode === 'ink' ? state.inkTool
      : state.mode === 'measure' && state.measureTool === 'system' ? 'system' : 'tap';
    running = { id: event.pointerId, kind, start, last: start };
    if (['pen', 'highlight', 'cover'].includes(kind)) {
      const stroke = { id: uid(), type: kind, points: [start], ink: state.inkColor, width: state.inkWidth };
      if (kind === 'highlight') Object.assign(stroke, { ink: '#ffce45', width: 0.022 });
      if (kind === 'cover') Object.assign(stroke, { ink: '#ffffff', width: state.inkWidth * 5 });
      running.stroke = stroke;
    }
    if (kind === 'eraser') {
      running.erased = new Set();
      eraseAt(start, running);
      if (running.inkDirty) redrawInk();
    }
    try { overlay.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
    event.preventDefault();
    showPreview();
  });

  function movePointer(event) {
    if (running?.id !== event.pointerId) return;
    const events = event.getCoalescedEvents?.() ?? [];
    for (const sample of events.length ? events : [event]) {
      const location = point(sample.clientX, sample.clientY);
      if (running.stroke && running.stroke.points.length < 20000 &&
          Math.hypot(x(location[0] - running.last[0]), y(location[1] - running.last[1])) >= 1) {
        running.stroke.points.push(location);
      }
      if (running.erased) {
        const distance = Math.hypot(x(location[0] - running.last[0]), y(location[1] - running.last[1]));
        const steps = Math.max(1, Math.ceil(distance / 12));
        for (let i = 1; i <= steps; i++) eraseAt(location.map((item, axis) =>
          running.last[axis] + (item - running.last[axis]) * i / steps), running);
      }
      running.last = location;
    }
    if (running.inkDirty) {
      redrawInk();
      running.inkDirty = false;
    }
    showPreview();
  }

  overlay.addEventListener('pointermove', movePointer);
  overlay.addEventListener('pointerup', event => {
    if (running?.id !== event.pointerId) return;
    movePointer(event);
    const gesture = running;
    running = undefined;
    showPreview();
    if (gesture.kind === 'system') {
      if (Math.abs(gesture.start[0] - gesture.last[0]) < 0.015 &&
          Math.abs(gesture.start[1] - gesture.last[1]) < 0.01) tap(gesture.last, event.clientX);
      else {
        touchCorner = undefined;
        actions.system(gesture.start, gesture.last);
      }
    } else if (gesture.stroke) actions.stroke(gesture.stroke);
    else if (gesture.erased?.size) actions.erase(gesture.erased);
    else if (gesture.kind === 'tap') tap(gesture.last, event.clientX);
  });
  function cancelPointer() {
    if (!running) return;
    running = undefined;
    redrawInk();
    showPreview();
  }
  overlay.addEventListener('pointercancel', cancelPointer);
  overlay.addEventListener('lostpointercapture', cancelPointer);

  function center(touches) {
    const [a, b] = touches;
    return {
      cx: (a.clientX + b.clientX) / 2,
      cy: (a.clientY + b.clientY) / 2,
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    };
  }

  const fingers = touches => Array.from(touches).filter(item => item.touchType !== 'stylus');
  scroll.addEventListener('touchstart', event => {
    const items = fingers(event.touches);
    if (items.length === 2) {
      event.preventDefault();
      const rect = sheet.getBoundingClientRect();
      const { cx, cy, distance } = center(items);
      pinch = { zoom, distance, px: (cx - rect.x) / rect.width, py: (cy - rect.y) / rect.height };
      touch = undefined;
    } else if (items.length === 1) {
      const item = items[0];
      const onSheet = sheet.contains(event.target);
      const { mode } = getState();
      touch = {
        id: item.identifier, x: item.clientX, y: item.clientY, time: performance.now(), sheet: onSheet,
        manualPan: onSheet && (mode === 'ink' || mode === 'measure'),
        scrollX: scroll.scrollLeft, scrollY: scroll.scrollTop,
      };
    }
  }, { passive: false });

  scroll.addEventListener('touchmove', event => {
    const items = fingers(event.touches);
    if (pinch && items.length === 2) {
      event.preventDefault();
      const { cx, cy, distance } = center(items);
      zoom = clamp(pinch.zoom * distance / (pinch.distance || 1), 1, 4);
      layout();
      const rect = sheet.getBoundingClientRect();
      scroll.scrollLeft += rect.x + rect.width * pinch.px - cx;
      scroll.scrollTop += rect.y + rect.height * pinch.py - cy;
    } else if (touch?.manualPan && items.length === 1 && items[0].identifier === touch.id) {
      const dx = items[0].clientX - touch.x;
      const dy = items[0].clientY - touch.y;
      if (!touch.panning && Math.hypot(dx, dy) < 9) return;
      touch.panning = true;
      event.preventDefault();
      scroll.scrollLeft = touch.scrollX - dx;
      scroll.scrollTop = touch.scrollY - dy;
    }
  }, { passive: false });

  scroll.addEventListener('touchend', event => {
    if (pinch) {
      if (fingers(event.touches).length === 0) pinch = undefined;
      return;
    }
    if (!touch) return;
    const item = fingers(event.changedTouches).find(entry => entry.identifier === touch.id);
    if (!item) return;
    const previous = touch;
    touch = undefined;
    if (previous.panning) return;
    const dx = item.clientX - previous.x;
    const dy = item.clientY - previous.y;
    const { mode } = getState();
    if (mode === 'view' && zoom === 1 && Math.abs(dx) > 55 && Math.abs(dx) > 1.6 * Math.abs(dy)) {
      actions.turn(dx < 0 ? 1 : -1);
    } else if (mode !== 'ink' && Math.hypot(dx, dy) < 12 && performance.now() - previous.time < 450) {
      if (previous.sheet || mode === 'view') tap(point(item.clientX, item.clientY), item.clientX);
    }
  }, { passive: true });
  scroll.addEventListener('touchcancel', () => { touch = pinch = undefined; });
  scroll.addEventListener('pointerup', event => {
    if (event.target !== scroll || event.pointerType === 'touch' || event.button !== 0 || getState().mode !== 'view') return;
    tap(point(event.clientX, event.clientY), event.clientX);
  });
  scroll.addEventListener('keydown', event => {
    if (getState().mode !== 'view' || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    actions.turn(event.key === 'ArrowLeft' ? -1 : 1);
  });

  new ResizeObserver(() => { if (page()) layout(); }).observe(scroll);

  return {
    render,
    zoomBy: step => setZoom(zoom + step),
    resetZoom: () => setZoom(1),
    position(half = 0, relativeY) {
      layout();
      scroll.scrollLeft = 0;
      scroll.scrollTop = relativeY === undefined ? half * sheet.offsetHeight / 2
        : Math.max(0, relativeY * sheet.offsetHeight - scroll.clientHeight * 0.15);
    },
    cancel() {
      touchCorner = undefined;
      cancelPointer();
      showPreview();
    },
  };
}
