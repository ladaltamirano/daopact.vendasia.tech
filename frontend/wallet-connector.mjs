const labels = new Map([["eternl", "Eternl"], ["lace", "Lace"]]);

export function discoverCip30Wallets(registry) {
  return Object.getOwnPropertyNames(registry ?? {}).flatMap(id => {
    const wallet = registry[id];
    return typeof wallet?.enable === "function" && typeof wallet.name === "string"
      ? [{ id, name: labels.get(id) ?? wallet.name }]
      : [];
  });
}

export async function enableCip30Wallet(wallet, id) {
  if (typeof wallet?.enable !== "function") throw new Error("Select an installed wallet and retry.");
  const checkNetworkMagic = id === "lace" && Array.isArray(wallet.supportedExtensions)
    && wallet.supportedExtensions.some(extension => extension?.cip === 142);
  // Call enable directly from the button handler; the wallet owns consent.
  const api = checkNetworkMagic ? await wallet.enable({ extensions: [{ cip: 142 }] }) : await wallet.enable();
  if (["getNetworkId", "getChangeAddress", "signData"].some(name => typeof api?.[name] !== "function"))
    throw new Error("This wallet did not provide the CIP-30 methods required for a session proof.");
  return { api, checkNetworkMagic };
}

export async function requireTestWallet(api, readNetwork) {
  if (await api.getNetworkId() !== 0)
    throw new Error("Select a testnet wallet. Preprod requires separate provider and UTxO verification.");
  if (readNetwork && (await readNetwork()).network === "preprod") {
    if (typeof api.cip142?.getNetworkMagic !== "function")
      throw new Error("Lace did not provide its advertised network check. Reopen Lace and reconnect.");
    if (await api.cip142.getNetworkMagic() !== 1)
      throw new Error("Switch Lace to Cardano Preprod (not Preview) and reconnect.");
  }
}

export function walletErrorText(error) {
  return [error?.message, error?.info].find(text => typeof text === "string" && text.trim())
    ?? "Wallet declined the request";
}
