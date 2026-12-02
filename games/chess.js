/*
 * CUSTOMIZE CHESS HERE
 * - Change DIFFICULTIES to tune the computer opponent. 'easy' moves at
 *   random, 'medium' takes the best immediate material swing, and 'hard'
 *   searches two plies with alpha-beta pruning.
 * - Change MODES to add a mode; the human is always White and moves first
 *   in 'ai' mode, and 'hotseat' passes the device between two people.
 * Full legal chess: castling, en passant, promotion (queen by default, with
 * a picker), check, checkmate, stalemate, and draws by insufficient
 * material, the fifty-move rule, and threefold repetition. The board is a
 * 64-square array, index 0 is a8 and index 63 is h1; White moves first.
 */
import { createRng } from '../rng.js';
import { HINT_COST, hintButton } from './hints.js';

export const GLYPHS = {
  w: { k: '♔', q: '♕', r: '♖', b: '♗', n: '♘', p: '♙' },
  b: { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
};
export const PIECE_NAMES = { k: 'King', q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight', p: 'Pawn' };
export const VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
export const MATE_SCORE = 100000;
export const SEARCH_DEPTH = 2;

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
  id: 'chess',
  title: 'Chess',
  kind: 'puzzles',
  subtitle: 'Checkmate the king',
  art: 'tiles',
  description: 'Play full chess against the computer or a friend. Castle, capture en passant, promote pawns, and checkmate the king.'
};

const FILES = 'abcdefgh';
const KNIGHT_OFFSETS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_OFFSETS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const QUEEN_DIRS = [...ROOK_DIRS, ...BISHOP_DIRS];

/* Small piece-square tables (White's view, row 0 is rank 8). Black mirrors
   them vertically. They only nudge the material score, so the engine stays
   fast enough for a phone. */
const PAWN_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
  5, 5, 10, 25, 25, 10, 5, 5,
  0, 0, 0, 20, 20, 0, 0, 0,
  5, -5, -10, 0, 0, -10, -5, 5,
  5, 10, 10, -20, -20, 10, 10, 5,
  0, 0, 0, 0, 0, 0, 0, 0
];
const KNIGHT_PST = [
  -50, -40, -30, -30, -30, -30, -40, -50,
  -40, -20, 0, 0, 0, 0, -20, -40,
  -30, 0, 10, 15, 15, 10, 0, -30,
  -30, 5, 15, 20, 20, 15, 5, -30,
  -30, 0, 15, 20, 20, 15, 0, -30,
  -30, 5, 10, 15, 15, 10, 5, -30,
  -40, -20, 0, 5, 5, 0, -20, -40,
  -50, -40, -30, -30, -30, -30, -40, -50
];

export function rowOf(index) { return Math.floor(index / 8); }
export function colOf(index) { return index % 8; }
export function onBoard(row, col) { return row >= 0 && row < 8 && col >= 0 && col < 8; }
export function squareName(index) { return `${FILES[colOf(index)]}${8 - rowOf(index)}`; }
export function opponent(color) { return color === 'w' ? 'b' : 'w'; }

export function initialBoard() {
  const back = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'];
  const board = Array.from({ length: 64 }, () => null);
  back.forEach((type, col) => {
    board[col] = { type, color: 'b' };
    board[8 + col] = { type: 'p', color: 'b' };
    board[48 + col] = { type: 'p', color: 'w' };
    board[56 + col] = { type, color: 'w' };
  });
  return board;
}

export function initialPosition() {
  return {
    board: initialBoard(),
    turn: 'w',
    castling: { wk: true, wq: true, bk: true, bq: true },
    enPassant: null,
    halfmove: 0,
    fullmove: 1
  };
}

