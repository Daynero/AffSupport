import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { agentWords } from '../apps/agent/src/interface-language/words.js';
import { translateFolder, type FolderKey } from '../apps/web/src/team/space-folder/folder-copy';

/**
 * What a person reads in the macOS app stands in Words.swift, in both languages, and nowhere
 * else. The Windows twin of this guard is windows-words.test.ts.
 */
const WORDS = 'packaging/MenuBar/Words.swift';
const read = (file: string) => readFileSync(file, 'utf8');
const swiftIn = (directory: string) =>
  readdirSync(directory)
    .filter(name => name.endsWith('.swift'))
    .map(name => `${directory}/${name}`);
const SOURCES = [
  'packaging/Launcher.swift',
  'packaging/FinderExtension/FinderSync.swift',
  ...swiftIn('packaging/MenuBar'),
  ...swiftIn('packaging/NativeUpdates'),
  ...swiftIn('packaging/FolderProvider/App'),
  ...swiftIn('packaging/FolderProvider/App/Mac'),
  ...swiftIn('packaging/FolderProvider/Core'),
  ...swiftIn('packaging/FolderProvider/Extension')
].filter(file => file !== WORDS);

const CYRILLIC = /\p{Script=Cyrillic}/u;
const LITERAL = String.raw`"((?:\\.|[^"\\\n])*)"`;
const withoutComments = (source: string) => source.replace(/^\s*\/\/.*$|\s\/\/ .*$/gmu, '');
/** The words of a literal, without what is put into it. */
const wordsOf = (literal: string) => literal.replace(/\\\((?:[^()]|\([^()]*\))*\)|\\./gu, '');

/** The text up to the end of the argument, the call or the assignment that starts at `from`. */
function expressionAt(source: string, from: number): string {
  let depth = 0;
  let quoted = false;
  for (let at = from; at < source.length; at += 1) {
    const char = source[at];
    if (quoted) {
      if (char === '\\') at += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char) && depth-- === 0) return source.slice(from, at);
    else if (depth === 0 && char === ',') return source.slice(from, at);
    else if (depth === 0 && char === '\n') {
      const more = /^\s*[?:]/u.test(source.slice(at + 1)) || !source.slice(from, at).trim();
      if (!more) return source.slice(from, at);
    }
  }
  return source.slice(from);
}

/** Where AppKit shows a text to a person. */
const SINKS =
  /(?<!\bvar )\b(?:withTitle|title|accessibilityDescription|displayName|details):|\.(?:title|body|subtitle|messageText|informativeText|toolTip|stringValue|pointee)\s*=(?!=)|\bsetAccessibility(?:Label|Title|Help)\(/gu;

/** The names of the formats in the Finder menu. */
const SAME_EVERYWHERE = new Set(['PNG', 'JPEG', 'WebP']);

function visibleLiterals(source: string): string[] {
  const code = withoutComments(source);
  return [...code.matchAll(SINKS)].flatMap(match =>
    [
      // What a value is compared with is not shown.
      ...expressionAt(code, match.index + match[0].length)
        .replace(/[=!]= "[^"\n]*"/gu, '')
        .matchAll(new RegExp(LITERAL, 'gu'))
    ]
      .map(literal => literal[1])
      .filter(text => !SAME_EVERYWHERE.has(text) && /\p{L}{2,}/u.test(wordsOf(text)))
  );
}

describe('Words.swift', () => {
  const source = withoutComments(read(WORDS));
  const pairs = [
    ...source.matchAll(new RegExp(String.raw`\breturn \(\s*${LITERAL},\s*${LITERAL}\s*\)`, 'gu'))
  ].map(match => ({ en: match[1], uk: match[2] }));
  const holes = (text: string) =>
    (text.match(/\\\([^)]*\)/gu) ?? []).map(hole => hole.replace(/\.(?:en|uk)\)$/u, ')')).sort();

  it('holds nothing but whole pairs', () => {
    expect(pairs.length).toBe((source.match(/\breturn \(/gu) ?? []).length);
    expect(pairs.length).toBeGreaterThan(50);
  });

  it.each(pairs)('says «$en» in both languages', ({ en, uk }) => {
    // A number and what is counted, nothing else: the counted words are a pair of their own.
    if (/\.en\)/u.test(en) && !wordsOf(en).trim()) {
      expect(uk).toBe(en.replaceAll('.en)', '.uk)'));
      return;
    }
    expect(wordsOf(en).trim()).not.toBe('');
    expect(en).not.toMatch(CYRILLIC);
    expect(uk).toMatch(CYRILLIC);
    expect(holes(uk)).toEqual(holes(en));
  });

  it('has no phrase that nothing says', () => {
    const phrases = [...source.matchAll(/^ {2}case (\w+)(?:\(|$)/gmu)].map(match => match[1]);
    const said = SOURCES.map(file => withoutComments(read(file))).join('\n');
    expect(phrases.length).toBeGreaterThan(50);
    expect(phrases.filter(name => !new RegExp(String.raw`\.${name}\b`, 'u').test(said))).toEqual(
      []
    );
  });
});

