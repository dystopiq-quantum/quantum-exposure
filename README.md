# quantum-exposure

[![CI](https://github.com/dystopiq-quantum/quantum-exposure/actions/workflows/ci.yml/badge.svg)](https://github.com/dystopiq-quantum/quantum-exposure/actions/workflows/ci.yml)

Reproducible EVM RPC scanner that counts externally owned accounts (EOAs) whose secp256k1 public keys have been exposed on-chain by sending at least one transaction, and sums their current native balance.

Part of [Dystopiq](https://github.com/dystopiq-quantum/dystopiq).

## Why Sending a Transaction Exposes the Public Key

An Ethereum / EVM address is the last 20 bytes of `keccak256(publicKey)`. Before an address sends its first outbound transaction, only this hash appears on-chain; breaking it requires inverting Keccak-256 (a preimage attack, where Grover's algorithm provides at most a quadratic speedup).

Once an EOA signs and broadcasts a single transaction, the ECDSA signature `(r, s, v)` and transaction hash are permanently recorded on-chain. Anyone can recover the uncompressed 64-byte secp256k1 public key `Q = d * G` via `ecrecover`.

With `Q` exposed, a cryptographically relevant quantum computer running **Shor's algorithm** (P. W. Shor, *Polynomial-Time Algorithms for Prime Factorization and Discrete Logarithms on a Quantum Computer*, SIAM J. Comput. 1997) solves the elliptic-curve discrete logarithm problem on secp256k1 in polynomial time, recovering private key `d`.

**NIST IR 8547** (*Transition to Post-Quantum Cryptography Standards*, initial public draft, November 2024) recommends deprecating 112-bit and 128-bit classical public-key algorithms (including ECDSA over 256-bit curves) by 2030 and disallowing them after 2035.

## Method

1. Iterate blocks from `--from-block` to `--to-block` using `eth_getBlockByNumber(block, true)`.
2. Record every unique `tx.from` address, its first exposed block, and outbound transaction count.
3. Periodically persist progress to `--checkpoint` so interrupted scans resume cleanly without rescanning completed blocks.
4. Query `eth_getBalance(address, "latest")` for every exposed address.
5. Write:
   - CSV (`address,first_exposed_block,tx_count,balance_wei,balance_ether`)
   - Summary JSON (`chain`, `rpcUrl`, `fromBlock`, `toBlock`, `scannedAtUtc`, `exposedAddressCount`, `totalBalanceWei`, `totalBalanceEther`)

No chain scan results are committed in this repository; run the tool against your own RPC endpoint to reproduce numbers for a given block range.

## Usage

Requires Node.js >= 18 (zero external dependencies). Set your RPC endpoint via environment variables (no endpoints are hard-coded):

```bash
# HyperEVM
export HYPEREVM_RPC_URL="https://your-hyperevm-rpc"
node src/scan.mjs --chain hyperevm --from-block 0 --to-block 10000 \
  --checkpoint results/hyperevm.checkpoint.json \
  --out-csv results/hyperevm.csv \
  --out-json results/hyperevm.summary.json

# Elysium
export ELYSIUM_RPC_URL="https://your-elysium-rpc"
node src/scan.mjs --chain elysium --from-block 0 --to-block latest \
  --checkpoint results/elysium.checkpoint.json \
  --out-csv results/elysium.csv \
  --out-json results/elysium.summary.json
```

## Running Tests

```bash
npm test
```

## License

MIT
