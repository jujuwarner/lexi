# Lexi

A personal spaced-repetition vocabulary tool for language learning — built to
replace a Quizlet habit with something that actually fits how I read and
study.

## Why this exists

Most flashcard apps make you stop reading, open the app, and manually build a
card before you can keep going — enough friction that new words often just
don't get captured. Lexi is built around the opposite workflow: while I'm
reading, I tell Claude the word and the sentence I found it in, Claude writes
the definition, and it's saved. No context-switching, no manual card-building.

Review happens separately, on my own schedule, using a real implementation of
the SM-2 spaced-repetition algorithm (the same algorithm behind Anki).

## How it works

**Adding words** happens conversationally, through a Claude Code skill
(`.claude/skills/add-word/`). I share a word — usually with the sentence it
appeared in — and Claude:
1. Confirms the specific sense of the word from context
2. Writes an English translation
3. Writes a definition *in the target language itself*, not just a
   translation gloss
4. Appends a new entry to `vocab.json`

The language-native definition is a deliberate design choice, not an
afterthought. Producing and reading a definition in the language you're
learning is a stronger comprehension exercise than a translation gloss — it
keeps you thinking in the language rather than just mapping words back to
English.

**Reviewing** happens either in the terminal or in a browser — same review
logic and same `vocab.json` either way, just two interfaces on top of it.

CLI:

```bash
python3 review.py
```

Web UI:

```bash
python3 run_ui.py
```

It shows whatever cards are due today, one at a time, in one of two modes:

- **Write (the default)** — you're shown the English meaning and type the
  target-language word from memory, article included for French nouns
  (e.g. "la cigogne"). Typed answers get checked against the correct form,
  with some leeway for accent typos and missing/wrong articles — those get
  flagged as "close" rather than marked wrong outright.
- **Recognize** — you see the word, recall the meaning yourself, then
  reveal and self-report honestly whether you actually knew it.

Write mode is the default because production (typing a word from memory) is
a meaningfully stronger recall test than recognition — the same reasoning
behind the "no AI during composition" principle elsewhere in the learning
roadmap. Recognize mode is still there for days that call for something
lighter.

**There's no manual Hard/Good/Easy self-rating.** An earlier version asked
for that on every card, the same way Anki does — but in practice it went
mostly unused: you only ever rate a word *after* getting it right, by which
point it rarely feels "hard" even when it genuinely was a struggle to get
there. So difficulty now comes from actual behavior instead of in-the-moment
self-report:

- Missing a word — on the first attempt *or* on a retry — immediately
  triggers a same-screen retype: same prompt, a fresh input, no jump to a
  different card. This happens on the spot, while the word is still fresh.
- If a word gets missed enough times in one session (3+, cumulative across
  first attempt and retries) before you eventually get it right, it's
  auto-flagged **priority** — reviewed more often going forward. This is a
  forward-looking signal only; it never changes the SM-2 outcome that
  already got locked in for that session's actual review.
- You can also flag any card priority manually at any time (the ☆/★ toggle
  in both modes), independent of the auto-flagging.

The real SM-2 rating (the thing that actually schedules the next review
date) is now computed automatically from how the answer checked — exact,
close, or wrong — not from a self-reported scale. Retyping after a miss is
purely for practice; it never submits a second rating for the same word.

## The SM-2 algorithm

Every card tracks three numbers: `repetitions` (how many times in a row
you've remembered it), `easiness` (a multiplier that grows for words you find
easy and shrinks for ones you find hard), and `interval` (days until the next
review). After each review, all three update based on how well you did —
forget a word and it resets to daily review; remember it easily several times
in a row and the interval stretches out, sometimes to weeks or months. Over
time this converges on showing you each word right around the point you're
about to forget it, which is where spaced repetition gets its actual value
over just re-reading a list repeatedly.

The full implementation is in `review.py` — it's short and commented enough
to read end to end if you want to see exactly how it works.

## Data model

Everything lives in `vocab.json`, a flat array of entries:

