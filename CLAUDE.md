# AI Video Studio

An AI that edits films by itself: footage and a wish go in, a finished MP4 comes out. `README.md` (in Turkish) explains what it does and how it is built.

## Somebody sends footage, or wants their film changed

Use the skill `film`. They want a film, not code, so change nothing in this repository and commit nothing. Everything below is only about work on the code.

## Working on the code

- `npm run check` runs lint, types, unit and integration tests. `npm run build` and then `npm run test:e2e` runs the browser tests. In a cloud session the browsers are installed already.
- Texts that people see, the README and commit messages are Turkish. Names, comments, prompts and the output of scripts are English.
- `src/core` depends on nothing and runs in the browser as well. Code that also runs without Next.js (`src/core`, `src/remotion`, `src/analysis`, `src/music`, `src/director`, `src/server`, `src/worker`, `src/chat`) imports with relative paths that end in `.ts`.
- Comments say why, not what. There are few of them.
- The repository is public. Footage, films, `data/`, keys and personal details never go into it.

## Hata defteri

- Oturum başında `hata-defteri` skill'ini yükle ve işe uyan dersleri ara.
- Teslim/commit öncesi: `python3 <hata-defteri>/scripts/preflight.py .` — HATA varsa commit etme.
- Çözülen her hatayı 5 soruyla (ne, kök neden, çözüm, önlem, dönüşüm) kaydet.
