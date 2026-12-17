import { createHash } from 'node:crypto';
import { checkedSpec, ScheduleError, type Spec } from '../schedule.js';
import type { Store } from './store.js';

const clean = (s: string) => s.replace(/\*\*/g, '').trim();
const doseLimit = 800; // Same limit as the schedule's dose fields.
const baseName = (s: string) => s.replace(/\s+\d+(?:[,.]\d+)?\s+(?:мг|мкг|МЕ)$/iu, '');

function section(raw: string, n: number) {
  return raw.split(/^## /mu).find(s => s.startsWith(n + '. ')) ?? '';
}

function cells(raw: string) {
  const line = raw.trim();
  const parts = [''];
  let trailingPipe = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    trailingPipe = ch === '|';
    if (ch === '\\' && (line[i + 1] === '\\' || line[i + 1] === '|')) {
      parts[parts.length - 1] += line[++i];
    } else if (trailingPipe) {
      parts.push('');
    } else {
      parts[parts.length - 1] += ch;
    }
  }
  if (line.startsWith('|')) parts.shift();
  if (trailingPipe) parts.pop();
  return parts.map(clean);
}

// Strict subset of GFM: optional edge delimiters and escaped pipes, exactly three columns.
// A malformed row is an error, never a row dropped from a medication schedule.
function table(raw: string, firstColumn: 'Время' | 'Препарат'): string[][] {
  const lines = raw.split(/\r?\n/u);
  let i = 1;
  while (i < lines.length && !lines[i].trim()) i++;
  const header = cells(lines[i++] ?? '');
  const separator = cells(lines[i++] ?? '');
  if (header.length !== 3 || header[0] !== firstColumn || header.some(c => !c)
      || separator.length !== 3 || separator.some(c => !/^:?-{1,}:?$/u.test(c))) {
    throw new ScheduleError('Нераспознанный заголовок или разделитель таблицы Markdown.');
  }
  let ended = false;
  const rows: string[][] = [];
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      ended = true;
      continue;
    }
    if (ended) {
      if (line.includes('|') || (firstColumn === 'Время' && /^\s*\d{1,2}:\d{2}(?!\d)/u.test(line))) {
        throw new ScheduleError('Обнаружена строка графика за пределами таблицы Markdown.');
      }
      continue;
    }
    const row = cells(line);
    if (row.length !== 3 || row.some(c => !c)) throw new ScheduleError('Неполная или неоднозначная строка таблицы Markdown.');
    rows.push(row);
  }
  return rows;
}

const normalizedName = (s: string) => clean(s).normalize('NFC').replace(/\s+/gu, ' ').toLocaleLowerCase('ru');
const sourceKey = (name: string) => 'md:' + createHash('sha256').update(name).digest('hex');
// Import one unambiguous suffix. A hint elsewhere or a second clause can change the phase.
const simplePhase = /[,;—–]\s*только\s+первые\s+(\d+)\s+(?:день|дня|дней)\.?$/iu;
const phaseHint = /(?<!\p{L})(?:только\s+перв\p{L}*|(?:в\s+течение|на\s+протяжении|перв\p{L}*)\s+(?:\d+|\p{L}+)\s+(?:день|дня|дней|дни|сутки|суток)|(?:с|до|по)\s+\d+(?:[-–]\p{L}+)?\s+(?:день|дня|дней|дни|сутки|суток)|(?:\d+|перв\p{L}+)\s+(?:день|дня|дней|сутки|суток))(?!\p{L})/iu;
const dayNotationHint = /(?<![\p{L}\d])(?:дни\s+\d+|\d+\s+дн)(?![\p{L}\d])/iu;
const hasPhaseHint = (dose: string) => phaseHint.test(dose) || dayNotationHint.test(dose);
// Nonconsecutive days cannot be expressed as a single interval or a parity dose.
const dayIntervalHint = /(?<!\p{L})(?:через\s+(?:\d+\s+)?|(?:каждые|раз\s+в)\s+\d+\s+)(?:день|дня|дней|дн)(?![\p{L}\d])/iu;
const dayListHint = /(?<!\p{L})дни\s+\d+(?:\s*[-–—−]\s*\d+)?(?:\s*[,/]\s*|\s+и\s+)\d+(?![\p{L}\d])/iu;
// These known patterns require manual reconstruction. Unrecognized wording still gets
// the same mandatory review as every Markdown draft (enforced by Store).
const recurrenceHint = /(?<!\p{L})(?:еженедельно|раз\s+в\s+неделю|по\s+(?:понедельникам|вторникам|средам|четвергам|пятницам|субботам|воскресеньям)|каждые\s+\d+\s+(?:час|часа|часов|суток)|через\s+сутки)(?!\p{L})/iu;
type DraftEntry = { source: string; spec: Spec };
type Draft = { rows: number; entries: DraftEntry[] };
const labelAndText = /^\*\*([^*]+?):\*\*[ \t]*(.*)$|^\*\*([^*]+?)\*\*[ \t]*:[ \t]*(.*)$/u;

