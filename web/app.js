// Lexi web UI — talks to api.py over the same-origin /api/* routes.
// No review logic lives here; this just renders cards and relays your
// answers/ratings to the backend, which is the only place SM-2 actually runs.

const LANGUAGE_NAMES = { fr: "French", ru: "Russian", zh: "Mandarin" };

let allDueCards = []; // everything due today, before any language filter
let cards = []; // the live session queue -- grows as missed cards get requeued
let index = 0;
let mode = null; // "write" | "recognize"
let reviewedCount = 0; // genuine first attempts only, not retries
let sessionLanguage = null; // which language the current session is for --
// lets the "keep going on backlog" option know what to fetch more of

// The progress display's denominator/numerator are deliberately NOT
// index/cards.length -- that pair grows every time something gets
// requeued, which reads as "more words got recommended" when really
// it's the same word coming back around. `totalRecommended` is captured
// once, at session start, and never changes; `pendingIds` starts as every
// recommended word's id and only loses one once it's genuinely done
// (missing it doesn't remove it -- see submitReviewFirstAttempt/
// advanceAfterRetry), so the displayed count only moves forward on real
// completions.
let totalRecommended = 0;
let pendingIds = new Set();

// How many times a word has been missed so far this session (first
// attempt + any failed retries), keyed by id. This is the difficulty
// signal now -- see resolveRetryAttempt() -- replacing manual Hard/Good
// /Easy self-rating, which went mostly unused in practice: you only ever
// rated a word AFTER getting it right, by which point it rarely felt
// "hard" even when it genuinely was. A word that takes real, repeated
// struggle gets auto-flagged priority once it's finally answered
// correctly, instead.
let wrongCounts = {};
const PRIORITY_RETRY_THRESHOLD = 3;

// Guards against a rapid double-submit (two Enter presses, or Enter then
// clicking Check, before the first request round-trips) firing the advance
// logic twice for the same card. Without this, a double-fire double-posts
// /api/review for that word and increments `index` by 2 -- silently
// skipping the next card in the queue and duplicating the retry copy.
// Set the instant a card starts being processed; cleared only once the
// next card is actually rendered.
let isProcessing = false;

const el = (id) => document.getElementById(id);

async function api(path, options) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
  return res.json();
}

// Refreshes the "✓ Done for today" / backlog notes in the header so they
// track a session as it happens -- without this, they're frozen at
// whatever /api/status reported on page load and never budge while you
// review, even though every /api/review call is quietly moving them.
// Not awaited by callers -- it shouldn't hold up advancing to the next
// card just to update header text.
async function refreshHeaderNotes() {
  const status = await api("/api/status");
  renderCompletedNote(status.completed_languages);
  renderBacklogNote(status.backlog);
}

async function postReview(id, quality) {
  await api("/api/review", {
    method: "POST",
    body: JSON.stringify({ id, quality }),
  });
  refreshHeaderNotes();
}

function updateProgress() {
  if (!totalRecommended) return;
  const completed = totalRecommended - pendingIds.size;
  el("progress").textContent = `${completed} of ${totalRecommended} recommended`;
}

function showSection(id) {
  for (const s of ["language-picker", "language-home", "mode-picker", "empty-state", "write-card", "recognize-card", "zh-card", "done-state"]) {
    el(s).classList.toggle("hidden", s !== id);
  }
  document.body.classList.toggle("at-home", id === "language-picker" || id === "language-home");
  el("today-plan").classList.toggle("hidden", id !== "language-picker");
}

function renderRevealHtml(data) {
  let html = `<p class="field-label">${(cards[index]?.language || "fr").toUpperCase()} definition</p><p>${data.definition_in_language}</p>`;
  // Skip it here if it was already shown in the prompt (image_in_prompt)
  // -- no point repeating the same picture twice in one card.
  if (data.image && !cards[index]?.image_in_prompt) {
    // Reveal-only, deliberately -- showing this earlier (in the prompt
    // itself) would change what's being tested, so it's treated purely
    // as a memory aid alongside the definition, the same way
    // cultural_note already works. (Unless image_in_prompt opts out of
    // that, per-entry -- see above.)
    html += `<img class="vocab-image" src="${data.image}" alt="${data.word || data.expected || ""}" />`;
    if (data.image_credit) {
      html += `<p class="image-credit">${data.image_credit}</p>`;
    }
  }
  if (data.source_sentence) {
    html += `<p class="field-label">From</p><blockquote>"${data.source_sentence}"${data.source_title ? ` — ${data.source_title}` : ""}</blockquote>`;
  }
  if (data.cultural_note) {
    html += `<div class="cultural-note">🌿 ${data.cultural_note}</div>`;
  }
  return html;
}

