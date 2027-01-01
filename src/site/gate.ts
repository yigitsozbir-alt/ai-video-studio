import { HttpError } from '../server/errors.ts';
import { checkCode, checkVisitor, cookieFor } from './access.ts';
import { answerQuestion } from './answer.ts';
import { readBudget, roomFor, tellToWait } from './budget.ts';
import { askDrive } from './drive.ts';
import { hashIn, hashOf, picturesOf, type Progress, type Question, type SiteState } from './protocol.ts';
import { settings } from './settings.ts';
import { isHash, readAnswer, stamp, stores, type Answer } from './stores.ts';

/** What the page may ask of its site. Whatever takes longer is done by `startAnswer`. */
export async function gate(request: Request): Promise<Response> {
  return explained(request, async () => {
    const [, , kind = '', id] = new URL(request.url).pathname.split('/');
    const what = `${request.method} ${kind}`.trim();
    if (what === 'POST') return enter(request);
    // Claude has no cookie. The name of a picture is as good as a key, because nobody can guess it.
    if (what === 'GET pictures' && isHash(id)) return showPicture(id);
    checkVisitor(request);
    if (what === 'GET') return Response.json(await stateNow(), { headers: { 'set-cookie': cookieFor(request), 'cache-control': 'no-store' } });
    if (what === 'POST questions') return takeQuestion(await request.text());
    if (what === 'GET drive') return askDrive(request);
    if (!isHash(id)) throw new HttpError(404, 'not_found', 'Böyle bir adres yok.');
    if (what === 'PUT pictures') return takePicture(id, await request.text());
    if (what === 'GET questions') return tellProgress(id, Number(new URL(request.url).searchParams.get('from')));
    if (what === 'DELETE questions') return forget(id);
    throw new HttpError(405, 'method_not_allowed', 'Bu adres bunu yapamaz.');
  });
}

/** Runs for as long as Claude takes. Netlify has told the page long before that it was started. */
export async function startAnswer(request: Request): Promise<Response> {
  return explained(request, async () => {
    checkVisitor(request);
    const id = await request.text();
    // Left as it is, the question is handed over again in a few seconds.
    if (!settings.hasKey) throw new HttpError(503, 'no_claude', NO_CLAUDE);
    if (isHash(id)) await answerQuestion(id, settings.address ?? request.url);
    return DONE();
  });
}

const DONE = () => new Response(null, { status: 204 });

const NO_CLAUDE =
  'Site şu an Claude’a ulaşamıyor. Biraz sonra yeniden deneyin. Böyle kalırsa Netlify’da siteyi bir kez daha yayınlayın ya da ANTHROPIC_API_KEY ayarına kendi Claude anahtarınızı yazın.';

async function explained(request: Request, work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    const known = error instanceof HttpError ? error : new HttpError(500, 'internal', 'Sitede beklenmeyen bir hata oluştu.');
    if (known !== error) console.error(`${request.method} ${new URL(request.url).pathname} failed:`, error);
    return Response.json({ error: { code: known.code, message: known.message } }, { status: known.status });
  }
}

async function enter(request: Request): Promise<Response> {
  checkCode((await request.text()).slice(0, 200));
  return new Response(null, { status: 204, headers: { 'set-cookie': cookieFor(request) } });
}

async function stateNow(): Promise<SiteState> {
  const budget = await readBudget();
  const { spent, limit, traffic } = budget;
  const state = { model: settings.model, spent, limit, traffic };
  if (budget.waitsUntil === null) return { ...state, problem: settings.hasKey ? null : NO_CLAUDE, mayPass: !settings.hasKey };
  const way = settings.isThroughNetlify ? 'Beklemeden sürdürmek için Netlify’da siteye kendi Claude anahtarınızı ekleyin (ANTHROPIC_API_KEY).' : 'Sınır, Netlify’daki AI_MONTHLY_DOLLARS ayarıyla değişir.';
  return { ...state, problem: tellToWait(budget, `O güne kadar yeni film yapılamaz. ${way}`), mayPass: false };
}

async function takePicture(hash: string, base64: string): Promise<Response> {
  // Every JPEG begins like this.
  if (!/^\/9j\/[\w+/]+={0,2}$/.test(base64) || hashOf(base64) !== hash) throw new HttpError(400, 'bad_picture', 'Resim okunamadı.');
  await stores.pictures().set(hash, base64, stamp());
  return DONE();
}

async function showPicture(hash: string): Promise<Response> {
  const base64 = await stores.pictures().get(hash, { type: 'text' });
  if (!base64) throw new HttpError(404, 'gone', 'Bu resim artık burada değil.');
  return new Response(Buffer.from(base64, 'base64'), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store' } });
}

const WAITING: Answer = { state: 'waiting', at: 0, by: null, pieces: [], problem: null };

async function takeQuestion(text: string): Promise<Response> {
  const id = hashOf(text);
  // The page may have been closed in the meantime. Then the answer is here already.
  if (await stores.answers().getMetadata(id)) return Response.json({ id });
  const { request } = JSON.parse(text) as Question;
  await roomFor(request);
  const wanted = new Set(picturesOf(request).map(hashIn));
  const here = new Set(wanted.size > 0 ? (await stores.pictures().list()).blobs.map(({ key }) => key) : []);
  const missing = [...wanted].filter((hash) => !hash || !here.has(hash));
  if (missing.length > 0) return Response.json({ missing }, { status: 409 });
  await stores.questions().set(id, text, stamp());
  await stores.answers().setJSON(id, { ...WAITING, at: Date.now() }, { ...stamp(), onlyIfNew: true });
  return Response.json({ id });
}

async function tellProgress(id: string, from: number): Promise<Response> {
  const found = await readAnswer(id);
  if (!found) throw new HttpError(404, 'gone', 'Bu soru artık burada değil.');
  const { state, at, pieces, problem } = found.answer;
  return Response.json({ state, silence: Date.now() - at, pieces: pieces.slice(from), problem } satisfies Progress, { headers: { 'cache-control': 'no-store' } });
}

async function forget(id: string): Promise<Response> {
  await Promise.all([stores.answers().delete(id), stores.questions().delete(id)]);
  return DONE();
}