describe('the folder of a space', () => {
  const source = withoutComments(read(WORDS));
  /** The pair of a phrase, as it stands in Words.swift. */
  const native = (name: string) => {
    const pair = new RegExp(
      String.raw`case \.${name}(?:\([^)]*\))?:[^"]*?return \(\s*${LITERAL},\s*${LITERAL}\s*\)`,
      'u'
    ).exec(source);
    return { en: pair?.[1], uk: pair?.[2] };
  };
  const site = (language: 'en' | 'uk', key: FolderKey, files = '') =>
    translateFolder(language, key, { files });

  it('says the same on the site and in the app', () => {
    for (const language of ['en', 'uk'] as const) {
      expect(native('folderHasLeft')[language]).toBe(site(language, 'Other'));
      expect(`${native('folderAllSafe')[language]}.`).toBe(site(language, 'OtherSafe'));
      const files = String.raw`\(count) \(files.${language})`;
      const [it, they] = language === 'en' ? ['it is', 'they are'] : ['він', 'вони'];
      const notSent = (who: string) =>
        native('folderNotSentHere')[language]?.replace(String.raw`\(they.${language})`, who);
      expect(notSent(it)).toBe(site(language, 'AsideOne', files));
      expect(notSent(they)).toBe(site(language, 'AsideMany', files));
    }
  });

  it('calls a thing by one name, as the site does', () => {
    const tables = ['en', 'uk'].map(language =>
      read(`packaging/FolderProvider/Extension/${language}.lproj/Localizable.strings`)
    );
    for (const text of [source, ...tables]) {
      expect(text).not.toMatch(/catalogue|everybody|(?:^|[^\p{L}])те(?:к[аиу]|ці)(?!\p{L})/iu);
    }
  });

  it('names the button of the site as the site does', () => {
    const { en, uk } = native('folderHowToBringBack');
    expect(en).toContain(`“${site('en', 'teamSpaceFolderOpen')}”`);
    expect(uk).toContain(`„${site('uk', 'teamSpaceFolderOpen')}“`);
  });
});

describe('the rest of the macOS app', () => {
  it('has no text over several lines, which the guard would not see', () => {
    // The folder asks its database so, and that is not for a person.
    const query =
      /"{3}\s*(?:(?:select|insert|update|delete|create|with)\b|live\(id\) as)(?:(?!"{3})[^\p{Script=Cyrillic}])*"{3}/gu;
    for (const file of SOURCES)
      expect(withoutComments(read(file)).replace(query, ''), file).not.toContain('"""');
  });

  it('knows the causes the agent names', () => {
    const reasons = /func finderFailureReason[\s\S]+?\n {2}\}/u.exec(
      read('packaging/Launcher.swift')
    );
    const queues = [
      'apps/agent/src/media-actions/image-converter.ts',
      'apps/agent/src/queue/queue.ts',
      'apps/agent/src/queue/transcription-queue.ts'
    ].map(read);
    const codes = [...reasons![0].matchAll(/"([A-Z_]+)"/gu)].map(match => match[1]);
    expect(codes).toHaveLength(10);
    for (const code of codes) expect(queues.join()).toContain(`'${code}'`);
  });

  it('has its texts noticed, wherever they are shown', () => {
    const sample = `
      // item.title = "a comment"
      item.title = state == "busy"
        ? "Finish later" : say(.quit(name))
      menu.addItem(withTitle: "Open Soty", action: nil, keyEquivalent: "oo")
      alert.messageText = say(.ok)
      error.pointee = "Not a request"
      showFailure(.runtimeMissing, details: "Reinstall Soty")
      item.title = "\\(name)…"
    `;
    expect(visibleLiterals(sample)).toEqual([
      'Finish later',
      'Open Soty',
      'Not a request',
      'Reinstall Soty'
    ]);
  });

  it.each(SOURCES)('%s takes its words from Words.swift', file => {
    expect(visibleLiterals(read(file))).toEqual([]);
    const literals = [...withoutComments(read(file)).matchAll(new RegExp(LITERAL, 'gu'))];
    expect(literals.map(match => match[1]).filter(text => CYRILLIC.test(text))).toEqual([]);
  });

  it('tells the agent it follows the page, and which language the system has', () => {
    const launcher = read('packaging/Launcher.swift');
    expect(launcher).toContain('"AGENT_INTERFACE_LANGUAGE": "1"');
    expect(launcher).toContain('"AGENT_SYSTEM_LANGUAGE": InterfaceLanguage.ofSystem().rawValue');
  });

  it('asks for access in both languages, for everything it asks', () => {
    const asked = [...read('packaging/Info.plist').matchAll(/<key>(NS\w+UsageDescription)</gu)];
    const keys = asked.map(match => match[1]).sort();
    expect(keys.length).toBeGreaterThan(0);
    for (const language of ['en', 'uk']) {
      const strings = [
        ...read(`packaging/${language}.lproj/InfoPlist.strings`).matchAll(/^"(\w+)" = "(.+)";$/gmu)
      ];
      expect(strings.map(match => match[1]).sort()).toEqual(keys);
      for (const [, , text] of strings) expect(CYRILLIC.test(text)).toBe(language === 'uk');
    }
  });
});

describe('the file dialogs of the agent', () => {
  it.each(Object.entries(agentWords))('%s is said in both languages', (_word, { en, uk }) => {
    expect(en).toMatch(/\p{Script=Latin}/u);
    expect(en).not.toMatch(CYRILLIC);
    expect(uk).toMatch(CYRILLIC);
    // They are put into AppleScript and PowerShell strings.
    expect(en + uk).not.toMatch(/["'\\`$\n]/u);
  });

  it('take every title from there', () => {
    const picker = read('apps/agent/src/files/picker.ts');
    expect(picker).toMatch(/with prompt "\$\{say\(/u);
    expect(picker).not.toMatch(/with prompt "(?!\$\{say\()/u);
  });
});
