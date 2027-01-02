import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID
} from "@solana/spl-token";
import bs58 from "bs58";

export const DEVNET_RPC = "https://api.devnet.solana.com";
export const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const DEVNET_USDC_DECIMALS = 6;
export const MAX_PAYOUT_USDC = 1.0;
export const DAILY_CAP_USDC = 10.0;

const FALLBACK_RPCS = [
  "https://devnet.helius-rpc.com/?api-key=15319bf4-5b40-4958-ac8d-6313aa55eb92",
  "https://solana-devnet.drpc.org",
  "https://api.devnet.solana.com"
];

async function devnetRpc(method, params, rpcUrl = null) {
  const urls = rpcUrl ? [rpcUrl, ...FALLBACK_RPCS] : FALLBACK_RPCS;
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
      });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch { lastErr = new Error(`Non-JSON from ${url}: ${text.slice(0, 80)}`); continue; }
      if (data?.error) {
        const msg = data.error.message || `Solana RPC error in ${method}`;
        if (/blocked|forbidden|rate|limit|api key|unauthorized/i.test(msg)) {
          lastErr = new Error(msg);
          continue;
        }
        throw new Error(msg);
      }
      if (data && "result" in data) return data.result;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error(`All Solana devnet RPCs failed for ${method}`);
}

export function getTreasuryPublicKey(env) {
  const raw = (env?.DEVNET_TREASURY_SECRET_KEY || "").trim();
  if (!raw) return null;
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
  return kp.publicKey.toBase58();
}

export function buildRecoveryMessage(cardId, recipient, nonce) {
  return `BurnerCard devnet recovery\ncard:${cardId}\nrecipient:${recipient}\nnonce:${nonce}`;
}

export async function verifySolanaSignature(recipientBase58, messageText, signatureBase58) {
  const pubBytes = bs58.decode(String(recipientBase58 || "").trim());
  const sigBytes = bs58.decode(String(signatureBase58 || "").trim());
  if (pubBytes.length !== 32 || sigBytes.length !== 64) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    pubBytes,
    { name: "Ed25519" },
    false,
    ["verify"]
  );
  const msgBytes = new TextEncoder().encode(messageText);
  return crypto.subtle.verify("Ed25519", key, sigBytes, msgBytes);
}

export async function sendDevnetUsdc(env, recipientBase58, amountUsdc) {
  const rawSecret = (env?.DEVNET_TREASURY_SECRET_KEY || "").trim();
  if (!rawSecret) throw new Error("DEVNET_TREASURY_SECRET_KEY is not configured.");
  const rpcUrl = (env?.SOLANA_DEVNET_RPC_URL || "").trim() || null;
  const treasury = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(rawSecret)));
  const mint = new PublicKey(DEVNET_USDC_MINT);
  const recipient = new PublicKey(recipientBase58);

  const microAmount = BigInt(Math.round(Number(amountUsdc) * 10 ** DEVNET_USDC_DECIMALS));
  if (microAmount <= 0n) throw new Error("Payout amount must be positive.");

  const fromAta = getAssociatedTokenAddressSync(mint, treasury.publicKey, false, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID);
  const toAta = getAssociatedTokenAddressSync(mint, recipient, false, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID);

  const { value: bh } = await devnetRpc("getLatestBlockhash", [{ commitment: "confirmed" }], rpcUrl);
  const tx = new Transaction({
    recentBlockhash: bh.blockhash,
    feePayer: treasury.publicKey
  });
  tx.add(
    createAssociatedTokenAccountIdempotentInstruction(
      treasury.publicKey,
      toAta,
      recipient,
      mint,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    ),
    createTransferCheckedInstruction(
      fromAta,
      mint,
      toAta,
      treasury.publicKey,
      microAmount,
      DEVNET_USDC_DECIMALS,
      [],
      TOKEN_PROGRAM_ID
    )
  );
  tx.sign(treasury);

  const serialized = tx.serialize().toString("base64");
  const signature = await devnetRpc("sendTransaction", [
    serialized,
    { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }
  ], rpcUrl);

  // Poll for confirmed/finalized status (only return Explorer link once confirmed)
  let confirmed = false;
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const st = await devnetRpc("getSignatureStatuses", [[signature], { searchTransactionHistory: true }], rpcUrl);
    const info = st?.value?.[0];
    if (info?.err) throw new Error(`Transaction failed on-chain: ${JSON.stringify(info.err)}`);
    if (info?.confirmationStatus === "confirmed" || info?.confirmationStatus === "finalized") {
      confirmed = true;
      break;
    }
  }
  if (!confirmed) {
    throw new Error(`Transaction sent but not yet confirmed: ${signature}`);
  }
  return {
    signature,
    explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`
  };
}
