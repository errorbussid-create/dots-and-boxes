// SVG board. Built once per size, then updated in place so focus is preserved.
const NS = 'http://www.w3.org/2000/svg';
const CELL = 100;
const PAD = 34;

function el(tag, attrs, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  parent?.appendChild(node);
  return node;
}

export function createBoard(svg, size, onMove) {
  const total = size * CELL + PAD * 2;
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${total} ${total}`);
  svg.dataset.size = size;

  const at = (n) => PAD + n * CELL;
  const boxLayer = el('g', {}, svg);
  const edgeLayer = el('g', {}, svg);
  const dotLayer = el('g', { 'aria-hidden': 'true' }, svg);

  const boxes = [];
  for (let r = 0; r < size; r++) {
    boxes.push([]);
    for (let c = 0; c < size; c++) {
      const g = el('g', { class: 'box' }, boxLayer);
      el('rect', { x: at(c) + 7, y: at(r) + 7, width: CELL - 14, height: CELL - 14, rx: 12 }, g);
      const text = el('text', { x: at(c) + CELL / 2, y: at(r) + CELL / 2 }, g);
      boxes[r].push({ g, text });
    }
  }

  const edges = [];
  function addEdge(o, r, c) {
    const x1 = at(c);
    const y1 = at(r);
    const x2 = o === 'h' ? x1 + CELL : x1;
    const y2 = o === 'v' ? y1 + CELL : y1;
    const half = CELL / 2;
    // Diamond-shaped hit area: big enough for thumbs, never overlapping.
    const points = o === 'h'
      ? [[x1, y1], [x1 + half, y1 - half], [x2, y2], [x1 + half, y1 + half]]
      : [[x1, y1], [x1 + half, y1 + half], [x2, y2], [x1 - half, y1 + half]];

    const g = el('g', { class: 'edge', role: 'button', 'data-o': o, 'data-r': r, 'data-c': c }, edgeLayer);
    el('polygon', { class: 'hit', points: points.join(' ') }, g);
    el('line', { class: 'stroke', x1, y1, x2, y2 }, g);
    const label = `${o === 'h' ? 'Horizontal' : 'Vertical'} line, row ${r + 1}, column ${c + 1}`;

    const play = () => {
      if (g.getAttribute('aria-disabled') !== 'true') onMove({ o, r, c });
    };
    g.addEventListener('click', play);
    g.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      play();
    });
    edges.push({ g, o, r, c, label });
  }
  for (let r = 0; r <= size; r++) for (let c = 0; c < size; c++) addEdge('h', r, c);
  for (let r = 0; r < size; r++) for (let c = 0; c <= size; c++) addEdge('v', r, c);

  for (let r = 0; r <= size; r++) {
    for (let c = 0; c <= size; c++) el('circle', { class: 'dot', cx: at(c), cy: at(r), r: 9 }, dotLayer);
  }

  return {
    size,
    /** `initials` label claimed boxes so ownership never relies on colour alone. */
    update(game, { canMove, initials }) {
      svg.classList.toggle('playable', canMove);
      svg.dataset.turn = game.turn;
      for (const { g, o, r, c, label } of edges) {
        const owner = game[o][r][c];
        const drawn = owner !== null;
        const isLast = game.last?.o === o && game.last.r === r && game.last.c === c;
        g.setAttribute('class', `edge${drawn ? ` drawn p${owner}` : ''}${isLast ? ' last' : ''}`);
        g.setAttribute('aria-disabled', String(drawn || !canMove));
        g.setAttribute('aria-label', drawn ? `${label}, drawn` : label);
        g.setAttribute('tabindex', !drawn && canMove ? '0' : '-1');
      }
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          const owner = game.boxes[r][c];
          boxes[r][c].g.setAttribute('class', owner === null ? 'box' : `box claimed p${owner}`);
          boxes[r][c].text.textContent = owner === null ? '' : initials[owner];
        }
      }
    },
  };
}
