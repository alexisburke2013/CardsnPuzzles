/*
 * CUSTOMIZE FREECELL HERE
 * - Change the deal in createState() for another layout (standard is
 *   8 columns: four of seven, four of six, all face-up).
 * - Change isValidRun() / canMoveToTableau() / maxMovable() to customize
 *   the rules. The move limit follows the standard FreeCell rule: the
 *   number of cards that can move at once is (free cells + 1) x
 *   (empty columns + 1), counting the destination column when it is empty.
 * - render() controls card markup and reuses the shared .playing-card
 *   rendering from games/cards.js; CSS in styles.css controls the board.
 * Standard FreeCell: 52 cards, 8 tableau columns, 4 free cells, 4
 * foundations. Build the tableau down in alternating colours, move a
 * single card (or a valid run within the free-cell limit) at a time, and
 * build each foundation up by suit from Ace to King. Win when all four
 * foundations reach King.
 */
import { HINT_COST, hintButton } from './hints.js';
import { seededRng, makeDeck, SUITS, isRed, cardLabel, cardHtml } from './cards.js';

export const metadata = {
  id: 'freecell',
  title: 'FreeCell',
  kind: 'cards',
  subtitle: 'Four free cells, every deal winnable',
  art: 'cards',
  description: 'Build down in alternating colours, park cards in the free cells, and send every suit home from Ace to King.'
};

export function createState({ seed } = {}) {
  const rng = seededRng(seed);
  const deck = makeDeck(rng, 1);
  const tableau = Array.from({ length: 8 }, (_, pile) => deck.splice(0, pile < 4 ? 7 : 6).map(card => ({ ...card, faceDown: false })));
  return {
    tableau,
    freeCells: [null, null, null, null],
    foundations: [[], [], [], []],
    selected: null,
    drag: null,
    hint: null,
    moves: 0,
    finished: false,
    rewarded: false
  };
}

function foundationIndex(card) { return SUITS.indexOf(card.suit); }

/* A movable tableau run: face-up, strictly descending ranks, alternating
   colours. */
export function isValidRun(cards) {
  return cards.length > 0 && cards.every((card, index) => !card.faceDown
    && (!index || (cards[index - 1].rank === card.rank + 1 && isRed(cards[index - 1]) !== isRed(card))));
}

function emptyFreeCells(state) { return state.freeCells.filter(cell => cell === null).length; }
function emptyColumns(state) { return state.tableau.filter(pile => !pile.length).length; }

/* Standard FreeCell limit: (free cells + 1) x (empty columns + 1). When the
   destination column is empty it is spent as one of the empty columns. */
export function maxMovable(state, destPile) {
  const free = emptyFreeCells(state);
  const empty = emptyColumns(state);
  if (!state.tableau[destPile].length) return (free + 1) * empty;
  return (free + 1) * (empty + 1);
}

export function canMoveToTableau(cards, destPile, state) {
  if (!isValidRun(cards)) return false;
  if (cards.length > maxMovable(state, destPile)) return false;
  const target = state.tableau[destPile].at(-1);
  if (!target) return true;
  return target.rank === cards[0].rank + 1 && isRed(target) !== isRed(cards[0]);
}

export function canMoveToFoundation(foundation, card) {
  return foundation.length
    ? foundation.at(-1).suit === card.suit && foundation.at(-1).rank + 1 === card.rank
    : card.rank === 1;
}

function selectedCards(state) {
  if (!state.selected) return [];
  if (state.selected.from === 'free') {
    const card = state.freeCells[state.selected.index];
    return card ? [card] : [];
  }
  return state.tableau[state.selected.pile].slice(state.selected.index);
}

function takeSelected(state) {
  const source = state.selected;
  if (!source) return [];
  if (source.from === 'free') {
    const card = state.freeCells[source.index];
    state.freeCells[source.index] = null;
    return card ? [card] : [];
  }
  return state.tableau[source.pile].splice(source.index);
}

function finishIfWon(state, helpers) {
  if (state.foundations.every(pile => pile.length === 13) && !state.finished) {
    state.finished = true;
    helpers.complete('freecell');
  }
}

export function hasMovesLeft(state) {
  if (state.freeCells.some(cell => cell === null)) {
    if (state.tableau.some(pile => pile.length)) return true;
  }
  const tops = [];
  state.tableau.forEach((pile, pileIndex) => {
    const card = pile.at(-1);
    if (card) tops.push({ from: 'tableau', pile: pileIndex, card });
    for (let index = 0; index < pile.length; index++) {
      const cards = pile.slice(index);
      if (isValidRun(cards)) {
        if (state.tableau.some((target, targetIndex) => targetIndex !== pileIndex && canMoveToTableau(cards, targetIndex, state))) return true;
      }
    }
  });
  state.freeCells.forEach((card, index) => { if (card) tops.push({ from: 'free', index, card }); });
  return tops.some(({ card }) => state.foundations.some(pile => canMoveToFoundation(pile, card)));
}

