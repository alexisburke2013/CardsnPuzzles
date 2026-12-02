/*
 * CUSTOMIZE SNAKE HERE
 * - Change SIZE for a different board (20 is classic-ish for a phone).
 * - Change WIN_LENGTH for a different win target; reaching it marks the
 *   board solved and awards the reward, like 2048 reaching its tile.
 * - Change DIFFICULTIES to tune the starting speed and the speed-up.
 * The food spawn is seeded, so a daily or shared board rebuilds exactly.
 * Snake is the hub's first real-time game: the module owns a setTimeout
 * chain (like the Chess AI delay) that steps the snake on a timer. The hub
 * has no tick hook, so the loop stops itself when the play view closes or
 * the board is gone, and a restored save always resumes paused. Undo does
 * not fit a real-time game: ticks are never undoable, and the hub's undo
 * button simply stays disabled while Snake is open.
 */
import { createRng } from '../rng.js';
import { HINT_COST, hintButton } from './hints.js';

export const SIZE = 20;
export const WIN_LENGTH = 20;
export const FOOD_POINTS = 10;

export const DIFFICULTIES = {
  easy: { label: 'Easy', interval: 180 },
  medium: { label: 'Medium', interval: 140 },
  hard: { label: 'Hard', interval: 100 }
};

export const metadata = {
  id: 'snake',
  title: 'Snake',
  kind: 'puzzles',
  subtitle: 'Eat, grow, don’t bite yourself',
  art: 'tiles',
  description: 'Steer the snake to the food and grow. Reach length 20 to win — and don’t hit a wall or your own tail.'
};

const DIRECTIONS = {
  up: { dr: -1, dc: 0 },
  down: { dr: 1, dc: 0 },
  left: { dr: 0, dc: -1 },
  right: { dr: 0, dc: 1 }
};

const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };

export function indexOf(row, column) { return row * SIZE + column; }
export function rowOf(index) { return Math.floor(index / SIZE); }
export function colOf(index) { return index % SIZE; }
function sameCell(a, b) { return a.r === b.r && a.c === b.c; }
function inBounds(cell) { return cell.r >= 0 && cell.r < SIZE && cell.c >= 0 && cell.c < SIZE; }

/* Milliseconds between steps: faster on harder difficulties, and 3 ms faster
   for every food eaten, down to a 70 ms floor. */
export function intervalMs(state) {
  const base = DIFFICULTIES[state.difficulty]?.interval ?? DIFFICULTIES.medium.interval;
  return Math.max(70, base - state.foodsEaten * 3);
}

/* Spawn food on a free square. The RNG is re-derived from the seed and the
   food count, so a seeded game rebuilds the same food sequence exactly. */
export function spawnFood(state) {
  const occupied = new Set(state.snake.map(cell => indexOf(cell.r, cell.c)));
  const free = [];
  for (let index = 0; index < SIZE * SIZE; index++) {
    if (!occupied.has(index)) free.push(index);
  }
  if (!free.length) return null;
  const rng = createRng(state.seed ? `${state.seed}:${state.foodsEaten}` : undefined);
  const picked = rng.pick(free);
  return { r: rowOf(picked), c: colOf(picked) };
}

export function createState({ difficulty = 'medium', seed } = {}) {
  const level = DIFFICULTIES[difficulty] ? difficulty : 'medium';
  const middle = Math.floor(SIZE / 2);
  const state = {
    difficulty: level,
    seed: seed ?? null,
    snake: [{ r: middle, c: middle }, { r: middle, c: middle - 1 }, { r: middle, c: middle - 2 }],
    direction: 'right',
    queue: [],
    food: null,
    score: 0,
    bestScore: 0,
    bestLength: 3,
    foodsEaten: 0,
    moves: 0,
    running: false,
    paused: true,
    finished: false,
    won: false,
    keepPlaying: false,
    rewarded: false,
    hint: null,
    swipe: null
  };
  state.food = spawnFood(state);
  return state;
}

