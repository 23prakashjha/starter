# Protocol: End-to-End Encrypted Team Notes

> **Draft only.** This protocol is not implemented. Notes currently travel to
> and from the server as plaintext and are stored unencrypted.

## Purpose
Allows support agents within a workspace to write internal notes on customer conversations that the server stores and relays, but cannot decrypt.

## Key Management
1. **Workspace Key**: Each workspace possesses a shared symmetric encryption key (AES-256-GCM).
2. **Key Derivation**: Agents derive the workspace encryption key upon signing in using PBKDF2 with their workspace secret or client-side team passphrase.
3. **Storage**: The server only stores the ciphertext, initialization vector (IV), and auth tag. The raw encryption key never leaves the client browser.

## Data Stored by Server
```json
{
  "_id": "note_...",
  "workspace": "ws_acme",
  "contact": "+14155550101",
  "author": "u_ben",
  "ciphertext": "base64...",
  "iv": "base64...",
  "tag": "base64...",
  "created_at": 1732700000000
}
```

## Attacks Not Prevented (Honest Trade-offs)
1. **Compromised Agent Endpoint**: If an agent's device or browser session is compromised, the attacker can read decrypted notes in memory.
2. **Metadata Leakage**: The server knows *when* a note was written, *who* wrote it, and *which* contact it was attached to, even though the content is opaque.
3. **Malicious Workspace Admin**: A rogue admin who holds the workspace key can decrypt all past and present internal notes.
