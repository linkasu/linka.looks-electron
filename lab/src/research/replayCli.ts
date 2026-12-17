// `npm run replay -- <session folder> [options]` — replays a recording and prints a summary
// (ТЗ ФТ-12, НТ-07). Bundled by esbuild into lab/dist/replay.cjs and run with plain Node.

import { RecordingError, readRecording } from "./reader";
import { replay, type ReplayOverrides, type ReplaySummary } from "./replay";

const USAGE = `Проигрывание записанной сессии

  npm run replay -- <папка сессии> [параметры] [--json]

Параметры (по умолчанию — как в записи):
  --style ring|dwell   способ выбора: кольцо у взгляда или долгий взгляд
  --dwell <мс>         базовое удержание долгого взгляда
  --lock <мс>          удержание, фиксирующее цель для кольца
  --sector <мс>        удержание на секторе кольца
  --sigma <px>         ошибка трекера σ, физические пиксели
  --background <0…1>   «смотрю не на кнопку» в магните
  --habits <0…1>       вес привычек в магните
  --json               сводка в JSON
`;

const NUMBER_OPTIONS: Record<string, keyof ReplayOverrides> = {
  "--dwell": "dwellBaseMs",
  "--lock": "ringLockBaseMs",
  "--sector": "ringSectorMs",
  "--sigma": "sigmaPx",
  "--background": "background",
  "--habits": "usageWeight"
};

export function parseArguments(args: string[]): {
  folder: string;
  overrides: ReplayOverrides;
  json: boolean;
} {
  const overrides: ReplayOverrides = {};
  let folder = "";
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") json = true;
    else if (arg === "--style") {
      const value = args[++i];
      if (value !== "ring" && value !== "dwell")
        throw new RecordingError("--style: ring или dwell");
      overrides.style = value;
    } else if (arg in NUMBER_OPTIONS) {
      const value = Number(args[++i]);
      if (!Number.isFinite(value) || value < 0)
        throw new RecordingError(`${arg}: нужно неотрицательное число`);
      (overrides as Record<string, number>)[NUMBER_OPTIONS[arg]] = value;
    } else if (arg.startsWith("--")) throw new RecordingError(`Неизвестный параметр ${arg}`);
    else if (!folder) folder = arg;
    else throw new RecordingError(`Лишний аргумент ${arg}`);
  }
  if (!folder) throw new RecordingError("Укажите папку сессии");
  return { folder, overrides, json };
}

const percent = (value: number) => `${(value * 100).toFixed(1).replace(".", ",")} %`;
const number = (value: number | null, digits = 0) =>
  value === null ? "—" : value.toFixed(digits).replace(".", ",");

export function formatSummary(folder: string, s: ReplaySummary): string {
  const p = s.parameters;
  const lines = [
    `Сессия: ${folder}`,
    `Параметры: ${p.style === "ring" ? "кольцо" : "долгий взгляд"}, удержание ${p.dwellBaseMs} мс, ` +
      `фиксация ${p.ringLockBaseMs} мс, сектор ${p.ringSectorMs} мс, σ ${p.sigmaPx} px, ` +
      `фон ${String(p.background).replace(".", ",")}, привычки ${String(p.usageWeight).replace(".", ",")}` +
      (s.approximate ? " — ПРИБЛИЖЁННО: экран взят из записи" : ""),
    "",
    `Длительность: ${number(s.durationS / 60, 1)} мин, шагов логики ${s.steps}`,
    `Взгляд есть: ${percent(s.validGaze)} шагов; трекер ${number(s.trackerHz, 1)} Гц, ` +
      `пропущено сэмплов ${s.missingSamples}, положений головы ${s.headSamples}`,
    `Срабатываний: ${s.fires} (действий ${s.actions}, ${number(s.actionsPerMinute, 1)} в минуту; ` +
      `фиксаций для кольца ${s.ringLocks})`,
    `Медианное время до срабатывания: ${number(s.medianTimeToFireMs)} мс`,
    `Отметки: «ошибка» ${s.marks.error}, «всё верно» ${s.marks.ok}; действий с отметкой «ошибка» ` +
      `в пределах 3 с: ${s.actionsMarkedError} (${percent(s.actionsMarkedErrorShare)})`,
    `Совпадение с записанными срабатываниями: ${percent(s.matchShare)}`
  ];
  if (s.exact !== null)
    lines.push(
      s.exact
        ? "Точный повтор: да"
        : `Точный повтор: НЕТ — первое расхождение на шаге ${s.firstDifference!.step} ` +
            `(${number(s.firstDifference!.t / 1000, 2)} с): в записи ${s.firstDifference!.recorded ?? "ничего"}, ` +
            `при проигрывании ${s.firstDifference!.replayed ?? "ничего"}`
    );
  const h = s.habits;
  lines.push(
    `Привычки (обучение с нуля по ходу записи, ${h.events} действий): top-1 ${percent(h.top1)}, ` +
      `top-3 ${percent(h.top3)}, log-loss ${number(h.logLoss, 2)} против ${number(h.uniformLogLoss, 2)} у равномерного`
  );
  if (s.missingInit) lines.push("Внимание: нет начального состояния — начало записи приближённое");
  if (s.skippedLines) lines.push(`Пропущено строк: ${s.skippedLines}`);
  return lines.join("\n");
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (!args.length || args.includes("--help") || args.includes("-h")) {
    process.stdout.write(USAGE);
    return args.length ? 0 : 2;
  }
  try {
    const { folder, overrides, json } = parseArguments(args);
    const summary = replay(await readRecording(folder), overrides);
    process.stdout.write(
      json ? JSON.stringify(summary, null, 2) + "\n" : formatSummary(folder, summary) + "\n"
    );
    return summary.exact === false ? 1 : 0;
  } catch (error) {
    if (error instanceof RecordingError) {
      process.stderr.write(`Ошибка: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

if (require.main === module) void main().then((code) => (process.exitCode = code));
