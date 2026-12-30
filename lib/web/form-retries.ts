// One instance per open form, destroyed with the workspace. An edit that
// never arrived must not overwrite an earlier, still unacknowledged write.
export class FormRetries {
  private readonly attempts = new Map<string, { startedAt: number; key: string }>();

  known(signature: string): boolean {
    return this.attempts.has(signature);
  }

  key(signature: string, now = Date.now()): string | null {
    const previous = this.attempts.get(signature);
    // The server can reclaim a key after 24 hours. Never silently send a
    // second write if an old tab outlives that window.
    if (previous) return now - previous.startedAt >= 86_400_000 ? null : previous.key;
    const key = crypto.randomUUID();
    this.attempts.set(signature, { startedAt: now, key });
    return key;
  }

  forget(signature: string) {
    this.attempts.delete(signature);
  }

  clear() {
    this.attempts.clear();
  }
}
