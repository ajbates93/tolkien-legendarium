<script setup lang="ts">
// The one search box. Typing suggests names, as the legacy "Find a name" box did. With natural-language search
// on (NUXT_PUBLIC_SEARCH_ENABLED), a question ("How is Ecthelion related to Tata?") goes to /api/ask, which turns it
// into an intent; the names are resolved here and the existing relationship finder does the rest.
// Everything the question flow shows (the Turnstile tick, messages, the name chooser) sits in a popover under the
// box, so the page never shifts.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useTree } from "../composables/useTree";
import { isQuestionShaped, resolveName, suggestNames } from "../utils/resolve";
import { searchNames } from "../utils/search";
import { searchCollections } from "../utils/collections";
import type { TreeNode, TreePerson } from "../utils/tree";

interface Turnstile {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  execute(id: string): void;
  reset(id: string): void;
  remove(id: string): void;
}
declare global { interface Window { turnstile?: Turnstile } }
interface Intent { intent: "relate" | "find" | "unknown"; a: string | null; b: string | null }

const T = useTree();
const { tree } = T;
const config = useRuntimeConfig();
const askOn = computed(() => config.public.searchEnabled === true);
const MAX = 200;
const TOKEN_TIMEOUT_MS = 120_000;

const q = ref("");
const hitsOpen = ref(false);
// Suggestions as you type. With the model on, epithets ("Gandalf the Grey") resolve here too, so a plain name never
// needs Turnstile or a model call. With the model off, the box behaves exactly as the legacy page's.
const hits = computed(() => (askOn.value ? suggestNames(tree.nodes, q.value) : searchNames(tree.nodes, q.value)));
/** Collections matching what was typed ("Istari", "Fellowship"), offered above the names. */
const collHits = computed(() => searchCollections(T.collections, q.value));
const sub = (n: TreeNode) => (n.kind === "person" ? n.title ?? "" : n.sub);
const person = (id: string) => tree.byId[id] as TreePerson;

const questionShaped = isQuestionShaped;
const offerAsk = computed(() => askOn.value && !!q.value.trim() && (questionShaped(q.value) || (!hits.value.length && !collHits.value.length)));

// ---------- popover for the question flow ----------
const busy = ref(false);
const message = ref("");
const needsTick = ref(false);
const choice = ref<{ label: string; ids: string[]; pick: (id: string) => void } | null>(null);
const popOpen = computed(() => busy.value || needsTick.value || !!message.value || !!choice.value);
const widgetEl = ref<HTMLDivElement | null>(null);
let widgetId: string | null = null;
let pendingToken: ((t: string | null) => void) | null = null;
/** Counts questions. Cancelling bumps it, so a token or answer that arrives later for an older question is dropped. */
let run = 0;

watch(q, () => { if (busy.value) cancelAsk(); message.value = ""; if (!busy.value) choice.value = null; });

/** Stop the question in progress: close the popover, stop the human check, and ignore any answer still on its way. */
function cancelAsk() {
  run++;
  const p = pendingToken;
  pendingToken = null;
  p?.(null);
  if (widgetId && window.turnstile) window.turnstile.reset(widgetId);
  busy.value = false;
  needsTick.value = false;
  message.value = "";
  choice.value = null;
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  return new Promise((resolve, reject) => {
    let s = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT}"]`);
    if (!s) {
      s = document.createElement("script");
      s.src = SCRIPT;
      s.async = true;
      document.head.appendChild(s);
    }
    s.addEventListener("load", () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile"))));
    s.addEventListener("error", () => reject(new Error("turnstile")));
  });
}
/** Load the Turnstile script the first time the box is used, not for every visitor. */
function warm() { if (askOn.value) void loadTurnstile().catch(() => {}); }

/** A fresh single-use Turnstile token. The widget stays invisible unless Cloudflare needs the visitor to tick it. */
async function getToken(): Promise<string | null> {
  const ts = await loadTurnstile();
  if (!widgetId) {
    widgetId = ts.render(widgetEl.value!, {
      sitekey: config.public.turnstileSiteKey,
      appearance: "interaction-only",
      execution: "execute",
      callback: (t: string) => { pendingToken?.(t); pendingToken = null; },
      "error-callback": () => { pendingToken?.(null); pendingToken = null; },
      "expired-callback": () => { if (widgetId) ts.reset(widgetId); },
      "before-interactive-callback": () => { needsTick.value = true; },
      "after-interactive-callback": () => { needsTick.value = false; },
    });
  } else {
    ts.reset(widgetId);
  }
  return new Promise((resolve) => {
    // Give up if verification never completes, rather than leaving the box on "Asking…". Only clear our own
    // callback: after a cancel, a newer question may be waiting on its own.
    const finish = (t: string | null) => { clearTimeout(timer); if (pendingToken === finish) pendingToken = null; resolve(t); };
    const timer = setTimeout(() => finish(null), TOKEN_TIMEOUT_MS);
    pendingToken = finish;
    ts.execute(widgetId!);
  });
}

/** Resolve one written name; asks the visitor to choose when it is ambiguous. Null if nobody matches. */
function resolveOne(written: string): Promise<string | null> {
  const r = resolveName(tree.nodes, written);
  if (r.kind === "one") return Promise.resolve(r.id);
  if (r.kind === "none") {
    message.value = `No one called “${written}” is on the tree.`;
    return Promise.resolve(null);
  }
  // Show the proper spelling when every candidate shares one name ("Which Boromir", not "Which boromir").
  const names = new Set(r.ids.map((id) => person(id).name));
  const label = names.size === 1 ? [...names][0]! : written;
  return new Promise((resolve) => {
    choice.value = { label, ids: r.ids, pick: (id) => { choice.value = null; resolve(id); } };
  });
}

