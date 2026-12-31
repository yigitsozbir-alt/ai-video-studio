import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { fetchShared, kindOf, readList } from '../src/chat/drive.ts';
import { begin, follow, openOf, Problem, readFilm, retry, ROOT, stop, type ChatFilm } from '../src/chat/film.ts';
import { answerTo, BadAnswer, handIn, readAnswer, REQUEST_FILE, type Answer, type Question } from '../src/chat/questions.ts';
import { ASPECT_RATIO_IDS } from '../src/core/document.ts';
import { briefSchema, type Brief } from '../src/core/edit.ts';
import { readJson } from '../src/server/files.ts';
import { paths } from '../src/server/paths.ts';

/**
 * Makes a film together with the Claude in a chat, who watches the footage and
 * directs it. Nobody needs a browser or an API key. How to use it is written in
 * .claude/skills/film/SKILL.md.
 */

const USAGE = `node scripts/film.ts start --wish "…" [wishes] <files and folders>   makes a film from footage
node scripts/film.ts next [--wait <minutes>]                         waits for the next question or the finished film
node scripts/film.ts answer <number> [<file>]                        answers a question, with JSON from a file or from the input
node scripts/film.ts answer <number> --refuse "why"                  does not want to look at what the question shows
node scripts/film.ts change --wish "…" [wishes] [<more footage>]     changes the last film
node scripts/film.ts retry                                           goes on with a film that failed
node scripts/film.ts stop                                            gives up the film that is being made
node scripts/film.ts fetch <lists> <folder>                          fetches shared Drive files that a list names

Wishes that are not made are decisions of the director:
  --aspect ${ASPECT_RATIO_IDS.join('|')}   --seconds <length>   --captions on|off   --music on|off`;

/** Minutes. Shorter than a command may take in a chat. */
const WAIT = 1.6;
/** Characters. Longer texts are cut off where commands are shown. */
const MOST_SHOWN = 20_000;
const { compare } = new Intl.Collator('tr', { numeric: true });

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    ...{ wish: { type: 'string' }, aspect: { type: 'string' }, seconds: { type: 'string' }, captions: { type: 'string' } },
    ...{ music: { type: 'string' }, wait: { type: 'string' }, refuse: { type: 'string' } },
  },
});
const [command, ...rest] = positionals;
/** Paths are meant from where the command was called. */
const given = rest.map((entry) => path.resolve(entry));
process.chdir(ROOT);
if (existsSync('.env')) process.loadEnvFile('.env');

try {
  await run();
  process.exit(0);
} catch (error) {
  if (error instanceof BadAnswer) console.error(`The answer was not taken:\n${error.problems.slice(0, 20).map((problem) => `- ${problem}`).join('\n')}`);
  else if (error instanceof Problem) console.error(error.message);
  else console.error(error);
  process.exit(1);
}

async function run(): Promise<void> {
  switch (command) {
    case 'start':
    case 'change': {
      const files = (await Promise.all(given.map(footageIn))).flat();
      if (command === 'start' && files.length === 0) throw new Problem('Name the videos and photos, or a folder with them.');
      return started(await begin({ brief: briefOf(options), files, isChange: command === 'change' }), files.length);
    }
    case 'retry':
      return started(await retry(), 0);
    case 'next':
      return show(await follow(Number(options.wait ?? WAIT) * 60_000));
    case 'answer':
      return answer(Number(rest[0]), given[1]);
    case 'stop':
      await stop();
      return console.info('Stopped. Go on with: node scripts/film.ts retry');
    case 'fetch':
      return fetchFrom(given.slice(0, -1), given.at(-1));
    default:
      throw new Problem(USAGE);
  }
}

/* ------------------------------------------------------------------ */
/* Orders                                                              */
/* ------------------------------------------------------------------ */

function briefOf({ wish = '', aspect, seconds, captions, music }: typeof options): Brief {
  const isOn = (name: string, value: string | undefined) => {
    if (value !== undefined && value !== 'on' && value !== 'off') throw new Problem(`--${name} is on or off.`);
    return value === undefined ? null : value === 'on';
  };
  const parsed = briefSchema.safeParse({
    ...{ request: wish.trim(), aspect: aspect ?? null, seconds: seconds === undefined ? null : Number(seconds) },
    ...{ captions: isOn('captions', captions), music: isOn('music', music) },
  });
  if (!parsed.success) throw new Problem(parsed.error.issues.map(({ path: [field], message }) => `--${field === 'request' ? 'wish' : String(field)}: ${message}`).join('\n'));
  if (!parsed.data.request) throw new Problem('Say with --wish what the film should be like, in the words of the person.');
  return parsed.data;
}

async function footageIn(entry: string): Promise<string[]> {
  const found = await stat(entry).catch(() => null);
  if (!found) throw new Problem(`There is no ${entry}`);
  if (!found.isDirectory()) {
    if (!kindOf(entry)) throw new Problem(`${entry} is no video, photo or sound`);
    return [entry];
  }
  const files = await readdir(entry, { recursive: true, withFileTypes: true });
  // Macs put a hidden companion next to every file on some disks.
  const footage = files.filter((file) => file.isFile() && !file.name.startsWith('.') && kindOf(file.name));
  return footage.map((file) => path.join(file.parentPath, file.name)).toSorted(compare);
}

