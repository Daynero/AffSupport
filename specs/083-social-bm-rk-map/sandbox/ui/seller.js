// «Дані від продавця»: one big text field. Files are not kept — their text
// is appended under a «— name —» line (owner, 09.12). Text files are read
// as they are; .docx through JSZip and .pdf through pdf.js, both loaded
// from cdnjs only when such a file comes. Images keep only their name for
// now. Limits (Білл, 09.12): 20 000 characters in the field, a file over
// 10 MB is refused, a longer text is cut to fit with a toast; the counter
// shows from 18 000.

import { html } from './dom.js';
import { icon } from './icons.js';
import { toast } from './overlay.js';
import * as M from './model.js';

// the store's limit (LIMITS.sellerNote, 20 000), read when used
const SELLER_MAX = () => M.LIMITS.sellerNote;
const COUNTER_FROM = 18000;
const FILE_MAX = 10 * 1024 * 1024;
const TEXT_EXT = /\.(txt|md|csv|tsv|json|html?|xml|log)$/i;
const IMAGE = /^image\//;

const CDN = {
  jszip: 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
  pdf: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  pdfWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
};
const loaded = new Map();
function script(src) {
  if (!loaded.has(src))
    loaded.set(
      src,
      new Promise((ok, fail) => {
        const s = document.createElement('script');
        s.src = src;
        s.crossOrigin = 'anonymous';
        s.onload = ok;
        s.onerror = () => {
          loaded.delete(src);
          fail(new Plain('Бібліотека не завантажилась'));
        };
        document.head.append(s);
      }),
    );
  return loaded.get(src);
}

export function sellerField(value = '') {
  return html`<div class="field is-wide seller" data-seller>
    <label class="field-label" for="sellerNote">Дані від продавця</label>
    <div class="seller-box">
      <textarea id="sellerNote" name="sellerNote" class="input seller-text" rows="6" maxlength="${SELLER_MAX()}" spellcheck="false">${value}</textarea>
      <div class="seller-drop">
        <span class="muted small">${icon('upload', 16)} Перетягніть або вставте файл</span>
        <button type="button" class="btn btn-sm btn-ghost" data-seller-file>Додати файл</button>
        <span class="seller-count small" aria-live="polite" hidden></span>
      </div>
    </div>
    <input type="file" hidden multiple accept=".txt,.md,.csv,.tsv,.json,.html,.htm,.xml,.log,.docx,.pdf,image/*" data-seller-input>
  </div>`;
}

async function docxText(file) {
  await script(CDN.jszip);
  const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Plain('Файл пошкоджено або це не документ Word');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  return [...doc.getElementsByTagNameNS(W, 'p')]
    .map((p) =>
      [...p.getElementsByTagNameNS(W, '*')]
        .map((n) => (n.localName === 't' ? n.textContent : n.localName === 'tab' ? '\t' : n.localName === 'br' ? '\n' : ''))
        .join(''),
    )
    .join('\n');
}
// The claude.ai frame blocks a Worker from another origin and any fetch:
// the worker code comes in as a plain <script> instead, and pdf.js then
// parses on the main thread (its «fake worker»). Fine for receipts.
async function pdfText(file) {
  await script(CDN.pdf);
  await script(CDN.pdfWorker);
  const lib = window.pdfjsLib;
  lib.GlobalWorkerOptions.workerSrc = CDN.pdfWorker;
  const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const c = await (await pdf.getPage(i)).getTextContent();
    let line = '';
    const out = [];
    for (const it of c.items) {
      line += it.str;
      if (it.hasEOL) {
        out.push(line);
        line = '';
      }
    }
    if (line) out.push(line);
    pages.push(out.join('\n'));
  }
  return pages.join('\n\n');
}
class Plain extends Error {}
async function plain(work, msg) {
  try {
    return await work;
  } catch (err) {
    throw err instanceof Plain ? err : new Plain(msg);
  }
}
async function readFile(file) {
  if (IMAGE.test(file.type)) return { text: '', image: true };
  // the libraries speak English about a broken file; say it plainly
  if (/\.docx$/i.test(file.name)) return { text: await plain(docxText(file), 'Файл пошкоджено або це не документ Word') };
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return { text: await plain(pdfText(file), 'Файл пошкоджено або це не документ PDF') };
  if (TEXT_EXT.test(file.name) || file.type.startsWith('text/') || file.type === 'application/json') {
    const t = await file.text();
    // an HTML page: its words, not its markup
    return { text: /\.html?$/i.test(file.name) ? new DOMParser().parseFromString(t, 'text/html').body.innerText ?? '' : t };
  }
  throw new Error('Такий файл не прочитати');
}

/** Wires the field inside a dialog; call from onMount. */
export function wireSeller(root) {
  const box = root.querySelector('[data-seller]');
  if (!box) return;
  const ta = box.querySelector('textarea');
  const input = box.querySelector('[data-seller-input]');
  const counter = box.querySelector('.seller-count');
  const drop = box.querySelector('.seller-box');

  const count = () => {
    const n = ta.value.length;
    counter.hidden = n < COUNTER_FROM;
    counter.textContent = `${n.toLocaleString('uk-UA')} / ${SELLER_MAX().toLocaleString('uk-UA')}`;
    counter.classList.toggle('text-warning', n >= SELLER_MAX());
  };
  ta.addEventListener('input', count);
  count();

  function append(name, text) {
    const head = `— ${name} —`;
    const sep = ta.value && !ta.value.endsWith('\n') ? '\n\n' : ta.value ? '\n' : '';
    let add = `${sep}${head}\n${text.replace(/\r\n?/g, '\n').trim()}\n`;
    const room = SELLER_MAX() - ta.value.length;
    const full = `Поле заповнене: ${SELLER_MAX().toLocaleString('uk-UA')} символів`;
    // the «— name —» line goes in whole, with at least some of the text
    if (room < sep.length + head.length + 2) return toast(full, { tone: 'error' });
    let cut = false;
    if (add.length > room) {
      add = add.slice(0, room);
      cut = true;
    }
    ta.value += add;
    ta.scrollTop = ta.scrollHeight;
    count();
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    if (cut) toast(`Текст обрізано до ${SELLER_MAX().toLocaleString('uk-UA')} символів`);
  }

  async function take(files) {
    let images = 0;
    for (const file of files) {
      if (file.size > FILE_MAX) {
        toast(`${file.name}: файл більший за 10 МБ`, { tone: 'error' });
        continue;
      }
      box.classList.add('is-busy');
      try {
        const r = await readFile(file);
        if (r.image) {
          images++;
          append(file.name || 'зображення', `[${file.name || 'зображення'}]`);
        } else if (!r.text.trim()) toast(`${file.name}: тексту немає`, { tone: 'error' });
        else append(file.name, r.text);
      } catch (err) {
        toast(`${file.name}: ${err?.message || 'не вдалось прочитати'}`, { tone: 'error' });
      } finally {
        box.classList.remove('is-busy');
      }
    }
    if (images) toast('Текст із зображень — пізніше');
  }

  box.querySelector('[data-seller-file]').addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    take([...input.files]);
    input.value = '';
  });
  for (const t of ['dragenter', 'dragover'])
    drop.addEventListener(t, (e) => {
      if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
      e.preventDefault();
      drop.classList.add('is-over');
    });
  drop.addEventListener('dragleave', (e) => {
    if (!drop.contains(e.relatedTarget)) drop.classList.remove('is-over');
  });
  drop.addEventListener('drop', (e) => {
    drop.classList.remove('is-over');
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    take(files);
  });
  // a pasted file (a screenshot, a copied document); pasted text stays as is
  ta.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    take(files);
  });
}
