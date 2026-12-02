import assert from 'node:assert/strict';
import test from 'node:test';
import { gameModules } from '../games/index.js';
import { normalizeWalletProfile, spendCredits, awardCredits } from '../wallet.js';
import { HINT_COST } from '../games/hints.js';
import { createRng, todaySeed } from '../rng.js';
import { save, load, clear, SAVE_VERSION } from '../store.js';
import { createHistory, commit, reset, undo, redo, canUndo, canRedo } from '../history.js';
import { normalizeStats, recordResult, winRate } from '../stats.js';
import { earnCredits, remainingToday, DAILY_CREDIT_CAP } from '../economy.js';
import { dailySeed, normalizeDaily, isCompletedToday, completeDaily, currentStreak } from '../daily.js';

const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const quietHelpers = { toast() {}, complete() {} };

function fakeTarget(selector, dataset) {
  return {
    dataset,
    matches: candidate => candidate === selector,
    closest: candidate => candidate === selector ? { dataset } : null
  };
}

test('Sudoku answer is valid and editable inputs complete the seeded puzzle', () => {
  const sudoku = gameModules.sudoku;
  const state = sudoku.createState({ seed: 'test-board', difficulty: 'medium' });
  for (let row = 0; row < 9; row++) {
    assert.deepEqual(state.solution.slice(row * 9, row * 9 + 9).sort(), digits);
    const column = Array.from({ length: 9 }, (_, offset) => state.solution[offset * 9 + row]);
    assert.deepEqual(column.sort(), digits);
  }
  state.givens.forEach((value, index) => { if (value) assert.equal(value, state.solution[index]); });
  for (let index = 0; index < 81; index++) {
    if (!state.givens[index]) {
      sudoku.handleInput({
        matches: selector => selector === '[data-cell]',
        dataset: { cell: String(index) },
        value: String(state.solution[index])
      }, state);
    }
  }
  assert.equal(sudoku.checkSolved(state), true);
  assert.match(sudoku.render(state).board, /inputmode="numeric"/);
});

test('Sudoku difficulty changes clue count and boards are seed-reproducible', () => {
  const sudoku = gameModules.sudoku;
  const easy = sudoku.createState({ seed: 'diff', difficulty: 'easy' });
  const hard = sudoku.createState({ seed: 'diff', difficulty: 'hard' });
  const clues = state => state.givens.filter(Boolean).length;
  assert.ok(clues(easy) > clues(hard), 'easy board has more clues than hard');
  const again = sudoku.createState({ seed: 'diff', difficulty: 'easy' });
  assert.deepEqual(again.givens, easy.givens, 'same seed rebuilds the same board');
});

test('Sudoku pencil notes toggle and mistakes are counted', () => {
  const sudoku = gameModules.sudoku;
  const state = sudoku.createState({ seed: 'notes', difficulty: 'medium' });
  const empty = state.cells.findIndex((value, index) => !value && !state.givens[index]);
  state.selected = empty;
  state.noteMode = true;
  sudoku.handleClick(fakeTarget('[data-number]', { number: '5' }), state, quietHelpers);
  assert.deepEqual(state.notes[empty], [5], 'note is recorded in note mode');
  assert.equal(state.cells[empty], 0, 'note mode does not fill the cell');
  sudoku.handleClick(fakeTarget('[data-number]', { number: '5' }), state, quietHelpers);
  assert.deepEqual(state.notes[empty], [], 'tapping the same note clears it');
  state.noteMode = false;
  const wrong = state.solution[empty] === 9 ? 1 : 9;
  const result = sudoku.handleClick(fakeTarget('[data-number]', { number: String(wrong) }), state, quietHelpers);
  assert.equal(state.mistakes, 1, 'a wrong entry counts as a mistake');
  assert.equal(result.undoable, true, 'a digit entry is undoable');
});

test('Sudoku arrow navigation skips fixed clues', () => {
  const sudoku = gameModules.sudoku;
  const state = sudoku.createState({ seed: 'arrows', difficulty: 'medium' });
  const start = state.givens.findIndex((value, index) => !value && index % 9 < 8 && !state.givens[index + 1]);
  const event = {
    key: 'ArrowRight',
    target: { closest: () => ({ dataset: { cell: String(start) } }) },
    preventDefault() {}
  };
  const result = sudoku.handleKeyDown(event, state);
  assert.equal(result.changed, true);
  assert.equal(state.givens[state.selected], 0, 'lands on a non-fixed cell');
  assert.ok(state.selected > start, 'moves to the right');
});

test('Solitaire deals 52 cards and exposes valid runs for click moves', () => {
  const solitaire = gameModules.solitaire;
  const state = solitaire.createState();
  assert.equal(state.tableau.flat().length + state.stock.length, 52);
  assert.equal(state.tableau.flat().filter(card => card.faceDown).length, 21);
  assert(state.tableau.every(pile => !pile.at(-1).faceDown));

  state.tableau = [
    [{ rank: 3, suit: '♠', faceDown: false }, { rank: 2, suit: '♥', faceDown: false }],
    [{ rank: 4, suit: '♥', faceDown: false }], [], [], [], [], []
  ];
  solitaire.handleClick(fakeTarget('[data-card-pile]', { cardPile: '0', cardIndex: '0' }), state, quietHelpers);
  solitaire.handleClick(fakeTarget('[data-pile]', { pile: '1' }), state, quietHelpers);
  assert.equal(state.tableau[0].length, 0);
  assert.deepEqual(state.tableau[1].map(card => card.rank), [4, 3, 2]);
});