// A plain "move on when you're ready" affordance for a first attempt
// that was already correct -- no rating to make, just pacing control so
// you can still read the definition/cultural note before advancing.
function renderContinueButton(container, onContinue) {
  container.innerHTML = "";
  const btn = document.createElement("button");
  btn.textContent = "Continue →";
  btn.className = "primary";
  btn.addEventListener("click", onContinue);
  container.appendChild(btn);
  container.classList.remove("hidden");
  // Focus it so Enter activates it directly, same as pressing Enter in
  // the write-input to submit -- no reaching for the mouse needed.
  setTimeout(() => btn.focus(), 0);
}

// Shared by both the Write-mode immediate retype and the later queued
// retry drill (either mode): updates the wrongCounts/priority difficulty
// signal for a word that was missed earlier this session, and reports
// back whether it should be requeued for another pass.
function resolveRetryAttempt(entry, gotIt) {
  if (gotIt) {
    const totalWrong = wrongCounts[entry.id] || 0;
    delete wrongCounts[entry.id];
    pendingIds.delete(entry.id);
    if (totalWrong >= PRIORITY_RETRY_THRESHOLD && !entry.priority) {
      api("/api/toggle_priority", {
        method: "POST",
        body: JSON.stringify({ id: entry.id }),
      }).catch(() => {}); // fire-and-forget -- doesn't block advancing
    }
    return false;
  }
  wrongCounts[entry.id] = (wrongCounts[entry.id] || 1) + 1;
  return true;
}

// Purely visual — unlike priority, era is never written back via the API
// from here; it's authored directly in vocab.json. Just shows/hides a
// colored chip for words tied to a specific bygone period (e.g. serfdom-era
// Russia), separate from "priority" which drives SM-2 scheduling.
function renderEraBadge(badgeId, entry) {
  const badge = el(badgeId);
  if (!entry.era) {
    badge.classList.add("hidden");
    return;
  }
  badge.textContent = entry.era.label;
  badge.style.backgroundColor = `${entry.era.color}22`; // low-opacity tint
  badge.style.color = entry.era.color;
  badge.classList.remove("hidden");
}

function renderPriorityButton(btnId, entry) {
  const btn = el(btnId);
  btn.textContent = entry.priority ? "★" : "☆";
  btn.classList.toggle("active", entry.priority);
  btn.title = entry.priority
    ? "Priority — reviewed more often. Click to unmark."
    : "Mark as priority (reviewed more often)";
}

async function togglePriority(btnId) {
  const entry = cards[index];
  const data = await api("/api/toggle_priority", {
    method: "POST",
    body: JSON.stringify({ id: entry.id }),
  });
  entry.priority = data.priority;
  renderPriorityButton(btnId, entry);
}

// A missed attempt already got its real SM-2 outcome locked in via
// /api/review (or, for a later retry-drill miss, was locked in back on the
// genuine first attempt) -- this just adds it back into the session's
// queue for further practice. Retry attempts never call /api/review again.
// Goes to the END of the queue -- used when a retry attempt is missed, so
// you get a breather on other words before it comes back around again,
// rather than being stuck retyping the same word forever.
function requeueForRetry(entry) {
  cards.push({ ...entry, _isRetry: true });
}

// A missed first attempt in Recognize mode (or a Write-mode "close" match
// self-rated as Again) gets its retry inserted immediately next -- so it
// comes back around right away while it's fresh, instead of only
// rejoining the queue somewhere down the line. Write mode's ordinary
// wrong/skip case doesn't go through this at all -- see
// handleImmediateRetypeSubmit below, which keeps you on the very same
// screen instead of flashing to what reads as a fresh card.
function requeueImmediately(entry) {
  cards.splice(index + 1, 0, { ...entry, _isRetry: true });
}

async function submitReviewFirstAttempt(entry, qualityKey) {
  if (isProcessing) return;
  isProcessing = true;
  await postReview(entry.id, qualityKey);
  reviewedCount += 1;
  if (qualityKey === "1") {
    wrongCounts[entry.id] = 1;
    requeueImmediately(entry);
  } else {
    pendingIds.delete(entry.id); // genuinely done -- not a miss
  }
  index += 1;
  renderCard();
}

function advanceAfterRetry(gotIt, entry) {
  if (isProcessing) return;
  isProcessing = true;
  if (resolveRetryAttempt(entry, gotIt)) requeueForRetry(entry);
  index += 1;
  renderCard();
}

function renderCard() {
  isProcessing = false; // the next card is about to render -- unblock it
  updateProgress();

  if (index >= cards.length) {
    el("done-message").textContent = `Done! Reviewed ${reviewedCount} card(s). See you next time.`;
    showSection("done-state");
    offerKeepGoing();
    return;
  }

  if (mode === "write") renderWriteCard();
  else renderRecognizeCard();
}

// The le/la/l' hint is French-specific -- Russian nouns don't take an
// article at all, so showing it there was actively misleading, not just
// irrelevant. Only French gets the longer hint; everything else gets the
// plain version.
const WRITE_INPUT_PLACEHOLDERS = {
  fr: "Type the word (le/la/l' if it's a noun)…",
};
const DEFAULT_WRITE_INPUT_PLACEHOLDER = "Type the word…";
const RETYPE_PLACEHOLDER = "Type it once more to help it stick…";

