import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_HISTORY_COUNT = 100;

function readText(file) {
  let value = fs.readFileSync(file, 'utf8');
  if (value.charCodeAt(0) === 0xfeff) value = value.slice(1);
  return value;
}

function readJson(file) {
  return JSON.parse(readText(file));
}

function addDir(candidates, raw) {
  const value = String(raw || '').trim();
  if (!value) return;
  const resolved = path.resolve(value);
  for (const candidate of [
    resolved,
    path.join(resolved, 'app'),
    path.dirname(resolved),
    path.join(path.dirname(resolved), 'app'),
  ]) {
    if (!candidates.includes(candidate)) candidates.push(candidate);
  }
}

export function snowLumaDirCandidates(qq = {}) {
  const candidates = [];
  addDir(candidates, qq.snowlumaDir);
  addDir(candidates, qq.snowlumaHome);
  addDir(candidates, process.env.SNOWLUMA_DIR);
  addDir(candidates, process.env.SNOWLUMA_HOME);
  return candidates;
}

function requireQQ(value, label) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`无效的 ${label}：${text || '(空)'}`);
  }
  return text;
}

function normalizeHost(host) {
  const value = String(host || '127.0.0.1').trim();
  if (!value || value === '0.0.0.0' || value === '::') return '127.0.0.1';
  return value;
}

function httpEndpoint(host, port) {
  const normalized = normalizeHost(host);
  const bracketed = normalized.includes(':') && !normalized.startsWith('[')
    ? `[${normalized}]`
    : normalized;
  return `http://${bracketed}:${port}`;
}

function resolveOneBotConfigFile(qq, botQQ) {
  const homes = snowLumaDirCandidates(qq);
  if (!homes.length) {
    throw new Error(
      '未配置 SnowLuma 目录：请填写 qq.snowlumaDir（SnowLuma 根目录），或设置环境变量 SNOWLUMA_DIR。'
    );
  }
  const errors = [];
  for (const home of homes) {
    const file = path.join(home, 'config', `onebot_${botQQ}.json`);
    if (!fs.existsSync(file)) continue;
    try {
      const parsed = readJson(file);
      const servers = parsed?.networks?.httpServers;
      if (!Array.isArray(servers) || servers.length === 0) {
        errors.push(`${file} 中没有 httpServers`);
        continue;
      }
      const server =
        servers.find((item) => String(item?.name || '') === 'http-default') || servers[0];
      const port = Number(server?.port);
      const token = String(server?.accessToken || '').trim();
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        errors.push(`${file} 的 HTTP 端口无效`);
        continue;
      }
      if (!token) {
        errors.push(`${file} 中没有 HTTP accessToken`);
        continue;
      }
      return {
        botQQ,
        baseUrl: httpEndpoint(server?.host, port),
        token,
        file,
        host: normalizeHost(server?.host),
        port,
        source: 'snowluma-config',
      };
    } catch (error) {
      errors.push(`${file}: ${error?.message || error}`);
    }
  }
  throw new Error(
    `找不到 SnowLuma 账号 ${botQQ} 的 OneBot HTTP 配置（应位于 <SnowLuma>/config/onebot_${botQQ}.json）。` +
      (errors.length ? ` ${errors.join('；')}` : '')
  );
}

/**
 * 解析要使用的 QQ 账号连接。优先使用显式 httpUrl + 令牌文件；
 * 否则按 qq.botQQ 从 SnowLuma 的 per-account 配置里找到对应 OneBot HTTP 端口和令牌。
 */
export function resolveSnowLumaAccount(config = {}) {
  const qq = config.qq || {};
  const botQQ = requireQQ(qq.botQQ, 'qq.botQQ');
  const explicitUrl = String(qq.httpUrl || '').trim();
  let explicitToken = String(qq.accessToken || '').trim();
  if (!explicitToken && qq.accessTokenFile) {
    try {
      explicitToken = readText(path.resolve(String(qq.accessTokenFile))).trim();
    } catch (error) {
      throw new Error(`读取 OneBot 访问令牌失败：${error?.message || error}`);
    }
  }
  if (explicitUrl) {
    if (!explicitToken) {
      throw new Error('配置了 qq.httpUrl 时必须同时配置 qq.accessTokenFile 或 qq.accessToken');
    }
    return {
      botQQ,
      baseUrl: explicitUrl.replace(/\/+$/, ''),
      token: explicitToken,
      file: qq.accessTokenFile ? path.resolve(String(qq.accessTokenFile)) : null,
      host: null,
      port: null,
      source: 'config',
    };
  }
  return resolveOneBotConfigFile(qq, botQQ);
}

function onebotError(action, body, fallback) {
  const wording = String(body?.wording ?? body?.message ?? '').trim();
  return new Error(
    `SnowLuma 动作 ${action} 失败：${wording || fallback || `retcode=${body?.retcode ?? '?'}`}`
  );
}