```json
{
  "id": 1,
  "word": "s'égarer",
  "language": "fr",
  "translation_en": "to lose one's way, to wander off, to stray",
  "definition_in_language": "Se perdre, ne plus savoir où l'on est ou où l'on va.",
  "source_sentence": "Le chat semblait s'égarer dans les couloirs sombres du vieux manoir",
  "source_title": "Le Comte de Monte-Cristo",
  "date_added": "2026-09-07",
  "tags": [],
  "cultural_note": "",
  "gender": null,
  "era": null,
  "srs": {
    "repetitions": 0,
    "easiness": 2.5,
    "interval": 0,
    "next_review": "2026-09-07",
    "last_reviewed": null
  }
}
```

`era` is an optional, controlled-vocabulary tag (`review.py`'s `ERAS`
registry — e.g. `"serfdom_era"`, `"archaic"`) for words genuinely tied to a
specific bygone period, not everyday vocabulary. Purely a visual signal — a
small colored chip in review — and it never touches scheduling. Most
entries leave it `null`.

`gender` is `"m"` or `"f"` for nouns (French has only two), and `null` for
everything else (verbs, adjectives, adverbs). This isn't just metadata —
`review.py` displays nouns with their article (e.g. "la cigogne") rather than
the bare word, so gender gets practiced as part of recalling the word itself,
the same way it actually gets used, instead of being a separate fact to
memorize on the side.

`aspect_pair` (optional, Russian verbs only) is
`{"imperfective": "уступать", "perfective": "уступить"}`. It turns the entry
into a dual-aspect card: Write mode asks for both forms in two labeled
inputs, checked and scheduled together as one card with one `srs` history.
Both exact = exact, an accent slip on either = close, a miss on either =
wrong. `word` stays the plain imperfective string. See IDEAS.md for the
design notes.

