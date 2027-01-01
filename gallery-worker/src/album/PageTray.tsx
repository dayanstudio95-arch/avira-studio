// The editor's photos, page by page (Avira, §12קצו): a divider between every two pages, and what is inside one is what is
// on that page. A photo dragged over a divider moves to that page; several are marked with a tap first.
import { useEffect, useRef, useState } from 'react';
import type { Album } from '../../shared/album';
import { inOrder } from '../../shared/album-auto';
import { pagePhotos, type Guide } from '../../shared/album-guide';
import { photoDrag } from './photoDrag';

interface Props {
  album: Album;
  guide: Guide;
  base: string;
  current: number;
  locked: boolean;
  /** The album was sent already: its pages stay as many as were ordered. */
  fixedPages: boolean;
  /** The couple's hearts that are not in the album. */
  loose: string[];
  picked: Set<string>;
  onPick: (keys: Set<string>) => void;
  /** A tap on a photo while an empty slot is marked on the page; false = nothing took it, the tap marks the photo. */
  onTap: (key: string) => boolean;
  onOpen: (page: number) => void;
  /** page -1 = out of the album. */
  onSend: (keys: string[], page: number) => void;
  onSlot: (key: string, slot: number) => void;
  onNewPage: (keys: string[]) => void;
  onDivide: (key: string) => void;
  onJoin: (page: number) => void;
}

type Group = { from: number; to: number; keys: string[] };

const countWords = (n: number) => (n === 0 ? 'ריק' : n === 1 ? 'תמונה אחת' : `${n} תמונות`);

export function PageTray({ album, guide, base, current, locked, fixedPages, loose, picked, onPick, onTap, onOpen, onSend, onSlot, onNewPage, onDivide, onJoin }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(60);

  // Empty pages in a row are one line.
  const groups: Group[] = [];
  album.spreads.forEach((s, i) => {
    const keys = i === 0 ? pagePhotos(s) : inOrder(pagePhotos(s), guide);
    const last = groups.at(-1);
    if (i > 1 && !keys.length && last && !last.keys.length && last.from > 0) last.to = i;
    else groups.push({ from: i, to: i, keys });
  });

  // The open page's photos come into view, without moving the rest of the screen.
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('.pt-group.on');
    if (!box.current || !el) return;
    const [a, b] = [box.current.getBoundingClientRect(), el.getBoundingClientRect()];
    if (b.top < a.top || b.bottom > a.bottom) box.current.scrollTop += b.top - a.top - 8;
    if (b.left < a.left || b.right > a.right) box.current.scrollLeft += b.right - a.right;
  }, [current]);

  const toggle = (key: string) => {
    const next = new Set(picked);
    if (!next.delete(key)) next.add(key);
    onPick(next);
  };
  const list = [...picked];
  const inAlbum = list.some((k) => !loose.includes(k));
  const photo = (key: string) => {
    const keys = picked.has(key) ? list : [key];
    return (
      <button
        type="button"
        key={key}
        className="bank-photo"
        aria-pressed={picked.has(key)}
        aria-label="סימון התמונה"
        disabled={locked}
        onClick={() => onTap(key) || toggle(key)}
        {...photoDrag(`${base}/${key}?s=m`, (to) => (to.slot !== undefined && keys.length === 1 ? onSlot(key, to.slot) : onSend(keys, to.slot !== undefined ? current : to.page)), { whole: true, count: keys.length })}
        data-testid="tray-photo"
        data-key={key}
      >
        <img src={`${base}/${key}?s=m`} alt="" loading="lazy" draggable={false} />
        {picked.has(key) && <span className="pt-tick">✓</span>}
      </button>
    );
  };
  const here = (page: number, keys: string[]) => list.length > 0 && !locked && list.some((k) => !keys.includes(k)) && (
    <button type="button" className="btn btn-sm btn-gold" onClick={() => onSend(list, page)} data-testid="tray-here">
      להעביר לכאן
    </button>
  );

  return (
    <>
      {list.length > 0 ? (
        <div className="pt-bar" data-testid="tray-bar">
          <b>{list.length === 1 ? 'תמונה אחת מסומנת' : `${list.length} תמונות מסומנות`}</b>
          {!fixedPages && list.length === 1 && inAlbum && (
            <button type="button" className="btn btn-sm" onClick={() => onDivide(list[0])} title="התמונה והתמונות שאחריה בדף עוברות לדף חדש" data-testid="tray-divide">
              מחיצה לפני התמונה
            </button>
          )}
          {!fixedPages && (
            <button type="button" className="btn btn-sm" onClick={() => onNewPage(list)} data-testid="tray-new">
              + לדף חדש
            </button>
          )}
          {inAlbum && (
            <button type="button" className="btn btn-sm" onClick={() => onSend(list, -1)} data-testid="tray-out">
              הוצאה מהאלבום
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={() => onPick(new Set())} data-testid="tray-clear">
            ביטול הסימון
          </button>
        </div>
      ) : (
        <p className="hint" style={{ margin: 0 }}>
          כל מחיצה היא דף. גררו תמונה למחיצה אחרת (בטלפון: לחיצה ארוכה ואז גרירה). לכמה תמונות יחד: לחצו על כל אחת, ואז גררו.
        </p>
      )}
      <div className="pt-list" ref={box} data-scroll-y data-scroll-x data-testid="page-tray">
        {groups.map((g) => {
          const name = g.from === 0 ? 'דף הפתיחה' : g.to > g.from ? `דפים ${g.from + 1}–${g.to + 1}` : `דף ${g.from + 1}`;
          const on = current >= g.from && current <= g.to;
          return (
            <section key={album.spreads[g.from].id} className={`pt-group${on ? ' on' : ''}${g.keys.length ? '' : ' empty'}`} data-drop-page={locked ? undefined : g.from} data-testid="tray-group" data-page={g.from}>
              <header>
                <button type="button" className="pt-name" onClick={() => onOpen(g.from)} aria-current={on} title="פתיחת הדף" data-testid="tray-open">
                  <b>{name}</b> {g.to > g.from ? 'ריקים' : countWords(g.keys.length)}
                </button>
                {here(g.from, g.keys) ||
                  (!locked && !fixedPages && g.from > 1 && g.keys.length > 0 && (
                    <button type="button" className="pt-x" onClick={() => onJoin(g.from)} title="הסרת המחיצה: התמונות יצטרפו לדף שלפני" aria-label={`הסרת המחיצה: דף ${g.from + 1} יצטרף לדף שלפניו`} data-testid="tray-join">
                      ×
                    </button>
                  ))}
              </header>
              {g.keys.length > 0 && <div className="pt-photos">{g.keys.map(photo)}</div>}
            </section>
          );
        })}
        <section className="pt-group loose" data-drop-page={locked ? undefined : -1} data-testid="tray-loose">
          <header>
            <span className="pt-name">
              <b>לא באלבום</b> {loose.length ? countWords(loose.length) : 'כל המועדפים באלבום'}
            </span>
          </header>
          {loose.length > 0 && <div className="pt-photos">{loose.slice(0, shown).map(photo)}</div>}
          {loose.length > shown && (
            <button type="button" className="btn btn-sm" onClick={() => setShown(shown + 120)}>
              עוד {loose.length - shown} תמונות
            </button>
          )}
        </section>
      </div>
    </>
  );
}