export function createState({ mode = 'ai', difficulty = 'medium' } = {}) {
  const position = initialPosition();
  return {
    mode: MODES[mode] ? mode : 'ai',
    difficulty: DIFFICULTIES[difficulty] ? difficulty : 'medium',
    board: position.board,
    turn: position.turn,
    castling: position.castling,
    enPassant: position.enPassant,
    halfmove: position.halfmove,
    fullmove: position.fullmove,
    positionKeys: [positionKey(position)],
    selected: null,
    legalMoves: [],
    hint: null,
    promotion: null,
    cursor: 52,
    captured: { w: [], b: [] },
    lastMove: null,
    winner: null,
    result: null,
    moves: 0,
    hintsUsed: 0,
    finished: false,
    rewarded: false
  };
}

export function positionOf(state) {
  return {
    board: state.board,
    turn: state.turn,
    castling: state.castling,
    enPassant: state.enPassant,
    halfmove: state.halfmove,
    fullmove: state.fullmove
  };
}

export function positionKey(position) {
  const pieces = position.board.map(piece => (piece ? `${piece.color}${piece.type}` : '--')).join('');
  const castle = `${position.castling.wk ? 'K' : ''}${position.castling.wq ? 'Q' : ''}${position.castling.bk ? 'k' : ''}${position.castling.bq ? 'q' : ''}` || '-';
  return `${pieces} ${position.turn} ${castle} ${position.enPassant ?? '-'}`;
}

/* Is `square` attacked by `byColor`? Pawn, knight, king and sliding pieces
   are checked directly; no move generation is needed. */
export function isSquareAttacked(position, square, byColor) {
  const row = rowOf(square);
  const col = colOf(square);
  const board = position.board;
  // Pawns attack diagonally forward; the attacker sits one row behind.
  const pawnRow = byColor === 'w' ? row + 1 : row - 1;
  for (const dc of [-1, 1]) {
    const c = col + dc;
    if (onBoard(pawnRow, c)) {
      const piece = board[pawnRow * 8 + c];
      if (piece?.type === 'p' && piece.color === byColor) return true;
    }
  }
  for (const [dr, dc] of KNIGHT_OFFSETS) {
    const r = row + dr;
    const c = col + dc;
    if (onBoard(r, c)) {
      const piece = board[r * 8 + c];
      if (piece?.type === 'n' && piece.color === byColor) return true;
    }
  }
  for (const [dr, dc] of KING_OFFSETS) {
    const r = row + dr;
    const c = col + dc;
    if (onBoard(r, c)) {
      const piece = board[r * 8 + c];
      if (piece?.type === 'k' && piece.color === byColor) return true;
    }
  }
  for (const [dr, dc, types] of [
    ...ROOK_DIRS.map(([dr, dc]) => [dr, dc, ['r', 'q']]),
    ...BISHOP_DIRS.map(([dr, dc]) => [dr, dc, ['b', 'q']])
  ]) {
    let r = row + dr;
    let c = col + dc;
    while (onBoard(r, c)) {
      const piece = board[r * 8 + c];
      if (piece) {
        if (piece.color === byColor && types.includes(piece.type)) return true;
        break;
      }
      r += dr;
      c += dc;
    }
  }
  return false;
}

export function kingSquare(position, color) {
  return position.board.findIndex(piece => piece?.type === 'k' && piece.color === color);
}

export function isInCheck(position, color) {
  const king = kingSquare(position, color);
  return king >= 0 && isSquareAttacked(position, king, opponent(color));
}

function slidingMoves(position, index, dirs) {
  const piece = position.board[index];
  const moves = [];
  for (const [dr, dc] of dirs) {
    let r = rowOf(index) + dr;
    let c = colOf(index) + dc;
    while (onBoard(r, c)) {
      const to = r * 8 + c;
      const target = position.board[to];
      if (!target) {
        moves.push({ from: index, to, piece: piece.type });
      } else {
        if (target.color !== piece.color) moves.push({ from: index, to, piece: piece.type, captured: target.type });
        break;
      }
      r += dr;
      c += dc;
    }
  }
  return moves;
}

