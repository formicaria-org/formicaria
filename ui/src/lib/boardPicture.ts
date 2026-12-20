/// **A board inside a note, as a still picture** (2026-12-19; `decisions.md#ui`). A board's body is an
/// Excalidraw scene, so an embedded one used to show its JSON. Here the scene is drawn once by
/// Excalidraw's own `exportToSvg`, never with the live canvas: a picture has no toolbar, takes no
/// keys, and cannot be changed by scrolling past it. Pressing it opens the board.
///
/// The drawing code is the whiteboard's own lazy chunk: fetched from this computer, and only when a
/// picture comes near the screen. The frame has the picture's shape before that, so nothing moves.
import { listenChanges } from './ipc';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Element = any;
export interface Scene {
  elements: Element[];
  files: Record<string, unknown>;
  background: string;
}

/** The scene in a board's body; `null` when it is not one. */
export function readScene(body: string): Scene | null {
  if (!body.trim()) return { elements: [], files: {}, background: '#ffffff' };
  try {
    const d = JSON.parse(body);
    if (!d || !Array.isArray(d.elements)) return null;
    const bg = d.appState?.viewBackgroundColor;
    return {
      elements: d.elements.filter((e: Element) => e && typeof e === 'object' && !e.isDeleted),
      files: d.files && typeof d.files === 'object' ? d.files : {},
      background: typeof bg === 'string' && bg ? bg : '#ffffff',
    };
  } catch {
    return null;
  }
}

/** Room left around the drawing, in its own units. */
const PADDING = 16;

/** How wide and high the drawing is, padding included: read off the elements, before any drawing
 *  code is here. A line's corner is its first point, not its top left, so its points are read. */
export function sceneSize(elements: Element[]): { width: number; height: number } {
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const e of elements) {
    const line = Array.isArray(e.points) && e.points.length > 0;
    const xs: number[] = line ? e.points.map((p: number[]) => p[0]) : [0, e.width];
    const ys: number[] = line ? e.points.map((p: number[]) => p[1]) : [0, e.height];
    const [l, r] = [xs.reduce((a, b) => Math.min(a, b)), xs.reduce((a, b) => Math.max(a, b))];
    const [t, b] = [ys.reduce((a, c) => Math.min(a, c)), ys.reduce((a, c) => Math.max(a, c))];
    const [cx, cy] = [(l + r) / 2, (t + b) / 2];
    const [cos, sin] = [Math.cos(e.angle || 0), Math.sin(e.angle || 0)];
    for (const x of [l, r])
      for (const y of [t, b]) {
        const px = e.x + cx + (x - cx) * cos - (y - cy) * sin;
        const py = e.y + cy + (x - cx) * sin + (y - cy) * cos;
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
        [x1, y1] = [Math.min(x1, px), Math.min(y1, py)];
        [x2, y2] = [Math.max(x2, px), Math.max(y2, py)];
      }
  }
  if (x2 < x1) return { width: 4, height: 3 };
  return {
    width: Math.max(1, Math.round(x2 - x1 + 2 * PADDING)),
    height: Math.max(1, Math.round(y2 - y1 + 2 * PADDING)),
  };
}

/** **A picture and nothing else.** A board can come from someone else's vault: what could run, load a
 *  page or lead away is taken out, and an image only from the board's own bytes. */
