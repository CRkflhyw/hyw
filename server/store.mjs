/**
 * 账号 / 云成绩的 SQLite 存储。
 *
 * 以前是一个 JSON 文件全量读进内存、每次改动整份写回：账号一多，每次登录 / 上传成绩
 * 都要把整份数据重新序列化，写放大很严重，也扛不住两个进程同时写。
 * 现在用 Node 自带的 `node:sqlite`（Node 24+，零依赖）：
 *   - users / sessions / scores / password_resets 各一张表，登录和成绩都是按行读写；
 *   - 邮箱、用户名、会话 token 都有索引；
 *   - WAL 模式，崩溃后不会像手写 JSON 那样留下半份文件。
 *
 * 首次启动时会自动把旁边的旧 `data.json`（或桌面版的 `scores.json`）导进来，
 * 导完旧文件原样留着当备份，不会删。
 */
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  email       TEXT COLLATE NOCASE,
  username    TEXT,
  salt        TEXT NOT NULL,
  hash        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique
  ON users(email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique
  ON users(username) WHERE username IS NOT NULL;

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS scores (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chart_id    TEXT NOT NULL,
  score       INTEGER NOT NULL,
  accuracy    REAL NOT NULL,
  rank        TEXT NOT NULL,
  max_combo   INTEGER NOT NULL,
  perfect     INTEGER NOT NULL,
  good        INTEGER NOT NULL,
  miss        INTEGER NOT NULL,
  total       INTEGER NOT NULL,
  source      TEXT NOT NULL DEFAULT '',
  played_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, chart_id)
);

CREATE TABLE IF NOT EXISTS password_resets (
  user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0
);