`cultural_note` is populated only when a word carries real cultural or
historical weight — a period-specific term, an idiom with a documented
origin, a word whose meaning is tied to a specific historical institution or
event. Most everyday words leave it empty; it's a bonus, not an obligation on
every entry. When present, it also surfaces during review — a story or
historical hook tends to make a word stick better than a bare definition
alone. Finding further reading (articles, deeper history) is intentionally
*not* automated here — it stays an on-demand ask ("find me an article about
this") rather than a step baked into every word capture, so the core
add-a-word flow stays fast for the common case.

`language` is a short code (`fr`, `ru`, `zh`) — the schema was designed to
support Russian and Mandarin from the start, and Russian is now genuinely
live and in daily use alongside French (both in the many hundreds of
entries, growing from ongoing reading — currently *Отцы и дети* and
*Муму*). Mandarin hasn't started yet; it'll eventually need additional
fields (character, pinyin, tone) that don't apply to alphabetic languages —
that extension stays deferred until the Mandarin-specific project work is
further along, rather than guessed at now.

**Multiple languages in the pool at once:** review sessions (CLI and web UI
both) only ask which language to review when there's actually more than one
due on a given day — which, now that Russian and French are both live, is
the normal case rather than a hypothetical. Articles are French-only too: `display_word()` only ever attaches "le/la/l'"
when an entry's `language` is `"fr"`, so a Russian noun's `gender` (which can
be `"m"`, `"f"`, *or* `"n"` — Russian has three) stays informational rather
than triggering a (wrong) French article.

## Not everything gets added

A lesson from an old Quizlet habit: recording every unknown word regardless
of how useful it actually is to practice leads to spending real review time
on things like the name of a specific tree species that will probably never
come up again. Lexi is built to avoid repeating that.

Two things enforce this:
- **Asking about a word and adding it to the pool are different actions.**
  Asking Claude what something means, in conversation, never touches
  `vocab.json` on its own — only an explicit request to add it does.
- **The add-word skill flags words that look rare, narrowly technical, or
  archaic/dated before adding them**, and asks whether it's actually worth
  active practice or just worth understanding right now. Words added despite
  the flag (common for archaic terms in older texts — worth recognizing, not
  necessarily worth being able to produce) get tagged (`"archaic"`, `"rare"`,
  `"technical"`) rather than blending in indistinguishably with everyday
  vocabulary, so the pool stays legible even as it grows.

## Keeping the prompts honest

A card is only a real recall test if the prompt doesn't accidentally hand
you the answer. Two leak patterns turned up in practice, both now guarded
against in the `add-word` skill before an entry is ever saved:

- **Same-word leaks** — an English translation that restates the target
  word's own root in parentheses (e.g. defining a derived word by
  literally showing the base word it's built from) effectively answers the
  question inside the prompt itself. Caught across a sweep of the existing
  deck and fixed by moving that kind of etymological note into
  `cultural_note` instead, which only displays *after* the answer is
  revealed — the interesting "oh, that's why" context survives, the leak
  doesn't.
- **Loanword leaks** — more specific to Russian than French: if a word's
  correct English gloss is just an English-accented transliteration of the
  word itself (тройка → "troika," тарантас → "tarantas"), writing that
  gloss as the prompt lets you answer by transliterating the English prompt
  back into Cyrillic, without recalling the word from memory at all. The
  fix is the same shape — describe the underlying concept in plain English,
  and save the "this is usually called X in English" fact for
  `cultural_note`.

**Niche words also don't compete evenly with everyday vocabulary from day
one.** Entries tagged `archaic`, `rare`, or `technical` get a 14-day-out
`next_review` instead of today, pushing their first appearance out rather
than flooding review with a chapter's worth of one-off period terms the
moment they're captured. It's a data-only decision — `due_today()` just
checks the date — so it needed no scheduling-logic changes, only a
different starting value.

## Why this design (the pedagogy behind it)

The whole tool is built around retrieval before feedback, not feedback
available throughout. Both the "no AI assistance while reading, only after"
principle in the broader learning roadmap this project belongs to, and the
SM-2 algorithm itself, rest on the same underlying idea from second-language-
acquisition research (related to Bjork's desirable-difficulties research,
and to the "generation effect"): struggling to recall something yourself,
then getting corrected or reinforced, builds a stronger memory trace than
having the answer available the whole time. Lexi doesn't quiz you *while*
you're reading — it captures the word, then makes you actually retrieve it
later, on a schedule designed to hit right before you'd naturally forget it.

**The same principle applies one step earlier than the tool itself covers,
and that's on the reader, not the code.** Reflexively asking for a
definition the moment an unfamiliar word shows up, the same way Lexi's
review mode avoids giving feedback throughout, skips the same productive
struggle Bjork's research is actually about. So the real-world rule I've
settled on: let the word sit and try to infer it from context first, and
only ask when comprehension genuinely requires it or the word seems worth
deliberately practicing — not on reflex. Worth being precise about *which*
difficulties are worth sitting with, though (a distinction the same Bjork
paper is careful to draw): a word that's actually inferable from context,
cognates, or repetition is worth the struggle. A word like чуланчик or
барщина — a specific historical term with no compositional transparency —
isn't; there's nothing to infer, so asking immediately there isn't
skipping a desirable difficulty, it's just getting information that
guessing was never going to produce anyway.

## The web UI

`run_ui.py` starts a small local server (`api.py`, built with FastAPI) and
opens the review interface in your browser. It's a thin wrapper, not a
second implementation — `api.py` imports `review.py` directly and reuses its
SM-2 logic, word display, and answer-checking as-is. The only new code is
the API layer (a handful of endpoints: what's due, check an answer, submit a
rating, toggle priority) and the browser page itself (`web/`) that calls them.

Runs entirely on `127.0.0.1` (your own machine) — nothing is reachable from
the internet, there's no account, and there's nothing to pay for. Stop it
any time with Ctrl+C.

This also fixes something the CLI genuinely couldn't: typing accented
characters. Terminal apps don't support macOS's press-and-hold accent
popup, so getting é/è/ê/ç into a terminal review session meant memorizing
Option-key dead-key combos. A browser text field is a normal Cocoa text
input, so the built-in accent popup just works.

The API/frontend split is also intentional groundwork, not just how FastAPI
happens to work: if this ever becomes a phone-installable app (a PWA), it
would talk to this same API rather than needing its own copy of the review
logic. Nothing about that is built yet — this is browser-only, at your own
desk, for now — but the separation means it wouldn't require a rebuild.

### Ask Claude panel

The **Ask Claude** button in the corner opens a chat with Claude Code,
running inside Lexi through the [Claude Agent
SDK](https://code.claude.com/docs/en/agent-sdk/overview) (`chat.py`, `web/chat.js`).
It's for the things that used to mean switching to a terminal mid-review:
asking what a word means, adding it, or fixing a leaky clue.

- **It knows the card on screen.** Each message carries the card's id and
  whether its answer has been revealed. Before the reveal, Claude refers to
  it as "this card" and doesn't name the word.
- **It follows the same workflow as the terminal**, because the rules live
  in `CLAUDE.md`, which Claude Code loads in both places: duplicate check,
  leak check, two-aspect cards, propose first and add on a yes.
- **It can only edit `vocab.json`.** It can read the project and run
  `python3`. Every other action that would need approval is denied, since
  there's no one at a terminal to approve it. Code changes and commits
  still go through the terminal.
- **It can add images.** Ask for a picture and it searches Wikimedia
  Commons (`images.py`). The results appear as numbered thumbnails, and
  clicking one puts it on the card. Only reusable licenses show up, and
  the license is checked again before download. The image is resized,
  saved and credited in this README automatically, and a credit that would
  give away the answer is rejected.
- **Conversations continue** across messages and page reloads. "New chat"
  starts over.
- After an edit, the card on screen picks up the change right away.

It uses whatever the local Claude Code is signed in with, or
`ANTHROPIC_API_KEY` if that's set. Needs `pip install claude-agent-sdk` and
Claude Code installed.

## Mandarin characters

Mandarin has its own practice, separate from the French and Russian vocab cards. Words live in `mandarin.json`, the scheduling and answer checking in `mandarin.py`, and the screen in `web/zh.js`.

Each word is a triangle of characters, sound and meaning, and Lexi practices all six directions (characters → meaning, sound → characters, and so on), each on its own SM-2 schedule. Two rules keep it manageable:

- **One direction per word per day.** Seeing 谢谢 → "thank you" would give away "thank you" → 谢谢 later in the same session.
- **5 new words a day** (`NEW_WORDS_PER_DAY`). A new word starts with characters → meaning, and its other directions come in one at a time on days when none of its directions are due.

Every answer is typed and checked automatically; nothing is self-graded. A typed meaning counts if it matches one of the card's meanings or its `also_accept` alternatives, allowing one typo, a plural -s and articles. Pinyin answers can be typed with tone marks (nǐ hǎo) or tone numbers (ni3 hao3). Right syllables with the wrong tones count as a miss, with a "check the tones" message. Characters are typed with macOS's Pinyin keyboard. The sound comes from the Mac's built-in Mandarin voice through the browser's speech synthesis, so there are no audio files. For a better voice, download a Premium or Enhanced Mandarin voice in System Settings → Accessibility → Spoken Content, and Lexi will use it.

## Image credits

### Home-screen language tiles

From Wikimedia Commons, resized to 800px wide, in `web/assets/tiles/`.

- `fr_patisserie.jpg`: pastries in the window of the L. Bourbon pâtisserie, Brive-la-Gaillarde, by Le grand Cricri, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) ([source](https://commons.wikimedia.org/wiki/File:Pastry_assortment_from_Vitrine_de_la_p%C3%A2tisserie_L._Bourbon_%C3%A0_Brive-la-Gaillarde,_France.JPG))
- `ru_blini.jpg`: blini with tea, by Ninaras, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) ([source](https://commons.wikimedia.org/wiki/File:Russian_blini.jpg))
- `zh_xiaolongbao.jpg`: crab xiaolongbao at Nanxiang, Shanghai, by Matt's Life, [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) ([source](https://commons.wikimedia.org/wiki/File:Crab_xiaolongbao_in_shanghai.jpg))

### Vocab-card images

A handful of vocab entries (specific, unfamiliar physical objects where
even the English gloss doesn't paint a clear picture — see IDEAS.md) carry
an optional image. Originally always reveal-only (shown after answering,
alongside cultural_note); as of 2026-11-14 `image_in_prompt: true` is the
default for new images instead (shown while guessing, not held back) --
see the дилижанс/бекас-era entries below for when that default flipped.
Credits are written to avoid naming the headword, its transliteration, or
its plain English gloss, since `image_in_prompt` entries show the credit
before you've answered — reveal-only credits don't have that constraint,
but the five below were retrofitted with safe credits anyway when they
were upgraded from reveal-only to image_in_prompt on 2026-11-16.

- **шинель** (id 393) — a Russian soldier in a long military-style coat,
  1862, via
  [New York Public Library Digital Collections](https://commons.wikimedia.org/wiki/File:Russian_soldier_from_1862.JPG),
  from Wikimedia Commons. Public domain (published before 1931).
  `image_in_prompt: true`.
- **тулуп** (id 408) — Sergey Ivanov, portrait of a peasant bundled in
  this kind of coat on a sled (1904-1905), via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:S._V._Ivanov._Peasant_in_the_sled._(1904-1905).jpg)
  (Tatarstan State Museum of Fine Arts). Public domain (artist died 1910).
  `image_in_prompt: true`.
- **сюртук** (id 796) — a man's coat of this style, France, c. 1816-1820,
  via
  [Los Angeles County Museum of Art](https://commons.wikimedia.org/wiki/File:Man%27s_silk_and_wool_twill_frock_coat_c._1820.jpg),
  from Wikimedia Commons. Public domain. `image_in_prompt: true`.
- **картуз** (id 481) — Vasily Vereshchagin, portrait of a boy wearing
  this kind of cap (1880-1901), via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Парень_в_черном_картузе.jpg)
  (Kyiv National Art Gallery). Public domain (published before 1931).
  `image_in_prompt: true`.
- **косынка** (id 544) — Hariton Platonov, portrait of a girl wearing
  this kind of headscarf (1896), via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Платонов_Дівчина-українка_1896.jpg).
  Public domain (artist died 1907). `image_in_prompt: true`.
- **бекас** (id 551) — a Common Snipe (*Gallinago gallinago*), Dümmer,
  Germany, 2022, photo by TRinaud via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Common_snipe_(Gallinago_gallinago)_2022.jpg).
  CC BY 4.0 — attribution required, unlike the public-domain images
  above. This one's also the first exception to reveal-only placement
  (`image_in_prompt: true`): for a specific bird species, the picture
  itself is a more direct cue than the definition, so it's shown in the
  Write-mode prompt instead of held back for the reveal. After trying
  this one, Julia decided she preferred it generally — `image_in_prompt`
  is now the *default* for every image added from here on, not a rare
  exception (the reveal-only path still exists in code for the first
  five images above, added before the default flipped).
- **леший** (id 778) — Viktor Vasnetsov, costume sketch for the forest
  spirit in Rimsky-Korsakov's opera *Snegurochka* (1885), via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Leshiy_by_Vasnetsov.jpg).
  Public domain (artist died 1926). `image_in_prompt: true`.
- **армяк** (id 842) — Ilya Repin, *They Did Not Expect Him* (1884-1888),
  detail cropped locally from the full painting, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:They_did_not_Expect_Him.jpg)
  (Tretyakov Gallery). Public domain (artist died 1930).
  `image_in_prompt: true`.
- **grue** (id 8) — a Common Crane (*Grus grus*), photo by Andreas
  Trepte (www.avi-fauna.info), via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Common_crane_grus_grus.jpg).
  CC BY-SA 2.5. `image_in_prompt: true`. First French-language entry
  to get a vocab image — the rest so far were all Russian.
- **corbeau** (id 9) — a Common Raven (*Corvus corax*), photo by Frank
  Schulenburg, Point Reyes National Seashore, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Corvus_corax_clarionensis,_Point_Reyes_National_Seashore.jpg).
  CC BY-SA 4.0. `image_in_prompt: true`.