export function stillOnly(svg: SVGSVGElement): SVGSVGElement {
  for (const e of [...svg.querySelectorAll('script, foreignObject, iframe, metadata')]) e.remove();
  for (const e of [svg, ...svg.querySelectorAll('*')]) {
    for (const a of [...e.attributes]) {
      const href = a.localName === 'href' && !/^\s*(#|data:image\/)/i.test(a.value);
      if (/^on/i.test(a.name) || href) e.removeAttributeNode(a);
    }
  }
  // The whole picture is one button: a link within it would be a second thing under the same press.
  for (const a of [...svg.querySelectorAll('a')]) a.replaceWith(...a.childNodes);
  return svg;
}

async function draw(scene: Scene): Promise<SVGSVGElement> {
  const { exportToSvg, exportToCanvas } = await import('@excalidraw/excalidraw');
  // **The hand-drawn letters are the page's own fonts**, put there by Excalidraw's canvas export of the
  // words alone. Its SVG export would write each font into each picture instead, cut down in a worker.
  const words = scene.elements.filter((e) => e.type === 'text');
  if (words.length)
    await exportToCanvas({
      elements: words,
      files: null,
      getDimensions: () => ({ width: 1, height: 1, scale: 1 }),
    }).catch(() => undefined);
  const svg = await exportToSvg({
    elements: scene.elements,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    files: scene.files as any,
    appState: { exportBackground: false, exportWithDarkMode: false },
    exportPadding: PADDING,
    skipInliningFonts: true,
  });
  return stillOnly(svg);
}

/** The last pictures drawn, so a note drawn again (a sync, an edit elsewhere) shows its boards at once. */
const drawn = new Map<string, { body: string; svg: SVGSVGElement }>();
const KEPT = 8;
function keep(id: string, body: string, svg: SVGSVGElement) {
  drawn.delete(id);
  drawn.set(id, { body, svg });
  for (const old of drawn.keys()) {
    if (drawn.size <= KEPT) break;
    drawn.delete(old);
  }
}

/** The pictures not drawn yet, for `drawBoards`. */
const waiting = new WeakMap<Element, () => Promise<void>>();

/** Runs `then` once `el` is near the screen; at once where nothing can tell (the tests). */
function whenNear(el: HTMLElement, then: () => Promise<void>) {
  if (typeof IntersectionObserver === 'undefined') return void then();
  const seen = new IntersectionObserver(
    (all) => {
      if (all.some((e) => e.isIntersecting)) void go();
    },
    { rootMargin: '800px' },
  );
  const go = () => {
    seen.disconnect();
    waiting.delete(el);
    return then();
  };
  waiting.set(el, go);
  seen.observe(el);
}

/** Every board in `root` drawn, near the screen or not: before it is printed or exported. */
export async function drawBoards(root: HTMLElement): Promise<void> {
  await Promise.all([...root.querySelectorAll('.board-picture')].map((b) => waiting.get(b)?.()));
}

export interface Board {
  id: string;
  title: string;
  body: string;
  open: () => void;
  /** Its body as it is now, asked when something changed. */
  again: () => Promise<string | null>;
}

/** The picture of `board`: a button that opens it. Kept as the board is while it is on the page. */
export function boardPicture(board: Board): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'board-picture';
  button.setAttribute('aria-label', `Open the board ${board.title}`);
  button.title = 'Open the board';
  // In the editor a press would first take the caret to this line, and the picture away with it.
  button.addEventListener('mousedown', (e) => e.preventDefault());
  button.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    board.open();
  });
  const paper = document.createElement('span');
  paper.className = 'board-paper';
  button.append(paper);

  let body = board.body;
  const say = (words: string) => {
    button.style.removeProperty('aspect-ratio');
    button.style.removeProperty('max-width');
    paper.style.removeProperty('background-color');
    button.classList.add('board-said');
    paper.textContent = words;
  };
  const show = () => {
    const mine = body;
    const scene = readScene(mine);
    if (!scene) return say('This board could not be drawn. Press to open it.');
    if (!scene.elements.length) return say('An empty board. Press to draw on it.');
    button.classList.remove('board-said');
    const { width, height } = sceneSize(scene.elements);
    button.style.aspectRatio = `${width} / ${height}`;
    button.style.maxWidth = `${width}px`;
    paper.style.backgroundColor = scene.background;
    const had = drawn.get(board.id);
    if (had?.body === mine) return paper.replaceChildren(had.svg.cloneNode(true));
    whenNear(button, async () => {
      if (body !== mine) return;
      await draw(scene).then(
        (svg) => {
          keep(board.id, mine, svg);
          if (body === mine) paper.replaceChildren(svg.cloneNode(true));
        },
        () => {
          if (body === mine) say('This board could not be drawn. Press to open it.');
        },
      );
    });
  };
  show();

  // **Drawn on elsewhere** (the board open beside this note, another tab, a sync): drawn again here.
  // Asked once things are quiet, since a board's body can be large and every autosave is a change.
  let soon: ReturnType<typeof setTimeout> | undefined;
  let placed = false;
  const stop = listenChanges(() => {
    if (button.isConnected) placed = true;
    else if (placed) return stop();
    clearTimeout(soon);
    soon = setTimeout(async () => {
      const now = button.isConnected ? await board.again().catch(() => null) : null;
      if (now === null || now === body) return;
      body = now;
      show();
    }, 800);
  });
  return button;
}