-- 注册 / 绑定邮箱 / 删除账号的一次性邮箱验证码。
-- 注册时 user_id 为空；绑定和删除记录发起请求的账号，方便校验和级联清理。
CREATE TABLE IF NOT EXISTS email_codes (
  purpose     TEXT NOT NULL,
  email       TEXT NOT NULL COLLATE NOCASE,
  user_id     TEXT REFERENCES users(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (purpose, email)
);
CREATE INDEX IF NOT EXISTS email_codes_user ON email_codes(user_id);
`;

function rowToUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email ?? null,
    username: row.username ?? null,
    salt: row.salt,
    hash: row.hash,
    createdAt: row.created_at,
  };
}

function rowToScore(row) {
  return {
    score: row.score,
    accuracy: row.accuracy,
    rank: row.rank,
    maxCombo: row.max_combo,
    perfect: row.perfect,
    good: row.good,
    miss: row.miss,
    total: row.total,
    source: row.source ?? '',
    playedAt: row.played_at,
  };
}

/**
 * @param {{ dbPath: string, legacyJson?: string | null, log?: (...args: unknown[]) => void }} options
 */
export function openStore(options) {
  const dbPath = options.dbPath;
  const log = options.log ?? (() => {});
  mkdirSync(dirname(dbPath), { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);

  const stmt = {
    countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
    countSessions: db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?'),

    userByEmail: db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1'),
    userByUsername: db.prepare('SELECT * FROM users WHERE username = ? LIMIT 1'),
    userById: db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1'),

    insertUser: db.prepare(
      'INSERT INTO users (id, email, username, salt, hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    updateEmail: db.prepare('UPDATE users SET email = ? WHERE id = ?'),
    updatePassword: db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?'),

    insertSession: db.prepare(
      'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    ),
    sessionUser: db.prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token = ? AND s.expires_at > ? LIMIT 1`,
    ),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    cleanupSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

    scoresFor: db.prepare('SELECT * FROM scores WHERE user_id = ?'),
    score: db.prepare('SELECT * FROM scores WHERE user_id = ? AND chart_id = ? LIMIT 1'),
    upsertScore: db.prepare(
      `INSERT INTO scores
         (user_id, chart_id, score, accuracy, rank, max_combo, perfect, good, miss, total, source, played_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, chart_id) DO UPDATE SET
         score = excluded.score, accuracy = excluded.accuracy, rank = excluded.rank,
         max_combo = excluded.max_combo, perfect = excluded.perfect, good = excluded.good,
         miss = excluded.miss, total = excluded.total, source = excluded.source,
         played_at = excluded.played_at`,
    ),
    deleteScore: db.prepare('DELETE FROM scores WHERE user_id = ? AND chart_id = ?'),

    replaceReset: db.prepare(
      `INSERT INTO password_resets (user_id, code_hash, created_at, expires_at, attempts)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(user_id) DO UPDATE SET
         code_hash = excluded.code_hash, created_at = excluded.created_at,
         expires_at = excluded.expires_at, attempts = 0`,
    ),
    reset: db.prepare('SELECT * FROM password_resets WHERE user_id = ? LIMIT 1'),
    bumpReset: db.prepare('UPDATE password_resets SET attempts = attempts + 1 WHERE user_id = ?'),
    deleteReset: db.prepare('DELETE FROM password_resets WHERE user_id = ?'),

    replaceEmailCode: db.prepare(
      `INSERT INTO email_codes (purpose, email, user_id, code_hash, created_at, expires_at, attempts)
       VALUES (?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(purpose, email) DO UPDATE SET
         user_id = excluded.user_id, code_hash = excluded.code_hash,
         created_at = excluded.created_at, expires_at = excluded.expires_at, attempts = 0`,
    ),
    emailCode: db.prepare(
      'SELECT * FROM email_codes WHERE purpose = ? AND email = ? COLLATE NOCASE LIMIT 1',
    ),
    bumpEmailCode: db.prepare(
      'UPDATE email_codes SET attempts = attempts + 1 WHERE purpose = ? AND email = ? COLLATE NOCASE',
    ),
    deleteEmailCode: db.prepare(
      'DELETE FROM email_codes WHERE purpose = ? AND email = ? COLLATE NOCASE',
    ),
    deleteEmailCodesForUser: db.prepare('DELETE FROM email_codes WHERE user_id = ?'),
    deleteEmailCodesForEmail: db.prepare('DELETE FROM email_codes WHERE email = ? COLLATE NOCASE'),
    cleanupEmailCodes: db.prepare('DELETE FROM email_codes WHERE expires_at <= ?'),

    deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
  };

  /** 把旧 JSON 数据导进空库；已经有账号就什么都不做 */
  function migrateLegacyJson(legacyJson) {
    if (!legacyJson || !existsSync(legacyJson)) return false;
    if (stmt.countUsers.get().n > 0) return false;

    let parsed;
    try {
      parsed = JSON.parse(readFileSync(legacyJson, 'utf8'));
    } catch (err) {
      console.error(`旧数据 ${legacyJson} 解析失败，没有导入：${err.message}`);
      return false;
    }

    const users = Array.isArray(parsed?.users) ? parsed.users : [];
    const sessions = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
    const scores = parsed?.scores && typeof parsed.scores === 'object' ? parsed.scores : {};
    const userIds = new Set();
    let importedUsers = 0;
    let importedSessions = 0;
    let importedScores = 0;

    db.exec('BEGIN');
    try {
      for (const user of users) {
        if (!user || typeof user.id !== 'string' || !user.salt || !user.hash) continue;
        const email =
          typeof user.email === 'string' && user.email.trim() !== ''
            ? user.email.trim().toLowerCase()
            : null;
        const username =
          typeof user.username === 'string' && user.username.trim() !== '' ? user.username : null;
        if (!email && !username) continue;
        stmt.insertUser.run(
          user.id,
          email,
          username,
          user.salt,
          user.hash,
          Number.isFinite(user.createdAt) ? user.createdAt : Date.now(),
        );
        userIds.add(user.id);
        importedUsers++;
      }

      for (const session of sessions) {
        if (
          !session ||
          typeof session.token !== 'string' ||
          !userIds.has(session.userId) ||
          !Number.isFinite(session.expiresAt)
        ) {
          continue;
        }
        stmt.insertSession.run(
          session.token,
          session.userId,
          Number.isFinite(session.createdAt) ? session.createdAt : Date.now(),
          session.expiresAt,
        );
        importedSessions++;
      }

      for (const [userId, userScores] of Object.entries(scores)) {
        if (!userIds.has(userId) || !userScores || typeof userScores !== 'object') continue;
        for (const [chartId, score] of Object.entries(userScores)) {
          if (!score || typeof score !== 'object') continue;
          stmt.upsertScore.run(
            userId,
            chartId,
            Number(score.score) || 0,
            Number(score.accuracy) || 0,
            typeof score.rank === 'string' ? score.rank : 'F',
            Number(score.maxCombo) || 0,
            Number(score.perfect) || 0,
            Number(score.good) || 0,
            Number(score.miss) || 0,
            Number(score.total) || 0,
            typeof score.source === 'string' ? score.source.slice(0, 80) : '',
            Number(score.playedAt) || Date.now(),
          );
          importedScores++;
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      console.error(`旧数据导入失败，数据库保持为空：${err.message}`);
      return false;
    }

    log(
      `已从 ${legacyJson} 导入 ${importedUsers} 个账号、${importedSessions} 个会话、${importedScores} 条成绩`,
    );
    return true;
  }

  if (migrateLegacyJson(options.legacyJson ?? null)) {
    // 导入完成；旧文件留着当备份
  }

  return {
    dbPath,

    userCount: () => stmt.countUsers.get().n,
    sessionCount: () => stmt.countSessions.get(Date.now()).n,

    findUserByIdentifier(identifier) {
      const value = typeof identifier === 'string' ? identifier.trim() : '';
      if (value === '') return null;
      const byEmail = stmt.userByEmail.get(value.toLowerCase());
      if (byEmail) return rowToUser(byEmail);
      return rowToUser(stmt.userByUsername.get(value));
    },

    findUserByEmail(email) {
      return rowToUser(stmt.userByEmail.get(String(email).toLowerCase()));
    },

    findUserById(id) {
      return rowToUser(stmt.userById.get(id));
    },

    createUser({ email, username = null, salt, hash }) {
      const user = {
        id: `u_${randomBytes(6).toString('hex')}`,
        email,
        username,
        salt,
        hash,
        createdAt: Date.now(),
      };
      stmt.insertUser.run(user.id, user.email, user.username, user.salt, user.hash, user.createdAt);
      return user;
    },

    setUserEmail(userId, email) {
      stmt.updateEmail.run(String(email).toLowerCase(), userId);
    },

    updatePassword(userId, salt, hash) {
      stmt.updatePassword.run(salt, hash, userId);
    },

    createSession({ token, userId, createdAt, expiresAt }) {
      stmt.cleanupSessions.run(Date.now());
      stmt.insertSession.run(token, userId, createdAt, expiresAt);
    },

    userByToken(token) {
      return rowToUser(stmt.sessionUser.get(token, Date.now()));
    },

    deleteSession(token) {
      stmt.deleteSession.run(token);
    },

    deleteSessionsForUser(userId) {
      stmt.deleteUserSessions.run(userId);
    },

    scoresFor(userId) {
      const result = {};
      for (const row of stmt.scoresFor.all(userId)) result[row.chart_id] = rowToScore(row);
      return result;
    },

    score(userId, chartId) {
      const row = stmt.score.get(userId, chartId);
      return row ? rowToScore(row) : null;
    },

    saveScore(userId, chartId, score) {
      stmt.upsertScore.run(
        userId,
        chartId,
        score.score,
        score.accuracy,
        score.rank,
        score.maxCombo,
        score.perfect,
        score.good,
        score.miss,
        score.total,
        score.source ?? '',
        score.playedAt,
      );
    },

    deleteScore(userId, chartId) {
      stmt.deleteScore.run(userId, chartId);
    },

    replacePasswordReset({ userId, codeHash, createdAt, expiresAt }) {
      stmt.replaceReset.run(userId, codeHash, createdAt, expiresAt);
    },

    passwordReset(userId) {
      return stmt.reset.get(userId) ?? null;
    },

    bumpPasswordResetAttempts(userId) {
      stmt.bumpReset.run(userId);
    },

    deletePasswordReset(userId) {
      stmt.deleteReset.run(userId);
    },

    replaceEmailCode({ purpose, email, userId = null, codeHash, createdAt, expiresAt }) {
      stmt.cleanupEmailCodes.run(Date.now());
      stmt.replaceEmailCode.run(purpose, email, userId, codeHash, createdAt, expiresAt);
    },

    emailCode(purpose, email) {
      return stmt.emailCode.get(purpose, email) ?? null;
    },

    bumpEmailCodeAttempts(purpose, email) {
      stmt.bumpEmailCode.run(purpose, email);
    },

    deleteEmailCode(purpose, email) {
      stmt.deleteEmailCode.run(purpose, email);
    },

    deleteEmailCodesForUser(userId) {
      stmt.deleteEmailCodesForUser.run(userId);
    },

    deleteEmailCodesForEmail(email) {
      stmt.deleteEmailCodesForEmail.run(email);
    },

    deleteUser(userId) {
      stmt.deleteUser.run(userId);
    },

    close() {
      try {
        db.close();
      } catch {
        // 已经关过就算了
      }
    },
  };
}
