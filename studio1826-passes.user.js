// ==UserScript==
// @name         v1.16.32 Studio 1826 — Пропуска списком (Авангард)
// @namespace    studio1826
// @version      1.16.32
// @description  Кнопка «Оформить пропуск» в окне ввода открытых линий Bitrix24: список ФИО + дата → пропуска в Авангарде оформляются по очереди с проверкой; в Авангарде — кнопка «Пропуска списком» и часы машин за сегодня
// @updateURL    https://raw.githubusercontent.com/1826studio/studio-1826-installer/main/studio1826-passes.user.js
// @downloadURL  https://raw.githubusercontent.com/1826studio/studio-1826-installer/main/studio1826-passes.user.js
// @match        https://1826studio.bitrix24.ru/*
// @match        https://my.avanguard.pro/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_openInTab
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.openInTab
// @grant        unsafeWindow
// ==/UserScript==

// Отдельный скрипт, не часть «Основного» (studio1826.user.js).
// Bitrix24 и Авангард — разные сайты, поэтому они общаются через хранилище Tampermonkey:
//   Bitrix кладёт задание {id, names, from, to} → открывает вкладку Авангарда с #s1826-job=<id> →
//   эта вкладка оформляет пропуска по одному (запросом к API сайта, как кнопка «Сохранить») и пишет результат
//   по каждому имени → Bitrix показывает ✓/✗. «Оформлен» — только когда новый пропуск нашёлся в списке сайта.
// Задание берёт только вкладка, открытая с его id, — обычная открытая вкладка Авангарда его не трогает.

