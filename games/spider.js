/*
 * CUSTOMIZE SPIDER SOLITAIRE HERE
 * - Change DIFFICULTIES to add a 4-suit game (all four suits, eight copies
 *   of each rank per suit is already the 1-suit shape; 4-suit needs the
 *   full two-deck, four-suit deal in makeSpiderDeck()).
 * - Change deal() for another layout; change isValidRun() /
 *   canMoveToTableau() to customize the rules.
 * - render() controls card markup and reuses the shared .playing-card
 *   rendering from games/cards.js; CSS in styles.css controls the board.
 * Two decks (104 cards), ten tableau columns. Build down in rank regardless
 * of suit, but only a same-suit descending run can be moved. A complete
 * King-to-Ace run in one suit is removed. Deal a new row from the stock
 * only when no column is empty. Win by removing all eight runs.
 */
import { HINT_COST, hintButton } from './hints.js';
import { seededRng, isRed, cardLabel, cardHtml } from './cards.js';

export const DIFFICULTIES = {
  '1-suit': { label: 'One suit', suits: ['♠'], copies: 8 },
  '2-suit': { label: 'Two suits', suits: ['♠', '♥'], copies: 4 }
};

export const metadata = {
  id: 'spider',
  title: 'Spider Solitaire',
  kind: 'cards',
  subtitle: 'Clear eight same-suit runs',
  art: 'cards',
  description: 'Build down in rank, move same-suit runs, and clear eight King-to-Ace runs. Deal a new row only when no column is empty.'
};

function makeSpiderDeck(rng, difficulty) {
  const config = DIFFICULTIES[difficulty] ?? DIFFICULTIES['1-suit'];
  const cards = [];
  for (let copy = 0; copy < config.copies; copy++) {
    config.suits.forEach(suit => {
      for (let rank = 1; rank <= 13; rank++) cards.push({ rank, suit });
    });
  }
  return rng ? rng.shuffle(cards) : [...cards].sort(() => Math.random() - 0.5);
}

export function createState({ seed, difficulty = '1-suit' } = {}) {
  const level = DIFFICULTIES[difficulty] ? difficulty : '1-suit';
  const rng = seededRng(seed);
  const deck = makeSpiderDeck(rng, level);
  const tableau = Array.from({ length: 10 }, (_, pile) => {
    const count = pile < 4 ? 6 : 5;
    return deck.splice(0, count).map((card, cardIndex) => ({ ...card, faceDown: cardIndex !== count - 1 }));
  });
  return {
    difficulty: level,
    tableau,
    stock: deck,
    completedRuns: 0,
    selected: null,
    drag: null,
    hint: null,
    moves: 0,
    finished: false,
    rewarded: false
  };
}

/* A movable run: face-up, same suit, strictly descending ranks. Builds may
   mix suits, but only a same-suit run can be picked up. */
export function isValidRun(cards) {
  return cards.length > 0 && cards.every((card, index) => !card.faceDown
    && (!index || (cards[index - 1].suit === card.suit && cards[index - 1].rank === card.rank + 1)));
}

export function canMoveToTableau(cards, target) {
  if (!isValidRun(cards)) return false;
  if (!target) return true;
  return target.rank === cards[0].rank + 1;
}

function revealSourceTop(state, source) {
  const pile = state.tableau[source.pile];
  if (pile.length) pile.at(-1).faceDown = false;
}

function selectedCards(state) {
  if (!state.selected) return [];
  return state.tableau[state.selected.pile].slice(state.selected.index);
}

/* Remove every complete King-to-Ace run in one suit from the tableau, flip
   the newly exposed card, and count the runs. Returns how many were removed. */
export function removeCompletedRuns(state) {
  let removed = 0;
  state.tableau.forEach(pile => {
    while (pile.length >= 13) {
      const run = pile.slice(-13);
      const complete = run[0].rank === 13 && run.every((card, index) =>
        !card.faceDown && card.suit === run[0].suit && card.rank === 13 - index);
      if (!complete) break;
      pile.splice(pile.length - 13, 13);
      removed += 1;
      state.completedRuns += 1;
      if (pile.length) pile.at(-1).faceDown = false;
    }
  });
  return removed;
}

