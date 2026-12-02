/*
 * CUSTOMIZE CHECKERS HERE
 * - Change DIFFICULTIES to tune the computer opponent. 'easy' moves at
 *   random, 'medium' takes the best immediate material swing, and 'hard'
 *   searches two plies with alpha-beta pruning.
 * - Change MODES to add a mode; the human is always Red and moves first
 *   in 'ai' mode, and 'hotseat' passes the device between two people.
 * Standard 8x8 English draughts: 12 pieces a side on the dark squares,
 * men move diagonally forward one square, captures jump an adjacent enemy
 * piece to the empty square beyond, captures are mandatory, a jump must
 * continue while the same piece can capture again, and a man reaching the
 * far rank is crowned king. The board is a 64-square array, index 0 is a8
 * and index 63 is h1; Red moves first, up the board (toward row 0).
 */
import { createRng } from '../rng.js';
import { HINT_COST, hintButton } from './hints.js';

export const GLYPHS = { man: '●', king: '♛' };
export const PIECE_NAMES = { man: 'man', king: 'king' };
export const VALUES = { man: 100, king: 300 };
export const MATE_SCORE = 100000;
export const SEARCH_DEPTH = 2;
/* A draw after 40 full moves (80 half-moves) without a capture or a
   crowning, matching the spirit of chess's fifty-move rule. */
export const QUIET_DRAW_LIMIT = 80;

export const DIFFICULTIES = {
  easy: { label: 'Easy' },
  medium: { label: 'Medium' },
  hard: { label: 'Hard' }
};

export const MODES = {
  ai: { label: 'Vs computer' },
  hotseat: { label: 'Two players' }
};

export const metadata = {
  id: 'checkers',
  title: 'Checkers',
  kind: 'puzzles',
  subtitle: 'Jump them all',
  art: 'tiles',
  description: 'Classic English draughts. Captures are mandatory, jumps keep going, and reaching the far rank crowns a king.'
};

const FILES = 'abcdefgh';
const DIAGONALS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

export function rowOf(index) { return Math.floor(index / 8); }
export function colOf(index) { return index % 8; }
export function onBoard(row, col) { return row >= 0 && row < 8 && col >= 0 && col < 8; }
export function squareName(index) { return `${FILES[colOf(index)]}${8 - rowOf(index)}`; }
export function opponent(color) { return color === 'r' ? 'b' : 'r'; }
export function isDark(index) { return (rowOf(index) + colOf(index)) % 2 === 1; }
/* Men move forward: Red climbs toward row 0, Black descends toward row 7. */
export function forwardDir(color) { return color === 'r' ? -1 : 1; }
export function kingRow(color) { return color === 'r' ? 0 : 7; }

export function initialBoard() {
  const board = Array.from({ length: 64 }, () => null);
  for (let index = 0; index < 64; index++) {
    if (!isDark(index)) continue;
    const row = rowOf(index);
    if (row < 3) board[index] = { type: 'man', color: 'b' };
    else if (row > 4) board[index] = { type: 'man', color: 'r' };
  }
  return board;
}

export function createState({ mode = 'ai', difficulty = 'medium' } = {}) {
  return {
    mode: MODES[mode] ? mode : 'ai',
    difficulty: DIFFICULTIES[difficulty] ? difficulty : 'medium',
    board: initialBoard(),
    turn: 'r',
    selected: null,
    legalMoves: [],
    hint: null,
    cursor: 42,
    captured: { r: [], b: [] },
    lastMove: null,
    winner: null,
    result: null,
    moves: 0,
    quietMoves: 0,
    hintsUsed: 0,
    finished: false,
    rewarded: false
  };
}

/* Directions a piece may step in: men forward only, kings any diagonal. */
function stepDirs(piece) {
  if (piece.type === 'king') return DIAGONALS;
  const dir = forwardDir(piece.color);
  return [[dir, -1], [dir, 1]];
}

