/**
 * Everything the bot says that no model wrote, and the words that send a question straight to a
 * person of support. Pure.
 */
import type { Button } from './telegram.ts';

export type Lang = 'uk' | 'en';
export type Sensitive = 'money' | 'access' | 'files' | 'asked';
/** Why a person of support is needed; the same list as `needs_human` in the database. */
export type Handover = Sensitive | 'unknown' | 'media' | 'budget' | 'failed';

export const TEXTS = {
  uk: {
    greeting:
      'Вітаю! Це підтримка Soty. Напишіть, що сталося, можна зі знімком екрана. Відповідає ШІ, складне передаю людині.',
    ack: 'Питання отримали.',
    limit: 'Сьогодні я вже відповів, скільки міг, тому передав питання людині.',
    wait: 'Питання отримали.',
    flood: 'На сьогодні повідомлень забагато, наступних я вже не прийму. Напишіть завтра.',
    called: 'Покликав людину.',
    already: 'Людину вже покликано. Відповідь прийде сюди.',
    solved: 'Добре. Якщо повториться, пишіть сюди.',
    helped: 'Вам допомогли?',
    thanks: 'Прошу. Якщо буде питання, пишіть сюди.',
    offTopic: 'З цим не допоможу. Я відповідаю лише про Soty.',
    otherPeople: 'Чужих даних я не бачу й не передаю. Можу допомогти з вашим питанням про Soty.',
    pressed: 'Готово',
    added: 'Дописав це людині.'
  },
  en: {
    greeting:
      'Hi! This is Soty support. Tell us what happened, a screenshot is fine too. An AI answers, and it passes the hard ones to a person.',
    ack: 'We have your question.',
    limit: 'I have answered all I can today, so I have passed your question to a person.',
    wait: 'We have your question.',
    flood: 'That is too many messages for today, I cannot take more. Please write tomorrow.',
    called: 'I have called a person.',
    already: 'A person has already been called. The answer will come here.',
    solved: 'Good. If it happens again, write here.',
    helped: 'Did this help?',
    thanks: 'You are welcome. If you have a question, write here.',
    offTopic: 'I cannot help with that. I only answer questions about Soty.',
    otherPeople:
      'I cannot see or share other people’s data. I can help with your own question about Soty.',
    pressed: 'Done',
    added: 'I have added this for the person.'
  }
} as const;

const HANDOVER: Record<Lang, Record<Handover, string>> = {
  uk: {
    money: 'Питання про гроші вирішує людина. Передав їй ваше повідомлення.',
    access:
      'Питання про доступ вирішує людина. Передав їй ваше повідомлення. Пароль і коди нікому не надсилайте.',
    files:
      'Передав це людині. Поки чекаєте, гляньте в кошик: меню «Простір», далі «Кошик», кнопка «Відновити». Не очищайте його.',
    asked: 'Передав людині.',
    unknown: 'Точної відповіді не знаю, тому передав питання людині.',
    media:
      'Відео й файли я не дивлюся, їх побачить людина. Щоб не чекати, напишіть словами, що сталося і що написано в помилці.',
    budget: 'Сам зараз не відповім, тому передав питання людині.',
    failed: 'Сам зараз не відповім, тому передав питання людині.'
  },
  en: {
    money: 'A person decides on questions about money. I have passed your message on.',
    access:
      'A person decides on questions about access. I have passed your message on. Do not send your password or codes to anyone.',
    files:
      'I have passed this to a person. Meanwhile, look in the trash: the “Space” menu, then “Trash”, the “Restore” button. Do not empty it.',
    asked: 'I have passed this to a person.',
    unknown: 'I do not know the exact answer, so I have passed the question to a person.',
    media:
      'I do not watch videos or open files, a person will. To save time, write in words what happened and what the error says.',
    budget: 'I cannot answer by myself right now, so I have passed the question to a person.',
    failed: 'I cannot answer by myself right now, so I have passed the question to a person.'
  }
};

/** `opens` is null in working hours, otherwise when support opens: «10:00». */
const when = (lang: Lang, opens: string | null): string =>
  opens
    ? lang === 'uk'
      ? `Відповідь прийде сюди після ${opens} за Києвом.`
      : `The answer will come here after ${opens}, Kyiv time.`
    : lang === 'uk'
      ? 'Відповідь прийде сюди.'
      : 'The answer will come here.';

/** `again`: a person already waits for support, so the new message only adds to it. */
export function handoverText(
  lang: Lang,
  reason: Handover,
  opens: string | null,
  again = false
): string {
  const first =
    again && reason !== 'media' && reason !== 'files' ? TEXTS[lang].added : HANDOVER[lang][reason];
  return `${first} ${when(lang, opens)}`;
}

/** What the database says by itself. It knows the hour and the language of the conversation, so it
 *  gets both languages, and puts the opening where {opens} is. */
const wordsIn = (lang: Lang) => ({
  greeting: TEXTS[lang].greeting,
  ack: TEXTS[lang].ack,
  flood: TEXTS[lang].flood,
  limit: `${TEXTS[lang].limit} ${when(lang, null)}`,
  limit_later: `${TEXTS[lang].limit} ${when(lang, '{opens}')}`,
  wait_later: `${TEXTS[lang].wait} ${when(lang, '{opens}')}`
});
export const WORDS = { uk: wordsIn('uk'), en: wordsIn('en') };

export const calledText = (lang: Lang, opens: string | null): string =>
  `${TEXTS[lang].called} ${when(lang, opens)}`;

export const DESK_HINT =
  'Щоб відповісти людині, натисніть «Відповісти» на будь-якому повідомленні бота в цій темі. Решту людина не побачить. Виправлення теж: якщо помилилися, надішліть ще раз.';
export const NOT_COPIED = 'Повідомлення людини не скопіювалося. Можливо, людина його вже видалила.';

