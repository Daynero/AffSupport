// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MATERIAL_NOTE_MAX, normalizeMaterialMetadataPatch } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { MaterialNoteBlock, MaterialNoteDialog } from '../apps/web/src/team/materials/MaterialNote';
import {
  keepNoteDraft,
  noteDraft,
  resetMaterialNotes
} from '../apps/web/src/team/materials/materialNotes';

/**
 * A note on a file (024): shown in the details card, edited in place or from a menu, and kept in
 * Soty only.
 */

const TEAM = '24000000-0000-4000-8000-000000000001';
const FILE = '24000000-0000-4000-8000-000000000003';

function client(initial: string | null) {
  let stored = initial;
  return {
    getMaterialNote: vi.fn(async () => stored),
    setMaterialNote: vi.fn(async (_team: string, _file: string, note: string) => {
      stored = note.trim() === '' ? null : note.trim();
      return stored;
    })
  };
}

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  resetMaterialNotes();
  localStorage.clear();
});

describe('a file’s note', () => {
  it('shows the note in the card with its line breaks, and edits it in place', async () => {
    const notes = client('For the Poland launch\nkeep the hook short');
    render(
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={FILE} canEdit client={notes} />
      </ToastProvider>
    );
    const text = await screen.findByText(/For the Poland launch/);
    expect(text.textContent).toBe('For the Poland launch\nkeep the hook short');

    fireEvent.click(screen.getByRole('button', { name: 'Edit the note' }));
    const field = screen.getByRole('textbox', { name: 'Note' });
    fireEvent.change(field, { target: { value: 'Ran on v31-434' } });
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true });

    await waitFor(() =>
      expect(notes.setMaterialNote).toHaveBeenCalledWith(TEAM, FILE, 'Ran on v31-434')
    );
    expect(await screen.findByText('Ran on v31-434')).toBeTruthy();
  });

  it('says it is being read, without taking any room, so a card can wait for it', async () => {
    let answer!: (note: string | null) => void;
    const notes = {
      getMaterialNote: vi.fn(() => new Promise<string | null>(resolve => (answer = resolve))),
      setMaterialNote: vi.fn()
    };
    const { container } = render(
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={FILE} canEdit client={notes} />
      </ToastProvider>
    );
    const mark = container.querySelector<HTMLElement>('.team-material-note-pending')!;
    expect(mark.hidden).toBe(true);
    expect(mark.getAttribute('aria-busy')).toBe('true');
    await waitFor(() => expect(notes.getMaterialNote).toHaveBeenCalled());
    answer(null);
    await screen.findByRole('button', { name: 'Add a note' });
    expect(container.querySelector('.team-material-note-pending')).toBeNull();
  });

  it('offers to add a note only to someone who may write one', async () => {
    const notes = client(null);
    const { rerender } = render(
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={FILE} canEdit={false} client={notes} />
      </ToastProvider>
    );
    await waitFor(() => expect(notes.getMaterialNote).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull();

    rerender(
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={FILE} canEdit client={notes} />
      </ToastProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add a note' }));
    expect(screen.getByRole('textbox', { name: 'Note' })).toBeTruthy();
  });

  it('keeps the words typed for one file while another is looked at', async () => {
    const OTHER = '24000000-0000-4000-8000-000000000004';
    const notes = client(null);
    const card = (materialId: string) => (
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={materialId} canEdit client={notes} />
      </ToastProvider>
    );
    const { rerender } = render(card(FILE));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a note' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), {
      target: { value: 'Half a thought' }
    });

    rerender(card(OTHER));
    expect(await screen.findByRole('button', { name: 'Add a note' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull();

    rerender(card(FILE));
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Note' });
    expect(field.value).toBe('Half a thought');
    // The list keeps the focus: the arrows go on to the next file.
    expect(document.activeElement).not.toBe(field);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(card(OTHER));
    rerender(card(FILE));
    expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull();
    expect(notes.setMaterialNote).not.toHaveBeenCalled();
  });

  /** Words typed over «Old» and left; by the time they are looked at again it says `now`. */
  const leftOver = async (now: string | null) => {
    const OTHER = '24000000-0000-4000-8000-000000000004';
    const notes = client('Old');
    const card = (materialId: string, revision = 0) => (
      <ToastProvider>
        <MaterialNoteBlock
          teamId={TEAM}
          materialId={materialId}
          canEdit
          revision={revision}
          client={notes}
        />
      </ToastProvider>
    );
    const { rerender } = render(card(FILE));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the note' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'Mine' } });
    rerender(card(OTHER));
    await screen.findByRole('button', { name: 'Edit the note' });
    await notes.setMaterialNote(TEAM, FILE, now ?? '');
    notes.setMaterialNote.mockClear();
    rerender(card(FILE, 1));
    return notes;
  };
  const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Note' });

  it('shows both notes when somebody else wrote one over the words left unsaved', async () => {
    const notes = await leftOver('Theirs');
    expect(await screen.findByText('Somebody else changed this note')).toBeTruthy();
    expect(screen.getByText('Theirs')).toBeTruthy();
    expect(field().value).toBe('Mine');
    // The usual way to save answers nothing here.
    fireEvent.keyDown(field(), { key: 'Enter', metaKey: true });
    expect(notes.setMaterialNote).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(notes.setMaterialNote).toHaveBeenCalledWith(TEAM, FILE, 'Mine'));
    expect(await screen.findByRole('button', { name: 'Edit the note' })).toBeTruthy();
    expect(screen.getByText('Mine')).toBeTruthy();
  });

  it('lets the newer note stand, even one that was emptied', async () => {
    const notes = await leftOver(null);
    expect(await screen.findByText('Note removed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Take their version' }));
    expect(await screen.findByRole('button', { name: 'Add a note' })).toBeTruthy();
    expect(notes.setMaterialNote).not.toHaveBeenCalled();
  });

  it('asks about words that do not say what they were typed over', async () => {
    keepNoteDraft(TEAM, FILE, { text: 'Mine', over: '' });
    const notes = client('Theirs');
    render(
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={FILE} canEdit client={notes} />
      </ToastProvider>
    );
    expect(await screen.findByText('Somebody else changed this note')).toBeTruthy();
    expect(field().value).toBe('Mine');
    fireEvent.click(screen.getByRole('button', { name: 'Take their version' }));
    expect(await screen.findByText('Theirs')).toBeTruthy();
    expect(notes.setMaterialNote).not.toHaveBeenCalled();
  });

  it('asks before an emptied note an earlier build kept comes back', async () => {
    keepNoteDraft(TEAM, FILE, { text: '', over: '\0' });
    const notes = client('Theirs');
    render(
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={FILE} canEdit client={notes} />
      </ToastProvider>
    );
    expect(await screen.findByText('Somebody else changed this note')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    expect(await screen.findByRole('button', { name: 'Add a note' })).toBeTruthy();
    expect(notes.setMaterialNote).toHaveBeenCalledWith(TEAM, FILE, '');
  });

  it('holds what was typed after the save that is still on its way', async () => {
    const OTHER = '24000000-0000-4000-8000-000000000004';
    const notes = client(null);
    let saved!: () => void;
    notes.setMaterialNote.mockImplementationOnce(
      (_team, _file, note) => new Promise(resolve => (saved = () => resolve(note)))
    );
    const card = (materialId: string) => (
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={materialId} canEdit client={notes} />
      </ToastProvider>
    );
    const { rerender } = render(card(FILE));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a note' }));
    fireEvent.change(field(), { target: { value: 'Half' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved).toBeTruthy());
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true);
    rerender(card(OTHER));
    await screen.findByRole('button', { name: 'Add a note' });
    rerender(card(FILE));
    fireEvent.change(field(), { target: { value: 'Half and more' } });
    await act(async () => saved());
    expect(field().value).toBe('Half and more');
    expect(noteDraft(TEAM, FILE)?.text).toBe('Half and more');
    keepNoteDraft(TEAM, FILE, null);
  });

  it('asks when the note changed under an open editor, and is read only as it is saved', async () => {
    const notes = client('Old');
    render(
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={FILE} canEdit client={notes} />
      </ToastProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the note' }));
    fireEvent.change(field(), { target: { value: 'Mine' } });
    await notes.setMaterialNote(TEAM, FILE, 'Theirs');
    notes.setMaterialNote.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Somebody else changed this note')).toBeTruthy();
    expect(screen.getByText('Theirs')).toBeTruthy();
    expect(field().value).toBe('Mine');
    expect(notes.setMaterialNote).not.toHaveBeenCalled();
    // Answered, so that no kept words open in the next test.
    fireEvent.click(screen.getByRole('button', { name: 'Take their version' }));
  });

  it('shows one text in two open editors, and neither takes the words of the other away', async () => {
    const notes = client('Old');
    const both = (dialog: boolean) => (
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={FILE} canEdit client={notes} />
        {dialog && (
          <MaterialNoteDialog
            teamId={TEAM}
            materialId={FILE}
            name="IN 40.mp4"
            canEdit
            client={notes}
            onClose={() => undefined}
          />
        )}
      </ToastProvider>
    );
    const { rerender } = render(both(false));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the note' }));
    const card = field();
    rerender(both(true));
    const dialog = await waitFor(() => {
      const found = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.change(dialog, { target: { value: 'From the dialog ' } });
    expect(card.value).toBe('From the dialog ');
    // Given up in the dialog, the words stay in the card, and typing goes on there after them.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(card.value).toBe('From the dialog ');
    rerender(both(false));
    fireEvent.change(card, { target: { value: 'From the dialog and the card' } });
    expect(noteDraft(TEAM, FILE)).toEqual({ text: 'From the dialog and the card', over: 'Old' });
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(notes.setMaterialNote).toHaveBeenCalledWith(TEAM, FILE, 'From the dialog and the card')
    );
    expect(await screen.findByRole('button', { name: 'Edit the note' })).toBeTruthy();
    expect(noteDraft(TEAM, FILE)).toBeUndefined();
  });

  it('a save from the dialog shows in the card at once', async () => {
    const notes = client(null);
    render(
      <ToastProvider>
        <MaterialNoteBlock teamId={TEAM} materialId={FILE} canEdit client={notes} />
        <MaterialNoteDialog
          teamId={TEAM}
          materialId={FILE}
          name="IN 40.mp4"
          canEdit
          client={notes}
          onClose={() => undefined}
        />
      </ToastProvider>
    );
    const dialog = await screen.findByRole('dialog', { name: 'Note · IN 40.mp4' });
    const field = await waitFor(() => {
      const found = dialog.querySelector('textarea');
      expect(found).toBeTruthy();
      return found as HTMLTextAreaElement;
    });
    fireEvent.change(field, { target: { value: 'Needs new captions' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Needs new captions')).toBeTruthy();
  });

  it('shows a viewer the note without an editor', async () => {
    render(
      <ToastProvider>
        <MaterialNoteDialog
          teamId={TEAM}
          materialId={FILE}
          name="IN 40.mp4"
          canEdit={false}
          client={client('Only for UA')}
          onClose={() => undefined}
        />
      </ToastProvider>
    );
    expect(await screen.findByText('Only for UA')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('the note in a metadata patch', () => {
  it('is trimmed, emptied to null, and refused past the limit', () => {
    expect(normalizeMaterialMetadataPatch({ note: '  a\nb  ' })).toEqual({ note: 'a\nb' });
    expect(normalizeMaterialMetadataPatch({ note: '   ' })).toEqual({ note: null });
    expect(normalizeMaterialMetadataPatch({ note: 'x'.repeat(MATERIAL_NOTE_MAX + 1) })).toBeNull();
    expect(normalizeMaterialMetadataPatch({ note: 4 })).toBeNull();
  });
});