function findHint(state) {
  const tops = [];
  state.tableau.forEach((pile, pileIndex) => {
    const card = pile.at(-1);
    if (card) tops.push({ from: 'tableau', pile: pileIndex, index: pile.length - 1, card });
  });
  state.freeCells.forEach((card, index) => { if (card) tops.push({ from: 'free', index, card }); });
  // A card that can go home is always the best hint.
  for (const top of tops) {
    const foundation = state.foundations.findIndex(pile => canMoveToFoundation(pile, top.card));
    if (foundation >= 0) return { ...top, cards: undefined, destination: { type: 'foundation', index: foundation } };
  }
  // Then any legal tableau move, preferring one that frees a card.
  for (let pile = 0; pile < state.tableau.length; pile++) {
    for (let index = 0; index < state.tableau[pile].length; index++) {
      const cards = state.tableau[pile].slice(index);
      if (!isValidRun(cards)) continue;
      for (let dest = 0; dest < state.tableau.length; dest++) {
        if (dest === pile) continue;
        if (canMoveToTableau(cards, dest, state)) {
          return { pile, index, destination: { type: 'tableau', index: dest } };
        }
      }
    }
  }
  // Finally, parking a top card in a free cell.
  const freeIndex = state.freeCells.findIndex(cell => cell === null);
  if (freeIndex >= 0 && tops.length) {
    const top = tops[0];
    return { ...top, cards: undefined, destination: { type: 'free', index: freeIndex } };
  }
  return null;
}

export function bestMove(state) { return findHint(state); }

function moveToTableau(state, pileIndex, helpers) {
  if (!state.selected) return false;
  const cards = selectedCards(state);
  if (state.selected.from === 'tableau' && state.selected.pile === pileIndex) return false;
  if (!canMoveToTableau(cards, pileIndex, state)) {
    helpers.toast('That run needs a card one rank higher of the opposite colour — or it is too long for the free cells.');
    state.selected = null;
    return true;
  }
  state.tableau[pileIndex].push(...takeSelected(state));
  state.selected = null;
  state.moves += 1;
  return { changed: true, undoable: true };
}

function moveToFoundation(state, foundationIndexValue, helpers) {
  const cards = selectedCards(state);
  if (!state.selected || cards.length !== 1) {
    helpers.toast('Move one card at a time to a foundation.');
    return true;
  }
  const card = cards[0];
  if (foundationIndex(card) !== foundationIndexValue || !canMoveToFoundation(state.foundations[foundationIndexValue], card)) {
    helpers.toast('Start a foundation with an Ace, then build the same suit.');
    state.selected = null;
    return true;
  }
  state.foundations[foundationIndexValue].push(...takeSelected(state));
  state.selected = null;
  state.moves += 1;
  finishIfWon(state, helpers);
  return { changed: true, undoable: true, solved: state.finished };
}

function moveToFreeCell(state, cellIndex, helpers) {
  const cards = selectedCards(state);
  if (!state.selected || cards.length !== 1) {
    helpers.toast('Only one card fits in a free cell.');
    return true;
  }
  if (state.freeCells[cellIndex] !== null) {
    helpers.toast('That free cell is already taken.');
    state.selected = null;
    return true;
  }
  state.freeCells[cellIndex] = takeSelected(state)[0];
  state.selected = null;
  state.moves += 1;
  return { changed: true, undoable: true };
}

function autoFoundation(state, helpers) {
  const tops = [];
  state.tableau.forEach((pile, pileIndex) => {
    const card = pile.at(-1);
    if (card) tops.push({ from: 'tableau', pile: pileIndex, index: pile.length - 1, card });
  });
  state.freeCells.forEach((card, index) => { if (card) tops.push({ from: 'free', index, card }); });
  const ready = tops.find(top => state.foundations.some(pile => canMoveToFoundation(pile, top.card)));
  if (!ready) { helpers.toast('No card is ready for a foundation yet.'); return true; }
  state.selected = ready.from === 'free' ? { from: 'free', index: ready.index } : { from: 'tableau', pile: ready.pile, index: ready.index };
  return moveToFoundation(state, foundationIndex(ready.card), helpers);
}