/* Pseudo-legal moves for the piece on `index`: no king-safety filter yet.
   Promotion moves are generated for all four pieces; the search only
   considers the queen promotion. */
function pseudoMoves(position, index) {
  const piece = position.board[index];
  if (!piece) return [];
  const row = rowOf(index);
  const col = colOf(index);
  const moves = [];
  const push = (to, extra = {}) => {
    const target = position.board[to];
    if (!target) moves.push({ from: index, to, piece: piece.type, ...extra });
    else if (target.color !== piece.color) moves.push({ from: index, to, piece: piece.type, captured: target.type, ...extra });
  };
  if (piece.type === 'p') {
    const dir = piece.color === 'w' ? -1 : 1;
    const startRow = piece.color === 'w' ? 6 : 1;
    const lastRow = piece.color === 'w' ? 0 : 7;
    const oneRow = row + dir;
    if (onBoard(oneRow, col) && !position.board[oneRow * 8 + col]) {
      const to = oneRow * 8 + col;
      if (oneRow === lastRow) {
        for (const promotion of ['q', 'r', 'b', 'n']) moves.push({ from: index, to, piece: 'p', promotion });
      } else {
        moves.push({ from: index, to, piece: 'p' });
        if (row === startRow) {
          const twoRow = row + dir * 2;
          if (!position.board[twoRow * 8 + col]) moves.push({ from: index, to: twoRow * 8 + col, piece: 'p', double: true });
        }
      }
    }
    for (const dc of [-1, 1]) {
      const c = col + dc;
      if (!onBoard(oneRow, c)) continue;
      const to = oneRow * 8 + c;
      const target = position.board[to];
      if (target && target.color !== piece.color) {
        if (oneRow === lastRow) {
          for (const promotion of ['q', 'r', 'b', 'n']) moves.push({ from: index, to, piece: 'p', captured: target.type, promotion });
        } else {
          moves.push({ from: index, to, piece: 'p', captured: target.type });
        }
      } else if (!target && position.enPassant === to) {
        moves.push({ from: index, to, piece: 'p', captured: 'p', enPassant: true });
      }
    }
    return moves;
  }
  if (piece.type === 'n') {
    for (const [dr, dc] of KNIGHT_OFFSETS) {
      const r = row + dr;
      const c = col + dc;
      if (onBoard(r, c)) push(r * 8 + c);
    }
    return moves;
  }
  if (piece.type === 'b') return slidingMoves(position, index, BISHOP_DIRS);
  if (piece.type === 'r') return slidingMoves(position, index, ROOK_DIRS);
  if (piece.type === 'q') return slidingMoves(position, index, QUEEN_DIRS);
  // King, including castling. The king may not castle through check; the
  // safety filter below also rejects a move that leaves it in check.
  for (const [dr, dc] of KING_OFFSETS) {
    const r = row + dr;
    const c = col + dc;
    if (onBoard(r, c)) push(r * 8 + c);
  }
  const homeRow = piece.color === 'w' ? 7 : 0;
  const rights = piece.color === 'w' ? { k: position.castling.wk, q: position.castling.wq } : { k: position.castling.bk, q: position.castling.bq };
  if (row === homeRow && col === 4 && !isInCheck(position, piece.color)) {
    const back = homeRow * 8;
    if (rights.k && !position.board[back + 5] && !position.board[back + 6]
      && position.board[back + 7]?.type === 'r' && position.board[back + 7]?.color === piece.color
      && !isSquareAttacked(position, back + 5, opponent(piece.color))
      && !isSquareAttacked(position, back + 6, opponent(piece.color))) {
      moves.push({ from: index, to: back + 6, piece: 'k', castle: piece.color === 'w' ? 'K' : 'k' });
    }
    if (rights.q && !position.board[back + 3] && !position.board[back + 2] && !position.board[back + 1]
      && position.board[back]?.type === 'r' && position.board[back]?.color === piece.color
      && !isSquareAttacked(position, back + 3, opponent(piece.color))
      && !isSquareAttacked(position, back + 2, opponent(piece.color))) {
      moves.push({ from: index, to: back + 2, piece: 'k', castle: piece.color === 'w' ? 'Q' : 'q' });
    }
  }
  return moves;
}

