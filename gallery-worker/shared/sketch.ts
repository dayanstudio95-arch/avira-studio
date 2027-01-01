// The couple's answer to the album's sketch (Avira, 2027-01-01; docs/FEATURES.md §12קצח): "מאשרים", or notes on its pages.
// Pure; the Worker and the pages use the same rules.
import type { Album } from './album';

export const MAX_NOTE = 500;

export interface SketchNote {
  /** The page's id; `page` is its number when the note was written (from 1). */
  spread: string;
  page: number;
  text: string;
}

export interface SketchAnswer {
  at: string;
  approved: boolean;
  notes: SketchNote[];
  /** The album's copy they saw (album.rev). */
  rev: number;
}

export interface SketchState {
  /** Approved, and the album has not changed since. */
  approvedAt: string;
  /** Their last answer was given on an older copy: the studio changed the sketch since. */
  changed: boolean;
  /** What they asked for since the last approval, oldest first, with its page's number now (0 = the page is gone). */
  notes: (SketchNote & { at: string })[];
}

/** Where the answers stand now. Those from before the album was last sent are about another album. */
export function sketchState(album: Album, answers: SketchAnswer[]): SketchState {
  const since = answers.filter((a) => !album.submittedAt || a.at >= album.submittedAt).sort((a, b) => a.at.localeCompare(b.at));
  const last = since.at(-1);
  const changed = Boolean(last && last.rev !== (album.rev ?? 0));
  const from = since.map((a) => a.approved).lastIndexOf(true) + 1;
  return {
    approvedAt: last?.approved && !changed ? last.at : '',
    changed,
    notes: since.slice(from).flatMap((a) => a.notes.map((n) => ({ ...n, page: album.spreads.findIndex((s) => s.id === n.spread) + 1, at: a.at }))),
  };
}

/** The notes as sent: one per page of this album, trimmed, in the album's order. */
export function cleanNotes(input: unknown, album: Album): SketchNote[] {
  const texts = new Map<string, string>();
  for (const n of Array.isArray(input) ? input.slice(0, 200) : []) {
    const text = typeof n?.text === 'string' ? n.text.trim().slice(0, MAX_NOTE) : '';
    if (text && typeof n?.spread === 'string') texts.set(n.spread, text);
  }
  return album.spreads.flatMap((s, i) => (texts.has(s.id) ? [{ spread: s.id, page: i + 1, text: texts.get(s.id)! }] : []));
}

export const pageLabel = (page: number) => (page === 0 ? 'דף שכבר לא באלבום' : page === 1 ? 'דף הפתיחה' : `דף ${page}`);