- **capote** (id 17), military sense specifically — a French WWI
  infantryman uniform display showing the model 1915 capote (the
  "horizon blue" greatcoat), photo by Wikimedia Commons user
  historicair, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:French_soldier_uniform_WWI.jpg).
  CC BY-SA 3.0. `image_in_prompt: true`. Picked deliberately for the
  military meaning — "capote" also means a convertible's soft top or,
  informally, a condom, and the image only applies to the sense this
  card is actually testing.
- **espingole** (id 27) — an English flintlock blunderbuss, 18th
  century, Morristown National Historical Park, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:English_flintlock_blunderbuss.jpeg).
  Public domain (U.S. federal government work). `image_in_prompt: true`.
- **casaque** (id 58), modern-French-default sense specifically — a
  jockey in racing silks at Keeneland, Lexington, Kentucky, photo by
  David Ohmer, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Lexington_Kentucky_-_Keeneland_Jockey_(2145203304)_(2).jpg).
  CC BY 2.0. `image_in_prompt: true`.
- **caille** (id 63) — a Common Quail (*Coturnix coturnix*), Fraunberg,
  Bavaria, photo by Christoph Moning, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Coturnix_coturnix,_Fraunberg,_Bayern,_Deutschland_1,_Ausschnitt.jpg).
  CC BY 4.0. `image_in_prompt: true`.