/* All maximal jump sequences starting from `index` on `board`, found by
   depth-first search. A sequence ends only when the piece cannot capture
   again from its landing square — a man crowned mid-jump stops there, as
   English rules crown it and end the turn. Each move carries the full
   path and every captured square, so a multi-jump is one atomic move. */
function jumpSequences(board, index) {
  const piece = board[index];
  if (!piece) return [];
  const sequences = [];
  const walk = (currentBoard, current, captured, path) => {
    const currentPiece = currentBoard[current];
    let extended = false;
    for (const [dr, dc] of stepDirs(currentPiece)) {
      const midRow = rowOf(current) + dr;
      const midCol = colOf(current) + dc;
      const landRow = rowOf(current) + dr * 2;
      const landCol = colOf(current) + dc * 2;
      if (!onBoard(midRow, midCol) || !onBoard(landRow, landCol)) continue;
      const mid = midRow * 8 + midCol;
      const land = landRow * 8 + landCol;
      const jumped = currentBoard[mid];
      if (!jumped || jumped.color === currentPiece.color || currentBoard[land]) continue;
      extended = true;
      const nextBoard = currentBoard.map(p => (p ? { ...p } : null));
      nextBoard[land] = nextBoard[current];
      nextBoard[current] = null;
      nextBoard[mid] = null;
      const crowned = currentPiece.type === 'man' && landRow === kingRow(currentPiece.color);
      if (crowned) {
        sequences.push({ from: index, to: land, piece: 'man', captured: [...captured, mid], path: [...path, land], crowned: true });
      } else {
        walk(nextBoard, land, [...captured, mid], [...path, land]);
      }
    }
    if (!extended && captured.length) {
      sequences.push({ from: index, to: current, piece: piece.type, captured, path });
    }
  };
  walk(board, index, [], [index]);
  return sequences;
}

function stepMoves(board, index) {
  const piece = board[index];
  if (!piece) return [];
  const moves = [];
  for (const [dr, dc] of stepDirs(piece)) {
    const r = rowOf(index) + dr;
    const c = colOf(index) + dc;
    if (!onBoard(r, c)) continue;
    const to = r * 8 + c;
    if (board[to]) continue;
    moves.push({ from: index, to, piece: piece.type, captured: [], path: [index, to], crowned: piece.type === 'man' && r === kingRow(piece.color) });
  }
  return moves;
}

/* All legal moves for `turn` on `board`. Captures are mandatory: when any
   capture exists, quiet steps are not legal. */
export function legalMoves(board, turn) {
  const captures = [];
  const steps = [];
  board.forEach((piece, index) => {
    if (!piece || piece.color !== turn) return;
    captures.push(...jumpSequences(board, index));
    if (!captures.length) steps.push(...stepMoves(board, index));
  });
  // The loop above only collected steps while no capture had been seen yet;
  // a capture found on a later piece must not leave earlier steps legal.
  if (captures.length) return captures;
  const allSteps = [];
  board.forEach((piece, index) => {
    if (!piece || piece.color !== turn) return;
    allSteps.push(...stepMoves(board, index));
  });
  return allSteps;
}

export function legalMovesFrom(board, turn, index) {
  const piece = board[index];
  if (!piece || piece.color !== turn) return [];
  const captures = jumpSequences(board, index);
  if (captures.length) return captures;
  // A quiet step from this piece is only legal when nobody can capture.
  if (legalMoves(board, turn).some(move => move.captured.length)) return [];
  return stepMoves(board, index);
}

export function countPieces(board, color) {
  return board.filter(piece => piece?.color === color).length;
}

export function hasAnyMove(board, turn) {
  return legalMoves(board, turn).length > 0;
}

/* A new board after `move`, with captured pieces removed and a man crowned
   on reaching the far rank. */
