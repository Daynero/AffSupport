import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The Windows host and its installer speak Ukrainian or English. The C# is compiled only in
 * the cloud, so what can be held to here is held at the source level.
 */
const HOST = 'packaging/windows/SotyAgentHost';
const read = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/^\uFEFF/u, '')
    .replace(/\r\n/gu, '\n');

interface Literal {
  start: number;
  text: string;
}

/** C# with comments and literal contents blanked out, and the string literals by position. */
function lex(source: string): { code: string; literals: Literal[] } {
  const code = source.split('');
  const literals: Literal[] = [];
  const blank = (from: number, to: number) => {
    for (let at = from; at < to; at += 1) if (code[at] !== '\n') code[at] = ' ';
  };
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])+'|\$?"""[\s\S]*?"""|[$@]{0,2}"/gu;
  for (let match = token.exec(source); match; match = token.exec(source)) {
    const found = match[0];
    if (found.startsWith('/') || found.startsWith("'")) {
      blank(match.index, token.lastIndex);
      continue;
    }
    if (found.includes('"""')) {
      literals.push({ start: match.index, text: found.replace(/^\$?"""|"""$/gu, '') });
      blank(match.index, token.lastIndex);
      continue;
    }
    const interpolated = found.includes('$');
    const verbatim = found.includes('@');
    let at = token.lastIndex;
    let holes = 0;
    let nested = false;
    for (; at < source.length; at += 1) {
      const char = source[at];
      if (char === '\\' && !verbatim) at += 1;
      else if (nested) nested = char !== '"';
      else if (interpolated && char === '{') {
        if (holes === 0 && source[at + 1] === '{') at += 1;
        else holes += 1;
      } else if (interpolated && char === '}' && holes > 0) holes -= 1;
      else if (char === '"') {
        if (holes === 0) break;
        nested = true;
      }
    }
    literals.push({ start: match.index, text: source.slice(token.lastIndex, at) });
    blank(match.index, at + 1);
    token.lastIndex = at + 1;
  }
  return { code: code.join(''), literals };
}

const hasWords = (text: string) => /\p{L}{2,}/u.test(text.replace(/\{[^}]*\}|\\./gu, ''));

/** Where a person reads what is written: the call's arguments, or the value assigned. */
const SINKS =
  /(?:\b(?:ToolStripMenuItem|ToolStripLabel|MessageBox\.Show|ShowBalloonTip|ShowFailure|RecoverAgent|Items\.Add|Phrase\.AsIs|new Phrase)\s*\(|\b(?:Text|BalloonTipText|BalloonTipTitle|ToolTipText)\s*=(?!=))/gu;

function visibleLiterals(source: string): string[] {
  const { code, literals } = lex(source);
  const found: string[] = [];
  for (const match of code.matchAll(SINKS)) {
    const from = match.index + match[0].length;
    let depth = 0;
    let to = from;
    for (; to < code.length; to += 1) {
      const char = code[to];
      if ('([{'.includes(char)) depth += 1;
      else if (')]}'.includes(char)) {
        if (depth === 0) break;
        depth -= 1;
      } else if (depth === 0 && (char === ';' || (char === ',' && match[0].endsWith('=')))) break;
    }
    for (const literal of literals) {
      if (literal.start >= from && literal.start < to && hasWords(literal.text)) {
        found.push(literal.text);
      }
    }
  }
  return found;
}

describe('Words.cs', () => {
  // Without the comments, one of which shows the shape itself.
  const source = read(`${HOST}/Words.cs`).replace(/^\s*\/\/.*$/gmu, '');
  const LITERAL = String.raw`\$?"((?:\\.|[^"\\\n])*)"`;
  const phrases = [
    ...source.matchAll(new RegExp(String.raw`\bnew\(\s*${LITERAL},\s*${LITERAL}\s*\)`, 'gu'))
  ].map(match => ({ en: match[1], uk: match[2] }));
  /** Phrases that read the same in both languages. */
  const SAME: string[] = [];
  const holes = (text: string) =>
    (text.match(/\{[^}]*\}/gu) ?? []).map(hole => hole.replace(/\.(?:En|Uk)\}$/u, '}')).sort();

  it('reads every phrase the file declares', () => {
    const declared = source.match(/public static (?:readonly )?Phrase \w+/gu) ?? [];
    // One more in the record itself: AsIs.
    expect(declared.length - 1).toBe(phrases.length);
    expect(phrases.length).toBeGreaterThan(30);
  });

  it.each(phrases)('says «$en» in both languages', ({ en, uk }) => {
    expect(en.trim()).not.toBe('');
    expect(uk.trim()).not.toBe('');
    if (!SAME.includes(en)) expect(uk).not.toBe(en);
    expect(uk).toMatch(/\p{Script=Cyrillic}/u);
    expect(en).not.toMatch(/\p{Script=Cyrillic}/u);
    expect(holes(uk)).toEqual(holes(en));
  });
});

describe('the rest of the host', () => {
  const files = readdirSync(HOST).filter(
    name => name.endsWith('.cs') && name !== 'Words.cs' && name !== 'HostConfig.cs'
  );

  it('notices a literal a person would read', () => {
    const sample = `
      // Text = "a comment"
      notifyIcon.Text = $"{name} — ready";
      menu.Items.Add("Open Soty", null, handler);
      MessageBox.Show($"{string.Join(", ", x)} is missing", title);
      ShowFailure(Words.A, Words.B);
    `;
    expect(visibleLiterals(sample)).toHaveLength(3);
  });

  it.each(files)('%s takes its words from Words.cs', name => {
    expect(visibleLiterals(read(`${HOST}/${name}`))).toEqual([]);
  });

  it('tells the agent it follows the page language, and which one the system has', () => {
    const agent = read(`${HOST}/AgentProcess.cs`);
    expect(agent).toContain('Environment["AGENT_INTERFACE_LANGUAGE"] = "1"');
    expect(agent).toContain('Environment["AGENT_SYSTEM_LANGUAGE"]');
  });
});

describe('the installer', () => {
  const raw = readFileSync('packaging/windows-installer.iss', 'utf8');
  const installer = read('packaging/windows-installer.iss');
  const section = /^\[CustomMessages\]\n([\s\S]*?)(?=^\[)/mu.exec(installer)?.[1] ?? '';
  const names = (language: string) =>
    [...section.matchAll(new RegExp(`^${language}\\.(\\w+)=\\S`, 'gmu'))].map(m => m[1]).sort();

  it('keeps the byte order mark ISCC needs for Cyrillic', () => {
    expect(raw.startsWith('\uFEFF')).toBe(true);
  });

  it('has each of its messages in both languages', () => {
    expect(names('en').length).toBeGreaterThan(0);
    expect(names('uk')).toEqual(names('en'));
  });

  it('writes no text of its own outside [CustomMessages]', () => {
    const rest = installer.replace(section, '').replace(/^\s*(?:;|\/\/).*$/gmu, '');
    const texts = [...rest.matchAll(/(?:Description:|Result\s*:=)\s*(["'][^"']*["'])/gu)]
      .map(match => match[1])
      .filter(text => !/^(?:"\{cm:\w+\}"|'')$/u.test(text));
    expect(texts).toEqual([]);
  });
});
