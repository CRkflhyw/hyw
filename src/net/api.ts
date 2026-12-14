/**
 * 账号与云成绩的接口客户端。
 *
 * 三条铁律：
 * 1. 服务器可能是自己搭的、可能根本没开 —— 所有方法都要能体面地失败，
 *    失败只影响「同步」，绝不影响本地成绩（本地那份永远是权威的落脚点）。
 * 2. 请求都带超时，不然手机在信号差的地方点一下同步会一直转圈。
 * 3. 只有 token 进 localStorage；密码只在注册 / 登录 / 绑定 / 重置的请求里出现，不写本地存储。
 */

import type { ScoreRecord } from '../game/records';
import { apiBase } from '../ui/settings';

const TOKEN_KEY = 'hyw.token';

export interface AccountUser {
  id: string;
  /** 新账号的登录邮箱；老服务器或老账号绑定前可能没有 */
  email?: string | null;
  /** 兼容字段：新服务器会把它填成邮箱，老服务器返回的是用户名 */
  username?: string | null;
  createdAt: number;
}

export interface ScoreUploadResult {
  score: ScoreRecord;
  /** 这次是否刷新了云端纪录 */
  isBest: boolean;
}

/** 接口报错。`status` 是 HTTP 状态码，网络层失败时是 0。 */
/**
 * 本机地址（127.0.0.1 / localhost / 同源）连不上时，多半是成绩服务没在跑 ——
 * 直接把这句提示带上，比让人对着 502 发呆强。（开发服务器和桌面版都会自动起一个，见 README）
 */
