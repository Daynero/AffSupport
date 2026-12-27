import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  INTERFACE_LANGUAGE_FILE_NAME,
  parseInterfaceLanguage,
  parseInterfaceLanguageChoice,
  type InterfaceLanguage,
  type InterfaceLanguageChoice
} from '@video-compressor/shared';
import { replaceFile } from '../files/replace-file.js';

export interface InterfaceLanguageServiceOptions {
  directory: string;
  /** Whether a host that reads the file started this agent. */
  supported: boolean;
  /** What the host said about the system; the choice of the person comes before it. */
  system: InterfaceLanguage;
  now?: () => Date;
  onChange?: (language: InterfaceLanguage, previous: InterfaceLanguage | null) => void;
}

/** The language the person chose last on the web (packages/shared/src/interface-language.ts). */
export class InterfaceLanguageService {
  private readonly file: string;
  private chosenLanguage: InterfaceLanguage | null;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: InterfaceLanguageServiceOptions) {
    this.file = path.join(options.directory, INTERFACE_LANGUAGE_FILE_NAME);
    this.chosenLanguage = this.readFile();
  }

  get supported(): boolean {
    return this.options.supported;
  }

  /** Null until a page has said it. */
  get chosen(): InterfaceLanguage | null {
    return this.chosenLanguage;
  }

  get current(): InterfaceLanguage {
    return this.chosenLanguage ?? this.options.system;
  }

  /** One after another: of two choices made in a row the later one stays in the file. */
  choose(language: InterfaceLanguage): Promise<void> {
    const next = this.writing.then(async () => {
      const previous = this.chosenLanguage;
      if (previous === language) return;
      await this.write(language);
      this.chosenLanguage = language;
      this.options.onChange?.(language, previous);
    });
    this.writing = next.catch(() => undefined);
    return next;
  }

  private readFile(): InterfaceLanguage | null {
    try {
      return parseInterfaceLanguageChoice(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch {
      return null;
    }
  }

  private async write(language: InterfaceLanguage): Promise<void> {
    const choice: InterfaceLanguageChoice = {
      version: 1,
      language,
      changedAt: (this.options.now ?? (() => new Date()))().toISOString()
    };
    await mkdir(this.options.directory, { recursive: true });
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(choice)}\n`, { encoding: 'utf8', mode: 0o600 });
      await replaceFile(temporary, this.file);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }
}

export function systemLanguageFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env
): InterfaceLanguage {
  return parseInterfaceLanguage(environment.AGENT_SYSTEM_LANGUAGE) ?? 'en';
}