/* A new position after `move`, with castling, en passant, promotion,
   castling rights, the halfmove clock and the turn updated. */
export function applyMove(position, move) {
  const board = position.board.map(piece => (piece ? { ...piece } : null));
  const piece = board[move.from];
  const castling = { ...position.castling };
  let enPassant = null;
  let halfmove = position.halfmove;
  if (move.enPassant) board[move.to + (piece.color === 'w' ? 8 : -8)] = null;
  if (move.castle === 'K' || move.castle === 'k') {
    const back = move.castle === 'K' ? 56 : 0;
    board[back + 5] = board[back + 7];
    board[back + 7] = null;
  } else if (move.castle === 'Q' || move.castle === 'q') {
    const back = move.castle === 'Q' ? 56 : 0;
    board[back + 3] = board[back];
    board[back] = null;
  }
  board[move.to] = { type: move.promotion ?? piece.type, color: piece.color };
  board[move.from] = null;
  if (piece.type === 'k') {
    if (piece.color === 'w') { castling.wk = false; castling.wq = false; } else { castling.bk = false; castling.bq = false; }
  }
  if (move.from === 56 || move.to === 56) castling.wq = false;
  if (move.from === 63 || move.to === 63) castling.wk = false;
  if (move.from === 0 || move.to === 0) castling.bq = false;
  if (move.from === 7 || move.to === 7) castling.bk = false;
  if (move.double) enPassant = move.from + (piece.color === 'w' ? -8 : 8);
  halfmove = piece.type === 'p' || move.captured ? 0 : halfmove + 1;
  return {
    board,
    turn: opponent(position.turn),
    castling,
    enPassant,
    halfmove,
    fullmove: position.fullmove + (position.turn === 'b' ? 1 : 0)
  };
}

export function legalMoves(position) {
  const moves = [];
  position.board.forEach((piece, index) => {
    if (!piece || piece.color !== position.turn) return;
    for (const move of pseudoMoves(position, index)) {
      const next = applyMove(position, move);
      if (!isInCheck(next, position.turn)) moves.push(move);
    }
  });
  return moves;
}

export function legalMovesFrom(position, index) {
  const piece = position.board[index];
  if (!piece || piece.color !== position.turn) return [];
  return pseudoMoves(position, index).filter(move => !isInCheck(applyMove(position, move), position.turn));
}

export function hasInsufficientMaterial(position) {
  const pieces = position.board.filter(Boolean);
  if (pieces.length <= 2) return true;
  if (pieces.length === 3) return pieces.some(piece => piece.type === 'b' || piece.type === 'n');
  if (pieces.length === 4) {
    const bishops = pieces.filter(piece => piece.type === 'b');
    return bishops.length === 2 && bishops[0].color !== bishops[1].color
      && (rowOf(position.board.indexOf(bishops[0])) + colOf(position.board.indexOf(bishops[0]))) % 2
        === (rowOf(position.board.indexOf(bishops[1])) + colOf(position.board.indexOf(bishops[1]))) % 2;
  }
  return false;
}

function pstValue(type, index, color) {
  const table = type === 'p' ? PAWN_PST : type === 'n' ? KNIGHT_PST : null;
  if (!table) return 0;
  const mirrored = color === 'w' ? index : (7 - rowOf(index)) * 8 + colOf(index);
  return table[mirrored];
}

export function evaluate(position) {
  let score = 0;
  position.board.forEach((piece, index) => {
    if (!piece) return;
    const value = VALUES[piece.type] + pstValue(piece.type, index, piece.color);
    score += piece.color === 'w' ? value : -value;
  });
  return score;
}