async function started(film: ChatFilm, count: number): Promise<void> {
  if (film.status === 'failed') return show(film);
  console.info(`${count > 0 ? `The app has taken over ${count} files` : 'The app is at work'}. See what it needs with: node scripts/film.ts next`);
}

/* ------------------------------------------------------------------ */
/* Questions                                                           */
/* ------------------------------------------------------------------ */

async function show(film: ChatFilm): Promise<void> {
  const { status, questions } = film;
  if (status === 'done') return finished(film);
  if (status === 'failed') {
    console.info(`The film could not be made: ${film.error!.message}${film.error!.detail ? `\n${film.error!.detail}` : ''}`);
    return console.info('\nOnce the reason is gone, go on with: node scripts/film.ts retry');
  }
  const [first] = questions;
  if (!first) {
    const { stage = 'preparing', step = null, fraction = null } = film.moment ?? {};
    const parts = [stage, step, fraction === null ? null : `${Math.round(fraction * 100)} %`].filter((part) => part !== null);
    return console.info(`Nothing to answer at the moment. The app is busy: ${parts.join(', ')}. Run next again.`);
  }
  if (questions.length === 1) return showOne(first);
  console.info(`${questions.length} questions are open. Each stands on its own: read its ${REQUEST_FILE}, look at its pictures and answer it.\n`);
  for (const { number, what, about, pictures, directory } of questions) {
    console.info(`${String(number).padStart(4)}  ${what}, ${countOf(pictures)}: ${about}\n      ${path.join(directory, REQUEST_FILE)}`);
  }
}

function countOf(pictures: number): string {
  return `${pictures} ${pictures === 1 ? 'picture' : 'pictures'}`;
}

async function showOne(question: Question): Promise<void> {
  const { number, what, advice, directory, pictures } = question;
  const file = path.join(directory, REQUEST_FILE);
  const request = await readFile(file, 'utf8');
  console.info(`Question ${number}: ${what}, ${countOf(pictures)}${advice ? `\n${advice}` : ''}\n`);
  console.info(request.length <= MOST_SHOWN ? request : `Read all of ${file} (${request.length} characters)`);
}

async function answer(number: number, file: string | undefined): Promise<void> {
  const film = await readFilm();
  if (film?.status !== 'working') throw new Problem('No film is being made, so nobody waits for an answer.');
  const question = await readJson<Question>(path.join(paths.chat(), String(number).padStart(3, '0'), 'question.json'));
  if (!question) throw new Problem(`There is no question ${number}.`);
  if (question.wants === 'calls' && question.film !== film.id) throw new Problem(`Question ${number} belongs to an earlier film.`);
  if (await answerTo(question)) throw new Problem(`Question ${number} was answered already.`);
  const reply: Answer = options.refuse !== undefined ? { refusal: options.refuse } : await readAnswer(question, file ? await readFile(file, 'utf8') : await text(process.stdin));
  await handIn(question, reply);
  const open = await openOf(film);
  console.info(`Question ${number} is answered.${open.length > 0 ? ` Still open: ${open.map((one) => one.number).join(', ')}` : ''}`);
}

/* ------------------------------------------------------------------ */
/* Results                                                             */
/* ------------------------------------------------------------------ */

function finished({ film, notes }: ChatFilm): void {
  const { file, bytes, title, summary, decisions, missing, seconds, width, height } = film!;
  console.info(`The film is finished: ${file}
${title}, ${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')} min, ${width}×${height}, ${(bytes / 1e6).toFixed(1)} MB

${summary}
${decisions.map((decision) => `- ${decision}`).join('\n')}${missing ? `\n\nCould not be done: ${missing}` : ''}${notes.length > 0 ? `\n\nTell the person:\n${notes.map((note) => `- ${note}`).join('\n')}` : ''}

Change it with: node scripts/film.ts change --wish "…" [<more footage>]`);
}

async function fetchFrom(lists: string[], folder: string | undefined): Promise<void> {
  if (!folder || lists.length === 0) throw new Problem('Name one or more lists of files, and then the folder for them.');
  const files = (await Promise.all(lists.map(async (list) => readList(await readFile(list, 'utf8'))))).flat();
  const unique = [...new Map(files.map((file) => [file.id, file])).values()];
  if (unique.length === 0) throw new Problem('The lists name no videos, photos or sounds.');
  const failed: string[] = [];
  let count = 0;
  await fetchShared(unique, folder, ({ name }, problem) => {
    count += 1;
    if (problem) failed.push(`${name}: ${problem}`);
    console.info(`${count}/${unique.length} ${name}${problem ? ` FAILED: ${problem}` : ''}`);
  });
  if (failed.length > 0) throw new Problem(`${failed.length} of ${unique.length} files did not arrive:\n${failed.join('\n')}`);
  console.info(`All ${unique.length} files are in ${folder}`);
}
