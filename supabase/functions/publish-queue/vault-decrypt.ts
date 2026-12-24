/** Decrypts a token vault payload (src/lib/token-vault) with Web Crypto, for this Deno function. */

const TOKEN_VAULT_KEY_PATTERN = /^[0-9a-f]{64}$/i;

export async function decryptVaultToken(
    payload: { ciphertext: string; iv: string; tag: string; key_version: number },
    tokenVaultKey: string,
) {
    if (!TOKEN_VAULT_KEY_PATTERN.test(tokenVaultKey)) {
        throw new Error("TOKEN_VAULT_KEY must be exactly 64 hex characters");
    }

    const key = await crypto.subtle.importKey(
        "raw",
        hexToBytes(tokenVaultKey),
        { name: "AES-GCM" },
        false,
        ["decrypt"],
    );
    const ciphertext = base64ToBytes(payload.ciphertext);
    const tag = base64ToBytes(payload.tag);
    const encrypted = new Uint8Array(ciphertext.length + tag.length);
    encrypted.set(ciphertext);
    encrypted.set(tag, ciphertext.length);

    const decrypted = await crypto.subtle.decrypt(
        {
            name: "AES-GCM",
            iv: base64ToBytes(payload.iv),
            tagLength: 128,
        },
        key,
        encrypted,
    );

    return new TextDecoder().decode(decrypted);
}

function hexToBytes(hex: string) {
    const bytes = new Uint8Array(hex.length / 2);
    for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    }
    return bytes;
}

function base64ToBytes(value: string) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
}
