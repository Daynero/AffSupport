import { describe, expect, it } from 'vitest';
import {
  CATALOG,
  countOf,
  inSpaces,
  listOf,
  OBJECT,
  pluralForm,
  scaleText,
  whereOf
} from '../supabase/functions/vady/plural.ts';
import {
  personOf,
  scalePhrase,
  scrub,
  systemPrompt,
  templateLine,
  userMessage,
  type VadyPacket
} from '../supabase/functions/vady/packet.ts';

/** The one place Vady inflects a number: 1 / 2–4 / 5+, the 11–14 exception, and the place. */
describe('plural forms', () => {
  it('one, few and many, with 11–14 as many', () => {
    const forms = (n: number) => pluralForm(n, OBJECT);
    expect(forms(1)).toBe("об'єкт");
    expect(forms(2)).toBe("об'єкти");
    expect(forms(4)).toBe("об'єкти");
    expect(forms(5)).toBe("об'єктів");
    expect(forms(11)).toBe("об'єктів");
    expect(forms(12)).toBe("об'єктів");
    expect(forms(21)).toBe("об'єкт");
    expect(forms(22)).toBe("об'єкти");
    expect(forms(25)).toBe("об'єктів");
    expect(forms(0)).toBe("об'єктів");
    expect(forms(101)).toBe("об'єкт");
    expect(forms(111)).toBe("об'єктів");
    expect(forms(112)).toBe("об'єктів");
    expect(countOf(3, CATALOG)).toBe('3 каталоги');
    expect(countOf(9, CATALOG)).toBe('9 каталогів');
  });

  it('«у N просторі/просторах» takes the case of the number', () => {
    const where = (n: number) => inSpaces(n);
    expect(where(1)).toBe('у 1 просторі');
    expect(where(2)).toBe('у 2 просторах');
    expect(where(4)).toBe('у 4 просторах');
    expect(where(5)).toBe('у 5 просторах');
    expect(where(11)).toBe('у 11 просторах');
    expect(where(12)).toBe('у 12 просторах');
    expect(where(21)).toBe('у 21 просторі');
    expect(where(22)).toBe('у 22 просторах');
    expect(where(25)).toBe('у 25 просторах');
  });

  it('lists names', () => {
    expect(listOf(['A'])).toBe('A');
    expect(listOf(['A', 'B'])).toBe('A і B');
    expect(listOf(['A', 'B', 'C'])).toBe('A, B і C');
  });
});

describe('where the line says it is', () => {
  const where = (names: string[], teams: number, complete = true) => ({
    spaces: names,
    teams,
    complete
  });

  it('names one to three spaces, counts more', () => {
    expect(scaleText(3, where(['Alpha'], 1))).toBe("3 об'єкти у просторі Alpha");
    expect(scaleText(5, where(['Alpha', 'Beta'], 2))).toBe("5 об'єктів у просторах Alpha і Beta");
    expect(scaleText(1, where(['A', 'B', 'C'], 3))).toBe("1 об'єкт у просторах A, B і C");
    expect(scaleText(8, where(['A', 'B', 'C', 'D'], 4))).toBe("8 об'єктів у 4 просторах");
    expect(scaleText(8, where([], 7))).toBe("8 об'єктів у 7 просторах");
    expect(scaleText(3, where([], 1))).toBe("3 об'єкти у 1 просторі");
    expect(scaleText(21, where([], 21))).toBe("21 об'єкт у 21 просторі");
    expect(scaleText(2, where([], 0))).toBe("2 об'єкти");
  });

  it('never names spaces it only partly knows', () => {
    // The packet was cut at 30 subjects, or one subject has no space.
    expect(scaleText(40, where(['Alpha'], 2, false))).toBe("40 об'єктів у 2 просторах");
    expect(scaleText(4, where(['Alpha'], 2))).toBe("4 об'єкти у 2 просторах");
  });

  it('puts a person first: «Андрій у Goor R2»', () => {
    const { where: place, people } = whereOf(
      [
        { space_name: 'Goor R2', person: 'Андрій' },
        { space_name: 'Goor R2', person: 'Андрій' },
        { space_name: 'Goor R2', person: 'Андрій' }
      ],
      1,
      0
    );
    expect(scaleText(3, place, people)).toBe("3 об'єкти: Андрій у Goor R2");
    // One subject without a name, an email, or a cut packet: no person form.
    for (const subjects of [
      [
        { space_name: 'G', person: 'Андрій' },
        { space_name: 'G', person: null }
      ],
      [{ space_name: 'G', person: 'a@b.example' }]
    ])
      expect(whereOf(subjects, 1, 0).people).toEqual([]);
    expect(whereOf([{ space_name: 'G', person: 'Андрій' }], 1, 5).people).toEqual([]);
  });
});