// Set while a missed Write-mode first attempt is waiting on its immediate
// retype (see handleImmediateRetypeSubmit) -- the very next submit on this
// same screen is that retype, not a fresh answer to a new card.
let pendingRetypeEntry = null;

// ---- Dual-aspect verb cards (entry.aspect_pair, see IDEAS.md) ----------
// One card, two inputs (imperfective + perfective), checked and scheduled
// together: /api/check combines both into a single exact/close/wrong, and
// everything downstream (auto-quality, retype, retry) runs on that.
function isAspectCard(entry) {
  return !!(entry && entry.aspect_pair);
}

// Body for /api/check -- adds typed_pair for dual-aspect cards.
function checkPayload(entry) {
  const typed = el("write-input").value.trim();
  const body = { id: entry.id, typed };
  if (isAspectCard(entry)) {
    body.typed_pair = { imperfective: typed, perfective: el("write-input-pf").value.trim() };
  }
  return body;
}

// What the person typed, for feedback messages ("you wrote ...").
function typedForDisplay(entry) {
  const typed = el("write-input").value.trim();
  if (!isAspectCard(entry)) return typed;
  const pf = el("write-input-pf").value.trim();
  return typed === "" && pf === "" ? "" : `${typed} / ${pf}`;
}

// " (imperfective ✓, perfective ✗)" -- only for dual-aspect results.
function pairBreakdown(data) {
  if (!data.pair_results) return "";
  const mark = (r) => (r === "exact" ? "✓" : r === "close" ? "~" : "✗");
  const p = data.pair_results;
  return ` (imperfective ${mark(p.imperfective.result)}, perfective ${mark(p.perfective.result)})`;
}

// Clears both inputs and sets their placeholders -- used for a fresh card
// and for the same-screen retype after a miss.
function resetWriteInputs(entry, placeholder) {
  el("write-input").value = "";
  el("write-input-pf").value = "";
  el("write-input").placeholder = placeholder;
  el("write-input-pf").placeholder = placeholder === RETYPE_PLACEHOLDER ? RETYPE_PLACEHOLDER : "Perfective…";
}

// The <input> elements for the current card's variants (see renderVariants
// below), in the same order as entry.variants -- read back in
// handleWriteSubmit to check each one independently of the main flow.
let variantInputEls = [];

// Builds one labeled input + result line per entry.variants -- genuine
// alternate forms of the same word/idiom (e.g. "faire le dos rond" /
// "faire le gros dos") worth practicing side by side. Entirely separate
// from the main check/retry/SRS flow: these are supplementary
// reinforcement, not a second graded answer.
function renderVariants(entry) {
  const container = el("write-variants");
  container.innerHTML = "";
  variantInputEls = [];

  const variants = entry.variants || [];
  if (variants.length === 0) {
    container.classList.add("hidden");
    return;
  }

  // A variant is a plain string, or {"form": ..., "label": ...} when the
  // box needs a specific label -- e.g. a second perfective on a two-aspect
  // card ({"form": "разостлать", "label": "Bookish perfective"}).
  variants.forEach((v, i) => {
    const form = typeof v === "string" ? v : v.form;
    const label = document.createElement("p");
    label.className = "variant-label";
    label.textContent =
      typeof v === "object" && v.label
        ? `Also practice: ${v.label}`
        : variants.length === 1
          ? "Also practice: the other way to say it"
          : `Also practice: variant ${i + 1}`;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "variant-input";
    input.autocomplete = "off";
    input.autocapitalize = "off";
    input.spellcheck = false;
    input.placeholder =
      typeof v === "object" && v.label ? `${v.label}…` : "Type the other way to say it…";
    // Lives outside <form> (see index.html) so its result stays visible
    // after write-form is hidden on submit -- Enter moves to the next empty
    // box or submits the whole card, same as the main input.
    input.addEventListener("keydown", (ev) => advanceThroughBoxes(ev, input));

    const result = document.createElement("p");
    result.className = "variant-result hidden";

    container.appendChild(label);
    container.appendChild(input);
    container.appendChild(result);
    variantInputEls.push({ input, result, expected: form });
  });

  container.classList.remove("hidden");
}

// Every answer box on the current Write card, in order: the main box, the
// perfective box on two-aspect cards, then variant boxes (not during the
// immediate retype, which only asks for the main answer again).
function answerBoxes() {
  const boxes = [el("write-input")];
  if (isAspectCard(cards[index])) boxes.push(el("write-input-pf"));
  if (!pendingRetypeEntry) boxes.push(...variantInputEls.map((v) => v.input));
  return boxes;
}

