import type { HiveCap, HiveLang } from '../caps';

/** One name on the glass. Every write is remembered, so nothing is written twice. */
export interface WallLabel {
  /** The font step the label is set in, px; 0 for a label that has just been given to a cell. */
  step: number;
  setStep(step: number): void;
  setTransform(transform: string): void;
  /** `lines` decides whether the width is worth writing again. */
  setWidth(lines: number, em: number): void;
  setOpacity(opacity: string): void;
  setNoteOpacity(opacity: string): void;
  setOrder(order: number): void;
}

export interface WallLabels {
  /** The label of a cell, taken from the pool the first time. */
  take(key: string, cap: HiveCap, lang: HiveLang): WallLabel;
  /** Ends a frame: labels whose cells were not taken in it go back to the pool. */
  endFrame(): void;
  dispose(): void;
}

class Label implements WallLabel {
  readonly root = document.createElement('div');
  step = 0;
  private readonly name = document.createElement('b');
  private readonly note = document.createElement('i');
  private shown = '';
  private transform = '';
  private lines: number | null = null;
  private opacity = '';
  private noteOpacity = '';
  private order: number | null = null;

  constructor() {
    this.root.className = 'hive-wall-label';
    this.root.append(this.name, this.note);
  }

  /** Forgets the cell it stood on; what is written in the DOM stays known. */
  reset(): void {
    this.shown = '';
    this.step = 0;
  }

  show(cap: HiveCap, lang: HiveLang, kind: (cap: HiveCap) => string): void {
    const shown = cap.id + lang;
    if (this.shown === shown) return;
    this.shown = shown;
    this.lines = null;
    this.name.textContent = cap[lang];
    this.note.textContent = kind(cap);
    this.root.dataset.kind = cap.open ? 'open' : 'space';
  }

  setStep(step: number): void {
    if (this.step === step) return;
    this.step = step;
    this.root.style.fontSize = `${step}px`;
  }

  setTransform(transform: string): void {
    if (this.transform === transform) return;
    this.transform = transform;
    this.root.style.transform = transform;
  }

  setWidth(lines: number, em: number): void {
    if (this.lines === lines) return;
    this.lines = lines;
    this.root.style.width = `${em.toFixed(2)}em`;
  }

  setOpacity(opacity: string): void {
    if (this.opacity === opacity) return;
    this.opacity = opacity;
    this.root.style.opacity = opacity;
  }

  setNoteOpacity(opacity: string): void {
    if (this.noteOpacity === opacity) return;
    this.noteOpacity = opacity;
    this.note.style.opacity = opacity;
  }

  setOrder(order: number): void {
    if (this.order === order) return;
    this.order = order;
    this.root.style.zIndex = String(order);
  }
}

export function createLabels(root: HTMLElement, kind: (cap: HiveCap) => string): WallLabels {
  const active = new Map<string, Label>();
  const used = new Set<string>();
  const free: Label[] = [];
  return {
    take(key, cap, lang) {
      let label = active.get(key);
      if (!label) {
        label = free.pop();
        if (!label) {
          label = new Label();
          root.append(label.root);
        }
        label.reset();
        active.set(key, label);
      }
      used.add(key);
      label.show(cap, lang, kind);
      return label;
    },
    endFrame() {
      for (const [key, label] of active) {
        if (used.has(key)) continue;
        label.setOpacity('0');
        active.delete(key);
        free.push(label);
      }
      used.clear();
    },
    dispose() {
      for (const label of [...active.values(), ...free]) label.root.remove();
      active.clear();
      free.length = 0;
    }
  };
}
