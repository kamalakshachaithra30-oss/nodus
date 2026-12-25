import * as Crypto from "expo-crypto";

/**
 * React Native (Hermes) does not expose WebCrypto's `globalThis.crypto.getRandomValues`
 * by default, which `@nodus/protocol`'s `generateUuidV7()` requires when creating message IDs.
 * This polyfill installs `getRandomValues` and `randomUUID` backed by native `expo-crypto`
 * without overriding an existing compliant implementation (e.g. Node/Vitest/browsers).
 */
export function installCryptoPolyfill(): void {
  const g = globalThis as unknown as {
    crypto?: {
      getRandomValues?: <T extends ArrayBufferView>(arr: T) => T;
      randomUUID?: () => string;
    };
  };

  if (typeof g.crypto?.getRandomValues === "function") {
    return;
  }

  const getRandomValues = <T extends ArrayBufferView>(typedArray: T): T =>
    Crypto.getRandomValues(
      typedArray as unknown as Parameters<typeof Crypto.getRandomValues>[0]
    ) as unknown as T;

  if (!g.crypto) {
    g.crypto = {
      getRandomValues,
      randomUUID: () => Crypto.randomUUID(),
    };
    return;
  }

  try {
    g.crypto.getRandomValues = getRandomValues;
    if (typeof g.crypto.randomUUID !== "function") {
      g.crypto.randomUUID = () => Crypto.randomUUID();
    }
  } catch {
    Object.defineProperty(g, "crypto", {
      value: {
        ...g.crypto,
        getRandomValues,
        randomUUID: () => Crypto.randomUUID(),
      },
      configurable: true,
      writable: true,
    });
  }
}

installCryptoPolyfill();
