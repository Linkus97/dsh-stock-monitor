import { fetchJson } from './http.mjs';

const SUGGEST_TOKEN = 'D43BF722C8E33BDC906FB84D85E326E8';

function parseQuantity(rest) {
  const s = String(rest || '').trim();
  if (!s) return null;
  let m = s.match(/^(.+?)[ \t，,]+(\d+)\s*(股|手)?$/);
  if (m) {
    const n = Number(m[2]);
    return { query: m[1].trim(), quantity: m[3] === '手' ? n * 100 : n };
  }
  m = s.match(/^(.+?[^\d\s])(\d+)\s*(股|手)$/);
  if (m) {
    const n = Number(m[2]);
    return { query: m[1].trim(), quantity: m[3] === '手' ? n * 100 : n };
  }
  return null;
}

function roundCost(v) {
  return Math.round(Number(v) * 1e8) / 1e8;
}

function fmtCost(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  return n.toFixed(4).replace(/\.?0+$/, '');
}

export function parseCommandLine(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return null;
  text = text
    .replace(/\[CQ:[^\]]*\]/g, ' ')
    .replace(/^(?:@\S+\s*)+/, '')
    .replace(/^(?:请|麻烦|帮我|给我|请你)\s*/, '')
    .trim();
  text = text.replace(/^[/／]\s*/, '').replace(/^股票\s*/, '').trim();
  text = text.replace(/[。.!！,，;；~～]+$/, '').trim();
  if (!text) return null;

  let m = text.match(/^(?:把|将)?\s*(.+?)\s*(?:加入|加到|放到|设为)\s*(?:关注|自选)$/);
  if (m) return { action: 'add_watch', query: m[1].trim() };
  m = text.match(/^(?:把|将)?\s*(.+?)\s*(?:加入|加到|放到|设为)\s*(?:持仓|持股)$/);
  if (m) return { action: 'set_holding', query: m[1].trim(), quantity: null };

  m = text.match(/^(?:持仓成本|成本价|成本)\s*[:：]?\s*(.+)$/);
  if (m) {
    const rest = m[1].trim();
    const cost = rest.match(/^(.+?)[ \t，,]+(\d+(?:\.\d+)?)\s*(?:元|块)?$/);
    if (cost) {
      return { action: 'set_cost', query: cost[1].trim(), cost: Number(cost[2]) };
    }
    return { action: 'ask_cost', query: rest };
  }

  m = text.match(/^(?:增加持仓|加仓|增持)\s*[:：]?\s*(.+)$/);
  if (m) {
    const rest = m[1].trim();
    const cost = rest.match(
      /^(.*?)[\s，,]*(?:成本价|成本价格|成本)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:元(?:\/股)?|块)?$/
    );
    if (!cost) return { action: 'ask_increase_holding', query: rest };
    const qty = parseQuantity(cost[1].trim());
    if (!qty) return { action: 'ask_increase_holding', query: rest };
    return {
      action: 'increase_holding',
      query: qty.query,
      quantity: qty.quantity,
      cost: Number(cost[2]),
    };
  }

  m = text.match(/^(?:减少持仓|减仓|减持)\s*[:：]?\s*(.+)$/);
  if (m) {
    const rest = m[1].trim();
    const qty = parseQuantity(rest);
    if (!qty) return { action: 'ask_decrease_holding', query: rest };
    return { action: 'decrease_holding', query: qty.query, quantity: qty.quantity };
  }

  m = text.match(/^(?:持仓数量|持股数量|持仓|持股|仓位|添加持仓|加持仓)\s*[:：]?\s*(.+)$/);
  if (m) {
    const rest = m[1].trim();
    const isQtyPrefix = /^(?:持仓数量|持股数量)/.test(text);
    const qty = parseQuantity(rest);
    if (qty) return { action: 'set_holding', query: qty.query, quantity: qty.quantity };
    if (isQtyPrefix) return { action: 'ask_quantity', query: rest };
    return { action: 'set_holding', query: rest, quantity: null };
  }

  m = text.match(/^(?:添加关注|加关注|加入关注|关注|添加自选|加自选|自选)\s*[:：]?\s*(.+)$/);
  if (m) return { action: 'add_watch', query: m[1].trim() };

  return null;
}

export function parseCommands(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => parseCommandLine(line))
    .filter(Boolean);
}

function isAShareRow(row) {
  const code = String(row?.Code ?? '');
  if (!/^\d{6}$/.test(code)) return false;
  const type = String(row?.SecurityTypeName ?? '');
  return row?.Classify === 'AStock' || ['沪A', '深A', '京A', '北A', '科创板'].includes(type);
}

