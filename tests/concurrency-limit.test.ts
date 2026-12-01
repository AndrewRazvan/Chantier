import { describe, expect, it } from 'vitest';
import { concurrencyLimit } from '../src/domain/concurrency-limit.js';

/** A task that stays running until the test releases it. */
function heldTask(log: string[], name: string) {
  let release!: () => void;
  const done = new Promise<void>((resolve) => (release = resolve));
  return {
    run: async () => {
      log.push(`start ${name}`);
      await done;
      log.push(`end ${name}`);
      return name;
    },
    release,
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('concurrencyLimit', () => {
  it('runs at most max tasks at once and starts waiters in order', async () => {
    const limit = concurrencyLimit(2);
    const log: string[] = [];
    const tasks = ['a', 'b', 'c', 'd'].map((name) => heldTask(log, name));
    const results = tasks.map((task) => limit(task.run));
    await tick();
    expect(log).toEqual(['start a', 'start b']);

    tasks[1]!.release();
    await tick();
    expect(log).toEqual(['start a', 'start b', 'end b', 'start c']);

    tasks[0]!.release();
    tasks[2]!.release();
    tasks[3]!.release();
    expect(await Promise.all(results)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('never exceeds max when a newcomer arrives just as a task finishes', async () => {
    const limit = concurrencyLimit(1);
    let running = 0;
    let peak = 0;
    const task = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await tick();
      running -= 1;
    };
    const first = limit(task);
    const second = limit(task);
    await tick();
    // Arrives while the first has finished and is handing its place to the second.
    const third = limit(task);
    await Promise.all([first, second, third]);
    expect(peak).toBe(1);
  });

  it('frees the place when a task fails', async () => {
    const limit = concurrencyLimit(1);
    await expect(limit(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await limit(async () => 'next')).toBe('next');
  });

  it('refuses a limit that could never run anything', () => {
    expect(() => concurrencyLimit(0)).toThrow();
  });
});
