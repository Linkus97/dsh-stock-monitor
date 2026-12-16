import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  normalizeOneBotMessage,
  resolveSnowLumaAccount,
} from '../lib/snowluma.mjs';
import {
  fetchGroupMessages,
  fetchOwnerMessages,
  sendQQ,
} from '../lib/qq.mjs';

const BOT = '1000000001';
const OWNER = '2000000001';
const GROUP = '3000000001';
const OPERATOR = '4000000001';
const TOKEN = 'test-http-token';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T0 = 1797382774;

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk.toString('utf8');
  return body ? JSON.parse(body) : {};
}

function historyMessage({ id, seq, time, text, userId = Number(OWNER) }) {
  return {
    time,
    message_id: id,
    message_seq: seq,
    user_id: userId,
    sender: { user_id: userId },
    raw_message: text,
    message: [{ type: 'text', data: { text } }],
  };
}

async function startFakeOneBot({ loginId = BOT } = {}) {
  const requests = [];
  const privateHistory = [];
  const groupHistory = [];
  const server = http.createServer(async (req, res) => {
    const action = String(req.url || '').replace(/^\/+/, '');
    const body = await readBody(req);
    requests.push({
      action,
      body,
      authorization: req.headers.authorization || '',
    });
    const respond = (data) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data }));
    };
    if (action === 'get_login_info') {
      respond({ user_id: Number(loginId), nickname: '测试机器人' });
      return;
    }
    if (action === 'send_private_msg' || action === 'send_group_msg') {
      respond({ message_id: requests.length });
      return;
    }
    if (action === 'get_friend_msg_history') {
      respond({ messages: privateHistory });
      return;
    }
    if (action === 'get_group_msg_history') {
      respond({ messages: groupHistory });
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'failed', retcode: 404, wording: 'unknown action' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    privateHistory,
    groupHistory,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function snowLumaConfig(baseUrl, overrides = {}) {
  return {
    qq: {
      transport: 'snowluma',
      botQQ: BOT,
      httpUrl: baseUrl,
      accessToken: TOKEN,
      groups: [],
      ...overrides.qq,
    },
    commands: {
      ownerQQ: OWNER,
      ...overrides.commands,
    },
  };
}

function seedStockNames(home) {
  fs.mkdirSync(path.join(home, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(home, 'data', 'stock-names.json'),
    JSON.stringify({
      updatedAt: Date.now(),
      stocks: [
        { code: '600519', name: '贵州茅台' },
        { code: '300750', name: '宁德时代' },
        { code: '603986', name: '兆易创新' },
      ],
    })
  );
}

async function runCommands(home) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'commands.mjs')], {
      cwd: home,
      env: {
        ...process.env,
        STOCK_MONITOR_HOME: home,
        STOCK_MONITOR_CONFIG: path.join(home, 'config.json'),
        STOCK_QQ_STATE_FILE: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('resolves a SnowLuma account by QQ number from onebot_<uin>.json', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-stock-monitor-snowluma-'));
  try {
    fs.mkdirSync(path.join(home, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'config', `onebot_${BOT}.json`),
      JSON.stringify({
        networks: {
          httpServers: [
            { name: 'http-default', host: '127.0.0.1', port: 4010, accessToken: TOKEN },
          ],
        },
      })
    );
    const account = resolveSnowLumaAccount({
      qq: { botQQ: BOT, snowlumaDir: home },
    });
    assert.equal(account.botQQ, BOT);
    assert.equal(account.baseUrl, 'http://127.0.0.1:4010');
    assert.equal(account.token, TOKEN);
    assert.equal(account.source, 'snowluma-config');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('normalizes inbound and self messages from SnowLuma history', () => {
  const inbound = normalizeOneBotMessage(
    historyMessage({
      id: 63593058,
      seq: 1,
      time: T0,
      text: '增加持仓 603986 100股 成本价 230',
    }),
    { botQQ: BOT, ownerQQ: OWNER }
  );
  assert.equal(inbound.messageId, '63593058');
  assert.equal(inbound.time, T0 * 1000);
  assert.equal(inbound.userId, OWNER);
  assert.equal(inbound.isOwner, true);
  assert.equal(inbound.isSelf, false);
  assert.equal(inbound.text, '增加持仓 603986 100股 成本价 230');

  const self = normalizeOneBotMessage(
    historyMessage({
      id: 1498328173,
      seq: 10,
      time: T0,
      text: '收到',
      userId: Number(BOT),
    }),
    { botQQ: BOT, ownerQQ: OWNER }
  );
  assert.equal(self.isSelf, true);
  assert.equal(self.isOwner, false);
});

test('sends private and group reports through the specified SnowLuma QQ account', async () => {
  const fake = await startFakeOneBot();
  try {
    const config = snowLumaConfig(fake.baseUrl, {
      qq: { groups: [{ id: GROUP, name: '测试群' }] },
    });
    const result = await sendQQ(config, { title: '测试', body: '正文' });
    assert.equal(result.ok, true);
    assert.equal(result.transport, 'snowluma');
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].ok, true);
    const login = fake.requests.find((item) => item.action === 'get_login_info');
    assert.equal(login.authorization, `Bearer ${TOKEN}`);
    const privateRequest = fake.requests.find((item) => item.action === 'send_private_msg');
    assert.equal(privateRequest.body.user_id, Number(OWNER));
    assert.equal(privateRequest.body.message[0].data.text, '【测试】\n正文');
    const groupRequest = fake.requests.find((item) => item.action === 'send_group_msg');
    assert.equal(groupRequest.body.group_id, Number(GROUP));
    assert.equal(groupRequest.body.message[0].data.text, '【测试】\n正文');
  } finally {
    await fake.close();
  }
});

test('reads private and group history through the specified SnowLuma QQ account', async () => {
  const fake = await startFakeOneBot();
  fake.privateHistory.push(historyMessage({ id: 1, seq: 1, time: T0, text: '私聊' }));
  fake.groupHistory.push(
    historyMessage({ id: 2, seq: 2, time: T0 + 1, text: '群聊', userId: Number(GROUP) })
  );
  try {
    const config = snowLumaConfig(fake.baseUrl);
    const privateMessages = await fetchOwnerMessages(config);
    const groupMessages = await fetchGroupMessages(config, GROUP);
    assert.equal(privateMessages.length, 1);
    assert.equal(privateMessages[0].text, '私聊');
    assert.equal(groupMessages.length, 1);
    assert.equal(groupMessages[0].text, '群聊');
    assert.equal(groupMessages[0].isOwner, false);
    const groupHistoryRequest = fake.requests.find((item) => item.action === 'get_group_msg_history');
    assert.equal(groupHistoryRequest.body.group_id, Number(GROUP));
  } finally {
    await fake.close();
  }
});

test('rejects a SnowLuma endpoint logged in as a different QQ account', async () => {
  const fake = await startFakeOneBot({ loginId: '999999999' });
  try {
    await assert.rejects(() => fetchOwnerMessages(snowLumaConfig(fake.baseUrl)), /账号校验失败/);
  } finally {
    await fake.close();
  }
});

test('commands.mjs answers the owner and group operator through SnowLuma', async () => {
  const fake = await startFakeOneBot();
  fake.privateHistory.push(historyMessage({ id: 1, seq: 1, time: T0, text: 'hi' }));
  fake.groupHistory.push(
    historyMessage({ id: 100, seq: 1, time: T0, text: 'hi' }),
    historyMessage({
      id: 101,
      seq: 2,
      time: T0 + 1,
      text: '普通群聊',
      userId: Number(OPERATOR),
    })
  );
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-stock-monitor-commands-'));
  try {
    seedStockNames(home);
    fs.writeFileSync(
      path.join(home, 'config.json'),
      JSON.stringify({
        qq: {
          transport: 'snowluma',
          botQQ: BOT,
          httpUrl: fake.baseUrl,
          accessToken: TOKEN,
          groups: [],
        },
        commands: {
          ownerQQ: OWNER,
          groups: [Number(GROUP)],
          groupOperators: [OPERATOR],
        },
        stocks: [],
      })
    );

    const first = await runCommands(home);
    assert.equal(first.code, 0, first.stderr || first.stdout);
    assert.equal(fake.requests.filter((item) => item.action === 'send_group_msg').length, 0);
    assert.ok(
      fs.existsSync(path.join(home, 'data', `commands-state-snowluma-${BOT}.json`))
    );
    assert.ok(
      fs.existsSync(
        path.join(home, 'data', `commands-state-snowluma-${BOT}.group-${GROUP}.json`)
      )
    );

    fake.privateHistory.push(
      historyMessage({ id: 2, seq: 2, time: T0 + 100, text: '查持仓' })
    );
    fake.groupHistory.push(
      historyMessage({ id: 102, seq: 3, time: T0 + 100, text: '帮助' }),
      historyMessage({
        id: 103,
        seq: 4,
        time: T0 + 101,
        text: '查持仓',
        userId: Number(OPERATOR),
      }),
      historyMessage({
        id: 104,
        seq: 5,
        time: T0 + 102,
        text: '帮助',
        userId: 111111111,
      })
    );
    const second = await runCommands(home);
    assert.equal(second.code, 0, second.stderr || second.stdout);

    const privateReceipts = fake.requests.filter((item) => item.action === 'send_private_msg');
    assert.equal(privateReceipts.length, 1);
    assert.equal(privateReceipts[0].body.user_id, Number(OWNER));
    assert.match(privateReceipts[0].body.message[0].data.text, /还没有记录持仓/);

    const groupReceipts = fake.requests.filter((item) => item.action === 'send_group_msg');
    assert.equal(groupReceipts.length, 2);
    assert.equal(groupReceipts[0].body.group_id, Number(GROUP));
    assert.match(groupReceipts[0].body.message[0].data.text, /直接说就行/);
    assert.equal(groupReceipts[1].body.group_id, Number(GROUP));
    assert.match(groupReceipts[1].body.message[0].data.text, /还没有记录持仓/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    await fake.close();
  }
});