export function render(state, { cardBack = 'meadow', credits = 0 } = {}) {
  const freeCells = state.freeCells.map((card, index) => card
    ? cardHtml(card, { attrs: `data-fc-free="${index}"`, selected: state.selected?.from === 'free' && state.selected.index === index, hinted: state.hint?.from === 'free' && state.hint.index === index, isTop: true, cardBack })
    : `<button class="pile-mark fc-cell ${state.hint?.destination?.type === 'free' && state.hint.destination.index === index ? 'is-hint-target' : ''}" data-fc-free="${index}" aria-label="Free cell ${index + 1}">·</button>`).join('');
  const foundations = state.foundations.map((pile, index) => {
    const card = pile.at(-1);
    const hinted = state.hint?.destination?.type === 'foundation' && state.hint.destination.index === index;
    return card
      ? cardHtml(card, { attrs: `data-fc-foundation="${index}"`, hinted, isTop: true, cardBack })
      : `<button class="pile-mark fc-cell ${hinted ? 'is-hint-target' : ''}" data-fc-foundation="${index}" aria-label="Foundation ${SUITS[index]}">${SUITS[index]}</button>`;
  }).join('');
  const columns = state.tableau.map((pile, pileIndex) => `<div class="card-pile ${state.hint?.destination?.type === 'tableau' && state.hint.destination.index === pileIndex ? 'is-hint-target' : ''}" data-fc-pile="${pileIndex}">${pile.length ? pile.map((card, cardIndex) => {
    const selected = state.selected?.from === 'tableau' && state.selected.pile === pileIndex && cardIndex >= state.selected.index;
    const hintedSource = state.hint?.from === 'tableau' && state.hint.pile === pileIndex && cardIndex === state.hint.index;
    const isTop = cardIndex === pile.length - 1;
    return cardHtml(card, {
      attrs: `data-fc-card data-fc-pile="${pileIndex}" data-fc-index="${cardIndex}"`,
      selected, hinted: hintedSource, isTop, cardBack
    });
  }).join('') : '<span class="pile-mark">♧</span>'}</div>`).join('');
  const selectedCard = selectedCards(state)[0];
  const selectedLabel = selectedCard ? `Selected ${cardLabel(selectedCard)}. ` : '';
  const deadEnd = !state.finished && !hasMovesLeft(state);
  const banner = state.finished
    ? '<p class="game-banner is-win">Every suit is home. Nicely played.</p>'
    : deadEnd
      ? '<p class="game-banner is-stuck">No moves remain. Start a new deal to keep playing.</p>'
      : '';
  return {
    board: `<div class="freecell-board ${state.finished ? 'is-complete' : ''}"><div class="freecell-top">${freeCells}${foundations}</div>${columns}</div>`,
    aside: `${banner}<p class="aside-label">FREECELL · ${state.moves} MOVES</p><h2 class="aside-title">Park it, then send it home</h2><p class="aside-copy">${selectedLabel}Tap a card, then tap a free cell, a foundation, or a column. Build down in alternating colours; a run can only move if the free cells and empty columns can hold it.</p>${hintButton('Find a legal move', { credits, finished: state.finished })}<button class="game-action" data-fc-auto-foundation>Send a card home</button><div class="reward-line"><span>Clear all four suits</span><strong>+25 credits<br>+50 XP</strong></div>`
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
  if (target.closest('[data-fc-auto-foundation]')) return autoFoundation(state, helpers);
  const foundation = target.closest('[data-fc-foundation]');
  if (foundation) return moveToFoundation(state, Number(foundation.dataset.fcFoundation), helpers);
  const free = target.closest('[data-fc-free]');
  if (free) {
    const cellIndex = Number(free.dataset.fcFree);
    if (state.selected) return moveToFreeCell(state, cellIndex, helpers);
    if (state.freeCells[cellIndex]) { state.selected = { from: 'free', index: cellIndex }; return true; }
    return true;
  }
  const card = target.closest('[data-fc-card]');
  const pile = target.closest('[data-fc-pile]');
  if (card) {
    const pileIndex = Number(card.dataset.fcPile);
    const cardIndex = Number(card.dataset.fcIndex);
    if (state.selected?.from === 'tableau' && state.selected.pile === pileIndex && state.selected.index === cardIndex) { state.selected = null; return true; }
    if (state.selected && !(state.selected.from === 'tableau' && state.selected.pile === pileIndex)) return moveToTableau(state, pileIndex, helpers);
    const cards = state.tableau[pileIndex].slice(cardIndex);
    if (!isValidRun(cards)) { helpers.toast('Only a run in descending order with alternating colours can be moved.'); return true; }
    state.selected = { from: 'tableau', pile: pileIndex, index: cardIndex };
    return true;
  }
  if (pile) return moveToTableau(state, Number(pile.dataset.fcPile), helpers);
  return false;
}

export function checkSolved(state) {
  return Boolean(state.foundations.every(pile => pile.length === 13) && !state.rewarded);
}

export default { metadata, createState, render, handleClick, checkSolved, isValidRun, canMoveToTableau, maxMovable, canMoveToFoundation, hasMovesLeft, bestMove };
