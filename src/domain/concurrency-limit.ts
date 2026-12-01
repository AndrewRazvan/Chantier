/**
 * Runs at most `max` tasks at once; the rest wait their turn, first come first served.
 *
 * A finishing task hands its place straight to the next waiter instead of freeing it, so
 * a newcomer arriving in between cannot slip in and push the count past `max`.
 */
export function concurrencyLimit(max: number) {
  if (!Number.isInteger(max) || max < 1) {
    throw new Error('max must be a positive whole number');
  }
  let active = 0;
  const waiting: (() => void)[] = [];

  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active < max) {
      active += 1;
    } else {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        active -= 1;
      }
    }
  };
}
