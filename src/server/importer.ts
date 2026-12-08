import { createHash } from 'node:crypto';
import { checkedSpec, ScheduleError, type Spec } from '../schedule.js';

const clean = (s: string) => s.replace(/\*\*/g, '').trim();
const baseName = (s: string) => s.replace(/\s+\d+(?:[,.]\d+)?\s+(?:мг|мкг|МЕ)$/iu, '');

function section(raw: string, n: number) {
  return raw.split(/^## /mu).find(s => s.startsWith(n + '. ')) ?? '';
}

function table(raw: string): string[][] {
  return raw.split(/\r?\n/u)
    .filter(line => /^\|.*\|\s*$/u.test(line))
    .slice(2)
    .map(line => line.trim().slice(1, -1).split('|').map(clean));
}

// Collect the complete named paragraph, not a clause ending at punctuation.
function namedParagraphs(raw: string, heading: RegExp, indentedOnly: boolean) {
  const paragraphs: { name: string; text: string[] }[] = [];
  let current: (typeof paragraphs)[number] | undefined;
  for (const line of raw.split(/\r?\n/u)) {
    const title = heading.exec(line);
    if (title) {
      current = { name: clean(title[1]), text: [title[2].trim()] };
      paragraphs.push(current);
    } else if (/^\s*#/u.test(line) || (indentedOnly && (/^\s*$|^\S/u.test(line)))) {
      current = undefined;
    } else if (current) {
      current.text.push(indentedOnly ? line.trim() : line.trimEnd());
    }
  }
  return paragraphs.map(p => ({ name: p.name, text: p.text.join('\n').trim() }));
}

export function parseDraft(raw: string): { rows: number; entries: { source: string; spec: Spec }[] } {
  const slots = table(section(raw, 1));
  const courses = table(section(raw, 2));
  if (!slots.length || !courses.length) throw new ScheduleError('В Markdown не найдены обе таблицы.');

  const groups = new Map<string, Spec['slots']>();
  const unresolvedParity = new Map<string, string[]>();
  for (const [time, name, dose, ...other] of slots) {
    if (!name || !dose || other.length || !/^\d{2}:\d{2}$/u.test(time)) {
      throw new ScheduleError('Нераспознанная строка ежедневного графика.');
    }
    const list = groups.get(name) ?? [];
    const phase = /,\s*только первые (\d+) (?:день|дня|дней)/iu.exec(dose);
    const slot = {
      id: `slot-${list.length + 1}`,
      time,
      dose: phase ? dose.replace(phase[0], '') : dose,
      ...(phase ? { throughDay: Number(phase[1]) } : {}),
    };
    // A standalone «по нечётным» still signals a dose branch without the word «числам».
    const parityWord = /(?<!\p{L})(?:не)?ч[её]тн\p{L}+(?!\p{L})/iu;
    const parity = /^(.+?) по ч[её]тным числам,\s*(.+?) по неч[её]тным(?: числам)?(?=$|[,;.])/iu.exec(slot.dose);
    const unparsed = parityWord.test(slot.dose) && (!parity || parityWord.test(parity[1] + ' ' + parity[2] + ' ' + slot.dose.slice(parity[0].length)));
    if (unparsed) {
      const ambiguous = unresolvedParity.get(name) ?? [];
      ambiguous.push(`Слот ${time}: задай дозы по чётным и нечётным числам вручную. Исходная строка: ${dose}`);
      unresolvedParity.set(name, ambiguous);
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

  const warnings = namedParagraphs(section(raw, 6), /^\s*[-*+] \[ \]\s+\*\*(.+?):\*\*[ \t]*(.*)$/u, true);
  const instructions = namedParagraphs(section(raw, 5), /^\s*\*\*(.+?):\*\*[ \t]*(.*)$/u, false);
  const seen = new Set<string>();
  const matched = new Set<string>();
  const entries = courses.map(([name, course, _count, ...other]) => {
    if (!name || !course || other.length || seen.has(name)) {
      throw new ScheduleError('Неверная или повторная строка таблицы курсов.');
    }
    seen.add(name);
    // Prefer a distinct exact label; never assign the same group to another course.
    const base = baseName(name);
    const label = groups.has(name) ? name : groups.has(base) ? base : undefined;
    if (label && matched.has(label)) throw new ScheduleError('Неоднозначное соответствие между графиком и курсами.');
    if (label) matched.add(label);
    let times = (label && groups.get(label)) || [];
    const related = warnings.filter(w =>
      [w.name, ...w.name.split(/\s+и\s+/u)].some(n => n === name || n === base || n === label || name.startsWith(n + ' ') || name.endsWith(' ' + n)),
    );
    const ambiguous = (label && unresolvedParity.get(label)) || [];
    const note = [...related.map(w => w.text || 'По курсу осталось открытое уточнение.'), ...ambiguous];
    let length: Spec['length'];
    let gated = ambiguous.length > 0;
    const days = /^(\d+) (?:день|дня|дней)$/u.exec(course);
    const months = /^(\d+) (?:месяц|месяца|месяцев)$/u.exec(course);
    if (days) {
      length = { kind: 'days', count: Number(days[1]) };
    } else if (months) {
      length = { kind: 'months', count: Number(months[1]) };
    } else if (course === '3 месяца, по 21 дню в месяц') {
      if (times.length) throw new ScheduleError('Неоднозначный формат циклического курса: есть строки в ежедневном графике.');
      const texts = instructions.filter(p => p.name === name).map(p => p.text);
      const dose = texts.length === 1 && texts[0].length <= 800 ? texts[0] : '';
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

    if (!times.length) throw new ScheduleError('У курса не найдено расписание.');
    const doseText = times.flatMap(s => [s.dose, s.oddDose ?? '']);
    const doseRequires = doseText.some(s => /только после.{0,25}(уточн|подтвержд)|уточнить доз/iu.test(s));
    const injection = [...doseText, ...ambiguous].some(s => /внутримышечно/iu.test(s));
    if (injection) note.unshift('Инъекции выполняет медицинский работник.');
    const spec = checkedSpec({
      name, length, slots: times, approvalRequired: gated || doseRequires || related.length > 0,
      approved: false, injection, note: note.join('\n'),
    }, false);
    return { source: 'md:' + createHash('sha256').update(name).digest('hex'), spec };
  });

  if ([...groups.keys()].some(n => !matched.has(n))) {
    throw new ScheduleError('В ежедневном графике есть препарат без строки в таблице курсов.');
  }
  return { rows: slots.length, entries };
}