function warningItems(raw: string) {
  const list: { label: string; indent: number; text: string[] }[] = [];
  let current: (typeof list)[number] | undefined;
  let separated = false;
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.trim()) {
      separated = true;
      continue;
    }
    const indent = line.match(/^[ \t]*/u)![0].replace(/\t/g, '    ').length;
    const item = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ \txX]*)\](?:[ \t]+(.*)|[ \t]*$)/u.exec(line);
    if (item) {
      current = undefined;
      separated = false;
      if (item[1].trim()) continue;
      const rawText = (item[2] ?? '').trim();
      const bold = labelAndText.exec(rawText);
      const plain = /^([^:]+):[ \t]*(.*)$/u.exec(rawText);
      const label = clean(bold ? (bold[1] ?? bold[3]) : (plain?.[1] ?? ''));
      const text = bold ? (bold[2] ?? bold[4]) : (plain?.[2] ?? rawText);
      current = { label, indent, text: [text] };
      list.push(current);
    } else if (current && !/^\s*#/u.test(line)
        && (indent > current.indent || (!separated && !/^\s*(?:[-*+]\s|\d+[.)]\s)/u.test(line)))) {
      if (separated) current.text.push('');
      current.text.push(line.trim());
      separated = false;
    } else {
      current = undefined;
    }
  }
  return list.map(item => ({ label: item.label, text: item.text.join('\n').trim() }));
}

function warningMatches(label: string, course: string) {
  return label === course || label === baseName(course) || baseName(label) === course
    || course.startsWith(label + ' ') || course.endsWith(' ' + label);
}

function associateWarnings(raw: string, courseNames: string[]) {
  return warningItems(raw).map(warning => {
    const label = normalizedName(warning.label);
    const wholeName = courseNames.some(course => course === label || baseName(course) === label);
    const labels = !label ? [] : wholeName ? [label] : label.split(/\s+и\s+/u);
    const matches = labels.map(part => courseNames.filter(course => warningMatches(part, course)));
    return {
      ...warning,
      targets: new Set(matches.flat()),
      // Do not lose a typo or unrelated conjunction member just because another member matches.
      unresolved: !matches.length || matches.some(group => !group.length),
    };
  });
}

// Collect the complete named paragraph, not a clause ending at punctuation.
function namedParagraphs(raw: string) {
  const paragraphs: { name: string; text: string[] }[] = [];
  let current: (typeof paragraphs)[number] | undefined;
  for (const line of raw.split(/\r?\n/u)) {
    const title = labelAndText.exec(line.trimStart());
    if (title) {
      current = { name: normalizedName(title[1] ?? title[3]), text: [(title[2] ?? title[4]).trim()] };
      paragraphs.push(current);
    } else if (/^\s*#/u.test(line)) {
      current = undefined;
    } else if (current) {
      current.text.push(line.trimEnd());
    }
  }
  return paragraphs.map(p => ({ name: p.name, text: p.text.join('\n').trim() }));
}