export async function resolveStock(query) {
  const q = String(query ?? '')
    .replace(/[（(].*?[)）]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!q) return { error: '股票名称或代码为空' };
  const codeMatch = q.match(/(\d{6})/);
  const input = codeMatch ? codeMatch[1] : q;
  const url =
    'https://searchapi.eastmoney.com/api/suggest/get?input=' +
    encodeURIComponent(input) +
    '&type=14&token=' +
    SUGGEST_TOKEN +
    '&count=10';
  let payload;
  try {
    payload = await fetchJson(url, {
      timeoutMs: 15000,
      retries: 1,
      hostGapMs: 250,
      referer: 'https://quote.eastmoney.com/',
    });
  } catch (error) {
    return { error: `查询股票失败：${error?.message || error}` };
  }
  const rows = Array.isArray(payload?.QuotationCodeTable?.Data)
    ? payload.QuotationCodeTable.Data
    : [];
  const valid = rows.filter(isAShareRow);
  let chosen = null;
  if (codeMatch) {
    chosen = valid.find((r) => String(r.Code) === codeMatch[1]) || null;
  } else {
    const exact = valid.filter((r) => String(r.Name) === q);
    if (exact.length) chosen = exact[0];
    else if (valid.length === 1) chosen = valid[0];
  }
  if (!chosen) {
    if (valid.length > 1) {
      const suggestions = valid
        .slice(0, 4)
        .map((r) => `${r.Name}(${r.Code})`)
        .join('、');
      return { error: `有多个匹配：${suggestions}，请用6位代码` };
    }
    return { error: `没找到A股个股：${q}` };
  }
  const code = String(chosen.Code);
  const name = String(chosen.Name);
  const secid = String(chosen.QuoteID || `${chosen.MktNum}.${code}`);
  return { code, name, secid };
}