/* Queue a turn. A turn that reverses into the snake, or repeats the last
   queued turn, is ignored; at most three turns wait for the next steps. */
export function queueDirection(state, direction) {
  if (!DIRECTIONS[direction]) return false;
  const last = state.queue.length ? state.queue[state.queue.length - 1] : state.direction;
  if (direction === last || direction === OPPOSITE[last]) return false;
  if (state.queue.length >= 3) return false;
  state.queue.push(direction);
  return true;
}

function freeSpaceFrom(state, start) {
  const blocked = new Set(state.snake.map(cell => indexOf(cell.r, cell.c)));
  blocked.delete(indexOf(start.r, start.c));
  const seen = new Set([indexOf(start.r, start.c)]);
  const frontier = [start];
  while (frontier.length) {
    const cell = frontier.pop();
    for (const { dr, dc } of Object.values(DIRECTIONS)) {
      const next = { r: cell.r + dr, c: cell.c + dc };
      if (!inBounds(next)) continue;
      const key = indexOf(next.r, next.c);
      if (blocked.has(key) || seen.has(key)) continue;
      seen.add(key);
      frontier.push(next);
    }
  }
  return seen.size;
}

/* Suggest a safe direction: never one that dies on the next step, prefer one
   that eats, then the most open space, then the closest to the food. Pure:
   it clones the board instead of moving the real snake. */
export function bestMove(state) {
  let best = null;
  let bestScore = -Infinity;
  for (const direction of Object.keys(DIRECTIONS)) {
    if (direction === OPPOSITE[state.direction]) continue;
    const head = state.snake[0];
    const next = { r: head.r + DIRECTIONS[direction].dr, c: head.c + DIRECTIONS[direction].dc };
    if (!inBounds(next)) continue;
    const eating = sameCell(next, state.food);
    const body = eating ? state.snake : state.snake.slice(0, -1);
    if (body.some(cell => sameCell(cell, next))) continue;
    const clone = { ...state, snake: [next, ...(eating ? state.snake : state.snake.slice(0, -1))] };
    const space = freeSpaceFrom(clone, next);
    const distance = Math.abs(next.r - state.food.r) + Math.abs(next.c - state.food.c);
    const score = (eating ? 500 : 0) + space - distance * 2;
    if (score > bestScore) { bestScore = score; best = direction; }
  }
  return best;
}

function die(state) {
  state.finished = true;
  state.running = false;
  state.paused = true;
  stopLoop();
  return 'died';
}

/* Advance one step. Returns 'moved', 'ate', 'won', 'died', or false when the
   snake is paused, stopped, or already finished. Pure apart from the win
   reward: reaching the target calls helpers.complete, like the other games'
   win paths, and a game over never does. */
export function step(state, helpers) {
  if (!state.running || state.paused || state.finished) return false;
  if (state.queue.length) state.direction = state.queue.shift();
  const head = state.snake[0];
  const move = DIRECTIONS[state.direction];
  const next = { r: head.r + move.dr, c: head.c + move.dc };
  if (!inBounds(next)) return die(state);
  const eating = sameCell(next, state.food);
  const body = eating ? state.snake : state.snake.slice(0, -1);
  if (body.some(cell => sameCell(cell, next))) return die(state);
  state.snake.unshift(next);
  state.moves += 1;
  if (eating) {
    state.score += FOOD_POINTS;
    state.foodsEaten += 1;
    state.bestScore = Math.max(state.bestScore, state.score);
    state.bestLength = Math.max(state.bestLength, state.snake.length);
    if (state.snake.length >= WIN_LENGTH) {
      state.won = true;
      state.running = false;
      state.paused = true;
      stopLoop();
      helpers?.complete?.('snake');
      return 'won';
    }
    state.food = spawnFood(state);
    if (!state.food) {
      state.won = true;
      state.running = false;
      state.paused = true;
      stopLoop();
      helpers?.complete?.('snake');
      return 'won';
    }
    return 'ate';
  }
  state.snake.pop();
  return 'moved';
}