// Enter: go to the next empty box, or submit once every later box is
// filled. Tab from the last box inside the form jumps to the first variant
// box (otherwise Tab would land on the Check button first). The variant
// boxes sit outside the form so their results stay visible after it hides.
function advanceThroughBoxes(ev, current) {
  const boxes = answerBoxes();
  const at = boxes.indexOf(current);
  if (ev.key === "Enter" && !ev.isComposing) {
    ev.preventDefault();
    const nextEmpty = boxes.slice(at + 1).find((b) => b.value.trim() === "");
    if (nextEmpty) nextEmpty.focus();
    else el("write-form").requestSubmit();
  } else if (ev.key === "Tab" && !ev.shiftKey && current.form && boxes[at + 1] && !boxes[at + 1].form) {
    ev.preventDefault();
    boxes[at + 1].focus();
  }
}

// Checks each variant input independently via /api/check_text and shows
// inline feedback -- never touches SM-2 scoring or the retry flow, which
// run entirely on the primary word (see handleWriteSubmit).
async function checkVariants() {
  for (const { input, result, expected } of variantInputEls) {
    const typed = input.value.trim();
    const data = await api("/api/check_text", {
      method: "POST",
      body: JSON.stringify({ typed, expected }),
    });
    result.className = `variant-result ${data.result}`;
    result.textContent =
      data.result === "exact"
        ? `✓ ${data.expected}`
        : data.result === "close"
          ? `~ close — ${data.expected}`
          : typed === ""
            ? `${data.expected}`
            : `✗ ${data.expected}`;
    result.classList.remove("hidden");
  }
}

function renderWriteCard() {
  showSection("write-card");
  const entry = cards[index];
  pendingRetypeEntry = null;

  renderPriorityButton("write-priority-btn", entry);
  renderEraBadge("write-era-badge", entry);
  renderVariants(entry);
  el("write-prompt").textContent = entry.translation_en;
  const defLabel = el("write-prompt-definition-label");
  const defText = el("write-prompt-definition");
  if (entry.definition_in_prompt && entry.definition_in_language) {
    defLabel.textContent = `${LANGUAGE_NAMES[entry.language] || entry.language} definition`;
    defText.textContent = entry.definition_in_language;
    defLabel.classList.remove("hidden");
    defText.classList.remove("hidden");
  } else {
    defLabel.classList.add("hidden");
    defText.classList.add("hidden");
  }
  const promptImage = el("write-prompt-image");
  const promptImageCredit = el("write-prompt-image-credit");
  if (entry.image_in_prompt && entry.image) {
    promptImage.src = entry.image;
    promptImage.alt = entry.translation_en || "";
    promptImage.classList.remove("hidden");
    if (entry.image_credit) {
      promptImageCredit.textContent = entry.image_credit;
      promptImageCredit.classList.remove("hidden");
    } else {
      promptImageCredit.classList.add("hidden");
    }
  } else {
    promptImage.classList.add("hidden");
    promptImageCredit.classList.add("hidden");
  }
  el("write-retry-badge").classList.toggle("hidden", !entry._isRetry);
  const aspect = isAspectCard(entry);
  el("write-input-label").classList.toggle("hidden", !aspect);
  el("write-aspect-row").classList.toggle("hidden", !aspect);
  // One Check covers both aspects, so on a two-aspect card it sits after
  // the second box: Tab goes imperfective → perfective → Check, and it no
  // longer looks like each box is checked separately.
  const checkBtn = el("write-check-btn");
  el(aspect ? "write-pf-row" : "write-main-row").appendChild(checkBtn);
  checkBtn.textContent = aspect ? "Check both" : "Check";
  resetWriteInputs(
    entry,
    aspect ? "Imperfective…" : WRITE_INPUT_PLACEHOLDERS[entry.language] || DEFAULT_WRITE_INPUT_PLACEHOLDER
  );
  // Enter and Tab walk through every answer box on the card (imperfective,
  // perfective, then any variant boxes) before submitting. See answerBoxes().
  el("write-input").onkeydown = (ev) => advanceThroughBoxes(ev, el("write-input"));
  el("write-input-pf").onkeydown = (ev) => advanceThroughBoxes(ev, el("write-input-pf"));
  el("write-result").classList.add("hidden");
  el("write-reveal").classList.add("hidden");
  el("write-quality").classList.add("hidden");
  el("write-form").classList.remove("hidden");
  setTimeout(() => el("write-input").focus(), 0);
}