function finishIfWon(state, helpers) {
  if (state.completedRuns >= 8 && !state.finished) {
    state.finished = true;
    helpers.complete('spider');
  }
}

export function hasMovesLeft(state) {
  if (state.stock.length && state.tableau.every(pile => pile.length)) return true;
  const sources = [];
  state.tableau.forEach((pile, pileIndex) => {
    for (let index = 0; index < pile.length; index++) {
      const cards = pile.slice(index);
      if (isValidRun(cards)) sources.push({ pile: pileIndex, cards });
    }
  });
  return sources.some(({ pile, cards }) => state.tableau.some((target, targetIndex) => {
    if (targetIndex === pile) return false;
    // Moving a whole pile onto an empty column is not progress.
    if (!target.length && cards.length === state.tableau[pile].length) return false;
    return canMoveToTableau(cards, target.at(-1));
  }));
}

/* Deal one face-up card onto every column. Blocked while any column is empty,
   and once the stock runs out. Returns false when the deal is not allowed. */
export function dealRow(state) {
  if (!state.stock.length) return false;
  if (state.tableau.some(pile => !pile.length)) return false;
  state.tableau.forEach(pile => {
    const card = state.stock.pop();
    if (card) pile.push({ ...card, faceDown: false });
  });
  state.moves += 1;
  removeCompletedRuns(state);
  return true;
}

function findHint(state) {
  const sources = [];
  state.tableau.forEach((pile, pileIndex) => {
    for (let index = 0; index < pile.length; index++) {
      const cards = pile.slice(index);
      if (isValidRun(cards)) sources.push({ pile: pileIndex, index, cards });
    }
  });
  // Prefer building a run in the same suit, then any legal move.
  for (const sameSuit of [true, false]) {
    for (const source of sources) {
      for (let pile = 0; pile < state.tableau.length; pile++) {
        if (pile === source.pile) continue;
        const target = state.tableau[pile].at(-1);
        if (!canMoveToTableau(source.cards, target)) continue;
        if (sameSuit && target && target.suit !== source.cards[0].suit) continue;
        return { pile: source.pile, index: source.index, destination: { type: 'tableau', index: pile } };
      }
    }
  }
  if (state.stock.length && state.tableau.every(pile => pile.length)) return { from: 'stock' };
  return null;
}

export function bestMove(state) { return findHint(state); }

function moveToTableau(state, pileIndex, helpers) {
  if (!state.selected) return false;
  if (state.selected.pile === pileIndex) return false;
  const cards = selectedCards(state);
  const target = state.tableau[pileIndex].at(-1);
  if (!canMoveToTableau(cards, target)) {
    helpers.toast('That run needs a card one rank higher, or a King on an empty column.');
    state.selected = null;
    return true;
  }
  const source = state.selected;
  state.tableau[source.pile].splice(source.index);
  state.tableau[pileIndex].push(...cards);
  revealSourceTop(state, source);
  state.selected = null;
  state.moves += 1;
  removeCompletedRuns(state);
  finishIfWon(state, helpers);
  return { changed: true, undoable: true, solved: state.finished };
}

