import { fetchJson } from './http.mjs';

const SUGGEST_TOKEN = 'D43BF722C8E33BDC906FB84D85E326E8';

function roundCost(v) {
  return Math.round(Number(v) * 1e8) / 1e8;
}

export function fmtCost(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  return n.toFixed(4).replace(/\.?0+$/, '');
}

function validQuantity(q) {
  return Number.isInteger(q) && q > 0 && q <= 1000000000;
}

function validCost(c) {
  return Number.isFinite(c) && c > 0 && c <= 1000000;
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
        reply: `${label} 还不是持仓；先说“${stock.name}持仓500股”`,
      };
    }
    if (!existing.holding) {
      return { changed: false, reply: `${label} 目前只是关注；先说“${stock.name}持仓500股”` };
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
        reply: `${label} 已有 ${oldQty}股但没记成本，算不了均价；先说“${stock.name}成本 xx”`,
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
      return { changed: true, reply: `已清仓：${label} ${oldQty}股，不再跟踪；想继续盯就说“关注${stock.name}”` };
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
      return { changed: false, reply: `${label} 是持仓，一直在盯着` };
    }
    if (existing) {
      return { changed: false, reply: `${label} 已经在关注了` };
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
          : `已标记持仓：${label}`,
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
          : `已从关注改为持仓：${label}`,
      };
    }
    if (qty === null) {
      return {
        changed: false,
        reply: existing.quantity
          ? `已在持仓：${label}，数量 ${existing.quantity}股`
          : `已在持仓：${label}，还没记数量`,
      };
    }
    if (oldQty === qty) {
      return { changed: false, reply: `持仓数量未变：${label} ${qty}股` };
    }
    return { changed: true, reply: `已更新持仓数量：${label} ${qty}股` };
  }

  if (command.action === 'remove_watch') {
    if (!existing) return { changed: false, reply: `${label} 本来就不在关注里` };
    if (existing.holding) {
      return { changed: false, reply: `${label} 是持仓，清仓了跟我说“${stock.name}清仓了”` };
    }
    list.splice(list.indexOf(existing), 1);
    return { changed: true, reply: `已取消关注：${label}` };
  }

  if (command.action === 'clear_holding') {
    if (!existing || !existing.holding) return { changed: false, reply: `没有 ${label} 的持仓` };
    const oldQty = Number(existing.quantity);
    list.splice(list.indexOf(existing), 1);
    const qtyText = oldQty > 0 ? ` ${oldQty}股` : '';
    return { changed: true, reply: `已清仓：${label}${qtyText}，不再跟踪；想继续盯就说“关注${stock.name}”` };
  }

  if (command.action === 'set_position') {
    if (!validQuantity(command.quantity)) {
      return { changed: false, reply: `持仓数量无效：${command.quantity}，请用正整数（1手=100股）` };
    }
    if (!validCost(command.cost)) {
      return { changed: false, reply: `成本价无效：${command.cost}，请用正数（元/股）` };
    }
    const text = `${label} ${command.quantity}股，成本 ${fmtCost(command.cost)}元`;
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
      return { changed: true, reply: `已记下持仓：${text}` };
    }
    if (existing.holding && Number(existing.quantity) === command.quantity && Number(existing.cost) === command.cost) {
      return { changed: false, reply: `持仓没变：${text}` };
    }
    const was = existing.holding ? '已更新持仓' : '已从关注改为持仓';
    existing.holding = true;
    existing.quantity = command.quantity;
    existing.cost = command.cost;
    return { changed: true, reply: `${was}：${text}` };
  }

  return { changed: false, reply: '' };
}