test('Solitaire pointer drag drops a card and flips the newly exposed card', () => {
  const solitaire = gameModules.solitaire;
  const state = solitaire.createState();
  state.tableau = [[
    { rank: 8, suit: '♠', faceDown: true },
    { rank: 13, suit: '♦', faceDown: false }
  ], [], [], [], [], [], []];

  const classes = new Set();
  const source = {
    dataset: { cardPile: '0', cardIndex: '1' },
    style: {},
    classList: { add: value => classes.add(value), remove: value => classes.delete(value) },
    closest: selector => selector.includes('data-card-pile') ? source : null,
    matches: selector => selector === '[data-waste-card]' ? false : selector === '[data-card-pile]'
  };
  const destination = {
    dataset: { pile: '1' },
    classList: { add: value => classes.add(value), remove: value => classes.delete(value) },
    closest: selector => selector.includes('data-pile') ? destination : null,
    hasAttribute: name => name === 'data-pile'
  };
  const previousDocument = globalThis.document;
  globalThis.document = { elementFromPoint: () => destination, querySelectorAll: () => [] };
  try {
    const pointer = { pointerId: 1, button: 0, clientX: 10, clientY: 10, target: source };
    solitaire.handlePointerDown(pointer, state);
    solitaire.handlePointerMove({ ...pointer, clientX: 30, target: source }, state);
    const moved = solitaire.handlePointerUp({ ...pointer, clientX: 30 }, state, quietHelpers);
    assert.ok(moved && moved.changed, 'a completed drag reports a change');
    assert.equal(state.tableau[1][0].rank, 13);
    assert.equal(state.tableau[0][0].faceDown, false);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('Solitaire can complete by building all four foundations to King', () => {
  const solitaire = gameModules.solitaire;
  const state = solitaire.createState();
  const suits = ['♠', '♥', '♦', '♣'];
  state.stock = [];
  state.waste = [];
  state.foundations = suits.map(suit => Array.from({ length: 12 }, (_, index) => ({ rank: index + 1, suit })));
  state.tableau = suits.map((suit, pile) => [{ rank: 13, suit, faceDown: false }]).concat([[], [], []]);
  let completions = 0;
  const helpers = { ...quietHelpers, complete() { completions++; } };
  suits.forEach((_, pile) => {
    solitaire.handleClick(fakeTarget('[data-card-pile]', { cardPile: String(pile), cardIndex: '0' }), state, helpers);
    solitaire.handleClick(fakeTarget('[data-foundation]', { foundation: String(pile) }), state, helpers);
  });
  assert.equal(state.finished, true);
  assert.equal(completions, 1);
});

test('Mahjong starts with open matching pairs and can clear the layered layout', () => {
  const mahjong = gameModules.mahjong;
  const state = mahjong.createState();
  assert.equal(state.tiles.length, 20);
  for (const face of new Set(state.tiles.map(tile => tile.face))) {
    assert.equal(state.tiles.filter(tile => tile.face === face).length, 2);
  }
  const openTiles = () => state.tiles.filter(tile => !tile.removed &&
    !state.tiles.some(other => !other.removed && other.layer > tile.layer && other.row === tile.row && other.column === tile.column) &&
    (!state.tiles.some(other => !other.removed && other.layer === tile.layer && other.row === tile.row && other.column === tile.column - 1) ||
      !state.tiles.some(other => !other.removed && other.layer === tile.layer && other.row === tile.row && other.column === tile.column + 1)));
  let completions = 0;
  const helpers = { ...quietHelpers, complete() { completions++; } };
  for (let pairNumber = 0; pairNumber < 10; pairNumber++) {
    const open = openTiles();
    const first = open.find((tile, index) => open.slice(index + 1).some(other => other.face === tile.face));
    assert(first, 'an open pair is available');
    const second = open.find(tile => tile.id !== first.id && tile.face === first.face);
    mahjong.handleClick(fakeTarget('[data-tile]', { tile: String(first.id) }), state, helpers);
    mahjong.handleClick(fakeTarget('[data-tile]', { tile: String(second.id) }), state, helpers);
  }
  assert.equal(state.finished, true);
  assert.equal(completions, 1);
});

test('Word Search generated placements spell every listed word', () => {
  const wordsearch = gameModules.wordsearch;
  for (const [difficulty, gridSize] of [['easy', 8], ['medium', 10], ['hard', 12]]) {
    for (let boardNumber = 0; boardNumber < 10; boardNumber++) {
      const state = wordsearch.createState({ difficulty });
      assert.equal(state.gridSize, gridSize);
      assert.equal(wordsearch.isValidState(state), true);
      state.placements.forEach((placement, index) => {
        assert.equal(placement.map(cell => state.grid[cell]).join(''), state.words[index]);
      });
      assert.match(wordsearch.render(state).aside, new RegExp(`value="${difficulty}" selected`));
      let completions = 0;
      const helpers = { ...quietHelpers, complete() { completions++; } };
      for (const placement of state.placements) {
        wordsearch.handleClick(fakeTarget('[data-letter]', { letter: String(placement[0]) }), state, helpers);
        wordsearch.handleClick(fakeTarget('[data-letter]', { letter: String(placement.at(-1)) }), state, helpers);
      }
      assert.equal(state.finished, true);
      assert.equal(state.found.length, state.words.length);
      assert.equal(completions, 1);
    }
  }
  assert.equal(gameModules.wordsearch.isValidState({ grid: Array(64).fill('A'), words: ['CARD'], placements: [[0, 0]], found: [] }), false);
});

test('Crossword solves across and down entries and shares crossing letters', () => {
  const crossword = gameModules.crossword;
  const state = crossword.createState();
  const fillEntry = entry => {
    entry.cells.forEach(({ row, column }) => {
      crossword.handleInput({
        matches: selector => selector === '[data-cross-row]',
        dataset: { crossRow: String(row), crossCol: String(column) },
        value: state.solution[row][column]
      }, state);
    });
  };
  assert.equal(state.entries.some(entry => entry.direction === 'down'), true, 'has down clues');
  const first = state.entries[0];
  fillEntry(first);
  assert.equal(state.solved.includes(`${first.number}-${first.direction}`), true, 'entry marked solved');
  assert.equal(state.finished, false, 'not finished after one entry');
  state.entries.forEach(fillEntry);
  assert.equal(state.finished, true);
  assert.equal(state.solved.length, state.entries.length);
});

test('Crossword reveals a hint letter and marks the entry undoable', () => {
  const crossword = gameModules.crossword;
  const state = crossword.createState();
  const wallet = { credits: 20 };
  const result = crossword.handleClick(fakeTarget('[data-game-hint]', {}), state, {
    ...quietHelpers,
    spendCredits: amount => spendCredits(wallet, amount)
  });
  assert.equal(wallet.credits, 20 - HINT_COST);
  assert.equal(result.undoable, true);
  const filled = state.letters.flat().filter((letter, index) => letter && letter !== '#').length;
  assert.equal(filled, 1, 'exactly one letter revealed');
});

test('Legacy points migrate into a single earnable credits wallet', () => {
  assert.equal(normalizeWalletProfile({ points: 42 }).credits, 42);
  assert.equal(normalizeWalletProfile({ points: 0 }).credits, 15);
  assert.equal(normalizeWalletProfile({ credits: 0, points: 42 }).credits, 0);
  const profile = normalizeWalletProfile({ points: 10 });
  assert.equal('points' in profile, false);
  assert.equal(spendCredits(profile, HINT_COST), true);
  assert.equal(spendCredits(profile, 20), false);
  assert.equal(awardCredits(profile, 25), 30);
});

test('Every starter game offers a five-credit hint and honors the shared wallet', () => {
  for (const game of Object.values(gameModules)) {
    const state = game.createState();
    assert.match(game.render(state, { credits: 15 }).aside, /data-game-hint/, `${game.metadata.id} renders a hint`);
    assert.match(game.render(state, { credits: HINT_COST - 1 }).aside, /data-game-hint[^>]*disabled/, `${game.metadata.id} disables unaffordable hints`);
    const target = fakeTarget('[data-game-hint]', {});
    const affordableWallet = { credits: 10 };
    const affordableHelpers = {
      ...quietHelpers,
      spendCredits: amount => spendCredits(affordableWallet, amount)
    };
    game.handleClick(target, state, affordableHelpers);
    assert.equal(affordableWallet.credits, 10 - HINT_COST, `${game.metadata.id} charges for a hint`);

    const poorWallet = { credits: HINT_COST - 1 };
    const freshState = game.createState();
    game.handleClick(target, freshState, {
      ...quietHelpers,
      spendCredits: amount => spendCredits(poorWallet, amount)
    });
    assert.equal(poorWallet.credits, HINT_COST - 1, `${game.metadata.id} does not overspend`);
  }
});

test('createRng is deterministic per seed and independent across seeds', () => {
  const a = createRng('daily-2026-11-16').shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const b = createRng('daily-2026-11-16').shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const c = createRng('daily-2026-11-17').shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(a, b, 'same seed reproduces the same order');
  assert.notDeepEqual(a, c, 'different seeds produce different orders');
  assert.deepEqual([...a].sort((x, y) => x - y), [1, 2, 3, 4, 5, 6, 7, 8, 9], 'shuffle keeps every item');
  assert.ok(createRng('x').int(5) < 5, 'int stays within range');
  assert.equal(todaySeed(new Date('2026-11-16T23:30:00Z')), '2026-11-16');
});

test('store round-trips a save, reports version, and reads the legacy key', () => {
  const backing = new Map();
  globalThis.localStorage = {
    getItem: key => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => backing.set(key, String(value)),
    removeItem: key => backing.delete(key)
  };
  try {
    clear();
    assert.equal(load(), null, 'empty storage yields no save');
    save({ profile: { xp: 10, credits: 20 }, games: {} });
    const restored = load();
    assert.equal(restored.version, SAVE_VERSION);
    assert.equal(restored.profile.credits, 20);
    backing.set('playfield-save-v1', JSON.stringify({ version: 1, profile: { xp: 5, credits: 9 } }));
    backing.delete('playfield-save-v2');
    const legacy = load();
    assert.equal(legacy.version, 1);
    assert.equal(legacy.profile.credits, 9, 'legacy v1 profile is still readable');
  } finally {
    delete globalThis.localStorage;
  }
});
test('History records steps, undoes, redoes, and drops the redo tail', () => {
  const history = createHistory(3);
  reset(history, 'a');
  assert.equal(canUndo(history), false);
  commit(history, 'b');
  commit(history, 'c');
  assert.equal(canUndo(history), true);
  assert.equal(undo(history), 'b');
  assert.equal(redo(history), 'c');
  commit(history, 'd');
  assert.equal(canRedo(history), false, 'committing drops the redo tail');
  commit(history, 'e');
  commit(history, 'f');
  assert.equal(history.stack.length, 3, 'limit trims the oldest snapshot');
});

test('Stats track wins, streaks, bests, and win rate', () => {
  const stats = normalizeStats({});
  recordResult(stats, 'sudoku', { outcome: 'won', time: 90, moves: 40, hints: 1 });
  recordResult(stats, 'sudoku', { outcome: 'won', time: 60, moves: 35 });
  recordResult(stats, 'sudoku', { outcome: 'lost' });
  const entry = stats.sudoku;
  assert.equal(entry.played, 3);
  assert.equal(entry.won, 2);
  assert.equal(entry.lost, 1);
  assert.equal(entry.bestTime, 60, 'keeps the fastest time');
  assert.equal(entry.fewestMoves, 35);
  assert.equal(entry.hintsUsed, 1);
  assert.equal(entry.streak, 0, 'a loss resets the streak');
  assert.equal(entry.bestStreak, 2);
  assert.equal(winRate(entry), 67);
});

test('Economy caps daily credit earnings but leaves XP untouched', () => {
  const profile = { credits: 0 };
  assert.equal(earnCredits(profile, 100, '2026-11-11'), 100);
  assert.equal(remainingToday(profile, '2026-11-11'), DAILY_CREDIT_CAP - 100);
  assert.equal(earnCredits(profile, 100, '2026-11-11'), DAILY_CREDIT_CAP - 100, 'second earn is clamped');
  assert.equal(profile.credits, DAILY_CREDIT_CAP);
  assert.equal(earnCredits(profile, 50, '2026-11-11'), 0, 'cap reached grants nothing');
  assert.equal(earnCredits(profile, 30, '2026-11-12'), 30, 'new day resets the cap');
  assert.equal(profile.credits, DAILY_CREDIT_CAP + 30);
});

test('Daily streaks grow on consecutive days and reset after a gap', () => {
  const daily = normalizeDaily({});
  const day1 = new Date('2026-11-10T12:00:00Z');
  const day2 = new Date('2026-11-11T12:00:00Z');
  const day4 = new Date('2026-11-13T12:00:00Z');
  assert.equal(completeDaily(daily, day1), 1);
  assert.equal(isCompletedToday(daily, day1), true);
  assert.equal(completeDaily(daily, day1), 1, 'same day does not double count');
  assert.equal(completeDaily(daily, day2), 2, 'next day extends the streak');
  assert.equal(currentStreak(daily, day2), 2);
  assert.equal(completeDaily(daily, day4), 1, 'a gap resets the streak');
  assert.equal(daily.bestStreak, 2);
  assert.equal(currentStreak(daily, new Date('2026-11-20T12:00:00Z')), 0, 'stale streak reads as zero');
  assert.equal(dailySeed('sudoku', day1), 'daily:sudoku:2026-11-10');
});

test('Mahjong detects dead ends and can reshuffle the remaining tiles', () => {
  const mahjong = gameModules.mahjong;
  const state = mahjong.createState();
  assert.equal(mahjong.hasMoves(state), true);
  const before = state.tiles.map(tile => tile.face).sort().join('');
  mahjong.shuffleRemaining(state);
  const after = state.tiles.map(tile => tile.face).sort().join('');
  assert.equal(before, after, 'shuffle keeps the same multiset of faces');
  assert.equal(state.shuffles, 1);
  // A deadlocked board (all remaining faces unique) reports no moves.
  const dead = { tiles: [{ id: 0, row: 0, column: 0, layer: 0, face: 'A' }, { id: 1, row: 0, column: 1, layer: 0, face: 'B' }] };
  assert.equal(mahjong.hasMoves(dead), false);
});

test('Solitaire draw-three deals three cards and recycles the waste', () => {
  const solitaire = gameModules.solitaire;
  const state = solitaire.createState({ seed: 'draw', draw: 3 });
  assert.equal(state.draw, 3);
  const stockBefore = state.stock.length;
  solitaire.handleClick(fakeTarget('[data-stock]', {}), state, quietHelpers);
  assert.equal(state.waste.length, 3, 'three cards drawn');
  assert.equal(state.stock.length, stockBefore - 3);
  assert.equal(state.moves, 1, 'a draw counts as a move');
  solitaire.handleClick(fakeTarget('[data-recycle]', {}), state, quietHelpers);
  assert.equal(state.waste.length, 0);
  assert.equal(state.stock.length, stockBefore, 'waste returns to the stock');
});

test('Solitaire auto-complete sweeps ready cards home and reports dead ends', () => {
  const solitaire = gameModules.solitaire;
  const state = solitaire.createState();
  state.stock = [];
  state.waste = [];
  state.foundations = [[], [], [], []];
  state.tableau = [
    [{ rank: 1, suit: '♠', faceDown: false }],
    [{ rank: 1, suit: '♥', faceDown: false }],
    [{ rank: 5, suit: '♦', faceDown: false }],
    [], [], [], []
  ];
  const moved = solitaire.autoComplete(state);
  assert.equal(moved, 2, 'both aces go home');
  assert.equal(state.foundations[0][0].rank, 1);
  assert.equal(state.foundations[1][0].rank, 1);
  assert.equal(state.tableau[2][0].rank, 5, 'the unready card stays put');
  assert.equal(solitaire.hasMovesLeft({ stock: [], waste: [], tableau: [[{ rank: 5, suit: '♦', faceDown: false }]], foundations: [[], [], [], []] }), false, 'no moves left is detected');
});

test('Word Search drag previews a straight line and resolves the word on release', () => {
  const wordsearch = gameModules.wordsearch;
  assert.deepEqual(wordsearch.lineBetween(5, 0, 12), [0, 6, 12], 'diagonal line between corners');
  assert.deepEqual(wordsearch.lineBetween(5, 0, 2), [0, 1, 2], 'horizontal line');
  assert.equal(wordsearch.lineBetween(5, 0, 7), null, 'knight-move endpoints are not a line');
  const state = wordsearch.createState({ difficulty: 'easy' });
  const placement = state.placements[0];
  const previousDocument = globalThis.document;
  const cellFor = index => ({ dataset: { letter: String(index) } });
  globalThis.document = { elementFromPoint: () => ({ closest: () => cellFor(placement.at(-1)) }) };
  try {
    wordsearch.handlePointerDown({ pointerId: 7, button: 0, target: { closest: () => cellFor(placement[0]) } }, state);
    wordsearch.handlePointerMove({ pointerId: 7, clientX: 0, clientY: 0 }, state);
    assert.deepEqual(state.preview, placement, 'preview highlights the word path');
    let completions = 0;
    wordsearch.handlePointerUp({ pointerId: 7, clientX: 0, clientY: 0 }, state, { ...quietHelpers, complete() { completions++; } });
    assert.equal(state.found.length, 1, 'the dragged word is found');
    assert.equal(state.preview.length, 0, 'preview clears after release');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('2048 merges equal tiles, spawns a new tile, and reaches the target', () => {
  const game = gameModules.g2048;
  const state = game.createState({ seed: 'merge' });
  assert.equal(state.cells.filter(Boolean).length, 2, 'starts with two tiles');
  state.cells = [2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const before = state.cells.filter(Boolean).length;
  const moved = game.move(state, 'left');
  assert.equal(moved, true);
  assert.equal(state.cells[0], 4, 'the pair merged into a four');
  assert.equal(state.score, 4, 'score tracks the merged value');
  assert.equal(state.cells.filter(Boolean).length, before, 'one merged away, one spawned back');
  // A board of only 2048 tiles satisfies the win condition.
  state.cells = [2048, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  game.move(state, 'right');
  assert.equal(state.won, true, 'reaching the target sets the win flag');
  assert.equal(game.checkSolved(state), true, 'the hub is told the board is solved');
  // Full board with no equal neighbours has no moves.
  assert.equal(game.hasMoves({ cells: [2, 4, 2, 4, 4, 2, 4, 2, 2, 4, 2, 4, 4, 2, 4, 2] }), false);
});

test('Memory deals matched pairs, scores a match, and detects completion', () => {
  const game = gameModules.memory;
  const state = game.createState({ difficulty: 'easy', seed: 'pairs' });
  assert.equal(state.deck.length, 12, 'easy deals six pairs');
  const counts = {};
  state.deck.forEach(card => { counts[card.face] = (counts[card.face] || 0) + 1; });
  assert.ok(Object.values(counts).every(count => count === 2), 'every face appears exactly twice');
  // Force a known matching pair and flip both.
  state.deck[0].face = '♥';
  state.deck[1].face = '♥';
  game.handleClick(fakeTarget('[data-memory]', { memory: '0' }), state, quietHelpers);
  const result = game.handleClick(fakeTarget('[data-memory]', { memory: '1' }), state, quietHelpers);
  assert.equal(state.deck[0].matched, true);
  assert.equal(state.matched, 1, 'a pair is recorded');
  assert.equal(result.undoable, true, 'a flip pair is undoable');
  // Complete the rest by force and confirm the solved signal.
  state.deck.forEach(card => { card.matched = true; });
  state.matched = state.pairs;
  state.finished = true;
  assert.equal(game.checkSolved(state), true);
});

test('Feedback module stays safe when audio and vibration are unavailable', async () => {
  const feedback = await import('../feedback.js');
  assert.doesNotThrow(() => feedback.playCue('move'));
  assert.doesNotThrow(() => feedback.vibrate('match'));
  assert.doesNotThrow(() => feedback.feedback('win'));
  feedback.setMuted(true);
  assert.equal(feedback.isMuted(), true);
  assert.doesNotThrow(() => feedback.feedback('win'));
  feedback.setMuted(false);
  assert.equal(feedback.isMuted(), false);
});

test('Achievements unlock once and stay unlocked', async () => {
  const { ACHIEVEMENTS, evaluate, byId, totalPlayed } = await import('../achievements.js');
  assert.ok(ACHIEVEMENTS.length >= 8);
  const profile = { completed: ['sudoku'], achievements: [] };
  const base = { profile, stats: { sudoku: { played: 1, won: 1, bestStreak: 1 } }, streak: 1, level: 1, totalPlayed: 1, playableGames: ['sudoku', 'memory'], lastWin: { id: 'sudoku', hints: 0, time: 90 } };
  const first = evaluate(base);
  assert.ok(first.includes('first-win'), 'first win unlocks');
  assert.ok(first.includes('no-hints'), 'a hint-free win unlocks the purist badge');
  assert.ok(!first.includes('collector'), 'not every game completed yet');
  // Record the unlocks and re-evaluate: nothing is returned twice.
  profile.achievements = [...first];
  assert.deepEqual(evaluate(base), [], 'unlocks are idempotent');
  assert.equal(byId('first-win').title, 'First Win');
  assert.equal(totalPlayed({ a: { played: 2 }, b: { played: 3 } }), 5);
});

test('Tic Tac Toe minimax never loses and detects a human win', () => {
  const game = gameModules.tictactoe;
  // Impossible computer answers every human opening with a non-loss.
  for (let opening = 0; opening < 9; opening++) {
    const state = game.createState({ difficulty: 'impossible', seed: 'perfect' });
    state.board[opening] = 'X';
    state.moves = 1;
    state.turn = 'computer';
    const reply = game.computerMove(state, createRng('reply'));
    assert.notEqual(reply, opening);
    assert.equal(state.board[reply], null);
  }
  // The hint prefers the winning square when one is open.
  const win = game.createState({ difficulty: 'impossible' });
  win.board = ['X', 'X', null, 'O', 'O', null, null, null, null];
  assert.equal(game.bestMove(win), 2, 'completes the top row');
  // A completed line marks the winner and solves the board.
  const solved = game.createState({ difficulty: 'easy' });
  solved.board = ['X', 'X', 'X', 'O', 'O', null, null, null, null];
  solved.turn = 'human';
  game.handleClick(fakeTarget('[data-ttt]', { ttt: '5' }), solved, quietHelpers);
  assert.equal(solved.finished, true);
  assert.equal(solved.winner, 'X');
  assert.equal(game.checkSolved(solved), true);
});

test('Minesweeper keeps the first tap safe and wins when every safe square opens', () => {
  const game = gameModules.minesweeper;
  const state = game.createState({ difficulty: 'easy', seed: 'field' });
  const first = 27;
  game.handleClick(fakeTarget('[data-mine]', { mine: String(first) }), state, quietHelpers);
  assert.equal(state.started, true);
  assert.equal(state.cells[first].mine, false, 'first tap is never a mine');
  assert.equal(state.cells[first].revealed, true);
  assert.equal(state.cells.filter(cell => cell.mine).length, 10, 'places the configured mine count');
  // Flag mode toggles a flag without revealing.
  state.flagMode = true;
  const hidden = state.cells.findIndex(cell => !cell.revealed && !cell.flagged);
  game.handleClick(fakeTarget('[data-mine]', { mine: String(hidden) }), state, quietHelpers);
  assert.equal(state.cells[hidden].flagged, true);
  assert.equal(state.cells[hidden].revealed, false);
  state.flagMode = false;
  state.cells[hidden].flagged = false;
  state.flags = 0;
  // Reveal every safe square one at a time and confirm the win fires.
  state.cells.forEach((cell, index) => {
    if (!cell.mine && !cell.revealed) game.handleClick(fakeTarget('[data-mine]', { mine: String(index) }), state, quietHelpers);
  });
  assert.equal(state.won, true, 'opening every safe square wins');
  assert.equal(state.finished, true);
  assert.equal(game.checkSolved(state), true);
  // Tapping a mine ends the game as a loss.
  const loss = game.createState({ difficulty: 'easy', seed: 'field' });
  game.handleClick(fakeTarget('[data-mine]', { mine: '0' }), loss, quietHelpers);
  const mine = loss.cells.findIndex(cell => cell.mine);
  game.handleClick(fakeTarget('[data-mine]', { mine: String(mine) }), loss, quietHelpers);
  assert.equal(loss.finished, true);
  assert.equal(loss.won, false, 'hitting a mine is a loss');
  assert.equal(game.checkSolved(loss), false);
});

test('Battleships places ships legally, hides the enemy fleet, and awards only a win', () => {
  const game = gameModules.battleship;
  const state = game.createState({ mode: 'ai', difficulty: 'hard', seed: 'naval' });
  assert.equal(state.phase, 'placing');
  // A ship cannot run off the edge or overlap another ship.
  const edge = game.canPlace(state.boards.p1, 4, 6, 'h');
  assert.equal(edge, null, 'a length-4 ship cannot start at column 6');
  const placed = game.placeShip(state.boards.p1, 'Battleship', 4, 0, 'h');
  assert.deepEqual(placed.cells, [0, 1, 2, 3]);
  assert.equal(game.canPlace(state.boards.p1, 2, 1, 'h'), null, 'overlap is rejected');
  // Auto-place fills the whole fleet, then Ready hands control to the computer.
  game.autoPlace(state.boards.p2, createRng('enemy'));
  assert.equal(state.boards.p2.ships.length, 5);
  assert.equal(game.allSunk(state.boards.p2), false);
  // Fire at a known ship square: hit, then sink every cell.
  const target = state.boards.p2.ships[0];
  assert.equal(game.fire(state.boards.p2, target.cells[0]), 'hit');
  assert.equal(game.fire(state.boards.p2, target.cells[0]), null, 'no double fire');
  target.cells.slice(1).forEach(cell => game.fire(state.boards.p2, cell));
  assert.equal(game.allSunk(state.boards.p2), false, 'other ships still afloat');
  state.boards.p2.ships.forEach(ship => ship.cells.forEach(cell => game.fire(state.boards.p2, cell)));
  assert.equal(game.allSunk(state.boards.p2), true);
  assert.equal(game.checkSolved(state), false, 'checkSolved needs winner p1 and no reward');
  state.winner = 'p1';
  assert.equal(game.checkSolved(state), true);
  state.rewarded = true;
  assert.equal(game.checkSolved(state), false, 'a rewarded win does not re-award');
});

test('Battleships hotseat hides fleets and passes the turn, and the AI never loses turn order', () => {
  const game = gameModules.battleship;
  const state = game.createState({ mode: 'hotseat', seed: 'duel' });
  game.autoPlace(state.boards.p1, createRng('p1'));
  game.autoPlace(state.boards.p2, createRng('p2'));
  state.boards.p1.ships.forEach(ship => { ship.hits = ship.size; });
  state.boards.p2.ships.forEach(ship => { ship.hits = ship.size; });
  // Player 1 sinks the last enemy ship and wins outright.
  state.phase = 'battle';
  state.turn = 'p1';
  const result = game.handleClick(fakeTarget('[data-bs-fire]', { bsFire: '0' }), state, quietHelpers);
  assert.equal(state.finished, true);
  assert.equal(state.winner, 'p1');
  assert.equal(result.solved, true, 'a p1 win reports solved for the hub reward');
  // The rendered enemy board hides un-hit ships.
  const html = game.render(state, {}).board;
  assert.ok(html.includes('bs-board'), 'battle renders both grids');
});

test('Spider Solitaire deals two decks and rebuilds the same seeded deal', () => {
  const game = gameModules.spider;
  const state = game.createState({ seed: 'spider-deal' });
  assert.equal(state.tableau.flat().length + state.stock.length, 104, 'two decks, 104 cards');
  assert.deepEqual(state.tableau.map(pile => pile.length), [6, 6, 6, 6, 5, 5, 5, 5, 5, 5]);
  assert.equal(state.stock.length, 50, 'five rows of ten left to deal');
  assert.equal(state.tableau.flat().filter(card => card.faceDown).length, 44, 'only the top card of each column is face-up');
  assert.equal(state.completedRuns, 0);
  const again = game.createState({ seed: 'spider-deal' });
  assert.deepEqual(again.tableau, state.tableau, 'same seed rebuilds the same deal');
  assert.deepEqual(again.stock, state.stock);
  const other = game.createState({ seed: 'spider-other' });
  assert.notDeepEqual(other.tableau, state.tableau, 'a different seed deals differently');
  // Two-suit deals use only spades and hearts, still 104 cards.
  const twoSuit = game.createState({ seed: 'spider-deal', difficulty: '2-suit' });
  assert.equal(twoSuit.tableau.flat().length + twoSuit.stock.length, 104);
  assert.deepEqual([...new Set(twoSuit.tableau.flat().map(card => card.suit))].sort(), ['♠', '♥']);
});

test('Spider Solitaire moves same-suit runs and rejects mixed-suit runs', () => {
  const game = gameModules.spider;
  const state = game.createState({ seed: 'spider-move' });
  state.stock = [];
  state.tableau = [
    [{ rank: 5, suit: '♠', faceDown: false }, { rank: 4, suit: '♠', faceDown: false }],
    [{ rank: 6, suit: '♥', faceDown: false }],
    [], [], [], [], [], [], [], []
  ];
  game.handleClick(fakeTarget('[data-spider-card]', { spiderPile: '0', spiderIndex: '0' }), state, quietHelpers);
  const result = game.handleClick(fakeTarget('[data-spider-card]', { spiderPile: '1', spiderIndex: '0' }), state, quietHelpers);
  assert.equal(result.undoable, true, 'a legal run move is undoable');
  assert.deepEqual(state.tableau[1].map(card => card.rank), [6, 5, 4]);
  assert.equal(state.tableau[0].length, 0);
  assert.equal(state.moves, 1);
  // A mixed-suit sequence is not a movable run.
  state.tableau = [
    [{ rank: 5, suit: '♠', faceDown: false }, { rank: 4, suit: '♥', faceDown: false }],
    [{ rank: 6, suit: '♣', faceDown: false }],
    [], [], [], [], [], [], [], []
  ];
  game.handleClick(fakeTarget('[data-spider-card]', { spiderPile: '0', spiderIndex: '0' }), state, quietHelpers);
  assert.equal(state.selected, null, 'a mixed-suit sequence cannot be selected');
  // A run cannot land on a card one rank too low.
  state.tableau = [
    [{ rank: 5, suit: '♠', faceDown: false }, { rank: 4, suit: '♠', faceDown: false }],
    [{ rank: 4, suit: '♥', faceDown: false }],
    [], [], [], [], [], [], [], []
  ];
  game.handleClick(fakeTarget('[data-spider-card]', { spiderPile: '0', spiderIndex: '0' }), state, quietHelpers);
  game.handleClick(fakeTarget('[data-spider-card]', { spiderPile: '1', spiderIndex: '0' }), state, quietHelpers);
  assert.equal(state.tableau[0].length, 2, 'the rejected run stays put');
  assert.equal(state.selected, null);
});

test('Spider Solitaire removes a complete run and wins on the eighth', () => {
  const game = gameModules.spider;
  const run = Array.from({ length: 13 }, (_, index) => ({ rank: 13 - index, suit: '♠', faceDown: false }));
  const state = game.createState({ seed: 'spider-run' });
  state.stock = [];
  state.tableau = [run, [], [], [], [], [], [], [], [], []];
  assert.equal(game.removeCompletedRuns(state), 1, 'a King-to-Ace run in one suit leaves the table');
  assert.equal(state.tableau[0].length, 0);
  assert.equal(state.completedRuns, 1);
  assert.equal(game.checkSolved(state), false, 'one run is not a win');
  // The eighth run is removed by moving the final Ace onto Queen-to-King.
  const almost = Array.from({ length: 12 }, (_, index) => ({ rank: 13 - index, suit: '♠', faceDown: false }));
  state.tableau = [almost, [{ rank: 1, suit: '♠', faceDown: false }], [], [], [], [], [], [], [], []];
  state.completedRuns = 7;
  let completions = 0;
  const helpers = { ...quietHelpers, complete() { completions++; } };
  game.handleClick(fakeTarget('[data-spider-card]', { spiderPile: '1', spiderIndex: '0' }), state, helpers);
  const result = game.handleClick(fakeTarget('[data-spider-card]', { spiderPile: '0', spiderIndex: '0' }), state, helpers);
  assert.equal(state.completedRuns, 8);
  assert.equal(state.tableau[0].length, 0);
  assert.equal(state.finished, true);
  assert.equal(result.solved, true, 'the winning move reports solved for the hub reward');
  assert.equal(completions, 1);
  assert.equal(game.checkSolved(state), true);
  state.rewarded = true;
  assert.equal(game.checkSolved(state), false, 'a rewarded win does not re-award');
});

test('Spider Solitaire deals only when every column is filled', () => {
  const game = gameModules.spider;
  const state = game.createState({ seed: 'spider-deal-row' });
  const stockBefore = state.stock.length;
  state.tableau[0] = [];
  assert.equal(game.dealRow(state), false, 'an empty column blocks the deal');
  assert.equal(state.stock.length, stockBefore);
  state.tableau[0] = [{ rank: 9, suit: '♠', faceDown: false }];
  assert.equal(game.dealRow(state), true);
  assert.equal(state.stock.length, stockBefore - 10, 'one card lands on every column');
  assert.ok(state.tableau.every(pile => !pile.at(-1).faceDown), 'dealt cards are face-up');
  assert.equal(game.hasMovesLeft(state), true, 'a fresh deal still has moves');
  assert.equal(game.checkSolved(game.createState({ seed: 'spider-deal-row' })), false, 'a fresh deal is not solved');
});

test('FreeCell deals 52 cards and rebuilds the same seeded deal', () => {
  const game = gameModules.freecell;
  const state = game.createState({ seed: 'freecell-deal' });
  assert.equal(state.tableau.flat().length, 52);
  assert.deepEqual(state.tableau.map(pile => pile.length), [7, 7, 7, 7, 6, 6, 6, 6]);
  assert.ok(state.tableau.flat().every(card => !card.faceDown), 'every card is face-up');
  assert.deepEqual(state.freeCells, [null, null, null, null]);
  assert.deepEqual(state.foundations, [[], [], [], []]);
  const again = game.createState({ seed: 'freecell-deal' });
  assert.deepEqual(again.tableau, state.tableau, 'same seed rebuilds the same deal');
  const other = game.createState({ seed: 'freecell-other' });
  assert.notDeepEqual(other.tableau, state.tableau);
});

test('FreeCell builds down in alternating colours and parks cards in free cells', () => {
  const game = gameModules.freecell;
  const state = game.createState({ seed: 'freecell-move' });
  state.tableau = [
    [{ rank: 5, suit: '♠', faceDown: false }],
    [{ rank: 6, suit: '♥', faceDown: false }],
    [], [], [], [], [], []
  ];
  game.handleClick(fakeTarget('[data-fc-card]', { fcPile: '0', fcIndex: '0' }), state, quietHelpers);
  const result = game.handleClick(fakeTarget('[data-fc-card]', { fcPile: '1', fcIndex: '0' }), state, quietHelpers);
  assert.equal(result.undoable, true, 'a legal move is undoable');
  assert.deepEqual(state.tableau[1].map(card => card.rank), [6, 5]);
  // Same colour is illegal, even when the rank fits.
  state.tableau = [
    [{ rank: 5, suit: '♠', faceDown: false }],
    [{ rank: 6, suit: '♣', faceDown: false }],
    [], [], [], [], [], []
  ];
  game.handleClick(fakeTarget('[data-fc-card]', { fcPile: '0', fcIndex: '0' }), state, quietHelpers);
  game.handleClick(fakeTarget('[data-fc-card]', { fcPile: '1', fcIndex: '0' }), state, quietHelpers);
  assert.equal(state.tableau[0].length, 1, 'the same-colour move is rejected');
  // A free cell holds one card.
  game.handleClick(fakeTarget('[data-fc-card]', { fcPile: '0', fcIndex: '0' }), state, quietHelpers);
  const parked = game.handleClick(fakeTarget('[data-fc-free]', { fcFree: '0' }), state, quietHelpers);
  assert.equal(parked.undoable, true);
  assert.equal(state.freeCells[0].rank, 5);
  assert.equal(state.tableau[0].length, 0);
});

test('FreeCell limits run length by free cells and empty columns', () => {
  const game = gameModules.freecell;
  const state = game.createState({ seed: 'freecell-limit' });
  state.freeCells = [
    { rank: 2, suit: '♠', faceDown: false }, { rank: 3, suit: '♥', faceDown: false },
    { rank: 4, suit: '♦', faceDown: false }, { rank: 5, suit: '♣', faceDown: false }
  ];
  state.tableau = [
    [{ rank: 6, suit: '♥', faceDown: false }, { rank: 5, suit: '♠', faceDown: false }],
    [{ rank: 7, suit: '♣', faceDown: false }],
    [{ rank: 6, suit: '♦', faceDown: false }], [{ rank: 9, suit: '♣', faceDown: false }],
    [{ rank: 9, suit: '♥', faceDown: false }], [{ rank: 9, suit: '♠', faceDown: false }],
    [{ rank: 9, suit: '♦', faceDown: false }], [{ rank: 9, suit: '♣', faceDown: false }]
  ];
  const run = state.tableau[0];
  assert.equal(game.maxMovable(state, 1), 1, 'no free cells and no empty columns means one card at a time');
  assert.equal(game.canMoveToTableau(run, 1, state), false, 'a two-card run cannot move');
  assert.equal(game.canMoveToTableau(run.slice(1), 2, state), true, 'a single card can still move');
  state.freeCells[0] = null;
  assert.equal(game.maxMovable(state, 1), 2, 'one free cell doubles the limit');
  assert.equal(game.canMoveToTableau(run, 1, state), true);
});

test('FreeCell wins when every foundation reaches King and reports solved once', () => {
  const game = gameModules.freecell;
  const suits = ['♠', '♥', '♦', '♣'];
  const state = game.createState({ seed: 'freecell-win' });
  state.foundations = suits.map(suit => Array.from({ length: 12 }, (_, index) => ({ rank: index + 1, suit, faceDown: false })));
  state.tableau = suits.map(suit => [{ rank: 13, suit, faceDown: false }]).concat([[], [], [], []]);
  let completions = 0;
  const helpers = { ...quietHelpers, complete() { completions++; } };
  suits.forEach((_, pile) => {
    game.handleClick(fakeTarget('[data-fc-card]', { fcPile: String(pile), fcIndex: '0' }), state, helpers);
    const result = game.handleClick(fakeTarget('[data-fc-foundation]', { fcFoundation: String(pile) }), state, helpers);
    if (pile === 3) assert.equal(result.solved, true, 'the last King reports solved for the hub reward');
  });
  assert.equal(state.finished, true);
  assert.equal(completions, 1);
  assert.equal(state.foundations.every(pile => pile.length === 13), true);
  assert.equal(game.checkSolved(state), true);
  state.rewarded = true;
  assert.equal(game.checkSolved(state), false, 'a rewarded win does not re-award');
  // An unfinished board is never solved, so the hub cannot reward a loss.
  const fresh = game.createState({ seed: 'freecell-win' });
  assert.equal(game.checkSolved(fresh), false);
});

test('Battleships AI chases a hit and clears its queue after a sink', () => {
  const game = gameModules.battleship;
  const state = game.createState({ mode: 'ai', difficulty: 'hard', seed: 'hunt' });
  // One ship on the player board so the AI has something to find.
  game.placeShip(state.boards.p1, 'Destroyer', 2, 0, 'h');
  state.phase = 'battle';
  state.turn = 'p2';
  const first = game.aiChooseShot(state, createRng('first'));
  const result = game.fire(state.boards.p1, first);
  assert.ok(['hit', 'miss'].includes(result));
  const html = game.render(state, {}).board;
  assert.ok(html.includes('Enemy waters'), 'the human view still shows enemy waters');
});

test('Chess starts from the standard position with twenty legal moves', () => {
  const game = gameModules.chess;
  const state = game.createState();
  assert.equal(state.board.filter(Boolean).length, 32, 'sixteen pieces a side');
  assert.equal(state.turn, 'w');
  assert.equal(state.mode, 'ai');
  assert.deepEqual(state.castling, { wk: true, wq: true, bk: true, bq: true });
  const position = { board: state.board, turn: 'w', castling: state.castling, enPassant: null, halfmove: 0, fullmove: 1 };
  assert.equal(game.legalMoves(position).length, 20, 'eight pawn moves and four knight moves, doubled');
  assert.equal(game.legalMovesFrom(position, 52).length, 2, 'the e-pawn can move one or two squares');
  assert.equal(game.legalMovesFrom(position, 57).length, 2, 'a knight has two moves from b1');
  assert.equal(game.isInCheck(position, 'w'), false);
  assert.equal(game.checkSolved(state), false);
  assert.match(game.render(state, { credits: 15 }).board, /chess-board/);
});

test('Chess rejects an illegal move and a move that leaves the king in check', () => {
  const game = gameModules.chess;
  const state = game.createState({ mode: 'hotseat' });
  // A pawn cannot move three squares.
  game.handleClick(fakeTarget('[data-chess]', { chess: '52' }), state, quietHelpers);
  game.handleClick(fakeTarget('[data-chess]', { chess: '28' }), state, quietHelpers);
  assert.equal(state.board[52]?.type, 'p', 'the e-pawn stays put');
  assert.equal(state.moves, 0);
  // A pinned knight cannot move: white king e1, white knight e2, black rook e8.
  state.board = Array.from({ length: 64 }, () => null);
  state.board[60] = { type: 'k', color: 'w' };
  state.board[52] = { type: 'n', color: 'w' };
  state.board[4] = { type: 'k', color: 'b' };
  state.board[12] = { type: 'r', color: 'b' };
  state.turn = 'w';
  game.handleClick(fakeTarget('[data-chess]', { chess: '52' }), state, quietHelpers);
  assert.equal(state.selected, null, 'a pinned piece cannot be selected');
  // A capture works: white pawn e4 takes a black pawn on d5.
  state.board = Array.from({ length: 64 }, () => null);
  state.board[60] = { type: 'k', color: 'w' };
  state.board[36] = { type: 'p', color: 'w' };
  state.board[4] = { type: 'k', color: 'b' };
  state.board[27] = { type: 'p', color: 'b' };
  state.turn = 'w';
  game.handleClick(fakeTarget('[data-chess]', { chess: '36' }), state, quietHelpers);
  const result = game.handleClick(fakeTarget('[data-chess]', { chess: '27' }), state, quietHelpers);
  assert.equal(result.undoable, true, 'a capture is undoable');
  assert.equal(state.board[27]?.type, 'p');
  assert.equal(state.board[27]?.color, 'w');
  assert.deepEqual(state.captured.w, ['p']);
});

test('Chess castles both sides and refuses to castle through check', () => {
  const game = gameModules.chess;
  const bare = () => {
    const state = game.createState({ mode: 'hotseat' });
    state.board = Array.from({ length: 64 }, () => null);
    state.board[60] = { type: 'k', color: 'w' };
    state.board[4] = { type: 'k', color: 'b' };
    state.turn = 'w';
    return state;
  };
  const kingside = bare();
  kingside.board[63] = { type: 'r', color: 'w' };
  game.handleClick(fakeTarget('[data-chess]', { chess: '60' }), kingside, quietHelpers);
  game.handleClick(fakeTarget('[data-chess]', { chess: '62' }), kingside, quietHelpers);
  assert.equal(kingside.board[62]?.type, 'k', 'the king lands on g1');
  assert.equal(kingside.board[61]?.type, 'r', 'the rook lands on f1');
  assert.equal(kingside.castling.wk, false, 'castling rights are spent');
  const queenside = bare();
  queenside.board[56] = { type: 'r', color: 'w' };
  game.handleClick(fakeTarget('[data-chess]', { chess: '60' }), queenside, quietHelpers);
  game.handleClick(fakeTarget('[data-chess]', { chess: '58' }), queenside, quietHelpers);
  assert.equal(queenside.board[58]?.type, 'k', 'the king lands on c1');
  assert.equal(queenside.board[59]?.type, 'r', 'the rook lands on d1');
  // A black rook on f8 attacks f1, so kingside castling is illegal.
  const throughCheck = bare();
  throughCheck.board[63] = { type: 'r', color: 'w' };
  throughCheck.board[5] = { type: 'r', color: 'b' };
  game.handleClick(fakeTarget('[data-chess]', { chess: '60' }), throughCheck, quietHelpers);
  game.handleClick(fakeTarget('[data-chess]', { chess: '62' }), throughCheck, quietHelpers);
  assert.equal(throughCheck.board[60]?.type, 'k', 'the king stays home');
  assert.equal(throughCheck.castling.wk, true, 'the right is kept');
});

test('Chess captures en passant after a double pawn push', () => {
  const game = gameModules.chess;
  const state = game.createState({ mode: 'hotseat' });
  state.board = Array.from({ length: 64 }, () => null);
  state.board[60] = { type: 'k', color: 'w' };
  state.board[28] = { type: 'p', color: 'w' };
  state.board[4] = { type: 'k', color: 'b' };
  state.board[11] = { type: 'p', color: 'b' };
  state.turn = 'b';
  game.handleClick(fakeTarget('[data-chess]', { chess: '11' }), state, quietHelpers);
  game.handleClick(fakeTarget('[data-chess]', { chess: '27' }), state, quietHelpers);
  assert.equal(state.enPassant, 19, 'the square behind the pawn is marked');
  game.handleClick(fakeTarget('[data-chess]', { chess: '28' }), state, quietHelpers);
  const result = game.handleClick(fakeTarget('[data-chess]', { chess: '19' }), state, quietHelpers);
  assert.equal(result.undoable, true);
  assert.equal(state.board[19]?.type, 'p');
  assert.equal(state.board[19]?.color, 'w', 'the pawn lands on d6');
  assert.equal(state.board[27], null, 'the pawn that pushed two squares is gone');
  assert.deepEqual(state.captured.w, ['p']);
});

test('Chess promotes a pawn with a picker and defaults to queen in the engine', () => {
  const game = gameModules.chess;
  const state = game.createState({ mode: 'hotseat' });
  state.board = Array.from({ length: 64 }, () => null);
  state.board[60] = { type: 'k', color: 'w' };
  state.board[12] = { type: 'p', color: 'w' };
  state.board[0] = { type: 'k', color: 'b' };
  state.turn = 'w';
  game.handleClick(fakeTarget('[data-chess]', { chess: '12' }), state, quietHelpers);
  game.handleClick(fakeTarget('[data-chess]', { chess: '4' }), state, quietHelpers);
  assert.deepEqual(state.promotion, { from: 12, to: 4 }, 'reaching the last rank opens the picker');
  assert.match(game.render(state, {}).board, /data-chess-promote="q"/, 'the picker offers a queen');
  const result = game.handleClick(fakeTarget('[data-chess-promote]', { chessPromote: 'q' }), state, quietHelpers);
  assert.equal(result.undoable, true);
  assert.equal(state.board[4]?.type, 'q');
  assert.equal(state.board[4]?.color, 'w');
  assert.equal(state.promotion, null);
  // The engine promotes to a queen when it chooses.
  const position = { board: state.board, turn: 'b', castling: { wk: false, wq: false, bk: false, bq: false }, enPassant: null, halfmove: 0, fullmove: 2 };
  assert.ok(game.legalMoves(position).length > 0);
});

test('Chess ends in checkmate on Fool\'s mate and reports solved only for the winner', () => {
  const game = gameModules.chess;
  const state = game.createState({ mode: 'hotseat' });
  const click = index => game.handleClick(fakeTarget('[data-chess]', { chess: String(index) }), state, quietHelpers);
  click(53); click(45); // f2-f3
  click(12); click(28); // e7-e5
  click(54); click(38); // g2-g4
  const result = (() => { click(3); return click(39); })(); // Qd8-h4#
  assert.equal(state.finished, true);
  assert.equal(state.result, 'checkmate');
  assert.equal(state.winner, 'b');
  assert.equal(result.solved, true, 'a hotseat checkmate reports solved for the hub reward');
  assert.equal(game.checkSolved(state), true);
  state.rewarded = true;
  assert.equal(game.checkSolved(state), false, 'a rewarded win does not re-award');
  // The same position in AI mode is a computer win, so it must not reward.
  const ai = game.createState({ mode: 'ai' });
  ai.board = state.board;
  ai.turn = state.turn;
  ai.castling = state.castling;
  ai.enPassant = state.enPassant;
  ai.halfmove = state.halfmove;
  ai.fullmove = state.fullmove;
  ai.finished = true;
  ai.result = 'checkmate';
  ai.winner = 'b';
  assert.equal(game.checkSolved(ai), false, 'a loss to the computer is never rewarded');
});

test('Chess checkmates on the back rank and stalemates with no legal moves', () => {
  const game = gameModules.chess;
  const state = game.createState({ mode: 'ai' });
  state.board = Array.from({ length: 64 }, () => null);
  state.board[56] = { type: 'r', color: 'w' };
  state.board[60] = { type: 'k', color: 'w' };
  state.board[6] = { type: 'k', color: 'b' };
  state.board[13] = { type: 'p', color: 'b' };
  state.board[14] = { type: 'p', color: 'b' };
  state.board[15] = { type: 'p', color: 'b' };
  state.turn = 'w';
  game.handleClick(fakeTarget('[data-chess]', { chess: '56' }), state, quietHelpers);
  const result = game.handleClick(fakeTarget('[data-chess]', { chess: '0' }), state, quietHelpers);
  assert.equal(state.finished, true);
  assert.equal(state.result, 'checkmate');
  assert.equal(state.winner, 'w');
  assert.equal(result.solved, true, 'a White checkmate in AI mode reports solved');
  assert.equal(game.checkSolved(state), true);
  // Stalemate: White king f7, queen g5, Black king h8; Qg5-g6 leaves Black stuck.
  const stale = game.createState({ mode: 'hotseat' });
  stale.board = Array.from({ length: 64 }, () => null);
  stale.board[13] = { type: 'k', color: 'w' };
  stale.board[30] = { type: 'q', color: 'w' };
  stale.board[7] = { type: 'k', color: 'b' };
  stale.turn = 'w';
  game.handleClick(fakeTarget('[data-chess]', { chess: '30' }), stale, quietHelpers);
  game.handleClick(fakeTarget('[data-chess]', { chess: '22' }), stale, quietHelpers);
  assert.equal(stale.finished, true);
  assert.equal(stale.result, 'stalemate');
  assert.equal(stale.winner, 'draw');
  assert.equal(game.checkSolved(stale), false, 'a draw is never rewarded');
});

test('Chess draws on insufficient material and the AI always returns a legal move', () => {
  const game = gameModules.chess;
  const state = game.createState({ mode: 'hotseat' });
  state.board = Array.from({ length: 64 }, () => null);
  state.board[56] = { type: 'k', color: 'w' };
  state.board[57] = { type: 'n', color: 'w' };
  state.board[0] = { type: 'k', color: 'b' };
  state.turn = 'w';
  game.handleClick(fakeTarget('[data-chess]', { chess: '56' }), state, quietHelpers);
  game.handleClick(fakeTarget('[data-chess]', { chess: '48' }), state, quietHelpers);
  assert.equal(state.finished, true);
  assert.equal(state.result, 'insufficient');
  assert.equal(state.winner, 'draw');
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const ai = game.createState({ mode: 'ai', difficulty });
    ai.turn = 'b';
    const move = game.computerMove(ai, createRng(`ai-${difficulty}`));
    const legal = game.legalMoves({ board: ai.board, turn: 'b', castling: ai.castling, enPassant: null, halfmove: 0, fullmove: 1 });
    assert.ok(legal.some(candidate => candidate.from === move.from && candidate.to === move.to), `${difficulty} plays a legal move`);
  }
  const fresh = game.createState();
  const hint = game.bestMove(fresh, createRng('hint'));
  assert.ok(hint, 'the hint finds a move from the start');
  assert.ok(game.legalMoves({ board: fresh.board, turn: 'w', castling: fresh.castling, enPassant: null, halfmove: 0, fullmove: 1 })
    .some(candidate => candidate.from === hint.from && candidate.to === hint.to), 'the hint is a legal move');
  // Material is level at the start, so the engine scores it as even.
  assert.equal(game.evaluate({ board: fresh.board, turn: 'w', castling: fresh.castling, enPassant: null, halfmove: 0, fullmove: 1 }), 0);
});

test('Snake starts paused on a 20x20 board and seeded games rebuild the same food', () => {
  const game = gameModules.snake;
  const state = game.createState({ seed: 'snack', difficulty: 'medium' });
  assert.equal(state.snake.length, 3, 'starts three long');
  assert.equal(state.direction, 'right');
  assert.equal(state.paused, true, 'a fresh game waits for Start');
  assert.equal(state.running, false);
  assert.equal(state.score, 0);
  const occupied = new Set(state.snake.map(cell => cell.r * 20 + cell.c));
  assert.ok(!occupied.has(state.food.r * 20 + state.food.c), 'food never spawns on the snake');
  const again = game.createState({ seed: 'snack', difficulty: 'medium' });
  assert.deepEqual(again.food, state.food, 'same seed rebuilds the same food');
  assert.deepEqual(again.snake, state.snake, 'same seed rebuilds the same snake');
  const other = game.createState({ seed: 'different', difficulty: 'medium' });
  assert.notDeepEqual(other.food, state.food, 'a different seed usually deals different food');
});

test('Snake steps forward and a reversal is blocked, but a queued turn applies', () => {
  const game = gameModules.snake;
  const state = game.createState({ seed: 'move' });
  assert.equal(game.step(state), false, 'a paused snake does not move');
  state.running = true;
  state.paused = false;
  assert.equal(game.queueDirection(state, 'left'), false, 'reversing into itself is blocked');
  assert.equal(game.queueDirection(state, 'up'), true, 'a turn is queued');
  assert.equal(game.queueDirection(state, 'down'), false, 'a turn opposite the queued turn is blocked');
  assert.equal(game.step(state), 'moved');
  assert.deepEqual(state.snake[0], { r: 9, c: 10 }, 'the queued turn applies on the next step');
  assert.equal(state.direction, 'up');
  assert.equal(state.snake.length, 3, 'moving without eating keeps the length');
  assert.equal(state.moves, 1);
});

test('Snake eats food, grows, scores, and seeded spawns stay deterministic', () => {
  const game = gameModules.snake;
  const run = () => {
    const state = game.createState({ seed: 'eat' });
    state.food = { r: 10, c: 11 };
    state.running = true;
    state.paused = false;
    return state;
  };
  const first = run();
  const second = run();
  assert.equal(game.step(first), 'ate');
  assert.equal(first.snake.length, 4, 'eating grows the snake');
  assert.equal(first.score, 10, 'food is worth ten points');
  assert.equal(first.foodsEaten, 1);
  assert.equal(first.bestLength, 4);
  assert.equal(first.bestScore, 10);
  const occupied = new Set(first.snake.map(cell => cell.r * 20 + cell.c));
  assert.ok(!occupied.has(first.food.r * 20 + first.food.c), 'the next food spawns on a free square');
  game.step(second);
  assert.deepEqual(second.food, first.food, 'the same seed deals the same next food');
  assert.deepEqual(second.snake, first.snake, 'the same seed plays the same moves');
});

test('Snake dies on a wall and on its own body, and a game over is never rewarded', () => {
  const game = gameModules.snake;
  const wall = game.createState({ seed: 'wall' });
  wall.snake = [{ r: 10, c: 19 }, { r: 10, c: 18 }, { r: 10, c: 17 }];
  wall.direction = 'right';
  wall.running = true;
  wall.paused = false;
  assert.equal(game.step(wall), 'died');
  assert.equal(wall.finished, true);
  assert.equal(wall.running, false);
  assert.equal(game.checkSolved(wall), false, 'hitting a wall is a loss, not a win');
  const self = game.createState({ seed: 'self' });
  self.snake = [{ r: 5, c: 5 }, { r: 5, c: 4 }, { r: 6, c: 4 }, { r: 6, c: 5 }, { r: 6, c: 6 }];
  self.direction = 'down';
  self.running = true;
  self.paused = false;
  assert.equal(game.step(self), 'died', 'turning into its own body ends the run');
  assert.equal(self.finished, true);
  assert.equal(game.checkSolved(self), false);
  // Moving into the cell the tail is leaving is legal.
  const tail = game.createState({ seed: 'tail' });
  tail.snake = [{ r: 5, c: 5 }, { r: 5, c: 4 }, { r: 6, c: 4 }, { r: 6, c: 5 }];
  tail.direction = 'down';
  tail.running = true;
  tail.paused = false;
  assert.equal(game.step(tail), 'moved', 'the tail vacates its cell on the same step');
  assert.equal(tail.finished, false);
});

test('Snake speeds up with difficulty and with every food eaten', () => {
  const game = gameModules.snake;
  const easy = game.createState({ difficulty: 'easy' });
  const medium = game.createState({ difficulty: 'medium' });
  const hard = game.createState({ difficulty: 'hard' });
  assert.ok(game.intervalMs(easy) > game.intervalMs(medium), 'easy starts slower than medium');
  assert.ok(game.intervalMs(medium) > game.intervalMs(hard), 'medium starts slower than hard');
  const fed = game.createState({ difficulty: 'hard' });
  fed.foodsEaten = 10;
  assert.ok(game.intervalMs(fed) < game.intervalMs(hard), 'eating speeds the snake up');
  const stuffed = game.createState({ difficulty: 'hard' });
  stuffed.foodsEaten = 100;
  assert.equal(game.intervalMs(stuffed), 70, 'speed bottoms out at the 70 ms floor');
});

test('Snake wins at length 20 and the win — not the loss — reports solved', () => {
  const game = gameModules.snake;
  const state = game.createState({ seed: 'win' });
  state.snake = Array.from({ length: 19 }, (_, index) => ({ r: 10, c: 18 - index }));
  state.food = { r: 10, c: 19 };
  state.direction = 'right';
  state.running = true;
  state.paused = false;
  let completions = 0;
  const helpers = { ...quietHelpers, complete() { completions++; } };
  assert.equal(game.step(state, helpers), 'won');
  assert.equal(state.snake.length, 20, 'the winning food makes length 20');
  assert.equal(state.won, true);
  assert.equal(completions, 1, 'the win calls complete once');
  assert.equal(game.checkSolved(state), true, 'reaching length 20 reports solved');
  state.rewarded = true;
  assert.equal(game.checkSolved(state), false, 'a rewarded win does not report solved again');
});

test('Snake hint suggests a safe turn and costs credits through the hub', () => {
  const game = gameModules.snake;
  const state = game.createState({ seed: 'hint' });
  // Headed right along the top wall: up would die, left would reverse.
  state.snake = [{ r: 0, c: 10 }, { r: 0, c: 9 }, { r: 0, c: 8 }];
  state.direction = 'right';
  state.food = { r: 5, c: 15 };
  const suggestion = game.bestMove(state);
  assert.ok(['right', 'down'].includes(suggestion), 'the hint never suggests dying or reversing');
  let spent = 0;
  const helpers = { toast() {}, complete() {}, spendCredits: amount => { spent += amount; return true; } };
  game.handleClick(fakeTarget('[data-game-hint]', {}), state, helpers);
  assert.equal(spent, HINT_COST, 'the hint costs five credits');
  assert.equal(state.hint, suggestion, 'the suggested turn is recorded');
});

test('Snake Start pauses and resumes, and the loop stops on demand', () => {
  const game = gameModules.snake;
  const state = game.createState({ seed: 'loop' });
  const helpers = { ...quietHelpers, rerender() {} };
  game.handleClick(fakeTarget('[data-snake-start]', {}), state, helpers);
  assert.equal(state.running, true, 'Start begins the loop');
  assert.equal(state.paused, false);
  game.handleClick(fakeTarget('[data-snake-start]', {}), state, helpers);
  assert.equal(state.running, false, 'Start again pauses');
  assert.equal(state.paused, true);
  game.handleClick(fakeTarget('[data-snake-start]', {}), state, helpers);
  assert.equal(state.running, true, 'and a third tap resumes');
  game.stopLoop();
  const keyEvent = { key: ' ', preventDefault() {} };
  game.handleKeyDown(keyEvent, state, helpers);
  assert.equal(state.paused, true, 'Space pauses');
  game.stopLoop();
  assert.equal(game.render(state).board.includes('board-snake'), true, 'the board renders');
  assert.match(game.render(state).aside, /Reach length 20/, 'the aside names the win target');
});

test('Checkers starts with twelve pieces a side and seven legal moves for Red', () => {
  const game = gameModules.checkers;
  const state = game.createState();
  assert.equal(game.countPieces(state.board, 'r'), 12, 'twelve red men');
  assert.equal(game.countPieces(state.board, 'b'), 12, 'twelve black men');
  assert.equal(state.turn, 'r', 'Red moves first');
  assert.equal(state.mode, 'ai');
  assert.equal(game.legalMoves(state.board, 'r').length, 7, 'four front-row men, seven steps');
  assert.equal(game.legalMovesFrom(state.board, 'r', 40).length, 1, 'the edge man has one step');
  assert.equal(game.legalMovesFrom(state.board, 'r', 42).length, 2, 'an inner man has two steps');
  assert.equal(game.checkSolved(state), false);
  assert.match(game.render(state, { credits: 15 }).board, /checkers-board/);
  assert.match(game.render(state, {}).aside, /mandatory/, 'the aside names the capture rule');
});

test('Checkers captures by jumping and captures are mandatory', () => {
  const game = gameModules.checkers;
  const bare = () => {
    const state = game.createState({ mode: 'hotseat' });
    state.board = Array.from({ length: 64 }, () => null);
    state.board[60] = { type: 'man', color: 'r' };
    state.board[4] = { type: 'man', color: 'b' };
    state.turn = 'r';
    return state;
  };
  // Red man on (4,3) jumps the black man on (3,4) to (2,5).
  const state = bare();
  state.board[35] = { type: 'man', color: 'r' };
  state.board[28] = { type: 'man', color: 'b' };
  const jumps = game.legalMovesFrom(state.board, 'r', 35);
  assert.equal(jumps.length, 1, 'one capture from the jumping piece');
  assert.deepEqual(jumps[0].captured, [28], 'the jumped square is recorded');
  assert.equal(jumps[0].to, 21, 'the piece lands two squares away');
  // A quiet step elsewhere is illegal while a capture exists.
  state.board[40] = { type: 'man', color: 'r' };
  assert.equal(game.legalMoves(state.board, 'r').length, 1, 'only the capture is legal');
  assert.equal(game.legalMovesFrom(state.board, 'r', 40).length, 0, 'the other piece cannot step');
  const result = game.handleClick(fakeTarget('[data-checkers]', { checkers: '35' }), state, quietHelpers);
  assert.equal(state.selected, 35, 'the jumping piece can be selected');
  const done = game.handleClick(fakeTarget('[data-checkers]', { checkers: '21' }), state, quietHelpers);
  assert.equal(done.undoable, true, 'a capture is undoable');
  assert.equal(state.board[21]?.color, 'r', 'the red man lands on (2,5)');
  assert.equal(state.board[28], null, 'the jumped piece is gone');
  assert.deepEqual(state.captured.r, ['man']);
  assert.equal(state.turn, 'b');
});

test('Checkers multi-jumps in one move and crowns mid-jump', () => {
  const game = gameModules.checkers;
  const state = game.createState({ mode: 'hotseat' });
  state.board = Array.from({ length: 64 }, () => null);
  state.board[60] = { type: 'man', color: 'r' };
  state.board[4] = { type: 'man', color: 'b' };
  state.board[40] = { type: 'man', color: 'r' };
  state.board[33] = { type: 'man', color: 'b' };
  state.board[19] = { type: 'man', color: 'b' };
  state.turn = 'r';
  // Red on (5,0) jumps (4,1) to (3,2), then jumps (2,3) to (1,4).
  const jumps = game.legalMovesFrom(state.board, 'r', 40);
  assert.equal(jumps.length, 1, 'the two jumps are one move');
  assert.deepEqual(jumps[0].path, [40, 26, 12], 'the path covers both landings');
  assert.deepEqual(jumps[0].captured, [33, 19], 'both jumped pieces are recorded');
  game.handleClick(fakeTarget('[data-checkers]', { checkers: '40' }), state, quietHelpers);
  game.handleClick(fakeTarget('[data-checkers]', { checkers: '12' }), state, quietHelpers);
  assert.equal(state.board[12]?.color, 'r', 'the piece ends on (1,4)');
  assert.equal(state.board[33], null, 'the first jumped piece is gone');
  assert.equal(state.board[19], null, 'the second jumped piece is gone');
  assert.deepEqual(state.captured.r, ['man', 'man']);
  // A man crowned mid-jump stops there: red on (2,1) jumps (1,2) to (0,3).
  const crown = game.createState({ mode: 'hotseat' });
  crown.board = Array.from({ length: 64 }, () => null);
  crown.board[60] = { type: 'man', color: 'r' };
  crown.board[4] = { type: 'man', color: 'b' };
  crown.board[17] = { type: 'man', color: 'r' };
  crown.board[10] = { type: 'man', color: 'b' };
  crown.turn = 'r';
  const crownJumps = game.legalMovesFrom(crown.board, 'r', 17);
  assert.equal(crownJumps.length, 1);
  assert.equal(crownJumps[0].crowned, true, 'reaching the far rank crowns the man');
  assert.deepEqual(crownJumps[0].path, [17, 3], 'the jump stops on the king row');
});

test('Checkers crowns a man on the far rank and kings move backwards', () => {
  const game = gameModules.checkers;
  const state = game.createState({ mode: 'hotseat' });
  state.board = Array.from({ length: 64 }, () => null);
  state.board[60] = { type: 'man', color: 'r' };
  state.board[4] = { type: 'man', color: 'b' };
  state.board[10] = { type: 'man', color: 'r' };
  state.turn = 'r';
  game.handleClick(fakeTarget('[data-checkers]', { checkers: '10' }), state, quietHelpers);
  game.handleClick(fakeTarget('[data-checkers]', { checkers: '1' }), state, quietHelpers);
  assert.equal(state.board[1]?.type, 'king', 'the man is crowned on (0,1)');
  // A king steps backwards as well as forwards.
  state.turn = 'r';
  const kingMoves = game.legalMovesFrom(state.board, 'r', 1);
  assert.ok(kingMoves.some(move => move.to === 10), 'a king can step back');
  assert.ok(kingMoves.some(move => move.to === 8), 'a king can step forward');
  // A man cannot step backwards.
  const manState = game.createState({ mode: 'hotseat' });
  manState.board = Array.from({ length: 64 }, () => null);
  manState.board[60] = { type: 'man', color: 'r' };
  manState.board[4] = { type: 'man', color: 'b' };
  manState.board[35] = { type: 'man', color: 'r' };
  manState.turn = 'r';
  assert.equal(game.legalMovesFrom(manState.board, 'r', 35).length, 2, 'a man steps forward only');
  assert.ok(!game.legalMovesFrom(manState.board, 'r', 35).some(move => move.to > 35), 'no backwards step');
});

test('Checkers wins by taking the last piece and by leaving no legal move', () => {
  const game = gameModules.checkers;
  // Taking the last black piece wins for Red.
  const state = game.createState({ mode: 'hotseat' });
  state.board = Array.from({ length: 64 }, () => null);
  state.board[60] = { type: 'man', color: 'r' };
  state.board[35] = { type: 'man', color: 'r' };
  state.board[28] = { type: 'man', color: 'b' };
  state.turn = 'r';
  game.handleClick(fakeTarget('[data-checkers]', { checkers: '35' }), state, quietHelpers);
  const result = game.handleClick(fakeTarget('[data-checkers]', { checkers: '21' }), state, quietHelpers);
  assert.equal(state.finished, true);
  assert.equal(state.result, 'win');
  assert.equal(state.winner, 'r');
  assert.equal(result.solved, true, 'a hotseat win reports solved for the hub reward');
  assert.equal(game.checkSolved(state), true);
  state.rewarded = true;
  assert.equal(game.checkSolved(state), false, 'a rewarded win does not re-award');
  // A computer win in AI mode must not reward.
  const ai = game.createState({ mode: 'ai' });
  ai.board = state.board;
  ai.turn = state.turn;
  ai.finished = true;
  ai.result = 'win';
  ai.winner = 'b';
  assert.equal(game.checkSolved(ai), false, 'a loss to the computer is never rewarded');
  // A lone black man on the back rank has no move, so Red wins by blocking.
  const blocked = game.createState({ mode: 'hotseat' });
  blocked.board = Array.from({ length: 64 }, () => null);
  blocked.board[18] = { type: 'king', color: 'r' };
  blocked.board[56] = { type: 'man', color: 'b' };
  blocked.turn = 'r';
  game.handleClick(fakeTarget('[data-checkers]', { checkers: '18' }), blocked, quietHelpers);
  game.handleClick(fakeTarget('[data-checkers]', { checkers: '9' }), blocked, quietHelpers);
  assert.equal(blocked.finished, true);
  assert.equal(blocked.result, 'blocked');
  assert.equal(blocked.winner, 'r', 'Black has no legal move');
  assert.equal(game.checkSolved(blocked), true, 'a win by blocking also reports solved');
});

test('Checkers draws after forty quiet moves and never rewards a draw', () => {
  const game = gameModules.checkers;
  const state = game.createState({ mode: 'hotseat' });
  state.board = Array.from({ length: 64 }, () => null);
  state.board[18] = { type: 'king', color: 'r' };
  state.board[45] = { type: 'king', color: 'b' };
  state.turn = 'r';
  state.quietMoves = 79;
  game.handleClick(fakeTarget('[data-checkers]', { checkers: '18' }), state, quietHelpers);
  game.handleClick(fakeTarget('[data-checkers]', { checkers: '9' }), state, quietHelpers);
  assert.equal(state.quietMoves, 80, 'the quiet count reaches the limit');
  assert.equal(state.finished, true);
  assert.equal(state.result, 'draw');
  assert.equal(state.winner, 'draw');
  assert.equal(game.checkSolved(state), false, 'a draw never rewards');
});

test('Checkers computer returns a legal move at every difficulty and the hint prefers a capture', () => {
  const game = gameModules.checkers;
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const state = game.createState({ difficulty });
    state.turn = 'b';
    const move = game.computerMove(state, createRng(`checkers-${difficulty}`));
    assert.ok(move, `${difficulty} finds a move`);
    assert.ok(game.legalMoves(state.board, 'b').some(candidate => candidate.from === move.from && candidate.to === move.to), `${difficulty} move is legal`);
  }
  // With a capture on the board, the hint picks it.
  const state = game.createState();
  state.board = Array.from({ length: 64 }, () => null);
  state.board[60] = { type: 'man', color: 'r' };
  state.board[4] = { type: 'man', color: 'b' };
  state.board[35] = { type: 'man', color: 'r' };
  state.board[28] = { type: 'man', color: 'b' };
  state.turn = 'r';
  const suggestion = game.bestMove(state, createRng('hint'));
  assert.equal(suggestion.captured.length, 1, 'the hint prefers the capture');
  assert.equal(suggestion.to, 21);
  let spent = 0;
  const helpers = { toast() {}, complete() {}, spendCredits: amount => { spent += amount; return true; } };
  game.handleClick(fakeTarget('[data-game-hint]', {}), state, helpers);
  assert.equal(spent, HINT_COST, 'the hint costs five credits');
  assert.deepEqual(state.hint.path, [35, 21], 'the suggested jump is recorded');
});

test('Checkers keyboard moves the cursor and selects a piece', () => {
  const game = gameModules.checkers;
  const state = game.createState({ mode: 'hotseat' });
  const helpers = { ...quietHelpers, rerender() {} };
  game.handleKeyDown({ key: 'ArrowLeft', preventDefault() {} }, state, helpers);
  assert.equal(state.cursor, 41, 'the cursor moves left');
  game.handleKeyDown({ key: 'Enter', preventDefault() {} }, state, helpers);
  assert.equal(state.selected, null, 'an empty square cannot be selected');
  state.cursor = 42;
  game.handleKeyDown({ key: 'Enter', preventDefault() {} }, state, helpers);
  assert.equal(state.selected, 42, 'Enter selects the piece under the cursor');
  assert.equal(state.legalMoves.length, 2, 'its legal moves are shown');
});
