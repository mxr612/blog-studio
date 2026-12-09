/**
 * Adaptive per-frame character advancement for smooth typewriter streaming.
 * Keeps short trickle output gentle (1–2 chars/frame) while catching up
 * proportionally on large delta bursts so rendering never stalls behind fast LLMs.
 */
export function stepTypewriterLength(
  displayedLen: number,
  targetLen: number,
): number {
  const current = Math.max(0, Math.floor(displayedLen));
  const target = Math.max(current, Math.floor(targetLen));
  const backlog = target - current;
  if (backlog <= 0) return target;
  if (backlog <= 4) return current + 1;
  if (backlog <= 14) return current + 2;
  if (backlog <= 80) return Math.min(target, current + Math.ceil(backlog / 6));
  return Math.min(target, current + Math.ceil(backlog / 3));
}