function localServerHint(base: string): string {
  try {
    const { hostname } = new URL(base);
    const local = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === location.hostname;
    return local ? '（本机的成绩服务没在跑？`npm run dev` 会顺手起一个，也可以单独跑 `npm run server`）' : '';
  } catch {
    return '';
  }
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export class AccountSession {
  token: string | null = localStorage.getItem(TOKEN_KEY);
  user: AccountUser | null = null;

  /** 登录状态变化时通知界面 */
  onChange: (() => void) | null = null;

  get loggedIn(): boolean {
    return this.token !== null && this.user !== null;
  }

  get baseUrl(): string {
    return apiBase();
  }

  private store(token: string | null): void {
    this.token = token;
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
    if (!token) this.user = null;
    this.onChange?.();
  }

  private async request<T>(path: string, init: RequestInit = {}, auth = false): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined) headers.set('content-type', 'application/json');
    if (auth) {
      if (!this.token) throw new ApiError('还没有登录', 401);
      headers.set('authorization', `Bearer ${this.token}`);
    }

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(8000),
      });
    } catch (err) {
      const reason = err instanceof Error && err.name === 'TimeoutError' ? '连接超时' : '连不上服务器';
      throw new ApiError(`${reason}（${this.baseUrl}）${localServerHint(this.baseUrl)}`, 0);
    }

    if (res.status === 204) return undefined as T;

    const text = await res.text();
    let payload: unknown = null;
    if (text.trim() !== '') {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }

    if (!res.ok) {
      const message =
        payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
          ? (payload as { error: string }).error
          : `服务器返回 ${res.status}（${this.baseUrl}）${localServerHint(this.baseUrl)}`;
      // token 过期就当掉线处理，省得每个操作都再失败一次
      if (res.status === 401 && auth) this.store(null);
      throw new ApiError(message, res.status);
    }

    if (payload === null) {
      // 200 但不是 JSON：多半是打到了网页服务器（vite 的 SPA 兜底、或者域名没把 /api 转给成绩服务），
      // 说清楚比让上层拿到 null 再崩在别处强 —— 之前「注册不了账号」就是这么来的
      throw new ApiError(
        `拿到的不是接口数据（${this.baseUrl}）—— 去「设置 → 服务器地址」确认它指向成绩服务，别指向网页` +
          localServerHint(this.baseUrl),
        res.status,
      );
    }

    return payload as T;
  }

  /** 注册前先给邮箱发验证码 */
  async sendRegisterCode(email: string): Promise<string> {
    const res = await this.request<{ message?: string }>('/register/send-code', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    return res.message ?? '验证码已经发到邮箱里了，15 分钟内有效。';
  }

  async register(email: string, password: string, code: string): Promise<AccountUser> {
    const res = await this.request<{ token: string; user: AccountUser }>('/register', {
      method: 'POST',
      // 同时带 username：老服务端只认这个字段名；新服务端会忽略它
      body: JSON.stringify({ email, username: email, password, code }),
    });
    this.user = res.user;
    this.store(res.token);
    return res.user;
  }

  async login(identifier: string, password: string): Promise<AccountUser> {
    const res = await this.request<{ token: string; user: AccountUser }>('/login', {
      method: 'POST',
      // identifier 可能是邮箱，也可能是老账号的用户名；两个字段一起发给新旧服务端
      body: JSON.stringify({ email: identifier, username: identifier, password }),
    });
    this.user = res.user;
    this.store(res.token);
    return res.user;
  }

  /** 绑定邮箱前先往新邮箱发验证码（要密码确认是本人在操作） */
  async sendBindCode(email: string, password: string): Promise<string> {
    const res = await this.request<{ message?: string }>(
      '/account/email/send-code',
      { method: 'POST', body: JSON.stringify({ email, password }) },
      true,
    );
    return res.message ?? '验证码已经发到邮箱里了，15 分钟内有效。';
  }

  /** 老账号绑定邮箱（新账号也可以用它换邮箱），需要密码 + 邮箱验证码 */
  async bindEmail(email: string, password: string, code: string): Promise<AccountUser> {
    const res = await this.request<{ user: AccountUser }>(
      '/account/email',
      { method: 'POST', body: JSON.stringify({ email, password, code }) },
      true,
    );
    this.user = res.user;
    this.onChange?.();
    return res.user;
  }

  /** 删除账号前，往账号绑定的邮箱发验证码 */
  async sendDeleteCode(): Promise<string> {
    const res = await this.request<{ message?: string }>(
      '/account/delete/send-code',
      { method: 'POST' },
      true,
    );
    return res.message ?? '验证码已经发到邮箱里了，15 分钟内有效。';
  }

  /** 用邮箱验证码删除账号；成功后本地登录态一起清掉 */
  async deleteAccount(code: string): Promise<string> {
    const res = await this.request<{ message?: string }>(
      '/account/delete',
      { method: 'POST', body: JSON.stringify({ code }) },
      true,
    );
    this.store(null);
    return res.message ?? '账号已删除，云端成绩和登录状态都清掉了。';
  }

  /** 发重置验证码；服务器不区分邮箱是否存在，回复同一句话 */
  async forgotPassword(email: string): Promise<string> {
    const res = await this.request<{ message?: string }>('/password/forgot', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    return res.message ?? '如果这个邮箱注册过，验证码已经发到邮箱里了。';
  }

  /** 用邮箱 + 验证码 + 新密码重置；成功后所有旧登录态都会失效 */
  async resetPassword(email: string, code: string, password: string): Promise<string> {
    const res = await this.request<{ message?: string }>('/password/reset', {
      method: 'POST',
      body: JSON.stringify({ email, code, password }),
    });
    return res.message ?? '密码已重置，请用新密码登录。';
  }

  async logout(): Promise<void> {
    if (this.token) {
      try {
        await this.request<void>('/logout', { method: 'POST' }, true);
      } catch {
        // 服务器没开也无所谓，本地登出就是了
      }
    }
    this.store(null);
  }

  /** 用本机存的 token 换回用户信息和云端成绩 */
  async me(): Promise<{ user: AccountUser; scores: Record<string, ScoreRecord> }> {
    const res = await this.request<{ user: AccountUser; scores: Record<string, ScoreRecord> }>(
      '/me',
      {},
      true,
    );
    this.user = res.user;
    this.onChange?.();
    return res;
  }

  async uploadScore(chartId: string, record: ScoreRecord): Promise<ScoreUploadResult> {
    return this.request<ScoreUploadResult>(`/scores/${encodeURIComponent(chartId)}`, {
      method: 'PUT',
      body: JSON.stringify(record),
    }, true);
  }

  async scores(): Promise<Record<string, ScoreRecord>> {
    const res = await this.request<{ scores: Record<string, ScoreRecord> }>('/scores', {}, true);
    return res.scores;
  }
}

export const account = new AccountSession();