export async function snowLumaRequest(account, action, params = {}, options = {}) {
  const url = `${String(account.baseUrl || '').replace(/\/+$/, '')}/${action}`;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${account.token}`,
      },
      body: JSON.stringify(params ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`连接 SnowLuma OneBot HTTP 失败（${url}）：${error?.message || error}`);
  }
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {}
  if (!response.ok) {
    throw new Error(
      `SnowLuma 动作 ${action} HTTP ${response.status}：${body?.wording || body?.message || text.slice(0, 200)}`
    );
  }
  if (!body || body.status !== 'ok' || Number(body.retcode) !== 0) {
    throw onebotError(action, body, text.slice(0, 300));
  }
  return body.data;
}

export function extractOneBotMessageText(raw = {}) {
  const message = raw.message;
  if (typeof message === 'string') return message;
  if (Array.isArray(message)) {
    const text = message
      .map((segment) => {
        if (typeof segment === 'string') return segment;
        if (segment?.type === 'text') return String(segment?.data?.text ?? '');
        return '';
      })
      .join('');
    if (text) return text;
  }
  return typeof raw.raw_message === 'string' ? raw.raw_message : '';
}

/**
 * 把 SnowLuma 好友历史消息转成 commands.mjs 使用的统一形状。
 * 入站消息与机器人自己发出的消息都会保留，调用方按 sender 过滤。
 */
export function normalizeOneBotMessage(raw, { botQQ, ownerQQ } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const senderId = String(
    raw.sender?.user_id ?? raw.user_id ?? raw.sender_id ?? raw.from ?? ''
  ).trim();
  const timeSec = Number(raw.time);
  const time = Number.isFinite(timeSec) && timeSec > 0 ? timeSec * 1000 : 0;
  const seq = Number(raw.message_seq);
  const id = raw.message_id ?? raw.real_id ?? (Number.isFinite(seq) ? seq : null);
  if (!senderId && !id) return null;
  const self = Boolean(botQQ) && senderId === String(botQQ);
  const owner = Boolean(ownerQQ) && senderId === String(ownerQQ) && !self;
  const text = extractOneBotMessageText(raw);
  return {
    messageId: id == null ? `${seq ?? ''}-${time}` : String(id),
    seq: Number.isFinite(seq) ? seq : 0,
    time,
    userId: senderId,
    isSelf: self,
    isOwner: owner,
    text,
    plain: text,
  };
}

function messageSegments(text) {
  return [{ type: 'text', data: { text: String(text ?? '') } }];
}

export async function createSnowLumaClient(config = {}) {
  const account = resolveSnowLumaAccount(config);
  const login = await snowLumaRequest(account, 'get_login_info', {});
  if (String(login?.user_id ?? '') !== account.botQQ) {
    throw new Error(
      `SnowLuma 账号校验失败：配置 qq.botQQ=${account.botQQ}，实际登录 ${login?.user_id ?? '(未知)'}。` +
        '请检查 qq.botQQ 是否与 onebot 配置、QQ 登录账号一致。'
    );
  }
  return {
    account,
    login,
    async sendPrivateMessage(userId, text) {
      const target = requireQQ(userId, 'QQ 接收者');
      return snowLumaRequest(account, 'send_private_msg', {
        user_id: Number(target),
        message: messageSegments(text),
      });
    },
    async sendGroupMessage(groupId, text) {
      const target = requireQQ(groupId, 'QQ 群号');
      return snowLumaRequest(account, 'send_group_msg', {
        group_id: Number(target),
        message: messageSegments(text),
      });
    },
    async getFriendMessages(userId, count = DEFAULT_HISTORY_COUNT) {
      const target = requireQQ(userId, 'QQ 好友');
      const limit = Math.max(1, Math.min(100, Number(count) || DEFAULT_HISTORY_COUNT));
      const data = await snowLumaRequest(account, 'get_friend_msg_history', {
        user_id: Number(target),
        count: limit,
      });
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      return messages
        .map((raw) => normalizeOneBotMessage(raw, { botQQ: account.botQQ, ownerQQ: target }))
        .filter(Boolean);
    },
    async getGroupMessages(groupId, { count = DEFAULT_HISTORY_COUNT, ownerQQ = null } = {}) {
      const target = requireQQ(groupId, 'QQ 群号');
      const limit = Math.max(1, Math.min(100, Number(count) || DEFAULT_HISTORY_COUNT));
      const data = await snowLumaRequest(account, 'get_group_msg_history', {
        group_id: Number(target),
        count: limit,
      });
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      return messages
        .map((raw) => normalizeOneBotMessage(raw, { botQQ: account.botQQ, ownerQQ }))
        .filter(Boolean);
    },
  };
}

export function messageIdFromSendResult(data) {
  const id = data?.message_id ?? data?.messageId ?? null;
  return id == null ? null : id;
}