function orderMoves(moves) {
  return [...moves].sort((a, b) => (VALUES[b.captured ?? ''] || 0) - (VALUES[a.captured ?? ''] || 0));
}

/* Negamax with alpha-beta pruning. `color` is +1 when White is to move.
   A side with no legal moves is mated when in check, stalemated otherwise;
   a faster mate scores higher so the engine prefers it. */
function negamax(position, depth, alpha, beta, color) {
  const moves = legalMoves(position);
  if (moves.length === 0) {
    if (isInCheck(position, position.turn)) return -MATE_SCORE + (SEARCH_DEPTH - depth);
    return 0;
  }
  if (depth === 0) return color * evaluate(position);
  let best = -Infinity;
  for (const move of orderMoves(moves.filter(m => !m.promotion || m.promotion === 'q'))) {
    const score = -negamax(applyMove(position, move), depth - 1, -beta, -alpha, -color);
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

export function bestMove(state, rng = createRng()) {
  const position = positionOf(state);
  const moves = legalMoves(position);
  if (!moves.length) return null;
  const color = position.turn === 'w' ? 1 : -1;
  let bestScore = -Infinity;
  let best = [];
  for (const move of moves.filter(m => !m.promotion || m.promotion === 'q')) {
    const score = -negamax(applyMove(position, move), SEARCH_DEPTH - 1, -Infinity, Infinity, -color);
    if (score > bestScore) { bestScore = score; best = [move]; }
    else if (score === bestScore) best.push(move);
  }
  return rng.pick(best);
}

export function computerMove(state, rng = createRng()) {
  const position = positionOf(state);
  const moves = legalMoves(position).filter(m => !m.promotion || m.promotion === 'q');
  if (!moves.length) return null;
  if (state.difficulty === 'easy') return rng.pick(moves);
  if (state.difficulty === 'medium') {
    const color = position.turn === 'w' ? 1 : -1;
    let bestScore = -Infinity;
    let best = [];
    for (const move of moves) {
      const score = color * evaluate(applyMove(position, move));
      if (score > bestScore) { bestScore = score; best = [move]; }
      else if (score === bestScore) best.push(move);
    }
    return rng.pick(best);
  }
  return bestMove(state, rng);
}

/* Apply `move` to the game state, tracking captures, the last move, the
   position history for repetition, and the end of the game. Returns the
   move that was applied. */
export function applyMoveToState(state, move) {
  const next = applyMove(positionOf(state), move);
  if (move.captured) {
    const capturedPiece = move.enPassant
      ? { type: 'p', color: opponent(state.turn) }
      : state.board[move.to];
    if (capturedPiece) state.captured[state.turn].push(capturedPiece.type);
  }
  state.board = next.board;
  state.turn = next.turn;
  state.castling = next.castling;
  state.enPassant = next.enPassant;
  state.halfmove = next.halfmove;
  state.fullmove = next.fullmove;
  state.lastMove = { from: move.from, to: move.to };
  state.positionKeys.push(positionKey(next));
  state.moves += 1;
  state.selected = null;
  state.legalMoves = [];
  state.hint = null;
  updateEndStatus(state);
  return move;
}

function updateEndStatus(state) {
  if (state.finished) return;
  const position = positionOf(state);
  const moves = legalMoves(position);
  const inCheck = isInCheck(position, state.turn);
  if (moves.length === 0) {
    state.finished = true;
    if (inCheck) {
      state.winner = opponent(state.turn);
      state.result = 'checkmate';
    } else {
      state.winner = 'draw';
      state.result = 'stalemate';
    }
    return;
  }
  const repetitions = state.positionKeys.filter(key => key === positionKey(position)).length;
  if (hasInsufficientMaterial(position)) {
    state.finished = true;
    state.winner = 'draw';
    state.result = 'insufficient';
  } else if (state.halfmove >= 100) {
    state.finished = true;
    state.winner = 'draw';
    state.result = 'fifty';
  } else if (repetitions >= 3) {
    state.finished = true;
    state.winner = 'draw';
    state.result = 'repetition';
  }
}

function humanTurn(state) {
  return !state.finished && (state.mode === 'hotseat' || state.turn === 'w');
}

function moveDescription(move) {
  const promotion = move.promotion ? `=${move.promotion.toUpperCase()}` : '';
  return `${squareName(move.from)} to ${squareName(move.to)}${promotion}`;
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
    if (move) {
      if (move.promotion) {
        state.promotion = { from: move.from, to: move.to };
        state.selected = null;
        state.legalMoves = [];
        return { changed: true };
      }
      return finishMove(state, move, helpers);
    }
    if (piece && piece.color === state.turn) {
      const moves = legalMovesFrom(positionOf(state), index);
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
    const moves = legalMovesFrom(positionOf(state), index);
    if (!moves.length) return true;
    state.selected = index;
    state.legalMoves = moves;
    return { changed: true };
  }
  return true;
}

export function render(state, { credits = 0 } = {}) {
  const position = positionOf(state);
  const inCheck = !state.finished && isInCheck(position, state.turn);
  const king = inCheck ? kingSquare(position, state.turn) : -1;
  const hintSquares = state.hint ? [state.hint.from, state.hint.to] : [];
  const cells = state.board.map((piece, index) => {
    const classes = ['chess-square', (rowOf(index) + colOf(index)) % 2 === 0 ? 'is-light' : 'is-dark'];
    if (state.selected === index) classes.push('is-selected');
    if (state.legalMoves.some(move => move.to === index)) classes.push('is-move');
    if (state.lastMove && (state.lastMove.from === index || state.lastMove.to === index)) classes.push('is-last');
    if (index === king) classes.push('is-check');
    if (hintSquares.includes(index)) classes.push('is-hinted');
    if (state.cursor === index) classes.push('is-cursor');
    const label = piece
      ? `${squareName(index)}, ${piece.color === 'w' ? 'White' : 'Black'} ${PIECE_NAMES[piece.type]}`
      : `${squareName(index)}, empty`;
    const disabled = state.finished || state.promotion || !humanTurn(state) ? 'disabled' : '';
    return `<button class="${classes.join(' ')}" data-chess="${index}" aria-label="${label}" ${disabled}>${piece ? GLYPHS[piece.color][piece.type] : ''}</button>`;
  }).join('');
  const modeSelect = `<label class="difficulty-control"><span>Mode</span><select data-chess-mode aria-label="Chess mode">${Object.entries(MODES).map(([id, item]) => `<option value="${id}" ${state.mode === id ? 'selected' : ''}>${item.label}</option>`).join('')}</select></label>`;
  const difficultySelect = state.mode === 'ai'
    ? `<label class="difficulty-control"><span>Opponent</span><select data-chess-difficulty aria-label="Opponent difficulty">${Object.entries(DIFFICULTIES).map(([id, item]) => `<option value="${id}" ${state.difficulty === id ? 'selected' : ''}>${item.label}</option>`).join('')}</select></label>`
    : '';
  const banner = state.result === 'checkmate'
    ? `<p class="game-banner is-win">${state.winner === 'w' ? 'White' : 'Black'} wins by checkmate.</p>`
    : state.result === 'stalemate'
      ? '<p class="game-banner is-stuck">Stalemate. The game is a draw.</p>'
      : state.result === 'insufficient'
        ? '<p class="game-banner is-stuck">Draw — neither side has enough material to mate.</p>'
        : state.result === 'fifty'
          ? '<p class="game-banner is-stuck">Draw — fifty moves without a pawn move or capture.</p>'
          : state.result === 'repetition'
            ? '<p class="game-banner is-stuck">Draw — the same position has appeared three times.</p>'
            : '';
  const status = state.finished
    ? 'Game over'
    : state.mode === 'hotseat'
      ? `${state.turn === 'w' ? 'White' : 'Black'} to move${inCheck ? ' — check' : ''}`
      : state.turn === 'w'
        ? `Your move${inCheck ? ' — check' : ''}`
        : 'Computer thinking';
  const capturedLine = ['w', 'b'].map(color => {
    const taken = state.captured[color].map(type => GLYPHS[opponent(color)][type]).join(' ');
    return `<span>${color === 'w' ? 'White took' : 'Black took'}: ${taken || '—'}</span>`;
  }).join(' ');
  const promotionPicker = state.promotion ? `<div class="chess-promotion" role="group" aria-label="Choose a promotion piece"><span>Promote to:</span>${['q', 'r', 'b', 'n'].map(type => `<button class="chess-promote" data-chess-promote="${type}" aria-label="Promote to ${PIECE_NAMES[type]}">${GLYPHS[state.turn][type]}</button>`).join('')}<button class="chess-promote-cancel" data-chess-promote-cancel>Cancel</button></div>` : '';
  return {
    board: `<div class="chess-board" role="group" aria-label="Chess board">${cells}</div>${promotionPicker}`,
    aside: `${banner}<p class="aside-label">CHESS · ${state.mode === 'hotseat' ? 'TWO PLAYERS' : DIFFICULTIES[state.difficulty].label.toUpperCase()} · ${state.moves} MOVES</p><h2 class="aside-title">${status}</h2><p class="aside-copy">Tap a piece to see its legal moves, then tap a highlighted square. ${state.mode === 'ai' ? 'You are White and always move first.' : 'White moves first; pass the device between players.'}</p><p class="chess-captured">${capturedLine}</p>${modeSelect}${difficultySelect}${hintButton('Suggest a move', { credits, finished: state.finished })}<div class="reward-line"><span>Win by checkmate</span><strong>+25 credits<br>+50 XP</strong></div>`
  };
}

export function handleClick(target, state, helpers) {
  if (target.closest('[data-game-hint]')) {
    if (state.finished) { helpers.toast('This game is over.'); return true; }
    if (!humanTurn(state)) { helpers.toast('Wait for the computer.'); return true; }
    if (typeof helpers.spendCredits === 'function' && !helpers.spendCredits(HINT_COST)) return true;
    const move = bestMove(state);
    if (!move) { helpers.toast('No moves left.'); return true; }
    state.hint = { from: move.from, to: move.to };
    helpers.toast(`Try ${moveDescription(move)}.`);
    return { changed: true };
  }
  if (state.promotion) {
    const promote = target.closest('[data-chess-promote]');
    if (promote) {
      const move = { from: state.promotion.from, to: state.promotion.to, piece: 'p', promotion: promote.dataset.chessPromote };
      const targetPiece = state.board[move.to];
      if (targetPiece && targetPiece.color !== state.turn) move.captured = targetPiece.type;
      if (state.enPassant === move.to) { move.captured = 'p'; move.enPassant = true; }
      state.promotion = null;
      return finishMove(state, move, helpers);
    }
    if (target.closest('[data-chess-promote-cancel]')) {
      state.promotion = null;
      return { changed: true };
    }
    return true;
  }
  const cell = target.closest('[data-chess]');
  if (!cell) return false;
  if (state.finished || !humanTurn(state)) return true;
  return selectOrMove(state, Number(cell.dataset.chess), helpers);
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
  const won = state.result === 'checkmate'
    && (state.mode === 'hotseat' || state.winner === 'w');
  return Boolean(won && !state.rewarded);
}

export default {
  metadata, createState, render, handleClick, handleKeyDown, checkSolved,
  legalMoves, legalMovesFrom, applyMove, isInCheck, evaluate, computerMove, bestMove
};
