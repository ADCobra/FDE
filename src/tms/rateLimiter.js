// Sliding-window rate limiter: at most `limit` calls per `windowMs` for each key
// (one key = one TMS API key, because the sandbox limits per key).
// Callers `await acquire(key)`; when the window is full they wait for the oldest
// call to age out instead of getting a 429 from the TMS.
export class SlidingWindowLimiter {
  constructor({ limit = 30, windowMs = 60_000, now = Date.now, sleep = defaultSleep } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.sleep = sleep;
    this.calls = new Map(); // key -> timestamps of recent calls
  }

  async acquire(key = 'default') {
    for (;;) {
      const now = this.now();
      const recent = (this.calls.get(key) || []).filter((t) => now - t < this.windowMs);
      if (recent.length < this.limit) {
        recent.push(now);
        this.calls.set(key, recent);
        return;
      }
      this.calls.set(key, recent);
      // Wait until the oldest call leaves the window (+ a small margin).
      await this.sleep(recent[0] + this.windowMs - now + 25);
    }
  }
}

export const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
