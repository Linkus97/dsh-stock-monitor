import fs from 'node:fs';

export async function sendQQ(config, { title, body, skipOwner = false, skipGroups = false } = {}) {
  const bridgeUrl = String(config.qq?.bridgeUrl || 'http://127.0.0.1:3100').replace(/\/+$/, '');
  const tokenFile = config.qq?.consoleTokenFile;
  if (!tokenFile) throw new Error('未配置 surfcore 控制台令牌文件路径');
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  if (!token) throw new Error('surfcore 控制台令牌为空');

  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80) || '通知';
  const titlePrefix = `【${cleanTitle}】\n`;
  const maxChars = Number(config.qq?.maxChars || 3800);
  const bodyBudget = Math.max(500, maxChars - titlePrefix.length);
  let cleanBody = String(body || '').trim();
  if (cleanBody.length > bodyBudget) {
    cleanBody = cleanBody.slice(0, bodyBudget - 12) + '\n…(已截断)';
  }
  if (!cleanBody) throw new Error('推送正文为空');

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
  const groups = skipGroups ? [] : Array.isArray(config.qq?.groups) ? config.qq.groups : [];
  const groupResults = [];
  const groupText = titlePrefix + cleanBody;
  for (const g of groups) {
    const id = String(g?.id ?? g ?? '').trim();
    if (!id) continue;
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
