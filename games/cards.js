/*
 * CUSTOMIZE SHARED CARDS HERE
 * - Change SUITS to add suits or variants; change makeDeck() for another
 *   deck size (Spider deals two decks, FreeCell one).
 * - cardHtml() is the shared card rendering: every card game renders the
 *   same .playing-card button so the look stays consistent. CSS in
 *   styles.css controls card size and feel.
 * Solitaire, Spider Solitaire and FreeCell all share this module instead of
 * each keeping its own deck, colour and label helpers.
 */
import { createRng } from '../rng.js';

export const SUITS = ['♠', '♥', '♦', '♣'];

export function isRed(card) { return card.suit === '♥' || card.suit === '♦'; }

export function rankLabel(rank) {
  return rank === 1 ? 'A' : rank === 11 ? 'J' : rank === 12 ? 'Q' : rank === 13 ? 'K' : String(rank);
}

export function cardLabel(card) { return `${rankLabel(card.rank)}${card.suit}`; }

function shuffle(items) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

/* One shuffled deck per `decks` requested. With a seed the order is
   deterministic, so a seeded deal rebuilds exactly. */
export function makeDeck(rng, decks = 1) {
  const cards = [];
  for (let deck = 0; deck < decks; deck++) {
    SUITS.forEach(suit => {
      for (let rank = 1; rank <= 13; rank++) cards.push({ rank, suit });
    });
  }
  return rng ? rng.shuffle(cards) : shuffle(cards);
}

export function seededRng(seed) {
  return seed !== undefined && seed !== null && seed !== '' ? createRng(seed) : null;
}

/* One face-up card button, matching Solitaire's markup and classes. `attrs`
   carries the game's data attributes (pile/index, free cell, foundation);
   `cardBack` is the equipped pack id for face-down cards. */
export function cardHtml(card, { attrs = '', selected = false, hinted = false, isTop = false, cardBack = 'meadow' } = {}) {
  if (card.faceDown) {
    return `<button class="playing-card is-face-down card-back pack-${cardBack}" ${attrs} aria-label="Face-down card" disabled>✳</button>`;
  }
  return `<button class="playing-card ${isRed(card) ? 'red' : ''} is-selectable ${isTop ? 'is-top' : ''} ${selected ? 'is-selected' : ''} ${hinted ? 'is-hint-source' : ''}" ${attrs} aria-label="${cardLabel(card)}">${cardLabel(card)}</button>`;
}
