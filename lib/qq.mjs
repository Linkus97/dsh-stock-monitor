import fs from 'node:fs';
import {
  createSnowLumaClient,
  messageIdFromSendResult,
} from './snowluma.mjs';

export function qqTransportKind(config = {}) {
  const kind = String(config.qq?.transport || 'surfcore').trim().toLowerCase();
  if (kind === 'surfcore') return 'surfcore';
  if (kind === 'snowluma' || kind === 'onebot') return 'snowluma';
  throw new Error(`未知的 qq.transport：${kind}（支持 surfcore、snowluma）`);
}

function requireOwnerQQ(config) {
  const owner = String(config.commands?.ownerQQ || config.qq?.ownerQQ || '').trim();
  if (!owner) throw new Error('未配置 commands.ownerQQ');
  return owner;
}

function readConsoleToken(config) {
  const tokenFile = config.qq?.consoleTokenFile;
  if (!tokenFile) throw new Error('缺少 SurfCore 控制台令牌文件配置');
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  if (!token) throw new Error('SurfCore 控制台令牌为空');
  return token;
}

function groupIds(config) {
  return (Array.isArray(config.qq?.groups) ? config.qq.groups : [])
    .map((group) => String(group?.id ?? group ?? '').trim())
    .filter(Boolean);
}

function normalizeGroupId(value) {
  const id = String(value ?? '').trim();
  if (!/^\d+$/.test(id)) throw new Error(`无效的 QQ 群号：${id || '(空)'}`);
  return id;
}

async function surfCoreTestSend(config, { kind, id, message }) {
  const bridgeUrl = String(config.qq?.bridgeUrl || 'http://127.0.0.1:3100').replace(/\/+$/, '');
  const token = readConsoleToken(config);
  const res = await fetch(`${bridgeUrl}/api/test-send`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-console-token': token,
    },
    body: JSON.stringify({ kind, id: Number(id), message }),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return data;
}

export async function sendQQ(config, { title, body, skipOwner = false, skipGroups = false } = {}) {
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80) || '通知';
  const titlePrefix = `【${cleanTitle}】\n`;
  const maxChars = Number(config.qq?.maxChars || 3800);
  const bodyBudget = Math.max(500, maxChars - titlePrefix.length);
  let cleanBody = String(body || '').trim();
  if (cleanBody.length > bodyBudget) {
    cleanBody = cleanBody.slice(0, bodyBudget - 12) + '\n…(已截断)';
  }
  if (!cleanBody) throw new Error('推送正文为空');
  const groupText = titlePrefix + cleanBody;
  const groups = skipGroups ? [] : groupIds(config);

  if (qqTransportKind(config) === 'snowluma') {
    const owner = String(config.commands?.ownerQQ || config.qq?.ownerQQ || '').trim();
    if (!skipOwner && !owner) throw new Error('未配置 commands.ownerQQ');
    if (skipOwner && groups.length === 0) return { ok: true, transport: 'snowluma', groups: [] };

    const client = await createSnowLumaClient(config);
    let privateResult = null;
    if (!skipOwner) {
      const sent = await client.sendPrivateMessage(owner, titlePrefix + cleanBody);
      privateResult = {
        ok: true,
        transport: 'snowluma',
        messageId: messageIdFromSendResult(sent),
      };
    }

    const groupResults = [];
    for (const id of groups) {
      try {
        const sent = await client.sendGroupMessage(id, groupText);
        groupResults.push({
          id,
          ok: true,
          messageId: messageIdFromSendResult(sent),
        });
      } catch (error) {
        groupResults.push({ id, ok: false, error: error?.message || String(error) });
      }
    }
    return {
      ...(privateResult || { ok: true, transport: 'snowluma' }),
      groups: groupResults,
    };
  }

  const bridgeUrl = String(config.qq?.bridgeUrl || 'http://127.0.0.1:3100').replace(/\/+$/, '');
  const token = readConsoleToken(config);
  let data = null;
  if (!skipOwner) {
    const res = await fetch(bridgeUrl + (config.qq?.notifyPath || '/api/notify/owner'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-console-token': token,
      },
      body: JSON.stringify({ title: cleanTitle, message: cleanBody }),
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    try {
      data = JSON.parse(text);
    } catch {}
    if (!res.ok || !data?.ok) {
      throw new Error(`QQ 推送失败 HTTP ${res.status}: ${data?.error || text.slice(0, 300)}`);
    }
  }

  // 同时向配置里的白名单群发一份；群推送失败不回滚私聊，也不影响监控状态推进。
  const groupResults = [];
  for (const id of groups) {
    try {
      const groupRes = await fetch(
        bridgeUrl + (config.qq?.groupSendPath || '/api/test-send'),
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-console-token': token,
          },
          body: JSON.stringify({ kind: 'group', id: Number(id), message: groupText }),
          signal: AbortSignal.timeout(20000),
        }
      );
      const groupTextRes = await groupRes.text();
      let groupData = null;
      try {
        groupData = JSON.parse(groupTextRes);
      } catch {}
      if (!groupRes.ok || !groupData?.ok) {
        throw new Error(`HTTP ${groupRes.status}: ${groupData?.error || groupTextRes.slice(0, 200)}`);
      }
      groupResults.push({ id, ok: true, messageId: groupData.message_id ?? null });
    } catch (error) {
      groupResults.push({ id, ok: false, error: error?.message || String(error) });
    }
  }
  return { ...(data || { ok: true }), groups: groupResults };
}