/* --- Real-time loop -------------------------------------------------------- */
/* The hub has no tick hook, so Snake owns a setTimeout chain. It stops itself
   when the play view closes, the board is gone, or the game ends, and it never
   runs on a stale state: startLoop always clears the previous timer first. */
let loop = null;

export function stopLoop() {
  if (loop?.timer) clearTimeout(loop.timer);
  loop = null;
}

function tick() {
  const current = loop;
  if (!current) return;
  const { state, helpers } = current;
  if (typeof document !== 'undefined') {
    const playView = document.querySelector('#playView');
    if (!playView || playView.hidden || !document.querySelector('.board-snake')) {
      stopLoop();
      return;
    }
  }
  loop = null;
  const result = step(state, helpers);
  helpers?.rerender?.();
  if (result === 'moved' || result === 'ate') {
    loop = { state, helpers, timer: setTimeout(tick, intervalMs(state)) };
  }
}

export function startLoop(state, helpers) {
  stopLoop();
  state.running = true;
  state.paused = false;
  loop = { state, helpers, timer: setTimeout(tick, intervalMs(state)) };
}

function pauseLoop(state) {
  stopLoop();
  state.running = false;
  state.paused = true;
}

export function render(state, { credits = 0 } = {}) {
  const snakeCells = new Set(state.snake.map(cell => indexOf(cell.r, cell.c)));
  const headIndex = indexOf(state.snake[0].r, state.snake[0].c);
  const foodIndex = state.food ? indexOf(state.food.r, state.food.c) : -1;
  const cells = Array.from({ length: SIZE * SIZE }, (_, index) => {
    const tone = index === headIndex ? 'is-head' : snakeCells.has(index) ? 'is-snake' : index === foodIndex ? 'is-food' : '';
    const label = index === headIndex ? 'Snake head' : snakeCells.has(index) ? 'Snake' : index === foodIndex ? 'Food' : 'Empty';
    return `<div class="snake-cell ${tone}" aria-label="${label}">${index === foodIndex ? '●' : ''}</div>`;
  }).join('');
  const pad = ['up', 'left', 'down', 'right'].map(direction => `<button class="pad-button" data-snake-move="${direction}" aria-label="Turn ${direction}">${{ up: '▲', down: '▼', left: '◀', right: '▶' }[direction]}</button>`).join('');
  const difficulty = `<label class="difficulty-control"><span>Difficulty</span><select data-snake-difficulty aria-label="Snake difficulty">${Object.entries(DIFFICULTIES).map(([id, item]) => `<option value="${id}" ${state.difficulty === id ? 'selected' : ''}>${item.label}</option>`).join('')}</select></label>`;
  const banner = state.won && !state.keepPlaying
    ? `<p class="game-banner is-win">Length ${WIN_LENGTH} reached — you win! Keep going for a higher score or start fresh.</p>`
    : state.finished
      ? `<p class="game-banner is-stuck">Game over. The snake reached length ${state.snake.length} with ${state.score} points — start a new game to try again.</p>`
      : state.paused && state.moves > 0
        ? '<p class="game-banner">Paused. Tap Start to keep going.</p>'
        : '';
  const startLabel = state.finished ? 'Start again' : state.running ? 'Pause' : state.moves > 0 ? 'Resume' : 'Start';
  return {
    board: `<div class="board-snake" role="grid" aria-label="Snake board, ${state.snake.length} long">${cells}</div><div class="pad-snake" aria-label="Steer the snake">${pad}</div>`,
    aside: `${banner}<p class="aside-label">SNAKE · ${DIFFICULTIES[state.difficulty].label.toUpperCase()} · ${state.moves} STEPS</p><h2 class="aside-title">Eat and grow</h2><p class="aside-copy">Steer with the arrow keys, the pad, or a swipe. Eat the food to grow and speed up. Reach length ${WIN_LENGTH} to win — walls and your own tail end the run.</p><div class="score-line"><span>Score</span><strong>${state.score}</strong><span>Best</span><strong>${state.bestScore}</strong><span>Length</span><strong>${state.snake.length}</strong></div>${difficulty}<button class="game-action" data-snake-start>${startLabel}</button>${hintButton('Suggest a turn', { credits, finished: state.finished })}<button class="game-action" data-snake-continue ${state.won && !state.keepPlaying ? '' : 'hidden'}>Keep playing</button><div class="reward-line"><span>Reach length ${WIN_LENGTH}</span><strong>+25 credits<br>+50 XP</strong></div>`
  };
}

