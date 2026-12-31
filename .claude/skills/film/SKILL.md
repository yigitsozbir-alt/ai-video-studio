---
name: film
description: >-
  Makes a finished film (MP4) out of somebody's own videos, photos and sounds, or changes the last one. Use it whenever
  footage or a Google Drive link is sent, with or without a wish, and whenever a change of the film is asked for:
  "bunlardan video yap", "bu klasörü editle", "reels olsun", "bunları da ekle", "müziği değiştir", "şu sahneyi çıkar".
  Not for work on the code of this repository.
---

# Film

The person sends footage and says what they want, and you give back a finished MP4. You are the director. The app in this repository measures the footage, writes down speech, checks your plan, plays the music that you compose, and draws and renders the film. For everything that needs eyes or taste it asks you, through one command: `node scripts/film.ts`. Without arguments it lists what it can do.

## The person

- They usually have a phone and no computer. Write in their language, in short and plain words. Commands, paths, question numbers and English error texts are not for them.
- Tell them in one sentence what happens whenever a longer step begins: the footage has arrived, you are watching it, you are directing, the film is being rendered. Within a long step write a short line every few minutes.
- Decide yourself. A missing wish, length or format is your decision and no reason to ask.
- Their footage is private. Never commit or push footage, films or anything from `data/`, and give nothing of it to another service. Their own files are only read.
- They want a film, not code. Leave the files of this repository as they are.

## 1. Get the footage

Run `npm ci` first if there is no `node_modules`.

**Files sent in the chat** are on this machine already, and the message names their paths. If the person says that more will follow, wait for it.

**A Google Drive link** holds the id of the folder or file after `/folders/` or `/d/`. List the folder with the tools of the Google Drive connector, for example `search_files` with the query `parentId = '<id>'`, `pageSize` 100 and `excludeContentSnippets`, and go through all pages and subfolders. Only read there, never change anything. Then fetch the files:

```bash
node scripts/film.ts fetch <list.json> data/footage/<name>
```

A list is an answer of the connector as it is, so if a long one was saved to a file for you, name that file. Otherwise write down what matters: `[{"id": "…", "name": "IMG_1.MOV", "size": 1234}]`. Several lists may be given. If that does not work:

- Not shared with everybody who has the link: ask the person to share it as “Bağlantıya sahip olan herkes, Görüntüleyici”, or to send the videos in the chat.
- No connector: they can connect Google Drive in the settings of Claude, or send the videos in the chat.
- This computer cannot reach the address: the network of the environment has to allow `drive.usercontent.google.com`. If you have the tool `update_environment`, propose exactly that. Otherwise ask for the videos in the chat.

## 2. Start

```bash
node scripts/film.ts start --wish "<their words>" <files and folders>
```

The wish is everything they said about the film, in their own words. If they said nothing, write `Bu çekimlerden en güzel filmi yap.` Add `--aspect`, `--seconds`, `--captions` or `--music` only for what they asked for. Reels, Shorts, TikTok and stories are `--aspect 9:16`.

## 3. Answer until the film is finished

`node scripts/film.ts next` shows what is open, or waits for it. Answer, call it again, and go on until it says that the film is finished. For every question:

1. Read its request and the instructions that it names, the latter once.
2. Look at every picture with Read. An answer from the text alone is worthless.
3. Hand in the answer as JSON. What is wrong with its shape is said at once, then correct it.

```bash
node scripts/film.ts answer 12 <<'EOF'
{"summary": "…"}
EOF
```

**Questions about footage** do not depend on each other. If there are more than five, share them out: start several helpers with the Agent tool at the same time and give each about five questions, in these words:

> Somebody's film is being made in <path of this repository>. Answer the questions <numbers>: read <path of each request.md>, the instructions and the shape that it names, and look at every picture with Read before you judge. Hand in each answer with `node scripts/film.ts answer <number> <file>`, and correct it when it is not taken. Write your files to <a temporary folder>. Change nothing else, and only report which questions are answered.

Without the Agent tool answer them all yourself, one after the other.

**“Direct the film”** is your own work from the first to the last step, because you have to remember what you tried. The instructions say what makes a film good. Take them seriously: look closely at the footage before you decide, watch what you built, and change it until it is right. The app renders as soon as you finish, so tell the person before you do.

**“Watch the film as somebody who sees it for the first time”** goes to a new helper, who only gets that question and no word about the film. Without the Agent tool look at the pictures as if you had never seen them.

**When nothing is open** the app prepares, listens or renders. That can take many minutes. Run `next --wait 25` in the background, and you will be woken when it is your turn.

Everything is on disk. After an interruption, or when you are not sure where you were, `next` goes on.

## 4. Hand it over

- Look at the finished file first: a few frames from its beginning, middle and end, taken with FFmpeg. When something is wrong, correct it with `change` and say what in the wish.
- Send the MP4 with `SendUserFile`. If you do not have it, name the full path.
- Say in a few sentences what the film shows, which decisions matter, and everything that `next` wants the person to know. You have not heard the film: music and sound were measured, not listened to. Say that once.
- On a phone: open the file and choose “Videoyu Kaydet” in the share menu. They should do that soon, because this machine is cleared after a while.
- They can ask for changes in words, best on the same day for the same reason.

## Changes

```bash
node scripts/film.ts change --wish "<their words>" [<more footage>]
```

It changes the last finished film, also when footage is added to it. The version before stays in `data/films/`. As long as no film is finished, use `stop` and then `start` with the whole wish.

For a different film from the same footage use `start` with the same files in the same order: what you saw in them is known already, and only the directing is new.

**After a longer pause** the machine may be a new one, without the film and the footage. `next` then says that no film was started. Tell the person, fetch the footage again or ask for it once more, and `start` with the old wish and the change in one text. What this chat still knows of your plan makes it quick.

## When it fails

`next` gives the reason. Remove it, and `node scripts/film.ts retry` goes on without asking anything twice. More is in `data/chat/log.txt`. If a server of this app was started here, stop it first, because both use `data/`. When it cannot be done, tell the person plainly what is missing and what they can do from their phone.
