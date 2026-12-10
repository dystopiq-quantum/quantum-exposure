import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanExposure, resolveRpcUrl, formatEther } from '../src/scan.mjs';

const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
const UNEXPOSED = '0x3333333333333333333333333333333333333333';

const BLOCKS = {
  0: { transactions: [] },
  1: { transactions: [{ from: ALICE, to: BOB }] },
  2: { transactions: [{ from: ALICE, to: UNEXPOSED }, { from: BOB, to: ALICE }] },
  3: { transactions: [] },
};

const BALANCES = {
  [ALICE]: '0xde0b6b3a7640000',
  [BOB]: '0x6f05b59d3b20000',
  [UNEXPOSED]: '0x56bc75e2d63100000',
};

function startMockRpc() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const { id, method, params } = JSON.parse(body);
        let result = null;
        if (method === 'eth_blockNumber') result = '0x3';
        else if (method === 'eth_getBlockByNumber') result = BLOCKS[Number(BigInt(params[0]))] || { transactions: [] };
        else if (method === 'eth_getBalance') result = BALANCES[params[0].toLowerCase()] || '0x0';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

test('formatEther formats wei accurately', () => {
  assert.equal(formatEther(1500000000000000000n), '1.5');
  assert.equal(formatEther(0n), '0');
});

test('resolveRpcUrl requires env vars instead of hardcoded endpoints', () => {
  const prevH = process.env.HYPEREVM_RPC_URL;
  const prevE = process.env.ELYSIUM_RPC_URL;
  delete process.env.HYPEREVM_RPC_URL;
  delete process.env.ELYSIUM_RPC_URL;
  assert.throws(() => resolveRpcUrl({ chain: 'hyperevm' }), /HYPEREVM_RPC_URL/);
  assert.throws(() => resolveRpcUrl({ chain: 'elysium' }), /ELYSIUM_RPC_URL/);
  process.env.ELYSIUM_RPC_URL = 'https://rpc.example.invalid';
  assert.equal(resolveRpcUrl({ chain: 'elysium' }), 'https://rpc.example.invalid');
  if (prevH !== undefined) process.env.HYPEREVM_RPC_URL = prevH;
  if (prevE !== undefined) process.env.ELYSIUM_RPC_URL = prevE;
  else delete process.env.ELYSIUM_RPC_URL;
});

test('scans blocks, writes CSV + summary JSON, and resumes from checkpoint', async () => {
  const { server, url } = await startMockRpc();
  const dir = mkdtempSync(join(tmpdir(), 'qe-test-'));
  try {
    const ckpt = join(dir, 'ckpt.json');
    const csv = join(dir, 'out.csv');
    const json = join(dir, 'summary.json');

    const p1 = await scanExposure({
      rpcUrl: url,
      chain: 'elysium',
      fromBlock: 0,
      toBlock: 1,
      checkpoint: ckpt,
      checkpointEvery: 1,
    });
    assert.equal(p1.summary.exposedAddressCount, 1);
    assert.equal(p1.summary.totalBalanceEther, '1');

    const p2 = await scanExposure({
      rpcUrl: url,
      chain: 'elysium',
      fromBlock: 0,
      toBlock: 3,
      checkpoint: ckpt,
      outCsv: csv,
      outJson: json,
    });
    assert.equal(p2.summary.exposedAddressCount, 2);
    assert.equal(p2.summary.totalBalanceEther, '1.5');
    assert.equal(p2.summary.fromBlock, 0);
    assert.equal(p2.summary.toBlock, 3);
    assert.equal(p2.summary.rpcUrl, url);

    const csvLines = readFileSync(csv, 'utf8').trim().split('\n');
    assert.equal(csvLines.length, 3);
    assert.equal(csvLines[0], 'address,first_exposed_block,tx_count,balance_wei,balance_ether');
    assert.ok(csvLines[1].startsWith(`${ALICE},1,2,`));
    assert.ok(csvLines[2].startsWith(`${BOB},2,1,`));

    const savedSummary = JSON.parse(readFileSync(json, 'utf8'));
    assert.equal(savedSummary.exposedAddressCount, 2);
    assert.equal(savedSummary.totalBalanceEther, '1.5');
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