const LABELS = {
  uk: {
    worked: 'Запрацювало',
    no: 'Не допомогло',
    human: 'Покликати людину',
    yes: 'Так',
    nope: 'Ні'
  },
  en: { worked: 'It works now', no: 'Did not help', human: 'Call a person', yes: 'Yes', nope: 'No' }
} as const;

export type ButtonSet = '' | 'answer' | 'human' | 'helped' | 'desk';

/** callback_data stays within Telegram's 64 bytes. */
export function keyboard(set: ButtonSet, lang: Lang, conversation: string): Button[][] {
  const label = LABELS[lang];
  const human = { text: label.human, callback_data: 'p:asked' };
  switch (set) {
    case 'answer':
      return [
        [
          { text: label.worked, callback_data: 'p:worked' },
          { text: label.no, callback_data: 'p:not_helped' }
        ],
        [human]
      ];
    case 'human':
      return [[human]];
    case 'helped':
      return [
        [
          { text: label.yes, callback_data: 'p:worked' },
          { text: label.nope, callback_data: 'p:not_helped' }
        ]
      ];
    case 'desk':
      return [
        [
          { text: 'Беру', callback_data: `d:take:${conversation}` },
          { text: 'Закрити', callback_data: `d:close:${conversation}` }
        ]
      ];
    default:
      return [];
  }
}

/** Cyrillic is answered in Ukrainian, Latin in English; null when there is no letter to tell by. */
export function langOf(text: string): Lang | null {
  const cyrillic = text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
  const latin = text.replace(/https?:\/\/\S+/gu, '').match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (cyrillic === 0 && latin === 0) return null;
  // «Soty не запускається» has Latin letters too; a phrase of Cyrillic decides.
  return cyrillic >= 3 || cyrillic >= latin ? 'uk' : 'en';
}

export const langOfCode = (code: string | undefined): Lang =>
  !code || /^(uk|ru|be)/iu.test(code) ? 'uk' : 'en';

/**
 * Words that need no model: money, access and lost files go to a person whatever a model thinks.
 * The list is allowed to catch too much (the person of support reads one more message) and not
 * meant to catch everything: the model names the same subjects itself.
 */
export const MONEY =
  /грош|деньг|кошти|коштів|возврат|плати(в|л)|проплат|оплат|плат[іе]ж|списа(ло|ли|но|ння)|usdt|(?<!\p{L})крипт|(?<!\p{L})(?<!за )рахун(ок|ку|ка)|(знижк|скидк)(?!\p{L}* (на|для|в|у) \p{L}*\s?(товар|каталог))|промокод|виплат|выплат|refund|money|charged|charge me|\bpaid\b|payment|invoice|receipt|discount|promo ?code|payout/iu;
const ACCESS =
  /злама(ли|в|но)(?!ся)|взлом|викрали|вкрали|украли|hacked|stolen|(втратив|втратила|втратили|зник|потерял|потеряла|потеряли|пропал|пропав) доступ|доступ (втра|зник|пропа)|lost (my )?access|no access to my|(видал|удал)\p{L}* (мій |мой )?(акаунт|аккаунт|обліков|простір|пространств)|delete (my |the )?(account|space)|(перенес|перекин|передай|передати|передать)\p{L}* (мій |мой )?(тариф|простір|пространств|акаунт|аккаунт)|transfer (my |the )?(plan|space|account)/iu;
const GONE =
  /пропа(в|л|де|да)|зник|щез|исчез|втрати(в|ла|ли|ло)|потеря(л|на|ны)|disappear|missing|vanish|\blost\b|\bgone\b/iu;
/** A sound or a button that is gone is a fault, not a lost file. */
const PART =
  /(пропа|зник|щез|исчез)\p{L}* (звук|голос|кнопк)|(звук|голос|кнопк\p{L}*) (пропа|зник|щез|исчез)|(sound|audio|button)\p{L}* (is |has |have |are )?(gone|missing|disappear|vanish)/iu;
const FILES = /файл|папк|\bfiles?\b|folder/iu;
const THINGS =
  /файл|папк|відео|видео|креатив|каталог|матеріал|материал|завдан|транскрипт|картин|прост(ір|ор)|пропало (все|всё|усе)|(все|всё|усе) (пропало|зникло|исчезло)|\bfiles?\b|folder|video|creative|catalog|everything|space/iu;
const ASKED =
  /покли(ч|к)|позов\p{L}* (человек|оператор|менеджер|кого)|(поговорити|зв'язатися) з (людин|оператор|менеджер|підтримк)|(поговорить|связаться) с (человек|оператор|менеджер|поддержк)|жив(а|у|ою|ої|ого|ой|ым) (людин|человек|оператор)|(?<!\p{L})оператор|(talk|speak) (to|with) (a |an )?(real |live )?(human|person|someone|agent|operator)|(real|live) (human|person|agent)|call (a )?(human|person)/iu;

/** «How do I call a person into my space?» is about members. */
const INVITE = /(як|как) [^,.!?]*покли\p{L}* [^,.!?]*(в|у|до) [^,.!?]*(прост|команд)/iu;

// \b knows ASCII letters only, so a Cyrillic word is bounded with \p{L}.
export function sensitiveOf(raw: string): Sensitive | null {
  const text = raw.replace(/[’ʼ`´]/gu, "'").replace(/\s+/gu, ' ');
  if (MONEY.test(text)) return 'money';
  // Access first: «втратив доступ до простору» is not a lost file.
  if (ACCESS.test(text)) return 'access';
  if (GONE.test(text) && THINGS.test(text) && (!PART.test(text) || FILES.test(text)))
    return 'files';
  if (ASKED.test(text) && !INVITE.test(text)) return 'asked';
  return null;
}