async function handleWriteSubmit(e) {
  e.preventDefault();
  const typed = el("write-input").value.trim();

  if (pendingRetypeEntry) {
    if (isProcessing) return;
    isProcessing = true;
    await handleImmediateRetypeSubmit(typed);
    return;
  }
  // An empty submission ("I don't know, just show me") is a valid way to
  // give up on a card rather than getting stuck -- checked normally, an
  // empty string never matches, so it resolves as "wrong" on its own.

  const entry = cards[index];
  const shownTyped = typedForDisplay(entry);
  const data = await api("/api/check", {
    method: "POST",
    body: JSON.stringify(checkPayload(entry)),
  });
  checkVariants(); // independent of the main flow; not awaited -- no need to block on it

  el("write-form").classList.add("hidden");

  const resultBox = el("write-result");
  resultBox.className = `result ${data.result}`;
  if (data.result === "exact") {
    resultBox.textContent = `✓ Correct! ${data.expected}`;
  } else if (data.result === "close") {
    resultBox.textContent = `~ Close — you wrote "${shownTyped}", correct is "${data.expected}"${pairBreakdown(data)}`;
  } else if (shownTyped === "") {
    resultBox.textContent = `No worries — the answer is: ${data.expected}`;
  } else {
    resultBox.textContent = `✗ Not quite — the answer is: ${data.expected}${pairBreakdown(data)}`;
  }
  resultBox.classList.remove("hidden");

  const revealBox = el("write-reveal");
  revealBox.innerHTML = renderRevealHtml(data);
  revealBox.classList.remove("hidden");

  if (entry._isRetry) {
    // Retry drill: no further SM-2 update -- the real outcome was already
    // locked in on the genuine first attempt. A correct retry drops it;
    // a missed retry gets the same same-screen immediate retype as a
    // missed first attempt, instead of just showing the answer and
    // jumping to a different card.
    const gotIt = data.result === "exact" || data.result === "close";
    if (gotIt) {
      setTimeout(() => advanceAfterRetry(true, entry), 900);
    } else {
      setTimeout(() => {
        pendingRetypeEntry = entry;
        resetWriteInputs(entry, RETYPE_PLACEHOLDER);
        el("write-form").classList.remove("hidden");
        setTimeout(() => el("write-input").focus(), 0);
      }, 900);
    }
    return;
  }

  if (data.result === "exact" || data.result === "close") {
    // A clean match is automatically Easy, a close match (accent/article
    // slip) is automatically Good -- no self-rating. Just a plain
    // "Continue" button so you can still read the definition/cultural
    // note at your own pace before moving on.
    const quality = data.result === "exact" ? "4" : "3";
    renderContinueButton(el("write-quality"), () => submitReviewFirstAttempt(entry, quality));
  } else {
    // Missed -- lock in the real "Again" outcome now (this doesn't move
    // to a new card), then have them retype it right here on the same
    // screen, answer and definition still visible, instead of flashing
    // through what would read as a brand new card for the same word.
    if (isProcessing) return;
    isProcessing = true;
    await postReview(entry.id, "1");
    reviewedCount += 1;
    wrongCounts[entry.id] = 1;
    pendingRetypeEntry = entry;
    isProcessing = false; // the retype input is live now -- unblock for it
    resetWriteInputs(entry, RETYPE_PLACEHOLDER);
    el("write-form").classList.remove("hidden");
    setTimeout(() => el("write-input").focus(), 0);
  }
}

async function handleImmediateRetypeSubmit(typed) {
  const entry = pendingRetypeEntry;
  pendingRetypeEntry = null;
  el("write-form").classList.add("hidden");

  const shownTyped = typedForDisplay(entry);
  const data = await api("/api/check", {
    method: "POST",
    body: JSON.stringify(checkPayload(entry)),
  });
  const gotIt = data.result === "exact" || data.result === "close";

  const resultBox = el("write-result");
  resultBox.className = `result ${gotIt ? "exact" : "wrong"}`;
  resultBox.textContent = gotIt
    ? `✓ Nice, that's it! ${data.expected}`
    : shownTyped === ""
    ? `The answer is: ${data.expected}`
    : `✗ Not quite — the answer is: ${data.expected}${pairBreakdown(data)}`;
  resultBox.classList.remove("hidden");

  // This retype was just reinforcement -- typed while the answer was
  // still right there on screen, which isn't the same as actually
  // recalling it. Always send it back around for a later, blank retry
  // drill (no answer visible) before it's considered learned, regardless
  // of how the copy-typing went -- a correct copy here does NOT clear the
  // difficulty signal or count as done; only a genuine blank-prompt retry
  // success (in advanceAfterRetry) does that. A wrong copy still counts
  // toward the difficulty signal, same as any other miss.
  if (!gotIt) wrongCounts[entry.id] = (wrongCounts[entry.id] || 1) + 1;
  requeueForRetry(entry);
  index += 1;
  setTimeout(renderCard, 900);
}

function renderRecognizeCard() {
  showSection("recognize-card");
  const entry = cards[index];

  renderPriorityButton("recognize-priority-btn", entry);
  renderEraBadge("recognize-era-badge", entry);
  el("recognize-prompt-label").textContent = LANGUAGE_NAMES[entry.language] || entry.language;
  el("recognize-word").textContent = entry.display_word;
  el("recognize-retry-badge").classList.toggle("hidden", !entry._isRetry);
  el("recognize-reveal").classList.add("hidden");
  el("recognize-quality").classList.add("hidden");
  el("recognize-reveal-btn").classList.remove("hidden");
  setTimeout(() => el("recognize-reveal-btn").focus(), 0);
}