export function handleClick(target, state, helpers) {
  if (target.closest('[data-game-hint]')) {
    if (!helpers.spendCredits(HINT_COST)) return true;
    const suggestion = bestMove(state);
    state.hint = suggestion;
    helpers.toast(suggestion ? `Try turning ${suggestion}.` : 'No safe turn right now — keep going straight if you can.');
    return true;
  }
  const startButton = target.closest('[data-snake-start]');
  if (startButton) {
    if (state.finished || state.won) {
      const bestScore = state.bestScore;
      const bestLength = state.bestLength;
      Object.assign(state, createState({ difficulty: state.difficulty, seed: state.seed ?? undefined }));
      state.bestScore = bestScore;
      state.bestLength = bestLength;
    }
    if (state.running) {
      pauseLoop(state);
    } else {
      startLoop(state, helpers);
    }
    return true;
  }
  if (target.closest('[data-snake-continue]')) {
    state.keepPlaying = true;
    state.finished = false;
    startLoop(state, helpers);
    return true;
  }
  const moveButton = target.closest('[data-snake-move]');
  if (moveButton) {
    const direction = moveButton.dataset.snakeMove ?? moveButton.dataset.snakemove;
    if (direction && !state.finished) {
      if (!state.running) startLoop(state, helpers);
      queueDirection(state, direction);
    }
    return true;
  }
  return false;
}

export function handleKeyDown(event, state, helpers) {
  const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', w: 'up', s: 'down', a: 'left', d: 'right' };
  if (event.key === ' ' || event.key === 'p' || event.key === 'P') {
    event.preventDefault();
    if (state.finished || state.won) return true;
    if (state.running) pauseLoop(state);
    else if (helpers) startLoop(state, helpers);
    return true;
  }
  const direction = map[event.key];
  if (!direction) return null;
  event.preventDefault();
  if (state.finished) return true;
  if (!state.running && helpers) startLoop(state, helpers);
  queueDirection(state, direction);
  return true;
}

/* Swipe the board on touch, like 2048. A swipe also starts a paused game. */
export function handlePointerDown(event, state) {
  if (!event.target.closest?.('.board-snake')) return;
  state.swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
}

export function handlePointerUp(event, state, helpers) {
  const swipe = state.swipe;
  if (!swipe || swipe.id !== event.pointerId) return false;
  state.swipe = null;
  const dx = event.clientX - swipe.x;
  const dy = event.clientY - swipe.y;
  if (Math.hypot(dx, dy) < 24) return true;
  const direction = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
  if (state.finished) return true;
  if (!state.running && helpers) startLoop(state, helpers);
  queueDirection(state, direction);
  return true;
}

export function handlePointerCancel(event, state) {
  if (state.swipe && state.swipe.id === event.pointerId) state.swipe = null;
}

export function checkSolved(state) {
  return Boolean(state.won && !state.rewarded);
}

export default {
  metadata, createState, render, handleClick, handleKeyDown,
  handlePointerDown, handlePointerUp, handlePointerCancel,
  checkSolved, step, queueDirection, spawnFood, bestMove, intervalMs,
  startLoop, stopLoop
};