- **faisan** (id 114) — a male Common Pheasant (*Phasianus colchicus*),
  Oulu, Finland, photo by Estormiz, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Phasianus_colchicus_Oulu_20200524_02.jpg).
  CC0 (public domain). `image_in_prompt: true`.
- **tourterelle** (id 115) — a European Turtle Dove (*Streptopelia
  turtur*), Hungary, photo by Charles J. Sharp, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Turtle_dove_(Streptopelia_turtur_turtur)_Hungary.jpg).
  CC BY-SA 4.0. `image_in_prompt: true`.
- **pie-grièche** (id 119) — a Red-backed Shrike (*Lanius collurio*),
  Lake Kerkini, Greece, photo by Antonios Tsaknakis, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Red-backed_shrike.jpg).
  CC BY-SA 4.0. `image_in_prompt: true`.
- **mésange** (id 120) — a Eurasian Blue Tit (*Cyanistes caeruleus*),
  Lancashire, UK, photo by Francis C. Franklin, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Eurasian_blue_tit_Lancashire.jpg).
  CC BY-SA 3.0. `image_in_prompt: true`.
- **cigogne** (id 3, French) and **аист** (id 906, Russian) — both use
  the same photo (same species, same everyday word in both languages):
  a White Stork (*Ciconia ciconia*), Białowieża, Poland, photo by
  Charles J. Sharp, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:White_stork_(Ciconia_ciconia)_Białowieza.jpg).
  CC BY-SA 4.0. `image_in_prompt: true`.
