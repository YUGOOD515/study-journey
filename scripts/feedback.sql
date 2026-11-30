CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    mode TEXT NOT NULL,
    grade TEXT NOT NULL,
    major TEXT NOT NULL,
    rating INTEGER NOT NULL,
    useful TEXT NOT NULL,
    would_use TEXT NOT NULL,
    confusing TEXT NOT NULL,
    wish TEXT NOT NULL,
    contact TEXT NOT NULL,
    page TEXT NOT NULL,
    client_id TEXT NOT NULL,
    user_agent TEXT NOT NULL,
    ip_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_ip_time ON feedback (ip_hash, created_at);

-- 两个请求可能同时通过计数检查，写入时再判一次。
CREATE TRIGGER IF NOT EXISTS feedback_hourly_limit
BEFORE INSERT ON feedback
WHEN (SELECT COUNT(*) FROM feedback
      WHERE ip_hash = NEW.ip_hash
        AND created_at >= strftime('%Y-%m-%dT%H:%M:%SZ', NEW.created_at, '-1 hour')) >= 10
BEGIN
    SELECT RAISE(IGNORE);
END;