const packet = (
  over: Partial<VadyPacket['finding']>,
  subjects: VadyPacket['subjects']
): VadyPacket => ({
  finding: {
    id: 'f',
    class: 'catalog.x',
    area: 'catalogs',
    title_uk: 'Каталог не оновлюється',
    severity: 3,
    escalate_model: false,
    cause_key: 'c',
    status: 'new',
    first_seen_at: '2026-12-10T07:12:00Z',
    last_seen_at: '2026-12-10T08:55:00Z',
    occurrences: 1,
    open_subjects: subjects.length,
    teams: 1,
    peak_subjects: subjects.length,
    reopened_count: 0,
    fix_sha: null,
    evidence_hash: 'h',
    failed_attempts: 0,
    ...over
  },
  subjects,
  subjects_more: 0,
  drill: null
});
const subject = (key: string, space: string | null, evidence: unknown = null) => ({
  subject_key: key,
  space_id: space ? `id-${space}` : null,
  space_name: space,
  since: null,
  evidence
});

describe('the template line', () => {
  it('says how many and where, in the right number', () => {
    const one = packet({ teams: 1 }, [
      subject('catalog:1', 'Alpha'),
      subject('catalog:2', 'Alpha'),
      subject('catalog:3', 'Alpha')
    ]);
    expect(templateLine(one)).toBe("Каталог не оновлюється — 3 об'єкти у просторі Alpha.");
    const many = packet(
      { teams: 7, open_subjects: 12 },
      Array.from({ length: 7 }, (_, i) => subject(`catalog:${i}`, `S${i}`))
    );
    expect(templateLine(many)).toBe("Каталог не оновлюється — 12 об'єктів у 7 просторах.");
    expect(
      templateLine(
        packet({ reopened_count: 1, teams: 2, open_subjects: 5 }, [
          subject('a', 'A'),
          subject('b', 'B')
        ])
      )
    ).toBe("Знову: Каталог не оновлюється — 5 об'єктів у просторах A і B.");
  });

  it('gives the title way, never the place, when the line is too long', () => {
    const line = templateLine(
      packet(
        { title_uk: 'Дуже довга назва вади, що не вміщається в один рядок власнику '.repeat(2) },
        [subject('a', 'Alpha')]
      )
    );
    expect(line.length).toBeLessThanOrEqual(110);
    expect(line.endsWith("— 1 об'єкт у просторі Alpha.")).toBe(true);
  });

  it('names the person when the evidence carries one, and the model never sees it', () => {
    const raw = packet({ teams: 1 }, [
      subject('a', 'Goor R2', { display_name: 'Андрій' }),
      subject('b', 'Goor R2', { display_name: 'Андрій' }),
      subject('c', 'Goor R2', { display_name: 'Андрій' })
    ]);
    const persons = raw.subjects.map(s => personOf(s.evidence));
    expect(persons).toEqual(['Андрій', 'Андрій', 'Андрій']);
    expect(templateLine(scrub(raw), persons)).toBe(
      "Каталог не оновлюється — 3 об'єкти: Андрій у Goor R2."
    );
    expect(personOf({ display_name: 'a@b.example' })).toBeNull();
    expect(personOf(null)).toBeNull();
    expect(userMessage(scrub(raw))).not.toContain('Андрій');
  });
});

describe('what the model is given', () => {
  it('a scale phrase with the plural already right, inside the packet', () => {
    const p = packet({ teams: 1 }, [subject('a', 'Alpha'), subject('b', 'Alpha')]);
    expect(scalePhrase(p)).toBe("2 об'єкти у просторі Alpha");
    const json = userMessage(p).slice(userMessage(p).indexOf('{'));
    expect(JSON.parse(json)).toMatchObject({ scale_phrase: "2 об'єкти у просторі Alpha" });
  });
  it('since when, in Kyiv: a night there is still the day before in UTC (76e72ff6)', () => {
    const p = packet({ teams: 1 }, [subject('a', 'Alpha')]);
    p.finding.first_seen_at = '2026-12-28T23:10:00.402371+00:00';
    const json = userMessage(p).slice(userMessage(p).indexOf('{'));
    expect(JSON.parse(json)).toMatchObject({ since_kyiv: '29.12, 01:10' });
    expect(systemPrompt(null, 'any')).toContain('since_kyiv');
  });
});