- **chaume** (id 16) — a thatched roof detail, Normandy, France, photo
  by Jebulon, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Window_and_unfinished_thatch_roof_Normandy.jpg).
  CC0 (public domain). `image_in_prompt: true`. Picked the roofing sense
  over the stubble-field sense since it reads more immediately — same
  material, two uses of the word.
- **cimeterre** (id 65) — an Ottoman pala-type kilij with its scabbard,
  photo by Worldantiques, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Pala_type_of_kilij.jpg).
  CC BY-SA 3.0. `image_in_prompt: true`.
- **ясень** (id 695) — a mature European ash tree (*Fraxinus
  excelsior*), Arboretum de Chèvreloup, Rocquencourt, France, photo by
  Matthieu Sontag, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Fraxinus_excelsior_tree.jpg).
  CC BY-SA 3.0. `image_in_prompt: true`.
- **сусальное золото** (id 766) — a craftsman applying gold leaf to a
  carved frame, photo by Juangonzalez64 at English Wikipedia, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Goldleaf.jpg).
  Public domain. `image_in_prompt: true`.
- **казакин** (id 519) — Aleksander Orłowski's 1814 portrait of Denis
  Davydov on horseback in a kazakin, cropped to the upper body, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Denis_Davidov.jpg)
  (the same image Russian Wikipedia uses to illustrate the word). Public
  domain. `image_in_prompt: true`.