export function render(state, { cardBack = 'meadow', credits = 0 } = {}) {
  const dealsLeft = Math.floor(state.stock.length / 10);
  const top = `<div class="spider-top"><button class="stock-button ${state.hint?.from === 'stock' ? 'is-hint-source' : ''}" data-spider-deal aria-label="Deal a new row">${state.stock.length ? `Deal · ${dealsLeft} left` : 'Stock empty'}</button><div class="spider-runs" aria-label="${state.completedRuns} of 8 runs cleared">${Array.from({ length: 8 }, (_, index) => `<span class="spider-run ${index < state.completedRuns ? 'is-done' : ''}" aria-hidden="true">${index < state.completedRuns ? '✓' : '·'}</span>`).join('')}</div></div>`;
  const columns = state.tableau.map((pile, pileIndex) => `<div class="card-pile spider-pile ${state.hint?.destination?.type === 'tableau' && state.hint.destination.index === pileIndex ? 'is-hint-target' : ''}" data-spider-pile="${pileIndex}">${pile.length ? pile.map((card, cardIndex) => {
    const selected = state.selected?.pile === pileIndex && cardIndex >= state.selected.index;
    const hintedSource = state.hint?.pile === pileIndex && cardIndex === state.hint.index;
    const isTop = cardIndex === pile.length - 1 && !card.faceDown;
    return cardHtml(card, {
      attrs: `data-spider-card data-spider-pile="${pileIndex}" data-spider-index="${cardIndex}"`,
      selected, hinted: hintedSource, isTop, cardBack
    });
  }).join('') : '<span class="pile-mark">♧</span>'}</div>`).join('');
  const selectedCard = selectedCards(state)[0];
  const selectedLabel = selectedCard ? `Selected ${cardLabel(selectedCard)}. ` : '';
  const deadEnd = !state.finished && !hasMovesLeft(state);
  const banner = state.finished
    ? '<p class="game-banner is-win">All eight runs are gone. Nicely played.</p>'
    : deadEnd
      ? '<p class="game-banner is-stuck">No moves remain and the stock is empty. Start a new deal to keep playing.</p>'
      : '';
  const difficultyControl = `<label class="difficulty-control"><span>Suits</span><select data-spider-difficulty aria-label="Number of suits">${Object.entries(DIFFICULTIES).map(([id, item]) => `<option value="${id}" ${state.difficulty === id ? 'selected' : ''}>${item.label}</option>`).join('')}</select></label>`;
  return {
    board: `<div class="spider-board ${state.finished ? 'is-complete' : ''}">${top}${columns}</div>`,
    aside: `${banner}<p class="aside-label">SPIDER · ${DIFFICULTIES[state.difficulty].label.toUpperCase()} · ${state.moves} MOVES</p><h2 class="aside-title">Clear eight runs</h2><p class="aside-copy">${selectedLabel}Tap a same-suit run, then tap its destination. Build down in rank; only a King-to-Ace run in one suit leaves the table. Deal a new row only when no column is empty.</p>${difficultyControl}${hintButton('Find a legal move', { credits, finished: state.finished })}<button class="game-action" data-spider-deal>Deal a new row</button><div class="reward-line"><span>Clear all eight runs</span><strong>+25 credits<br>+50 XP</strong></div>`
  };
}

export function handleClick(target, state, helpers) {
  if (target.closest('[data-game-hint]')) {
    const hint = findHint(state);
    if (!hint) { helpers.toast('No legal moves remain.'); return true; }
    if (!helpers.spendCredits(HINT_COST)) return true;
    state.hint = hint;
    state.selected = null;
    return true;
  }
  state.hint = null;
  if (target.closest('[data-spider-deal]')) {
    if (!state.stock.length) { helpers.toast('The stock is empty.'); return true; }
    if (state.tableau.some(pile => !pile.length)) { helpers.toast('Fill every empty column before dealing a new row.'); return true; }
    dealRow(state);
    finishIfWon(state, helpers);
    return { changed: true, undoable: true, solved: state.finished };
  }
  const card = target.closest('[data-spider-card]');
  const pile = target.closest('[data-spider-pile]');
  if (card) {
    const pileIndex = Number(card.dataset.spiderPile);
    const cardIndex = Number(card.dataset.spiderIndex);
    if (state.selected && state.selected.pile === pileIndex && state.selected.index === cardIndex) { state.selected = null; return true; }
    if (state.selected && state.selected.pile !== pileIndex) return moveToTableau(state, pileIndex, helpers);
    const cards = state.tableau[pileIndex].slice(cardIndex);
    if (!isValidRun(cards)) { helpers.toast('Only a same-suit run in descending order can be moved.'); return true; }
    state.selected = { pile: pileIndex, index: cardIndex };
    return true;
  }
  if (pile) return moveToTableau(state, Number(pile.dataset.spiderPile), helpers);
  return false;
}

export function checkSolved(state) {
  return Boolean(state.completedRuns >= 8 && !state.rewarded);
}

export default { metadata, createState, render, handleClick, checkSolved, isValidRun, canMoveToTableau, removeCompletedRuns, hasMovesLeft, dealRow, bestMove };
