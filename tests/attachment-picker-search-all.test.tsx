// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskAttachmentPicker } from '../apps/web/src/team/tasks/TaskAttachmentPicker';

// Owner, 13.12: searching «tr» in «Обрати креативи» had no TR_24.mp4 although the explorer did,
// and TR_32 stood above TR_23. The picker showed the first fifty answers, in the server's order.

afterEach(cleanup);

const video = (number: number, labels: string[] = []) => ({
  id: `11111111-1111-4111-8111-${String(number).padStart(12, '0')}`,
  name: `TR_${number}.mp4`,
  teamId: 'team',
  kind: 'file',
  category: 'video',
  parentFolderId: 'drive-turkey',
  labels
});

/** 120 videos as the server might rank them: TR_24, with another tag, is the very last. */
const answers = [
  video(32),
  ...Array.from({ length: 120 }, (_, index) => index + 1)
    .filter(number => number !== 24 && number !== 32)
    .map(number => video(number)),
  video(24, ['another-tag'])
];

function renderPicker(items: ReturnType<typeof video>[], total = items.length) {
  const client = {
    listMaterials: vi.fn(async () => []),
    searchCatalog: vi.fn(async (_team: string, request: { page: number; pageSize: number }) => ({
      items: items.slice((request.page - 1) * request.pageSize, request.page * request.pageSize),
      total
    }))
  };
  render(
    <TaskAttachmentPicker
      teamId="team"
      client={client as never}
      attachedMaterialIds={new Set()}
      onAdd={vi.fn()}
      trigger={open => (
        <button type="button" onClick={open}>
          Open picker
        </button>
      )}
    />
  );
  return client;
}

async function search(word: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: word } });
  await screen.findByRole('button', { name: /TR_1\.mp4/u }, { timeout: 3000 });
}

const shownNames = () =>
  [...document.querySelectorAll('.team-task-picker-item-copy strong')].map(
    name => name.textContent
  );

it('finds every match, beyond the first page and whatever its tag', async () => {
  const client = renderPicker(answers);
  await search('tr');
  expect(screen.getByRole('button', { name: /TR_24\.mp4/u })).toBeTruthy();
  expect(shownNames()).toHaveLength(120);
  expect(client.searchCatalog.mock.calls.map(call => call[1].page)).toEqual([1, 2]);
});

it('lists them by name, counting numbers as people do', async () => {
  renderPicker([video(32), video(10), video(2), video(1), video(23)]);
  await search('tr');
  expect(shownNames()).toEqual(['TR_1.mp4', 'TR_2.mp4', 'TR_10.mp4', 'TR_23.mp4', 'TR_32.mp4']);
});

it('says so when there are more matches than it reads', async () => {
  const client = renderPicker(answers, 5000);
  await search('tr');
  expect(screen.getByRole('status').textContent).toContain('5000');
  expect(client.searchCatalog).toHaveBeenCalledTimes(10);
});

it('offers to ask again when the server did not answer, and the second answer is shown', async () => {
  const client = renderPicker([video(1)]);
  client.searchCatalog.mockRejectedValueOnce(new Error('57014'));
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'tr' } });
  fireEvent.click(
    await screen.findByRole(
      'button',
      { name: /^(Спробувати знову|Try again)$/u },
      { timeout: 3000 }
    )
  );
  expect(await screen.findByRole('button', { name: /TR_1\.mp4/u }, { timeout: 3000 })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^(Спробувати знову|Try again)$/u })).toBeNull();
});

it.each(['at once', 'late'])(
  'dissolves the open folder and its path into an answer that comes %s',
  async when => {
    // The folder's list went and the answer took its place in one frame.
    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      value: vi.fn(() => ({ finished: new Promise(() => undefined), cancel: vi.fn() }))
    });
    // Copies are taken away by a clock of their own: seen as they come, not looked for after.
    const left: HTMLElement[] = [];
    const watch = new MutationObserver(records => {
      for (const { addedNodes } of records)
        for (const node of addedNodes)
          if (node instanceof HTMLElement && node.dataset.autoGhost !== undefined) left.push(node);
    });
    watch.observe(document.body, { childList: true, subtree: true });
    try {
      const client = renderPicker([video(1)]);
      client.listMaterials.mockResolvedValue([video(77)] as never);
      fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
      await screen.findByRole('button', { name: /TR_77\.mp4/u });
      const results = document.querySelector<HTMLElement>('.modal-search-results')!;
      results.scrollTop = 40;
      let answer = () => {};
      if (when === 'late')
        client.searchCatalog.mockImplementationOnce(async () => {
          await new Promise<void>(resolve => (answer = resolve));
          return { items: [video(1)], total: 1 };
        });
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'tr' } });
      if (when === 'late') {
        // The placeholder of a late answer took the folder's place in one frame too.
        await waitFor(() => expect(client.searchCatalog).toHaveBeenCalled(), { timeout: 3000 });
        await waitFor(() => expect(results.textContent).not.toContain('TR_77.mp4'), {
          timeout: 3000
        });
        answer();
      }
      await screen.findByRole('button', { name: /TR_1\.mp4/u }, { timeout: 3000 });
      // Not the first copy: the placeholders dissolved into the folder's list before it.
      const copy = left.find(
        node => node.matches('.modal-search-results') && node.textContent!.includes('TR_77.mp4')
      )!;
      expect(copy).toBeDefined();
      expect(copy.scrollTop).toBe(40);
      expect(copy.hasAttribute('inert')).toBe(true);
      expect(left.some(node => node.matches('.team-task-picker-path.is-leaving'))).toBe(true);
      // The list itself is the same node, already with the answer and at its top.
      expect(document.querySelector('.modal-search-results:not([data-auto-ghost])')).toBe(results);
      expect(results.textContent).toContain('TR_1.mp4');
      expect(results.scrollTop).toBe(0);
    } finally {
      watch.disconnect();
      Reflect.deleteProperty(Element.prototype, 'animate');
    }
  }
);