export function parseDraft(raw: string): Draft {
  const slots = table(section(raw, 1), 'Время');
  const courses = table(section(raw, 2), 'Препарат');
  if (!slots.length || !courses.length) throw new ScheduleError('В Markdown не найдены обе таблицы.');

  const groups = new Map<string, Spec['slots']>();
  const manualReview = new Map<string, string[]>();
  const manualRecreation = new Set<string>();
  for (const [time, name, dose, ...other] of slots) {
    if (!name || !dose || other.length || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time)) {
      throw new ScheduleError('Нераспознанная строка ежедневного графика.');
    }
    // Bound the input before running schedule-pattern checks on this field.
    if (dose.length > doseLimit) throw new ScheduleError(`Доза и указания в строке графика должны быть не длиннее ${doseLimit} символов.`);
    const list = groups.get(name) ?? [];
    if (dayIntervalHint.test(dose) || dayListHint.test(dose) || recurrenceHint.test(dose)) {
      manualRecreation.add(name);
      groups.set(name, list);
      continue;
    }
    const phase = simplePhase.exec(dose);
    const throughDay = Number(phase?.[1]);
    const beforePhase = phase ? dose.slice(0, phase.index).trim() : dose;
    const parsedPhase = Boolean(phase && beforePhase && throughDay >= 1 && throughDay <= 1500 && !hasPhaseHint(beforePhase));
    if (!parsedPhase && hasPhaseHint(dose)) {
      const ambiguous = manualReview.get(name) ?? [];
      ambiguous.push(`Слот ${time}: задай дозу и границы фазы вручную. Исходная строка: ${dose}`);
      manualReview.set(name, ambiguous);
      list.push({ id: `slot-${list.length + 1}`, time, dose: '', phaseReviewRequired: true });
      groups.set(name, list);
      continue;
    }
    const slot = {
      id: `slot-${list.length + 1}`,
      time,
      dose: parsedPhase ? beforePhase : dose,
      ...(parsedPhase ? { throughDay } : {}),
    };
    // A standalone «по нечётным» still signals a dose branch without the word «числам».
    const parityWord = /(?<!\p{L})(?:не)?ч[её]тн\p{L}+(?!\p{L})/iu;
    const parity = /^(.+?) по ч[её]тным числам,\s*(.+?) по неч[её]тным(?: числам)?(?=$|[,;.])/iu.exec(slot.dose);
    const unparsed = parityWord.test(slot.dose) && (!parity || parityWord.test(parity[1] + ' ' + parity[2] + ' ' + slot.dose.slice(parity[0].length)));
    if (unparsed) {
      const ambiguous = manualReview.get(name) ?? [];
      ambiguous.push(`Слот ${time}: задай дозы по чётным и нечётным числам вручную. Исходная строка: ${dose}`);
      manualReview.set(name, ambiguous);
      list.push({ ...slot, dose: '' });
    } else if (parity) {
      list.push({
        ...slot,
        dose: slot.dose.replace(parity[0], () => `${parity[1]} по чётному числу`),
        oddDose: slot.dose.replace(parity[0], () => `${parity[2]} по нечётному числу`),
      });
    } else {
      list.push(slot);
    }
    groups.set(name, list);
  }

  const warnings = associateWarnings(section(raw, 6), courses.map(([name]) => normalizedName(name)));
  const globalWarnings = warnings.filter(w => w.unresolved);
  const instructions = namedParagraphs(section(raw, 5));
  const seen = new Set<string>();
  const matched = new Set<string>();
  const entries = courses.map(([name, course, _count, ...other]) => {
    if (!name || !course || other.length || seen.has(normalizedName(name))) {
      throw new ScheduleError('Неверная или повторная строка таблицы курсов.');
    }
    seen.add(normalizedName(name));
    // Prefer a distinct exact label; never assign the same group to another course.
    const base = baseName(name);
    const label = groups.has(name) ? name : groups.has(base) ? base : undefined;
    if (label && matched.has(label)) throw new ScheduleError('Неоднозначное соответствие между графиком и курсами.');
    if (label) matched.add(label);
    let times = (label && groups.get(label)) || [];
    const recreate = label !== undefined && manualRecreation.has(label);
    // Keep every original row, but withhold all slots so a partial course cannot be activated as imported.
    const originalSlots = recreate
      ? slots.filter(([, slotName]) => slotName === label).map(([time, , dose]) => `${time}: ${dose}`)
      : [];
    const related = warnings.filter(w => !w.unresolved && w.targets.has(normalizedName(name)));
    const ambiguous = (label && manualReview.get(label)) || [];
    const note = related.map(w => w.text || 'По курсу осталось открытое уточнение.');
    if (recreate) {
      note.unshift('График с нестандартным повторением не перенесён. Сверь исходное назначение. Воссоздай курс вручную, только если его можно точно задать в редакторе, и проверь расписание перед активацией.',
        ...originalSlots);
    } else {
      note.push(...ambiguous);
    }
    if (globalWarnings.length) {
      note.push('Открытые уточнения, не привязанные к одному курсу. Сверь их перед активацией:',
        ...globalWarnings.map(w => [w.label, w.text].filter(Boolean).join(': ') || 'Пустой пункт в разделе уточнений.'));
    }
    let length: Spec['length'];
    let gated = recreate || ambiguous.length > 0;
    const days = /^(\d+) (?:день|дня|дней)$/u.exec(course);
    const months = /^(\d+) (?:месяц|месяца|месяцев)$/u.exec(course);
    if (days) {
      length = { kind: 'days', count: Number(days[1]) };
    } else if (months) {
      length = { kind: 'months', count: Number(months[1]) };
    } else if (course === '3 месяца, по 21 дню в месяц') {
      if (label) throw new ScheduleError('Неоднозначный формат циклического курса: есть строки в ежедневном графике.');
      const texts = instructions.filter(p => p.name === normalizedName(name)).map(p => p.text);
      const dose = texts.length === 1 && texts[0].length <= doseLimit ? texts[0] : '';
      length = { kind: 'cycles', starts: ['', '', ''] };
      times = [{ id: 'slot-1', time: '', dose }];
      note.unshift('Отложенный курс: подтверди условия начала по исходному назначению и задай три даты начала циклов.');
      if (!dose) {
        note.push('Описание неоднозначно или отсутствует. Заполни дозу и указания вручную по исходному назначению.');
        if (texts.length && texts.join('\n').length + note.join('\n').length < 2900) note.push(...texts);
      }
      gated = true;
    } else {
      throw new ScheduleError('Не удалось однозначно определить длительность курса.');
    }

    if (!times.length && !recreate) throw new ScheduleError('У курса не найдено расписание.');
    const doseText = times.flatMap(s => [s.dose, s.oddDose ?? '']);
    const doseRequires = doseText.some(s => /только после.{0,25}(уточн|подтвержд)|уточнить доз/iu.test(s));
    const injection = [...doseText, ...ambiguous, ...originalSlots].some(s => /внутримышечно/iu.test(s));
    if (injection) note.unshift('Инъекции выполняет медицинский работник.');
    const spec = checkedSpec({
      name, length, slots: recreate ? [] : times, approvalRequired: gated || doseRequires || related.length > 0 || globalWarnings.length > 0,
      approved: false, injection, note: note.join('\n'),
    }, false);
    return { source: sourceKey(normalizedName(name)), spec };
  });

  if ([...groups.keys()].some(n => !matched.has(n))) {
    throw new ScheduleError('В ежедневном графике есть препарат без строки в таблице курсов.');
  }
  return { rows: slots.length, entries };
}