function handleRecognizeReveal() {
  if (isProcessing) return; // guard against a double-click stacking duplicate reveals
  const entry = cards[index];
  el("recognize-reveal-btn").classList.add("hidden");

  const revealBox = el("recognize-reveal");
  let html = `<p class="field-label">English</p><p>${entry.translation_en}</p>`;
  html += renderRevealHtml(entry);
  revealBox.innerHTML = html;
  revealBox.classList.remove("hidden");

  // Simple got-it-or-not self-report -- no 1-4 scale, here or on a retry.
  // Recognize mode has no typed answer to auto-check, so this binary
  // self-report is as close to automatic as it can get; a first-attempt
  // "got it" is scored Easy automatically (no further rating to make),
  // and a miss feeds the same wrongCounts/priority difficulty signal as
  // everywhere else.
  const box = el("recognize-quality");
  box.innerHTML = "";
  const yesBtn = document.createElement("button");
  yesBtn.textContent = "Got it";
  const noBtn = document.createElement("button");
  noBtn.textContent = "Not quite";
  if (entry._isRetry) {
    yesBtn.addEventListener("click", () => advanceAfterRetry(true, entry));
    noBtn.addEventListener("click", () => advanceAfterRetry(false, entry));
  } else {
    yesBtn.addEventListener("click", () => submitReviewFirstAttempt(entry, "4"));
    noBtn.addEventListener("click", () => submitReviewFirstAttempt(entry, "1"));
  }
  box.appendChild(yesBtn);
  box.appendChild(noBtn);
  box.classList.remove("hidden");
  setTimeout(() => yesBtn.focus(), 0); // Enter defaults to "Got it"
}

function startSession(chosenMode) {
  mode = chosenMode;
  sessionLanguage = cards[0]?.language || sessionLanguage;
  index = 0;
  reviewedCount = 0;
  totalRecommended = cards.length;
  pendingIds = new Set(cards.map((c) => c.id));
  wrongCounts = {};
  renderCard();
}

// Checks whether there's still backlog left for the language that was
// just finished, and if so, shows the "keep going" button so you can
// pull the rest of it right now instead of waiting for tomorrow. Fetches
// fresh status rather than reusing the one from page load, since a whole
// session's worth of reviewing just happened and the numbers have moved.
async function offerKeepGoing() {
  const btn = el("keep-going-btn");
  btn.classList.add("hidden"); // hide any stale state while we check
  if (!sessionLanguage) return;

  const status = await api("/api/status");
  const info = status.backlog[sessionLanguage];
  if (!info) return; // nothing left beyond today's normal cap

  const name = LANGUAGE_NAMES[sessionLanguage] || sessionLanguage;
  el("keep-going-count").textContent =
    `${info.due} more new ${name} word${info.due === 1 ? "" : "s"} waiting · ~${info.days} day${info.days === 1 ? "" : "s"} at 10 a day`;
  btn.classList.remove("hidden");
}

async function keepGoingOnBacklog() {
  if (!sessionLanguage) return;
  // No `limit` -- pulls the whole remaining backlog in one go, so this
  // doesn't just trade one "Done!" interstitial for another every 10 new
  // words; once you've opted in, it runs until the backlog's actually
  // clear (or you stop yourself -- always safe, since every review saves
  // immediately).
  const more = await api(`/api/backlog?language=${encodeURIComponent(sessionLanguage)}`);
  if (more.length === 0) return; // backlog moved under us; nothing to add
  allDueCards = allDueCards.concat(more);
  cards = more;
  startSession(mode); // same mode as the session that just finished
}

// Set by chooseLanguage() -- distinguishes a normal active-today session
// from a deliberate backlog continuation, purely for showModePicker()'s
// wording ("recommended for today" doesn't fit a backlog you chose to
// keep going on well past today's normal cap).
let sessionKind = "active";

function showModePicker() {
  // When there was an actual language choice, chooseLanguage() already
  // narrowed `cards` down to one language before this runs -- so a single
  // language present here just means that was the only (or only
  // remaining) one due, and the picker screen got skipped. Either way,
  // say which language it is instead of leaving that unstated.
  const languages = [...new Set(cards.map((c) => c.language))];
  const languageLabel = languages.length === 1 ? `${LANGUAGE_NAMES[languages[0]] || languages[0]} ` : "";
  const verb = sessionKind === "backlog" ? "from the backlog" : "recommended for today";
  el("progress").textContent = `${cards.length} ${languageLabel}word${cards.length === 1 ? "" : "s"} ${verb}`;
  showSection("mode-picker");
}

