/**
 * Deterministic text processing for retrieval: no model, no network, the same answer every time.
 *
 * - Lexical vectors: feature hashing of normalized words and adjacent word pairs, sublinear term weights, unit length.
 *   Two texts score high when they share distinctive words. They do not know that "puppy" and "dog" are related: that
 *   is what semantic (provider) embeddings add, when a workspace connects an embeddings provider.
 * - Chunking: paragraphs, then sentences, packed to a target size with a small overlap.
 * - Citations: the [K1] / [C2] markers a model was asked to cite, found in its answer.
 */

export const LEXICAL_DIMENSIONS = 512;
/** Semantic embeddings are requested at this size (OpenAI text-embedding-3 models take `dimensions`). */
export const SEMANTIC_DIMENSIONS = 1536;

const STOP = new Set(
  "a an and are as at be been but by can could did do does for from had has have how i if in into is it its just me my of on or our so than that the their them then there these they this to too was we were what when where which who why will with would you your about also any some more most not no yes up out over very please tell give make get".split(" "),
);

/** Lower-case words without accents or punctuation, stop words and one-letter words removed, plurals folded. */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 2 || STOP.has(raw)) continue;
    out.push(stem(raw));
  }
  return out;
}

/** A light, predictable fold of plurals and -ing/-ed: puppies → puppy, ideas → idea, shipping → ship. */
export function stem(word: string): string {
  // -ing / -ed: shipping → ship, trained → train, shipped → ship (double consonant undone).
  for (const suffix of ["ing", "ed"]) {
    if (word.length > suffix.length + 3 && word.endsWith(suffix)) {
      const base = word.slice(0, -suffix.length);
      return /([b-df-hj-np-tv-z])\1$/.test(base) && !/(ll|ss|zz)$/.test(base) ? base.slice(0, -1) : base;
    }
  }
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 5 && word.endsWith("sses")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("es") && /(ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us") && !word.endsWith("is")) return word.slice(0, -1);
  return word;
}

/** FNV-1a, 32 bits. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The lexical vector of a text: unit length, or all zeros for a text with no words (which retrieval skips). */
export function lexicalVector(text: string, dimensions = LEXICAL_DIMENSIONS): number[] {
  const terms = words(text);
  const counts = new Map<string, number>();
  for (let i = 0; i < terms.length; i++) {
    counts.set(terms[i]!, (counts.get(terms[i]!) ?? 0) + 1);
    if (i + 1 < terms.length) counts.set(`${terms[i]} ${terms[i + 1]}`, (counts.get(`${terms[i]} ${terms[i + 1]}`) ?? 0) + 0.5);
  }
  const v = new Array<number>(dimensions).fill(0);
  for (const [term, count] of counts) {
    const h = hash(term);
    const sign = (h & 1) === 0 ? 1 : -1;
    v[(h >>> 1) % dimensions]! += sign * (1 + Math.log(count));
  }
  const norm = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
  return norm === 0 ? v : v.map((x) => Math.round((x / norm) * 1e6) / 1e6);
}

/** Whether a vector can be compared (FeltKit skips zero vectors, and so do we before asking). */
export function hasDirection(vector: readonly number[]): boolean {
  return vector.some((x) => x !== 0);
}

export interface Chunk {
  index: number;
  text: string;
}

/** Split a document into chunks of about `target` characters, never more than `max`, overlapping by one sentence. */
export function chunkText(text: string, options: { target?: number; max?: number } = {}): Chunk[] {
  const target = options.target ?? 900;
  const max = options.max ?? 1600;
  const clean = text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
  if (!clean) return [];
  const sentences: string[] = [];
  for (const paragraph of clean.split(/\n{2,}/)) {
    const parts = paragraph.replace(/\n/g, " ").match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [paragraph];
    for (const part of parts) {
      let rest = part.trim();
      while (rest.length > max) {
        sentences.push(rest.slice(0, max));
        rest = rest.slice(max);
      }
      if (rest) sentences.push(rest);
    }
    sentences.push("\n");
  }
  const out: Chunk[] = [];
  let current: string[] = [];
  let length = 0;
  const flush = () => {
    const body = current.join(" ").replace(/\s*\n\s*/g, "\n\n").trim();
    if (body) out.push({ index: out.length, text: body });
  };
  for (const sentence of sentences) {
    if (sentence === "\n") {
      if (length >= target) {
        flush();
        current = [];
        length = 0;
      } else if (current.length) current.push("\n");
      continue;
    }
    if (length + sentence.length > max && current.length) {
      flush();
      const last = current.filter((x) => x !== "\n").at(-1);
      current = last && last.length < target / 3 ? [last] : [];
      length = current.reduce((n, x) => n + x.length, 0);
    }
    current.push(sentence);
    length += sentence.length + 1;
    if (length >= target) {
      flush();
      const last = current.filter((x) => x !== "\n").at(-1);
      current = last && last.length < target / 3 ? [last] : [];
      length = current.reduce((n, x) => n + x.length, 0);
    }
  }
  if (current.some((x) => x !== "\n")) {
    const body = current.join(" ").trim();
    if (!out.length || !out.at(-1)!.text.endsWith(body)) flush();
  }
  return out;
}

/** The markers ([K1], [C2]) that occur in a text. */
export function citedMarkers(text: string): Set<string> {
  const found = new Set<string>();
  for (const m of text.matchAll(/\[((?:[KC]\d+)(?:\s*,\s*[KC]\d+)*)\]/g)) for (const one of m[1]!.split(/\s*,\s*/)) found.add(one);
  return found;
}

/** A short, single-line excerpt. */
export function excerpt(text: string, max = 280): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}

/** Combine lexical and semantic scores for hybrid retrieval (each a cosine similarity, −1 to 1). */
export function hybridScore(lexical: number | undefined, semantic: number | undefined): number {
  if (semantic === undefined) return lexical ?? 0;
  if (lexical === undefined) return semantic;
  return 0.65 * semantic + 0.35 * lexical;
}