- **кафтан** (id 714) — Sergei Prokudin-Gorsky's c. 1910 color photograph
  of A. P. Kalganov in a long belted kaftan, Zlatoust, cropped to him, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Sergey_Mikhaylovich_Prokudin-Gorsky_-_A.P._Kalganov_with_son_and_granddaughter,_ca._1910.jpg)
  (Library of Congress). Public domain. `image_in_prompt: true`.
- **pierre à fusil** (id 140) — a worked gunflint from a Post-Medieval
  (probably 17th-century) firearm, via the
  [Portable Antiquities Scheme / Trustees of the British Museum](https://commons.wikimedia.org/wiki/File:Post_Medieval_gun_flint,_probably_17th_century._(FindID_96393).jpg),
  on Wikimedia Commons. CC BY-SA 4.0. `image_in_prompt: true`.
- **alambic** (id 147) — a distillation apparatus of this kind,
  depicted in a medieval manuscript, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Alambik1.jpg).
  Public domain. `image_in_prompt: true`.
- **tricorne** (id 153) — an Italian wool hat of this style, mid-18th
  century, via the
  [Metropolitan Museum of Art](https://commons.wikimedia.org/wiki/File:Tricorne_MET_DP-642-001.jpg)
  (Rogers Fund, 1926), on Wikimedia Commons. CC0 (public domain).
  `image_in_prompt: true`.
- **guêtré** (id 156) — an illustration of this leg covering, by David
  Ring (commissioned by Europeana Fashion, MoMu – Fashion Museum
  Antwerp), via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Gaiters_(clothing).jpg).
  CC0 (public domain). `image_in_prompt: true`. Also fixed a cognate
  leak here -- translation_en said "gaitered" outright.
- **крапива** (id 875) — Caterpillars feeding on this plant, Ruggeller Riet, Liechtenstein. Photo by Charles J. Sharp, via Wikimedia Commons, CC BY-SA 4.0. Source: [File:Peacock (Aglais io) caterpillars on stinging nettle (Urtica dioica) Ruggeller Riet.jpg](https://commons.wikimedia.org/wiki/File:Peacock_(Aglais_io)_caterpillars_on_stinging_nettle_(Urtica_dioica)_Ruggeller_Riet.jpg). Added from the Ask Claude panel. `image_in_prompt: true`.

All of these are resized locally (longest side capped at 500px) to keep file
sizes reasonable; originals untouched elsewhere. More may be added the
same deliberate, one-at-a-time way described in IDEAS.md — never
auto-generated for every concrete noun.

## Status

v2 — manual definitions via Claude (no API calls from the tool itself), JSON
storage, CLI and browser-based review (Write and Recognize modes, both),
automatic retry-based difficulty signal replacing manual self-rating,
priority flagging (automatic and manual), era tagging, and two generations
of answer-leak fixes baked into the add-word skill. Russian and French are
both genuinely live; Mandarin isn't started yet.

See `IDEAS.md` for design discussion on what's next but not built
(grammar-construction drills as a separate review mode, deeper niche-word
scheduling weight, a review-stats view) and the author's broader
[language + AI learning roadmap](../career-agent/learning_roadmap.md) for
how this fits the bigger picture (auto-fetched definitions, character-aware
scheduling for Mandarin, semantic search across entries, possibly a PWA if
the web UI gets real daily use).