(function () {
  'use strict';

  const VERSION = '1.16.32';
  const DEFAULT_GUESTS_URL = 'https://my.avanguard.pro/account/354/guests';

  // ── Чистые функции (тесты: tests/passes.test.js) ───────────────────────────

  // Госномер: буква, 3 цифры, 2 буквы, регион 2–3 цифры. Латиницу клиентов (A123BC) переводим в кириллицу.
  const PLATE_LETTERS = 'АВЕКМНОРСТУХ';
  const LATIN_TO_CYR = { A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х' };
  // Буквы берём любые: клиенты пишут и «Е334аб34». Номер не из 12 «номерных» букв Авангард примет только
  // как «специальный номер» (отдельная галочка в окне) — это решает `plateIsSpecial`.
  const PLATE_IN_TEXT = /(^|[^0-9A-Za-zА-Яа-яЁё])([A-Za-zА-Яа-яЁё])[\s-]*(\d{3})[\s-]*([A-Za-zА-Яа-яЁё]{2})[\s-]*(\d{2,3})(?:\s*RUS)?(?=$|[^0-9A-Za-zА-Яа-яЁё])/i;

  /** «е334ав34», «A 123 BC 777 RUS» → { number: 'Е334АВ', region: '34' }; не номер — null. */
  function parsePlate(text) {
    const m = PLATE_IN_TEXT.exec(' ' + String(text || '') + ' ');
    if (!m) return null;
    const cyr = (s) => s.toUpperCase().split('').map((c) => LATIN_TO_CYR[c] || c).join('');
    return { number: cyr(m[2]) + m[3] + cyr(m[4]), region: m[5] };
  }

  /** В номере есть буквы, которых нет на обычных номерах (Б, Д, латинская D…) — вводим как специальный. */
  function plateIsSpecial(plate) {
    return Boolean(plate) && !new RegExp(`^[${PLATE_LETTERS}]\\d{3}[${PLATE_LETTERS}]{2}$`).test(plate.number);
  }

  /** Подпись строки списка: «Иванов Иван · Е334АВ 34». По ней же скрипт в Авангарде восстанавливает ФИО и номер. */
  function passLabel(name, plate) {
    return plate ? `${name} · ${plate.number} ${plate.region}` : name;
  }

  /** «Иванов Иван · Е334АВ 34» → { name, plate } */
  function splitLabel(label) {
    const m = /^(.*?)\s*·\s*([A-ZА-ЯЁ]\d{3}[A-ZА-ЯЁ]{2})\s+(\d{2,3})$/.exec(String(label || '').trim());
    return m ? { name: m[1], plate: { number: m[2], region: m[3] } } : { name: String(label || '').trim(), plate: null };
  }

  // Отчество: «…овна», «…евич», «…ична»; «оглы/кызы» идут следом отдельным словом
  const PATRONYMIC = /^[А-ЯЁа-яё]+(?:(?:ович|евич|ьич|ич)(?:а|у|ем)?|(?:овн|евн|ичн)(?:а|ы|е|ой|у))$/i; // и в падежах: «…Петровича», «…Эдуардовне»
  const PATRONYMIC_TAIL = /^(?:оглы|кызы|улы|уулу)$/i;
  const PURE_NAME_LINE = /^[A-Za-zА-Яа-яЁё.'’\- ]+$/;

  // Вежливые слова из сообщений клиентов — не люди
  const STOP_PHRASES = /(^|[^А-Яа-яЁёA-Za-z])(добр(?:ый|ого) (?:день|дня|вечер|вечера)|доброе утро|доброго утра|здравствуйте|здравствуй|привет(?:ствую)?|спасибо(?: большое| заранее)?|благодарю|пожалуйста|до свидания|хорошего (?:дня|вечера)|оформите|оформить|оформи|нужен|нужны|нужно|пропуска|пропуск|пропусков|на завтра|на сегодня|вот|список|гости|гостей|участники|участников|на|для|ещё|еще|я|мы|нас|нам|втро[её]м|вдво[её]м|вчетвером|подруга|подруги|друг|друзья|коллега|коллеги|фотограф|визажист|стилист|модель|модели|ассистент|гость|будем|будет|приедем|приедут|приеду|машине|машину|на машине|авто|автомобиль|номер|гос номер|госномер|с уважением|большое|съ[её]мка|съ[её]мки|зал|завтра|сегодня|послезавтра|тел|телефон|бронь|брони|ок|окей|хорошо|ждём|ждем|подскажите|придём|придем|придут|список гостей)(?=$|[^А-Яа-яЁёA-Za-z])/gi;

  /**
   * Сообщение клиента → только содержательное: без приветствий и благодарностей. С `noise` (вставка из выделения
   * или буфера) — ещё без телефонов, почты, ссылок, дат, времени, «Зал 110» и отдельных чисел (номера машин
   * сохраняются); тире между словами — граница, как запятая. Набранное вручную числа не теряет: там они — ошибка.
   */
  function cleanMessage(text, { noise = false } = {}) {
    let s = String(text || '');
    if (!noise) {
      for (let i = 0; i < 3; i++) s = s.replace(STOP_PHRASES, '$1');
      return s.replace(/[!?:«»"]/g, ' ').replace(/[ \t]+$/gm, '').replace(/^[ \t]+/gm, '');
    }
    s = s.replace(/^\s*(?:\d+\s*[.)]|[-–—•*])\s*/gm, ''); // нумерация «1.», «2)», «-»
    // Номера машин прячем, чтобы чистка чисел их не задела
    const plates = [];
    s = s.replace(new RegExp(PLATE_IN_TEXT.source, 'gi'), (m, pre) => {
      plates.push(m.slice(pre.length));
      return `${pre}\u0001${plates.length - 1}\u0002`;
    });
    s = s
      .replace(/(^|[^А-Яа-яЁёA-Za-z])(?:с|до|по|в|к|на|зал|зале|№)(?=\s*\d)/gi, '$1 ') // «с 10:00 до 14:00», «Зал 110»
      .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
      .replace(/\S+@\S+\.\S+/g, ' ')
      .replace(/(?:\+7|8)[\s\-()]*\d{3}[\s\-()]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/g, ' ')
      .replace(/\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?/g, ' ')
      .replace(/\d{1,2}:\d{2}/g, ' ')
      // Отдельные числа — шум; «Е33ав34» (смесь букв и цифр) оставляем: это опечатка в номере, её надо показать
      .replace(/(^|[^\dA-Za-zА-Яа-яЁё\u0001])\d+(?![\dA-Za-zА-Яа-яЁё\u0002])/g, '$1 ')
      .replace(/[()]/g, ' ')
      .replace(/\s[-–—]\s/g, ', ');
    for (let i = 0; i < 3; i++) s = s.replace(STOP_PHRASES, '$1'); // подряд идущие («Добрый день, спасибо»)
    s = s
      .replace(/([А-Яа-яЁёA-Za-z]{3,})\.(?=\s|,|$)/g, '$1') // точка в конце фразы, но не у инициалов «В.А.»
      .replace(/(^|\s)\.+(?=\s|$)/g, '$1')
      .replace(/\u0001(\d+)\u0002/g, (m, n) => plates[Number(n)]);
    return s.replace(/[!?:«»"]/g, ' ').replace(/[ \t]+$/gm, '').replace(/^[ \t]+/gm, '');
  }

  /**
   * Клиенты переносят строки посреди ФИО: «Воронцова Лилия Эдуардовна Хван\nВалерия Алексеевна».
   * В подряд идущих строках из одних слов ФИО заканчивается на отчестве (не первым словом: «Шостакович…» — фамилия).
   * Строка без отчества остаётся как есть («Иванов Иван», «Прокопчук»). Обрывок «Хван» склеивается со следующей
   * строкой, только если там отчество и вместе выходит не больше трёх слов. Остальные строки не трогаем.
   */
  function splitByPatronymics(text) {
    const out = [];
    let run = [];
    const flush = () => {
      const names = [];
      let cur = [];
      run.forEach((words, li) => {
        for (let j = 0; j < words.length; j++) {
          cur.push(words[j]);
          if ((cur.length >= 2 && PATRONYMIC.test(words[j])) || (cur.length >= 3 && PATRONYMIC_TAIL.test(words[j]))) {
            if (PATRONYMIC_TAIL.test(words[j + 1] || '')) cur.push(words[++j]);
            names.push(cur); cur = [];
          }
        }
        if (!cur.length) return;
        const next = run[li + 1] || [];
        const k = next.findIndex((w) => PATRONYMIC.test(w));
        const glue = k >= 0 && cur.length + k + 1 <= 3 && !cur.some((w) => PATRONYMIC.test(w));
        if (!glue) { names.push(cur); cur = []; }
      });
      if (cur.length) names.push(cur);
      out.push(...names.map((n) => n.join(' ')));
      run = [];
    };
    // Запятая и «;» — тоже граница строки, но ФИО через неё может продолжаться («…Хван,\nВалерия Алексеевна»)
    for (const line of text.split('\n')) {
      for (const seg of line.split(/[,;]/)) {
        const bare = seg.replace(/^\s*(?:\d+\s*[.)]|[-–—•*])\s*/, '').trim();
        if (!bare) continue;
        if (PURE_NAME_LINE.test(bare)) run.push(bare.split(/\s+/));
        else { flush(); out.push(seg.trim()); }
      }
    }
    flush();
    return out.join('\n');
  }

  /**
   * Список пропусков из вставленного текста: по строке (или через «;» и «,»), без нумерации, пробелов и повторов.
   * Номер машины — в строке с ФИО или отдельной строкой: отдельный номер достаётся первому ФИО без машины,
   * а если такого нет — пропуск на «Машина». Строки с цифрами, но без понятного номера — в `invalid`.
   */
  function parseNames(text) {
    const entries = [];
    const loosePlates = [];
    const invalid = [];
    for (const raw of splitByPatronymics(cleanMessage(String(text || '').replace(/[ \t]+и[ \t]+/gi, '\n'))).split(/[\n;,]+/)) {
      let piece = raw
        .replace(/^\s*(?:\d+\s*[.)]|[-–—•*])\s*/, '') // «1.», «2)», «-», «•»
        .replace(/\s+/g, ' ')
        .trim();
      if (!piece) continue;
      const known = splitLabel(piece);
      let plate = known.plate;
      if (plate) piece = known.name;
      else {
        plate = parsePlate(piece);
        if (plate) piece = (' ' + piece + ' ').replace(PLATE_IN_TEXT, '$1').replace(/[\s·:—–-]+$|^[\s·:—–-]+/g, '').replace(/\s+/g, ' ').trim();
      }
      if (/\d/.test(piece)) { invalid.push(raw.trim()); continue; }
      if (!piece) { if (plate) loosePlates.push(plate); continue; }
      entries.push({ name: properName(piece), plate });
    }
    for (const plate of loosePlates) {
      const free = entries.find((e) => !e.plate);
      if (free) free.plate = plate; else entries.push({ name: 'Машина', plate });
    }
    const names = [];
    const duplicates = [];
    const seen = new Set();
    for (const e of entries) {
      const label = passLabel(e.name, e.plate);
      const key = normalize(label);
      if (seen.has(key)) { duplicates.push(label); continue; }
      seen.add(key);
      names.push(label);
    }
    // Отчество не в именительном («Воронцовой Лилии Эдуардовны») — пропуск выйдет на «кого»: показываем, чтобы поправили
    const oblique = names.filter((l) => /(?:ович|евич|ьич)(?:а|у|ем)(?:\s|$)|(?:овн|евн|ичн)(?:ы|е|ой|у)(?:\s|$)/i.test(splitLabel(l).name));
    return { names, duplicates, invalid, oblique };
  }

  /** «прокопчук юлия», «ХВАН валерия» → «Прокопчук Юлия», «Хван Валерия». Инициалы и смешанный регистр не трогаем. */
  function properName(s) {
    const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    return s.replace(/[A-Za-zА-Яа-яЁё]+/g, (w, i) => {
      if (s.charAt(i + w.length) === '.') return w; // «В.А.»
      if (/^(?:оглы|кызы|улы|уулу)$/i.test(w)) return w.toLowerCase();
      if (w === w.toLowerCase() || (w === w.toUpperCase() && w.length > 1)) return cap(w);
      return w;
    });
  }

  /**
   * Текст для поля из выделения или буфера: оставляем только строки, похожие на ФИО или номер машины
   * («Здравствуйте! Вот список:», время, телефоны отбрасываются). Нет ни одной такой строки — ''.
   */
  const NAME_LIKE = /^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё.'’\-]*(?: [A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё.'’\-]*){0,3}$/;
  const COMPANY = /(^|\s)(ИП|ООО|ОАО|ЗАО|ПАО|АО|НКО|АНО)(\s|$)/;
  const STATUS_WORD = /^(ушел|ушёл|новый|на месте|архив|разрешить выезд|машина не заезжала|не заезжала|стоит)$/i; // колонки «Статус» и «Сегодня»
  const NAME_PARTICLE = /^(?:оглы|кызы|улы|уулу|ибн|бен|де|фон|ван|ди|да|ла)$/i;
  /** `dropped` (необязательно) — сюда попадут одиночные слова, похожие на фамилию, которые не взяты («для Петрова»). */
  function prefillText(selected, clipboard, dropped = null) {
    for (const raw of [selected, clipboard]) {
      const text = String(raw || '').trim();
      if (!text || text.length > 5000) continue;
      // Выделение из таблицы — ячейки через табуляцию: каждая ячейка отдельно. Названия аккаунтов (ИП, ООО…) не люди.
      const cells = text.split(/[\n\t]+/).filter((line) => !COMPANY.test(line.trim()) && !STATUS_WORD.test(line.trim()));
      // Сначала чистим и делим всё сообщение целиком (ФИО может переходить через строку), потом отбираем строки
      const split = splitByPatronymics(cleanMessage(cells.join('\n').replace(/[ \t]+и[ \t]+/gi, '\n'), { noise: true }));
      const allLower = text === text.toLowerCase();
      const lines = split.split('\n').filter((line) => {
        const { names, invalid } = parseNames(line);
        // Строка с опечаткой в номере остаётся: в поле её видно, «Оформить» не даст запустить, пока не исправят
        if (invalid.length) return /[A-Za-zА-Яа-яЁё]{2,}/.test(line);
        return names.length > 0 && names.every((label) => {
          const { name, plate } = splitLabel(label);
          if (plate && name === 'Машина') return true;
          const words = splitLabel(line.trim()).name.split(/\s+/).filter(Boolean);
          // Одно слово из сообщения — почти всегда не человек («Ок», «Бронь»); исключение — фамилия с инициалами
          if (words.length < 2 && !plate) {
            if (dropped && NAME_LIKE.test(name) && /^[A-ZА-ЯЁ]/.test(words[0] || '')) dropped.push(name);
            return false;
          }
          // В обычном сообщении ФИО пишут с заглавных: «получается с собой паспорт» — не ФИО
          if (!allLower && !words.every((w) => /^[A-ZА-ЯЁ]/.test(w) || NAME_PARTICLE.test(w))) return false;
          return NAME_LIKE.test(name);
        });
      });
      if (lines.length && lines.length <= 50) return lines.map((l) => l.trim()).join('\n');
    }
    return '';
  }

  function normalize(s) {
    return String(s).toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  }

  /** Дата для input[type=date]: YYYY-MM-DD по местному времени. */
  function isoDate(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function addDays(date, days) {
    const d = new Date(date);
    d.setDate(d.getDate() + days);
    return d;
  }

  /** «2026-10-24» → «24.10.2026» */
  function humanDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
  }

  function periodText(from, to) {
    return from === to ? humanDate(from) : `${humanDate(from)} – ${humanDate(to)}`;
  }

  // ── Данные Авангарда (api.avanguard.pro) ───────────────────────────────────

  /** Период одного дня в формате API: местное время без пояса, как отправляет сам сайт. */
  function apiPeriod(iso) {
    return { dateStart: `${iso}T00:00:00`, dateFinish: `${iso}T23:59:59` };
  }

  /** Время из API (UTC; бывает без «Z») → миллисекунды, или NaN. */
  function parseApiTime(value) {
    if (!value) return NaN;
    const s = String(value).trim();
    return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  }

  /** Начало и конец местного дня «YYYY-MM-DD» в миллисекундах. */
  function dayBounds(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return { start: new Date(y, m - 1, d).getTime(), end: new Date(y, m - 1, d + 1).getTime() - 1 };
  }

  /** Пропуск из API действует хотя бы часть дня `iso`. */
  function guestCoversDay(guest, iso) {
    const { start, end } = dayBounds(iso);
    const from = parseApiTime(guest.dateStart);
    const to = parseApiTime(guest.dateFinish);
    return !Number.isNaN(from) && !Number.isNaN(to) && from <= end && to >= start;
  }

  const plateKey = (number, region) => `${String(number || '').toUpperCase().replace(/\s+/g, '')} ${String(region || '').trim()}`.trim();

  /** Пропуска того же человека (и той же машины, если она указана) на этот день, без архивных. */
  function matchingPasses(guests, name, iso, plate = null) {
    return (guests || []).filter((g) => !g.isArchived &&
      normalize(g.name || '') === normalize(name) &&
      guestCoversDay(g, iso) &&
      (!plate || plateKey(g.carNumber, g.carRegion) === plateKey(plate.number, plate.region)));
  }

  /** Пропуска для строки таблицы: то же ФИО (ячейка целиком) и тот же номер машины, если он есть. */
  function guestsForRow(nameText, carText, guests) {
    const name = normalize(nameText);
    const car = normalize(carText).replace(/\s+/g, '');
    return [...guests].filter((g) => g && g.name && normalize(g.name) === name &&
      (g.carNumber ? car.includes(normalize(g.carNumber).replace(/\s+/g, '')) : !/\d/.test(car)));
  }

  /** Событие журнала проходов → 'in' (въезд) | 'out' (выезд) | null. Учитываем только машины: «Въезд/Выезд». */
  function eventKind(event) {
    const name = String((event && event.eventName) || '').toLowerCase();
    if (/выезд/.test(name)) return 'out';
    if (/въезд/.test(name)) return 'in';
    if (name) return null;
    // Без названия — по коду: 21, 23 … 37 въезд, 22, 24 … 38 выезд
    const code = Number(event && event.event);
    if (code >= 21 && code <= 38) return code % 2 ? 'in' : 'out';
    return null;
  }

  /**
   * Сколько машина стояла за день: пары «въезд → выезд» внутри дня [dayStart, now].
   * Стоит сейчас — считаем до `now`. Выезд без въезда за день — заехала раньше: считаем с начала дня.
   * → { ms, inside, seen } (seen — были ли события за этот день)
   */
  function parkedTime(events, dayStart, now) {
    const list = (events || [])
      .map((e) => ({ t: parseApiTime(e.time), kind: eventKind(e) }))
      .filter((e) => e.kind && !Number.isNaN(e.t) && e.t <= now)
      .sort((a, b) => a.t - b.t);
    let inside = null;
    let known = false; // знаем ли, где была машина до текущего события
    let ms = 0;
    let seen = false;
    for (const e of list) {
      if (e.t < dayStart) { inside = e.kind === 'in' ? dayStart : null; known = true; continue; }
      seen = true;
      if (e.kind === 'in') { if (inside === null) inside = e.t; }
      else if (inside !== null) { ms += e.t - inside; inside = null; }
      else if (!known) ms += e.t - dayStart;
      known = true;
    }
    if (inside !== null) ms += now - inside;
    return { ms, inside: inside !== null, seen: seen || inside !== null };
  }

  /** 8100000 → «2 ч 15 мин», 2700000 → «45 мин» */
  function formatDuration(ms) {
    const minutes = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return h ? `${h} ч${m ? ` ${m} мин` : ''}` : `${m} мин`;
  }

  /** Код для мира страницы (см. patchPageWorld). Это шаблонная строка: «\/» в ней теряет «\», поэтому без регулярок. Тест проверяет разбор. */
  function pageWorldCode() {
    return `(function () {
      var raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
      var timers = new Set();
      window.requestAnimationFrame = function (cb) {
        if (!document.hidden) return raf(cb);
        var id = setTimeout(function () { timers.delete(id); cb(performance.now()); }, 16);
        timers.add(id);
        return id;
      };
      window.cancelAnimationFrame = function (id) {
        if (timers.has(id)) { timers.delete(id); clearTimeout(id); } else caf(id);
      };
      // Ответ сайта со списком посетителей — копия для колонки «Сегодня» (строки таблицы идут в его порядке)
      var isGuests = function (url) { return String(url).indexOf('/api/guests?') >= 0; };
      var post = function (url, text) {
        try { window.dispatchEvent(new CustomEvent('s1826-guests', { detail: JSON.stringify({ url: url, text: text }) })); } catch (e) {}
      };
      var origFetch = window.fetch;
      if (origFetch) window.fetch = function (input) {
        var p = origFetch.apply(this, arguments);
        try {
          var url = String((input && input.url) || input);
          if (isGuests(url)) p.then(function (r) { r.clone().text().then(function (t) { post(url, t); }, function () {}); }, function () {});
        } catch (e) {}
        return p;
      };
      var open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (method, url) { this.__s1826url = String(url); return open.apply(this, arguments); };
      XMLHttpRequest.prototype.send = function () {
        var xhr = this;
        if (isGuests(xhr.__s1826url || '')) xhr.addEventListener('load', function () {
          try {
            var t = xhr.responseType === '' || xhr.responseType === 'text' ? xhr.responseText : JSON.stringify(xhr.response);
            post(xhr.responseURL || xhr.__s1826url, t);
          } catch (e) {}
        });
        return send.apply(this, arguments);
      };
    })();`;
  }

  // ── Брони клиента в открытых линиях (сделки «Аренда №…») ────────────────────

  // Стадии воронки по умолчанию (crm.dealcategory.stage.list 0) — чтобы не спрашивать Bitrix каждый раз
  const DEAL_STAGES = {
    NEW: 'Новая', UC_2LZNKA: 'Предоплачен', UC_X22T12: 'Оранжевый Терминал', UC_75UHT6: 'Уголок Предоплачен',
    UC_S21W1T: 'Проверено', UC_0I4GPT: 'Проверено (несколько броней)', UC_2F3KA8: 'Рентал', UC_C0WFLK: 'Админы',
    UC_HF6L1U: 'Сформировать счет на оплату', UC_8NO1SM: 'Оплата по счету', UC_B7UKVK: 'Оплата в конце месяца',
    UC_7UM022: 'Фотошкола', UC_CTRX3Q: 'На обработку Степе', WON: 'Аренда завершена',
    LOSE: 'Отмена брони (без возврата)', APOLOGY: 'Отмена брони (с возвратом)',
  };
  const DEAL_BRANCHES = { 109: 'Академическая', 111: 'Павелецкая', 113: 'Серпуховская' };

  /** Зал из строки состава брони: «…, Зал 70 (П)(2300) - 1шт, Доплата…» → «Зал 70 (П)». */
  function hallFromProducts(text) {
    const items = String(text || '').split(/,\s*/).map((s) => s.trim()).filter(Boolean);
    for (const item of items) {
      const m = /^(.*?\((?:П|С|А|П\.|С\.)\))\s*\(\d[\d\s.]*\)\s*-\s*\d+\s*шт/i.exec(item);
      if (m && /зал|гример|циклорам|студ|фон|комнат|лофт|место/i.test(m[1])) return m[1].trim();
    }
    for (const item of items) {
      const m = /^((?:Зал|Гример\S*|Циклорам\S*)[^(]*?(?:\([^)]{1,3}\))?)\s*\(\d/i.exec(item);
      if (m) return m[1].trim();
    }
    return '';
  }

  /** «2026-10-25T10:00:00+03:00» → { iso: '2026-10-25', date: '25.10', time: '10:00' } — время студии, как в строке. */
  function bxDateTime(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(value || ''));
    return m ? { iso: `${m[1]}-${m[2]}-${m[3]}`, date: `${m[3]}.${m[2]}`, year: m[1], time: `${m[4]}:${m[5]}` } : null;
  }

  const money = (v) => {
    const n = Math.round(Number(String(v == null ? '' : v).split('|')[0]));
    return Number.isFinite(n) && n > 0 ? `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ₽` : '';
  };

  /** Сделка из crm.deal.list → то, что показываем. `today` — «YYYY-MM-DD». */
  function dealSummary(deal, today, hallNames = {}) {
    const start = bxDateTime(deal.UF_CRM_DATETIME_START);
    const end = bxDateTime(deal.UF_CRM_DATETIME_END);
    const hall = hallFromProducts(deal.UF_CRM_PRODUCTCONTROL) || hallNames[String(deal.UF_CRM_ORDER_PLACE_LIST)] || '';
    const stageId = String(deal.STAGE_ID || '');
    const stage = DEAL_STAGES[stageId.replace(/^C\d+:/, '')] || '';
    const cancelled = /^(?:C\d+:)?(LOSE|APOLOGY)$/.test(stageId);
    const when = !start ? 'unknown' : start.iso < today ? 'past' : start.iso === today ? 'today' : 'future';
    const thisYear = today.slice(0, 4);
    return {
      id: String(deal.ID),
      title: deal.TITLE || `Сделка №${deal.ID}`,
      date: start ? (start.year === thisYear ? start.date : `${start.date}.${start.year}`) : '',
      iso: start ? start.iso : '',
      time: start ? (end && end.iso === start.iso ? `${start.time}–${end.time}` : start.time) : '',
      hall,
      sum: money(deal.OPPORTUNITY),
      due: money(deal.UF_CRM_CASH),
      stage,
      branch: DEAL_BRANCHES[deal.UF_CRM_1726582733243] || '',
      cancelled,
      when,
    };
  }

  /** «25.10 10:00–12:00 · Зал 70 (П) · 3 700 ₽ · Предоплачен» */
  function dealLine(s) {
    return [s.date && `${s.date}${s.time ? ` ${s.time}` : ''}`, s.hall, s.sum, s.stage].filter(Boolean).join(' · ');
  }

  /** Предстоящие и сегодняшние — сверху по времени, прошедшие — ниже, свежие первыми. */
  function sortDeals(list) {
    const upcoming = list.filter((d) => d.when === 'today' || d.when === 'future').sort((a, b) => (a.iso + a.time).localeCompare(b.iso + b.time));
    const rest = list.filter((d) => !upcoming.includes(d)).sort((a, b) => (b.iso + b.time).localeCompare(a.iso + a.time));
    return [...upcoming, ...rest];
  }

  /**
   * Варианты под время суток (часы компьютера): 05–11 — только «Здравствуйте», 12–17 — ещё «Добрый день»,
   * 18–04 — ещё «Добрый вечер». «Хорошего дня» — только до 18:00, «хорошего вечера» — только с 18:00.
   */
  function donePool(list, hour) {
    const evening = hour >= 18 || hour < 5;
    const day = hour >= 12 && !evening;
    const pool = list.filter((m) => {
      if (/^Добрый день/i.test(m) && !day) return false;
      if (/^Добрый вечер/i.test(m) && !evening) return false;
      if (/хорошего дня/i.test(m) && evening) return false;
      if (/хорошего вечера/i.test(m) && !evening) return false;
      return true;
    });
    return pool.length ? pool : list;
  }

  /**
   * Новое поле ввода после «✅ Пропуск готов»: если в конце стоит прошлый вставленный ответ — меняем его на новый,
   * иначе дописываем с новой строки (набранное вручную не трогаем).
   */
  function placeDoneMessage(current, prev, text) {
    const body = String(current || '').replace(/\s+$/, '');
    if (prev && body.endsWith(prev)) {
      const before = body.slice(0, body.length - prev.length).replace(/\s+$/, '');
      return before ? `${before}\n${text}` : text;
    }
    return body ? `${body}\n${text}` : text;
  }

  /**
   * Случайный ответ «пропуск готов», не такой, как прошлый. Примерно в трети случаев (если `link` есть) — с адресом
   * и случайной подводкой к нему.
   */
  function pickDoneMessage(pool, last, link, intros = [], rnd = Math.random) {
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    for (let i = 0; i < 10; i++) {
      let text = pick(pool);
      if (link && intros.length && rnd() < 0.35) text += `\n\n${pick(intros)}\n${link}`;
      if (text !== last || pool.length < 2) return text;
    }
    return pool.find((m) => m !== last) || pool[0];
  }

  // Только самостоятельные тройки цифр и полные госномера, без телефонов и сумм.
  function parkingNumbers(comment) {
    const text = String(comment || '').replace(/[А-ЯЁA-Z]\s*(\d{3})\s*[А-ЯЁA-Z]{2}(?:\s*\d{2,3})?/gi, ' $1 ');
    return [...new Set([...text.matchAll(/(?<![\d])\b(\d{3})\b(?![\d])/g)].map(m => m[1]))];
  }

  function confirmedCars(text) {
    const cars = new Map();
    for (const raw of text.split(/[\n,;]+/)) {
      const line = raw.trim();
      if (!line) continue;
      const plate = parsePlate(line);
      const full = plate && plateKey(plate.number, plate.region);
      const compact = line.replace(/[\s-]/g, '').replace(/RUS$/i, '');
      if (!/^\d{3}$/.test(line) && !(full && /^[а-яёa-z]\d{3}[а-яёa-z]{2}\d{2,3}$/i.test(compact))) {
        throw new Error('Проверьте строку «' + line + '». Укажите один госномер или три цифры на строку.');
      }
      const digits = plate ? plate.number.slice(1, 4) : line;
      if (cars.has(digits) && cars.get(digits) !== full) throw new Error('Совпадают цифры ' + digits + '. Рассчитайте эти машины отдельно.');
      cars.set(digits, full);
    }
    if (!cars.size) throw new Error('Укажите хотя бы один госномер или три цифры.');
    return { numbers: [...cars.keys()], plates: Object.fromEntries(cars) };
  }

  function parkingCharge(ms) {
    const hours = Math.floor(ms / 3600000) + (ms % 3600000 > 15 * 60000 ? 1 : 0);
    return { hours, amount: hours * 150 };
  }

  const dayPassKey = label => {
    const { name, plate } = splitLabel(label);
    return plate ? 'car:' + plateKey(plate.number, plate.region) : 'person:' + normalize(name).replace(/\./g, '').split(' ').sort().join(' ');
  };

  function buildDayPassCandidates(deals, contacts = []) {
    const entries = [], issues = new Map(), seen = new Set();
    const flag = (id, message) => issues.set(id + ':' + message, { id: String(id), message });
    const contactMap = new Map(contacts.map(c => [String(c.ID), c]));
    let duplicates = 0;
    const add = (label, id) => {
      const key = dayPassKey(label);
      if (seen.has(key)) { duplicates++; return; }
      seen.add(key); entries.push({ label, source: String(id) });
    };
    const nonPerson = /(?:аренда|бронь|комментар|добав|фон|бархат|достав|стол|парков|тест|съемк|съёмк|оплат|мерседес|джили)/i;
    for (const deal of deals) {
      const id = deal.ID;
      if (String(deal.UF_CRM_1726582733243) !== '111' || deal.STAGE_SEMANTIC_ID === 'F' || /^(?:C\d+:)?(LOSE|APOLOGY)$/.test(String(deal.STAGE_ID))) continue;
      let comment = String(deal.COMMENTS || '').replace(/<br\s*\/?[^>]*>|<\/p>/gi, '\n').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');
      comment = comment.replace(new RegExp(PLATE_IN_TEXT.source, 'gi'), (whole, prefix) => {
        const plate = parsePlate(whole);
        if (plate) add(passLabel('Машина', plate), id);
        return prefix + '\n';
      });
      for (const number of parkingNumbers(comment)) flag(id, `Указано только «${number}». Добавьте полный госномер с регионом.`);
      const candidate = prefillText(comment, '');
      const parsed = parseNames(candidate);
      for (const label of parsed.names) {
        const name = splitLabel(label).name;
        const words = name.split(/\s+/);
        if (nonPerson.test(name) || words.length < 2 || words.length > 3 && !words.some(w => PATRONYMIC_TAIL.test(w)) || parsed.oblique.includes(label)) {
          flag(id, `«${name}» — это гость? Если да, укажите имя и фамилию.`); continue;
        }
        add(name, id);
      }
      const contact = contactMap.get(String(deal.CONTACT_ID));
      if (contact) {
        const name = [contact.LAST_NAME, contact.NAME, contact.SECOND_NAME].filter(Boolean).join(' ').trim();
        if (contact.LAST_NAME && contact.NAME && NAME_LIKE.test(name) && !COMPANY.test(name)) add(properName(name), id);
      } else {
        const title = String(deal.TITLE || '').trim();
        if (!nonPerson.test(title) && NAME_LIKE.test(title) && title.split(/\s+/).length >= 2 && title.split(/\s+/).length <= 3) add(properName(title), id);
      }
      if (comment.trim() && !parsed.names.length && !parkingNumbers(comment).length && !nonPerson.test(comment)) flag(id, 'Проверьте, есть ли в комментарии имена гостей или номера машин.');
    }
    return { entries, issues: [...issues.values()], duplicates };
  }

  function samePassPerson(left, right) {
    const words = value => normalize(value).replace(/\./g, '').split(' ').filter(Boolean);
    const a = words(left), b = words(right);
    if (dayPassKey(left) === dayPassKey(right)) return true;
    // В комментарии часто только фамилия и имя, а в готовом пропуске ещё отчество.
    const subset = (short, full) => short.length >= 2 && short.every(word => word.length > 2 && full.includes(word));
    if (subset(a, b) || subset(b, a)) return true;
    const initials = (short, full) => short.length === 2 && full.length === 3 && short.some(word => {
      if (word.length <= 2 || !full.includes(word)) return false;
      const tail = short.find(other => other !== word);
      return tail && tail.length <= 2 && full.filter(other => other !== word).map(other => other[0]).join('').startsWith(tail);
    });
    return initials(a, b) || initials(b, a);
  }

  function passCarDigits(number, region = '') {
    const plate = parsePlate(`${number || ''} ${region || ''}`);
    return plate ? plate.number.replace(/\D/g, '') : (String(number || '').match(/\d{3}/) || [''])[0];
  }

  function existingDayPass(guests, label, day) {
    const { name, plate } = splitLabel(label);
    const start = Date.parse(`${day}T00:00:00+03:00`);
    return guests.find(g => ![true, 1, '1', 'Y'].includes(g.isArchived) && parseApiTime(g.dateStart) < start + 86400000 && parseApiTime(g.dateFinish) >= start && (plate
      ? passCarDigits(g.carNumber, g.carRegion) === passCarDigits(plate.number, plate.region)
      : samePassPerson(String(g.name || ''), name)));
  }

  async function reconcileDayPasses({ labels, day, create }, service, progress = async () => {}) {
    const results = [];
    let guests = await service.list(day);
    for (const label of [...new Set(labels)]) {
      if (!label || !NAME_LIKE.test(splitLabel(label).name)) throw new Error('В списке есть некорректное имя');
      if (create && await service.stopped?.()) return { results, stopped: true };
      if (create) await progress(results, `Проверяю: ${label}`);
      let found = existingDayPass(guests, label, day);
      if (found) { results.push({ label, status: 'existing', id: found.id }); await progress(results); continue; }
      if (!create) { results.push({ label, status: 'missing' }); await progress(results); continue; }
      // Повторная проверка непосредственно перед POST: другой оператор мог уже оформить пропуск.
      guests = await service.list(day);
      found = existingDayPass(guests, label, day);
      if (found) { results.push({ label, status: 'existing', id: found.id }); await progress(results); continue; }
      try {
        // Пока Safari держал Битрикс в фоне, пропуск мог оформить другой оператор.
        if (await service.resumed?.()) {
          guests = await service.list(day);
          found = existingDayPass(guests, label, day);
          if (found) { results.push({ label, status: 'existing', id: found.id }); await progress(results); continue; }
        }
        await progress(results, `Оформляю: ${label}`);
        if (await service.stopped?.()) return { results, stopped: true };
        const id = await service.create(label, day);
        await progress(results, `Подтверждаю оформление: ${label}`);
        let saved;
        for (let attempt = 0; attempt < 4; attempt++) {
          guests = await service.list(day);
          saved = existingDayPass(guests, label, day);
          if (saved) break;
          await service.wait(400 + attempt * 600);
        }
        if (!saved) throw new Error('сайт принял запрос, но пропуск не подтверждён в списке');
        results.push({ label, status: 'created', id: saved.id || id });
      } catch (e) {
        if (e.reloading) throw e;
        if (['connection', 'server', 'login'].includes(e.issue)) {
          // После потери ответа на запись разрешена только повторная сверка.
          e.partial = results;
          throw e;
        }
        // Второй оператор мог оформить машину между чтением и POST.
        if (splitLabel(label).plate) {
          try {
            guests = await service.list(day);
            const existing = existingDayPass(guests, label, day);
            if (existing) {
              results.push({ label, status: 'existing', id: existing.id });
              await progress(results);
              continue;
            }
          } catch (readError) { if (readError.reloading) throw readError; }
        }
        results.push({ label, status: 'error', error: e.message });
        await progress(results);
        break; // После неопределённой записи не создаём повторно и останавливаем пачку.
      }
      await progress(results);
    }
    return { results };
  }

  const PARKING_CATALOG = { id: 65593, name: 'Парковка (1 час) (П)', measureCode: 796 };
  const isParkingRow = row => /^Парковка(?:\s|\()/i.test(String(row.PRODUCT_NAME || '').trim());

  function parkingReconciliation(products, report) {
    if (!Array.isArray(products) || !Array.isArray(report.rows)) throw new Error('Не получен полный список товаров или машин');
    const total = parkingTotals(report.rows);
    let bookedHours = 0, bookedAmount = 0;
    for (const row of products.filter(isParkingRow)) {
      const qty = Number(row.QUANTITY), price = Number(row.PRICE);
      if (!Number.isFinite(qty) || qty < 0 || !Number.isFinite(price) || price < 0) throw new Error('Некорректные часы или цена парковки в товарах');
      bookedHours += qty; bookedAmount += qty * price;
    }
    const deltaHours = Math.max(0, Math.round((total.hours - bookedHours) * 1000) / 1000);
    return { bookedHours, bookedAmount, requiredHours: total.hours, requiredAmount: total.amount,
      deltaHours, deltaAmount: deltaHours * 150, excessHours: Math.max(0, bookedHours - total.hours), complete: !total.incomplete };
  }

  function parkingDealMatches(deal, request) {
    const start = bxDateTime(deal.UF_CRM_DATETIME_START);
    const comment = String(deal.COMMENTS || '').replace(/<[^>]*>/g, ' ');
    const full = [...comment.matchAll(new RegExp(PLATE_IN_TEXT.source, 'gi'))].map(m => parsePlate(m[0])).filter(Boolean);
    const numbers = parkingNumbers(request.comment);
    return numbers.length > 0 && numbers.every(n => {
      const expected = request.plates?.[n];
      const same = full.filter(p => p.number.slice(1, 4) === n);
      return !expected || !same.length || same.some(p => plateKey(p.number, p.region) === expected);
    }) && start && start.iso === request.day && deal.CURRENCY_ID === 'RUB' && String(deal.UF_CRM_1726582733243) === '111' &&
      !/^(?:C\d+:)?(LOSE|APOLOGY)$/.test(String(deal.STAGE_ID)) && deal.STAGE_SEMANTIC_ID !== 'F' &&
      numbers.every(number => parkingNumbers(comment).includes(number));
  }

  // Добавляем отдельную строку: другие товары, скидки и существующие строки не перезаписываются.
  async function addMissingParking(rest, dealId, request, report, expectedProducts, trace = {}) {
    trace.writeAttempted = false;
    trace.phase = 'deal';
    if (!/^\d+$/.test(String(dealId))) throw new Error('Не выбрана бронь');
    const deal = await rest('crm.deal.get', { id: dealId });
    if (!parkingDealMatches(deal, request)) throw new Error('Дата, номера, валюта или статус брони изменились — выполните сверку заново');
    trace.phase = 'products';
    const products = await rest('crm.deal.productrows.get', { id: dealId });
    const plan = parkingReconciliation(products, report);
    if (!plan.complete) throw new Error('Не все машины рассчитаны — добавление заблокировано');
    if (JSON.stringify(products) !== JSON.stringify(expectedProducts)) throw new Error('Товары изменились после сверки. Нажмите «Обновить сверку»');
    if (Math.abs(plan.bookedAmount - plan.bookedHours * 150) > .01) throw new Error('Проверьте цену парковки в товарах');
    if (!plan.deltaHours) return { products, plan, added: 0 };
    trace.phase = 'catalog';
    let product;
    try {
      product = await rest('crm.product.get', { id: PARKING_CATALOG.id });
    } catch (error) {
      if (error.issue !== 'bitrix_error') throw error;
      trace.phase = 'catalog_alt';
      const { product: item } = await rest('catalog.product.get', { id: PARKING_CATALOG.id });
      if (Number(item?.id) === PARKING_CATALOG.id && item.active === 'Y') product = { NAME: item.name, ACTIVE: item.active };
    }
    if (!product || product.NAME !== PARKING_CATALOG.name || product.ACTIVE !== 'Y') throw new Error('Не найден действующий товар «Парковка (1 час) (П)»');
    trace.phase = 'add';
    trace.writeAttempted = true;
    let writeError;
    try {
      await rest('crm.item.productrow.add', { fields: { ownerId: Number(dealId), ownerType: 'D', productId: PARKING_CATALOG.id,
        price: 150, quantity: plan.deltaHours, measureCode: PARKING_CATALOG.measureCode } });
    } catch (error) {
      writeError = error;
      trace.recoveryReason = error.issue === 'bitrix_timeout' ? 'bitrix_timeout' : 'bitrix_error';
    }
    // Ответ мог потеряться после сохранения. Повторяем только чтение.
    trace.phase = 'verify';
    let saved, after;
    for (const delay of [0, 800, 1600]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      try {
        saved = await rest('crm.deal.productrows.get', { id: dealId });
      } catch (error) {
        if (error.issue !== 'bitrix_timeout' || delay) throw error;
        continue;
      }
      after = parkingReconciliation(saved, report);
      if (after.bookedHours === plan.bookedHours + plan.deltaHours && Math.abs(after.bookedAmount - plan.bookedAmount - plan.deltaAmount) <= .01) break;
      if (delay === 1600 || after.bookedHours !== plan.bookedHours || after.bookedAmount !== plan.bookedAmount) {
        if (writeError) { trace.phase = 'add'; throw writeError; }
        throw new Error('Не удалось подтвердить результат записи.');
      }
    }
    return { products: saved, plan: after, added: plan.deltaHours };
  }

  function parkingStamp(value) {
    return new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value)) + ' МСК';
  }

  function parkingPlate(guest) {
    const parsed = parsePlate(`${guest.carNumber || ''} ${guest.carRegion || ''}`);
    return parsed ? plateKey(parsed.number, parsed.region) : plateKey(guest.carNumber, guest.carRegion);
  }

  function parkingTotals(rows) {
    return rows.reduce((total, row) => {
      if (row.error) { total.incomplete = true; return total; }
      const charge = parkingCharge(row.ms);
      total.ms += row.ms; total.hours += charge.hours; total.amount += charge.amount;
      return total;
    }, { ms: 0, hours: 0, amount: 0, incomplete: false });
  }

  function parkingReport(rows, day, snapshot = null) {
    let totalMs = 0, totalAmount = 0, totalHours = 0;
    const lines = [`Парковка за ${day}. Тариф 150 ₽/ч.`];
    if (snapshot) {
      lines.push(`Данные по состоянию на ${parkingStamp(snapshot.until)}.`);
      lines.push(`Расчёт сформирован: ${parkingStamp(snapshot.calculatedAt)}.`);
    }
    let incomplete = false;
    for (const row of rows) {
      if (row.error) { lines.push(`${row.number}: ${row.error}`); incomplete = true; continue; }
      const charge = parkingCharge(row.ms);
      totalMs += row.ms; totalAmount += charge.amount; totalHours += charge.hours;
      lines.push(`${row.number}: ${formatDuration(row.ms)}${row.inside ? ' (машина ещё на парковке)' : ''} → ${charge.hours} ч × 150 ₽ = ${charge.amount} ₽`);
    }
    lines.push(`${incomplete ? 'Подытог по найденным машинам' : 'Итого'}: ${formatDuration(totalMs)}; к оплате ${totalHours} ч — ${totalAmount} ₽.`);
    lines.push('Остаток свыше 15 минут округляется до следующего часа.');
    return lines.join('\n');
  }

  // Подсказка для копирования, не источник автоматической записи в CRM.
  const COMMON_FIRST = new Set(`
    аврора агата азат айгуль айдар алекс александр александра алексей алена алина алиса алия алла алёна
    амина амир анастасия анатолий ангелина андрей анна антон арина арсений артем артемий артур артём
    богдан борис вадим валерий валерия василий василиса вера вероника виктор виктория виолетта виталий
    влад владимир владислав галина георгий глеб григорий давид дамир даниил даниэль дарина дарья даша
    денис диана дмитрий ева евгений евгения егор екатерина елена елизавета жанна злата иван игнат игорь
    ильдар илья инна ирина камилла карина каролина катерина катя кира кирилл кристина ксения лариса лев
    лиана лиза лилия лина люба любовь людмила майя макар максим маргарита марина мария марк матвей маша
    мила милана мирон михаил надежда назар наталия наталья никита николай нина нонна оксана олег олеся
    ольга павел петр полина пётр раман рамиль регина ренат рита роберт роман ростислав руслан сабина
    самира саша светлана семён сергей софия софья станислав стас стефания тамара татьяна тимофей тимур
    ульяна федор фёдор элина эльнара эмилия эрик юлиана юлия юрий яна ярослав ярослава
  `.trim().split(/\s+/));
  const FAMILY_NAME = /(?:[а-яё]{2,}(?:ов|ев|ёв|ин|ын|ский|ская|цкий|цкая|енко|ян|швили|дзе|ова|ева|ёва|ина|ына))$/i;
  const NOT_PERSON = /^(?:один|магазин|логин|вход|человек|сколько|время|хочу|можете|можем|буду|будут|будем|стоит|придёт|придет|добавьте|запишите|для|это|уточните|здравствуйте|завтра|сегодня|спасибо|хорошо|отлично|привет|добрый|доброе|день|вечер|утро|можно|будет|нужно|подскажите|пожалуйста|аренда|съёмка|съемка|бронь|зал|павелецкая|серпуховская|парковка|машина|авто|номер|телефон|адрес|оплата|готово|готов|пропуск|пропуска|доставка|студия|москва|мерседес|тойота|киа|бмв|хендай|шкода|ауди|nissan|kia|bmw|toyota|audi|mercedes|ок|да|нет)$/i;

  function messagePassText(raw) {
    if (!raw || raw.length > 20000) return '';
    const output = new Map();
    const add = text => output.set(normalize(text), text);
    for (let line of raw.split(/[\n;,]+|\s+и\s+/i)) {
      const plates = [];
      line = line.replace(new RegExp(PLATE_IN_TEXT.source, 'gi'), (match, prefix) => {
        const plate = parsePlate(match);
        if (plate) plates.push(plateKey(plate.number, plate.region));
        return prefix + ' ';
      });
      const named = /(?:^|\s)(?:фио|имя|фамилия|отчество|меня зовут)\s*[:—-]?\s+/i;
      const explicit = named.test(line);
      const text = cleanMessage(line.replace(named, ' '), { noise: true }).replace(/[«»"()]/g, ' ').trim();
      if (!COMPANY.test(text) && !STATUS_WORD.test(text)) {
        const chunks = text.match(/[A-Za-zА-Яа-яЁё]+(?:[-’'][A-Za-zА-Яа-яЁё]+)*\.?/g) || [];
        const first = w => w.toLowerCase().split('-').every(part => COMMON_FIRST.has(part));
        const strong = w => first(w) || FAMILY_NAME.test(w) || PATRONYMIC.test(w);
        const capital = w => /^[А-ЯЁA-Z]/.test(w);
        let group = [];
        const flush = () => {
          if (group.length && (explicit || group.some(first) || group.some(w => strong(w) && (capital(w) || group.length > 1)) || group.length >= 2 && group.every(capital))) {
            for (const name of splitByPatronymics(group.join(' ')).split('\n')) {
              if (NAME_LIKE.test(name)) add(properName(name));
            }
          }
          group = [];
        };
        for (const word of chunks) {
          if (NOT_PERSON.test(word) || (!capital(word) && !explicit && !strong(word) &&
              !(chunks.length <= 3 && chunks.some(first) && chunks.every(w => w === w.toLowerCase())) && !NAME_PARTICLE.test(word))) {
            flush(); continue;
          }
          if (word.length > 1 || word.endsWith('.')) group.push(word);
        }
        flush();
      }
      plates.forEach(add);
    }
    return [...output.values()].join('\n');
  }

  function contactPhone(value) {
    const digits = String(value || '').replace(/\D/g, '');
    return /^(?:[78])?\d{10}$/.test(digits) ? digits.slice(-10) : '';
  }

  function butlerRequest(text) {
    const lines = text.replace(/[\u200b-\u200f\ufeff]/g, '').split(/\r?\n/).map(x => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
    const header = /^Пропуска на Павелецкую №\s*(1826-\d{4}-\d+)$/i.exec(lines[0]);
    if (!header) return null;
    const date = /^(?:[а-яё]{2},? )?(\d{1,2}) ([а-яё]+) (\d{4})(?: · Зал (\d+) м[²2])?$/i.exec(lines[1]);
    const contact = /^Контакт: (.+?),\s*([+\d ()-]+)$/i.exec(lines[2]);
    if (!date || !contact) return null;
    const month = 'января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ').indexOf(date[2].toLowerCase()) + 1;
    const day = date[3] + '-' + String(month).padStart(2, '0') + '-' + date[1].padStart(2, '0');
    if (!month || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) return null;
    const entries = [];
    for (let i = 3; i < lines.length;) {
      const section = /^(Участники|Машины)\s*\((\d+)\):$/i.exec(lines[i++]);
      if (!section) return null;
      const end = i + Number(section[2]);
      if (end > lines.length) return null;
      for (; i < end; i++) {
        const value = lines[i].replace(/^\d+[.)]\s*|^[-•]\s*/, '');
        if (/^Машины/i.test(section[1]) ? !parsePlate(value) : !/^[\p{L}.’' -]+$/u.test(value)) return null;
        entries.push(value);
      }
    }
    if (!entries.length) return null;
    return { day, hall: date[4] ? 'Зал ' + date[4] : '', phone: contactPhone(contact[2]), name: contact[1],
      number: header[1], text: entries.join('\n') };
  }

  async function matchButler(rows, request, rest, current) {
    const matches = [];
    if (!request.hall || !request.phone) return { matches, message: 'Не хватает зала или телефона. Выберите бронь вручную.' };
    let incomplete = rows.some(r => r.group === 'Зал не указан');
    const contacts = new Map();
    for (const row of rows.filter(r => r.group === request.hall)) {
      if (!current()) return null;
      const id = row.contact;
      if (!/^[1-9]\d*$/.test(id)) { incomplete = true; continue; }
      if (!contacts.has(id)) {
        try { contacts.set(id, await rest('crm.contact.get', { id })); }
        catch { contacts.set(id, null); }
      }
      const person = contacts.get(id);
      const phones = Array.isArray(person?.PHONE) ? person.PHONE.map(p => contactPhone(p?.VALUE)).filter(Boolean) : [];
      if (String(person?.ID) !== id || !phones.length) { incomplete = true; continue; }
      if (phones.includes(request.phone)) {
        const sameName = String(person.NAME || '').trim().toLowerCase() === request.name.toLowerCase();
        matches.push({ id: row.id, sameName, conflict: !!person.NAME && !sameName });
      }
    }
    const unique = matches.length === 1 && !incomplete && !matches[0].conflict;
    const message = incomplete ? 'Не все контакты удалось сверить. Выберите бронь вручную.' :
      !matches.length ? 'Совпадений по залу и телефону нет. Выберите бронь вручную.' :
      matches.length > 1 ? 'Совпадений по телефону: ' + matches.length + '. Выберите бронь.' :
      matches[0].conflict ? 'Телефон совпал, имя отличается. Проверьте бронь.' :
      matches[0].sameName ? 'Совпали зал, телефон и имя.' : 'Совпали зал и телефон.';
    return { matches, message, selected: unique ? matches[0].id : '' };
  }

  function equipmentKey(name) {
    return String(name || '').toLowerCase().replace(/ё/g, 'е').replace(/[х×]/g, 'x')
      .replace(/\s*\([пс]\.?\)\s*$/i, '').replace(/[^\p{L}\d]+/gu, '');
  }

  function equipmentRequest(text) {
    const lines = text.replace(/[\u200b-\u200f\ufeff]/g, '').split(/\r?\n/).map(x => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
    if (!/^Заявка на оборудование №\s*1826-\d{4}-\d+/i.test(lines[0])) return null;
    const hall = /^(Павелецкая|Серпуховская) · Зал (\d+) м[²2]$/i.exec(lines[1]);
    const date = /^(\d\d)\.(\d\d)\.(\d{4}) · (\d\d?:\d\d)\s*[–—-]\s*(\d\d?:\d\d)$/.exec(lines[2]);
    if (!hall || !date) return null;
    const day = date[3] + '-' + date[2] + '-' + date[1];
    const stamp = time => Date.parse(day + 'T' + time.padStart(5, '0') + ':00+03:00');
    const start = stamp(date[4]), end = stamp(date[5]);
    if (!(end > start) || new Date(start + 10800000).toISOString().slice(0, 10) !== day) return null;
    const ids = new Set(), items = new Map();
    let phone = '';
    for (const line of lines.slice(3)) {
      const ref = /^Номер брони для сверки:\s*№?\s*(\d+)/i.exec(line) ||
        /^Сделка в Битриксе:\s*https:\/\/1826studio\.bitrix24\.ru\/crm\/deal\/details\/(\d+)\/?$/i.exec(line);
      if (ref) ids.add(ref[1]);
      if (/^Телефон:/i.test(line)) phone = contactPhone(line);
      if (!/^[•-]/.test(line)) continue;
      const item = /^[•-]\s*(.*?)\s+[×xх]\s*(\d+)(?:\s*·.*)?$/i.exec(line);
      if (!item || !Number(item[2])) return null;
      const key = equipmentKey(item[1]);
      if (!key) return null;
      items.set(key, { name:item[1], key, qty:(items.get(key)?.qty || 0) + Number(item[2]) });
    }
    if (!items.size) return null;
    return { day, start, end, branch:/^П/i.test(hall[1]) ? '111' : '113', hall:'Зал ' + hall[2],
      phone, ids:[...ids], items:[...items.values()] };
  }

  // Полуоткрытые интервалы: выдача в 19:00 не пересекается с возвратом в 19:00.
  function equipmentUsage(request, bookings) {
    return request.items.map(item => {
      const uses = [];
      for (const b of bookings) {
        if (b.hall === request.hall || b.start >= request.end || b.end <= request.start) continue;
        const qty = b.products.reduce((n, p) => {
          if (equipmentKey(p.PRODUCT_NAME) !== item.key) return n;
          const count = Number(p.QUANTITY);
          if (!Number.isFinite(count) || count < 0) throw new Error('Проверьте количество в брони №' + b.id);
          return n + count;
        }, 0);
        if (qty) uses.push({ hall:b.hall, start:Math.max(request.start, b.start), end:Math.min(request.end, b.end), qty });
      }
      const peak = list => Math.max(0, ...list.map(u => list.reduce((n, v) =>
        n + (v.start <= u.start && v.end > u.start ? v.qty : 0), 0)));
      const halls = [...new Set(uses.map(u => u.hall))].map(hall => hall + ' × ' + peak(uses.filter(u => u.hall === hall)));
      return { ...item, peak:peak(uses), halls };
    });
  }

  async function equipmentBookings(request, rest, current) {
    const filter = { UF_CRM_1726582733243: request.branch,
      '<UF_CRM_DATETIME_START':new Date(request.end).toISOString(),
      '>UF_CRM_DATETIME_END':new Date(request.start).toISOString() };
    const bookings = new Map();
    let partial = false;
    for (let start = 0; start < 1000; start += 50) {
      if (!current()) return null;
      const page = await rest('crm.deal.list', { filter, order:{ ID:'ASC' }, start,
        select:['ID','STAGE_ID','STAGE_SEMANTIC_ID','CONTACT_ID','UF_CRM_1726582733243','UF_CRM_DATETIME_START','UF_CRM_DATETIME_END','UF_CRM_PRODUCTCONTROL'] });
      if (!Array.isArray(page)) throw new Error('Не удалось получить брони.');
      for (const d of page) {
        if (d.STAGE_SEMANTIC_ID === 'F' || /^(?:C\d+:)?(LOSE|APOLOGY)$/.test(d.STAGE_ID)) continue;
        if (String(d.UF_CRM_1726582733243) !== request.branch) continue;
        const from = Date.parse(d.UF_CRM_DATETIME_START), to = Date.parse(d.UF_CRM_DATETIME_END);
        if (!(to > from) || !/^\d+$/.test(d.ID)) { partial = true; continue; }
        if (from >= request.end || to <= request.start) continue;
        const id = String(d.ID);
        if (id === request.exclude) continue;
        bookings.set(id, { id, start:from, end:to, contact:String(d.CONTACT_ID || ''), products:[], fallback:hallFromProducts(d.UF_CRM_PRODUCTCONTROL) });
      }
      if (page.length < 50) break;
      if (start === 950) throw new Error('Слишком много броней. Проверьте расписание вручную.');
    }
    const rows = [...bookings.values()];
    for (const row of rows) {
      if (!current()) return null;
      try {
        const products = await rest('crm.deal.productrows.get', { id:row.id });
        if (!Array.isArray(products) || !products.length) throw new Error();
        row.products = products;
      } catch { partial = true; }
      const halls = new Set(row.products.map(p => /^Зал\s*(\d+)\b/i.exec(String(p.PRODUCT_NAME || '').trim())?.[1]).filter(Boolean));
      if (!halls.size) {
        const fallback = /^Зал\s*(\d+)\b/i.exec(row.fallback);
        if (fallback) halls.add(fallback[1]);
      }
      if (halls.size === 1) row.hall = 'Зал ' + [...halls][0];
      else if (!halls.size && row.products.some(p => /^Грим[её]р/i.test(p.PRODUCT_NAME))) row.hall = 'Гримёрная';
      else { row.hall = 'Бронь №' + row.id; partial = true; }
    }
    return { rows, partial };
  }

  async function checkEquipment(request, rest, current) {
    const bookings = await equipmentBookings(request, rest, current);
    if (!bookings) return null;
    const { rows, partial } = bookings;
    const candidates = rows.filter(b => b.hall === request.hall && b.start <= request.start && b.end >= request.end);
    let match = null;
    if (request.ids.length === 1) match = candidates.find(b => b.id === request.ids[0]);
    else if (!request.ids.length && request.phone && !partial) {
      const matching = [];
      let complete = true;
      for (const b of candidates) {
        if (!current()) return null;
        if (!/^[1-9]\d*$/.test(b.contact)) { complete = false; continue; }
        try {
          const person = await rest('crm.contact.get', { id:b.contact });
          const phones = person.PHONE.map(p => contactPhone(p.VALUE)).filter(Boolean);
          if (String(person.ID) !== b.contact || !phones.length) complete = false;
          else if (phones.includes(request.phone)) matching.push(b);
        } catch { complete = false; }
      }
      if (complete && matching.length === 1) match = matching[0];
    }
    return { id:match?.id, partial, items:equipmentUsage(request, rows) };
  }

  function equipmentActions(el, raw, request) {
    const box = shield(document.createElement('div'));
    box.className = 's1826p-equipment';
    box.innerHTML = '<button type="button">Свободно ли оборудование?</button> <button type="button" disabled>Открыть бронирование</button><div role="status" hidden></div>';
    const [check, open, result] = box.children;
    const current = () => box.isConnected && el.innerHTML === raw && butlerChat(el);
    check.onclick = async () => {
      if (!current() || check.disabled) return;
      check.disabled = open.disabled = true;
      open.onclick = null;
      result.hidden = false;
      result.textContent = 'Проверяю брони и товары других залов…';
      try {
        const report = await checkEquipment(request, bitrixRest, current);
        if (!report || !current()) return;
        const lines = [report.id ? 'Бронь №' + report.id : 'Бронь не найдена'];
        if (report.partial) lines.push('⚠ Неполные данные. Проверьте расписание вручную.');
        lines.push('Другие залы · максимум одновременно');
        for (const item of report.items) {
          lines.push(item.name + ' × ' + item.qty + ' — занято ' + item.peak + (item.halls.length ? '\n' + item.halls.join(' · ') : ''));
        }
        result.textContent = lines.join('\n');
        if (report.id) {
          open.disabled = false;
          open.onclick = () => { if (current()) window.open('/crm/deal/details/' + report.id + '/', '_blank', 'noopener'); };
        }
      } catch (error) { result.textContent = 'Проверка не завершена. ' + error.message; }
      finally { check.disabled = false; }
    };
    return box;
  }

  const LINE_TEXT = '.bx-im-message-default-content__text-container, .bx-im-message-default-content__text, .bx-im-message-text__container, .bx-im-message-base__text, .bx-im-message-content__text, .bx-im-message-default-content__container, .bx-im-message-base__body .bx-im-message-text, .bx-im-message-base__body .bx-im-message-base__content';
  const COPY_CLASS = 's1826p-message-copy';
  const lineCache = new WeakMap();

  function lineBody(el) {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('button, time, blockquote, [contenteditable], [class*="__author"], [class*="__time"], [class*="__status"], [class*="__quote"], [class*="message-quote"], [class*="bx-im-attach"], [class*="message-reaction"]').forEach(n => n.remove());
    copy.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
    copy.querySelectorAll('div,p,li').forEach(n => n.append('\n'));
    return copy.textContent;
  }

  function lineText(el) {
    return messagePassText(lineBody(el));
  }

  let copyNotice;
  function showCopied(button, value) {
    copyNotice?.remove();
    if (!button.isConnected) return;
    const notice = document.createElement('div');
    copyNotice = notice;
    notice.className = 's1826p-copy-notice';
    notice.setAttribute('role', 'status');
    notice.style.cssText = 'position:fixed;bottom:18px;left:18px;z-index:2147483647;box-sizing:border-box;max-width:min(420px,90vw);max-height:35vh;overflow:auto;background:#41171e;color:white;border-radius:12px;padding:12px 16px;box-shadow:0 6px 24px #0003;font:14px/1.45 system-ui;white-space:pre-wrap;overflow-wrap:anywhere';
    const title = document.createElement('strong');
    title.textContent = '✓ Скопировано';
    notice.append(title, '\n', value);
    (button.closest('dialog[open]') || document.body).append(notice);
    const dismiss = () => {
      notice.remove();
      if (copyNotice === notice) copyNotice = null;
    };
    notice.addEventListener('click', dismiss);
    setTimeout(dismiss, 5000);
  }

  async function copyLine(el, button) {
    const value = butlerChat(el) ? butlerRequest(lineBody(el))?.text || lineText(el) : lineText(el);
    if (!value || !button.isConnected) return;
    copyNotice?.remove();
    let copied = false;
    try { await navigator.clipboard.writeText(value); copied = true; } catch {
      const field = document.createElement('textarea');
      field.value = value;
      field.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.append(field);
      field.select();
      try { copied = document.execCommand('copy'); } catch { /* ручное копирование ниже */ }
      field.remove();
    }
    if (!button.isConnected) return;
    if (!copied) {
      const dialog = shield(document.createElement('dialog'));
      dialog.innerHTML = '<p>Скопируйте выделенный текст вручную</p><textarea readonly rows="6"></textarea><button type="button">Закрыть</button>';
      dialog.querySelector('button').onclick = () => dialog.close();
      dialog.querySelector('textarea').value = value;
      dialog.onclose = () => dialog.remove();
      document.body.append(dialog); dialog.showModal(); dialog.querySelector('textarea').select();
      return;
    }
    showCopied(button, value);
    button.textContent = '✓ Скопировано';
    setTimeout(() => { if (button.isConnected) button.textContent = 'Копировать'; }, 1600);
  }

  function syncLineCopy(panel) {
    const scopes = new Set(document.querySelectorAll('.bx-imol-content-openlines, .bx-imol-content-openlines__container'));
    for (const row of document.querySelectorAll(LINES_BUTTONS)) {
      if (!row.getClientRects().length) continue;
      const scope = row.closest('.bx-im-dialog-chat__container, .bx-im-content-chat, .bx-imol-content-openlines, [data-dialog-id]');
      if (scope) scopes.add(scope);
      else if (!scopes.size) scopes.add(document);
    }
    const keep = new Set();
    for (const scope of scopes) {
      for (const el of scope.querySelectorAll(LINE_TEXT)) {
        if (el.querySelector(LINE_TEXT) || el.closest('blockquote, [contenteditable], [aria-hidden=true], [class*="message-quote"], [class*="message-system"]')) continue;
        if (scope === document && el.closest('.bx-im-content-chat, [data-dialog-id]') &&
            !el.closest('.bx-im-content-chat, [data-dialog-id]').querySelector(LINES_BUTTONS)) continue;
        const raw = el.innerHTML;
        let cached = lineCache.get(el);
        if (!cached || cached.raw !== raw) {
          cached?.button?.remove();
          cached?.pass?.remove();
          cached?.actions?.remove();
          const body = lineBody(el);
          const request = butlerRequest(body);
          const value = request?.text || messagePassText(body);
          const button = value ? shield(document.createElement('button')) : null;
          if (button) {
            button.type = 'button'; button.className = COPY_CLASS;
            button.textContent = 'Копировать';
            button.title = 'Скопировать данные для пропуска\n' + value;
            button.onclick = event => { event.preventDefault(); copyLine(el, button); };
          }
          cached = { raw, button, request, equipment:equipmentRequest(body) }; lineCache.set(el, cached);
        }
        if (cached.equipment && butlerChat(el)) {
          cached.actions ||= equipmentActions(el, raw, cached.equipment);
          keep.add(cached.actions);
          if (el.nextElementSibling !== cached.actions) el.after(cached.actions);
          cached.button?.remove();
          continue;
        }
        if (cached.button && (cached.request ? butlerChat(el) : !butlerChat(el))) {
          if (!cached.pass) {
            const pass = cached.pass = shield(document.createElement('button'));
            pass.type = 'button';
            pass.className = 's1826p-request';
            pass.textContent = '🎫 Оформить пропуск';
            pass.onclick = event => {
              event.preventDefault();
              if (!!cached.request !== !!butlerChat(el) || el.innerHTML !== raw) return;
              const chat = el.closest('.bx-im-content-chat__container, .bx-imol-content-openlines, .bx-im-content-chat, [data-dialog-id]');
              const anchor = chat?.querySelector('.bx-imol-textarea-buttons .s1826p-btn');
              if (!anchor) return;
              const ui = panel();
              if (!ui || ui.running) return;
              ui.panel.classList.remove('open');
              ui.openAt(anchor, cached.request ? '' : lineText(el), cached.request, true);
            };
          }
          keep.add(cached.pass);
        }
        if (cached.button) {
          keep.add(cached.button);
          if (el.nextElementSibling !== cached.button) el.after(cached.button);
          if (cached.pass && keep.has(cached.pass) && cached.button.nextElementSibling !== cached.pass) cached.button.after(cached.pass);
        }
      }
    }
    for (const button of document.querySelectorAll('.' + COPY_CLASS + ', .s1826p-request, .s1826p-equipment')) if (!keep.has(button)) button.remove();
  }

  const DEAL_SELECT = ['ID', 'TITLE', 'STAGE_ID', 'OPPORTUNITY', 'UF_CRM_DATETIME_START', 'UF_CRM_DATETIME_END',
    'UF_CRM_ORDER_PLACE_LIST', 'UF_CRM_PRODUCTCONTROL', 'UF_CRM_CASH', 'UF_CRM_1726582733243', 'UF_CRM_HOUR_COUNT'];
  // Оба userscript устанавливаются независимо. Снимок EQUIPMENT проверяется тестом.
  const LINE_EQUIPMENT = [
        ['Aputure 600d Pro',3500],['Aputure 300d II',2000],
        ['Aputure Spotlight 36',1000],['Aputure Light Dome 150',800],
        ['Aputure Light Dome 90',600],['Aputure Lantern 90',600],
        ['Aputure F10 Fresnel',500],['18 Iris Leaf',200],
        ['Aputure 1200d',5000],['Aputure Lantern 65',400],
        ['Aputure 600c Pro II',4500],
        ['Шторки Aputure Barndoors F10 для 600d',300],
        ['Шторки Aputure Barndoors для 300d',200],
        ['Aputure 1200x',6000],['Aputure Light Dome Mini 60',400],
        ['Amaran 300c',1500],['Aputure 400x',2500],
        ['Smallrig octabox 120',700],['Aputure X2 Fresnel',300],
        ['Aputure CF7 Fresnel & Barn Doors (400x)',700],
        ['Smallrig softbox 60x90',400],
        ['Smallrig stripbox 30x120',400],['Aputure 700x',4000],
        ['Aputure 10 Gobo Kit',0],['Aputure CF10 Fresnel & Barn Doors',800],
        ['Aputure CF12 Fresnel & Barn Doors',2600],
        ['ARRI 2000w',1000],['Profoto D1 500 Air',1500],
        ['Profoto D2 500 Air TTL',1500],['Profoto D1 1000 Air',1500],
        ['Profoto Air remote',400],['Profoto Air sync',200],
        ['ARRI Junior 1000 PLUS',500],['ARRI 650 plus',400],
        ['ACE 2000w',1000],['ACE Junior 1000',500],['KinoFlo 4x4Ft',1200],
        ['Зонт - Umbrella 135см Deep silver',400],
        ['Зонт - Umbrella 135см Deep white',400],
        ['Зонт - Umbrella 165см Deep white',400],
        ['Зонт - Umbrella 165см Deep silver',400],
        ['Зонт - Umbrella 185см Deep silver',400],
        ['Зонт - Umbrella 185см Просветный',400],
        ['Profoto Narrowbeam',0],['Profoto Zoom 1',0],['Profoto Zoom 2',0],
        ['Стрипбокс 30х120см - Profoto 1x4ft RF',0],
        ['Стрипбокс 30х90см - Profoto 1x3ft RF',0],
        ['Софтбокс 30х40см - Profoto 1x1,3ft RF',0],
        ['Октобокс 120см - Profoto 4ft Octa',0],
        ['Октобокс 90см - Profoto 3ft Octa',0],
        ['Текстиль SDL Grid 1/2 122x122',200],
        ['Текстиль SD15 Grid 1/4 122x122',200],
        ['Текстиль Silk 122x122',200],
        ['Флаг пенка silver & white 40x40 (100x100cm)',0],
        ['Текстиль Grid Full (SD) 12x12',1000],
        ['Текстиль Silk 12x12',1000],['Текстиль MBU 12x12',1000],
        ['Текстиль MBU 8x8',700],['Текстиль Grid 1/2 (SDL) 8x8',700],
        ['Frost-frame 6x6',1500],['T-frame set',500],
        ['Frost-frame 122 set',600],['Cutter set',400],
        ['Frost-frame 12x12',3000],['Текстиль Grid 1/2 6х6',500],
        ['Текстиль Grid Full (SD) 8x8',700],['Текстиль Silk 8x8',700],
        ['Текстиль Grid 1/2 (SDL) 12х12',1000],
        ['Текстиль Grid 1/4 (SD14) 8x8',700],
        ['Текстиль Silk 1/4 8x8',700],['Текстиль SD Full Grid 122x122',200],
        ['Флаг тканевый Cutter 24x36 (60x90cm)',200],
        ['Флаг тканевый Cutter 18x24 (45x60cm)',200],
        ['Флаг тканевый Cutter 40x40 (100x100cm)',200],
        ['Флаг тканевый Floppy 24x72 (60x180cm)',300],
        ['Флаг тканевый Floppy 40x40 (100x100cm)',300],
        ['Long Double Pin 5/8',50],['Baby Pin с резьбой 3/8 (12мм)',50],
        ['Baby Pin с резьбой 1/4 (12мм)',50],
        ['Baby Pin с резьбой 1/4 (7мм)',50],
        ['Baby Pin с адаптером 1/4',50],['Адаптер 3/8 - 1/4',50],
        ['Адаптер 5/8 - Винт 3/8',50],
        ['Адаптер резьбовой 1/4 - 3/8',50],
        ['Адаптер 1/4 - М10 - 3/8',50],
        ['Kupo Runway Base Stand - Лягушка',200],['Avenger D600',400],
        ['Avenger A5043',500],['Avenger D400 Jumbo Grip Head',200],
        ['Avenger D420 Grip Head',200],['Frost-frame 8x8',2000],
        ['Avenger C-Stand A2033L',300],['Avenger grip set',200],
        ['Журавль',1000],['Фон холщовый длинный Красный',1700],
        ['Фон холщовый длинный Зелёный',1700],
        ['Фон холщовый короткий Тёмный',1200],
        ['Фон холщовый короткий Бежевый',1200],
        ['Фон холщовый короткий Желто-коричневый - Песочный',1200],
        ['Фон холщовый короткий Темно-серый - Графитовый',1200],
        ['Фон тканевый Белый - Мраморный',700],
        ['Фон тканевый Зеленый - Изумрудный',700],
        ['Фон тканевый Красный - Бархатный',700],
        ['Avenger A5036cs',500],['Отпариватель',300],
        ['Avenger Extension Arm',100],['Avenger Junior D650',500],
        ['Manfrotto 272b',300],['Avenger C-Stand A2025L',300],
        ['Manfrotto 1004BAC',200],['Manfrotto 007BU',200],
        ['Штатив Manfrotto 546GB/501HDV',1000],
        ['Штатив Manfrotto 190XPROB/496RC2',500],
        ['Avenger grip head',100],['Manfrotto Super Clamp',100],
        ['Matthellini Clamp',100],['Kupo 330M',500],['Kupo 300M',500],
        ['Baby Drop Down Pin',100],['Kupo Kcp-150 C Clamp',200],
        ['Страховочный трос 75 см',0],['Kupo Swivel Coupler',100],
        ['Монитор Asus Pro Art Display',2500],
        ['Телевизор LG 42" (42LA860V)',3500],['USB-C to USB-C',500],
        /* 5.6.5 (Илья) */
        ['Радиосистема HollyLand Lark M2',600],
        ['Софтбокс 60х90см - Profoto 2x3ft RFI',0],
        ['Соты 90 см',0],
        ['USB Type-C to USB Type-C',500],
        ['USB to Micro-USB',500],
        ['HDMI to USB-C',500],
        ['HDMI to HDMI',500],
        ['USB Type-C to Micro-USB 3.0',500],
        /* 5.11.1 (Илья) */
        ['Монитор режиссерский TVLOGIC LVM-246 W 24',3500],
        ['Софтбокс 90х120см - Profoto 3x4ft RF',0],
        ['Beauty dish white',0],
        ['Beauty dish silver',0],
        ['Октобокс 150см - Profoto 5ft Octa',0],
        ['Удлинитель-катушка 10 метров',200],
        ['Kupo 186M Short Low Mighty Stand',300],
        ['Frost-frame 122',200],
        ['Октобокс 150см - Profoto 5ft Octa',0],
        ['Kupo Swivel Coupler',100],
        ['Удлинитель-катушка 30 метров',500],
        ['Slap браслет',150],
        ['Отражатель',0],
        ['Frost-frame 60',200],
        ['Reflector Aputure Storm LS 600D',500],
        ['Видеосендер Сэт',2000],
        ['Карта памяти SanDisk Extreme Pro 128Gb',6500],
        ['Карта памяти SanDisk Extreme Pro 64Gb',4500],
        ['Видео сендер HollyLand',1000]
    ];
  function gearCatalog(items) {
    const unique = new Map();
    for (const [name, price] of items) {
      const key = equipmentKey(name);
      if (!key || typeof name !== 'string' || !Number.isFinite(price) || price < 0)
        throw new Error('В прайсе есть позиция без названия или цены.');
      const prev = unique.get(key);
      if (prev && (prev.price !== price || prev.name !== name)) {
        throw Object.assign(new Error('Неоднозначная позиция в прайсе · ' + name),
          { problems:[{ name, price, previous:prev }] });
      }
      unique.set(key, { key, name, price });
    }
    if (!unique.size) throw new Error('Прайс оборудования пуст.');
    return [...unique.values()];
  }
  const gearItems = gearCatalog(LINE_EQUIPMENT);
  const gearDefaults = {
    "Aputure 600d Pro": 7,
    "Aputure 300d II": 5,
    "Aputure Spotlight 36": 3,
    "Aputure Light Dome 150": 3,
    "Aputure Light Dome 90": 3,
    "Aputure Lantern 90": 10,
    "Aputure F10 Fresnel": 2,
    "18 Iris Leaf": 2,
    "Aputure 1200d": 1,
    "Aputure Lantern 65": 1,
    "Aputure 600c Pro II": 1,
    "Шторки Aputure Barndoors F10 для 600d": 2,
    "Шторки Aputure Barndoors для 300d": 2,
    "Aputure 1200x": 3,
    "Aputure Light Dome Mini 60": 2,
    "Amaran 300c": 4,
    "Aputure 400x": 4,
    "Smallrig octabox 120": 2,
    "Aputure X2 Fresnel": 2,
    "Aputure CF7 Fresnel & Barn Doors (400x)": 2,
    "Smallrig softbox 60x90": 4,
    "Smallrig stripbox 30x120": 4,
    "Aputure 700x": 7,
    "Aputure 10 Gobo Kit": 2,
    "Aputure CF10 Fresnel & Barn Doors": 2,
    "Стрипбокс 30х120см - Profoto 1x4ft RF": 4,
    "Стрипбокс 30х90см - Profoto 1x3ft RF": 2,
    "Октобокс 120см - Profoto 4ft Octa": 1,
    "Октобокс 90см - Profoto 3ft Octa": 7,
    "Софтбокс 60х90см - Profoto 2x3ft RFI": 1,
    "Софтбокс 90х120см - Profoto 3x4ft RF": 1,
    "Октобокс 150см - Profoto 5ft Octa": 3
  };
  const extraStock = {'Octa 140':4,'Soft 1x3':3,'Octa <4 >5':1};
  function searchGear(name) {
    const aliases = [
      [/amaran/i,'амаран амараны амаранчик амаранчики амаран300с аморан амаранов'],
      [/frost.frame/i,'фрост фросты фрострама фрострамы фрострам фрострамка фрострамки фростфрейм фростфрэйм фростфреймы рама рамы рамки рамка раму'],
      [/^t.frame/i,'тфрейм тфрэйм тифрейм тифрэйм тфреймы тфрэймы трамка трама трамы рама рамы рамка'],
      [/aputure/i,'апутур апучур апутюра апутюр апутуры'],
      [/profoto/i,'профото профот про фото'],
      [/light dome/i,'лайтдом лайтдоум домик купол'],
      [/lantern/i,'лантерн фонарь шар шарик'],
      [/spotlight/i,'спот спотлайт'],[/fresnel/i,'френель френели'],
      [/smallrig/i,'смолриг смоллриг'],[/octa|октобокс/i,'окта октабокс октобокс'],
      [/стрипбокс|stripbox/i,'стрип стрипы strip'],[/софтбокс|softbox/i,'софт софты soft']
    ];
    return [name,...aliases.filter(([re])=>re.test(name)).map(([,v])=>v)].flatMap(v=>v.split(' ').map(equipmentKey)).concat(equipmentKey(name)).join(' ');
  }
  function matchesGear(index,query) {
    const words=query.trim().split(/\s+/).map(equipmentKey);
    return words.every(w=>index.includes(w)) || index.includes(words.join(''));
  }
  function stockBalance(deal,item,snapshot,base,stock) {
    const limit=stock[item.name];
    if (!Number.isInteger(limit)) return null;
    const used=equipmentUsage({start:deal.start,end:deal.end,items:[item]},snapshot.rows)[0].peak;
    const existing=base.filter(r=>equipmentKey(r.PRODUCT_NAME)===item.key).reduce((n,r)=>n+Number(r.QUANTITY),0);
    const left=limit-used-existing-(item.qty||1);
    return {left,text:'На оба филиала: '+limit+' · занято: '+used+' · в брони: '+existing+
      (left<0?' · не хватает: '+(-left):snapshot.partial?' · остаток не проверен':' · останется: '+left)};
  }
  function readGearCatalog() {
    let data;
    const receive = event => { data = event.detail; };
    document.addEventListener('s1826-equipment-catalog', receive);
    try { document.dispatchEvent(new CustomEvent('s1826-equipment-request')); }
    finally { document.removeEventListener('s1826-equipment-catalog', receive); }
    if (data === undefined) return { version:'5.16.7 (снимок)', items:gearItems };
    const catalog = JSON.parse(data);
    return { version:catalog.version, items:gearCatalog(catalog.items) };
  }
  const gearBranches = ['111', '113'];
  const gearDay = ms => new Date(ms + 10800000).toISOString().slice(0, 10);
  const gearTime = ms => new Date(ms + 10800000).toISOString().slice(11, 16);
  const gearMoney = n => n.toLocaleString('ru-RU',{maximumFractionDigits:2}) + ' ₽';
  function gearDeal(d) {
    const branchId = String(d.UF_CRM_1726582733243);
    const start = Date.parse(d.UF_CRM_DATETIME_START), end = Date.parse(d.UF_CRM_DATETIME_END);
    const row = dealSummary(d, gearDay(Date.now()));
    if (!gearBranches.includes(branchId) || !/^[1-9]\d*$/.test(row.id) || row.cancelled ||
        d.STAGE_SEMANTIC_ID === 'F' || !(end > start)) return null;
    return { ...row, branchId, start, end, contact:String(d.CONTACT_ID || ''), place:String(d.UF_CRM_ORDER_PLACE_LIST || ''),
      hall:row.hall || row.title.match(/зал\s*\d+/i)?.[0] || '',
      date:humanDate(gearDay(start)), time:gearTime(start) + '–' + gearTime(end) };
  }

  async function gearBookings(rest, current, { contact, day }) {
    const start = day ? Date.parse(day + 'T00:00:00+03:00') : Date.now();
    const filter = { '>UF_CRM_DATETIME_END':new Date(start).toISOString() };
    if (day) filter['<UF_CRM_DATETIME_START'] = new Date(start + 86400000).toISOString();
    if (contact) filter.CONTACT_ID = contact;
    const rows = new Map();
    for (let offset = 0; offset < 1000 && current(); offset += 50) {
      const page = await rest('crm.deal.list', { filter, order:{ ID:'ASC' }, start:offset,
        select:[...DEAL_SELECT, 'CONTACT_ID','STAGE_SEMANTIC_ID'] });
      for (const deal of page) {
        const row = gearDeal(deal);
        if (!row || row.end <= start || (day && row.start >= start + 86400000) || (contact && String(contact) !== row.contact)) continue;
        rows.set(row.id, row);
      }
      if (page.length < 50) return [...rows.values()].sort((a,b) => a.start - b.start);
    }
    throw new Error('Уточните дату брони.');
  }

  async function gearSnapshot(deal, rest, current) {
    const rows = [];
    let partial = false;
    for (const branch of gearBranches) {
      const result = await equipmentBookings({ branch, start:deal.start, end:deal.end, exclude:deal.id }, rest, current);
      if (!current() || !result) throw new Error('Диалог изменился.');
      partial ||= result.partial;
      for (const row of result.rows) rows.push({ ...row, hall:DEAL_BRANCHES[branch] + ' · ' + row.hall });
    }
    return { rows, partial };
  }
  function gearWarning(deal, item, snapshot) {
    const hall = (deal.hall || deal.displayHall || '').match(/^Зал\s*(\d+)\b/i)?.[1];
    const usage = equipmentUsage({start:deal.start, end:deal.end, items:[item],
      hall:hall && deal.branch + ' · Зал ' + hall}, snapshot.rows)[0];
    return [...usage.halls, ...(snapshot.partial ? ['Часть броней не удалось проверить.'] : [])].join('\n');
  }

  async function gearCandidates(rest, term, guard) {
    const products = [];
    for (let start = 0; start < 1000; start += 50) {
      guard();
      const page = await rest('crm.product.list', { filter:{ '%NAME':term },
        select:['ID','CATALOG_ID','NAME','PRICE','CURRENCY_ID','ACTIVE','MEASURE'], order:{ ID:'ASC' }, start });
      if (!Array.isArray(page)) throw new Error('Не удалось прочитать каталог.');
      products.push(...page);
      if (page.length < 50) return products;
    }
    throw new Error('Слишком много совпадений в каталоге.');
  }
  function gearProduct(branch, item, results) {
    const products = results.filter(p => p.ACTIVE === 'Y' && equipmentKey(p.NAME) === item.key);
    const suffix = name => /\(([пс])\.?\)\s*$/i.exec(name)?.[1].toLowerCase();
    const matches = products.filter(p => !suffix(p.NAME) || suffix(p.NAME) === (branch === '111' ? 'п' : 'с'));
    if (!matches.length) throw new Error(item.name + ' · товар не найден в каталоге');
    // В каталоге есть одноимённая бесплатная карточка. Разрешаем только проверенную пару.
    if (item.name === 'Profoto D1 500 Air' && item.price === 1500 && matches.length === 2 &&
        matches.every(p => p.NAME === item.name && String(p.CATALOG_ID) === '15' && p.CURRENCY_ID === 'RUB') &&
        matches.some(p => String(p.ID) === '583' && /^0(?:[.]0+)?$/.test(p.PRICE))) {
      const paid = matches.find(p => String(p.ID) === '41' && Number(p.PRICE) === item.price);
      if (paid) return paid;
    }
    if (matches.length > 1) throw new Error(item.name + ' · несколько товаров в каталоге');
    const p = matches[0];
    if (!/^[1-9]\d*$/.test(p.ID)) throw new Error(item.name + ' · отсутствует код товара');
    // Удаление пунктуации в поиске может превратить «1/2» в «12». Для записи это разные модели.
    const model = value => String(value).toLowerCase().replace(/ё/g,'е').replace(/[х×]/g,'x')
      .replace(/\s*\([пс]\.?\)\s*$/i,'').replace(/[\s–—-]+/g,'');
    if (model(p.NAME) !== model(item.name)) throw new Error(item.name + ' · название в Битриксе отличается');
    return p;
  }
  function pricedGear(item, p) {
    if (p.CURRENCY_ID !== 'RUB' || !String(p.PRICE ?? '').trim() || Number(p.PRICE) !== item.price)
      throw new Error(item.name + ' · в списке ' + gearMoney(item.price) + ', в Битриксе ' +
        (!String(p.PRICE ?? '').trim() ? 'цена не указана' : p.CURRENCY_ID === 'RUB' && Number.isFinite(Number(p.PRICE))
          ? gearMoney(Number(p.PRICE)) : p.PRICE + ' ' + (p.CURRENCY_ID || 'без валюты')));
    return { ...item, productId:Number(p.ID) };
  }

  // В карточке может быть указан головной товар, а в сделке сохраняется его вариация.
  async function resolveGear(branch, item, product, blocks, rest, guard, trace, baseline) {
    const parentId = Number(product.ID), block = Number(product.CATALOG_ID);
    if (!Number.isSafeInteger(block) || block <= 0) throw new Error('Не указан каталог товара.');
    const read = async (method,params) => {
      guard();
      trace.method = method;
      return rest(method,params);
    };
    if (!blocks.has(block)) {
      try {
        const { catalogs } = await read('catalog.catalog.list', {
          select:['iblockId','productIblockId'], filter:{productIblockId:block}
        });
        if (!Array.isArray(catalogs) || catalogs.length > 1 || catalogs.some(c =>
          Number(c.productIblockId) !== block || !/^[1-9]\d*$/.test(c.iblockId)))
          throw new Error('Не удалось определить каталог вариаций.');
        blocks.set(block,Number(catalogs[0]?.iblockId) || null);
      } catch (e) {
        if (e.reason !== 'rights') throw e;
        blocks.set(block,'crm');
      }
    }
    const iblockId = blocks.get(block);
    // У оператора Линий может быть доступ к товарам CRM без списка инфоблоков.
    // Сверяем отдельную карточку. Не подменяем известную вариацию головным товаром.
    if (iblockId === 'crm') {
      trace.catalogDenied = true;
      const otherId = baseline.find(p => equipmentKey(p.PRODUCT_NAME) === item.key && Number(p.PRODUCT_ID) !== parentId);
      if (otherId) {
        trace.existingProductId = otherId.PRODUCT_ID;
        throw new Error('В брони другой код товара. Нет доступа к проверке вариаций.');
      }
      pricedGear(item,product);
      const card = await read('crm.product.get',{id:parentId});
      trace.card = {id:card?.ID,catalog:card?.CATALOG_ID,name:card?.NAME,active:card?.ACTIVE,
        price:card?.PRICE,currency:card?.CURRENCY_ID,type:card?.TYPE};
      if (Number(card?.ID) !== parentId || Number(card.CATALOG_ID) !== block || card.NAME !== product.NAME ||
          card.ACTIVE !== 'Y') throw new Error('Карточка товара не совпадает с результатом поиска.');
      if (card.TYPE != null && ![1,7].includes(Number(card.TYPE)))
        throw new Error('Нет доступа к проверке вариаций товара.');
      return pricedGear(item,card);
    }
    if (!iblockId) return pricedGear(item,product);
    trace.offerBlock = iblockId;
    const { offers } = await read('catalog.product.offer.list', {
      select:['id','iblockId','name','active','parentId'], filter:{iblockId,parentId}
    });
    if (!Array.isArray(offers)) throw new Error('Не удалось проверить вариации.');
    if (!offers.length) return pricedGear(item,product);
    trace.offers = offers.map(o=>({id:o.id,name:o.name,active:o.active,parentId:o.parentId?.value ?? o.parentId}));
    const active = trace.offers.filter(o=>o.active === 'Y');
    if (offers.length >= 50 || active.length !== 1 || Number(active[0].parentId) !== parentId)
      throw new Error('Нет однозначной активной вариации.');
    const offer = gearProduct(branch,item,[{ID:active[0].id, NAME:active[0].name, ACTIVE:'Y'}]);
    const productId = Number(offer.ID);
    const { prices } = await read('catalog.price.list', {
      select:['id','productId','catalogGroupId','price','currency'], filter:{productId}
    });
    if (!Array.isArray(prices)) throw new Error('Не удалось проверить цену вариации.');
    trace.prices = prices.map(({productId,catalogGroupId,price,currency})=>({productId,catalogGroupId,price,currency}));
    if (prices.length !== 1 || Number(prices[0].productId) !== productId)
      throw new Error(prices.length ? 'Неоднозначная цена вариации.' : 'У вариации не указана цена.');
    if (String(product.PRICE ?? '').trim()) pricedGear(item,product);
    return pricedGear(item,{ID:productId, PRICE:prices[0].price, CURRENCY_ID:prices[0].currency});
  }

  async function saveGear(deal, items, baseline, rest, current, progress, saved) {
    const guard = () => { if (!current()) throw new Error('Диалог изменился.'); };
    const products = [], problems = [], catalog = new Map(), blocks = new Map();
    for (const item of items) {
      guard();
      if (!Number.isInteger(item.qty) || item.qty < 1) throw new Error('Проверьте количество.');
      // Поиск по слову оставляет в отчёте похожие модели, выбор только по полному имени.
      const term = item.name.match(/[а-яёa-z0-9]+/gi)?.sort((a,b) => b.length-a.length)[0] || item.name;
      const trace = {method:'crm.product.list'};
      try {
        if (!catalog.has(term)) catalog.set(term, await gearCandidates(rest,term,guard));
        const product = gearProduct(deal.branchId,item,catalog.get(term));
        products.push(await resolveGear(deal.branchId,item,product,blocks,rest,guard,trace,baseline));
      }
      catch (e) {
        guard();
        const candidates = (catalog.get(term) || []).map(p => ({ id:p.ID, catalog:p.CATALOG_ID, name:p.NAME, active:p.ACTIVE,
          price:p.PRICE, currency:p.CURRENCY_ID, measure:p.MEASURE }));
        problems.push({ name:item.name, key:item.key, qty:item.qty, expectedPrice:item.price, currency:'RUB', term,
          ...trace, message:e.reason === 'rights' ? 'Нет доступа к проверке товара в Битриксе.' : e.message,
          issue:e.issue, reason:e.reason, candidates });
      }
    }
    if (problems.length) throw Object.assign(new Error(problems.map(p =>
      p.message.includes(p.name) ? p.message : p.name + ' · ' + p.message).join('\n')), { problems });
    const id = deal.id;
    guard();
    const read = () => rest('crm.deal.productrows.get', { id });
    let before = baseline;
    for (const item of products) {
      guard();
      const fresh = await rest('crm.deal.get', { id });
      const row = gearDeal(fresh);
      if (!row || fresh.CURRENCY_ID !== 'RUB' || ['id','start','end','branchId','contact','hall','place'].some(k => row[k] !== deal[k]))
        throw new Error('Бронь изменилась. Выберите её заново.');
      if (!Array.isArray(before) || before.some(p => !p.ID) || JSON.stringify(await read()) !== JSON.stringify(before))
        throw new Error('Состав брони изменился. Выберите её заново.');
      guard();
      progress('Добавляю · ' + (saved.length + 1) + ' из ' + products.length);
      const fields = { ownerType:'D', ownerId:Number(id), productId:item.productId,
        quantity:item.qty, price:item.price };
      let reply, writeError, readError;
      try { reply = await rest('crm.item.productrow.add', { fields }); } catch (e) { writeError = {issue:e.issue,reason:e.reason}; }
      progress('Проверяю запись · ' + (saved.length + 1) + ' из ' + products.length);
      const addedId = reply?.productRow?.id;
      const previous = new Set(before.map(p => String(p.ID)));
      let verified = false, observed = [];
      for (const delay of [0, 700, 1600]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        const after = await read().catch(e => { readError = {issue:e.issue,reason:e.reason}; return null; });
        if (!Array.isArray(after)) continue;
        const added = after.filter(p => p.ID && !previous.has(String(p.ID)));
        if (!added.length) continue;
        observed = added.map(p => ({id:p.ID, productId:p.PRODUCT_ID, price:p.PRICE, quantity:p.QUANTITY,
          discount:p.DISCOUNT_SUM, measure:p.MEASURE_CODE}));
        const p = added[0];
        verified = added.length === 1 && (!addedId || String(p.ID) === String(addedId)) &&
          Number(p.PRODUCT_ID) === item.productId && Number(p.QUANTITY) === item.qty &&
          !!String(p.PRICE ?? '').trim() && Number(p.PRICE) === item.price && after.length === before.length + 1 &&
          before.every(old => after.some(r => String(r.ID) === String(old.ID) &&
            ['PRODUCT_ID','PRICE','QUANTITY'].every(k => Number(old[k]) === Number(r[k]))));
        before = after;
        break;
      }
      if (!verified) {
        const priceMismatch = observed.length === 1 && Number(observed[0].productId) === item.productId &&
          Number(observed[0].price) !== item.price;
        const reason = priceMismatch ? 'Цена после записи отличается от ' + gearMoney(item.price) :
          writeError?.reason === 'rights' ? 'Недостаточно прав' : 'Запись не подтверждена';
        throw Object.assign(new Error(reason + ' · ' + item.name + '. Проверьте бронь перед повтором.'),
          { problems:[{ name:item.name, method:'crm.item.productrow.add', fields, addedId, writeError, readError, observed }] });
      }
      saved.push(item);
    }
    return before;
  }

  function gearRowsMessage(rows) {
    if (!Array.isArray(rows) || !rows.length) throw new Error('В брони пока нет товаров.');
    return gearMessage(rows.map(row => {
      const name = String(row.PRODUCT_NAME ?? '').trim(), qty = Number(row.QUANTITY), price = Number(row.PRICE);
      if (!name || !Number.isFinite(qty) || qty <= 0 || !String(row.PRICE ?? '').trim() || !Number.isFinite(price))
        throw new Error('Проверьте название, количество и цену в товарах брони.');
      return { name, qty, price };
    }));
  }
  const gearCents = (price, qty) => Math.round((Number(price) * Number(qty) + Number.EPSILON) * 100);
  function gearMessage(items) {
    return ['Забронировали для вас:', ...items.map(i =>
      '• ' + i.name + ' × ' + i.qty + ' — ' + gearMoney(gearCents(i.price,i.qty)/100)), '',
      'Итого: ' + gearMoney(items.reduce((sum,i) => sum + gearCents(i.price,i.qty), 0)/100)].join('\n');
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { gearCatalog, gearItems, gearDeal, gearBookings, gearSnapshot, gearWarning, saveGear, gearMessage, equipmentRequest, equipmentUsage, checkEquipment, butlerRequest, matchButler, messagePassText, commentPlan, appendComment, confirmedCars, passCarDigits, buildDayPassCandidates, existingDayPass, reconcileDayPasses, parkingReconciliation, parkingDealMatches, addMissingParking, parkingStamp, parkingPlate, parkingTotals, parkingNumbers, parkingCharge, parkingReport, parseNames, cleanMessage, splitByPatronymics, properName, prefillText, isoDate, addDays, humanDate, periodText, parsePlate, plateIsSpecial, passLabel, splitLabel,
      apiPeriod, parseApiTime, dayBounds, guestCoversDay, matchingPasses, eventKind, parkedTime, formatDuration, guestsForRow, pageWorldCode, pickDoneMessage, donePool, placeDoneMessage, hallFromProducts, bxDateTime, dealSummary, dealLine, sortDeals, VERSION };
    return;
  }

  // ── Хранилище Tampermonkey (и GM.* в других менеджерах) ─────────────────────

  const store = {
    async get(key, fallback, retried = false) {
      try {
        const read = typeof GM !== 'undefined' && GM.getValue ? GM.getValue(key, fallback)
          : typeof GM_getValue !== 'undefined' ? GM_getValue(key, fallback) : fallback;
        if (!read || typeof read.then !== 'function') return read;
        // Зависший getValue иначе останавливает сам цикл, который следит за тайм-аутом.
        let timer;
        try {
          return await Promise.race([read, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Нет ответа хранилища')), 5000);
          })]);
        } finally { clearTimeout(timer); }
      } catch (e) {
        // Отказ хранилища нельзя считать отсутствием задания или команды остановки.
        if (key === 'job' || /^(stop|active|result|write):/.test(key)) {
          if (!retried) {
            await sleep(200);
            return store.get(key, fallback, true);
          }
          throw Object.assign(new Error('Нет доступа к данным задания. Проверьте пропуска перед повтором.'), { issue: 'storage' });
        }
      }
      return fallback;
    },
    async set(key, value) {
      if (typeof GM !== 'undefined' && GM.setValue) return GM.setValue(key, value);
      if (typeof GM_setValue !== 'undefined') return GM_setValue(key, value);
    },
  };

  // В Safari таймеры фоновой вкладки могут остановиться посреди проверки.
  const safari = /Safari\//.test(navigator.userAgent) && !/Chrome|Chromium|Android|CriOS|Edg\//.test(navigator.userAgent);
  // Номер обмена меняется только при несовместимых изменениях заданий или ответов.
  // В 1.16.6–9 формат тот же, но в сигнале ещё нет protocol.
  const AV_PROTOCOL = 1;
  function compatiblePeer(peer) {
    return peer.protocol === undefined
      ? /^(?:1\.16\.[6-9])$/.test(peer.version) || peer.version === VERSION
      : peer.protocol === AV_PROTOCOL;
  }

  // Только технические признаки. Не сохраняем job, URL, тексты ошибок и статусов:
  // они могут содержать имена, номера машин и сведения о бронировании.
  const diagnostics = new WeakMap();
  const diagnosticCodes = new Set([
    'login', 'server', 'connection', 'storage', 'verification_failed', 'incompatible', 'worker_failed',
    'start_timeout', 'response_timeout', 'unconfirmed', 'create_failed', 'check_failed', 'parking_failed',
    'products_unconfirmed', 'lookup_failed', 'bitrix_error', 'bitrix_timeout', 'comment_unconfirmed'
  ]);
  function beginDiagnostic(panel, operation) {
    panel.querySelector('.s1826-diagnostic')?.remove();
    const trace = { operation, started: Date.now(), phase: 'start' };
    diagnostics.set(panel, trace);
    return trace;
  }

  function offerDiagnostic(panel, code) {
    if (!panel.isConnected) return;
    panel.querySelector('.s1826-diagnostic')?.remove();
    const trace = diagnostics.get(panel);
    const now = Date.now();
    const report = JSON.stringify({
      time: new Date(now).toISOString(), code: diagnosticCodes.has(code) ? code : 'unknown',
      operation: trace?.operation, phase: trace?.phase, reason: trace?.reason,
      elapsedMs: trace ? now - trace.started : undefined,
      browser: safari ? 'Safari' : /Chrome\//.test(navigator.userAgent) ? 'Chromium' : 'Other',
      online: navigator.onLine, site: location.hostname === 'my.avanguard.pro' ? 'Avanguard' : 'Bitrix',
      version: VERSION, protocol: AV_PROTOCOL, peerVersion: trace?.peerVersion,
      peerProtocol: trace?.peerProtocol, tab: trace?.tab, acknowledged: trace?.acknowledged,
      recoveryReason: trace?.recoveryReason, beforeVerifyMs: trace?.beforeVerifyMs,
      writeAttempted: trace?.writeAttempted, requested: trace?.requested, confirmed: trace?.confirmed
    }, null, 2);
    const box = document.createElement('div');
    box.className = 's1826-diagnostic';
    box.setAttribute('role', 'alert');
    const label = document.createElement('strong');
    label.textContent = 'Ошибка';
    box.append(label);
    box.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px;font-size:13px';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 's1826p-btn';
    button.style.cssText = 'background:#b42318!important;color:#fff!important;-webkit-text-fill-color:#fff!important;border:1px solid #911c14!important;border-radius:8px;padding:8px 12px!important;height:auto!important;cursor:pointer;font:600 13px system-ui';
    button.textContent = 'Скачать диагностику';
    button.onclick = () => {
      const link = document.createElement('a');
      link.download = 'studio1826-diagnostic-' + now + '.json';
      link.href = URL.createObjectURL(new Blob([report], { type: 'application/json' }));
      box.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    };
    if ((trace?.recoveryReason || code === 'start_timeout') && trace?.operation !== 'products_write') {
      const link = document.createElement('a');
      link.href = DEFAULT_GUESTS_URL;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Открыть «Посетителей»';
      box.append(link);
    }
    box.append(button, 'Отправьте файл Илье.');
    const anchor = panel.querySelector('.summary') || panel.querySelector('[role="status"]:not([hidden])');
    if (anchor) {
      anchor.classList.add('s1826-error-status');
      anchor.after(box);
    }
    else panel.append(box);
  }

  async function openBackgroundTab(url, foreground = false) {
    if (foreground) {
      // Обычное окно, открытое скриптом, Safari разрешает закрыть с обеих сторон.
      try {
        const popup = window.open(url, '_blank');
        if (popup) return popup;
      } catch { /* менеджер скриптов может открыть вкладку сам */ }
    }
    const options = { active: foreground, insert: true, setParent: true };
    try {
      if (typeof GM_openInTab !== 'undefined') return GM_openInTab(url, options);
      if (typeof GM !== 'undefined' && GM.openInTab) return await GM.openInTab(url, options);
    } catch (e) { /* ниже обычное окно */ }
    const popup = !foreground && window.open(url, '_blank');
    if (!popup) throw new Error('Вкладка Авангарда заблокирована. Разрешите всплывающие окна для Битрикса.');
    return popup;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeout = 8000, step = 50) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const value = fn();
      if (value) return value;
      await sleep(step);
    }
    return null;
  }

  const visible = (el) => !!el && el.offsetParent !== null;
  const textOf = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();

  function addStyle(css) {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
  }

  const PANEL_CSS = `
      .s1826-error-status:has(+ .s1826-diagnostic), .s1826-diagnostic {
        color:#b42318 !important; background:#fff1f0 !important; border-radius:7px; padding:8px 10px;
      }
      .s1826-error-status:has(+ .s1826-diagnostic) { font-weight:600 !important; }
      .s1826-diagnostic button.s1826p-btn {
        color:#fff !important; background:#b42318 !important; font-weight:600 !important;
        padding:7px 10px !important; border-radius:6px; border:0; cursor:pointer;
      }
      .s1826-diagnostic button.s1826p-btn:hover { background:#911c14 !important; }
    .s1826p-toggle { position: fixed; z-index: 99999; padding: 9px 13px; border: 0; border-radius: 10px;
      background: #1f6feb; color: #fff; font: 600 13px system-ui; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.2); }
    .s1826p { position: fixed; z-index: 99999; width: 360px; max-height: 80vh; display: none; flex-direction: column;
      gap: 8px; padding: 14px; border-radius: 12px; background: #fff; color: #222; font: 14px system-ui;
      box-shadow: 0 8px 30px rgba(0,0,0,.25); }
    .s1826p.open { display: flex; overflow:auto; max-width:calc(100vw - 45px); }
    .s1826p.open > * { flex-shrink:0; }
    .s1826p select, .s1826p progress { width:100%; min-width:0; }
    .s1826p select { padding:7px; border:1px solid #c9d4e6; border-radius:7px; color:#222; background:white; }
    .s1826p .append-pass { display:grid; gap:7px; padding-top:8px; border-top:1px solid #ddd; }
    .s1826p .pass-agenda { max-height:min(190px,24vh); overflow:auto; overscroll-behavior:contain; }
    .s1826p .pass-agenda .hall { position:sticky; top:0; background:#fff; color:#204478; padding:5px 3px; font:600 13px system-ui; }
    .s1826p .pass-agenda button { display:block; width:100%; padding:7px 9px; margin:0 0 4px; cursor:pointer;
      font:12px/1.45 system-ui; text-align:left; overflow-wrap:anywhere; color:#344054; background:#f6f8fb; border:1px solid #dde4ee; border-radius:8px; }
    .s1826p .pass-agenda button:hover { border-color:#749efa; }
    .s1826p .pass-agenda button[aria-pressed=true] { border-color:#2563eb; background:#e9f1ff; color:#1649a7; }
    .s1826p .pass-agenda button[aria-pressed=true]::before { content:"✓ "; }
    .s1826p .append-pass[hidden] { display:none; }
    .s1826p .confirm-title { white-space:pre-wrap; overflow-wrap:anywhere; }
    .s1826p h3 { margin: 0; font-size: 15px; display: flex; justify-content: space-between; }
    .s1826p h3 button { border: 0; background: none; font-size: 16px; cursor: pointer; color: #888; }
    .s1826p textarea { width: 100%; height: 130px; box-sizing: border-box; font: 13px system-ui; padding: 6px; }
    .s1826p .row { display: flex; gap: 8px; }
    .s1826p .row label { display: flex; flex-direction: column; font-size: 12px; color: #666; flex: 1; }
    .s1826p button.main { padding: 8px; border: 0; border-radius: 8px; background: #1f6feb; color: #fff;
      font: 600 14px system-ui; cursor: pointer; }
    .s1826p button.main:disabled { background: #9bb8e8; cursor: default; }
    .s1826p .hint { font-size: 12px; color: #666; }
    .s1826p .summary { white-space:pre-line; }
    .s1826p .summary.warning { background:#fff1e2; color:#783809; padding:10px 12px; border-radius:8px; font-size:14px; line-height:1.45; }
    .s1826p .summary.warning::first-line { font-weight:700; }
    .s1826p ol { margin: 0; padding-left: 22px; overflow: auto; max-height: 30vh; font-size: 13px; }
    .s1826p li.ok { color: #1a7f37; }
    .s1826p li.skip { color: #666; }
    .s1826p li.err { color: #c62828; }
    .s1826p li.work { font-weight: 600; }
    .s1826p .confirm { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 8px; background: #eef4ff; }
    .s1826p .confirm-title { font-weight: 600; }
    .s1826p .confirm button.no { background: #8a8f98; }
    .s1826p .confirm button { flex: 1; }
    .s1826p .days { display: flex; gap: 6px; align-items: flex-end; }
    .s1826p .days button { padding: 6px 10px; border: 1px solid #c9d4e6; border-radius: 8px; background: #fff;
      color: #1f6feb; font: 600 13px system-ui; cursor: pointer; }
    .s1826p .days button.active { background: #1f6feb; border-color: #1f6feb; color: #fff; }
    .s1826p .days label { flex: 1; }
  `;

  /** Выделенный на странице текст на момент нажатия кнопки (к click выделение может пропасть). */
  function keepSelection(button) {
    let text = '';
    const grab = () => { try { text = String(window.getSelection() || ''); } catch (e) { text = ''; } };
    button.addEventListener('pointerdown', grab);
    button.addEventListener('mousedown', grab);
    return () => text;
  }

  /** Панель: список ФИО + даты + кнопка. `single` — одна дата вместо «с/по». */
  function buildPanel({ id, toggleText, position, single, defaultDate, onStart }) {
    // Две копии скрипта (старая и новая под другим именем) не должны рисовать две панели
    if (document.getElementById(id)) return null;
    // Без toggleText плавающей кнопки нет — панель открывают снаружи (ui.openAt)
    const toggle = toggleText ? document.createElement('button') : null;
    if (toggle) {
      toggle.className = 's1826p-toggle';
      toggle.id = `${id}-toggle`;
      toggle.textContent = toggleText;
      Object.assign(toggle.style, position.toggle);
    }

    const panel = document.createElement('div');
    panel.className = 's1826p';
    panel.id = id;
    Object.assign(panel.style, position.panel);
    panel.innerHTML = `
      <h3><span>Оформить пропуск</span><button class="close" title="Свернуть">✕</button></h3>
      <div class="hint">По одному гостю на строку. Госномер с регионом можно указать рядом с ФИО или отдельно.</div>
      <textarea placeholder="Воронцова Лилия Эдуардовна&#10;Хван Валерия Алексеевна"></textarea>
      ${single ? `
      <div class="row days">
        <button type="button" data-days="0">Сегодня</button>
        <button type="button" data-days="1">Завтра</button>
        <label>Другая дата <input type="date" class="from" value="${defaultDate}"></label>
      </div>` : `
      <div class="row">
        <label>С <input type="date" class="from" value="${defaultDate}"></label>
        <label>По <input type="date" class="to" value="${defaultDate}"></label>
      </div>`}
      <div class="hint summary"></div>
      <button class="main start" disabled>Оформить</button>
      <ol class="status"></ol>
      <div class="footer" hidden></div>
    `;
    document.body.append(...[toggle, panel].filter(Boolean));

    const ui = {
      panel,
      area: panel.querySelector('textarea'),
      from: panel.querySelector('.from'),
      to: panel.querySelector('.to') || panel.querySelector('.from'),
      summary: panel.querySelector('.summary'),
      start: panel.querySelector('.start'),
      status: panel.querySelector('.status'),
      footer: panel.querySelector('.footer'),
      running: false,
    };

    if (toggle) toggle.addEventListener('click', () => panel.classList.toggle('open'));
    /**
     * Список сразу в поле: выделенный текст (заменяет то, что в поле) или, если поле пустое, скопированный.
     * Берём, только если там узнаются ФИО/номера. Ничего не оформляется — дальше обычное «Оформить» и подтверждение.
     */
    ui.prefill = async (selected) => {
      if (ui.running) return;
      let clip = '';
      let clipNote = '';
      const dropped = [];
      if (!prefillText(selected, '') && !ui.area.value.trim()) {
        try {
          clip = await navigator.clipboard.readText();
          if (!prefillText('', clip)) clipNote = 'В буфере нет списка ФИО — вставьте вручную';
        } catch (e) {
          clipNote = 'Буфер: нет доступа (разрешите сайту буфер обмена) — вставьте ⌘V / Ctrl+V';
        }
      }
      if (ui.running || (clip && ui.area.value.trim())) return;
      const text = prefillText(selected, clip, dropped);
      if (!text) { if (clipNote) ui.summary.textContent = clipNote; return; }
      ui.area.value = text;
      ui.refresh();
      ui.summary.textContent = `${text === prefillText(selected, '') ? 'Взято из выделения' : 'Вставлено из буфера'} · ${ui.summary.textContent}` +
        (dropped.length ? ` · ⚠ не взял (одно слово): ${[...new Set(dropped)].join(', ')} — допишите, если это человек` : '');
    };

    /** Открыть/закрыть над элементом (значок в окне ввода сообщения) */
    ui.openAt = (anchor, selected = '', request = null, fromMessage = false) => {
      if (!ui.running) {
        if (ui.chat !== undefined && ui.chat !== dialogKey()) {
          ui.setBatch?.(null); panel.querySelector('.s1826-diagnostic')?.remove(); ui.area.value = ''; ui.status.replaceChildren(); ui.meter.hidden = true; ui.refresh();
        }
        ui.chat = dialogKey(); ui.anchor = anchor;
        ui.resetTarget?.();
      }
      if (ui.running) return;
      if (panel.classList.contains('open')) { panel.classList.remove('open'); return; }
      if (request) {
        ui.area.value = request.text;
        ui.from.value = request.day;
        ui.setBatch(null);
        ui.status.replaceChildren();
        ui.openRequest(request);
      } else if (fromMessage) {
        // Под сообщением используем только его текст, даже если указано одно имя.
        ui.area.value = selected;
        ui.setBatch?.(null);
        ui.status.replaceChildren();
        ui.refresh();
        if (!prefillText(selected, '')) ui.summary.textContent = 'Проверьте имя и допишите фамилию перед оформлением.';
      } else ui.prefill(selected);
      panel.classList.add('open');
      const r = anchor.getBoundingClientRect();
      const left = Math.max(8, Math.min(r.left, window.innerWidth - panel.offsetWidth - 8));
      Object.assign(panel.style, { left: `${left}px`, right: 'auto', top: 'auto',
        bottom: `${Math.max(8, Math.min(window.innerHeight - panel.offsetHeight - 8, window.innerHeight - r.top + 8))}px` });
      ui.area.focus();
    };
    /** Открыть/закрыть под кнопкой (кнопка «Пропуска списком» на странице Авангарда) */
    ui.openBelow = (anchor, selected = '') => {
      if (ui.running) return;
      if (panel.classList.contains('open')) { panel.classList.remove('open'); return; }
      ui.prefill(selected);
      panel.classList.add('open');
      const r = anchor.getBoundingClientRect();
      const left = Math.max(8, Math.min(r.left, window.innerWidth - panel.offsetWidth - 8));
      Object.assign(panel.style, { left: `${left}px`, right: 'auto', bottom: 'auto', top: `${r.bottom + 8}px` });
      ui.area.focus();
    };
    panel.querySelector('.close').addEventListener('click', () => panel.classList.remove('open'));

    ui.refresh = () => {
      if (ui.running) return;
      ui.summary.classList.remove('warning');
      const { names, duplicates, invalid, oblique } = parseNames(ui.area.value);
      if (ui.to.value < ui.from.value) ui.to.value = ui.from.value;
      ui.summary.textContent = (names.length
        ? `${names.length} чел. на ${periodText(ui.from.value, ui.to.value)}` +
          (duplicates.length ? ` · повторы убраны: ${duplicates.length}` : '')
        : '') + (invalid.length ? ` · не понял номер: ${invalid.join(', ')}` : '') +
        (oblique.length ? ` · ⚠ проверьте падеж (нужно «кто»): ${oblique.join(', ')}` : '');
      ui.start.disabled = names.length === 0 || invalid.length > 0 || !ui.from.value || !!ui.needsTarget?.();
      markDay();
      ui.start.textContent = names.length ? `Оформить: ${names.length} чел.` : 'Оформить';
    };
    // Быстрые кнопки «Сегодня / Завтра»: подсвечена та, что совпадает с датой в поле
    const dayButtons = [...panel.querySelectorAll('.days button')];
    const markDay = () => dayButtons.forEach((b) =>
      b.classList.toggle('active', ui.from.value === isoDate(addDays(new Date(), Number(b.dataset.days)))));
    dayButtons.forEach((b) => b.addEventListener('click', () => {
      ui.from.value = isoDate(addDays(new Date(), Number(b.dataset.days)));
      ui.refresh();
    }));
    ui.area.addEventListener('input', ui.refresh);
    ui.area.addEventListener('input', () => panel.querySelector('.s1826-diagnostic')?.remove());
    ui.from.addEventListener('change', ui.refresh);
    ui.to.addEventListener('change', ui.refresh);

    ui.setRunning = (running, label) => {
      ui.running = running;
      ui.lockTarget?.(running);
      panel.querySelector('.close').disabled = running;
      ui.start.disabled = running;
      ui.area.disabled = ui.from.disabled = ui.to.disabled = running;
      dayButtons.forEach((b) => { b.disabled = running; });
      if (running) ui.start.textContent = label || 'Стоп'; else ui.refresh();
    };

    /** Подтверждение внутри панели (родной confirm() замораживает страницу). Resolve: true — «Да». */
    ui.confirm = (title, names, accept = 'Да, оформить') => new Promise((resolve) => {
      const box = document.createElement('div');
      box.className = 'confirm';
      const heading = document.createElement('div');
      heading.className = 'confirm-title';
      heading.textContent = title;
      const list = document.createElement('ol');
      for (const n of names) { const li = document.createElement('li'); li.textContent = n; list.appendChild(li); }
      const row = document.createElement('div');
      row.className = 'row';
      const yes = document.createElement('button');
      yes.className = 'main yes';
      yes.textContent = accept;
      const no = document.createElement('button');
      no.className = 'main no';
      no.textContent = 'Отмена';
      row.append(yes, no);
      box.append(heading, list, row);
      if (panel.querySelector('.confirm')) { resolve(false); return; }
      ui.start.hidden = true;
      ui.start.parentNode.insertBefore(box, ui.start);
      box.scrollIntoView({ block: 'nearest' });
      const done = (answer) => { box.remove(); ui.start.hidden = false; resolve(answer); };
      yes.addEventListener('click', () => done(true));
      no.addEventListener('click', () => done(false));
    });

    /** Статусы по именам: results {name: 'ok' | 'work' | 'err:текст'}, info {name: {before}} — сколько пропусков было раньше. */
    ui.showStatus = (names, results = {}, info = {}) => {
      ui.status.innerHTML = '';
      for (const name of names) {
        const r = results[name];
        const before = info[name] && info[name].before;
        const earlier = before === undefined ? '' : before ? ` · раньше на эту дату уже был${before > 1 ? ` (${before})` : ''}` : ' · раньше не было';
        const li = document.createElement('li');
        if (r === 'existing') { li.className = 'ok'; li.textContent = `✓ ${name} — уже оформлен, пропускаю`; }
        else if (r === 'ok') { li.className = 'ok'; li.textContent = `✓ ${name} — оформлен${earlier}`; }
        else if (r === 'work') { li.className = 'work'; li.textContent = `… ${name}`; }
        else if (r && r.startsWith('err:')) { li.className = 'err'; li.textContent = `? ${name} — проверьте в Авангарде`; }
        else { li.textContent = name; }
        ui.status.appendChild(li);
      }
    };

    ui.start.addEventListener('click', () => onStart(ui));
    ui.summary.setAttribute('role', 'status');
    ui.meter = document.createElement('progress'); ui.meter.hidden = true;
    ui.summary.after(ui.meter);
    ui.history = document.createElement('details');
    ui.history.innerHTML = '<summary>Последние действия</summary><ol></ol>';
    ui.history.hidden = true; ui.history.className = 'hint'; ui.footer.before(ui.history);
    ui.log = message => {
      ui.history.hidden = false;
      const item = document.createElement('li');
      item.textContent = new Date().toLocaleTimeString('ru-RU') + ' · ' + message;
      const list = ui.history.querySelector('ol'); list.prepend(item);
      if (list.children.length > 10) list.lastChild.remove();
    };
    ui.refresh();
    return ui;
  }

  // ── Авангард: оформление через API сайта ───────────────────────────────────
  // Пропуск создаётся тем же запросом, что и кнопка «Сохранить» в окне «Новый посетитель».
  // «Оформлен» пишем только когда новый пропуск нашёлся в списке сайта — сайт сам подтверждает.

  const API_BASE = 'https://api.avanguard.pro/api/';

  function buttonByText(root, text) {
    return [...root.querySelectorAll('button, [role="button"], a')]
      .find((b) => visible(b) && textOf(b) === text && !b.closest('.s1826p'));
  }

  // Сайт берёт номер аккаунта из адреса строкой — так же и мы
  const accountId = () => (/\/account\/(\d+)/.exec(location.pathname) || [])[1] || '354';

  /** Ключ входа сайта (сайт сам кладёт его в localStorage и обновляет). Никуда, кроме API Авангарда, не уходит. */
  function accessToken() {
    let t = null;
    try { t = localStorage.getItem('access_token'); } catch (e) { return null; }
    if (t && t.startsWith('"')) { try { t = JSON.parse(t); } catch (e) { /* как есть */ } }
    return t || null;
  }

  // Только эта вкладка Авангарда может обновить себя; Bitrix не перезагружаем.
  let avReloading = false;
  let avWriteAttempted = false;
  const avIssue = reason => /сесси|вход/i.test(reason) ? 'login' : /кодом 5/.test(reason) ? 'server' : 'connection';
  async function recoverAvanguard(reason) {
    if (location.hostname !== 'my.avanguard.pro' || avReloading) return false;
    if (typeof document !== 'undefined' && document.querySelector('dialog[open], [role="dialog"], .s1826p.open, textarea:focus, input:focus, [contenteditable=true]:focus')) return false;
    const now = Date.now();
    let history = [];
    try { history = JSON.parse(readSession('s1826-reloads') || '[]'); } catch (e) {}
    history = Array.isArray(history) ? history.filter(t => Number.isFinite(t) && now - t < 120000) : [];
    if (history.length >= 2) return false;
    avReloading = true;
    const attempts = JSON.stringify([...history, now]);
    writeSession('s1826-reloads', attempts);
    if (readSession('s1826-reloads') !== attempts) { avReloading = false; return false; }
    try {
      const job = await store.get('job', null);
      if (job && readSession(JOB_KEY) === job.id) {
        const prev = await store.get(`result:${job.id}`, {});
        if (!prev.done) await store.set(`result:${job.id}`, { ...prev, done: avWriteAttempted,
          at: now, stage: 'Перезагружаю Авангард…',
          ...(avWriteAttempted ? { verify: true, writeAttempted: true, issue: avIssue(reason),
            error: 'Авангард обновляется. Оформление остановлено: проверьте список перед повтором, результат последней записи может быть неизвестен.' } : {}) });
      }
    } catch (error) {
      avReloading = false;
      throw error;
    }
    // Даём окну Bitrix прочитать статус до обновления страницы.
    setTimeout(() => location.reload(), 1200);
    return true;
  }

  async function avConnectionFailure(message) {
    if (await recoverAvanguard(message)) {
      // Не держим Web Lock, если фоновая вкладка задержала перезагрузку.
      throw Object.assign(new Error('Перезагружаю Авангард…'), { reloading: true });
    }
    throw Object.assign(new Error('Не удалось восстановить связь. Проверьте вход в Авангард.'), {
      issue: avIssue(message)
    });
  }

  async function api(path, { method = 'GET', body, retried = false, background = false } = {}) {
    // Ошибка фоновой колонки или проверки соединения не должна прерывать оформление.
    const fail = reason => {
      if (background) throw Object.assign(new Error(reason), { issue: avIssue(reason) });
      return avConnectionFailure(reason);
    };
    const token = accessToken();
    if (!token) return fail('Нет действующей сессии Авангарда');
    if (avReloading) throw new Error('Авангард обновляется');
    if (method !== 'GET') {
      avWriteAttempted = true;
      const id = readSession(JOB_KEY);
      if (id) writeSession('s1826-write-started', id);
    }
    const sentAt = Date.now();
    let res;
    try {
      res = await fetch(API_BASE + path, {
        method,
        ...(method === 'GET' && path.startsWith('guests?') ? { cache: 'no-store' } : {}),
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(method === 'GET' ? 12000 : 20000),
      });
    } catch (e) {
      // При коротком обрыве повторяем только чтение, без перезагрузки вкладки.
      if (method === 'GET' && !retried && Date.now() - sentAt < 3000 && !avReloading) {
        await new Promise(resolve => setTimeout(resolve, 600));
        return api(path, { retried: true, background });
      }
      return fail('Авангард не отвечает');
    }
    if ([401, 419, 440].includes(res.status)) return fail('Сессия Авангарда устарела');
    if (method === 'GET' && !retried && [502, 503, 504].includes(res.status)) {
      await new Promise(resolve => setTimeout(resolve, 750));
      return api(path, { retried: true, background });
    }
    if (res.status >= 500) return fail(`Авангард ответил кодом ${res.status}`);
    let data = null;
    try { data = await res.json(); } catch (e) {
      if (method === 'GET' && !retried && res.ok) {
        await new Promise(resolve => setTimeout(resolve, 600));
        return api(path, { retried: true, background });
      }
      if (method === 'GET' || e.name === 'AbortError' || e.name === 'TimeoutError') return fail('Авангард не закончил передачу данных');
    }
    if (data && data.error && /сесси|session|token|unauthori|обновите страницу/i.test(String(data.errorDescription || data.error))) return fail('Авангард просит обновить сессию');
    if (data && data.error) throw new Error(`сайт ответил: ${data.errorDescription || 'ошибка'}`);
    if (!res.ok) throw new Error(`сайт ответил кодом ${res.status}`);
    return data;
  }

  /** Пропуска на день `iso` по фамилии (поиск сайта), со всего аккаунта. */
  async function guestsOnDay(iso, search, pageSize = 500, background = false) {
    const p = apiPeriod(iso);
    const q = new URLSearchParams({ accountId: accountId(), dateStart: p.dateStart, dateFinish: p.dateFinish,
      search, mine: 'false', onlyCars: 'false', showArchived: 'false', sort: '', pageIndex: '1', pageSize: String(pageSize) });
    const data = await api(`guests?${q}`, { background });
    if (!Array.isArray(data?.result)) throw new Error('Не получен список посетителей');
    return data.result;
  }

  /** Связь с Авангардом: вход есть и список отвечает. null — всё хорошо, иначе текст ошибки. */
  async function checkAvanguard(iso) {
    try { await guestsOnDay(iso, '', 1); return null; } catch (e) { return e.message; }
  }

  /**
   * Один пропуск. → { ok: true, before, id } или { error, before? }.
   * before — сколько пропусков на этот день у человека было до оформления.
   */
  async function createPass(label, iso, stage) {
    const { name, plate } = splitLabel(label);
    const search = name.split(' ')[0];
    let before;
    try {
      await stage('проверяю, был ли пропуск');
      if (plate && existingDayPass(await guestsOnDay(iso, passCarDigits(plate.number)), label, iso)) {
        return { ok: true, existing: true, before: 1 };
      }
      before = matchingPasses(await guestsOnDay(iso, search), name, iso, plate);
      // Как кнопка «Сохранить»: даты — начало и конец местного дня в UTC; спецномер — тот же carNumber без маски
      const { start, end } = dayBounds(iso);
      const body = { accountId: accountId(), name, type: 'full',
        dateStart: new Date(start).toISOString(), dateFinish: new Date(end - 999).toISOString(), login: '' };
      if (plate) Object.assign(body, { carNumber: plate.number, carRegion: plate.region });
      await stage('оформляю');
      const created = await api('guests', { method: 'POST', body });
      const r = created && created.result;
      const id = r && typeof r === 'object' ? r.id : r;
      await stage('проверяю, что пропуск появился');
      // Список на сайте обновляется не мгновенно — несколько попыток
      for (let i = 0; i < 4; i++) {
        await sleep(400 + i * 600);
        const after = matchingPasses(await guestsOnDay(iso, search), name, iso, plate);
        const found = id != null && id !== true ? after.some((g) => String(g.id) === String(id))
          : after.some((g) => !before.some((b) => String(b.id) === String(g.id)));
        if (found) return { ok: true, before: before.length, id };
      }
      return { error: 'сайт принял запрос, но пропуска в списке нет — проверьте в Авангарде', before: before.length };
    } catch (e) {
      return { error: e.message, before: before ? before.length : undefined };
    }
  }

  /**
   * Оформить всех по очереди. На первой ошибке останавливаемся. Уже оформленные (`prev`, после перезагрузки вкладки)
   * второй раз не оформляем. `report({results, info, stage})` — после каждого шага.
   */
  async function runBatch(names, iso, report, shouldStop = () => false, prev = {}) {
    const results = { ...(prev.results || {}) };
    const info = { ...(prev.info || {}) };
    for (const name of names) {
      if (results[name] === 'ok' || results[name] === 'existing') continue;
      if (shouldStop()) break;
      // Совместимость с заданиями от старой вкладки Bitrix.
      results[name] = 'work';
      const stage = (text) => report({ results, info, stage: `${name}: ${text}` });
      const r = await createPass(name, iso, stage);
      results[name] = r.existing ? 'existing' : r.ok ? 'ok' : `err:${r.error}`;
      if (r.before !== undefined) info[name] = { before: r.before };
      await report({ results, info, stage: '' });
      if (!r.ok) break;
    }
    return { results, info };
  }

  /** Ждём, пока сайт сам загрузит список (и при необходимости обновит вход) — тогда ключ свежий. */
  const siteLoadedGuests = () => performance.getEntriesByType('resource')
    .some((e) => /api\.avanguard\.pro\/api\/guests\?/.test(e.name));

  const JOB_KEY = 's1826-job-id';
  const JUMP_KEY = 's1826-job-jumped';
  function readSession(key) { try { return sessionStorage.getItem(key); } catch (e) { return null; } }
  function writeSession(key, value) { try { sessionStorage.setItem(key, value); } catch (e) { /* без него вкладка просто не продолжит после перезагрузки */ } }

  const onGuestsPage = () => /\/account\/354\/guests\/?$/.test(location.pathname);

  /** Вкладка Авангарда подаёт сигнал раз в 2 с; Bitrix считает её живой, пока сигнал свежее этого срока. */
  const TAB_ALIVE_MS = 7000;
  const AV_TAB_ID = Math.random().toString(36).slice(2, 9);

  // Повторно передаём только итог между вкладками. API сайта здесь не вызывается.
  async function saveWorkerResult(job, result) {
    if (avReloading) return;
    const key = 'result:' + job.id;
    if (!result.done || !job.confirmDelivery) return store.set(key, result);
    for (const delay of [0, 200, 600]) {
      if (delay) await sleep(delay);
      try {
        if (delay && (await store.get(key, {})).done) return;
        await store.set(key, result);
        if ((await store.get(key, {})).done) return;
      } catch (error) { if (delay === 600) throw error; }
    }
  }

  /**
   * Уже открытая вкладка Авангарда сама берёт задание из Bitrix (target: 'existing') и оформляет в себе:
   * новая вкладка не открывается, закреплённые остаются на месте, вкладку не закрываем.
   */
  let existingBusy = false;
  async function takeExistingJob() {
    if (existingBusy || avReloading || !onGuestsPage() || !accessToken()) return;
    const job = await store.get('job', null);
    if (!job || job.taken || job.target !== 'existing' || Date.now() - (job.createdAt || 0) > 30000) return;
    if (job.protocol !== undefined && job.protocol !== AV_PROTOCOL) return;
    if ((await store.get(`result:${job.id}`, {})).done) return;
    await store.set('job', { ...job, taken: true, takenBy: AV_TAB_ID });
    await sleep(250);
    const mine = await store.get('job', null); // если задание взяла другая вкладка Авангарда, она записала себя последней
    if (!mine || mine.id !== job.id || mine.takenBy !== AV_TAB_ID) return;
    existingBusy = true;
    avWriteAttempted = false;
    writeSession(JOB_KEY, job.id);
    const title = document.title;
    const save = r => saveWorkerResult(job, r);
    try {
      await save({ done: false, started: true, results: {}, stage: 'Проверяю данные…' });
      if (job.kind === 'daily-passes') { await save({ done: true, ...await runDayPassJob(job, save) }); return; }
      if (job.kind === 'parking') { await save({ done: true, ...await calculateParking(job) }); return; }
      const problem = await checkAvanguard(job.from);
      if (problem) { await save({ done: true, results: {}, error: `Авангард: ${problem}` }); return; }
      document.title = `⏳ Пропуска… ${title}`;
      const out = await runBatch(job.names, job.from, (r) => save({ done: false, ...r }), () => false, {});
      await save({ done: true, ...out });
    } catch (e) {
      await save({ done: true, results: e.partial || {}, error: e.message, issue: e.issue, busy: e.busy, writeAttempted: avWriteAttempted });
    } finally {
      document.title = title;
      existingBusy = false;
    }
  }

  // Сохраняем метку до того, как роутер Авангарда уберёт её при входе.
  const TEMP_TAB_KEY = 's1826-temporary-job';
  function temporaryJobId() {
    const id = /^#s1826-job=([\w-]+)$/.exec(location.hash)?.[1];
    if (id) writeSession(TEMP_TAB_KEY, id);
    return id || readSession(TEMP_TAB_KEY);
  }

  function closeTemporary(id) {
    if (!id || !onGuestsPage() || readSession(TEMP_TAB_KEY) !== id) return;
    const close = () => {
      if (onGuestsPage() && readSession(TEMP_TAB_KEY) === id && !document.querySelector('.s1826p.open')) window.close();
    };
    window.addEventListener('pageshow', close, { once: true });
    document.addEventListener('visibilitychange', close, { once: true });
    close();
    setTimeout(close, 800);
  }

  async function avanguardMain(temporaryId) {
    // Запоминаем адрес страницы посетителей — Bitrix откроет именно его
    const rememberUrl = () => {
      if (onGuestsPage()) store.set('guestsUrl', location.origin + location.pathname).catch(() => {});
    };

    // Вкладка, открытая из Bitrix с заданием
    {
      const pending = await store.get('job', null);
      const job = pending?.protocol === undefined || pending.protocol === AV_PROTOCOL ? pending : null;
      // Адрес с #s1826-job мог потеряться при загрузке: тогда берём свежее ничьё задание, если вкладка фоновая
      const fresh = job && !job.taken && !job.requireMarker && Date.now() - (job.createdAt || 0) < 45000 && document.hidden;
      // Сайт на секунду уходит на /login и теряет хвост адреса; если мы сами перезагрузили вкладку — продолжаем своё задание
      const prev = job ? await store.get(`result:${job.id}`, {}) : {};
      if (temporaryId && onGuestsPage() && (job?.id === temporaryId ? prev.done : (await store.get('result:' + temporaryId, {})).done)) {
        closeTemporary(temporaryId);
        return;
      }
      const resumed = job && job.taken && readSession(JOB_KEY) === job.id && !prev.done;
      if (resumed && (readSession('s1826-write-started') === job.id || await store.get('write:' + job.id, false))) {
        await store.set(`result:${job.id}`, { ...prev, done: true, verify: true, writeAttempted: true, error: 'Вкладка обновилась после отправки. Проверьте пропуска. Повторной отправки не было.' });
        if (job.target === 'new' && temporaryId === job.id) closeTemporary(temporaryId);
      } else if (job && !prev.done && Date.now() - job.createdAt < 120000 && ((!job.taken && job.target !== 'existing' && (job.id === temporaryId || fresh)) || resumed)) {
        const save = async result => {
          if (avReloading) return;
          await saveWorkerResult(job, result);
          // Не все менеджеры возвращают Bitrix объект вкладки с методом close().
          // Сам факт получения свежего задания не доказывает, что вкладку создал скрипт.
          if (result.done && job.target === 'new' && temporaryId === job.id && onGuestsPage()) {
            closeTemporary(job.id);
          }
        };
        if (!resumed) {
          await store.set('job', { ...job, taken: true });
          await save({ done: false, started: true, results: {}, stage: 'Проверяю вход…' });
          writeSession(JOB_KEY, job.id);
        }
        // Хвост адреса с заданием убираем только на странице посетителей: на /login это ломает возврат роутера сайта
        const cleanHash = () => { if (onGuestsPage() && location.hash) history.replaceState(history.state, '', location.pathname + location.search); };
        const guestsUrl = DEFAULT_GUESTS_URL;
        const started = Date.now();
        let jumped = readSession(JUMP_KEY) === job.id;
        // При попадании в кэш запись Performance может отсутствовать. Сессию проверит сам запрос.
        const ready = await waitFor(() => {
          cleanHash();
          // Прошло 10 с, а страницы посетителей нет (фоновая вкладка застряла после /login) — идём на неё сами, один раз
          if (!onGuestsPage() && !jumped && Date.now() - started > 10000) {
            jumped = true;
            writeSession(JUMP_KEY, job.id);
            location.href = guestsUrl;
          }
          return onGuestsPage() && accessToken() && (siteLoadedGuests() || Date.now() - started >= 1200);
        }, 16000, 300);
        if (!ready) {
          if (await recoverAvanguard('Не загрузился список посетителей')) return;
          await save({ ...prev, done: true, error: 'Войдите в Авангард и откройте «Посетители».', issue: 'login' });
          return;
        }
        rememberUrl();
        if (!job.kind) await save({ ...prev, done: false, stage: 'Проверяю доступ к списку посетителей…' });
        if (job.kind === 'daily-passes' || job.kind === 'parking') {
          try {
            const result = job.kind === 'daily-passes' ? await runDayPassJob(job, save) : await calculateParking(job);
            await save({ done: true, ...result });
          } catch (e) { await save({ done: true, results: e.partial || [], error: e.message, issue: e.issue, busy: e.busy, writeAttempted: avWriteAttempted }); }
          if (job.target !== 'existing') return;
        } else {
          const problem = await checkAvanguard(job.from);
          if (problem) { await save({ ...prev, done: true, error: `Авангард: ${problem}` }); return; }
          document.title = '⏳ Пропуска… ' + document.title;
          const out = await runBatch(job.names, job.from,
            (r) => save({ done: false, ...r }), () => false, prev);
          await save({ done: true, ...out });
          document.title = document.title.replace(/^⏳ Пропуска… /, '✓ ');
          if (job.target !== 'existing') return;
        }
      }
    }

    // Обычная вкладка Авангарда — кнопка «Пропуска списком» рядом с «Новый посетитель» и часы машин в таблице
    addStyle(PANEL_CSS + PARKING_CSS);
    let ui = null;
    const sync = () => {
      rememberUrl();
      if (!onGuestsPage()) { if (ui) ui.panel.classList.remove('open'); return; }
      if (!ui) ui = createAvanguardPanel();
      injectAvanguardButton(ui);
    };
    sync();
    setInterval(sync, 1000);
    startParkingColumn();
    const beat = () => { if (onGuestsPage() && accessToken()) store.set('av-alive', { id: AV_TAB_ID, version: VERSION, protocol: AV_PROTOCOL, t: Date.now() }).catch(() => {}); };
    beat();
    setInterval(beat, 2000);
    let polling = false;
    const pollJob = () => {
      if (polling) return;
      polling = true;
      takeExistingJob().catch(() => {}).finally(() => { polling = false; });
    };
    setInterval(pollJob, 1000);
    if (safari) {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && !existingBusy) pollJob();
      });
    }
    let probing = false;
    setInterval(async () => {
      if (probing || existingBusy || avReloading || !onGuestsPage() || !navigator.onLine ||
          document.querySelector('dialog[open], [role="dialog"], .s1826p.open, textarea:focus, input:focus, [contenteditable=true]:focus')) return;
      probing = true;
      try { await guestsOnDay(isoDate(new Date()), '', 1, true); } catch (e) { /* API ограничивает перезагрузки */ }
      finally { probing = false; }
    }, 30000);
  }

  /** Своя кнопка справа от «+ Новый посетитель», в том же стиле (классы берём у неё). */
  function injectAvanguardButton(ui) {
    if (!ui || document.getElementById('s1826p-av-btn')) return;
    const native = buttonByText(document, 'Новый посетитель');
    if (!native) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 's1826p-av-btn';
    btn.className = native.className;
    btn.title = 'Оформить пропуска списком';
    btn.textContent = '🎫 Пропуска списком';
    const selected = keepSelection(btn);
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); ui.openBelow(btn, selected()); });
    // Кнопку сайта не двигаем (ей управляет React) — ставим свою следом. margin-right:auto забирает свободное место
    // панели фильтров (justify-between), и обе кнопки стоят рядом слева, а фильтры остаются справа.
    btn.style.marginLeft = '8px';
    btn.style.marginRight = 'auto';
    native.after(btn);
  }

  function createAvanguardPanel() {
    let stop = false;
    return buildPanel({
      id: 's1826p-av',
      toggleText: null,
      single: true,
      defaultDate: isoDate(addDays(new Date(), 1)),
      position: { panel: {} },
      async onStart(ui) {
        if (ui.running) { stop = true; ui.start.textContent = 'Останавливаю…'; return; }
        stop = false;
        await manualPasses(ui, () => stop);
      },
    });
  }

  // ── Авангард: часы машины на парковке за сегодня ──────────────────────────
  // Колонка «Сегодня» между «Период» и «Статус». Данные — журнал проходов пропуска (то же, что видно,
  // если открыть пропуск: «Въезд/Выезд по распознаванию»), без кликов. Считаем только пропуска на сегодня с машиной.

  const PARKING_CSS = `
    .s1826p-hours { white-space: nowrap; font-size: 13px; color: #374151; }
    .s1826p-hours.inside { color: #1a7f37; font-weight: 600; }
    .s1826p-hours.muted { color: #9ca3af; }
  `;

  /**
   * Все пропуска, которые сайт уже показывал (id → пропуск): ответы ловит скрипт в мире страницы (patchPageWorld).
   * Сайт возвращается к прежним спискам из своего кэша без запроса, поэтому строки ищем по всем известным пропускам.
   */
  const knownGuests = new Map();
  const rememberGuests = (list) => { for (const g of list || []) if (g && g.id != null) knownGuests.set(String(g.id), g); };
  window.addEventListener('s1826-guests', (e) => {
    try {
      const data = JSON.parse(JSON.parse(e.detail).text);
      if (data && Array.isArray(data.result)) rememberGuests(data.result);
    } catch (err) { /* не наш ответ */ }
  });

  // Журнал проходов всего аккаунта за сегодня — одним запросом (по страницам), раз в минуту
  const DAY_LOG_TTL = 60000;
  let dayLog = null; // { at, iso, byGuest: Map(id → events[]) } | { at, error }

  async function todayLog() {
    const iso = isoDate(new Date());
    if (dayLog && dayLog.iso === iso && Date.now() - dayLog.at < DAY_LOG_TTL) return dayLog;
    // Пояс у start/finish не ясен — берём окно шире суток, лишнее отсекает parkedTime по времени
    const p = { start: apiPeriod(isoDate(addDays(new Date(), -1))).dateStart, finish: apiPeriod(isoDate(addDays(new Date(), 1))).dateFinish };
    try {
      const byGuest = new Map();
      for (let page = 1, pages = 1; page <= pages && page <= 10; page++) {
        const q = new URLSearchParams({ subjectAccountId: accountId(), entityType: 'guest', pageIndex: String(page), pageSize: '500', ...p });
        const data = await api(`log/access?${q}`, { background: true });
        pages = checkedPageCount(data, page, pages);
        if (pages > 10) throw new Error('Журнал слишком большой для колонки «Сегодня»');
        for (const ev of data.result) {
          const id = ev.entity && ev.entity.id;
          if (id == null) continue;
          if (!byGuest.has(String(id))) byGuest.set(String(id), []);
          byGuest.get(String(id)).push(ev);
        }
      }
      dayLog = { at: Date.now(), iso, byGuest };
    } catch (e) {
      dayLog = { at: Date.now(), iso, error: e.message };
    }
    return dayLog;
  }

  function startParkingColumn() {
    let busy = false;
    let again = false;
    const run = async () => {
      if (busy) { again = true; return; }
      busy = true;
      try { await fillParkingColumn(); } catch (e) { /* таблица перерисовалась — повторим на следующей перемене */ }
      busy = false;
      if (again) { again = false; schedule(); }
    };
    let timer = null;
    const schedule = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
    new MutationObserver((records) => {
      // Свои вставки не считаем
      if (records.every((r) => [...r.addedNodes, ...r.removedNodes].every((n) => n.nodeType !== 1 || n.classList.contains('s1826p-hours')))) return;
      schedule();
    }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('s1826-guests', schedule);
    setInterval(schedule, DAY_LOG_TTL);
    schedule();
  }

  function guestsTable() {
    return [...document.querySelectorAll('table')].find((t) => {
      const heads = [...t.querySelectorAll('thead th')].map(textOf);
      return heads.includes('Период') && heads.includes('Статус');
    }) || null;
  }

  /** Включена ли галочка фильтра с такой подписью («Только мои», «Показать архивные»). */
  function checkedByLabel(re) {
    const label = [...document.querySelectorAll('label')].find((l) => !l.closest('.s1826p') && re.test(textOf(l)));
    const box = label && (label.querySelector('input[type="checkbox"]') ||
      (label.htmlFor && document.getElementById(label.htmlFor)) ||
      (label.previousElementSibling && label.previousElementSibling.matches('input[type="checkbox"]') && label.previousElementSibling));
    return !!(box && box.checked);
  }

  /** Список, который сейчас на экране: даты «С/ПО» и поиск из полей страницы, все строки одной страницей. */
  let screenFetch = { key: '', at: 0 };
  async function guestsForScreen() {
    const dates = [...document.querySelectorAll('input[type="date"]')].filter((i) => visible(i) && !i.closest('.s1826p, [role="dialog"]'));
    const search = document.querySelector('input[placeholder="Поиск по посетителям"]');
    const today = isoDate(new Date());
    const from = (dates[0] && dates[0].value) || today;
    const to = (dates[1] && dates[1].value) || from;
    const q = new URLSearchParams({ accountId: accountId(), dateStart: apiPeriod(from).dateStart, dateFinish: apiPeriod(to).dateFinish,
      search: (search && search.value.trim()) || '', mine: String(checkedByLabel(/только мои/i)), onlyCars: 'false',
      showArchived: String(checkedByLabel(/архив/i)), sort: '', pageIndex: '1', pageSize: '500' });
    const key = String(q);
    // Тот же запрос не чаще раза в 30 с: строки без пропуска в ответе (чужая разметка) не должны гонять сайт по кругу
    if (screenFetch.key === key && Date.now() - screenFetch.at < 30000) return [];
    screenFetch = { key, at: Date.now() };
    const data = await api(`guests?${q}`, { background: true });
    return (data && data.result) || [];
  }

  async function fillParkingColumn() {
    if (!onGuestsPage()) return;
    const table = guestsTable();
    if (!table) return;
    const heads = [...table.querySelectorAll('thead th')].filter((th) => !th.classList.contains('s1826p-hours'));
    const periodIdx = heads.findIndex((th) => textOf(th) === 'Период');
    if (periodIdx < 0) return;
    if (!table.querySelector('thead th.s1826p-hours')) {
      const th = document.createElement('th');
      th.className = `${heads[periodIdx].className} s1826p-hours`;
      th.textContent = 'Сегодня';
      th.title = 'Сколько машина стояла на парковке сегодня (по въездам и выездам) — скрипт пропусков Studio 1826';
      heads[periodIdx].after(th);
    }
    const nameIdx = heads.findIndex((th) => textOf(th) === 'ФИО');
    const carIdx = heads.findIndex((th) => textOf(th) === 'Автомобиль');
    const today = isoDate(new Date());
    const collect = () => {
      const jobs = [];
      let missing = 0;
      for (const tr of table.querySelectorAll('tbody tr')) {
        const cells = [...tr.children].filter((td) => !td.classList.contains('s1826p-hours'));
        if (cells.length <= periodIdx || nameIdx < 0) continue; // строка «нет данных»
        let td = tr.querySelector('td.s1826p-hours');
        if (!td) {
          td = document.createElement('td');
          td.className = `${cells[periodIdx].className} s1826p-hours`;
          cells[periodIdx].after(td);
        }
        const set = (text, cls = '') => {
          if (td.textContent !== text) td.textContent = text;
          td.className = td.className.replace(/\s*(inside|muted)\b/g, '') + (cls ? ` ${cls}` : '');
        };
        const guests = guestsForRow(textOf(cells[nameIdx]), carIdx >= 0 ? textOf(cells[carIdx]) : '', knownGuests.values());
        if (!guests.length) { missing++; set('…', 'muted'); continue; }
        const onToday = guests.filter((g) => g.carNumber && guestCoversDay(g, today));
        if (!onToday.length) { set('', 'muted'); continue; }
        jobs.push({ guests: onToday, set });
      }
      return { jobs, missing };
    };
    let { jobs, missing } = collect();
    if (missing) {
      // Строки нет среди известных пропусков — сами запрашиваем то, что сейчас на экране
      rememberGuests(await guestsForScreen());
      ({ jobs, missing } = collect());
      if (missing) for (const td of table.querySelectorAll('tbody td.s1826p-hours.muted')) if (td.textContent === '…') td.textContent = '';
    }
    if (!jobs.length) return;
    const log = await todayLog();
    const dayStart = dayBounds(today).start;
    for (const { guests, set } of jobs) {
      if (log.error) { set('?', 'muted'); continue; }
      // Одна машина на нескольких пропусках сегодня — события всех складываем
      const events = guests.flatMap((g) => log.byGuest.get(String(g.id)) || []);
      const v = parkedTime(events, dayStart, Date.now());
      if (!v.seen) set('не заезжала', 'muted');
      else set(v.inside ? `${formatDuration(v.ms)} · стоит` : formatDuration(v.ms), v.inside ? 'inside' : '');
    }
  }

  // ── Bitrix24: кнопка «✅ Пропуск готов» — ответ клиенту ────────────────────
  // Вставляет в поле ввода случайную формулировку (не отправляет). Подряд одна и та же не повторяется.

  // Формулировки — список Ильи от 25.10 (без «ждать вас»). Приветствие выбирается по времени (donePool).
  // Один человек
  const DONE_ONE = [
    'Здравствуйте! Оформили для вас пропуск.',
    'Здравствуйте! Ваш пропуск готов.',
    'Здравствуйте! Пропуск для вас готов.',
    'Здравствуйте! Пропуск уже оформили.',
    'Здравствуйте! Оформили вам пропуск.',
    'Здравствуйте! Ваш пропуск уже оформлен.',
    'Здравствуйте! Пропуск оформили, до встречи!',
    'Здравствуйте! Пропуск готов, до встречи в студии!',
    'Здравствуйте! Всё готово, пропуск оформили.',
    'Добрый день! Оформили для вас пропуск.',
    'Добрый день! Ваш пропуск готов.',
    'Добрый день! Пропуск для вас готов.',
    'Добрый день! Пропуск уже оформили.',
    'Добрый день! Оформили вам пропуск.',
    'Добрый день! Ваш пропуск уже оформлен.',
    'Добрый день! Пропуск оформили, до встречи!',
    'Добрый день! Пропуск готов, до встречи в студии!',
    'Добрый день! Всё готово, пропуск оформили.',
    'Добрый вечер! Оформили для вас пропуск.',
    'Добрый вечер! Ваш пропуск готов.',
    'Добрый вечер! Пропуск для вас готов.',
    'Добрый вечер! Пропуск уже оформили.',
    'Добрый вечер! Оформили вам пропуск.',
    'Добрый вечер! Ваш пропуск уже оформлен.',
    'Добрый вечер! Пропуск оформили, до встречи!',
    'Добрый вечер! Пропуск готов, до встречи в студии!',
    'Добрый вечер! Всё готово, пропуск оформили.',
    'Здравствуйте! Пропуск оформили, до встречи в 1826!',
    'Здравствуйте! Пропуск оформили, до встречи в студии.',
    'Здравствуйте! Всё готово к вашему визиту, пропуск оформили.',
    'Здравствуйте! Пропуск готов, можете проходить в студию.',
    'Здравствуйте! Пропуск оформили, можете проходить.',
    'Здравствуйте! Ваш пропуск готов, можете приезжать.',
    'Здравствуйте! Пропуск готов, можете приезжать в студию.',
    'Добрый день! Пропуск оформили, до встречи в 1826!',
    'Добрый день! Пропуск оформили, до встречи в студии.',
    'Добрый день! Всё готово к вашему визиту, пропуск оформили.',
    'Добрый день! Пропуск готов, можете проходить в студию.',
    'Добрый день! Пропуск оформили, можете проходить.',
    'Добрый день! Ваш пропуск готов, можете приезжать.',
    'Добрый день! Пропуск готов, можете приезжать в студию.',
    'Добрый вечер! Пропуск оформили, до встречи в 1826!',
    'Добрый вечер! Пропуск оформили, до встречи в студии.',
    'Добрый вечер! Всё готово к вашему визиту, пропуск оформили.',
    'Добрый вечер! Пропуск готов, можете проходить в студию.',
    'Добрый вечер! Пропуск оформили, можете проходить.',
    'Добрый вечер! Ваш пропуск готов, можете приезжать.',
    'Добрый вечер! Пропуск готов, можете приезжать в студию.',
    'Здравствуйте! Готово, пропуск для вас оформили.',
    'Здравствуйте! Всё готово, ваш пропуск оформлен.',
    'Здравствуйте! Пропуск уже готов, до встречи!',
    'Здравствуйте! Ваш пропуск оформили, хорошего дня!',
    'Здравствуйте! Пропуск готов, хорошего дня!',
    'Здравствуйте! Пропуск оформили, хорошего вечера!',
    'Здравствуйте! Пропуск готов, хорошего вечера!',
    'Здравствуйте! Ваш пропуск готов, до встречи!',
    'Добрый день! Готово, пропуск для вас оформили.',
    'Добрый день! Всё готово, ваш пропуск оформлен.',
    'Добрый день! Пропуск уже готов, до встречи!',
    'Добрый день! Ваш пропуск оформили, хорошего дня!',
    'Добрый день! Пропуск готов, хорошего дня!',
    'Добрый день! Ваш пропуск готов, до встречи!',
    'Добрый день! Пропуск готов, до скорой встречи!',
    'Добрый день! Всё готово, до встречи в студии!',
    'Добрый вечер! Готово, пропуск для вас оформили.',
    'Добрый вечер! Всё готово, ваш пропуск оформлен.',
    'Добрый вечер! Пропуск уже готов, до встречи!',
    'Добрый вечер! Ваш пропуск оформили, хорошего вечера!',
    'Добрый вечер! Пропуск готов, хорошего вечера!',
    'Добрый вечер! Ваш пропуск готов, до встречи!',
    'Добрый вечер! Пропуск готов, до скорой встречи!',
    'Добрый вечер! Всё готово, до встречи в студии!',
    'Здравствуйте! Пропуск для вас уже готов, можете приезжать.',
    'Добрый день! Пропуск для вас уже готов, можете приезжать.',
    'Добрый вечер! Пропуск для вас уже готов, можете приезжать.',
    'Здравствуйте! Оформили пропуск, всё готово к вашему приезду.',
    'Добрый день! Оформили пропуск, всё готово к вашему приезду.',
    'Добрый вечер! Оформили пропуск, всё готово к вашему приезду.',
    'Здравствуйте! Ваш пропуск оформлен, до встречи в назначенное время!',
    'Добрый день! Ваш пропуск оформлен, до встречи в назначенное время!',
    'Добрый вечер! Ваш пропуск оформлен, до встречи в назначенное время!',
    'Здравствуйте! Пропуск готов, спасибо! До встречи в студии.',
    'Добрый день! Пропуск готов, спасибо! До встречи в студии.',
    'Добрый вечер! Пропуск готов, спасибо! До встречи в студии.',
    'Здравствуйте! Оформили пропуск, хорошей съёмки!',
    'Добрый день! Оформили пропуск, хорошей съёмки!',
    'Добрый вечер! Оформили пропуск, хорошей съёмки!',
    'Здравствуйте! Пропуск готов. Будем рады видеть вас в 1826!',
    'Добрый день! Пропуск готов. Будем рады видеть вас в 1826!',
    'Добрый вечер! Пропуск готов. Будем рады видеть вас в 1826!',
  ];

  // Несколько человек
  const DONE_MANY = [
    'Здравствуйте! Оформили для вас пропуска.',
    'Здравствуйте! Ваши пропуска готовы.',
    'Здравствуйте! Пропуска для вас готовы.',
    'Здравствуйте! Пропуска уже оформили.',
    'Здравствуйте! Оформили вам пропуска.',
    'Здравствуйте! Ваши пропуска уже оформлены.',
    'Здравствуйте! Все пропуска для вас готовы.',
    'Здравствуйте! Пропуска оформили, до встречи!',
    'Здравствуйте! Все пропуска оформили.',
    'Добрый день! Оформили для вас пропуска.',
    'Добрый день! Ваши пропуска готовы.',
    'Добрый день! Пропуска для вас готовы.',
    'Добрый день! Пропуска уже оформили.',
    'Добрый день! Оформили вам пропуска.',
    'Добрый день! Ваши пропуска уже оформлены.',
    'Добрый день! Все пропуска для вас готовы.',
    'Добрый день! Пропуска оформили, до встречи!',
    'Добрый день! Все пропуска оформили.',
    'Добрый вечер! Оформили для вас пропуска.',
    'Добрый вечер! Ваши пропуска готовы.',
    'Добрый вечер! Пропуска для вас готовы.',
    'Добрый вечер! Пропуска уже оформили.',
    'Добрый вечер! Оформили вам пропуска.',
    'Добрый вечер! Ваши пропуска уже оформлены.',
    'Добрый вечер! Все пропуска для вас готовы.',
    'Добрый вечер! Пропуска оформили, до встречи!',
    'Добрый вечер! Все пропуска оформили.',
    'Здравствуйте! Пропуска для вас готовы, можете приезжать.',
    'Добрый день! Пропуска для вас готовы, можете приезжать.',
    'Добрый вечер! Пропуска для вас готовы, можете приезжать.',
    'Здравствуйте! Пропуска уже оформлены, до встречи в студии!',
    'Добрый день! Пропуска уже оформлены, до встречи в студии!',
    'Добрый вечер! Пропуска уже оформлены, до встречи в студии!',
    'Здравствуйте! Пропуска оформили, можете спокойно приезжать.',
    'Добрый день! Пропуска оформили, можете спокойно приезжать.',
    'Добрый вечер! Пропуска оформили, можете спокойно приезжать.',
  ];

  // С адресом — для Павелецкой (ссылку на Серпуховскую Илья пока не дал). Добавляется к любому варианту выше.
  //const DONE_LINK = 'https://1826.studio/pav/contacts';
  //const DONE_LINK_INTROS = ['Информация как нас найти:']; // формулировка Ильи, своих не добавлять

  // ── Bitrix24: кнопка «Пропуск» ──────────────────────────────────────────────

  // Значок «🎫» встраивается в окно ввода сообщения — только в открытых линиях:
  // ряд значков .bx-imol-textarea-buttons (CRM-формы, Быстрые ответы, …) есть только у линий.
  // Окно ввода перерисовывается при смене диалога, поэтому следим за страницей и вставляем заново.
  const LINES_BUTTONS = '.bx-imol-textarea-buttons';

  // Открываем историю только в Линиях. Возврат не начинает сессию за оператора.
  function lineKey(info, row) {
    return info ? [info.uid, info.id, info.session].join('/') :
      row.closest('[data-dialog-id]')?.dataset.dialogId || dialogKey() || '';
  }
  function installLineHistory() {
    const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    const core = () => page.BX?.Messenger?.v2?.Application?.Core;
    const service = () => page.BX?.OpenLines?.v2?.Provider?.Service?.SessionFinishService;
    const operator = () => Number(core()?.getUserId?.()) || 0;
    const historyLimit = 500, pageSize = 50;
    const key = uid => 's1826.closedLines.' + uid;
    const valid = id => /^chat[1-9]\d*$/.test(id);
    const memory = new Map(), busy = new Set();
    function read(uid) {
      if (memory.has(uid)) return memory.get(uid);
      try {
        return JSON.parse(localStorage.getItem(key(uid)) || '[]')
          .filter(x => valid(x?.id) && typeof x.name === 'string' && Number.isFinite(x.at)).slice(0, historyLimit);
      } catch (_) { return []; }
    }
    function button(label, click) {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = label;
      el.onclick = e => { e.stopPropagation(); click(); };
      return el;
    }
    const menu = document.createElement('div'), toast = document.createElement('div');
    menu.className = 's1826-line-menu';
    toast.className = 's1826-line-toast';
    toast.setAttribute('role', 'status');
    let timer, user, watched;
    function notice(text, entry) {
      clearTimeout(timer);
      toast.replaceChildren(text);
      if (entry) toast.append(button('Вернуть диалог', () => open(entry)));
      document.body.append(toast);
      timer = setTimeout(() => toast.remove(), entry ? 10000 : 4500);
    }
    async function open(entry) {
      menu.remove();
      toast.remove();
      if (!user || user !== operator() || !valid(entry.id)) return;
      try {
        await page.BX.Messenger.v2.Lib.Messenger.openLines(entry.id);
      } catch (_) { notice('Не удалось открыть переписку. Попробуйте ещё раз.'); }
    }
    const toggle = button('Недавно закрытые', () => {
      if (menu.isConnected) return menu.remove();
      if (!user || user !== operator()) return;
      menu.replaceChildren();
      const entries = read(user);
      let offset = 0;
      const more = button('Показать ещё', appendPage);
      function appendPage() {
        more.remove();
        for (const entry of entries.slice(offset, offset + pageSize)) {
          const item = button(entry.name, () => open(entry));
          const time = document.createElement('small');
          time.textContent = new Date(entry.at).toLocaleString('ru-RU', {
            day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'
          });
          item.append(time);
          menu.append(item);
        }
        offset += pageSize;
        if (offset < entries.length) menu.append(more);
      }
      appendPage();
      if (!menu.childElementCount) menu.textContent = 'Пока нет закрытых диалогов';
      const box = toggle.getBoundingClientRect();
      menu.style.top = box.bottom + 5 + 'px';
      menu.style.right = Math.max(8, Math.min(innerWidth - 350, innerWidth - box.right)) + 'px';
      document.body.append(menu);
    });
    toggle.className = 's1826-line-history';
    document.addEventListener('pointerdown', e => {
      if (!menu.contains(e.target) && !toggle.contains(e.target)) menu.remove();
    }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') menu.remove(); }, true);
    window.addEventListener('storage', e => { if (e.key === key(user)) menu.remove(); });

    function record(uid, id, name) {
      if (!uid || uid !== operator() || !valid(id)) return;
      const entry = { id, name: name || id, at: Date.now() };
      const list = [entry, ...read(uid).filter(x => x.id !== id)].slice(0, historyLimit);
      try { localStorage.setItem(key(uid), JSON.stringify(list)); memory.delete(uid); }
      catch (_) { memory.set(uid, list); }
      menu.remove();
      notice('Диалог закрыт', entry);
    }
    // Штатная кнопка тоже проходит через finishChat, но только после подтверждения.
    // Не меняем возвращаемый Promise и не считаем исчезновение строки успехом.
    function observeFinish() {
      const proto = service()?.prototype;
      if (!proto?.finishChat || watched === proto.finishChat) return;
      const original = proto.finishChat;
      function observed(id, ...args) {
        let uid, name;
        try {
          uid = operator();
          name = core().getStore().getters['chats/get'](id, true)?.name;
        } catch (_) { uid = 0; }
        const result = original.call(this, id, ...args);
        if (uid) result?.then?.(() => record(uid, id, name), () => {});
        return result;
      }
      try { proto.finishChat = observed; watched = observed; } catch (_) { /* защищённый прототип */ }
    }
    function active() {
      const getters = core()?.getStore?.()?.getters;
      const id = getters?.['application/getLayout']?.entityId;
      if (!valid(id) || !getters['application/isLinesChatOpen']?.(id)) return;
      const chat = getters['chats/get']?.(id, true);
      const session = chat && getters['openLines/sessions/getByChatId']?.(chat.chatId, true);
      if (session?.id && !session.isClosed) return {
        id, session: session.id, name: chat.name, uid: operator(), own: getters['openLines/sessions/isOwner']?.(id)
      };
    }
    // Подтверждаем только новый вопрос Битрикса от второго клика по нашему крестику.
    function nativeFinish(current, info) {
      const control = current.finish;
      if (!current.key || (info && !info.own)) return control.click();
      const selector = '.popup-window, [role="dialog"], [role="alertdialog"], .bx-im-dialog-confirm__container, .ui-message-box';
      const existing = new Set(document.querySelectorAll(selector));
      let stopped = false;
      const url = location.href;
      function stop() {
        stopped = true;
        observer.disconnect();
        clearTimeout(timeout);
        document.removeEventListener('pointerdown', stop, true);
        document.removeEventListener('keydown', stop, true);
      }
      function check() {
        if (stopped) return;
        const dialogs = [...document.querySelectorAll(selector)].filter(el =>
          !existing.has(el) && !existing.has(el.parentElement?.closest(selector)) &&
          el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
        const roots = dialogs.filter(el => !dialogs.some(other => other !== el && other.contains(el)));
        if (!roots.length) return;
        stop();
        if (roots.length !== 1 || location.href !== url || !control.isConnected || !current.send.isConnected) return;
        const dialog = roots[0];
        const text = el => el.textContent.replace(/\s+/g, ' ').trim();
        if (!/^Завершить этот диалог\?\s*Да\s*Отмена$/.test(text(dialog))) return;
        const actions = [...dialog.querySelectorAll('button, [role="button"], .ui-btn, .popup-window-button, a, .bx-im-button__container')]
          .filter(el => el.getClientRects().length && !el.matches(':disabled, [aria-disabled=true]'));
        if (actions.length !== 2 || text(actions[0]) !== 'Да' || text(actions[1]) !== 'Отмена') return;
        let now;
        try { now = active(); } catch (_) { return; }
        if (!current.row.isConnected || (now && !now.own) || lineKey(now, current.row) !== current.key) return;
        actions[0].click();
      }
      const observer = new MutationObserver(check);
      const timeout = setTimeout(stop, 800);
      document.addEventListener('pointerdown', stop, true);
      document.addEventListener('keydown', stop, true);
      observer.observe(document.body, { childList:true, subtree:true, attributes:true, attributeFilter:['class', 'style'] });
      control.click();
      check();
    }
    async function finish(current) {
      let info;
      try { info = active(); } catch (_) { return notice('Не удалось проверить активный диалог.'); }
      if (lineKey(info, current.row) !== current.key || busy.has(info?.id)) return;
      const scopes = [...document.querySelectorAll('.bx-imol-content-default-openlines__container')]
        .filter(el => el.getClientRects().length && !el.closest('[inert], [hidden], [aria-hidden=true]'));
      if (scopes.length > 1) return current.finish.click();
      if (!info?.own || !info.uid || !service() || !scopes[0]?.contains(current.finish)) {
        return nativeFinish(current, info);
      }
      busy.add(info.id);
      const slow = setTimeout(() => notice('Жду подтверждения закрытия от Битрикса…'), 1200);
      const delayed = setTimeout(() => notice('Ответ задерживается. Проверьте статус диалога в Битриксе.'), 7000);
      try {
        const Service = service();
        const observed = Service.prototype.finishChat === watched;
        await new Service().finishChat(info.id);
        if (!observed) record(info.uid, info.id, info.name);
      } catch (_) { notice('Битрикс не подтвердил закрытие. Проверьте диалог.'); }
      finally { clearTimeout(slow); clearTimeout(delayed); busy.delete(info.id); }
    }
    function sync() {
      const scope = document.querySelector('.bx-imol-content-default-openlines__container');
      const uid = operator();
      if (uid !== user || !scope) {
        menu.remove(); toggle.remove(); toast.remove(); user = uid;
      }
      if (!uid || !scope) return;
      observeFinish();
      const actions = scope.querySelector('.bx-imol-header-actions');
      if (actions) {
        if (actions.previousElementSibling !== toggle) actions.before(toggle);
      } else if (toggle.parentElement !== scope) scope.append(toggle);
    }
    return { sync, finish, active };
  }

  // Только штатное завершение текущей открытой линии. Заголовок Bitrix
  // пересоздаётся для каждого dialogId, даже если URL окна не меняется.
  function installLineClose() {
    const history = installLineHistory();
    const finishSelector = '[data-testid="openlines-header-finish-btn"], .bx-imol-header-actions [data-slot-id="finish"]';
    const sendSelector = '.bx-im-textarea-send-button';
    const buttons = new Map();
    let pending, timer;
    function reset() {
      if (!pending) return;
      clearTimeout(timer);
      const { button } = pending;
      pending = null;
      button.removeAttribute('data-confirm');
      button.title = 'Закрыть диалог в два нажатия';
      button.setAttribute('aria-label', button.title);
    }
    function target(row) {
      const area = row.closest('.bx-im-textarea__container');
      const send = area?.querySelector(sendSelector);
      if (!send || !send.getClientRects().length || send.closest('[inert], [aria-hidden=true]')) return;
      const scope = area.closest('.bx-imol-content-default-openlines__container') ||
        area.closest('.bx-imol-content-openlines, .bx-imol-content-openlines__container, .bx-im-content-chat__container, .bx-im-content-chat');
      if (!scope) return;
      const controls = [...scope.querySelectorAll(finishSelector)].filter(el =>
        el.getClientRects().length && !el.closest('[inert], [hidden], [aria-hidden=true]') && getComputedStyle(el).visibility === 'visible');
      if (controls.length !== 1 || controls[0].matches(':disabled, [aria-disabled=true], [aria-busy=true]')) return;
      let info;
      try { info = history.active(); } catch (_) { /* остаётся штатная кнопка */ }
      return { row, send, finish: controls[0], key: lineKey(info, row) };
    }
    function create(row, send) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 's1826-line-close';
      button.title = 'Закрыть диалог в два нажатия';
      button.setAttribute('aria-label', button.title);
      button.innerHTML = '<svg width="62%" height="62%" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/><path d="M4 12l5 5L20 6"/></svg><span role="status">Нажмите ещё раз</span>';
      for (const name of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick']) {
        button.addEventListener(name, e => e.stopPropagation());
      }
      button.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation();
          if (e.repeat) e.preventDefault();
        }
      });
      button.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        const current = target(row);
        const previous = pending;
        reset();
        if (!current || current.send !== send || !row.isConnected) return;
        if (previous?.button === button && previous.finish === current.finish &&
            previous.key === current.key && performance.now() < previous.until) {
          void history.finish(current);
          return;
        }
        pending = { button, ...current, until: performance.now() + 4000 };
        button.dataset.confirm = 'true';
        button.title = 'Нажмите ещё раз, чтобы закрыть диалог';
        button.setAttribute('aria-label', button.title);
        timer = setTimeout(reset, 4000);
      };
      send.append(button);
      return button;
    }
    document.addEventListener('pointerdown', e => {
      if (pending && !pending.button.contains(e.target)) reset();
    }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') reset(); }, true);
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', reset);
    return () => {
      try { history.sync(); } catch (_) { /* Bitrix ещё загружает мессенджер */ }
      for (const [row, button] of buttons) {
        const current = row.isConnected && target(row);
        if (pending?.button === button && (pending.finish !== current?.finish || pending.key !== current?.key)) reset();
        if (!current || button.parentElement !== current.send) {
          if (pending?.button === button) reset();
          buttons.delete(row);
          button.remove();
        }
      }
      for (const row of document.querySelectorAll(LINES_BUTTONS)) {
        if (buttons.has(row)) continue;
        const current = target(row);
        if (current && !current.send.querySelector('.s1826-line-close')) buttons.set(row, create(row, current.send));
      }
    };
  }

  let previewCache;
  // Приостановленная вкладка Битрикса может пропустить несколько сигналов.
  // Ждём только живое задание. Нулевой сигнал означает явное завершение.
  async function freshPassLease(job) {
    const active = await store.get('job', null);
    const lease = await store.get(`active:${job.id}`, 0);
    if (await store.get(`stop:${job.id}`, false) || active?.id !== job.id || !lease || !onGuestsPage()) {
      throw new Error('Оформление остановлено. Откройте сверку заново.');
    }
    return Date.now() - lease <= 30000;
  }

  async function waitForPassLease(job, notify) {
    if (await freshPassLease(job)) return false;
    const message = 'Жду связь с Битриксом. Вернитесь во вкладку Битрикса…';
    await notify(message);
    // В Safari в этот момент открыта именно вкладка Авангарда.
    const note = typeof document !== 'undefined' && document.body ? document.createElement('div') : null;
    if (note) {
      note.setAttribute('role', 'status');
      note.style.cssText = 'position:fixed;top:16px;left:16px;right:16px;z-index:2147483647;padding:16px;border-radius:12px;background:#173b69;color:white;font:16px system-ui';
      note.textContent = message;
      document.body.append(note);
    }
    try {
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        await sleep(500);
        if (await freshPassLease(job)) return true;
      }
    } finally { note?.remove(); }
    throw new Error('Нет связи с Битриксом. Откройте сверку заново.');
  }

  async function runDayPassJob(job, save, localStop = null) {
    // Пока API занят, статус может не меняться. Сигнал не заменяет результат
    // и никогда не продлевает право записи, которое выдаёт только Битрикс.
    let pulse;
    if (!localStop && job.confirmDelivery && job.action === 'create') {
      pulse = setInterval(() => store.set('pulse:' + job.id, Date.now()).catch(() => {}), 5000);
    }
    try { return await processDayPassJob(job, save, localStop); }
    finally { if (pulse) clearInterval(pulse); }
  }

  async function processDayPassJob(job, save, localStop) {
    let firstRead = true, latest = null;
    const loading = stage => save({ ...latest, done: false, stage, at: Date.now() });
    const list = async day => {
      const start = Date.parse(`${day}T00:00:00+03:00`);
      const key = accountId() + '/' + day;
      if (!job.verifyOnly && job.action === 'check' && previewCache?.key === key && Date.now() - previewCache.at < 10000) return previewCache.rows;
      const reportPage = firstRead ? (page, pages) => loading(page === 1
        ? 'Авангард · загружаю список посетителей…'
        : `Авангард · загружаю список посетителей, страница ${page} из ${pages}`) : (page, pages) => save({ ...latest, done: false, at: Date.now(),
          stage: (latest?.stage || 'Проверяю пропуска') + (page > 1 ? ' · страница ' + page + ' из ' + pages : '') });
      firstRead = false;
      const rows = await parkingPages('guests', { accountId: accountId(), dateStart: new Date(start).toISOString(), dateFinish: new Date(start + 86400000 - 1).toISOString(),
        search: '', mine: 'false', onlyCars: 'false', showArchived: 'false', sort: '' }, reportPage);
      if (job.action === 'check') {
        previewCache = { key, at: Date.now(), rows };
        setTimeout(() => { if (previewCache?.rows === rows) previewCache = null; }, 10000);
      }
      return rows;
    };
    const create = async (label, day) => {
      const { name, plate } = splitLabel(label);
      const start = Date.parse(`${day}T00:00:00+03:00`);
      const body = { accountId: accountId(), name, type: 'full', login: '', dateStart: new Date(start).toISOString(), dateFinish: new Date(start + 86400000 - 1000).toISOString() };
      if (plate) Object.assign(body, { carNumber: plate.number, carRegion: plate.region });
      previewCache = null;
      if (localStop) {
        if (localStop() || !onGuestsPage()) throw new Error('Оформление остановлено');
        return (await api('guests', { method: 'POST', body }))?.result;
      }
      if (!await freshPassLease(job)) {
        throw new Error('Оформление остановлено. Откройте сверку заново.');
      }
      // Отдельная метка переживает потерю промежуточного статуса и reload.
      // Она означает начало попытки, а не подтверждение от сервера.
      if (job.confirmDelivery) {
        await store.set('write:' + job.id, true);
        if (!await freshPassLease(job)) throw new Error('Потеряна связь с Битриксом. Проверьте список.');
      }
      const result = await api('guests', { method: 'POST', body });
      return result && result.result;
    };
    if (!Array.isArray(job.labels) || job.labels.length > 500) throw new Error('Некорректный список пропусков');
    if (!onGuestsPage()) throw new Error('Откройте посетителей нужного аккаунта Авангарда');
    const resumed = !localStop && job.action === 'create' ? () => waitForPassLease(job, loading) : undefined;
    const run = () => reconcileDayPasses({ labels: job.labels, day: job.from, create: job.action === 'create' }, { list, create, resumed, wait: sleep, stopped: localStop || (() => store.get(`stop:${job.id}`, false)) },
      (results, current = '') => job.action !== 'create' && results.length % 25 ? undefined : save(latest = { done: false, results, at: Date.now(), stage: `${current || 'Проверка завершена'}. Готово ${results.length} из ${job.labels.length}; оформлено ${results.filter(r => r.status === 'created').length}` }));
    if (job.verifyOnly) {
      if (job.action !== 'check') throw new Error('Повторная сверка доступна только для чтения');
      // После потери ответа запись может появиться в списке с задержкой.
      // Повторяем только GET в этой же вкладке, без новых окон и POST.
      let scan = await run();
      for (const delay of [800, 1600]) {
        if (!scan.results.some(row => row.status === 'missing')) break;
        await loading('Жду обновления списка посетителей…');
        await sleep(delay);
        scan = await run();
      }
      return scan;
    }
    if (job.action !== 'create' || !navigator.locks) return run();
    await loading('Проверяю, свободно ли оформление на эту дату…');
    return navigator.locks.request(`s1826-passes-${accountId()}-${job.from}`, { ifAvailable: true }, lock => {
      if (!lock) throw Object.assign(new Error('В другой вкладке Авангарда уже идёт оформление на эту дату. Проверьте её перед повтором.'), { busy: true });
      return run();
    });
  }

  function showWait(node, message) {
    node.classList.add('s26-waiting');
    const start = Date.now();
    const update = () => {
      const elapsed = Math.floor((Date.now() - start) / 1000);
      node.textContent = message + (elapsed >= 2 ? ` · ${elapsed} с` : '');
    };
    update();
    const timer = setInterval(update, 1000);
    return { stage(text) { message = text; update(); }, stop() { clearInterval(timer); node.classList.remove('s26-waiting'); } };
  }

  function protectWrite(dialog, active) {
    dialog.querySelector('.s-head button').disabled = active;
    dialog.oncancel = active ? event => event.preventDefault() : null;
  }

  const JOB_BEAT_MS = 5000;
  const readOnlyJob = job => (job.protocol === undefined || job.protocol === AV_PROTOCOL) &&
    ((job.kind === 'parking' && job.action === undefined) || (job.kind === 'daily-passes' && job.action === 'check'));

  function withDispatchLock(run) {
    if (!navigator.locks) return run();
    return navigator.locks.request('s1826-dispatch', { ifAvailable: true }, lock => {
      if (!lock) throw Object.assign(new Error('Дождитесь завершения задания в другой вкладке Битрикса.'), { busy: true });
      return run();
    });
  }

  async function reserveJob(job) {
    const current = await store.get('job', null);
    if (current && !(await store.get(`result:${current.id}`, {})).done) {
      const read = readOnlyJob(current);
      // Мы уже получили s1826-dispatch. Если прежнее чтение держало его
      // до конца, его вкладка ушла, даже когда finally не успел выполниться.
      const beat = await store.get(`active:${current.id}`, null);
      const released = read && (beat === 0 || (current.readLock === true && !!navigator.locks));
      const timeout = read ? 3 * JOB_BEAT_MS : 120000;
      const age = Math.max(0, Date.now() - Math.max(current.createdAt || 0, beat || 0));
      if (!released && age < timeout) {
        const seconds = Math.ceil((timeout - age) / 1000);
        const message = read
          ? `В Битриксе уже идёт расчёт или сверка. Если вы закрыли вкладку, повторите через ${seconds} с.`
          : `Результат предыдущего задания пока неизвестен. Если вы закрыли вкладку, повторите через ${seconds} с. Перед повторным оформлением проверьте пропуска.`;
        throw Object.assign(new Error(message), { busy: true });
      }
    }
    await store.set('job', job);
    if ((await store.get('job', null))?.id !== job.id) throw Object.assign(new Error('Не удалось передать задание в Авангард.'), { issue: 'storage' });
  }

  async function dispatchJob(payload, progress, dialog) {
    const trace = beginDiagnostic(dialog, payload.kind === 'parking' ? 'parking' : payload.action === 'create' ? 'create' : 'check');
    try { return await dispatchOnce(payload, progress, dialog); }
    catch (error) {
      if (!error.verify) throw error;
      // Повторная сверка меняет phase и acknowledged. Причину исходного сбоя
      // сохраняем отдельно, без текста ошибки, имён, номеров и ID задания.
      trace.recoveryReason = error.recoveryReason;
      trace.beforeVerifyMs = Date.now() - trace.started;
      trace.writeAttempted = error.writeAttempted ?? null;
      trace.requested = payload.labels.length;
      progress('Связь прервалась. Только сверяю список, повторной отправки не будет…');
      let scan;
      try {
        scan = await dispatchOnce({ ...payload, action: 'check', verifyOnly: true },
          text => progress('Повторная сверка без отправки · ' + text), dialog);
      } catch {
        throw Object.assign(new Error('Проверьте пропуска в Авангарде перед повтором. Часть могла сохраниться.'), { issue: 'verification_failed' });
      }
      const created = new Set(error.verify.filter(r => r.status === 'created').map(r => r.label));
      const results = scan.results.map(row => {
        if (row.status !== 'existing') return { ...row, status: 'error', error: 'пока не подтверждён, проверьте в Авангарде' };
        return created.has(row.label) ? { ...row, status: 'created' } : row;
      });
      trace.confirmed = results.filter(r => r.status !== 'error').length;
      return { results, verified: true };
    }
  }

  async function dispatchOnce(payload, progress, dialog) {
    const started = Date.now();
    const trace = diagnostics.get(dialog);
    trace.phase = payload.verifyOnly ? 'verify' : 'connect';
    const job = { ...payload, confirmDelivery: true, protocol: AV_PROTOCOL, id: payload.kind + '-' + started.toString(36) + Math.random().toString(36).slice(2, 7), createdAt: started, target: 'existing' };
    const foreground = safari && (job.action === 'create' || job.verifyOnly);
    if (foreground) { job.target = 'new'; job.requireMarker = true; }
    const alive = foreground ? null : await store.get('av-alive', null);
    const recent = alive && started - alive.t < TAB_ALIVE_MS;
    const fallback = recent ? 4500 : 1600;
    trace.tab = foreground ? 'temporary' : 'existing';
    trace.acknowledged = false;
    if (recent) {
      trace.peerVersion = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(alive.version) ? String(alive.version) : null;
      trace.peerProtocol = Number.isSafeInteger(alive.protocol) ? alive.protocol : null;
      // 1.16.3 игнорирует target=new с requireMarker. Старую вкладку не трогаем.
      if (alive.version === '1.16.3' && alive.protocol === undefined && job.kind === 'daily-passes') {
        job.target = 'new';
        job.requireMarker = true;
        trace.tab = 'temporary';
      } else if (!compatiblePeer(alive)) {
        throw Object.assign(new Error('Обновите страницу «Посетители» в Авангарде и повторите попытку.'), { issue: 'incompatible' });
      }
    }
    progress(job.target === 'new' ? 'Открываю Авангард…' : 'Подключаюсь к Авангарду…');
    trace.phase = 'reserve';
    const run = () => waitForJob(job, progress, dialog, trace, fallback);
    // У чтения владельцем служит вкладка Битрикса, даже если «Посетители»
    // ещё не открыты. Для оформления оставляем прежнюю защиту после закрытия.
    if (navigator.locks && readOnlyJob(job)) {
      job.readLock = true;
      return withDispatchLock(async () => {
        await reserveJob(job);
        return run();
      });
    }
    await withDispatchLock(() => reserveJob(job));
    return run();
  }

  function showAvanguardHint(dialog, tab) {
    const status = dialog.querySelector('.summary, [role="status"]');
    if (!status || tab?.closed) return;
    const hint = document.createElement('div');
    hint.className = 's1826-av-hint';
    hint.style.cssText = 'display:grid;gap:9px;margin:10px 0;padding:12px;border-radius:12px;background:#e9f2ff;color:#173b69;font:500 14px/1.4 system-ui';
    const note = document.createElement('div');
    note.setAttribute('role', 'note');
    const manual = 'Выберите вкладку Авангарда «Посетители» вручную. Задание продолжится автоматически.';
    note.textContent = manual;
    hint.append(note);
    if (typeof tab?.focus === 'function') {
      note.textContent = 'Ответ задерживается. Перейдите в Авангард, чтобы вкладка снова стала активной.';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Перейти в Авангард';
      button.style.cssText = 'padding:10px 14px;border:0;border-radius:9px;background:#1966db;color:white;font:600 14px/1.3 system-ui;cursor:pointer';
      button.onclick = () => {
        // Только существующее окно. Не открываем повторно URL задания.
        if (tab.closed) { hint.remove(); return; }
        try { tab.focus(); } catch { /* Safari может запретить переключение */ }
        if (!document.hidden) note.textContent = 'Если вкладка не открылась, выберите «Посетители» в Авангарде вручную.';
      };
      hint.append(button);
    }
    status.after(hint);
    return hint;
  }

  async function waitForJob(job, progress, dialog, trace, fallback) {
    const started = job.createdAt;
    const key = `result:${job.id}`;
    const lease = `active:${job.id}`;
    const existingOnly = safari && job.kind === 'parking';
    const direct = job.target === 'new';
    trace.phase = 'waiting';
    const stop = job.action === 'create' ? document.createElement('button') : null;
    if (stop) {
      stop.type = 'button'; stop.className = 's-textbtn'; stop.textContent = 'Остановить после текущего';
      stop.onclick = async () => {
        stop.disabled = true; stop.textContent = 'Останавливаю…';
        try { await store.set(`stop:${job.id}`, true); }
        catch { stop.disabled = false; stop.textContent = 'Не удалось остановить. Повторить'; }
      };
      const footer = dialog.querySelector('.s-footer, .footer');
      if (dialog.tagName !== 'DIALOG') stop.className = 'main';
      if (dialog.tagName === 'DIALOG') footer.prepend(stop); else footer.before(stop);
    }
    let manualLink, avHint;
    let resumeGrace = false;
    let closedAt = 0, lastUpdate = 0, lastChange = started, lastStage = '', opened = false, tab, finished = false, beat = 0, warned = false;
    try {
      if (direct) {
        beat = Date.now();
        await store.set(lease, beat);
        const url = `${DEFAULT_GUESTS_URL}#s1826-job=${job.id}`;
        tab = await openBackgroundTab(url, safari);
        opened = true;
      }
      while (Date.now() - started < 20 * 60000) {
        if (dialog.tagName === 'DIALOG' ? !dialog.open : !dialog.isConnected) throw new Error('Сверка закрыта');
        const result = await store.get(key, {});
        if (result.stage || result.done) {
          trace.acknowledged = true;
          trace.phase = job.verifyOnly ? 'verify' : 'processing';
        }
        if (result.done) {
          finished = true;
          if (result.error) {
            const disconnected = ['connection', 'server'].includes(result.issue) ||
              /Автообновление не помогло|Авангард не отвечает/i.test(result.error);
            let message = result.error;
            if (disconnected) {
              message = 'Авангард не отвечает. Откройте «Посетители» и проверьте соединение.';
              if (job.action === 'create') message = result.writeAttempted === false
                ? 'Авангард не отвечает.\nОформление не началось. Попробуйте ещё раз.'
                : 'Авангард не отвечает.\nПеред повтором проверьте список «Посетители».';
            }
            progress(message, result);
            const error = new Error(message);
            error.busy = result.busy === true;
            error.input = result.error === 'Эта дата ещё не наступила';
            error.issue = ['login', 'server', 'connection'].includes(result.issue) ? result.issue : 'worker_failed';
            if (job.action === 'create' && (result.verify || ((disconnected || result.issue === 'login') && result.writeAttempted))) {
              error.verify = Array.isArray(result.results) ? result.results : [];
              error.recoveryReason = error.issue === 'worker_failed' ? 'reload' : error.issue;
              error.writeAttempted = result.writeAttempted === true ? true : null;
            }
            throw error;
          }
          return result;
        }
        const now = Date.now();
        if (result.stage && (result.stage !== lastStage || result.at > lastUpdate)) {
          manualLink?.remove(); avHint?.remove();
          lastUpdate = result.at || 0;
          lastStage = result.stage; lastChange = now; warned = false; progress(lastStage, result);
        }
        if (!warned && (!existingOnly || lastStage) && now - lastChange > 6500) {
          warned = true;
          progress('Жду ответ Авангарда…', result);
          if (!manualLink?.isConnected) avHint = showAvanguardHint(dialog, tab);
        }
        // Safari может закрыть окно раньше, чем менеджер передаст последний ответ.
        if (tab?.closed && !closedAt) closedAt = now;
        // Если таймеры самого Битрикса были заморожены, не останавливаем
        // активную вкладку сразу при пробуждении. Сначала возобновляем сигнал.
        if (!closedAt && !resumeGrace &&
            lastStage && now - lastChange > 30000 && now - beat > 2 * JOB_BEAT_MS) {
          resumeGrace = true;
          lastChange = now - 20000; // даём ещё 10 с на ответ, только один раз
          progress('Возобновляю связь с Авангардом…', result);
        }
        let idleLimit = lastStage ? 30000 : opened && !existingOnly ? 45000 : 20000;
        if (!closedAt && lastStage && job.action === 'create' && now - lastChange > idleLimit) {
          const pulse = await store.get('pulse:' + job.id, 0);
          if (pulse >= started && now >= pulse && now - pulse < 12000) idleLimit = 60000;
        }
        if ((closedAt && now - closedAt > 1500) || now - lastChange > idleLimit) {
          if (job.action === 'create' && (lastStage || (await store.get('job', null))?.taken)) {
            await store.set(`stop:${job.id}`, true);
            throw Object.assign(new Error('Авангард перестал отвечать'), {
              verify: Array.isArray(result.results) ? result.results : [],
              recoveryReason: closedAt ? 'tab_closed' : 'response_timeout',
              writeAttempted: (Array.isArray(result.results) && result.results.some(r => r.status === 'created')) || await store.get('write:' + job.id, false) ? true : null
            });
          }
          throw Object.assign(new Error(lastStage
            ? 'Связь прервалась. Проверьте вход в Авангард.'
            : 'Авангард не подтвердил запуск. Откройте «Посетителей», проверьте вход и снова запустите сверку.'),
          { issue: lastStage ? 'response_timeout' : 'start_timeout' });
        }
        if (now - beat >= JOB_BEAT_MS) { await store.set(lease, now); beat = now; }
        if (existingOnly && !opened && !lastStage && now - started > 2000) {
          opened = true;
          progress('Откройте «Посетители» в Авангарде. Расчёт продолжится сам.');
          const link = document.createElement('a');
          link.href = DEFAULT_GUESTS_URL;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.className = 's-textbtn';
          link.textContent = 'Открыть Авангард';
          dialog.querySelector('.s-footer').prepend(link);
          manualLink = link;
        }
        if (!existingOnly && !opened && now - started > fallback) {
          const pending = await store.get('job', null);
          if (pending?.id !== job.id) throw new Error('Задание изменилось. Повторите сверку.');
          if (!pending.taken) {
            trace.tab = 'temporary';
            progress('Открываю Авангард…');
            await store.set('job', { ...job, target: 'new', requireMarker: true, createdAt: now });
            tab = await openBackgroundTab(`${DEFAULT_GUESTS_URL}#s1826-job=${job.id}`);
          }
          opened = true;
        }
        await sleep(350);
      }
      throw new Error('Время ожидания истекло. Проверьте список перед повтором.');
    } finally {
      manualLink?.remove(); avHint?.remove();
      stop?.remove();
      try {
        await store.set(lease, 0);
        if (!finished && !(await store.get(key, {})).done)
          await store.set(key, { done: true, error: 'Сверка остановлена' });
      } catch { /* Не маскируем исходную ошибку и не оставляем временное окно. */ }
      try { if (typeof tab?.close === 'function') Promise.resolve(tab.close()).catch(() => {}); }
      catch { /* Временная вкладка также закрывается сама после сохранения результата. */ }
    }
  }

  function passCount(n) {
    const last = n % 10;
    const word = n % 100 >= 11 && n % 100 <= 14 ? 'пропусков'
      : last === 1 ? 'пропуск' : last >= 2 && last <= 4 ? 'пропуска' : 'пропусков';
    return n + ' ' + word;
  }

  function verificationWarning(confirmed, day) {
    return (confirmed ? 'Часть пропусков не подтверждена.' : 'Ни один пропуск из списка не подтверждён.') +
      ' Повторно не отправляли. Проверьте «Посетителей» за ' + humanDate(day) + ' перед повтором.';
  }

  let dailyPassBusy = false;
  async function requestDailyPasses(request) {
    if (dailyPassBusy) {
      const active = document.getElementById('s1826-daily-passes');
      if (active && !active.open) active.showModal();
      return;
    }
    dailyPassBusy = true;
    const dialog = document.createElement('dialog'); dialog.id = 's1826-daily-passes'; shield(dialog);
    const make = (tag, cls, text) => { const el = document.createElement(tag); el.className = cls; if (text != null) el.textContent = text; return el; };
    const head = make('div', 's-head'); head.append(make('strong', '', 'Сверить пропуска'));
    const close = make('button', 's-textbtn', 'Закрыть'); close.type = 'button'; close.onclick = () => dialog.close(); head.append(close);
    const body = make('div', 's-body'); body.append(make('div', 's-title', `Павелецкая · ${humanDate(request.day)}`));
    const status = make('div', 'daily-status'); status.setAttribute('role', 'status');
    const list = make('div', 'daily-pass-list');
    const meter = make('progress', ''); meter.style.width = '100%'; meter.hidden = true;
    const issues = make('section', 'daily-review');
    const ready = make('details', 'daily-ready');
    const selection = make('div', 'daily-selection');
    const create = make('button', 's-textbtn', 'Оформить недостающие'); create.type = 'button'; create.disabled = true;
    const footer = make('div', 's-footer eq-actions'); footer.append(create);
    body.append(status, meter, issues, selection, list, ready); dialog.append(head, body);
    dialog.dataset.skin = document.getElementById('studio1826-widget-v3')?.dataset.skin || 'light';
    document.body.append(dialog); dialog.showModal();
    beginDiagnostic(dialog, 'bookings');
    let busy = true;
    dialog.addEventListener('close', () => { if (!busy) { dialog.remove(); dailyPassBusy = false; } });
    let wait = showWait(status, 'Читаю брони. Пропуска пока не оформляются…');
    const lines = new Map();
    const progress = (text, result) => {
      wait.stage(text);
      if (Array.isArray(result?.results)) {
        meter.value = result.results.length;
        for (const row of result.results) {
          const line = lines.get(row.label);
          if (!line) continue;
          const text = line.querySelector('span');
          if (text) text.textContent = `${row.label} — ${row.status === 'created' ? '✓ оформлен' : row.status === 'existing' ? '✓ уже оформлен' : row.status === 'error' ? row.error : 'нужен пропуск'}`;
        }
      }
    };
    try {
      const start = Date.parse(`${request.day}T00:00:00+03:00`);
      const deals = [];
      for (let offset = 0; offset < 1000; offset += 50) {
        if (!dialog.open) return;
        const page = await bitrixRest('crm.deal.list', { filter: { UF_CRM_1726582733243: '111', '>=UF_CRM_DATETIME_START': new Date(start).toISOString(), '<UF_CRM_DATETIME_START': new Date(start + 86400000).toISOString() },
          select: ['ID', 'TITLE', 'COMMENTS', 'CONTACT_ID', 'STAGE_ID', 'STAGE_SEMANTIC_ID', 'UF_CRM_1726582733243'], order: { ID: 'ASC' }, start: offset });
        if (!Array.isArray(page)) throw new Error('Не получен полный список бронирований');
        deals.push(...page); if (page.length < 50) break;
        if (offset >= 950) throw new Error('Слишком много броней для одной сверки');
      }
      const contacts = [];
      const ids = [...new Set(deals.filter(d => d.STAGE_SEMANTIC_ID !== 'F').map(d => d.CONTACT_ID).filter(id => Number(id) > 0))];
      for (let i = 0; i < ids.length; i += 2) {
        if (!dialog.open) return;
        wait.stage(`Проверяю контакты · ${i} из ${ids.length}`);
        contacts.push(...await Promise.all(ids.slice(i, i + 2).map(id => bitrixRest('crm.contact.get', { id }))));
      }
      const candidates = buildDayPassCandidates(deals, contacts);
      if (candidates.issues.length) {
        issues.append(make('strong', '', 'Проверьте вручную · ' + candidates.issues.length));
        for (const { id, message } of candidates.issues) {
          const row = make('div', 'daily-issue');
          const link = make('a', '', 'Бронь №' + id + ' ↗');
          link.href = '/crm/deal/details/' + encodeURIComponent(id) + '/';
          link.target = '_blank'; link.rel = 'noopener';
          row.append(link, make('div', '', message));
          issues.append(row);
        }
        issues.append(make('div', 'daily-note', 'Эти записи пропущены. После исправлений запустите сверку ещё раз.'));
      }
      if (!candidates.entries.length) {
        status.textContent = deals.length ? 'Нет полных данных для сверки' : 'На этот день нет броней';
        return;
      }
      if (!dialog.open) return;
      wait.stage('Подключаюсь к Авангарду для проверки…');
      const scan = await dispatchJob({ kind: 'daily-passes', from: request.day, labels: candidates.entries.map(e => e.label), action: 'check' }, progress, dialog);
      const missing = scan.results.filter(r => r.status === 'missing');
      const existing = scan.results.filter(r => r.status === 'existing').length;
      if (existing) {
        ready.append(make('summary', '', 'Уже оформлено · ' + passCount(existing)));
        const names = make('div', 'daily-pass-list');
        for (const row of scan.results) {
          if (row.status === 'existing') names.append(make('div', 'daily-pass-line', row.label));
        }
        ready.append(names);
      }
      if (existing) ready.append(make('div', 'daily-note', 'Броней в расписании: ' + deals.length +
        (candidates.duplicates ? '. Повторы учтены один раз.' : '')));
      if (!missing.length) {
        status.textContent = candidates.issues.length ? 'Осталось уточнить данные' : 'Все пропуска оформлены';
        issues.before(ready);
        if (!candidates.issues.length) status.classList.add('daily-success');
        return;
      }
      status.textContent = 'Нужно оформить ' + passCount(missing.length);
      selection.textContent = 'Выберите, кому оформить пропуск' + (safari ? '. Откроется вкладка Авангарда.' : '');
      for (const result of missing) {
        const label = make('label', 'daily-pass-line');
        lines.set(result.label, label);
        const check = document.createElement('input');
        check.type = 'checkbox'; check.checked = true; check.value = result.label;
        label.append(check, make('span', '', result.label));
        list.append(label);
      }
      dialog.append(footer);
      create.textContent = 'Оформить ' + passCount(missing.length); create.disabled = false;
      list.onchange = () => {
        const count = list.querySelectorAll('input:checked').length;
        create.disabled = busy || !count;
        create.textContent = count ? 'Оформить ' + passCount(count) : 'Выберите пропуска';
      };
      create.onclick = async () => {
        if (busy) return;
        const labels = [...list.querySelectorAll('input:checked')].map(input => input.value);
        if (!labels.length) { status.textContent = 'Отметьте пропуска для оформления'; return; }
        busy = true; create.disabled = true;
        try {
          protectWrite(dialog, true);
          for (const input of list.querySelectorAll('input')) input.disabled = true;
          meter.max = labels.length; meter.value = 0; meter.hidden = false;
          create.remove(); selection.remove();
          wait = showWait(status, `Оформляю выбранные пропуска (${labels.length}). Жду Авангард…`);
          const out = await dispatchJob({ kind: 'daily-passes', from: request.day, labels, action: 'create' }, progress, dialog);
          meter.value = out.results.length;
          const added = out.results.filter(r => r.status === 'created').length;
          const skipped = out.results.filter(r => r.status === 'existing').length;
          const failed = out.results.filter(r => r.status === 'error');
          const pending = labels.length - out.results.length;
          const summary = [
            out.stopped && 'Остановлено по вашему запросу',
            out.verified ? (failed.length ? verificationWarning(added + skipped, request.day) : 'Повторная сверка без отправки') : added && 'Оформлено: ' + added,
            out.verified ? 'Подтверждено: ' + (added + skipped) : skipped && 'Уже были: ' + skipped,
            failed.length && 'Без подтверждения: ' + failed.length,
            pending && 'Не обработано: ' + pending,
            missing.length > labels.length && 'Не выбрано: ' + (missing.length - labels.length)
          ];
          status.textContent = summary.filter(Boolean).join(' · ');
          list.replaceChildren(...out.results.map(r => make('div', 'daily-pass-line', `${r.label} — ${r.status === 'created' ? 'оформлен' : r.status === 'existing' ? 'уже был' : r.error}`)));
          if (failed.length) offerDiagnostic(dialog, 'unconfirmed');
        } catch (e) {
          status.textContent = e.message;
          if (!e.busy) offerDiagnostic(dialog, e.issue || 'create_failed');
        }
        finally { footer.remove(); meter.hidden = true; wait.stop(); protectWrite(dialog, false); busy = false; if (!dialog.open) { dialog.remove(); dailyPassBusy = false; } }
      };
    } catch (e) {
      status.textContent = e.message;
      create.remove();
      if (dialog.open && !e.busy) offerDiagnostic(dialog, e.issue || 'check_failed');
    }
    finally { wait.stop(); busy = false; if (!dialog.open) { dialog.remove(); dailyPassBusy = false; } }
  }

  function checkedPageCount(data, page, previous) {
    if (!Array.isArray(data?.result) || data.error) throw new Error('Не удалось получить полный список из Авангарда');
    const total = data.paginator?.totalPages;
    if (total === undefined && page === 1) return 1;
    const count = typeof total === 'number' ? total : typeof total === 'string' && /^\d+$/.test(total) ? Number(total) : NaN;
    if (count === 0 && !data.result.length && page === 1) return 1;
    if (!Number.isSafeInteger(count) || count < page || (page > 1 && count !== previous))
      throw new Error('Число страниц Авангарда изменилось или некорректно. Повторите сверку.');
    return count;
  }

  async function parkingPages(path, params, reportPage = null) {
    const rows = [];
    for (let page = 1, pages = 1; page <= pages; page++) {
      if (page > 100) throw new Error('Слишком много страниц: расчёт остановлен, чтобы не выдать неполный итог');
      if (reportPage) await reportPage(page, pages);
      const data = await api(`${path}?${new URLSearchParams({ ...params, pageIndex: String(page), pageSize: '500' })}`);
      pages = checkedPageCount(data, page, pages);
      rows.push(...data.result);
    }
    return rows;
  }

  async function calculateParking(job) {
    const start = Date.parse(`${job.from}T00:00:00+03:00`);
    const end = start + 86400000 - 1;
    const until = Math.min(end + 1, Date.now());
    if (until <= start) throw new Error('Эта дата ещё не наступила');
    const period = { dateStart: new Date(start).toISOString(), dateFinish: new Date(end).toISOString() };
    const stage = text => avReloading ? undefined : store.set(`result:${job.id}`, { done: false, stage: text });
    await stage('Читаю журнал въездов и выездов…');
    const logs = await parkingPages('log/access', { subjectAccountId: accountId(), entityType: 'guest',
      start: new Date(start - 86400000).toISOString(), finish: period.dateFinish },
      (page, pages) => stage('Читаю журнал въездов и выездов · ' + page + ' из ' + pages));
    const rows = [];
    // Не больше трёх параллельных поисков, порядок строк сохраняется.
    for (let offset = 0; offset < job.numbers.length; offset += 3) {
      const group = job.numbers.slice(offset, offset + 3);
      await stage(`Проверяю ${group.map(n => job.plates?.[n] || n).join(', ')} · ${offset + group.length} из ${job.numbers.length}`);
      const batch = await Promise.all(group.map(async number => {
        const expected = job.plates?.[number];
        const guests = await parkingPages('guests', { accountId: accountId(), ...period, search: number,
          mine: 'false', onlyCars: 'true', showArchived: 'true', sort: '' });
        const matches = guests.filter(g => passCarDigits(g.carNumber, g.carRegion) === number && (!expected || parkingPlate(g) === expected));
        const plates = new Set(matches.map(parkingPlate));
        if (!matches.length) { return { number: expected || number, error: 'номер не найден' }; }
        if (plates.size > 1) { return { number: [...plates].join(', '), error: 'несколько машин с одинаковыми цифрами — уточните номер' }; }
        const ids = new Set(matches.map(g => String(g.id)));
        const events = logs.filter(e => ids.has(String(e.entity && e.entity.id)));
        const time = parkedTime(events, start, until);
        if (!time.seen) { return { number: [...plates][0], error: 'нет въездов/выездов для расчёта' }; }
        return { number: [...plates][0], ...time };
      }));
      rows.push(...batch);
    }
    const snapshot = { until: Math.min(until, end), calculatedAt: Date.now() };
    return { text: parkingReport(rows, job.from, snapshot), rows, day: job.from, ...snapshot };
  }

  const PARKING_BOARD_CSS = `
    dialog#s1826-parking-board {
      position: fixed; inset: 0; margin: auto; transform: none; padding: 0;
      width: min(590px, calc(100vw - 32px)); max-width: none; max-height: calc(100dvh - 40px);
      overflow: auto; border-radius: 10px; border: 1px solid #444;
      background: #202020; color: #fff; box-shadow: 0 5px 24px #0004;
      font: 13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
    }
    dialog#s1826-parking-board::backdrop { background: #0005; backdrop-filter: blur(3px); }
    dialog#s1826-parking-board * { box-sizing: border-box; }
    dialog#s1826-parking-board .s-head { display:flex; align-items:center; justify-content:space-between; padding:11px 12px; border-bottom:1px solid #444; background:#303030; font-weight:700; cursor:default; }
    dialog#s1826-parking-board .s-body { padding:14px 15px 15px; }
    dialog#s1826-parking-board .s-footer { display:flex; padding:11px 15px; border-top:1px solid #444; }
    dialog#s1826-parking-board .s-textbtn { border:0; border-radius:6px; padding:7px 10px; background:#ffffff14; color:inherit; font:inherit; cursor:pointer; }
    dialog#s1826-parking-board .s-textbtn:disabled { opacity:.45; cursor:wait; }
    dialog#s1826-parking-board .s-title { margin:16px 0 9px; color:#aaa; font-size:10px; font-weight:750; letter-spacing:.08em; text-transform:uppercase; }
    dialog#s1826-parking-board .s-title:first-child { margin-top:0; }
    dialog#s1826-parking-board .s-muted { margin-top:5px; color:#999; font-size:11px; line-height:1.5; }
    dialog#s1826-parking-board .s-payout { font-size:25px; font-weight:750; font-variant-numeric:tabular-nums; }
    dialog#s1826-parking-board[data-skin="light"] { background:#fff; color:#333; border-color:transparent; box-shadow:0 10px 32px #1f2d3d2e,0 0 0 1px #0000000d; }
    dialog#s1826-parking-board[data-skin="light"] .s-head,
    dialog#s1826-parking-board[data-skin="light"] .s-footer { background:#fff; border-color:#f0f2f5; }
    dialog#s1826-parking-board[data-skin="light"] .s-textbtn { background:#eef1f4; color:#2b2f36; }
    dialog#s1826-parking-board[data-skin="light"] .s-title,
    dialog#s1826-parking-board[data-skin="light"] .s-muted { color:#828b95; }
    dialog#s1826-parking-board .parking-table { width:100%; border-collapse:collapse; margin-top:16px; font:inherit; color:inherit; }
    dialog#s1826-parking-board th { text-align:left; color:#999; font-size:10px; text-transform:uppercase; letter-spacing:.06em; padding:0 6px 8px; }
    dialog#s1826-parking-board td { padding:12px 6px; border-top:1px solid #ffffff14; vertical-align:top; }
    dialog#s1826-parking-board[data-skin="light"] td { border-color:#eef1f4; }
    dialog#s1826-parking-board .parking-plate { font-weight:700; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
    dialog#s1826-parking-board .parking-price { text-align:right; white-space:nowrap; font-weight:700; }
    dialog#s1826-parking-board .parking-price .s-muted { font-weight:400; }
    dialog#s1826-parking-board th:last-child { text-align:right; }
    dialog#s1826-parking-board .parking-copy-text { width:100%; height:170px; margin-top:12px; padding:10px; background:transparent; color:inherit; border:1px solid #8886; border-radius:6px; font:inherit; }
    dialog#s1826-parking-board .parking-copy-text[hidden] { display:none; }
    dialog#s1826-parking-board .parking-reconcile { margin-top:18px; border-top:1px solid #8883; padding-top:4px; }
    dialog#s1826-parking-board .parking-deal-select { width:100%; min-width:0; padding:8px; border:1px solid #8885; border-radius:6px; background:transparent; color:inherit; font:inherit; }
    dialog#s1826-parking-board .parking-deal-select option { background:#fff; color:#333; }
    dialog#s1826-parking-board .parking-reconcile .eq-actions { display:flex; flex-wrap:wrap; gap:6px; margin-top:10px; }
    dialog#s1826-parking-board .parking-reconcile a { display:block; }
    dialog#s1826-parking-board .parking-reconcile a[hidden] { display:none; }
    #s1826-daily-passes .daily-status { font-size:19px; font-weight:700; line-height:1.32; }
    #s1826-daily-passes .daily-success { color:#229766; }
    #s1826-daily-passes .daily-review { margin:14px 0; padding:12px 14px; border-radius:9px; background:#fff5df; color:#653905; border:1px solid #f0d39a; }
    #s1826-daily-passes[data-skin="dark"] .daily-review { background:#392e20; color:#ffe0a6; border-color:#806139; }
    #s1826-daily-passes .daily-review strong { font-size:15px; }
    #s1826-daily-passes .daily-issue { padding:9px 0; margin-top:6px; border-top:1px solid #b78a453d; overflow-wrap:anywhere; }
    #s1826-daily-passes .daily-issue a { color:inherit; font-weight:700; text-decoration:underline; text-underline-offset:2px; }
    #s1826-daily-passes .daily-note { margin-top:10px; font-size:12px; opacity:.85; }
    #s1826-daily-passes .daily-selection { margin-top:16px; font-weight:600; }
    #s1826-daily-passes .daily-ready { margin-top:14px; padding:10px 12px; background:#38ae8118; border-radius:8px; }
    #s1826-daily-passes .daily-ready summary { cursor:pointer; font-weight:650; }
    #s1826-daily-passes .daily-pass-list { max-height:32vh; overflow:auto; margin:6px 0; }
    #s1826-daily-passes .s-body :is(.daily-pass-list,.daily-ready,.daily-selection,.daily-review):empty { display:none; }
    dialog#s1826-daily-passes .s-footer .s-textbtn { background:#1966db; color:white; font-weight:600; padding:10px 16px; }
    dialog#s1826-daily-passes .s-footer .s-textbtn:disabled { cursor:default; }
    #s1826-daily-passes .daily-pass-line { display:flex; gap:8px; align-items:flex-start; padding:6px 0; border-bottom:1px solid #8882; }
    #s1826-daily-passes .daily-pass-line input[type=checkbox] { position:static; inset:auto; width:16px; height:16px; opacity:1; flex:none; margin:3px 0 0; cursor:pointer; }
    dialog#s1826-parking-board .parking-legacy { white-space:pre-wrap; margin-top:16px; }
  `;

  async function attachParkingReconciliation({ dialog, request, report, output, make }) {
    const section = make('section', 'parking-reconcile');
    section.setAttribute('aria-label', 'Сверка с товарами');
    const title = make('div', 's-title', 'Сверка с товарами бронирования');
    const select = make('select', 'parking-deal-select'); select.setAttribute('aria-label', 'Бронирование для сверки');
    const placeholder = make('option', '', 'Выберите бронирование…'); placeholder.value = ''; select.append(placeholder);
    const summary = make('div', 's-muted', 'Ищу бронирование…'); summary.setAttribute('role', 'status');
    const actions = make('div', 'eq-actions');
    const refresh = make('button', 's-textbtn', 'Обновить сверку'); refresh.type = 'button'; refresh.disabled = true;
    const sync = make('button', 's-textbtn', 'Добавить недостающие часы'); sync.type = 'button'; sync.disabled = true;
    const link = make('a', 's-muted', 'Открыть бронь'); link.target = '_blank'; link.rel = 'noopener'; link.hidden = true;
    actions.append(refresh, sync); section.append(title, select, summary, link, actions);
    dialog.querySelector('.parking-results').append(section);
    beginDiagnostic(section, 'booking_lookup');
    const lookup = showWait(summary, 'Ищу бронирование…');
    let products = null, selectedId = '', loading = false, writeUncertain = false;
    const render = (rows, message = '') => {
      const plan = parkingReconciliation(rows, report);
      const amountMismatch = Math.abs(plan.bookedAmount - plan.bookedHours * 150) > .01;
      const text = `В товарах: ${plan.bookedHours} ч · ${plan.bookedAmount} ₽. По Авангарду: ${plan.requiredHours} ч · ${plan.requiredAmount} ₽. ` +
        (!plan.complete ? 'Данные по машинам неполные — добавление недоступно.' : amountMismatch ? 'Цена в товарах отличается от 150 ₽/ч. Проверьте сумму вручную.' : plan.deltaHours ? `Нужно добавить: ${plan.deltaHours} ч · ${plan.deltaAmount} ₽.` : plan.excessHours ? `Уже добавлено больше на ${plan.excessHours} ч. Проверьте вручную.` : 'Парковка в товарах совпадает с расчётом.');
      summary.textContent = message ? message + ' ' + text : text;
      sync.textContent = !plan.complete || amountMismatch ? 'Нужна проверка' : plan.deltaHours ? `Добавить ${plan.deltaHours} ч · ${plan.deltaAmount} ₽` : plan.excessHours ? 'Добавление не требуется' : 'Парковка синхронизирована';
      sync.disabled = amountMismatch || !plan.complete || !plan.deltaHours || loading || writeUncertain;
      output.value = report.text;
    };
    const read = async () => {
      const id = select.value;
      if (loading || !id) return;
      beginDiagnostic(section, 'products_read');
      const wait = showWait(summary, `Читаю товары брони №${id}…`);
      loading = true; sync.disabled = true; refresh.disabled = true; select.disabled = true;
      try {
        const deal = await bitrixRest('crm.deal.get', { id });
        if (!parkingDealMatches(deal, request)) throw new Error('Бронь не соответствует дате или номерам парковки');
        products = await bitrixRest('crm.deal.productrows.get', { id }); selectedId = id;
        link.href = `/crm/deal/details/${id}/`; link.hidden = false;
        render(products);
      } catch (e) {
        products = null; selectedId = '';
        summary.textContent = e.issue ? 'Не удалось получить товары брони.' : e.message;
        offerDiagnostic(section, e.issue || 'lookup_failed');
      }
      finally { wait.stop(); loading = false; refresh.disabled = false; select.disabled = false; if (products) render(products); }
    };
    refresh.onclick = read;
    select.onchange = () => { products = null; selectedId = ''; sync.disabled = true; link.hidden = true; output.value = report.text; if (select.value) read(); };
    sync.onclick = async () => {
      if (loading || !products || !selectedId || writeUncertain) return;
      loading = true; sync.disabled = true; refresh.disabled = true; select.disabled = true;
      const id = selectedId;
      if (!window.confirm(`Бронь №${id} · ${humanDate(request.day)}\n${select.selectedOptions[0].textContent}\n${sync.textContent} в товары?`)) {
        loading = false; sync.disabled = false; refresh.disabled = false; select.disabled = false; return;
      }
      protectWrite(dialog, true);
      const trace = beginDiagnostic(section, 'products_write');
      const wait = showWait(summary, `Проверяю товары и добавляю часы в бронь №${id}…`);
      try {
        const execute = () => addMissingParking(bitrixRest, id, request, report, products, trace);
        const result = navigator.locks ? await navigator.locks.request(`s1826-parking-${id}`, execute) : await execute();
        products = result.products; loading = false;
        render(products, result.added ? `Добавлено ${result.added} ч · ${result.added * 150} ₽.` : 'Недостающих часов нет.');
      } catch (e) {
        writeUncertain = !!trace.writeAttempted;
        products = null; sync.disabled = true;
        trace.reason = e.reason;
        const stage = { deal: 'проверить бронь', products: 'прочитать товары', catalog: 'проверить каталог', catalog_alt: 'проверить каталог',
          add: 'подтвердить добавление парковки', verify: 'подтвердить запись' }[trace.phase];
        const reason = { rights: 'Недостаточно прав.', price: 'Нет прав на изменение цены.', limit: 'Превышен лимит запросов.', method: 'Метод недоступен.' }[e.reason];
        summary.textContent = (e.issue ? 'Не удалось ' + stage + '.' + (reason ? ' ' + reason : '') : e.message)
          + (writeUncertain ? ' Проверьте товары перед повтором.' : ' Запись не отправлена. Обновите сверку.');
        offerDiagnostic(section, e.issue || 'products_unconfirmed');
      } finally { wait.stop(); protectWrite(dialog, false); loading = false; refresh.disabled = false; select.disabled = false; }
    };
    try {
      let deals = [];
      if (request.dealId) deals = [await bitrixRest('crm.deal.get', { id: request.dealId })];
      else {
        const start = Date.parse(`${request.day}T00:00:00+03:00`);
        for (let offset = 0; offset < 1000; offset += 50) {
          if (!dialog.open) { lookup.stop(); return; }
          const page = await bitrixRest('crm.deal.list', { filter: { '>=UF_CRM_DATETIME_START': new Date(start).toISOString(), '<UF_CRM_DATETIME_START': new Date(start + 86400000).toISOString() },
            select: [...DEAL_SELECT, 'COMMENTS', 'CURRENCY_ID', 'STAGE_SEMANTIC_ID'], order: { ID: 'ASC' }, start: offset });
          if (!Array.isArray(page)) throw new Error('Не удалось загрузить список броней');
          deals.push(...page);
          if (page.length < 50) break;
          if (offset >= 950) throw new Error('Слишком много броней для автоматической сверки');
        }
      }
      lookup.stop();
      const matches = deals.filter(d => parkingDealMatches(d, request));
      for (const deal of matches) {
        const info = dealSummary(deal, request.day);
        const option = make('option', '', `№${info.id} · ${info.time} · ${info.hall} · ${info.title}`);
        option.value = info.id; select.append(option);
      }
      if (matches.length === 1) { select.value = String(matches[0].ID); await read(); }
      else summary.textContent = matches.length ? 'Несколько броней с такими номерами. Выберите нужную.' : 'Бронирование с такими номерами на выбранную дату не найдено.';
    } catch (e) {
      lookup.stop();
      summary.textContent = e.issue ? 'Не удалось найти бронь в Битриксе.' : e.message;
      offerDiagnostic(section, e.issue || 'lookup_failed');
    }
  }

  let parkingBusy = false;
  async function requestParking(event) {
    if (parkingBusy) {
      const active = document.querySelector('[data-s1826-parking]');
      if (active && !active.open) active.showModal();
      return;
    }
    let request;
    try { request = JSON.parse(event.detail); } catch (_) { return; }
    let numbers = parkingNumbers(request.comment);
    const dialog = document.createElement('dialog');
    dialog.id = 's1826-parking-board';
    dialog.dataset.s1826Parking = 'true';
    dialog.setAttribute('aria-labelledby', 's1826-parking-heading');
    shield(dialog);
    const make = (tag, cls, text) => {
      const node = document.createElement(tag); node.className = cls;
      if (text != null) node.textContent = text;
      return node;
    };
    const head = make('div', 's-head');
    const heading = make('span', '', 'Парковка'); heading.id = 's1826-parking-heading';
    const close = make('button', 's-textbtn', 'Закрыть'); close.type = 'button'; close.onclick = () => dialog.close();
    head.append(heading, close);
    const body = make('div', 's-body');
    const period = make('div', 's-title', `За ${humanDate(request.day)} · 150 ₽/ч`);
    const freshness = make('div', 's-muted', 'Получаю данные из Авангарда…');
    const resultView = make('div', 'parking-results'); resultView.setAttribute('aria-live', 'polite');
    const output = make('textarea', 'parking-copy-text'); output.readOnly = true; output.hidden = true;
    output.setAttribute('aria-label', 'Текст расчёта для копирования');
    const status = make('div', 's-muted', 'Ищу машины в Авангарде…'); status.setAttribute('role', 'status');
    const footer = make('div', 's-footer eq-actions');
    const copy = make('button', 's-textbtn', 'Скопировать для чата'); copy.type = 'button'; copy.disabled = true;
    copy.onclick = async () => {
      copyNotice?.remove();
      const value = output.value;
      output.hidden = false; output.focus(); output.select();
      try {
        if (document.execCommand('copy')) { copy.textContent = 'Скопировано'; output.hidden = true; showCopied(copy, value); return; }
      } catch (_) { /* пробуем Clipboard API */ }
      try {
        await navigator.clipboard.writeText(value);
        copy.textContent = 'Скопировано'; output.hidden = true; showCopied(copy, value);
      } catch (_) {
        output.focus(); output.select(); copy.textContent = 'Текст выделен — нажмите ⌘C / Ctrl+C';
      }
    };
    footer.append(copy);
    body.append(period, freshness, status, resultView, output);
    dialog.append(head, body, footer);
    document.body.append(dialog);
    const menu = document.getElementById('studio1826-widget-v3');
    const syncSkin = () => { dialog.dataset.skin = menu && menu.dataset.skin || 'light'; };
    syncSkin();
    const skinObserver = new MutationObserver(syncSkin);
    if (menu) skinObserver.observe(menu, { attributes: true, attributeFilter: ['data-skin'] });
    dialog.showModal();
    dialog.addEventListener('close', () => { if (!parkingBusy) { skinObserver.disconnect(); dialog.remove(); } });
    const showResult = result => {
      output.value = result.text;
      status.textContent = '';
      freshness.textContent = result.until ? `Актуально на ${parkingStamp(result.until)}` : 'Время расчёта неизвестно';
      if (!Array.isArray(result.rows)) { resultView.append(make('div', 'parking-legacy', result.text)); return; }
      const table = make('table', 'parking-table');
      const thead = document.createElement('thead'); const labels = document.createElement('tr');
      for (const label of ['Госномер', 'На парковке', 'К оплате']) labels.append(make('th', '', label));
      thead.append(labels); table.append(thead);
      const tbody = document.createElement('tbody');
      for (const row of result.rows) {
        const line = document.createElement('tr');
        line.append(make('td', 'parking-plate', row.number));
        if (row.error) { const error = make('td', 's-muted', row.error); error.colSpan = 2; line.append(error); }
        else {
          const time = make('td', '', formatDuration(row.ms));
          if (row.inside) time.append(make('div', 's-muted', 'Ещё на парковке'));
          const charge = parkingCharge(row.ms);
          const price = make('td', 'parking-price', `${charge.amount} ₽`);
          price.append(make('div', 's-muted', `${charge.hours} ч × 150 ₽`));
          line.append(time, price);
        }
        tbody.append(line);
      }
      table.append(tbody); resultView.replaceChildren(table);
      const total = parkingTotals(result.rows);
      resultView.append(make('div', 's-title', total.incomplete ? 'Подытог по найденным машинам' : 'Итого'));
      resultView.append(make('div', 's-payout', `${total.amount} ₽`));
      resultView.append(make('div', 's-muted', `Всего на парковке: ${formatDuration(total.ms)} · К оплате: ${total.hours} ч`));
      resultView.append(make('div', 's-muted', 'Остаток свыше 15 минут округляется до следующего часа.'));
    };
    parkingBusy = true;
    freshness.textContent = '';
    status.textContent = 'Проверьте номера. Расчёт не изменит бронь.';
    copy.remove();
    const confirmList = make('textarea', 'parking-copy-text');
    confirmList.setAttribute('aria-label', 'Номера парковок для согласования');
    const plates = [...String(request.comment || '').matchAll(new RegExp(PLATE_IN_TEXT.source, 'gi'))]
      .map(m => parsePlate(m[0])).filter(Boolean);
    confirmList.value = [...new Set(numbers.flatMap(number => {
      const found = plates.filter(p => p.number.slice(1, 4) === number);
      return found.length ? found.map(p => plateKey(p.number, p.region)) : [number];
    }))].join('\n');
    if (!numbers.length) status.textContent = 'В комментарии нет номеров. Введите госномер или три цифры.';
    const confirm = make('button', 's-textbtn', 'Подтвердить и рассчитать'); confirm.type = 'button';
    confirmList.oninput = () => confirmList.removeAttribute('aria-invalid');
    resultView.append(confirmList); footer.prepend(confirm);
    const approved = await new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(false), { once: true });
      confirm.onclick = () => {
        try {
          const selected = confirmedCars(confirmList.value);
          numbers = selected.numbers;
          request = { ...request, plates: selected.plates, comment: numbers.join(' ') };
        } catch (error) {
          confirmList.setAttribute('aria-invalid', 'true');
          status.textContent = error.message;
          return;
        }
        confirm.disabled = true;
        resolve(true);
      };
    });
    confirm.remove(); confirmList.remove();
    if (!approved) { parkingBusy = false; skinObserver.disconnect(); dialog.remove(); return; }
    freshness.textContent = '';
    const wait = showWait(status, 'Подключаюсь к Авангарду…');
    try {
      const job = { kind: 'parking', numbers, plates: request.plates, from: request.day };
      const result = await dispatchJob(job, wait.stage, dialog);
      wait.stop();
      if (!dialog.open) return;
      showResult(result); copy.disabled = false; footer.append(copy);
      if (Array.isArray(result.rows)) await attachParkingReconciliation({ dialog, request, report: result, output, make });
    } catch (e) {
      status.textContent = e.message;
      if (dialog.open && !e.busy && !e.input) offerDiagnostic(dialog, e.issue || 'parking_failed');
    }
    finally { wait.stop(); parkingBusy = false; if (!dialog.open) { skinObserver.disconnect(); dialog.remove(); } }
  }

  const GEAR_CSS = `
    .bx-im-textarea__bottom:has(.s1826p-gear) { height:auto!important; min-height:36px }
    .bx-imol-textarea-buttons:has(.s1826p-gear) { flex-wrap:wrap; height:auto; row-gap:4px }
    #s1826-gear { width:min(856px,94vw); max-width:none; max-height:92dvh; padding:0; border:0; border-radius:16px;
      position:fixed; inset:0; margin:auto; overflow:auto; overscroll-behavior:contain; color-scheme:light;
      color:#182336; background:white; box-shadow:0 20px 70px #11274433; font:14px/1.45 -apple-system,system-ui,sans-serif; }
    #s1826-gear::backdrop { background:#12223c52; backdrop-filter:blur(3px) }
    #s1826-gear * { box-sizing:border-box }
    #s1826-gear :is(button,input,a) { border:1px solid #dfe5ec; border-radius:10px; padding:9px 12px; color:inherit;
      background:white; font:inherit; min-width:0; text-decoration:none }
    #s1826-gear :is(button,a) { cursor:pointer; font-weight:500; text-align:center }
    #s1826-gear button:hover:not(:disabled),#s1826-gear a:hover { border-color:#3979dd; background:#f2f7ff; color:#1554b8 }
    #s1826-gear button:disabled { opacity:.52; cursor:default }
    #s1826-gear :focus-visible { outline:2px solid #4587ee; outline-offset:1px }
    #s1826-gear .bar { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap }
    #s1826-gear .head { padding:15px 20px; font-size:18px; font-weight:650; border-bottom:1px solid #e6ebf0 }
    #s1826-gear .small { padding:4px 9px; font-size:13px }
    #s1826-gear .stack { display:flex; flex-direction:column; gap:12px; padding:18px 20px; min-width:0 }
    #s1826-gear .columns { display:grid; grid-template-columns:minmax(0,1.55fr) minmax(280px,1fr) }
    #s1826-gear .side { background:#f4f7fa; border-left:1px solid #e6ebf0 }
    #s1826-gear .scroll { max-height:46vh; overflow:auto; padding:3px; display:grid; gap:7px; align-content:start }
    #s1826-gear .grid { grid-template-columns:repeat(2,minmax(0,1fr)); grid-auto-rows:max-content; height:clamp(195px,49vh,540px); max-height:none; overscroll-behavior:contain }
    #s1826-gear .grid .card { display:flex; flex-direction:column; justify-content:space-between; min-height:69px; height:auto; gap:4px; white-space:normal }
    #s1826-gear .grid .card[aria-pressed=true]:disabled { opacity:.9 }
    #s1826-gear .grid .card small { font-weight:600 }
    #s1826-gear .side { gap:9px }
    #s1826-gear .side > strong { text-transform:uppercase; letter-spacing:.08em; color:#5f7086; font-size:11px }
    #s1826-gear .side [role=status] { font-size:13px }
    #s1826-gear .side .total { margin-top:auto; padding-top:12px; border-top:1px solid #8a9db33d }
    #s1826-gear .side > .primary { min-height:44px }
    #s1826-gear .steps { display:flex; gap:5px; font-size:12px }
    #s1826-gear .steps span { flex:1; padding-top:5px; border-top:3px solid #b8c5d6 }
    #s1826-gear .steps [aria-current] { border-color:#287bf0; font-weight:650 }
    #s1826-gear .steps [data-done] { border-color:#239777 }
    #s1826-gear .warn { overflow:auto; max-height:32vh }
    #s1826-gear .warn .bar { position:sticky; bottom:0; background:inherit; padding-top:6px }
    #s1826-gear .bar > strong { overflow-wrap:anywhere }
    #s1826-gear :is(.cart,[role=status]):empty { display:none }
    #s1826-gear .card { text-align:left; font-size:13px; overflow-wrap:anywhere; padding:10px 12px }
    #s1826-gear small { display:block; font-size:12px; color:#586a81; margin-top:3px; font-variant-numeric:tabular-nums }
    #s1826-gear .primary { background:#1264da; border-color:#1264da; color:white; font-weight:600 }
    #s1826-gear .grid .card[aria-pressed=true] { border-color:#55ae94; background:#e4f6ef; color:#096248 }
    #s1826-gear .grid .card[data-check] { background:#e7f0ff; color:#154caa; border-color:#91b7ef; opacity:1 }
    #s1826-gear .card:is([data-check],[aria-pressed=true]) small { color:inherit }
    #s1826-gear .warn,#s1826-gear .error,#s1826-gear pre { padding:12px; border-radius:12px; white-space:pre-wrap;
      overflow-wrap:anywhere; background:#fff3dd; color:#804509; font:inherit; margin:0 }
    #s1826-gear .warn .bar { margin-top:9px }
    #s1826-gear .error { color:#b01828; background:#fff0f1; max-height:33vh; overflow:auto }
    #s1826-gear .error button { display:block; margin-top:8px; border-color:#e4a0aa; font-weight:650; color:#b01828 }
    #s1826-gear .cart { max-height:29vh; font-size:13px }
    #s1826-gear .cart .bar { padding:4px 0 8px; border-bottom:1px solid #dde4ee }
    #s1826-gear .total { font-size:17px; font-weight:650 }
    #s1826-gear pre { background:#edf7f3; color:#154d40; user-select:text }
    #s1826-gear[data-skin=dark] { color-scheme:dark; background:#22252a; color:#f8fafc }
    #s1826-gear[data-skin=dark] :is(.head,.side,.cart .bar) { border-color:#414956 }
    #s1826-gear[data-skin=dark] .side { background:#191c21 }
    #s1826-gear[data-skin=dark] :is(small,.side > strong) { color:#b8c5d6 }
    #s1826-gear[data-skin=dark] :is(button,input,a):where(:not(.primary,[aria-pressed=true],[data-check])) { background:#30353d; border-color:#495362 }
    #s1826-gear[data-skin=dark] :is(button,a):hover:not(:disabled) { color:white; background:#275997 }
    #s1826-gear[data-skin=dark] .warn { background:#47341e; color:#ffe0a6 }
    #s1826-gear[data-skin=dark] .error { background:#471f28; color:#ffb1b8 }
    #s1826-gear[data-skin=dark] .error button { color:#ffb1b8 }
    #s1826-gear[data-skin=dark] pre { background:#183d34; color:#bcebd7 }
    #s1826-gear[data-skin=dark] .grid .card[aria-pressed=true] { background:#163e34; color:#bcebd7 }
    #s1826-gear[data-skin=dark] .grid .card[data-check] { background:#1b3c68; color:#d5e7ff }
    #s1826-gear[data-skin=dark] .card:is([data-check],[aria-pressed=true]) small { color:inherit }
    #s1826-gear [hidden] { display:none!important }
    @media(max-width:680px) {
      #s1826-gear .columns { grid-template-columns:1fr }
      #s1826-gear .grid { max-height:27vh }
      #s1826-gear .stack { padding:12px; gap:8px }
      #s1826-gear .cart { max-height:17vh }
    }`;

  function gearChat(anchor) {
    const root = anchor.closest('.bx-im-messenger__layout_content') || document;
    const active = root.querySelector('.bx-imol-list-recent__item[aria-current=true][data-id]');
    return anchor.closest('[data-dialog-id]')?.dataset.dialogId || active?.dataset.id || dialogKey();
  }

  function openGear(anchor, rest = bitrixRest) {
    if (document.getElementById('s1826-gear')) return;
    function el(tag, cls, text) {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      return node;
    }
    function button(label, fn, cls) {
      const b = el('button', cls, label);
      b.type = 'button'; b.onclick = fn;
      return b;
    }
    function input(type, label) {
      const field = el('input');
      field.type = type; field.placeholder = label; field.setAttribute('aria-label', label);
      return field;
    }
    const panel = shield(el('dialog'));
    panel.id = 's1826-gear';
    panel.dataset.skin = document.getElementById('studio1826-widget-v3')?.dataset.skin || 'light';
    panel.setAttribute('aria-label', 'Добавить оборудование');
    const header = el('div', 'head bar', 'Добавить оборудование');
    const close = button('Закрыть', () => panel.close(), 'small');
    let stock={...gearDefaults,...extraStock}, refreshStock=()=>{};
    const stockKey='gear-stock-v1';
    const settings=button('⚙ Количество',editStock,'small');
    settings.title='Настроить общий запас оборудования на два филиала';
    header.append(el('small','',VERSION),settings,close);
    function editStock() {
      if (writing || settings.disabled) return;
      const view=el('div','stack'), fields=new Map(), list=el('div','scroll'), actions=el('div','bar');
      const filter=input('search','Найти в списке'), msg=status('Пустое поле — количество неизвестно. Изменения сохраняются в этом браузере.');
      const names=[...priceList.items.map(i=>i.name),...Object.keys(extraStock)];
      names.sort((a,b)=>Number(stock[b]!=null)-Number(stock[a]!=null) || a.localeCompare(b,'ru',{numeric:true}));
      for (const name of new Set(names)) {
        const label=el('label','bar'), field=input('number',name);
        label.style.cssText='padding:6px;border-bottom:1px solid #8798ab35';
        field.min='0'; field.step='1'; field.style.width='86px'; field.placeholder='—';
        field.value=stock[name]??'';
        label.append(el('span','',name+(name in extraStock?' · вне прайса':'')),field);
        fields.set(name,field); list.append(label);
      }
      filter.oninput=()=>{ for(const [name,field] of fields)
        field.parentElement.style.display=matchesGear(searchGear(name),filter.value)?'flex':'none'; };
      const read=()=> {
        const result={};
        for(const [name,field] of fields) {
          if (!field.checkValidity() || (field.value && !Number.isSafeInteger(field.valueAsNumber))) {
            filter.value='';filter.oninput();field.focus();msg.textContent='Укажите целое число от нуля · '+name;return;
          }
          result[name]=field.value===''?null:field.valueAsNumber;
        }
        return result;
      };
      const back=()=>{view.remove();body.hidden=false;settings.disabled=false;refreshStock();};
      const save=button('Сохранить',async()=>{
        const values=read(); if(!values)return;
        try {
          await store.set(stockKey,values);
          if (JSON.stringify(await store.get(stockKey,null))!==JSON.stringify(values)) throw Error();
          stock=values;back();
        } catch { msg.textContent='Не удалось сохранить. Проверьте доступ к хранилищу скрипта.'; }
      },'primary');
      actions.append(button('Назад',back),button('Скопировать весь список',async()=>{
        const values=read();if(!values)return;
        const text=['Оборудование на оба филиала\tКоличество',...Object.entries(values).map(([name,n])=>name+'\t'+(n??''))].join('\n');
        try { await navigator.clipboard.writeText(text); msg.textContent='Скопировано позиций: '+fields.size; }
        catch { const area=el('textarea');area.value=text;view.append(area);area.select();msg.textContent='Скопируйте выделенный список.'; }
      }),save);
      view.append(el('strong','','Общий запас · Павелецкая и Серпуховская'),msg,filter,list,actions);
      settings.disabled=true;body.hidden=true;panel.append(view);filter.focus();
    }
    const body = el('div');
    panel.append(header, body);
    document.body.append(panel);
    const context = ordinaryContext(anchor), chatId = gearChat(anchor);
    const current = () => panel.isConnected && panel.open && anchor.isConnected && gearChat(anchor) === chatId &&
      ordinaryContext(anchor).identity === context.identity;
    let writing = false, finished = false, generation = 0, priceList;
    const watch = setInterval(() => { if (!writing && !finished && !current()) panel.close(); }, 500);
    panel.oncancel = e => { if (writing) e.preventDefault(); };
    panel.onclose = () => { clearInterval(watch); panel.remove(); };
    panel.addEventListener('keydown', e => e.stopPropagation());
    panel.showModal();
    const status = text => {
      const note = el('div', '', text);
      note.setAttribute('role','status');
      return note;
    };
    const openLink = deal => {
      const link = el('a', '', 'Открыть бронирование');
      link.href = '/crm/deal/details/' + deal.id + '/'; link.target = '_blank'; link.rel = 'noopener';
      return link;
    };
    function failure(parent, error, details) {
      const box = el('div','error','Ошибка · ' + error.message);
      box.setAttribute('role','alert');
      const report = JSON.stringify({ version:VERSION, catalog:priceList?.version, time:new Date().toISOString(), operation:'equipment',
        ...details, message:error.message, issue:error.issue, reason:error.reason, problems:error.problems }, null, 2);
      box.append(button('Скачать файл и отправить Илье', () => {
        const a = el('a');
        a.href = URL.createObjectURL(new Blob([report], { type:'application/json' }));
        a.download = 'studio1826-equipment-' + Date.now() + '.json';
        box.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      }));
      parent.append(box);
    }
    const label = d => [d.date, d.time, d.hall || d.displayHall, d.branch].filter(Boolean).join(' · ');
    function choose(auto) {
      refreshStock=()=>{};
      settings.disabled=body.hidden;
      const token = ++generation;
      const valid = () => token === generation && current();
      const section = el('div','stack');
      const filters = el('div','bar');
      const date = input('date','Дата брони'), query = input('search','Зал или имя'), time = input('time','Время в зале');
      date.value = gearDay(Date.now()); query.style.flex = '1 1 155px';
      const note = status('Ищу брони по контакту…'), list = el('div','scroll');
      filters.append(date, time, query, button('По контакту', () => choose(true),'small'));
      filters.hidden = auto;
      section.append(note, filters, list);
      body.replaceChildren(section);
      let rows = [], request = 0, loading = false;
      function render() {
        list.replaceChildren();
        const stamp = time.value && Date.parse(date.value + 'T' + time.value + ':00+03:00');
        const words = query.value.toLowerCase().replace(/ё/g,'е').trim().split(/\s+/);
        const matches = rows.filter(d => (!time.value || (d.start <= stamp && stamp < d.end)) &&
          words.every(word => [d.hall || d.displayHall,d.title,d.person,d.branch,d.id].join(' ').toLowerCase().replace(/ё/g,'е').includes(word)));
        if (!matches.length) list.append(el('small','',loading ? 'Ищу брони…' : 'Брони не найдены. Попробуйте другую дату или уточните поиск.'));
        for (const d of matches) {
          const card = button(label(d), () => catalog(d), 'card');
          card.append(el('small','',[d.person || d.title, '№' + d.id, d.stage].filter(Boolean).join(' · ')));
          list.append(card);
        }
      }
      async function manual() {
        const n = ++request;
        const live = () => valid() && n === request;
        filters.hidden = false;
        rows = []; list.replaceChildren(); loading = !!date.value;
        note.textContent = 'Выберите дату и уточните зал, время или имя';
        if (!date.value) return;
        list.append(status('Загружаю расписание…'));
        try {
          const matches = await gearBookings(rest, live, {day:date.value});
          if (!live()) return;
          rows = matches;
          render();
          const ids = [...new Set(rows.map(r => r.contact).filter(id => /^[1-9]\d*$/.test(id)))];
          for (let i=0; i<ids.length && live(); i+=50) {
            const people = await rest('crm.contact.list',{filter:{ID:ids.slice(i,i+50)},select:['ID','NAME','LAST_NAME']});
            if (!live()) return;
            for (const p of people) for (const r of matches) if (r.contact === String(p.ID)) r.person = [p.NAME,p.LAST_NAME].filter(Boolean).join(' ');
            render();
          }
          for (const r of matches) {
            if (!live()) return;
            if (r.hall) continue;
            const products = await rest('crm.deal.productrows.get',{id:r.id});
            if (!live()) return;
            r.displayHall = products.find(p=>/^(зал\s*\d+|грим[её]р)/i.test(p.PRODUCT_NAME))?.PRODUCT_NAME;
            if (r.displayHall) render();
          }
          if (live()) { loading = false; render(); }
        } catch (e) { if (live()) { loading = false; render(); failure(list,e,{phase:'search'}); } }
      }
      date.onchange = manual; time.oninput = query.oninput = render;
      if (!auto) return void manual();
      (async () => {
        const chat = /^chat(\d+)$/.exec(chatId);
        const data = chat && await rest('imopenlines.dialog.get',{CHAT_ID:chat[1]}).catch(() => null);
        const entities = [data?.entity_data_2,data?.entity_data_1].join(' ');
        const ids = new Set([...entities.matchAll(/CONTACT\|([1-9]\d*)\b/g)].map(m=>m[1]));
        if (context.contact) ids.add(context.contact);
        const contact = context.contact !== null && ids.size === 1 ? [...ids][0] : null;
        if (!valid()) return;
        if (contact) rows = await gearBookings(rest,valid,{contact});
        if (!valid()) return;
        if (rows.length === 1) return catalog(rows[0]);
        if (!rows.length) {
          await manual();
          if (valid() && request === 1) note.textContent = 'Совпадений по контакту нет. Выберите бронь по дате, залу, времени или имени.';
          return;
        }
        note.textContent = 'У клиента несколько броней. Выберите нужную.';
        render();
        section.append(button('Найти другую бронь', () => choose(false)));
      })().catch(e => {
        if (!valid()) return;
        note.textContent = 'Не удалось загрузить брони клиента';
        failure(section,e,{phase:'contact'});
        section.append(button('Найти по дате', () => choose(false)));
      });
    }
    function catalog(deal) {
      if (!current()) return;
      const token = ++generation;
      const valid = () => token === generation && current();
      const top = el('div','stack'), summary = el('div','bar');
      const info = el('strong','',label(deal));
      info.append(el('small','',[deal.person || deal.title, '№' + deal.id, deal.stage].filter(Boolean).join(' · ')));
      const change = button('Сменить бронь', () => choose(true),'small');
      const manual = button('Поиск по дате', () => choose(false),'small');
      summary.append(info, change, manual); top.append(summary);
      const columns = el('div','columns'), left = el('div','stack'), side = el('div','stack side');
      const search = input('search','Поиск оборудования'), grid = el('div','grid scroll');
      const note = status('Выберите оборудование'), warning = el('div');
      const cart = el('div','scroll cart'), total = el('div','bar total'), steps = el('div','steps');
      steps.hidden = true;
      for (const title of ['Занятость','Товары','Запись']) steps.append(el('span','',title));
      const submit = button('Добавить в бронирование', save,'primary');
      left.append(search,grid);
      side.append(el('strong','','К добавлению'),steps,note,warning,cart,total,submit);
      columns.append(left,side);
      body.replaceChildren(top,columns);
      const selected = new Map(), cards = new Map(), saved = [];
      let snapshot, checkedAt = 0, pending, baseline;
      const details = phase => ({phase, branch:deal.branchId, dealId:deal.id, start:deal.start, end:deal.end,
        requested:[...selected.values()].map(({name,qty,price}) => ({name,qty,price})),
        confirmed:saved.map(({name,qty,price,productId}) => ({name,qty,price,productId}))});
      refreshStock=draw;
      function draw() {
        for (const [key,card] of cards) {
          const chosen = selected.get(key);
          card.setAttribute('aria-pressed',String(!!chosen));
          card.toggleAttribute('data-check',pending?.key === key);
          card.disabled = writing || !!pending;
          card.lastChild.textContent = pending?.key === key ? (warning.childElementCount ? 'Подтвердите выбор' : 'Сверка…') :
            (chosen ? '✓ ' + chosen.qty + ' шт. · ' : '') + card.dataset.price + (Number.isInteger(stock[card.dataset.name]) ? ' · всего '+stock[card.dataset.name] : '');
        }
        cart.replaceChildren();
        let sum = 0, count = 0;
        for (const item of selected.values()) {
          const row = el('div','',item.name), controls = el('div','bar');
          const adjust = delta => {
            if (writing || pending) return;
            if (delta>0) {
              const balance=stockBalance(deal,{...item,qty:item.qty+1},snapshot,baseline,stock);
              if (balance?.left<0) {
                pending=item;
                const end=yes=>{
                  if (yes) {item.qty++;item.approved=balance.left;}
                  pending=null;warning.replaceChildren();draw();
                };
                confirmItem(item,balance.text,()=>end(true),()=>end(false));return;
              }
            }
            item.qty += delta;
            if (delta<0 && item.approved!=null) item.approved=Math.min(0,item.approved-delta);
            if (!item.qty) selected.delete(item.key);
            warning.replaceChildren();
            note.textContent = selected.size ? 'В списке · ещё не забронировано' : 'Выберите оборудование';
            draw();
          };
          const minus = button('−',()=>adjust(-1),'small'), plus = button('+',()=>adjust(1),'small');
          minus.setAttribute('aria-label','Уменьшить ' + item.name);
          plus.setAttribute('aria-label','Увеличить ' + item.name);
          minus.disabled = plus.disabled = writing || !!pending;
          controls.append(minus, String(item.qty), plus, el('strong','',gearMoney(item.qty * item.price)));
          row.append(controls);
          const balance=stockBalance(deal,item,snapshot,baseline,stock);
          if (balance) row.append(el('small',balance.left<0?'warn':'',balance.text));
          cart.append(row);
          sum += item.price * item.qty; count += item.qty;
        }
        total.replaceChildren(el('span','',count + ' шт.'),el('span','',gearMoney(sum)));
        submit.disabled = !count || writing || !!pending;
        submit.textContent = writing ? 'Оформляю…' : 'Добавить в бронирование';
        change.disabled = manual.disabled = close.disabled = writing;
        if (!body.hidden) settings.disabled=writing || !!pending;
      }
      function conflictLabel(conflict) {
        return !conflict || conflict.startsWith('Часть броней') ? conflict :
          'В это время уже забронировано в других залах:\n' + conflict;
      }
      function confirmItem(item, message, accept, cancel) {
        const box = el('div','warn');
        box.setAttribute('role','alert');
        const actions = el('div','bar');
        actions.append(button('Да, добавить',accept,'primary small'),button('Отмена',cancel,'small'));
        box.append(el('strong','',item.name),'\n' + message + '\nОборудования хватит? Всё равно добавить?', actions);
        warning.replaceChildren(box);
        draw();
        actions.lastChild.focus();
      }
      async function pick(item) {
        if (!valid() || pending || writing) return;
        warning.replaceChildren(); steps.hidden = true;
        if (selected.delete(item.key)) { note.textContent = 'Позиция убрана'; draw(); return; }
        pending = item; draw();
        note.textContent = 'Сверяю оба филиала…';
        try {
          if (!baseline) {
            const products = await rest('crm.deal.productrows.get',{id:deal.id});
            if (!Array.isArray(products)) throw new Error('Не удалось прочитать состав брони.');
            baseline = products;
          }
          if (!snapshot || Date.now() - checkedAt > 30000) {
            snapshot = await gearSnapshot(deal,rest,valid); checkedAt = Date.now();
          }
          if (!valid()) return;
          const existing = baseline.filter(p => equipmentKey(p.PRODUCT_NAME) === item.key).reduce((n,p) => n + Number(p.QUANTITY),0);
          const conflict = gearWarning(deal,item,snapshot);
          const balance=stockBalance(deal,item,snapshot,baseline,stock);
          const message = [existing && 'В этой брони уже добавлено: ' + existing + ' шт.', conflictLabel(conflict),balance && (existing || conflict || balance.left<0) && balance.text].filter(Boolean).join('\n');
          const finish = yes => {
            if (yes) selected.set(item.key,{...item,qty:1,conflict,approved:balance?.left<0?balance.left:null});
            pending = null; warning.replaceChildren();
            note.textContent = yes ? 'В списке · ещё не забронировано' : 'Позиция не добавлена';
            draw();
          };
          if (!message) return finish(true);
          note.textContent = 'Нужно подтверждение';
          confirmItem(item,message,()=>finish(true),()=>finish(false));
        } catch (e) {
          if (!valid()) return;
          pending = null; note.textContent = 'Сверка не завершена';
          failure(warning,e,{...details('availability'), item:item.name}); draw();
        }
      }
      for (const item of priceList.items) {
        const card = button(item.name,()=>pick(item),'card');
        card.dataset.price = gearMoney(item.price); card.dataset.name=item.name; card.dataset.search=searchGear(item.name);
        card.append(el('small')); cards.set(item.key,card); grid.append(card);
      }
      const empty = el('small','','Ничего не найдено'); empty.hidden = true; grid.append(empty);
      search.oninput = () => {
        for (const card of cards.values()) card.hidden = !matchesGear(card.dataset.search,search.value);
        empty.hidden = [...cards.values()].some(card => !card.hidden);
        grid.scrollTop = 0;
      };
      draw(); search.focus();
      async function save() {
        if (!valid() || writing || pending || !selected.size) return;
        writing = true; draw(); warning.replaceChildren();
        const items = [...selected.values()];
        let phase = 'availability', attempted = false;
        const progress = (text, step) => {
          note.textContent = text;
          steps.hidden = !step;
          [...steps.children].forEach((span,i) => {
            span.toggleAttribute('data-done',i + 1 < step);
            if (i + 1 === step) span.setAttribute('aria-current','step');
            else span.removeAttribute('aria-current');
          });
        };
        async function commit() {
          progress('Сверяю оба филиала…',1);
          const fresh = await gearSnapshot(deal,rest,valid);
          snapshot = fresh; checkedAt = Date.now();
          for (const item of items) {
            const conflict = gearWarning(deal,item,fresh);
            const balance=stockBalance(deal,item,fresh,baseline,stock);
            if ((conflict && conflict !== item.conflict) || (balance?.left<0 && balance.left!==item.approved)) {
              pending = item;
              progress('Занятость изменилась');
              confirmItem(item,[conflictLabel(conflict),balance?.text].filter(Boolean).join('\n'),()=>{ item.approved=balance?.left; item.conflict = conflict; pending = null; warning.replaceChildren(); draw(); save(); },
                ()=>{ selected.delete(item.key); pending = null; warning.replaceChildren(); progress('Позиция убрана'); draw(); });
              return;
            }
          }
          phase = 'catalog';
          progress('Проверяю цены и бронь…',2);
          const api = (method,params) => {
            if (method === 'crm.item.productrow.add') { attempted = true; phase = 'write'; }
            return rest(method,params);
          };
          const finalRows = await saveGear(deal,items,baseline,api,valid,text => progress(text,3),saved);
          finished = true;
          dealCache.delete(deal.id);
          const success = el('div','stack'), actions = el('div','bar');
          const preview = el('pre','',gearRowsMessage(finalRows));
          preview.style.cssText = 'max-height:45vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere';
          const copied = status('');
          const copy = button('Скопировать для клиента',async () => {
            try { await navigator.clipboard.writeText(preview.textContent); copied.textContent = 'Скопировано'; }
            catch {
              const range = document.createRange(), selection = window.getSelection();
              range.selectNodeContents(preview);
              selection.removeAllRanges(); selection.addRange(range);
              copied.textContent = 'Скопируйте выделенный текст вручную';
              try { if (document.execCommand('copy')) copied.textContent = 'Скопировано'; } catch { /* текст выделен */ }
            }
          },'primary');
          actions.append(openLink(deal),copy);
          success.append(el('strong','','✓ Оборудование добавлено'),actions,copied,preview);
          change.remove(); manual.remove(); body.replaceChildren(top,success);
          copy.focus();
        }
        try {
          if (navigator.locks?.request) await navigator.locks.request('s1826-gear-' + deal.id,commit);
          else await commit();
        } catch (e) {
          if (attempted) {
            finished = true;
            dealCache.delete(deal.id);
            const result = el('div','stack');
            result.append(status('Подтверждено позиций: ' + saved.length + ' из ' + items.length));
            if (saved.length) result.append(el('pre','',saved.map(i=>i.name + ' × ' + i.qty).join('\n')));
            failure(result,e,{...details(phase),attempted});
            result.append(openLink(deal)); change.remove(); manual.remove(); body.replaceChildren(top,result);
          } else {
            progress('Ничего не добавлено');
            failure(warning,e,{...details(phase),attempted});
          }
        } finally { writing = false; draw(); }
      }
    }
    try { priceList = readGearCatalog(); }
    catch (e) { settings.disabled=true; failure(body,e,{phase:'priceList'}); return; }
    settings.disabled=true;
    store.get(stockKey,{}).then(saved=>{
      if (!current()) return;
      stock={...stock,...saved};settings.disabled=false;choose(true);
    });
  }

  function injectClientCopy() {
    const id = /^\/crm\/deal\/details\/(\d+)/.exec(location.pathname)?.[1];
    if (!id) return;
    const root = document.getElementById('deal_product_editor_crm_entity_product_list_container');
    const bar = root?.querySelector('.crm-entity-product-list-wrapper-top-panel-left-buttons');
    if (!bar || bar.querySelector('.s1826-copy-products')) return;
    const btn = document.createElement('button');
    btn.type='button'; btn.className='s1826-copy-products';
    btn.style.cssText='margin-left:10px;padding:8px 14px;border:1px solid #008372;border-radius:7px;background:#e6faf5;color:#005947;font:600 13px system-ui;cursor:pointer';
    btn.textContent='Скопировать информацию для клиента';
    bar.append(btn);
    btn.onclick=async () => {
      btn.disabled=true;
      const box=document.createElement('dialog'), title=document.createElement('strong'), pre=document.createElement('pre');
      const done=document.createElement('button');
      done.type='button'; done.textContent='Закрыть'; done.onclick=()=>box.close();
      done.style.cssText='padding:8px 16px;border:0;border-radius:8px;background:#155acf;color:white;cursor:pointer';
      box.style.cssText='border:0;border-radius:16px;padding:24px;max-width:min(90vw,540px);color:#152842;background:white;box-shadow:0 12px 64px #16264544;font:15px system-ui';
      pre.style.cssText='font:14px/1.6 system-ui;white-space:pre-wrap;max-height:55vh;overflow:auto';
      box.append(title,pre,done);
      box.onclose=()=>box.remove();
      try {
        const rows=await bitrixRest('crm.deal.productrows.get',{id});
        if (!btn.isConnected || location.pathname.split('/')[4]!==id) return;
        const text=gearRowsMessage(rows);
        const total=root.querySelector('[data-total="totalCost"]')?.textContent.replace(/\s/g,'').replace(',','.');
        const sums=[...root.querySelectorAll('tr.main-grid-row-body input[name$="_QUANTITY"]')];
        if (!total || Math.round(Number(total)*100)!==rows.reduce((n,r)=>n+gearCents(r.PRICE,r.QUANTITY),0) ||
            sums.length!==rows.length || sums.some(input=>{
              const tr=input.closest('tr'), row=rows.find(r=>input.name.endsWith('_'+r.ID+'_QUANTITY'));
              const sum=tr.querySelector('input[name$="_SUM"]');
              return !row || !sum || Number(input.value.replace(',','.'))!==Number(row.QUANTITY) ||
                Math.round(Number(sum.value.replace(/\s/g,'').replace(',','.'))*100)!==gearCents(row.PRICE,row.QUANTITY);
            })) throw new Error('Товары отличаются от сохранённой брони. Сохраните изменения и обновите карточку.');
        pre.textContent=text;
        try { await navigator.clipboard.writeText(text); title.textContent='Скопировано для клиента'; }
        catch { title.textContent='Выделите и скопируйте текст вручную'; }
      } catch(e) { title.textContent=e.message; title.style.color='#a91e15'; }
      finally { btn.disabled=false; }
      document.body.append(box); box.showModal();
    };
  }

  function bitrixMain() {
    window.addEventListener('s1826-parking-request', requestParking);
    window.addEventListener('message', event => {
      if (event.origin !== 'https://app.bitrix24.ru') return;
      if (![...document.querySelectorAll('iframe')].some(frame => frame.contentWindow === event.source)) return;
      if (typeof event.data !== 'string' || event.data.length > 20000) return;
      let request;
      try { request = JSON.parse(event.data); } catch (_) { return; }
      if (request && request.type === 'STUDIO1826_DAILY_PASSES' && request.branch === 'P' && /^\d{4}-\d{2}-\d{2}$/.test(request.day)) {
        event.source.postMessage(JSON.stringify({ type: 'STUDIO1826_DAILY_PASSES_ACK', id: request.id }), event.origin);
        requestDailyPasses(request); return;
      }
      if (!request || request.type !== 'STUDIO1826_PARKING_REQUEST' || typeof request.id !== 'string' ||
          typeof request.comment !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(request.day)) return;
      event.source.postMessage(JSON.stringify({ type: 'STUDIO1826_PARKING_ACK', id: request.id }), event.origin);
      requestParking({ detail: JSON.stringify(request) });
    });
    addStyle(GEAR_CSS + PARKING_BOARD_CSS + PARKING_BOARD_CSS.replaceAll('s1826-parking-board', 's1826-daily-passes') + PANEL_CSS + `
      .s1826-line-history, .s1826-line-menu button, .s1826-line-toast button {
        border:0; border-radius:14px; padding:6px 10px; font:500 13px/1.3 system-ui;
        cursor:pointer; color:#1667b2; background:#eaf4ff; white-space:nowrap;
      }
      .s1826-line-history:hover, .s1826-line-toast button:hover { background:#d3eaff }
      .bx-imol-content-default-openlines__container:has(> .s1826-line-history) { position:relative }
      .bx-imol-content-default-openlines__container > .s1826-line-history { position:absolute; right:14px; top:12px; z-index:4 }
      .s1826-line-menu, .s1826-line-toast {
        position:fixed; z-index:100000; padding:10px; font:14px/1.4 system-ui;
        background:white; color:#263547; box-shadow:0 6px 28px #14274133; border-radius:16px;
      }
      .s1826-line-menu { width:min(320px,calc(100vw - 40px)); max-height:60vh; overflow:auto }
      .s1826-line-menu button { display:flex; align-items:center; gap:12px; padding:10px;
        text-align:left; width:100%; background:transparent; color:inherit; white-space:normal; overflow-wrap:anywhere }
      .s1826-line-menu button:hover { background:#eef6ff }
      .s1826-line-menu small { color:#627488; white-space:nowrap; margin-left:auto }
      .s1826-line-toast { bottom:20px; left:50%; transform:translateX(-50%); background:#263547; color:white }
      .s1826-line-toast button { margin-left:12px }
      .bx-im-textarea__content:has(.s1826-line-close) .bx-im-textarea__top { padding-right: 36px; }
      .bx-im-textarea-send-button > .s1826-line-close {
        position:absolute; bottom:calc(100% + 5px); left:50%; transform:translateX(-50%); z-index:4;
        width:clamp(22px,82%,31px); aspect-ratio:1; height:auto; padding:0; margin:0; border:0;
        border-radius:50%; display:grid; place-items:center; background:#e74450; color:white; cursor:pointer;
        box-shadow:0 1px 3px #8f16272b; transition:background .15s, box-shadow .15s;
      }
      .s1826-line-close:hover, .s1826-line-close[data-confirm] { background:#c92337; box-shadow:0 0 0 3px #e744502e; }
      .s1826-line-close:focus-visible { outline:2px solid #aa1023; outline-offset:2px; }
      .s1826-line-close svg { pointer-events:none; }
      .s1826-line-close span, .s1826-line-close path+path, .s1826-line-close[data-confirm] path:first-child { display:none; }
      .s1826-line-close[data-confirm] path+path { display:inline; }
      .s1826-line-close[data-confirm] span { display:block; position:absolute; right:calc(100% + 8px); top:50%;
        transform:translateY(-50%); padding:5px 9px; border-radius:8px; background:#ac1d30; color:white;
        font:600 12px/1.35 system-ui; white-space:nowrap; pointer-events:none; }
      .s1826p-btn { display: inline-flex; align-items: center; gap: 4px; height: 24px; margin-left: 6px; padding: 0 10px;
        border: 1px solid rgba(31,111,235,.35); border-radius: 12px; background: rgba(31,111,235,.08); color: #1f6feb;
        font: 600 12px system-ui; white-space: nowrap; cursor: pointer; }
      .messageservice-message-editor__footer:has(.s1826p-remind) { gap:8px; flex-wrap:wrap }
      .messageservice-message-editor__footer__buttons:has(.s1826p-remind) { flex-wrap:wrap }
      .s1826p-btn.s1826p-remind { height:30px; border-radius:8px; margin:0 }
      .s1826p-equipment { margin-top:6px; white-space:normal; }
      .s1826p-equipment button { margin:2px 0; padding:5px 9px; font:500 12px system-ui; background:#eef4ff; color:#155bd1; border-radius:12px; border:1px solid #bcd3ff; cursor:pointer; }
      .s1826p-equipment button:disabled { background:#f3f4f6; color:#777; border-color:#ddd; cursor:default; }
      .s1826p-equipment [role=status] { padding:8px; margin-top:5px; background:#f5f8fc; border-radius:9px; color:#25395a; font:13px/1.5 system-ui; white-space:pre-line; }
      .s1826p-request { display:inline-block; padding:4px 10px; border:1px solid #bcd3ff; border-radius:12px;
        background:#eef4ff; color:#155bd1; cursor:pointer; font:500 12px system-ui; margin:4px 0; }
      .s1826p-request:hover { background:#dceaff; }
      .s1826p-message-copy:has(+ .s1826p-request) { display:inline-block; margin-right:6px; }
      .s1826p-message-copy { display:block; margin:4px 0 2px; padding:3px 9px; border:1px solid currentColor; border-radius:8px;
        background:transparent; color:inherit; font:500 12px/1.35 system-ui; opacity:.8; cursor:pointer; user-select:none; }
      .s1826p-message-copy:hover,.s1826p-message-copy:focus-visible { opacity:1; background:#80808022; }
      .s1826p-btn:hover { background: rgba(31,111,235,.16); }
    ` + DEALS_CSS);
    let ui = null;
    const panel = () => ui || ((ui = createBitrixPanel()) && shield(ui.panel), ui);
    let bk = null;
    const bookings = () => bk || (bk = createBookingsPanel());

    const syncClose = installLineClose();
    const inject = () => {
      syncClose();
      syncDealReminders();
      injectClientCopy();
      // Старую плавающую кнопку удаляем: URL сделки сохраняется при переходах Bitrix.
      document.getElementById('s1826-parking-deal-open')?.remove();
      for (const row of document.querySelectorAll(LINES_BUTTONS)) {
        if (row.querySelector('.s1826p-btn')) continue;
        const wrap = document.createElement('span');
        wrap.style.cssText = 'display:inline-flex;flex-wrap:wrap;gap:4px 0;min-width:0;max-width:100%';
        const icon = document.createElement('button');
        icon.type = 'button';
        icon.className = 's1826p-btn';
        icon.title = 'Оформить пропуска в Авангарде списком';
        icon.textContent = '🎫 Оформить пропуск';
        const selected = keepSelection(icon);
        icon.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); const p = panel(); if (p) p.openAt(icon, selected()); });
        const done = document.createElement('button');
        done.type = 'button';
        done.className = 's1826p-btn s1826p-done';
        done.title = 'Вставить в поле ответ «пропуск оформлен» (каждый раз другими словами). Сообщение не отправляется.';
        done.textContent = '✅ Пропуск готов';
        done.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          const scope = row.closest('.bx-imol-content-openlines, .bx-im-content-chat, [data-dialog-id]') || document.body;
          let area = null;
          for (let box = row; box; box = box.parentElement) {
            const fields = [...box.querySelectorAll('textarea:not([disabled]):not([readonly])')]
              .filter(field => field.getClientRects().length && !field.closest('dialog, .s1826p-panel'));
            if (fields.length || box === scope) {
              if (fields.length === 1 && (box !== document.body || fields[0].closest('.bx-imol-textarea, .bx-im-textarea'))) area = fields[0];
              break;
            }
          }
          insertPassReply(area, done, false);
        });
        const bookingsBtn = document.createElement('button');
        bookingsBtn.type = 'button';
        bookingsBtn.className = 's1826p-btn s1826p-bookings';
        bookingsBtn.title = 'Бронирования на этом клиенте: даты, залы, суммы, стадии';
        bookingsBtn.textContent = '📅 Брони клиента';
        bookingsBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); const p = bookings(); if (p) p.openAt(bookingsBtn); });
        const gear = document.createElement('button');
        gear.type = 'button';
        gear.className = 's1826p-btn s1826p-gear';
        gear.textContent = '💡 Добавить оборудование';
        gear.addEventListener('click', () => openGear(gear));
        wrap.append(icon, done, bookingsBtn, gear);
        shield(wrap);
        row.appendChild(wrap);
      }
      // Диалог открыт не во вкладке «Линии» (там нет ряда кнопок) — «Брони клиента» плавающей кнопкой
      let float = document.getElementById('s1826p-float');
      const noRow = !document.querySelector(LINES_BUTTONS);
      if (noRow && dialogKey() && document.querySelector('a.bx-im-attach-link__link[href*="/crm/deal/details/"]')) {
        if (!float) {
          float = document.createElement('button');
          float.id = 's1826p-float';
          float.type = 'button';
          float.className = 's1826p-btn s1826p-bookings';
          float.style.cssText = 'position:fixed;right:24px;bottom:96px;z-index:9998;margin:0;height:28px;background:#fff;box-shadow:0 2px 8px #0003';
          float.textContent = '📅 Брони клиента';
          float.title = 'Бронирования на этом клиенте: даты, залы, суммы, стадии';
          float.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); const p = bookings(); if (p) p.openAt(float); });
          document.body.appendChild(shield(float));
        }
      } else if (float) { float.remove(); float = null; }
      // Ушли из линий — панель закрываем (если она не работает)
      if (ui && !ui.running && !document.querySelector(LINES_BUTTONS)) ui.panel.classList.remove('open');
      if (ui && !ui.running && ui.panel.classList.contains('open')) {
        if (ui.chat !== dialogKey()) ui.panel.classList.remove('open');
        else ui.syncRentals?.();
      }
      if (bk && noRow && !float) bk.panel.classList.remove('open');
      // Сменился диалог — панель броней показывает уже нового клиента
      if (bk && bk.panel.classList.contains('open') && bk.key !== dialogKey()) bk.load();
      annotateDealLinks();
    };
    inject();
    syncLineCopy(panel);
    let scheduled = false, linesChanged = false;
    const relevant = LINE_TEXT + ', .bx-im-chat-header__info, ' + LINES_BUTTONS + ', .bx-imol-content-openlines, .bx-imol-content-openlines__container';
    new MutationObserver(records => {
      linesChanged ||= records.some(record => {
        const node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        if (node?.closest(relevant)) return true;
        return [...record.addedNodes, ...record.removedNodes].some(n => n.nodeType === 1 &&
          (n.matches(relevant) || n.querySelector(relevant)));
      });
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        if (linesChanged) { linesChanged = false; syncLineCopy(panel); }
        inject();
      });
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function syncDealReminders() {
    const deal = /\/crm\/deal\/details\/\d+(?:\/|$)/i.test(location.pathname);
    if (!deal) {
      document.querySelectorAll('.s1826p-remind').forEach(button => button.remove());
      return;
    }
    const inputSelector = ':is([data-test-role="message-text-input"], .messageservice-message-editor__content__body) :is([contenteditable="true"], textarea:not(:disabled):not([readonly]))';
    for (const editor of document.querySelectorAll('.messageservice-message-editor')) {
      const row = editor.querySelector('.messageservice-message-editor__footer__buttons');
      if (!row) continue;
      const fields = editor.querySelectorAll(inputSelector);
      const old = row.querySelector('.s1826p-remind');
      if (fields.length !== 1) { old?.remove(); continue; }
      if (old) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 's1826p-btn s1826p-remind';
      button.textContent = '🔔 Напомнить о пропусках';
      button.title = 'Вставить напоминание без отправки. Повторное нажатие меняет формулировку.';
      button.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        const active = editor.querySelectorAll(inputSelector);
        if (active.length === 1 && active[0].getClientRects().length) insertPassReply(active[0], button, true);
      };
      row.append(button);
    }
  }

  // Редактор CRM хранит текст в Lexical. Сохраняем узлы черновика и подстановки клиента.
  function insertDealText(field, last, text) {
    const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    const lexical = page.BX?.UI?.Lexical?.Core;
    const editor = lexical?.getNearestEditorFromDOMNode?.(field) || field.__lexicalEditor;
    if (!lexical || !editor?.isEditable() || editor.getRootElement() !== field) return false;
    let inserted = false;
    editor.update(() => {
      const paragraph = lexical.$getRoot().getLastChild();
      if (!lexical.$isParagraphNode(paragraph)) return;
      const end = paragraph.getLastChild();
      if (last && lexical.$isTextNode(end) && end.getTextContent() === last) {
        end.setTextContent(text);
      } else {
        if (end && !lexical.$isLineBreakNode(end) && paragraph.getTextContent()) {
          paragraph.append(lexical.$createLineBreakNode());
        }
        paragraph.append(lexical.$createTextNode(text));
      }
      paragraph.selectEnd();
      inserted = true;
    }, { discrete: true });
    return inserted;
  }

  const PASS_REMINDERS = [
    'Здравствуйте! Напоминаем про пропуска в студию. Пришлите, пожалуйста, имена и фамилии всех участников съёмки. Если нужна парковка, укажите полный госномер с регионом.',
    'Здравствуйте! Чтобы мы успели оформить пропуска к вашему приезду, пришлите, пожалуйста, имя и фамилию каждого гостя. Для парковки понадобится полный номер машины с регионом.',
    'Здравствуйте! Ждём от вас список участников съёмки для оформления пропусков. Укажите, пожалуйста, имена и фамилии, а если нужна парковка — полные госномера машин с регионами.',
    'Здравствуйте! Напомним, что для входа в студию нужны пропуска. Пришлите, пожалуйста, имена и фамилии всех, кто придёт. Если планируете парковаться у нас, добавьте госномер с буквами и регионом.',
    'Добрый день! Пришлите, пожалуйста, имена и фамилии всех участников съёмки, чтобы мы заранее оформили пропуска. Если нужна парковка, добавьте полный госномер с регионом.',
    'Добрый вечер! Напоминаем про оформление пропусков. Пришлите, пожалуйста, имя и фамилию каждого участника съёмки и, если нужна парковка, полный номер автомобиля с регионом.'
  ];
  const draftReplies = new WeakMap();
  let lastRunCount = 1; // число гостей в последнем запуске
  async function insertPassReply(area, button, reminder) {
    const pool = reminder ? PASS_REMINDERS : (lastRunCount > 1 ? DONE_MANY : DONE_ONE);
    const key = reminder ? location.pathname : dialogKey();
    const previous = draftReplies.get(area || button);
    const last = previous?.key === key ? previous.text : '';
    const text = pickDoneMessage(donePool(pool, new Date().getHours()), last);
    if (reminder && area?.isContentEditable) {
      try {
        if (insertDealText(area, last, text)) {
          draftReplies.set(area, { key, text });
          return;
        }
      } catch (_) { /* недоступен редактор страницы */ }
      area = null;
    }
    if (!area) {
      draftReplies.set(button, { key, text });
      try {
        await navigator.clipboard.writeText(text);
        button.title = 'Ответ скопирован, вставьте ⌘V / Ctrl+V';
        showCopied(button, text);
      } catch {
        button.title = 'Не удалось скопировать ответ';
        if (reminder) window.prompt('Скопируйте напоминание вручную', text);
      }
      return;
    }
    draftReplies.set(area, { key, text });
    const value = placeDoneMessage(area.value, last, text);
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, value);
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
    area.setSelectionRange(value.length, value.length);
  }

  // ── Bitrix24: брони клиента рядом со сделками и панель «Бронирования на этом клиенте» ─────

  // REST портала (BX.rest) живёт в мире страницы: мост через события, код вставляем тегом <script> один раз
  let restBridge = null;
  function bitrixRest(method, params) {
    if (!restBridge) {
      restBridge = { seq: 0, waiting: new Map() };
      window.addEventListener('s1826-rest-reply', (e) => {
        try {
          const { id, result, error } = JSON.parse(e.detail);
          const w = restBridge.waiting.get(id);
          if (!w) return;
          restBridge.waiting.delete(id);
          if (!error) return w.resolve(result);
          const reason = /изменения цены/i.test(error) ? 'price' : /ACCESS_DENIED|недостаточно прав|access denied/i.test(error) ? 'rights'
            : /QUERY_LIMIT_EXCEEDED/i.test(error) ? 'limit' : /METHOD_NOT_FOUND/i.test(error) ? 'method' : undefined;
          w.reject(Object.assign(new Error('Битрикс не выполнил запрос.'), { issue: 'bitrix_error', reason }));
        } catch (err) { /* чужое событие */ }
      });
      const tag = document.createElement('script');
      tag.textContent = `(function () {
        window.addEventListener('s1826-rest', function (e) {
          var q = JSON.parse(e.detail);
          var reply = function (r) { window.dispatchEvent(new CustomEvent('s1826-rest-reply', { detail: JSON.stringify(r) })); };
          try {
            BX.rest.callMethod(q.method, q.params, function (res) {
              var err = res.error && res.error();
              reply(err ? { id: q.id, error: String((err.ex && err.ex.error) || err.error || '') + ' ' + String((err.ex && err.ex.error_description) || err.error_description || err) } : { id: q.id, result: res.data() });
            });
          } catch (ex) { reply({ id: q.id, error: String(ex && ex.message || ex) }); }
        });
      })();`;
      (document.head || document.documentElement).appendChild(tag);
      tag.remove();
    }
    return new Promise((resolve, reject) => {
      const id = ++restBridge.seq;
      restBridge.waiting.set(id, { resolve, reject });
      window.dispatchEvent(new CustomEvent('s1826-rest', { detail: JSON.stringify({ id, method, params }) }));
      setTimeout(() => { if (restBridge.waiting.delete(id)) reject(Object.assign(new Error('Битрикс не ответил.'), { issue: 'bitrix_timeout' })); }, 15000);
    });
  }

  const dealCache = new Map(); // id → { at, summary }
  const DEAL_TTL = 120000;

  /** Сделки по фильтру → сводки (с кэшем по id). */
  async function loadDeals(filter) {
    const deals = await bitrixRest('crm.deal.list', { filter, order: { ID: 'DESC' }, select: DEAL_SELECT });
    const today = isoDate(new Date());
    const list = (deals || []).map((d) => dealSummary(d, today));
    for (const s of list) dealCache.set(s.id, { at: Date.now(), summary: s });
    return list;
  }

  const DEALS_CSS = `
    .s1826p-deal { margin-left: 6px; color: #6b7280; font-size: 12px; white-space: nowrap; }
    .s1826p-deal.today { color: #1a7f37; font-weight: 600; }
    .s1826p-deal.future { color: #1f6feb; }
    .s1826p-deal.cancelled { text-decoration: line-through; color: #9ca3af; }
    .s1826p-bk { width: 400px; }
    .s1826p-bk .pills { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: #eef1f4; }
    .s1826p-bk .pills button { padding: 3px 10px; border: 0; border-radius: 6px; background: transparent; color: #2b2f36;
      font: 12px -apple-system, system-ui; cursor: pointer; }
    .s1826p-bk .pills button.active { background: #fff; box-shadow: 0 1px 2px #0000001f; font-weight: 600; }
    .s1826p-bk .list { display: flex; flex-direction: column; gap: 6px; overflow: auto; height: min(340px, 55vh); align-content: flex-start; }
    .s1826p-bk .card { padding: 8px 10px; border-radius: 10px; background: #f6f8fa; border: 1px solid #eef1f4; }
    .s1826p-bk .card.today { background: #ecfdf3; border-color: #b7ebc6; }
    .s1826p-bk .card.past { opacity: .6; }
    .s1826p-bk .card.cancelled { opacity: .5; }
    .s1826p-bk .when { font-weight: 700; font-size: 14px; }
    .s1826p-bk .meta { font-size: 12px; color: #4b5563; margin-top: 2px; }
    .s1826p-bk .acts { display: flex; gap: 6px; margin-top: 6px; }
    .s1826p-bk .acts a, .s1826p-bk .acts button { display: inline-block; padding: 3px 9px; border: 0; border-radius: 6px;
      background: #eef1f4; color: #2b2f36; font: 12px -apple-system, system-ui; text-decoration: none; cursor: pointer; }
    .s1826p-bk .acts a:hover, .s1826p-bk .acts button:hover { background: #e2e6eb; }
  `;

  /** Рядом с каждой ссылкой «Аренда №…» в сообщении «Сделка прикреплена к диалогу» — дата, время, зал, сумма, стадия. */
  let annotating = false;
  async function annotateDealLinks() {
    if (annotating) return;
    const links = [...document.querySelectorAll('a.bx-im-attach-link__link[href*="/crm/deal/details/"]')]
      .filter((a) => !(a.nextElementSibling && a.nextElementSibling.classList.contains('s1826p-deal')));
    if (!links.length) return;
    annotating = true;
    try {
      const idOf = (a) => (/\/deal\/details\/(\d+)/.exec(a.getAttribute('href')) || [])[1];
      const need = [...new Set(links.map(idOf).filter((id) => id && !(dealCache.get(id) && Date.now() - dealCache.get(id).at < DEAL_TTL)))];
      if (need.length) await loadDeals({ ID: need });
      for (const a of links) {
        if (a.nextElementSibling && a.nextElementSibling.classList.contains('s1826p-deal')) continue;
        const c = dealCache.get(idOf(a));
        if (!c) continue;
        const span = document.createElement('span');
        span.className = `s1826p-deal ${c.summary.cancelled ? 'cancelled' : c.summary.when}`;
        span.textContent = `· ${dealLine(c.summary)}`;
        a.after(span);
      }
    } catch (e) { /* Bitrix не ответил — попробуем при следующей перемене */ }
    annotating = false;
  }

  /** Контакт открытого диалога: ссылка «Контактная информация сохранена…», иначе — через imopenlines.dialog.get. */
  async function dialogContactId() {
    const link = [...document.querySelectorAll('a.bx-im-attach-link__link[href*="/crm/contact/details/"]')].pop();
    const fromLink = link && (/\/contact\/details\/(\d+)/.exec(link.getAttribute('href')) || [])[1];
    if (fromLink) return fromLink;
    const chat = (/IM_DIALOG=chat(\d+)/.exec(location.href) || [])[1];
    if (!chat) return null;
    const d = await bitrixRest('imopenlines.dialog.get', { CHAT_ID: chat });
    const m = /CONTACT\|(\d+)/.exec(`${(d && d.entity_data_2) || ''} ${(d && d.entity_data_1) || ''}`);
    return m && m[1] !== '0' ? m[1] : null;
  }

  /**
   * Bitrix ловит нажатия мыши вне окна мессенджера и переключает диалог на первый в списке.
   * Наши панели и кнопки не отдают ему эти события.
   */
  const SHIELD_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'touchstart', 'touchend'];
  function shield(el) {
    for (const t of SHIELD_EVENTS) el.addEventListener(t, (e) => e.stopPropagation());
    return el;
  }

  /** Ключ открытого диалога — чтобы панель броней не показывала прошлого клиента. */
  const dialogKey = () => (/IM_DIALOG=([^&#]+)/.exec(location.href) || [])[1] || '';

  /** Имя клиента: текст ссылки на контакт в чате, иначе заголовок диалога. */
  function dialogClientName() {
    const link = [...document.querySelectorAll('a.bx-im-attach-link__link[href*="/crm/contact/details/"]')].pop();
    const fromLink = link && textOf(link).trim();
    if (fromLink) return fromLink.slice(0, 60);
    const head = document.querySelector('.bx-im-chat-header__title, .bx-im-dialog-header__title, .bx-im-chat-title__text');
    return head ? textOf(head).trim().slice(0, 60) : '';
  }

  function createBookingsPanel() {
    if (document.getElementById('s1826p-bk')) return null;
    const panel = document.createElement('div');
    panel.className = 's1826p s1826p-bk';
    panel.id = 's1826p-bk';
    panel.innerHTML = `
      <h3><span class="title">Бронирования на этом клиенте</span><button class="close" title="Свернуть">✕</button></h3>
      <div class="row" style="align-items:center;justify-content:space-between">
        <span class="pills"><button data-f="upcoming" class="active">Предстоящие</button><button data-f="all">Все</button></span>
        <span class="pills"><button data-f="reload" title="Обновить">↻</button></span>
      </div>
      <div class="hint status" role="status"></div>
      <div class="list"></div>`;
    document.body.appendChild(shield(panel));
    const ui = { panel, list: panel.querySelector('.list'), status: panel.querySelector('.status'), title: panel.querySelector('.title'),
      filter: 'upcoming', deals: [], key: '' };
    panel.querySelector('.close').addEventListener('click', () => panel.classList.remove('open'));

    const render = () => {
      ui.list.innerHTML = '';
      const shown = ui.filter === 'all' ? ui.deals : ui.deals.filter((d) => d.when === 'today' || d.when === 'future');
      ui.status.textContent = ui.deals.length
        ? `${shown.length} из ${ui.deals.length}${ui.filter === 'upcoming' && shown.length < ui.deals.length ? ' · прошедшие — во «Все»' : ''}`
        : ui.status.textContent;
      for (const d of shown) {
        const card = document.createElement('div');
        card.className = `card ${d.cancelled ? 'cancelled' : d.when}`;
        const when = document.createElement('div');
        when.className = 'when';
        when.textContent = `${d.date || 'без даты'}${d.time ? ` · ${d.time}` : ''}${d.when === 'today' ? ' · сегодня' : ''}`;
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.textContent = [d.hall, d.branch, d.sum, d.due && `остаток ${d.due}`, d.stage].filter(Boolean).join(' · ');
        const acts = document.createElement('div');
        acts.className = 'acts';
        const open = document.createElement('a');
        open.href = `/crm/deal/details/${d.id}/`;
        open.target = '_blank';
        open.textContent = d.title;
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.textContent = 'Скопировать';
        copy.title = 'Скопировать дату, время и зал';
        copy.addEventListener('click', async () => {
          const value = `${d.date} ${d.time}, ${d.hall}`.trim();
          try {
            await navigator.clipboard.writeText(value);
            copy.textContent = 'Скопировано';
            showCopied(copy, value);
          } catch { copy.textContent = 'Не удалось скопировать'; }
          setTimeout(() => { copy.textContent = 'Скопировать'; }, 1500);
        });
        acts.append(open, copy);
        card.append(when, meta, acts);
        ui.list.appendChild(card);
      }
    };

    ui.load = async () => {
      const key = dialogKey();
      ui.key = key;
      const trace = beginDiagnostic(panel, 'bookings');
      const current = () => ui.key === key && diagnostics.get(panel) === trace;
      ui.deals = [];
      const name = dialogClientName();
      ui.title.textContent = name ? `Бронирования: ${name}` : 'Бронирования на этом клиенте';
      ui.status.textContent = 'Загружаю брони…';
      ui.list.innerHTML = '';
      try {
        const contact = await dialogContactId();
        if (!current()) return;
        if (!contact) { ui.status.textContent = 'К диалогу не привязан контакт.'; return; }
        const deals = sortDeals(await loadDeals({ CONTACT_ID: contact }));
        if (!current()) return; // диалог сменился или запрошено обновление
        ui.deals = deals;
        if (!ui.deals.length) ui.status.textContent = 'У клиента нет броней';
        render();
      } catch (e) {
        if (!current()) return;
        ui.status.textContent = 'Не удалось загрузить брони. Попробуйте ещё раз.';
        offerDiagnostic(panel, e.issue || 'lookup_failed');
      }
    };

    panel.querySelectorAll('.pills button').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.f === 'reload') { ui.load(); return; }
      ui.filter = b.dataset.f;
      panel.querySelectorAll('.pills button[data-f="upcoming"], .pills button[data-f="all"]').forEach((x) => x.classList.toggle('active', x === b));
      render();
    }));

    ui.openAt = (anchor) => {
      if (panel.classList.contains('open')) { panel.classList.remove('open'); return; }
      panel.classList.add('open');
      const r = anchor.getBoundingClientRect();
      const left = Math.max(8, Math.min(r.left, window.innerWidth - panel.offsetWidth - 8));
      Object.assign(panel.style, { left: `${left}px`, right: 'auto', top: 'auto', bottom: `${Math.max(8, window.innerHeight - r.top + 8)}px` });
      ui.load();
    };
    return ui;
  }

  function commentPlan(deal, id, day, labels) {
    if (String(deal?.ID) !== id || !Object.hasOwn(deal, 'COMMENTS') ||
        (deal.COMMENTS != null && typeof deal.COMMENTS !== 'string')) throw new Error('Не удалось прочитать комментарий брони');
    if (String(deal.UF_CRM_1726582733243) !== '111') throw new Error('Для пропусков нужна бронь на Павелецкой');
    if (bxDateTime(deal.UF_CRM_DATETIME_START)?.iso !== day || deal.STAGE_SEMANTIC_ID === 'F' ||
        /^(?:C\d+:)?(LOSE|APOLOGY)$/.test(deal.STAGE_ID)) throw new Error('Бронь отменена или дата не совпадает с пропусками');
    const before = deal.COMMENTS ?? '';
    const plain = before.replace(/<br\b[^>]*>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ');
    const cars = new Set();
    const words = plain.replace(new RegExp(PLATE_IN_TEXT.source, 'gi'), (match, prefix) => {
      const p = parsePlate(match);
      if (p) cars.add(plateKey(p.number, p.region));
      return prefix;
    });
    const people = new Set(words.split(/[\n,;]+/).map(line => normalize(line.replace(/·/g, ' '))));
    const lines = [];
    for (const label of labels) {
      const { name, plate } = splitLabel(label);
      if (!NAME_LIKE.test(name)) throw new Error('Проверьте имя в списке');
      const key = normalize(name);
      const car = plate && plateKey(plate.number, plate.region);
      if (key !== 'машина' && !people.has(key)) { people.add(key); lines.push(name); }
      if (car && !cars.has(car)) { cars.add(car); lines.push(car); }
    }
    const sep = /<(?:br|p|div|span|b|strong|a)\b/i.test(before) ? '<br>' : '\n';
    return { before, lines, after: before + (lines.length && before ? sep : '') + lines.join(sep) };
  }

  async function appendComment(rest, id, day, labels, preview, valid) {
    const current = commentPlan(await rest('crm.deal.get', { id }), id, day, labels);
    if (!current.lines.length) return 0;
    if (!valid() || current.before !== preview.before || current.after !== preview.after)
      throw new Error('Диалог или комментарий изменился. Повторите просмотр.');
    try {
      await rest('crm.deal.update', { id, fields: { COMMENTS: current.after } });
    } catch { /* даже при потере ответа проверяем запись, не повторяя её */ }
    const saved = await rest('crm.deal.get', { id }).catch(() => null);
    if (String(saved?.ID) !== id || saved.COMMENTS !== current.after)
      throw Object.assign(new Error('Не удалось подтвердить сохранение. Проверьте комментарий брони №' + id + ' вручную.'), { issue: 'comment_unconfirmed' });
    return current.lines.length;
  }

  function rentalIds(anchor) {
    if (!anchor?.isConnected || !anchor.getClientRects().length) return [];
    const scope = anchor.closest('.bx-im-dialog-chat__container, .bx-im-content-chat__container, .bx-im-content-chat, .bx-imol-content-openlines, [data-dialog-id]') || document;
    const ids = new Set();
    for (const a of scope.querySelectorAll('a[href*="/crm/deal/details/"]')) {
      if (!a.getClientRects().length || a.closest('[aria-hidden=true], .s1826p') || a.origin !== location.origin) continue;
      const match = /^\/crm\/deal\/details\/(\d+)\/?$/.exec(a.pathname);
      if (match && (a.classList.contains('bx-im-attach-link__link') || /аренда/i.test(a.textContent))) ids.add(match[1]);
    }
    return [...ids];
  }

  function ordinaryContext(anchor) {
    const scope = anchor.closest('.bx-im-content-chat__container, [data-dialog-id]') || document;
    const contacts = new Set([...scope.querySelectorAll('a[href*="/crm/contact/details/"]')]
      .filter(a => a.origin === location.origin && a.getClientRects().length && !a.closest('[aria-hidden=true]'))
      .map(a => /^\/crm\/contact\/details\/([1-9]\d*)\/?$/.exec(a.pathname)?.[1]).filter(Boolean));
    const title = scope.querySelector('.bx-im-elements-editable-chat-title__wrap, .bx-im-chat-title__text, .bx-im-dialog-header__title');
    const ids = rentalIds(anchor);
    const contact = contacts.size > 1 ? null : [...contacts][0] || '';
    const identity = JSON.stringify([dialogKey(), scope.dataset?.dialogId, title?.textContent.trim(), contact]);
    return { contact, ids, identity, key: JSON.stringify([identity, ids]) };
  }

  function ordinaryPicker(list, note, changed) {
    let state;
    const current = item => !!item && state === item && item.anchor.isConnected &&
      !butlerChat(item.anchor) && item.key === ordinaryContext(item.anchor).key;
    function reset() {
      state = null;
      list.value = '';
      list.replaceChildren();
      note.parentElement.querySelector(':scope > .s1826-diagnostic')?.remove();
    }
    async function load(anchor, day) {
      const context = ordinaryContext(anchor);
      if (state?.day === day && state?.anchor === anchor && state.key === context.key) return;
      reset();
      const item = state = { anchor, day, key:context.key };
      changed();
      if (!day) { note.textContent = 'Выберите дату пропуска.'; return; }
      note.textContent = 'Ищу брони клиента на ' + humanDate(day) + '…';
      const valid = () => current(item);
      const chat = /^chat(\d+)$/.exec(dialogKey());
      const contact = chat ? bitrixRest('imopenlines.dialog.get', { CHAT_ID:chat[1] }).then(data => {
        const id = /CONTACT\|([1-9]\d*)/.exec([data?.entity_data_2, data?.entity_data_1].join(' '))?.[1];
        return context.contact === null || (id && context.contact && id !== context.contact) ? null : id || context.contact;
      }).catch(() => null) : context.contact;
      try {
        const [rows, id] = await Promise.all([dayRentals(day, valid), contact]);
        if (!valid()) return;
        const linked = rows.filter(r => context.ids.includes(r.id));
        const matched = id ? rows.filter(r => r.contact === id) : [];
        const first = new Set([...matched, ...linked]);
        const unique = first.size === 1 && (id ? matched.length === 1 : id !== null && context.ids.length === 1);
        list.value = unique ? [...first][0].id : '';
        note.textContent = !rows.length ? 'На Павелецкой нет активных броней на эту дату.' :
          unique ? (id ? 'Совпали контакт и дата.' : 'Совпали ссылка из чата и дата.') :
          first.size ? 'Проверьте брони в начале списка и выберите нужную.' :
          'Совпадений нет. Выберите бронь вручную.';
        for (const row of new Set([...first, ...rows])) {
          const card = document.createElement('button');
          card.type = 'button';
          card.textContent = ['Аренда №' + row.id, row.time, row.group,
            matched.includes(row) ? 'Контакт' : linked.includes(row) ? 'Из чата' : ''].filter(Boolean).join(' · ');
          card.setAttribute('aria-pressed', String(row.id === list.value));
          card.onclick = () => {
            if (list.inert || !valid()) return;
            list.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
            card.setAttribute('aria-pressed', 'true');
            list.value = row.id;
            note.textContent = 'Выбрана бронь №' + row.id + ' · ' + humanDate(day);
            changed();
          };
          list.append(card);
        }
        list.scrollTop = 0;
        changed();
      } catch (error) {
        if (!valid()) return;
        note.textContent = 'Не удалось загрузить брони.';
        offerDiagnostic(note.parentElement, error.issue || 'lookup_failed');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Загрузить ещё раз';
        retry.onclick = () => { if (valid() && !list.inert) { reset(); load(anchor, day); } };
        list.append(retry);
      }
    }
    return { reset, load, valid: (id, day) => !!id && current(state) && state.day === day && list.value === id };
  }

  function fillRentals(select, ids) {
    const signature = JSON.stringify(ids.map(id => [id, dealCache.get(id)?.at]));
    if (select.dataset.ids === signature) return false;
    select.dataset.ids = signature;
    const old = select.value;
    select.replaceChildren();
    for (const id of ids) {
      const summary = dealCache.get(id)?.summary;
      const card = document.createElement('button');
      card.type = 'button';
      card.textContent = 'Аренда №' + id + (summary ? ' · ' + dealLine(summary) : '');
      card.setAttribute('aria-pressed', String(id === old));
      card.onclick = () => {
        if (select.inert || !select.contains(card)) return;
        select.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
        card.setAttribute('aria-pressed', 'true');
        select.value = id;
        select.onchange?.();
      };
      select.append(card);
    }
    select.value = ids.includes(old) ? old : '';
    return true;
  }

  function savePassComment(id, day, labels, preview, valid) {
    const save = () => appendComment(bitrixRest, id, day, labels, preview, valid);
    return navigator.locks ? navigator.locks.request('s1826-comment-' + id, save) : save();
  }

  function butlerChat(anchor) {
    const title = anchor?.closest('.bx-im-content-chat__container')
      ?.querySelector('.bx-im-chat-header__info .bx-im-elements-editable-chat-title__wrap, .bx-im-chat-header__info .bx-im-chat-title__text');
    return !!title?.getClientRects().length && /^Дворецкий\s*[-–—]\s*Открытая линия$/i.test(textOf(title));
  }

  async function dayRentals(day, current) {
    const start = Date.parse(day + 'T00:00:00+03:00');
    const filter = { UF_CRM_1726582733243: '111', '>=UF_CRM_DATETIME_START': new Date(start).toISOString(),
      '<UF_CRM_DATETIME_START': new Date(start + 86400000).toISOString() };
    const rows = new Map();
    for (let offset = 0; offset < 1000 && current(); offset += 50) {
      const page = await bitrixRest('crm.deal.list', { filter, order: { ID: 'ASC' }, start: offset,
        select: [...DEAL_SELECT, 'CONTACT_ID', 'STAGE_SEMANTIC_ID'] });
      if (!Array.isArray(page)) throw new Error('Не удалось получить расписание.');
      for (const deal of page) {
        if (String(deal.UF_CRM_1726582733243) !== '111') continue;
        const row = dealSummary(deal, day);
        row.contact = String(deal.CONTACT_ID || '');
        const hall = /зал\s*(\d{2,3})(?!\d)/i.exec(row.hall || row.title);
        row.group = hall ? 'Зал ' + hall[1] : row.hall || 'Зал не указан';
        if (/^\d+$/.test(row.id) && row.iso === day && !row.cancelled && deal.STAGE_SEMANTIC_ID !== 'F') rows.set(row.id, row);
      }
      if (page.length < 50) return sortDeals([...rows.values()]).sort((a, b) => {
        const rank = name => /^Зал (\d+)$/.exec(name)?.[1] || 0;
        return rank(b.group) - rank(a.group) || a.group.localeCompare(b.group, 'ru', { numeric:true });
      });
    }
    if (current()) throw new Error('Слишком много броней за день.');
    return [];
  }

  function installCommentAction(ui) {
    const before = document.createElement('section');
    before.className = 'append-pass pre-comment';
    before.innerHTML = '<label><input type="checkbox"> Добавить в комментарий к брони</label>' +
      '<div hidden class="pass-agenda" role="group" aria-label="Бронь до оформления"></div><div hidden class="hint"></div>';
    const enabled = before.querySelector('input');
    const target = before.querySelector('.pass-agenda');
    const hint = before.querySelector('.hint');
    ui.summary.before(before);
    const agenda = document.createElement('div');
    agenda.className = 'pass-agenda';
    agenda.hidden = true;
    hint.setAttribute('role', 'status');
    hint.after(agenda);
    let calendar = null;
    const result = document.createElement('div');
    result.className = 'hint';
    result.setAttribute('role', 'status');
    result.hidden = true;
    hint.before(result);
    ui.openRequest = request => {
      enabled.checked = true;
      hint.hidden = false;
      showDay(request.day, request);
    };
    const currentDay = state => calendar === state && enabled.checked && ui.from.value === state.day &&
      ui.chat === dialogKey() && butlerChat(ui.anchor);
    async function showDay(day, request = null) {
      result.hidden = true;
      const state = calendar = { day, id: '' };
      const current = () => currentDay(state);
      target.hidden = true;
      target.value = '';
      agenda.hidden = false;
      agenda.replaceChildren();
      ui.refresh();
      if (!day) { hint.textContent = 'Выберите дату пропуска.'; return; }
      hint.textContent = 'Загружаю брони на ' + humanDate(day) + '…';
      try {
        const rows = await dayRentals(day, current);
        if (!current()) return;
        hint.textContent = 'Павелецкая · ' + humanDate(day) + (rows.length ? ' · Выберите бронь (' + rows.length + ')' : ' · Нет активных броней.');
        let match;
        if (request && rows.length) {
          hint.textContent = 'Сверяю телефон · ' + (request.hall || 'Павелецкая') + '…';
          match = await matchButler(rows, request, bitrixRest, current);
          if (!current()) return;
          result.hidden = false;
          result.textContent = 'Заявка №' + request.number + ' · ' + request.name + '. ' + match.message;
          hint.textContent = 'Павелецкая · ' + humanDate(day) + ' · Выберите бронь';
        }
        let group;
        for (const row of rows) {
          if (group !== row.group) {
            group = row.group;
            const heading = document.createElement('div');
            heading.className = 'hall';
            heading.textContent = group;
            agenda.append(heading);
          }
          const card = document.createElement('button');
          card.type = 'button';
          card.setAttribute('aria-pressed', 'false');
          const line = document.createElement('strong');
          line.textContent = row.time;
          card.setAttribute('aria-label', [row.group, row.time, '№' + row.id, row.title].join(' · '));
          card.append(line, ' · ', row.title.includes(row.id) ? row.title : '№' + row.id + ' · ' + row.title);
          if (match?.matches.some(m => m.id === row.id)) card.append(' · ✓ Телефон');
          card.onclick = () => {
            if (ui.running || !current()) return;
            agenda.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
            card.setAttribute('aria-pressed', 'true');
            state.id = row.id;
            hint.textContent = [humanDate(day), row.group, row.time, '№' + row.id].join(' · ');
            ui.refresh();
          };
          agenda.append(card);
          if (row.id === match?.selected) {
            card.onclick();
            agenda.scrollTop = Math.max(0, card.offsetTop - agenda.offsetTop - 30);
          }
        }
      } catch (error) {
        if (!current()) return;
        hint.textContent = error.message;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Загрузить ещё раз';
        retry.onclick = () => { if (!ui.running && current()) showDay(day, request); };
        agenda.append(retry);
      }
    }
    ui.needsTarget = () => enabled.checked && !ui.commentId();
    ui.lockTarget = running => { enabled.disabled = target.inert = running;
      agenda.inert = running; };
    const ordinary = ordinaryPicker(target, hint, () => ui.refresh());
    ui.resetTarget = () => {
      ordinary.reset();
      enabled.checked = false;
      target.value = '';
      calendar = null;
      result.hidden = true;
      agenda.replaceChildren();
      agenda.hidden = target.hidden = hint.hidden = true;
      ui.refresh();
    };
    function syncTarget() {
      if (!enabled.checked || ui.running) return;
      if (ui.chat === dialogKey() && butlerChat(ui.anchor)) {
        if (!calendar) ordinary.reset();
        if (calendar?.day !== ui.from.value) showDay(ui.from.value);
        return;
      }
      if (calendar) return ui.resetTarget();
      if (ui.chat === dialogKey()) ordinary.load(ui.anchor, ui.from.value);
      else ordinary.reset();
    }
    enabled.onchange = () => {
      if (!enabled.checked) return ui.resetTarget();
      target.hidden = hint.hidden = false;
      syncTarget();
    };
    ui.from.addEventListener('change', syncTarget);
    ui.panel.querySelectorAll('.days button').forEach(b => b.addEventListener('click', syncTarget));
    ui.commentId = () => !enabled.checked ? null : calendar ? (currentDay(calendar) ? calendar.id : '') : target.value;
    ui.validTarget = id => calendar ? currentDay(calendar) && calendar.id === id :
      ordinary.valid(id, ui.from.value);
    const box = document.createElement('section');
    box.className = 'append-pass'; box.hidden = true;
    box.innerHTML = '<div class="pass-agenda" role="group" aria-label="Бронирование для комментария"></div><button type="button" class="main">Добавить имена к комментарию</button><div class="hint" role="status"></div>';
    const [select, button, note] = box.children;
    ui.status.after(box);
    let batch;
    const after = ordinaryPicker(select, note, () => { button.disabled = !select.value; });
    const valid = (item, id) => !!item && item === batch && item.key === dialogKey() &&
      (item.butler ? butlerChat(item.anchor) && rentalIds(item.anchor).includes(id) : after.valid(id, item.day));
    function options() {
      if (!batch || ui.running) return;
      if (!batch.butler) {
        if (batch.identity !== ordinaryContext(batch.anchor).identity) return ui.setBatch(null);
        if (batch.key === dialogKey() && !butlerChat(batch.anchor)) after.load(batch.anchor, batch.day);
        return;
      }
      const ids = batch.key === dialogKey() ? rentalIds(batch.anchor) : [];
      if (!fillRentals(select, ids)) return;
      button.disabled = !select.value;
      note.textContent = ids.length ? 'Добавятся только подтверждённые имена и номера. Сначала покажем список.' : 'Откройте в этом диалоге сообщение со ссылкой «Аренда №…».';
    }
    ui.syncRentals = () => { syncTarget(); options(); };
    ui.setBatch = item => {
      after.reset();
      button.disabled = true;
      batch = item && { ...item, butler: butlerChat(item.anchor), identity: ordinaryContext(item.anchor).identity };
      box.hidden = !item;
      delete select.dataset.ids;
      if (item) options();
    };
    select.onchange = () => { button.disabled = !select.value; };
    button.onclick = async () => {
      const item = batch, id = select.value;
      if (ui.running || !id || !valid(item, id)) { note.textContent = 'Проверьте выбранный диалог и бронь.'; return; }
      beginDiagnostic(box, 'comment');
      ui.setRunning(true, 'Работаю с комментарием…');
      select.inert = button.disabled = true;
      const wait = showWait(note, 'Читаю комментарий брони №' + id + '…');
      try {
        const deal = await bitrixRest('crm.deal.get', { id });
        const preview = commentPlan(deal, id, item.day, item.labels);
        wait.stop();
        if (!preview.lines.length) { note.textContent = 'Все имена и номера уже есть в комментарии.'; return; }
        if (!valid(item, id)) throw new Error('Диалог сменился. Запись отменена.');
        note.textContent = 'Проверьте дополнение к комментарию.';
        const title = 'Аренда №' + id + ' · ' + humanDate(item.day) + '\n' + dealLine(dealSummary(deal, item.day)) + '\nДобавить в конец комментария';
        if (!await ui.confirm(title, preview.lines, 'Да, добавить')) { note.textContent = 'Отменено. Комментарий не изменён.'; return; }
        note.textContent = 'Сохраняю и проверяю комментарий…';
        const count = await savePassComment(id, item.day, item.labels, preview, () => valid(item, id));
        note.textContent = count ? 'Бронь №' + id + ' · добавлено строк ' + count + '. Прежний текст сохранён.' : 'Все записи уже есть.';
        ui.log('Бронь №' + id + ' · добавлено строк ' + count);
      } catch (error) {
        note.textContent = error.message;
        if (error.issue) offerDiagnostic(box, error.issue);
      }
      finally { wait.stop(); select.inert = false; ui.setRunning(false); button.disabled = !valid(item, id); }
    };
  }

  async function manualPasses(ui, local = false) {
    if (ui.running) return;
    const { names, invalid } = parseNames(ui.area.value);
    const date = ui.from.value, key = local ? '' : dialogKey(), anchor = ui.anchor;
    if (!names.length || invalid.length || !date) return;
    const id = local ? null : ui.commentId();
    const valid = () => local || (key === dialogKey() && anchor?.isConnected && (!id || (date === ui.from.value && ui.validTarget(id))));
    if (id === '' || !valid()) { ui.summary.textContent = 'Проверьте диалог и выбор брони.'; return; }
    ui.summary.classList.remove('warning');
    beginDiagnostic(ui.panel, local ? 'local_create' : 'booking');
    ui.setRunning(true, 'Подтверждение…');
    let deal;
    let title = 'Оформить недостающие пропуска на ' + humanDate(date) + '? Уже действующие будут пропущены.';
    if (!local && safari) title += '\nSafari откроет временную вкладку Авангарда и закроет её после проверки.';
    if (id) {
      const checking = showWait(ui.summary, 'Проверяю бронь №' + id + '…');
      try {
        deal = await bitrixRest('crm.deal.get', { id });
        commentPlan(deal, id, date, names);
        if (!valid()) throw new Error('Диалог или бронь изменились');
        ui.summary.textContent = 'Бронь №' + id + ' проверена. Подтвердите действие.';
        title += '\nАренда №' + id + ' · ' + dealLine(dealSummary(deal, date)) +
          '\nВ конец комментария добавим подтверждённые имена и госномера, включая уже оформленные. При остановке — только проверенные.';
      } catch (error) {
        ui.setRunning(false);
        ui.summary.textContent = error.message.replace(/\.?$/, '.') + ' Оформление не начато.';
        if (error.issue) offerDiagnostic(ui.panel, error.issue);
        return;
      } finally { checking.stop(); }
    }
    if (!await ui.confirm(title, names, id ? 'Оформить и дополнить бронь' : 'Да, оформить')) {
      ui.setRunning(false); return;
    }
    if (!valid()) {
      ui.setRunning(false); ui.summary.textContent = 'Диалог изменился. Проверьте список.'; return;
    }
    ui.setBatch?.(null);
    if (!local) lastRunCount = names.length;
    ui.start.disabled = !local;
    ui.start.textContent = local ? 'Остановить после текущего' : 'Проверяю пропуска…';
    ui.meter.hidden = false; ui.meter.max = names.length; ui.meter.value = 0;
    const wait = showWait(ui.summary, 'Подключаюсь к Авангарду…');
    let rows = [], problem = '', stopped = false, verified = false;
    const render = (text, result) => {
      if (Array.isArray(result?.results)) rows = result.results;
      ui.meter.value = rows.length;
      const results = Object.fromEntries(rows.map(r => [r.label, r.status === 'error' ? 'err:' + r.error : r.status === 'existing' ? 'existing' : 'ok']));
      ui.showStatus(names, results);
      if (text) wait.stage(text);
    };
    render('');
    try {
      const job = { kind: 'daily-passes', from: date, labels: names, action: 'create' };
      const out = local ? await runDayPassJob(job, r => render(r.stage, r), local) : await dispatchJob(job, render, ui.panel);
      stopped = out.stopped;
      verified = out.verified;
      render('', out);
    } catch (error) {
      problem = error.message;
      if (!error.busy) offerDiagnostic(ui.panel, error.issue || 'create_failed');
    }
    finally { wait.stop(); }
    if (!problem && rows.some(r => r.status === 'error')) offerDiagnostic(ui.panel, 'unconfirmed');
    const ready = rows.filter(r => ['created', 'existing'].includes(r.status)).map(r => r.label);
    const existing = rows.filter(r => r.status === 'existing').length;
    let saved = false, commentResult = '';
    if (id && ready.length) {
      const saving = showWait(ui.summary, 'Дополняю комментарий брони №' + id + '…');
      ui.start.textContent = 'Проверяю сохранение…';
      try {
        if (!valid()) throw new Error('Диалог изменился. Запись отменена.');
        const preview = commentPlan(deal, id, date, ready);
        const count = await savePassComment(id, date, ready, preview, valid);
        saved = true;
        commentResult = 'Бронь №' + id + (count ? ' · добавлено строк ' + count + '. Прежний текст сохранён.' : ' · все записи уже есть.');
      } catch (error) {
        commentResult = 'Бронь №' + id + ' · ' + error.message;
        if (error.issue) offerDiagnostic(ui.panel, error.issue);
      }
      finally { saving.stop(); }
    } else if (id) commentResult = 'Комментарий к брони не изменён.';
    ui.resetTarget?.();
    ui.setRunning(false);
    ui.area.value = names.filter(n => !ready.includes(n)).join('\n');
    ui.refresh();
    ui.meter.hidden = true;
    const failed = rows.some(r => r.status === 'error');
    const unresolved = names.length - ready.length;
    const warning = Boolean(problem || failed);
    const summary = [
      problem || (failed && verified ? verificationWarning(ready.length, date) :
        failed ? 'Перед повтором проверьте пропуска в Авангарде.' :
        stopped ? 'Остановлено по вашему запросу.' : verified ? 'Авангард подтвердил оформление. Повторно не отправляли.' : ''),
      !verified && ready.length > existing && 'Оформлено: ' + (ready.length - existing),
      !verified && existing && 'Уже были: ' + existing,
      verified && unresolved && ready.length && 'Найдено: ' + ready.length,
      unresolved && (ready.length || verified) && 'Осталось проверить: ' + unresolved
    ].filter(Boolean).join('\n');
    ui.summary.classList.toggle('warning', warning);
    ui.summary.textContent = [summary, commentResult].filter(Boolean).join('\n');
    if (problem && !ready.length) ui.status.replaceChildren();
    if (commentResult) ui.log(commentResult);
    ui.log((problem ? 'Ошибка · ' : stopped ? 'Остановлено · ' : '') + summary);
    if (!local && !saved && ready.length && key === dialogKey()) ui.setBatch({ key, anchor, labels: ready, day: date });
  }

  function createBitrixPanel() {
    const ui = buildPanel({ id: 's1826p-bx', toggleText: null, single: true, defaultDate: isoDate(addDays(new Date(), 1)),
      position: { panel: {} }, onStart: ui => manualPasses(ui) });
    if (!ui) return ui;
    const panel = ui.panel, grip = panel.querySelector('h3');
    Object.assign(grip.style,{cursor:'grab',touchAction:'none',userSelect:'none'});
    grip.title = 'Перетащите окно за заголовок';
    let drag;
    const move = (x,y) => Object.assign(panel.style,{
      left:Math.max(4,Math.min(x,innerWidth-panel.offsetWidth-4))+'px',
      top:Math.max(4,Math.min(y,innerHeight-panel.offsetHeight-4))+'px',right:'auto',bottom:'auto'
    });
    grip.onpointerdown = e => {
      if (e.button || !e.isPrimary || e.target.closest('button')) return;
      const r=panel.getBoundingClientRect();
      drag={id:e.pointerId,x:e.clientX-r.left,y:e.clientY-r.top};
      grip.setPointerCapture(e.pointerId);
      grip.style.cursor='grabbing';
    };
    grip.onpointermove = e => {
      if (drag?.id === e.pointerId) move(e.clientX-drag.x,e.clientY-drag.y);
    };
    grip.onlostpointercapture = () => { drag=null; grip.style.cursor='grab'; };
    const clamp = () => {
      if (!panel.offsetWidth) return;
      if (panel.style.bottom==='auto' || panel.offsetTop<4) move(panel.offsetLeft,panel.offsetTop);
    };
    window.addEventListener('resize',clamp);
    new ResizeObserver(clamp).observe(panel);
    installCommentAction(ui);
    return ui;
  }

  /**
   * Мир страницы. 1) Фоновая вкладка: Chrome не вызывает requestAnimationFrame, и сайт (React) не перерисовывает таблицу и окна.
   * Подмена через unsafeWindow до страницы не доходит (скрипт в своём мире), поэтому вставляем её тегом <script>
   * в мир страницы — как можно раньше, до старта сайта. CSP у Авангарда нет.
   * 2) Копия ответа сайта со списком посетителей (событие s1826-guests) — для колонки «Сегодня». Запросы сайта не меняются.
   */
  function patchPageWorld() {
    const code = pageWorldCode();
    try {
      const tag = document.createElement('script');
      tag.textContent = code;
      (document.head || document.documentElement).appendChild(tag);
      tag.remove();
    } catch (e) { /* без подмены фоновая вкладка просто медленнее */ }
  }

  const whenReady = (fn) => (document.readyState === 'loading'
    ? document.addEventListener('DOMContentLoaded', fn, { once: true }) : fn());

  if (location.hostname === 'my.avanguard.pro') {
    const temporaryId = temporaryJobId();
    patchPageWorld();
    whenReady(() => avanguardMain(temporaryId).catch(() => {
      const note = document.createElement('div');
      note.setAttribute('role', 'alert');
      note.style.cssText = 'position:fixed;top:12px;left:12px;z-index:2147483647;padding:12px;background:white;color:#b42318';
      note.textContent = 'Не удалось подключить скрипт. Проверьте пропуска и обновите «Посетителей».';
      document.body.append(note);
    }));
  } else {
    whenReady(bitrixMain);
  }
})();
