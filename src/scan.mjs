#!/usr/bin/env node
// Scans EVM blocks via JSON-RPC, records every EOA that has sent at least one transaction
// (exposing its secp256k1 public key on-chain), fetches current native balances, and writes
// a reproducible CSV + summary JSON with checkpoint/resume support.
// Zero external dependencies (Node.js >= 18).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export function resolveRpcUrl(opts) {
  if (opts.rpcUrl) return opts.rpcUrl;
  const chain = (opts.chain || '').toLowerCase();
  if (chain === 'hyperevm') {
    if (!process.env.HYPEREVM_RPC_URL) {
      throw new Error('HYPEREVM_RPC_URL environment variable is required when --chain hyperevm is set.');
    }
    return process.env.HYPEREVM_RPC_URL;
  }
  if (chain === 'elysium') {
    if (!process.env.ELYSIUM_RPC_URL) {
      throw new Error('ELYSIUM_RPC_URL environment variable is required when --chain elysium is set.');
    }
    return process.env.ELYSIUM_RPC_URL;
  }
  const fallback = process.env.RPC_URL || process.env.ELYSIUM_RPC_URL || process.env.HYPEREVM_RPC_URL;
  if (!fallback) {
    throw new Error('No RPC URL provided. Pass --rpc-url or set HYPEREVM_RPC_URL, ELYSIUM_RPC_URL, or RPC_URL.');
  }
  return fallback;
}

export function formatEther(wei) {
  const neg = wei < 0n ? '-' : '';
  const abs = wei < 0n ? -wei : wei;
  const whole = abs / 10n ** 18n;
  const frac = (abs % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return frac ? `${neg}${whole}.${frac}` : `${neg}${whole}`;
}

export async function rpcCall(rpcUrl, method, params = []) {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status} for ${method}`);
  const body = await res.json();
  if (body.error) throw new Error(`RPC error ${body.error.code}: ${body.error.message}`);
  return body.result;
}

export async function scanExposure(opts) {
  const rpcUrl = resolveRpcUrl(opts);
  const fromBlock = Number(opts.fromBlock ?? 0);
  if (!Number.isInteger(fromBlock) || fromBlock < 0) {
    throw new Error(`Invalid --from-block: ${opts.fromBlock}`);
  }

  let toBlock;
  if (opts.toBlock === undefined || opts.toBlock === 'latest') {
    const latestHex = await rpcCall(rpcUrl, 'eth_blockNumber');
    toBlock = Number(BigInt(latestHex));
  } else {
    toBlock = Number(opts.toBlock);
  }
  if (!Number.isInteger(toBlock) || toBlock < fromBlock) {
    throw new Error(`Invalid --to-block: ${toBlock} (must be >= ${fromBlock})`);
  }

  const checkpointPath = opts.checkpoint ? resolve(opts.checkpoint) : null;
  const exposed = new Map(); // address -> { firstBlock, txCount }
  let startBlock = fromBlock;

  if (checkpointPath && existsSync(checkpointPath)) {
    const ckpt = JSON.parse(readFileSync(checkpointPath, 'utf8'));
    if (ckpt.fromBlock === fromBlock && typeof ckpt.lastScannedBlock === 'number') {
      for (const [addr, info] of Object.entries(ckpt.exposed || {})) {
        exposed.set(addr, info);
      }
      startBlock = Math.max(fromBlock, ckpt.lastScannedBlock + 1);
    }
  }

  const checkpointEvery = Math.max(1, Number(opts.checkpointEvery ?? 50));

  const saveCheckpoint = (lastScannedBlock) => {
    if (!checkpointPath) return;
    mkdirSync(dirname(checkpointPath), { recursive: true });
    writeFileSync(
      checkpointPath,
      JSON.stringify(
        {
          rpcUrl,
          fromBlock,
          toBlock,
          lastScannedBlock,
          updatedAtUtc: new Date().toISOString(),
          exposed: Object.fromEntries(exposed),
        },
        null,
        2,
      ) + '\n',
    );
  };

  for (let b = startBlock; b <= toBlock; b++) {
    const hexBlock = '0x' + b.toString(16);
    const block = await rpcCall(rpcUrl, 'eth_getBlockByNumber', [hexBlock, true]);
    if (block && Array.isArray(block.transactions)) {
      for (const tx of block.transactions) {
        if (tx && typeof tx === 'object' && typeof tx.from === 'string') {
          const addr = tx.from.toLowerCase();
          const prev = exposed.get(addr);
          if (prev) {
            prev.txCount += 1;
          } else {
            exposed.set(addr, { firstBlock: b, txCount: 1 });
          }
        }
      }
    }
    if ((b - fromBlock + 1) % checkpointEvery === 0 || b === toBlock) {
      saveCheckpoint(b);
    }
  }

  const rows = [];
  let totalBalanceWei = 0n;
  const sortedAddrs = [...exposed.keys()].sort();
  for (const addr of sortedAddrs) {
    const balHex = await rpcCall(rpcUrl, 'eth_getBalance', [addr, 'latest']);
    const balWei = BigInt(balHex || '0x0');
    totalBalanceWei += balWei;
    const info = exposed.get(addr);
    rows.push({
      address: addr,
      firstExposedBlock: info.firstBlock,
      txCount: info.txCount,
      balanceWei: balWei.toString(),
      balanceEther: formatEther(balWei),
    });
  }

  const summary = {
    chain: opts.chain || 'custom',
    rpcUrl,
    fromBlock,
    toBlock,
    scannedAtUtc: new Date().toISOString(),
    exposedAddressCount: rows.length,
    totalBalanceWei: totalBalanceWei.toString(),
    totalBalanceEther: formatEther(totalBalanceWei),
  };

  if (opts.outCsv) {
    const csvPath = resolve(opts.outCsv);
    mkdirSync(dirname(csvPath), { recursive: true });
    const header = 'address,first_exposed_block,tx_count,balance_wei,balance_ether';
    const lines = rows.map(
      (r) => `${r.address},${r.firstExposedBlock},${r.txCount},${r.balanceWei},${r.balanceEther}`,
    );
    writeFileSync(csvPath, [header, ...lines].join('\n') + '\n');
  }

  if (opts.outJson) {
    const jsonPath = resolve(opts.outJson);
    mkdirSync(dirname(jsonPath), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(summary, null, 2) + '\n');
  }

  return { summary, rows };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rpc-url') opts.rpcUrl = argv[++i];
    else if (a === '--chain') opts.chain = argv[++i];
    else if (a === '--from-block') opts.fromBlock = argv[++i];
    else if (a === '--to-block') opts.toBlock = argv[++i];
    else if (a === '--checkpoint') opts.checkpoint = argv[++i];
    else if (a === '--checkpoint-every') opts.checkpointEvery = argv[++i];
    else if (a === '--out-csv') opts.outCsv = argv[++i];
    else if (a === '--out-json') opts.outJson = argv[++i];
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isCli) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`Usage: node src/scan.mjs [options]
  --chain <hyperevm|elysium>   Select RPC URL from HYPEREVM_RPC_URL or ELYSIUM_RPC_URL
  --rpc-url <url>              Explicit JSON-RPC URL (overrides env)
  --from-block <n>             Start block number (default: 0)
  --to-block <n|latest>        End block number (default: latest)
  --checkpoint <file>          Checkpoint JSON path for resume
  --checkpoint-every <n>       Save checkpoint every N blocks (default: 50)
  --out-csv <file>             Output CSV path
  --out-json <file>            Output summary JSON path`);
    process.exit(0);
  }
  const { summary } = await scanExposure(opts);
  console.log(JSON.stringify(summary, null, 2));
}
