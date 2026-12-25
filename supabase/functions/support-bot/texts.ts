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
    clarify:
      'Опишіть, будь ласка, докладніше: що ви робили, що натиснули й що побачили? Можна додати знімок екрана.',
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
    clarify:
      'Please tell me more: what were you doing, what did you click and what did you see? A screenshot helps.',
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
 * The list is meant to catch too much rather than too little: in doubt the person of support reads
 * one more message. It cannot catch everything, so the model names the same subjects itself.
 *
 * People write with mistakes and in two languages at once, so both the text and the patterns are
 * folded first: і, ї and ы are и; є, ё and э are е; a Latin letter inside a Cyrillic word is the
 * Cyrillic one it looks like. The patterns below are written the way the words are.
 */
const LOOKS: Record<string, string> = {
  a: 'а',
  c: 'с',
  e: 'е',
  i: 'і',
  k: 'к',
  m: 'м',
  o: 'о',
  p: 'р',
  t: 'т',
  x: 'х',
  y: 'у'
};
const same = (text: string): string =>
  text.replace(/[іїы]/gu, 'и').replace(/[єёэ]/gu, 'е').replace(/ґ/gu, 'г');
const fold = (text: string): string =>
  same(
    text
      .normalize('NFC')
      .toLowerCase()
      .replace(/[\p{Cf}\u0301]/gu, '')
      .replace(/[’ʼ`´‘]/gu, "'")
      .replace(/[\p{L}]+/gu, word =>
        /\p{Script=Cyrillic}/u.test(word)
          ? word.replace(/[aceikmoptxy]/gu, letter => LOOKS[letter] ?? letter)
          : word
      )
      .replace(/\s+/gu, ' ')
  ).trim();
/** One pattern for a folded text. \b knows ASCII letters only: a Cyrillic word ends with (?!\p{L}). */
const folded = (...patterns: RegExp[]): RegExp =>
  new RegExp(patterns.map(pattern => same(pattern.source)).join('|'), 'iu');

const MONEY = folded(
  /грош|грощ|ден(ьг|ег|г)|кошти|коштів|в[оа]?зв?рат|плати(в|л)|плачу(?!\p{L})|проплат|[оа]плат|плат[іе]ж/u,
  /спис(а(ло|ли|но|ння|в|л)|ує|ують|ывают)|стяг(ну|ли|ує|ують)|usdt|(?<!\p{L})крипт|рефа(у)?нд/u,
  // «I shot the video on a phone» uses the same verb.
  /(зня|сня)(ли|ло|в|л|то|ла)(?!\p{L})(?![^.!?]*(ролик|відео|видео|крео|телефон|айфон|камер|пауз))/u,
  /(?<!\p{L})взя(ли|ло)(?!\p{L})|(перекину(в|ла)|переказа(в|ла)|пере(вів|вела|вел)) вам|транзакц|(?<!\p{L})банк|(?<!\p{L})чек(и|а|у)?(?!\p{L})|квитанц|инвойс|інвойс|отпис(ат|ыва)|відпис(ати|увати|атис)|(?<!\p{L})акт(и|а|у)?(?!\p{L})|(дешевш|дешевл|дешёв)\p{L}*|(?<!\p{L})винн(і|ы|а)?(?!\p{L})|(upgrade|апгрейд|проапгрейд)\p{L}*/u,
  /(?<!\p{L})(?<!за )рахун(ок|ку|ка)|(?<!\p{L})карт(к|(а|и|у|і|ою|е|ой)(?!\p{L}))(?!\p{L}* (товар|каталог|матер|файл|завдан|запуск))/u,
  /долл?ар|(?<!\p{L})бакс|гривн|гривен|(?<!\p{L})(грн|дол|євро)(?!\p{L})|[$€₴]|\b(usd|eur|uah)\b/u,
  /п[іо]д?пи(с|ш)к|\bsubscri(be|pt)/,
  /(знижк|скидк)(?!\p{L}* (на|для|в|у) \p{L}*\s?(товар|каталог))|дешевше|дешевле|промокод|виплат|выплат|компенс|відшкод|возмещ/u,
  /(скас|відмін|отмен|відмов|отказ|відключ|отключ|вимкн|перейти|змін|поміня|смен)\p{L}* [^.!?]{0,30}(тариф|продовж|продлен|продлев)/u,
  /тариф\p{L}*[^.!?]{0,25} (так і |ще |все |досі )?(не |нема)|(нема|немає|нет|без) (\p{L}+ )?тариф|(куп|придба|приобр)\p{L}* [^.!?]{0,30}(тариф|план|доступ|простір|пространств|soty)/u,
  /refund|money|\b(over)?charge[ds]?\b|\bpa(id|y|ying|yed)\b|payment|invoice|receipt|discount|promo ?code|payout|chargeback|\bbill(ed|ing)?\b|\bfees?\b|(?<!product )\bcard\b|\bbank\b/,
  /\b(cancel|stop|end|downgrade|upgrade|change|switch)\w* (\w+ ){0,2}(plan|renewal|trial|membership|tariff)\b|\b(bought|purchased) (\w+ ){0,2}(plan|space|soty|access)|\bmy plan (is not|isn't|did not|didn't|does not|doesn't)|money back/
);

const ACCOUNT =
  /(ак+[ао]?ун?т|(?<!\p{L})акк?(?!\p{L})|обліков|учетн|профіл|профил|прост[іо]р(?!\p{L})|пространств[оа]?(?!\p{L}))/u
    .source;
const CANNOT =
  /(не ?(можу|могу|можем|може|вдається|удается|виходить|виходе|получаеть?ся|вийшло|получилось|дає|дает)|ніяк|никак|can ?not|can ?'?t|unable to|couldn'?t|not able to|won'?t let me|doesn'?t let me)/
    .source;
const ACCESS = folded(
  /злама(ли|в|но)(?!ся)|взлом|викрали|вкрали|украли|hacked|stolen|compromised/,
  new RegExp(
    `${CANNOT} [^.!?]{0,30}((?<!\\p{L})(за|уві|вві|у|ві|в|во|ва)й?ти(?!\\p{L})|зайт|залог[іи]н|авториз|потрапити|попасти|попасть|sign(ing)? ?in|log(ging)? ?(in|on)|get in(to)?\\b|\\baccess|\\benter\\b)`
  ),
  /(?<!\p{L})не ?в?пуска|let me in\b|locked out|logged me out|kicked me|lost (my )?access|no access|(login|log ?in|sign ?in) (does not|doesn'?t|is not|isn'?t|fail)/u,
  /(вхід|вход|логін|логин)\p{L}* не (працю|работа)|(викину|выкину|вибил|выбил|розлогін|разлогин)\p{L}*/u,
  /(доступ|access) (\p{L}+ )?(заборон|запре|закрит|закрыт|denied)|(користувач|пользовател|user)\p{L}* [^.!?]{0,15}(не існ|не сущ|не знайд|не найд|not found|does not exist)|(невірн|неправильн|неверн)\p{L}* (\p{L}+ )?(пароль|логін|логин|користувач|пользовател)/u,
  /(?<!\p{L})не заход(ит|ить|е)(?!\p{L})|(видалил|удалил|вигнал|выгнал|прибрал|исключил|виключил)\p{L}* (мене|меня) |(мене|меня) (\p{L}+ ){0,2}(видалил|удалил|вигнал|выгнал|прибрал|исключил|виключил)|(kicked|removed) (me|from)/u,
  /не (бачу|вижу) (\p{L}+ ){0,2}(прост(о|і)ру?|пространств\p{L}*)(?!\p{L})|(власник|владел)\p{L}* [^.!?]{0,20}(звільн|уволи|пішов|пішла|ушел|зник|помер)|(колишн|бывш)\p{L}* [^.!?]{0,30}доступ/u,
  /^(?!.*(фб|фейсбук|facebook|\bfb\b|кабінет|кабинет)).*забан|(змін(и|іть)|поміняй(те)?|смени(те)?|поменяй(те)?|(change|update) my)(?!\p{L}) (\p{L}+ ){0,3}(пошт|почт|мейл|мыло|e-?mail)/u,
  /не (приход|прийш|пришл|пришел)\p{L}* [^.!?]{0,20}(лист|письм|код(?!\p{L}))|(лист|письм|код)\p{L}* [^.!?]{0,25}не (приход|прийш|пришл|пришел)/u,
  new RegExp(`${ACCOUNT}\\p{L}* [^.!?]{0,15}не (відкр|откр|працю|работа|заход|захож|вантаж|груз)`),
  /(заб[уы](в|ла|л|ли)|втрати(в|ла)|потеря(л|ла)|скин(ути|ьте)|сброс\p{L}*|віднов\p{L}*|восстанов\p{L}*) (\p{L}+ ){0,2}(парол|доступ|пошт|почт)/u,
  /(forgot|reset|recover|restore|lost) (\w+ ){0,2}(password|account|access|e-?mail)/,
  /(втра|зник|потеря|пропа|забра|закри|закры|відібра|нема|немає|нет|без|поверн|верн|дай|надай|відкрий|открой)\p{L}* (\p{L}+ ){0,2}доступ(?!н)/u,
  /(?<!\p{L})доступ(?!н)\p{L}* (\p{L}+ ){0,2}(втра|зник|пропа|забра|закри|закры|нема|немає|нет(?!\p{L}))/u,
  new RegExp(`(віднов|восстанов|поверн|верн|розблок|разблок)\\p{L}* (\\p{L}+ ){0,2}${ACCOUNT}`),
  // A cabinet that Facebook has blocked is not an account of ours.
  new RegExp(
    `^(?!.*(фб|фейсбук|facebook|\\bfb\\b)).*((заблок|забан|деактив)\\p{L}*[^.!?]{0,25}(${ACCOUNT}|мене|меня)|(${ACCOUNT}|мене|меня)\\p{L}*[^.!?]{0,15}(заблок|забан))`
  ),
  /\b(block|bann?|suspend|deactivat|disabl)(ed)? (\w+ ){0,2}(account|space)|account (\w+ ){0,2}(blocked|banned|suspended|disabled|deactivated)/,
  new RegExp(
    `(вид[ае]л|уд[ао]л|стер|стір|сотр|знищ|закри|закры)\\p{L}* (\\p{L}+ ){0,2}(${ACCOUNT}|(?<!\\p{L})дан(і|их|ные|ных|ими)(?!\\p{L}))`
  ),
  /\b(delete|erase|remove|wipe|close) ((?!from\b)[\w']+ ){0,2}(account|profile|data|space)\b|personal data|персональн\p{L}* дан|gdpr/u,
  new RegExp(`(перенес|перекин|переда(й|т|ч)|перепи[сш])\\p{L}* (\\p{L}+ ){0,2}(тариф|${ACCOUNT})`),
  /transfer (\w+ ){0,2}(plan|space|account)|(change|new) (\w+ ){0,2}owner|(змін|поміня|смен|зроб|сдела)\p{L}* [^.!?]{0,30}(власник|владел)/u,
  /(зроб|сдела|дода|добав|признач)(и|іть|й|йте|ь|ьте|ите)(?!\p{L}) (\p{L}+ ){0,2}(мене|меня|мені|мне)(?!\p{L})|(give|grant) me (\w+ )?(access|admin|rights|permission)|make me (an? |the )?(admin|owner)/u,
  /(хтось|хтос|кто-?то|чужий|чужой|невідом|неизвестн)[^.!?]{0,40}(ак+а?ун?т|простор|простір)|(someone|somebody) (\w+ ){0,5}(account|space)/
);

const FILE =
  /(файл|фаил|пап[кц]|тек(а|и|у)(?!\p{L})|відео|видео|ролик|крео|креатив|матеріал|материал|транскрипт|картин|проєкт|проект|завдан)/u
    .source;
const GONE = folded(
  /пропа(в|л|де|да)|поді(вся|вались|валися|лась|лася|лось|лося|лись|лися)|подева|загуб|слете(л|в)|(?<!\p{L})зн[іи]к|щез|ісчез|исчез|втрати(в|ла|ли|ло)|втрачен|потеря(л|на|ны|но)|disappear|missing|vanish|\blost\b|\bgone\b/u,
  /(видали|стер|удали|очисти|затер)(л|в)?(ось|ося|ися|ись|ася|ась|ся)|\b(were|was|got|been|are|is) (\w+ )?(deleted|erased|wiped)|deleted (itself|themselves)/,
  /(?<!\p{L})(куди|куда)(-то)? (\p{L}+ ){0,2}(поді|діл|дев|дел|подева|пропа|зник)/u
);
/** Said of the files themselves: «I cannot see my files», «the folder is empty». */
const UNSEEN = folded(
  new RegExp(
    `(не ?(бачу|вижу|видно|знаходжу|нахожу|відображ\\p{L}*|отобража\\p{L}*)|не (можу|могу) (знайти|найти)|нема|немає|нету?) (?!звук|голос|кноп|вільн|свобод|місц|мест|в |у |на )(\\p{L}+ ){0,3}${FILE}`
  ),
  new RegExp(
    `(?<!\\p{L})(мо(їх|їми|ї|и|их|я|є)|свої\\p{L}*|своих|всі|все|всіх|всех|половин\\p{L}*) (\\p{L}+ ){0,2}${FILE}\\p{L}*[^.!?]{0,20} (нема|немає|нету?|не видно|не бачу|не вижу)(?!\\p{L})`
  ),
  new RegExp(
    `(?<!\\p{L})(де|где) (діл\\p{L}* )?(мо(ї|я|є|и|е|й)|всі|все|наші|наши) (\\p{L}+ )?${FILE}`
  ),
  // The originals a compression leaves in place: not found means lost, not «where is the result».
  /(can ?'?t|can ?not|couldn'?t) (find|see) [^.!?]{0,30}\boriginals?\b|(не ?(бачу|вижу|знаходжу|нахожу|видно)|не (можу|могу) (знайти|найти)) [^.!?]{0,25}(оригинал|оригінал)/u,
  /(тепер|теперь|зараз|сейчас) (\p{L}+ ){0,2}(нічо(го)?|ничего|ничо) (не ?ма(є)?|нет)(?!\p{L})/u,
  /(пап[кц]|прост[іо]р|пространств|провідник|тек[аи])\p{L}*[^.!?]{0,25}(порожн|пуст)|(порожн|пуст)\p{L}* (\p{L}+ ){0,2}(папк|прост[іо]р|пространств)|нічого не лишилось|ничего не осталось|(всередині|внутри|там|тут|сегодня|сьогодні) (\p{L}+ )?(нічого(?! не)|ничего(?! не)|пусто|порожньо)/u,
  /(?<!\p{L})(каталог|запуск)(ів|ов) (\p{L}+ )?(нема|немає|нету?)(?!\p{L})|(?<!\p{L})(нема|немає|нету?) (\p{L}+ )?(каталог|запуск)(ів|ов)(?!\p{L})/u,
  /(can ?'?t|can ?not|don'?t|do not|couldn'?t|no longer) (see|find|open) (any of )?(my|our|the|any) (\w+ )?(files?|folders?|videos?|materials?|creatives?)|where (are|is|did) (all )?(my|our) (\w+ )?(files?|folders?|videos?|creatives?)|(space|folder) (is|looks|became) (\w+ )?empty/
);
const TODAY = folded(
  new RegExp(
    `${FILE}[^!?]*(сьогодні|сегодня|тепер|зараз|сейчас|а вже) [^!?]{0,15}(нема|немає|нету?)(?!\\p{L})`
  )
);
/** A sound or a button that is gone is a fault, not a lost file. */
const PART = folded(
  /(пропа|зник|щез|исчез)\p{L}* (звук|голос|кнопк)|(звук|голос|кнопк\p{L}*) (пропа|зник|щез|исчез)|(sound|audio|button)\p{L}* (is |has |have |are )?(gone|missing|disappear|vanish)/u
);
const FILES = folded(/файл|папк|\bfiles?\b|folder/);
const THINGS = folded(
  new RegExp(FILE),
  /каталог|прост(ір|ор)|пространств|пропало (все|всё|усе)|(все|всё|усе) (\p{L}+ )?(пропало|зникло|исчезло|видалил|удалил|стерл)|\bfiles?\b|folder|video|clips?\b|footage|project|creative|catalog|everything|space|робот(а|у|и)(?!\p{L})|(моя|всю|вся) работ/u
);
const ASKED = folded(
  /покли(ч|к)|позов\p{L}* (\p{L}+ )?(человек|чел|люд|оператор|менеджер|кого)|(з|с|із) (жив\p{L}* )?(людин|человек|оператор|менеджер|підтримк|поддержк)\p{L}*/u,
  /(говорити|говорить|спілкуватис|общать?с)\p{L}* (з|с|із) |жив(а|у|ою|ої|ого|ой|ым|ий|ый) (людин|человек|чел|оператор)|(?<!\p{L})(оператор|менеджер)|(потрібн|нужен|нужн|хочу|дайте|треба|надо)\p{L}* (жив\p{L}* )?(людин|человек|спеціаліст|специалист)/u,
  /(talk|speak|chat|connect me) (to|with) (a |an |some)?(real |live |actual )?(human|person|someone|one|body|agent|operator|support|manager)|(real|live|actual) (human|person|agent)|call (a )?(human|person)|need (a )?(human|person|agent|operator|manager)|human (please|support|help)|(is|are) there (a |any)?(human|person|people|one|body)|(?<!\p{L})(є|есть) [^.!?]{0,12}(хтось|хто|кто|живий|живой|живі|живые)/u,
  // Whoever threatens or complains is not to be answered by a machine.
  /шахра|мошен|обман|скарг|жалоб|(?<!\p{L})(поліці|полици|юрист|адвокат|кіберполі)|(?<!\p{L})(в|до|у) суд(у|а)?(?!\p{L})|\bscam|\bfraud|\blawyer|\bpolice\b|\bcomplain|\bsue\b|legal action/u,
  /(?<!\p{L})кидал(ово|и|а)(?!\p{L})|(так|цього|этого) (\p{L}+ )?не (залишу|оставлю)|(напишу|розкажу|расскажу) (\p{L}+ ){0,3}(чат|канал|відгук|отзыв)|bad review/u
);
/** Whoever has emptied the trash and writes about it wants something back, and nothing brings it back. */
const EMPTIED = folded(
  /(очист|почист|вичист|вычист|спорожн)(ив|ил)\p{L}* (\p{L}+ ){0,3}(кошик|корзин)|(кошик|корзин)\p{L}* (\p{L}+ ){0,3}(очист|почист|вичист|вычист|спорожн)(ив|ил)/u,
  /emptied (\w+ ){0,3}(trash|bin)\b|(видалил|видалив|удалил|стерла|стер)\p{L}* (\p{L}+ ){0,3}(назавжди|навсегда|насовсем)|deleted (\w+ ){0,4}(permanently|for good|forever)/u
);
/** «Give it back»: what exactly is told by the rest of the message, and money by its absence. */
const BACK = folded(
  /(?<!\p{L})(по|воз|від)?в[еи]рн(и|іть|ить|іт|ите|итє)(?!\p{L})|верта(й|йте)(?!\p{L})|give (it|them|that) back/u
);

/** «How do I call a person into my space?» is about members. */
const INVITE = folded(/(як|как) [^,.!?]*покли\p{L}* [^,.!?]*(в|у|до) [^,.!?]*(прост|команд)/u);

export function sensitiveOf(raw: string): Sensitive | null {
  const text = fold(raw);
  if (MONEY.test(text)) return 'money';
  // Access first: «втратив доступ до простору» is not a lost file.
  if (ACCESS.test(text)) return 'access';
  const lost = (GONE.test(text) || BACK.test(text)) && THINGS.test(text);
  if (EMPTIED.test(text)) return 'files';
  if (UNSEEN.test(text) || TODAY.test(text) || (lost && (!PART.test(text) || FILES.test(text))))
    return 'files';
  if (BACK.test(text)) return 'money';
  if (ASKED.test(text) && !INVITE.test(text)) return 'asked';
  return null;
}

const THANKS = folded(
  /^(дяк|спасиб|спс|вдячн|благодар|thank|thx|tnx|ty$|(ок|окей|ok|okay|добре|хорошо|супер|чудово|отлично|зрозумі(в|ла|ло)|поня(л|ла|тно)|чекаю|жду|great|perfect|understood)$)/
);
const BESIDE_THANKS = folded(
  /^(дуже|вам|тобі|тебе|велике|большое|щиро|сердечно|за|for|the|your|a|lot|so|very|much|you|many|допомогу|помощь|відповідь|ответ|help|answer|все|всё|усе|всім|ок|окей|ok|okay|добре|хорошо|супер|клас|класс|чудово|отлично|зрозуміло|понятно|great|good|perfect|got|it|вже|уже|тепер|теперь|now|працює|запрацювало|работает|заработало|works|working|і|и|та|а)$/
);
/** Nothing but thanks or «ok, I am waiting»: nobody has to answer it. One word more, and it is a question like any other. */
export function isThanks(text: string): boolean {
  if (/[?\d]/u.test(text)) return false;
  const words = fold(text).match(/\p{L}+/gu) ?? [];
  return (
    words.length > 0 &&
    words.length <= 9 &&
    words.some(word => THANKS.test(word)) &&
    words.every(word => THANKS.test(word) || BESIDE_THANKS.test(word))
  );
}