export function applyStockCommand(rawConfig, command, stock) {
  if (!command) return { changed: false, reply: '' };
  if (command.action === 'ask_quantity') {
    return {
      changed: false,
      reply: `请带上持仓数量，例如：持仓数量 ${command.query} 500股`,
    };
  }
  if (command.action === 'ask_cost') {
    return {
      changed: false,
      reply: `请带上成本价，例如：成本 ${command.query} 123.45`,
    };
  }
  if (command.action === 'ask_increase_holding') {
    return {
      changed: false,
      reply: '格式：增加持仓 股票代码 数量股 成本价 xxx；例如：增加持仓 600519 100股 成本价 1500.25',
    };
  }
  if (command.action === 'ask_decrease_holding') {
    return {
      changed: false,
      reply: '格式：减少持仓 股票代码 数量股；例如：减少持仓 600519 100股',
    };
  }
  if (!stock?.code) return { changed: false, reply: '' };
  if (!Array.isArray(rawConfig.stocks)) rawConfig.stocks = [];
  const list = rawConfig.stocks;
  const existing = list.find((s) => String(s.code) === String(stock.code));
  const label = `${stock.name}(${stock.code})`;

  if (command.action === 'set_cost') {
    if (!Number.isFinite(command.cost) || command.cost <= 0 || command.cost > 1000000) {
      return { changed: false, reply: `成本价无效：${command.cost}，请用正数（元/股）` };
    }
    if (!existing) {
      return {
        changed: false,
        reply: `未找到持仓：${label}，请先发“持仓 ${stock.code} 数量股”`,
      };
    }
    if (!existing.holding) {
      return { changed: false, reply: `${label} 目前在关注中，请先设为持仓再设置成本` };
    }
    const oldCost = Number(existing.cost);
    if (Number.isFinite(oldCost) && Math.abs(oldCost - command.cost) < 1e-9) {
      return { changed: false, reply: `成本价未变：${label} ${command.cost}元/股` };
    }
    existing.cost = command.cost;
    return { changed: true, reply: `已设置成本价：${label} ${command.cost}元/股` };
  }

  if (command.action === 'increase_holding') {
    if (!Number.isInteger(command.quantity) || command.quantity <= 0 || command.quantity > 1000000000) {
      return { changed: false, reply: `持仓数量无效：${command.quantity}，请用正整数（1手=100股）` };
    }
    if (!Number.isFinite(command.cost) || command.cost <= 0 || command.cost > 1000000) {
      return { changed: false, reply: `成本价无效：${command.cost}，请用正数（元/股）` };
    }
    if (!existing) {
      list.push({
        key: `holding_${stock.code}`,
        name: stock.name,
        code: stock.code,
        secid: stock.secid,
        holding: true,
        quantity: command.quantity,
        cost: command.cost,
      });
      return {
        changed: true,
        reply: `已增加持仓：${label} ${command.quantity}股，成本价 ${fmtCost(command.cost)}元/股`,
      };
    }
    if (!existing.holding) {
      existing.holding = true;
      existing.quantity = command.quantity;
      existing.cost = command.cost;
      return {
        changed: true,
        reply: `已从关注改为持仓：${label} ${command.quantity}股，成本价 ${fmtCost(command.cost)}元/股`,
      };
    }
    const oldQty = Number(existing.quantity);
    const oldCost = Number(existing.cost);
    const hasQty = Number.isFinite(oldQty) && oldQty > 0;
    if (hasQty && !(Number.isFinite(oldCost) && oldCost > 0)) {
      return {
        changed: false,
        reply: `现有持仓 ${label} 有 ${oldQty}股但没有成本价，请先发“成本 ${stock.code} 当前成本价”再增加`,
      };
    }
    if (!hasQty) {
      existing.quantity = command.quantity;
      existing.cost = command.cost;
      return {
        changed: true,
        reply: `已增加持仓：${label} ${command.quantity}股，成本价 ${fmtCost(command.cost)}元/股`,
      };
    }
    const newQty = oldQty + command.quantity;
    const newCost = roundCost((oldQty * oldCost + command.quantity * command.cost) / newQty);
    existing.quantity = newQty;
    existing.cost = newCost;
    return {
      changed: true,
      reply: `已增加持仓：${label} +${command.quantity}股，本次成本价 ${fmtCost(command.cost)}元/股；现持仓 ${newQty}股，平均成本 ${fmtCost(newCost)}元/股`,
    };
  }

  if (command.action === 'decrease_holding') {
    if (!Number.isInteger(command.quantity) || command.quantity <= 0 || command.quantity > 1000000000) {
      return { changed: false, reply: `持仓数量无效：${command.quantity}，请用正整数（1手=100股）` };
    }
    if (!existing || !existing.holding) {
      return { changed: false, reply: `未找到持仓：${label}` };
    }
    const oldQty = Number(existing.quantity);
    if (!(oldQty > 0)) {
      return { changed: false, reply: `${label} 还没有持仓数量，无法减少` };
    }
    if (command.quantity > oldQty) {
      return { changed: false, reply: `减少数量超过当前持仓：${label} 只有 ${oldQty}股` };
    }
    if (command.quantity === oldQty) {
      list.splice(list.indexOf(existing), 1);
      return { changed: true, reply: `已清仓并移出持仓：${label} ${oldQty}股` };
    }
    existing.quantity = oldQty - command.quantity;
    const costText = Number(existing.cost) > 0 ? `，成本价 ${fmtCost(existing.cost)}元/股` : '';
    return {
      changed: true,
      reply: `已减少持仓：${label} -${command.quantity}股；现持仓 ${existing.quantity}股${costText}`,
    };
  }

  if (command.action === 'add_watch') {
    if (existing?.holding) {
      return { changed: false, reply: `已在持仓中：${label}` };
    }
    if (existing) {
      return { changed: false, reply: `已在关注中：${label}` };
    }
    list.push({
      key: `manual_${stock.code}`,
      name: stock.name,
      code: stock.code,
      secid: stock.secid,
      holding: false,
    });
    return { changed: true, reply: `已加入关注：${label}` };
  }

  if (command.action === 'set_holding') {
    if (command.quantity !== null && command.quantity !== undefined) {
      if (!Number.isInteger(command.quantity) || command.quantity <= 0 || command.quantity > 1000000000) {
        return { changed: false, reply: `持仓数量无效：${command.quantity}，请用正整数（1手=100股）` };
      }
    }
    const qty = command.quantity ?? null;
    if (!existing) {
      const entry = {
        key: `holding_${stock.code}`,
        name: stock.name,
        code: stock.code,
        secid: stock.secid,
        holding: true,
      };
      if (qty !== null) entry.quantity = qty;
      list.push(entry);
      return {
        changed: true,
        reply: qty
          ? `已添加持仓：${label} ${qty}股`
          : `已标记持仓：${label}；可以用“持仓数量 ${stock.code} 500股”补数量`,
      };
    }
    const wasHolding = Boolean(existing.holding);
    const oldQty = existing.quantity;
    existing.holding = true;
    existing.name = existing.name || stock.name;
    existing.code = existing.code || stock.code;
    existing.secid = existing.secid || stock.secid;
    if (qty !== null) existing.quantity = qty;
    if (!wasHolding) {
      return {
        changed: true,
        reply: qty
          ? `已从关注改为持仓：${label} ${qty}股`
          : `已从关注改为持仓：${label}；可以用“持仓数量 ${stock.code} 500股”补数量`,
      };
    }
    if (qty === null) {
      return {
        changed: false,
        reply: existing.quantity
          ? `已在持仓：${label}，数量 ${existing.quantity}股`
          : `已在持仓：${label}；还没有数量，可以发“持仓数量 ${stock.code} 500股”`,
      };
    }
    if (oldQty === qty) {
      return { changed: false, reply: `持仓数量未变：${label} ${qty}股` };
    }
    return { changed: true, reply: `已更新持仓数量：${label} ${qty}股` };
  }

  return { changed: false, reply: '' };
}
