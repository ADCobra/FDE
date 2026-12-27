// Sliding-window rate limiter: at most `limit` calls per `windowMs` for each key
// (one key = one TMS API key, because the sandbox limits per key).
// Callers `await acquire(key)`; when the window is full they wait for the oldest
// call to age out instead of getting a 429 from the TMS.
// Background work (the NDR poller) passes `{ reserve: n }`: it only goes ahead
// while at least n calls are still free, so a person clicking in the console, or
// a customer waiting for a reply, never queues behind a long poll.
// acquire() returns a done() function. Calling it when the TMS answers moves that call's
// time to the moment of the answer. The TMS counts a call when it ARRIVES, which can be a
// little after we sent it; counting from the answer keeps our window a bit longer than
// the TMS's, so it never has to refuse us. (Found by the load test: 9 refusals in 249 calls.)
export class SlidingWindowLimiter {
  constructor({ limit = 30, windowMs = 60_000, now = Date.now, sleep = defaultSleep } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.sleep = sleep;
    this.calls = new Map(); // key -> recent calls, each { t: time }
  }

  async acquire(key = 'default', { reserve = 0 } = {}) {
    for (;;) {
      const now = this.now();
      const recent = (this.calls.get(key) || []).filter((c) => now - c.t < this.windowMs);
      if (recent.length < this.limit - reserve) {
        const call = { t: now };
        recent.push(call);
        this.calls.set(key, recent);
        return () => { call.t = Math.max(call.t, this.now()); };
      }
      this.calls.set(key, recent);
      // Wait until enough old calls leave the window (+ a small margin).
      const times = recent.map((c) => c.t).sort((a, b) => a - b);
      const oldest = times[Math.max(0, times.length - (this.limit - reserve))] ?? times[0];
      await this.sleep(oldest + this.windowMs - now + 25);
    }
  }
}

export const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
