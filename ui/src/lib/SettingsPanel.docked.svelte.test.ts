// **Settings beside the page, never over it** (`decisions.md` 2026-11-29; the owner: *"if I press on
// a setting it obfuscates the main open page behind"*, then *"fix it also on the phone"*). Opened over
// a page, Settings draws no backdrop and is docked: at the right on a wide screen, a sheet over the
// lower part of a phone's screen, made taller and shorter by its own button. Layout itself is
// measured in the real browser and the phone's emulator (`usability-check`, `phone-media-check`).
import { render, screen, fireEvent } from '@testing-library/svelte';
import { expect, it } from 'vitest';
import SettingsPanel from './SettingsPanel.svelte';

const props = {
  onclose: () => {},
  onnewvault: () => {},
  layout: 'auto' as const,
  onlayout: () => {},
  columns: 2,
  oncolumns: () => {},
  theme: 'system' as const,
  ontheme: () => {},
  onkeyschanged: () => {},
  commands: [],
};

it('over a page: no backdrop, docked, and the sheet grows and shrinks on its own button', async () => {
  const { container } = render(SettingsPanel, props as never);
  expect(screen.queryByRole('button', { name: 'close settings' })).toBeNull();
  const overlay = container.querySelector('.settings-overlay')!;
  expect(overlay.classList.contains('docked')).toBe(true);
  const panel = screen.getByRole('dialog', { name: 'settings' });
  expect(panel.classList.contains('tall')).toBe(false);
  await fireEvent.click(screen.getByRole('button', { name: 'make settings taller' }));
  expect(panel.classList.contains('tall')).toBe(true);
  await fireEvent.click(screen.getByRole('button', { name: 'make settings shorter' }));
  expect(panel.classList.contains('tall')).toBe(false);
});

it('as a page of its own: not docked, and no button to grow', () => {
  const { container } = render(SettingsPanel, { ...props, page: true } as never);
  expect(container.querySelector('.settings-overlay.docked')).toBeNull();
  expect(screen.queryByRole('button', { name: /make settings/ })).toBeNull();
});
