export function loginLimiter(now = Date.now) {
  const failures = new Map<
    string,
    { expires: number; count: number; pending: number }
  >();
  return (ip: string, username: string) => {
    const time = now();
    for (const [key, entry] of failures)
      if (entry.expires <= time && !entry.pending) failures.delete(key);
    const keys = ["ip:" + ip, JSON.stringify([ip, username])];
    if (failures.size + keys.filter((key) => !failures.has(key)).length > 4096)
      return null;
    const entries = keys.map((key) => {
      const entry = failures.get(key) ?? {
        expires: time + 60_000,
        count: 0,
        pending: 0,
      };
      failures.set(key, entry);
      return entry;
    });
    if (
      entries.some(
        (entry, i) => entry.count + entry.pending >= (i === 0 ? 25 : 5),
      )
    )
      return null;
    for (const entry of entries) entry.pending++;
    return (failed: boolean) => {
      entries.forEach((entry, i) => {
        entry.pending--;
        if (failed) entry.count++;
        if (!entry.pending && !entry.count) failures.delete(keys[i]);
      });
    };
  };
}