export async function sendOwnerMessage(config, message) {
  const owner = requireOwnerQQ(config);
  if (qqTransportKind(config) === 'snowluma') {
    const client = await createSnowLumaClient(config);
    const sent = await client.sendPrivateMessage(owner, message);
    return { ok: true, transport: 'snowluma', messageId: messageIdFromSendResult(sent) };
  }

  return surfCoreTestSend(config, { kind: 'private', id: owner, message });
}

export async function sendGroupMessage(config, groupId, message) {
  const group = normalizeGroupId(groupId);
  if (qqTransportKind(config) === 'snowluma') {
    const client = await createSnowLumaClient(config);
    const sent = await client.sendGroupMessage(group, message);
    return { ok: true, transport: 'snowluma', messageId: messageIdFromSendResult(sent) };
  }
  return surfCoreTestSend(config, { kind: 'group', id: group, message });
}

/**
 * 读取 SurfCore 会话中的最近消息。会话不存在时返回 null，调用方据此跳过、
 * 不初始化游标，避免在状态文件尚未就绪时误把历史当新消息。
 */
function readSurfCoreConversation(config, key) {
  const stateFile = process.env.STOCK_QQ_STATE_FILE || config.commands?.surfcoreStateFile;
  if (!stateFile) throw new Error('未配置 commands.surfcoreStateFile');
  const text = fs.readFileSync(stateFile, 'utf8');
  let surf;
  try {
    surf = JSON.parse(text);
  } catch (error) {
    throw new Error(`解析 SurfCore 状态失败：${error?.message || error}`);
  }
  const conv = surf?.conversations?.[key];
  if (!conv) return null;
  return Array.isArray(conv.recentMessages) ? conv.recentMessages : [];
}

/**
 * 读取主人私聊消息。SurfCore 模式下读 social-v2 状态；SnowLuma 模式下用该 QQ
 * 账号自己的 OneBot HTTP 接口查询好友历史。两种模式都只返回消息列表，主人过滤
 * 仍由 commands.mjs 做。
 */
export async function fetchOwnerMessages(config, { count } = {}) {
  const owner = requireOwnerQQ(config);
  if (qqTransportKind(config) === 'snowluma') {
    const client = await createSnowLumaClient(config);
    const limit = count ?? config.qq?.historyCount;
    return client.getFriendMessages(owner, limit);
  }

  const key = config.commands?.conversationKey || `private:${owner}`;
  return readSurfCoreConversation(config, key);
}

/**
 * 读取指定群的最近消息。SnowLuma 直连模式查该账号的群历史；SurfCore 模式读
 * social-v2 中对应的 group:<群号> 会话。返回消息仍需由 commands.mjs 过滤发送者。
 */
export async function fetchGroupMessages(config, groupId, { count } = {}) {
  const group = normalizeGroupId(groupId);
  if (qqTransportKind(config) === 'snowluma') {
    const owner = requireOwnerQQ(config);
    const client = await createSnowLumaClient(config);
    const limit = count ?? config.qq?.historyCount;
    return client.getGroupMessages(group, { count: limit, ownerQQ: owner });
  }
  return readSurfCoreConversation(config, `group:${group}`);
}
