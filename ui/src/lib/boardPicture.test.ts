import { beforeEach, describe, expect, it, vi } from 'vitest';

const { exportToSvg, exportToCanvas, changed } = vi.hoisted(() => ({
  exportToSvg: vi.fn(),
  exportToCanvas: vi.fn(async () => null),
  changed: new Set<() => void>(),
}));
vi.mock('@excalidraw/excalidraw', () => ({ exportToSvg, exportToCanvas }));
vi.mock('./ipc', async (real) => ({
  ...(await real<typeof import('./ipc')>()),
  listenChanges: (f: () => void) => {
    changed.add(f);
    return () => changed.delete(f);
  },
}));
import { boardPicture, readScene, sceneSize, stillOnly } from './boardPicture';
import { renderInto } from './render';

const box = { type: 'rectangle', x: 10, y: 20, width: 200, height: 100, angle: 0 };
const scene = (...elements: object[]) => JSON.stringify({ type: 'excalidraw', elements });
const svg = (inner = '<rect/>') => {
  const d = document.createElement('div');
  d.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
  return d.firstElementChild as unknown as SVGSVGElement;
};
let n = 0;
const board = (body: string, more = {}) => ({
  id: `b${n++}`,
  title: 'Plan',
  body,
  open: vi.fn(),
  again: async () => body,
  ...more,
});

beforeEach(() => {
  changed.clear();
  exportToSvg.mockReset().mockImplementation(async () => svg());
  document.body.replaceChildren();
});

describe('reading a board', () => {
  it('leaves out what was deleted, and says when it is no scene', () => {
    expect(readScene(scene(box, { ...box, isDeleted: true }))?.elements).toHaveLength(1);
    expect(readScene('')?.elements).toEqual([]);
    expect(readScene('just words')).toBeNull();
    expect(readScene('{"a":1}')).toBeNull();
  });

  it('knows its shape before it is drawn: lines by their points, turned things by their corners', () => {
    expect(sceneSize([box])).toEqual({ width: 232, height: 132 });
    // An arrow drawn up and to the left: its corner is where it began.
    const arrow = {
      type: 'arrow',
      x: 0,
      y: 0,
      width: 50,
      height: 30,
      points: [
        [0, 0],
        [-50, -30],
      ],
    };
    expect(sceneSize([arrow])).toEqual({ width: 82, height: 62 });
    expect(sceneSize([{ ...box, angle: Math.PI / 2 }])).toEqual({ width: 132, height: 232 });
  });
});

it('keeps a picture only: nothing that runs, loads or leads away', () => {
  const s = stillOnly(
    svg(
      '<a href="https://example.org"><rect onclick="x()"/></a><script>x()</script>' +
        '<foreignObject><iframe src="https://example.org"></iframe></foreignObject>' +
        '<image href="https://example.org/p.png"/><image href="data:image/png;base64,AA"/><use href="#i"/>',
    ),
  );
  expect(s.querySelector('a, script, foreignObject, iframe')).toBeNull();
  expect(s.outerHTML).not.toMatch(/example\.org|onclick/);
  expect(s.querySelector('rect')).not.toBeNull();
  expect(s.querySelectorAll('image')[1].getAttribute('href')).toContain('data:image/png');
  expect(s.querySelector('use')?.getAttribute('href')).toBe('#i');
});

describe('a board embedded in a note', () => {
  it('is a picture that opens the board, never its JSON', async () => {
    const el = document.createElement('div');
    document.body.append(el);
    const b = board(scene(box));
    await renderInto(
      el,
      'Before ![](note:B1) after',
      async () => null,
      undefined,
      async () => ({
        title: 'Plan',
        body: b.body,
        board: { open: b.open, again: b.again },
      }),
    );
    await vi.waitFor(() => expect(el.querySelector('.board-picture svg')).not.toBeNull());
    expect(el.textContent).not.toContain('elements');
    expect(el.querySelector('.note-embed-title')?.textContent).toBe('Plan');
    const button = el.querySelector<HTMLButtonElement>('.board-picture')!;
    expect(button.getAttribute('aria-label')).toBe('Open the board Plan');
    button.click();
    expect(b.open).toHaveBeenCalledOnce();
  });

  it('says so when it is empty or cannot be drawn, and still opens', async () => {
    expect(boardPicture(board(scene())).textContent).toContain('empty board');
    const broken = board('not a scene');
    const el = boardPicture(broken);
    expect(el.textContent).toContain('could not be drawn');
    el.click();
    expect(broken.open).toHaveBeenCalledOnce();
    exportToSvg.mockRejectedValue(new Error('no'));
    const failed = boardPicture(board(scene(box)));
    await vi.waitFor(() => expect(failed.textContent).toContain('could not be drawn'));
  });

  it('is drawn again when the board is, once; the same board again is there at once', async () => {
    let now = scene(box);
    const b = board(now, { again: async () => now });
    const el = boardPicture(b);
    document.body.append(el);
    await vi.waitFor(() => expect(el.querySelector('svg')).not.toBeNull());
    for (const f of changed) f();
    await new Promise((r) => setTimeout(r, 900));
    expect(exportToSvg).toHaveBeenCalledTimes(1); // something else changed
    expect(boardPicture(b).querySelector('svg')).not.toBeNull();
    now = scene(box, { ...box, x: 900 });
    for (const f of changed) f();
    for (const f of changed) f();
    await vi.waitFor(() => expect(exportToSvg).toHaveBeenCalledTimes(2), 3000);
    expect(exportToSvg.mock.calls[1][0].elements).toHaveLength(2);
  });

  it('stops asking once its note is gone', () => {
    const el = boardPicture(board(scene(box)));
    document.body.append(el);
    for (const f of [...changed]) f();
    el.remove();
    for (const f of [...changed]) f();
    expect(changed.size).toBe(0);
  });
});
