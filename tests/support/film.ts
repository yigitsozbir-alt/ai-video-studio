import type { Call, Turn } from './claude.ts';

/** What the model answers when a test asks for a film from V1 and V2, which are both at least three seconds long. */

export const SCORE = {
  ...{ title: 'Sakin', tempo: 120, meter: '4/4' },
  parts: [{ name: 'theme', instrument: 'flute' }],
  sections: [{ name: 'all', bars: 2, play: [{ part: 'theme', notes: 'A4' }] }],
};

export const PLAN = {
  ...{ title: 'Çubukların dansı', story: 'Çubuklar gelir ve gider.', format: { aspect: '16:9', fps: 30 }, language: 'tr' },
  shots: [
    { id: 's1', source: 'V1', in: 0.5, out: 1.5, volume: 0.5, why: 'Açılış.' },
    { id: 's2', source: 'V2', in: 1, beats: 2, volume: 0, why: 'Vuruşa oturur.' },
    { id: 's3', source: 'V1', in: 2, out: 3, volume: 0, why: 'Kapanış.' },
  ],
  music: [{ id: 'music', source: 'M1', volume: 0.7 }],
  sounds: [{ id: 'bell', source: 'ding', start: { shot: 's2' } }],
};

export const FINISH: Call = { tool: 'finish', input: { summary: 'Çubuklar dans eder.', decisions: ['Kısa tuttum, çünkü çekim az.'] } };

export const compose: Call = { tool: 'compose_music', input: { note: 'Sakin bir müzik yazıyorum.', score: SCORE } };

export const submit = (plan: object = PLAN): Call => ({ tool: 'submit_plan', input: { note: 'Kurguyu kuruyorum.', plan } });

export const change = (...changes: object[]): Call => ({ tool: 'change_plan', input: { note: 'Kurguyu değiştiriyorum.', changes } });

export const SIMPLE_PLAN = { ...PLAN, title: 'Yalın', shots: [{ id: 's1', source: 'V1', in: 0, out: 1, why: 'Tek çekim.' }], music: [], sounds: [] };

/** The shortest way to a film. */
export const simple = ({ number }: Turn): Call[] => (number === 1 ? [submit(SIMPLE_PLAN)] : [FINISH]);