// `kind` distinguishes a normal active-today pick from deliberately
// continuing on a language whose cap is already spent for today -- the
// latter fetches straight from the uncapped backlog instead of filtering
// today's (already-exhausted) due list.
async function chooseLanguage(lang, kind = "active") {
  sessionKind = kind;
  if (kind === "backlog") {
    cards = await api(`/api/backlog?language=${encodeURIComponent(lang)}`);
  } else {
    cards = allDueCards.filter((c) => c.language === lang);
  }
  showModePicker();
}

// Renders the "✓ Done for today: French" note in the header -- this sits
// outside the toggled <section>s (see showSection()) specifically so it
// stays visible no matter which screen is showing, including the common
// case where only one language is still active and the language-picker
// screen gets skipped entirely.
function renderCompletedNote(completedLanguages) {
  const note = el("completed-note");
  if (completedLanguages.length === 0) {
    note.classList.add("hidden");
    note.textContent = "";
    return;
  }
  const names = completedLanguages.map((lang) => LANGUAGE_NAMES[lang] || lang);
  note.textContent = `✓ Done for today: ${names.join(", ")}`;
  note.classList.remove("hidden");
}

// Renders a quiet note about any language whose backlog is big enough to
// take more than one day to clear at the daily cap -- same "outside the
// toggled sections" placement as renderCompletedNote(), for the same
// reason: it should stay visible regardless of which screen is showing.
function renderBacklogNote(backlog) {
  const note = el("backlog-note");
  const langs = Object.keys(backlog);
  if (langs.length === 0) {
    note.classList.add("hidden");
    note.textContent = "";
    return;
  }
  const parts = langs.map((lang) => {
    const { due, days } = backlog[lang];
    const name = LANGUAGE_NAMES[lang] || lang;
    return `${name} — ${due} new word${due === 1 ? "" : "s"} waiting (~${days} day${days === 1 ? "" : "s"})`;
  });
  note.textContent = parts.join(" · ");
  note.classList.remove("hidden");
}

// ---- Home screen: language tiles, then each language's page ----------
// Set once in init() from /api/status.
let bootStatus = { completed_languages: [], backlog: {}, languages: {} };

// Where a language's vocab stands right now:
//   active  -- cards due today (the normal session)
//   backlog -- done for today, but more new words are waiting if you want them
//   done    -- reviewed today and nothing left
//   none    -- nothing due and nothing reviewed today
function vocabSummary(lang) {
  const due = allDueCards.filter((c) => c.language === lang).length;
  if (due > 0) return { kind: "active", count: due, text: `${due} word${due === 1 ? "" : "s"} due today` };
  const done = bootStatus.completed_languages.includes(lang);
  const backlog = bootStatus.backlog[lang];
  if (done && backlog) return { kind: "backlog", text: `Done for today · ${backlog.due} more waiting` };
  if (done) return { kind: "done", text: "Done for today" };
  return { kind: "none", text: "All caught up" };
}

// A picture for each language's home tile (credits in README.md).
const LANGUAGE_TILE_IMAGES = {
  fr: "assets/tiles/fr_patisserie.jpg",
  ru: "assets/tiles/ru_blini.jpg",
  zh: "assets/tiles/zh_xiaolongbao.jpg",
};

function tile(label, sub, onClick, image) {
  const btn = document.createElement("button");
  btn.className = "primary" + (image ? " has-image" : "");
  if (image) {
    const img = document.createElement("img");
    img.src = image;
    img.alt = "";
    btn.appendChild(img);
  }
  const text = document.createElement("div");
  text.className = "tile-text";
  text.append(label);
  if (sub) {
    const span = document.createElement("span");
    span.textContent = sub;
    text.appendChild(span);
  }
  btn.appendChild(text);
  btn.addEventListener("click", onClick);
  return btn;
}

// ---- Practices: every kind of practice each language offers ----------
// One registry drives both a language's own page (a tile per practice) and
// the "Today" plan on the home screen. To add a new kind of practice, add
// an entry here with:
//   name     -- shown on its tile and in the plan
//   summary  -- async; returns { due: bool, count, text } for today
//   start    -- opens it
// The plan lists practices in this order within each language, so put
// them in the order they should be done.
function practicesFor(lang) {
  if (lang === "zh") {
    // Mandarin's practice is the character/sound/meaning triangle (zh.js).
    return [{ name: "Characters", summary: () => window.lexiZh.summary(), start: () => window.lexiZh.start() }];
  }
  return [{
    name: "Vocabulary",
    summary: async () => {
      const s = vocabSummary(lang);
      return { due: s.kind === "active", count: s.count || 0, text: s.text };
    },
    start: () => startVocab(lang),
  }];
}

function sortedLanguages() {
  const order = Object.keys(LANGUAGE_NAMES);
  return Object.keys(bootStatus.languages).sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
}