function existingDraftSources(store: Store) {
  const rows = store.raw.prepare("SELECT source, json_extract(spec, '$.name') AS name FROM courses WHERE source GLOB 'md:*'")
    .all() as { source: string; name: string | null }[];
  const keys = new Set(rows.map(row => row.source));
  // Recover a legacy alias only if the stored display name still matches its old hash.
  // A manually renamed course must not claim another source's name.
  for (const { source, name } of rows) {
    if (name && source === sourceKey(name)) keys.add(sourceKey(normalizedName(name)));
  }
  return keys;
}

const isExistingDraft = (keys: Set<string>, { source, spec }: DraftEntry) => keys.has(source) || keys.has(sourceKey(spec.name));

export function previewDrafts(store: Store, { rows, entries }: Draft) {
  const keys = existingDraftSources(store);
  return {
    courses: entries.map(entry => ({
      name: entry.spec.name,
      existing: isExistingDraft(keys, entry),
      requiresClarification: entry.spec.approvalRequired,
    })),
    dailyRows: rows,
  };
}

export function saveDrafts(store: Store, entries: DraftEntry[]): number {
  return store.raw.transaction(() => {
    const keys = existingDraftSources(store);
    let added = 0;
    for (const entry of entries) {
      if (isExistingDraft(keys, entry)) continue;
      store.create(entry.spec, entry.source);
      keys.add(entry.source);
      added++;
    }
    return added;
  }).immediate();
}