export function applyMove(board, move) {
  const next = board.map(piece => (piece ? { ...piece } : null));
  const piece = next[move.from];
  for (const captured of move.captured) next[captured] = null;
  next[move.to] = { type: move.crowned ? 'king' : piece.type, color: piece.color };
  next[move.from] = null;
  return next;
}

export function evaluate(board) {
  let score = 0;
  board.forEach((piece, index) => {
    if (!piece) return;
    // Men are worth a little more as they advance toward crowning.
    const advance = piece.type === 'man'
      ? (piece.color === 'r' ? 7 - rowOf(index) : rowOf(index)) * 5
      : 0;
    const value = VALUES[piece.type] + advance;
    score += piece.color === 'r' ? value : -value;
  });
  return score;
}

function orderMoves(board, moves) {
  return [...moves].sort((a, b) => b.captured.length - a.captured.length);
}

/* Negamax with alpha-beta pruning, from Red's point of view. A side with
   no legal moves has lost, so it scores as a mate against it. */
function negamax(board, turn, depth, alpha, beta, color) {
  const moves = legalMoves(board, turn);
  if (moves.length === 0) return -MATE_SCORE + (SEARCH_DEPTH - depth);
  if (depth === 0) return color * evaluate(board);
  let best = -Infinity;
  for (const move of orderMoves(board, moves)) {
    const score = -negamax(applyMove(board, move), opponent(turn), depth - 1, -beta, -alpha, -color);
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

export function bestMove(state, rng = createRng()) {
  const moves = legalMoves(state.board, state.turn);
  if (!moves.length) return null;
  const color = state.turn === 'r' ? 1 : -1;
  let bestScore = -Infinity;
  let best = [];
  for (const move of moves) {
    const score = -negamax(applyMove(state.board, move), opponent(state.turn), SEARCH_DEPTH - 1, -Infinity, Infinity, -color);
    if (score > bestScore) { bestScore = score; best = [move]; }
    else if (score === bestScore) best.push(move);
  }
  return rng.pick(best);
}

export function computerMove(state, rng = createRng()) {
  const moves = legalMoves(state.board, state.turn);
  if (!moves.length) return null;
  if (state.difficulty === 'easy') return rng.pick(moves);
  if (state.difficulty === 'medium') {
    const color = state.turn === 'r' ? 1 : -1;
    let bestScore = -Infinity;
    let best = [];
    for (const move of moves) {
      const score = color * evaluate(applyMove(state.board, move));
      if (score > bestScore) { bestScore = score; best = [move]; }
      else if (score === bestScore) best.push(move);
    }
    return rng.pick(best);
  }
  return bestMove(state, rng);
}

/* Apply `move` to the game state, tracking captures, the last move, the
   quiet-move count for the draw rule, and the end of the game. Returns the
   move that was applied. */
export function applyMoveToState(state, move) {
  const capturedPieces = move.captured.map(index => state.board[index]).filter(Boolean);
  state.board = applyMove(state.board, move);
  for (const piece of capturedPieces) state.captured[state.turn].push(piece.type);
  state.lastMove = { from: move.from, to: move.to, path: move.path };
  state.quietMoves = move.captured.length || move.crowned ? 0 : state.quietMoves + 1;
  state.turn = opponent(state.turn);
  state.moves += 1;
  state.selected = null;
  state.legalMoves = [];
  state.hint = null;
  updateEndStatus(state);
  return move;
}

function updateEndStatus(state) {
  if (state.finished) return;
  const red = countPieces(state.board, 'r');
  const black = countPieces(state.board, 'b');
  if (red === 0) {
    state.finished = true;
    state.winner = 'b';
    state.result = 'win';
    return;
  }
  if (black === 0) {
    state.finished = true;
    state.winner = 'r';
    state.result = 'win';
    return;
  }
  if (!hasAnyMove(state.board, state.turn)) {
    state.finished = true;
    state.winner = opponent(state.turn);
    state.result = 'blocked';
    return;
  }
  if (state.quietMoves >= QUIET_DRAW_LIMIT) {
    state.finished = true;
    state.winner = 'draw';
    state.result = 'draw';
  }
}

function humanTurn(state) {
  return !state.finished && (state.mode === 'hotseat' || state.turn === 'r');
}

function moveDescription(move) {
  return move.path.map(squareName).join(' → ');
}

function scheduleComputer(state, helpers) {
  if (state.mode !== 'ai' || state.turn !== 'b' || state.finished) return;
  // Let the human's move paint first, then answer on a short delay; the
  // turn is already Black's, so a double tap cannot play twice.
  setTimeout(() => playComputer(state, helpers), 350);
}

function playComputer(state, helpers) {
  if (state.mode !== 'ai' || state.turn !== 'b' || state.finished) return;
  const move = computerMove(state, createRng());
  if (!move) return;
  applyMoveToState(state, move);
  helpers?.rerender?.();
}

function finishMove(state, move, helpers) {
  applyMoveToState(state, move);
  const solved = checkSolved(state);
  if (!state.finished) scheduleComputer(state, helpers);
  return { changed: true, undoable: true, solved };
}

function selectOrMove(state, index, helpers) {
  const piece = state.board[index];
  if (state.selected !== null) {
    if (index === state.selected) {
      state.selected = null;
      state.legalMoves = [];
      return { changed: true };
    }
    const move = state.legalMoves.find(candidate => candidate.to === index);
    if (move) return finishMove(state, move, helpers);
    if (piece && piece.color === state.turn) {
      const moves = legalMovesFrom(state.board, state.turn, index);
      if (!moves.length) return true;
      state.selected = index;
      state.legalMoves = moves;
      return { changed: true };
    }
    state.selected = null;
    state.legalMoves = [];
    return { changed: true };
  }
  if (piece && piece.color === state.turn) {
    const moves = legalMovesFrom(state.board, state.turn, index);
    if (!moves.length) return true;
    state.selected = index;
    state.legalMoves = moves;
    return { changed: true };
  }
  return true;
}

export function render(state, { credits = 0 } = {}) {
  const hintSquares = state.hint ? state.hint.path : [];
  const cells = state.board.map((piece, index) => {
    const classes = ['checkers-square', isDark(index) ? 'is-dark' : 'is-light'];
    if (state.selected === index) classes.push('is-selected');
    if (state.legalMoves.some(move => move.to === index)) classes.push('is-move');
    if (state.lastMove && state.lastMove.path.includes(index)) classes.push('is-last');
    if (hintSquares.includes(index)) classes.push('is-hinted');
    if (state.cursor === index) classes.push('is-cursor');
    if (piece) classes.push(piece.color === 'r' ? 'is-red' : 'is-black');
    const label = piece
      ? `${squareName(index)}, ${piece.color === 'r' ? 'Red' : 'Black'} ${PIECE_NAMES[piece.type]}`
      : `${squareName(index)}, empty`;
    const disabled = state.finished || !humanTurn(state) ? 'disabled' : '';
    return `<button class="${classes.join(' ')}" data-checkers="${index}" aria-label="${label}" ${disabled}>${piece ? `<span class="checkers-piece">${GLYPHS[piece.type]}</span>` : ''}</button>`;
  }).join('');
  const modeSelect = `<label class="difficulty-control"><span>Mode</span><select data-checkers-mode aria-label="Checkers mode">${Object.entries(MODES).map(([id, item]) => `<option value="${id}" ${state.mode === id ? 'selected' : ''}>${item.label}</option>`).join('')}</select></label>`;
  const difficultySelect = state.mode === 'ai'
    ? `<label class="difficulty-control"><span>Opponent</span><select data-checkers-difficulty aria-label="Opponent difficulty">${Object.entries(DIFFICULTIES).map(([id, item]) => `<option value="${id}" ${state.difficulty === id ? 'selected' : ''}>${item.label}</option>`).join('')}</select></label>`
    : '';
  const banner = state.result === 'win'
    ? `<p class="game-banner is-win">${state.winner === 'r' ? 'Red' : 'Black'} wins — the other side has no pieces left.</p>`
    : state.result === 'blocked'
      ? `<p class="game-banner is-win">${state.winner === 'r' ? 'Red' : 'Black'} wins — ${state.winner === 'r' ? 'Black' : 'Red'} has no legal move.</p>`
      : state.result === 'draw'
        ? '<p class="game-banner is-stuck">Draw — forty moves without a capture or a crowning.</p>'
        : '';
  const status = state.finished
    ? 'Game over'
    : state.mode === 'hotseat'
      ? `${state.turn === 'r' ? 'Red' : 'Black'} to move`
      : state.turn === 'r'
        ? 'Your move'
        : 'Computer thinking';
  const capturedLine = ['r', 'b'].map(color => {
    const taken = state.captured[color].map(type => GLYPHS[type]).join(' ');
    return `<span>${color === 'r' ? 'Red took' : 'Black took'}: ${taken || '—'}</span>`;
  }).join(' ');
  return {
    board: `<div class="checkers-board" role="group" aria-label="Checkers board">${cells}</div>`,
    aside: `${banner}<p class="aside-label">CHECKERS · ${state.mode === 'hotseat' ? 'TWO PLAYERS' : DIFFICULTIES[state.difficulty].label.toUpperCase()} · ${state.moves} MOVES</p><h2 class="aside-title">${status}</h2><p class="aside-copy">Tap a piece to see its legal moves, then tap a highlighted square. Captures are mandatory and a jump keeps going while the same piece can capture again. ${state.mode === 'ai' ? 'You are Red and always move first.' : 'Red moves first; pass the device between players.'}</p><p class="checkers-captured">${capturedLine}</p>${modeSelect}${difficultySelect}${hintButton('Suggest a move', { credits, finished: state.finished })}<div class="reward-line"><span>Win the game</span><strong>+25 credits<br>+50 XP</strong></div>`
  };
}

export function handleClick(target, state, helpers) {
  if (target.closest('[data-game-hint]')) {
    if (state.finished) { helpers.toast('This game is over.'); return true; }
    if (!humanTurn(state)) { helpers.toast('Wait for the computer.'); return true; }
    if (typeof helpers.spendCredits === 'function' && !helpers.spendCredits(HINT_COST)) return true;
    const move = bestMove(state);
    if (!move) { helpers.toast('No moves left.'); return true; }
    state.hint = { from: move.from, to: move.to, path: move.path };
    helpers.toast(`Try ${moveDescription(move)}.`);
    return { changed: true };
  }
  const cell = target.closest('[data-checkers]');
  if (!cell) return false;
  if (state.finished || !humanTurn(state)) return true;
  return selectOrMove(state, Number(cell.dataset.checkers), helpers);
}

export function handleKeyDown(event, state, helpers) {
  if (state.finished) return false;
  const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  const delta = arrows[event.key];
  if (delta) {
    event.preventDefault();
    const row = Math.min(7, Math.max(0, rowOf(state.cursor) + delta[0]));
    const col = Math.min(7, Math.max(0, colOf(state.cursor) + delta[1]));
    state.cursor = row * 8 + col;
    return { changed: true };
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (!humanTurn(state)) return true;
    return selectOrMove(state, state.cursor, helpers);
  }
  return false;
}

export function checkSolved(state) {
  const won = state.result === 'win' || state.result === 'blocked';
  const humanWon = state.mode === 'hotseat' || state.winner === 'r';
  return Boolean(won && humanWon && !state.rewarded);
}

export default {
  metadata, createState, render, handleClick, handleKeyDown, checkSolved,
  legalMoves, legalMovesFrom, applyMove, countPieces, hasAnyMove, evaluate, computerMove, bestMove
};