// The home screen's "Today" plan: one row per practice across every
// language, what's due first (in language order, then registry order),
// then everything that's done or caught up, quieter. Each row opens its
// practice directly.
async function renderTodayPlan(langs) {
  const box = el("today-plan");
  const rows = [];
  for (const lang of langs) {
    for (const p of practicesFor(lang)) {
      let s;
      try { s = await p.summary(); } catch (e) { s = { due: false, text: "" }; }
      rows.push({ lang, practice: p, summary: s });
    }
  }
  const due = rows.filter((r) => r.summary.due);
  const rest = rows.filter((r) => !r.summary.due);
  const total = due.reduce((n, r) => n + (r.summary.count || 0), 0);

  const head = document.createElement("div");
  head.className = "plan-head";
  const dateLine = document.createElement("p");
  dateLine.className = "plan-date";
  dateLine.textContent = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  const titleRow = document.createElement("div");
  titleRow.className = "plan-title-row";
  const title = document.createElement("h2");
  title.textContent = "Today's plan";
  const sub = document.createElement("span");
  sub.className = "plan-sub";
  sub.textContent = due.length ? `${total} to review` : "All done. Nice work!";
  titleRow.append(title, sub);
  head.append(dateLine, titleRow);

  const list = document.createElement("div");
  list.className = "plan-rows";
  for (const r of [...due, ...rest]) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "plan-row" + (r.summary.due ? " is-due" : "");
    const dot = document.createElement("span");
    dot.className = "plan-dot";
    dot.dataset.lang = r.lang;
    const lang = document.createElement("span");
    lang.className = "plan-lang";
    lang.textContent = LANGUAGE_NAMES[r.lang] || r.lang;
    const name = document.createElement("span");
    name.className = "plan-practice";
    name.textContent = r.practice.name;
    const status = document.createElement("span");
    status.className = "plan-status";
    const finished = !r.summary.due && /done|caught up/i.test(r.summary.text);
    status.textContent = finished ? `✓ ${r.summary.text}` : r.summary.text;
    row.dataset.lang = r.lang; // tints the row in the language's color
    row.append(dot, lang, name, status);
    row.addEventListener("click", () => r.practice.start());
    list.appendChild(row);
  }
  box.replaceChildren(head, list);
}

function showHome() {
  const langs = sortedLanguages();
  renderTodayPlan(langs);
  const container = el("language-buttons");
  container.replaceChildren(...langs.map((lang) => {
    // Just the language name: what's due belongs to each kind of practice,
    // so it shows on the tiles inside (e.g. Vocabulary), not here.
    const t = tile(LANGUAGE_NAMES[lang] || lang, "", () => openLanguage(lang), LANGUAGE_TILE_IMAGES[lang]);
    t.dataset.lang = lang; // style.css gives each language its own tile color
    return t;
  }));
  el("progress").textContent = "";
  showSection("language-picker");
}

// A language's own page: a tile per practice (see practicesFor).
async function openLanguage(lang) {
  const name = LANGUAGE_NAMES[lang] || lang;
  el("language-home-title").textContent = name;
  const tiles = [];
  for (const p of practicesFor(lang)) {
    const s = await p.summary();
    const t = tile(p.name, s.text, () => p.start());
    t.dataset.lang = lang; // same color as the language's home tile
    tiles.push(t);
  }
  el("activity-buttons").replaceChildren(...tiles);
  el("progress").textContent = "";
  showSection("language-home");
}

async function startVocab(lang) {
  const summary = vocabSummary(lang);
  if (summary.kind === "active" || summary.kind === "backlog") {
    await chooseLanguage(lang, summary.kind); // shows the Write/Recognize picker
    return;
  }
  const name = LANGUAGE_NAMES[lang] || lang;
  el("empty-state-message").textContent =
    summary.kind === "done"
      ? `You're all done with ${name} for today. Nice work! 🎉`
      : `No ${name} words due right now. Nice work staying caught up!`;
  showSection("empty-state");
}

async function init() {
  el("restart-btn").addEventListener("click", () => location.reload());
  // Lives outside the toggled sections (see showSection()) so it's
  // reachable mid-review too, not just from the done-state screen --
  // always safe to click, since every review saves immediately.
  el("home-btn").addEventListener("click", () => location.reload());
  el("keep-going-btn").addEventListener("click", keepGoingOnBacklog);

  const [due, status] = await Promise.all([api("/api/due"), api("/api/status")]);
  allDueCards = due;
  cards = allDueCards;
  bootStatus = { languages: {}, ...status };
  renderCompletedNote(status.completed_languages);
  renderBacklogNote(status.backlog);

  el("mode-write").addEventListener("click", () => startSession("write"));
  el("mode-recognize").addEventListener("click", () => startSession("recognize"));
  el("write-form").addEventListener("submit", handleWriteSubmit);
  el("recognize-reveal-btn").addEventListener("click", handleRecognizeReveal);
  el("write-priority-btn").addEventListener("click", () => togglePriority("write-priority-btn"));
  el("recognize-priority-btn").addEventListener("click", () => togglePriority("recognize-priority-btn"));

  // Always start on the language tiles; each tile says what's due.
  showHome();
}

init();