async function ask(question: string) {
  question = question.trim().slice(0, MAX);
  if (!question || busy.value) return;
  hitsOpen.value = false;
  message.value = "";
  choice.value = null;
  busy.value = true;
  const mine = ++run;
  let intent: Intent;
  try {
    const token = await getToken();
    if (mine !== run) return;
    needsTick.value = false;
    if (!token) { message.value = "Could not verify this browser. Try again."; return; }
    intent = await $fetch<Intent>("/api/ask", { method: "POST", body: { question, token } });
    if (mine !== run) return;
  } catch (e) {
    if (mine !== run) return;
    const status = (e as { statusCode?: number }).statusCode;
    message.value = status === 429 ? "Too many questions right now. Try again shortly." : status === 403 ? "Could not verify this browser. Try again." : "Search is not available right now.";
    return;
  } finally {
    if (mine === run) {
      busy.value = false;
      needsTick.value = false;
    }
  }

  if (intent.intent === "unknown" || !intent.a) {
    message.value = "I can answer “How is Aragorn related to Elros?” or “Show me Lúthien”.";
    return;
  }
  const a = await resolveOne(intent.a);
  if (!a) return;
  if (intent.intent === "find" || !intent.b) { done(); T.select(a, true); return; }
  const b = await resolveOne(intent.b);
  if (!b) return;
  done();
  if (a === b) { T.select(a, true); return; }
  T.showRelation(a, b);
}
function done() { q.value = ""; (document.activeElement as HTMLElement | null)?.blur?.(); }

// ---------- name lookup, as the legacy search box ----------
function onInput() { hitsOpen.value = !!q.value.trim(); }
function onKey(e: KeyboardEvent) {
  if (e.key !== "Enter") return;
  onInput();
  if (offerAsk.value) { void ask(q.value); return; }
  const coll = collHits.value[0];
  if (coll) { pickCollection(coll.id); (e.target as HTMLInputElement).blur(); return; }
  const first = hits.value[0];
  if (first) {
    T.select(first.id, true);
    hitsOpen.value = false;
    (e.target as HTMLInputElement).blur();
  }
}
function pickHit(id: string) {
  T.select(id, true);
  hitsOpen.value = false;
  q.value = "";
}
function pickCollection(id: string) {
  T.showCollection(id);
  hitsOpen.value = false;
  q.value = "";
}
function closeAll() {
  hitsOpen.value = false;
  if (busy.value) cancelAsk();
  else { message.value = ""; choice.value = null; }
}
function onDocDown(e: PointerEvent) { if (!(e.target as Element).closest?.(".find")) closeAll(); }
function onDocKey(e: KeyboardEvent) { if (e.key === "Escape") closeAll(); }

onMounted(() => {
  document.addEventListener("pointerdown", onDocDown);
  document.addEventListener("keydown", onDocKey);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocDown);
  document.removeEventListener("keydown", onDocKey);
  if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
});
</script>

<template>
  <div class="find" :class="{ wide: askOn }">
    <input
      id="q"
      v-model="q"
      type="search"
      :maxlength="askOn ? MAX : undefined"
      :placeholder="askOn ? 'Find a name, or ask how two are related…' : 'Find a name…'"
      autocomplete="off"
      :aria-label="askOn ? 'Find a name or ask a question' : 'Find a name'"
      @input="onInput"
      @keydown="onKey"
      @focus="warm"
    >
    <ul v-if="hitsOpen" id="hits">
      <li v-if="offerAsk" class="ask-row">
        <button type="button" @click="ask(q)">Ask: <q>{{ q.trim() }}</q> <small>Enter</small></button>
      </li>
      <li v-for="c in collHits" :key="c.id">
        <button type="button" @click="pickCollection(c.id)">{{ c.name }} <small>Collection · {{ c.members.length }} on the tree</small></button>
      </li>
      <li v-for="n in hits" :key="n.id">
        <button type="button" @click="pickHit(n.id)">{{ n.name }} <small>{{ sub(n) }}</small></button>
      </li>
      <li v-if="!hits.length && !collHits.length && !offerAsk"><button type="button" disabled>No one by that name here</button></li>
    </ul>
    <div v-if="askOn" class="ask-pop" :class="{ shown: popOpen }" role="status" aria-live="polite">
      <p v-if="busy && !needsTick" class="ask-msg">Asking…</p>
      <p v-if="needsTick" class="ask-msg">Tick the box to confirm you’re human, and your question will go through.</p>
      <div ref="widgetEl" class="ask-widget" />
      <p v-if="message" class="ask-msg">{{ message }}</p>
      <button v-if="busy" type="button" class="ask-cancel" @click="cancelAsk">Cancel</button>
      <div v-if="choice" class="ask-choice">
        <p class="ask-msg">Which {{ choice.label }} do you mean?</p>
        <ul>
          <li v-for="id in choice.ids" :key="id">
            <button type="button" @click="choice.pick(id)">{{ person(id).name }} <small>{{ person(id).title }}</small></button>
          </li>
        </ul>
        <button type="button" class="ask-cancel" @click="choice = null">Cancel</button>
      </div>
    </div>
  </div>
</template>
