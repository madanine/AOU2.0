const attempts: Record<string, { count: number; blockedUntil: number }> = {};

const MAX_ATTEMPTS = 5;
const BLOCK_DURATION_MS = 30_000;

export function checkRateLimit(key: string): { allowed: boolean; remainingSeconds: number } {
  const now = Date.now();
  const entry = attempts[key];

  if (!entry) return { allowed: true, remainingSeconds: 0 };

  if (entry.blockedUntil > now) {
    return { allowed: false, remainingSeconds: Math.ceil((entry.blockedUntil - now) / 1000) };
  }

  if (entry.blockedUntil > 0 && entry.blockedUntil <= now) {
    delete attempts[key];
    return { allowed: true, remainingSeconds: 0 };
  }

  return { allowed: true, remainingSeconds: 0 };
}

export function recordFailedAttempt(key: string): void {
  const now = Date.now();
  const entry = attempts[key] || { count: 0, blockedUntil: 0 };

  if (entry.blockedUntil > now) return;

  entry.count++;
  if (entry.count >= MAX_ATTEMPTS) {
    entry.blockedUntil = now + BLOCK_DURATION_MS;
  }

  attempts[key] = entry;
}

export function resetRateLimit(key: string): void {
  delete attempts[key];
}
