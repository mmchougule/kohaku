# Plugins

Kohaku SDK provides a set of private transaction protocol plugins out-of-the-box. These plugins are used to interface with various private transaction protocols in a standard way. Plugins can either be bundled with the SDK, or loaded dynamically at runtime by wallets.

## Interface Outline

### Plugin Interface

Every plugins by default follows a standard format. Plugins may extend the interface, or opt-in to additional features.

```ts
export type MyInstance = PluginInstance<
  // The account ID type
  MyAccountId,
  {
    credential: MyCredential;
    assetAmounts: { input: MyInput; internal: MyInternal; output: MyOutput };
    privateOp: MyPrivateOperation;
    // The features the plugin supports
    features: {
      prepareShield: true;
      prepareShieldMulti: true;
      prepareTransfer: false;
      prepareTransferMulti: false;
      prepareUnshield: true;
      prepareUnshieldMulti: true;
    };
  }
>;
```

And so the final plugin ends up looking like this:

```ts
export type PluginInstance = {
    // Returns the internal instance identifier (0zk, 0x, etc)
    instanceId: () => Promise<string>;
    // Fetch balances for a given set of assets
    balance: (assets: Array<AssetId> | undefined) => Promise<Array<AssetAmount>>;
    // Shield a given asset to a given address
    prepareShield: (asset: AssetAmount, to: string) => Promise<PublicOperation>;
    prepareShieldMulti: (assets: Array<AssetAmount>, to: string) => Promise<PublicOperation>;
    // Transfer a given asset to a given address
    prepareTransfer: (asset: AssetAmount, to: string) => Promise<PrivateOperation>;
    prepareTransferMulti: (assets: Array<AssetAmount>, to: string) => Promise<PrivateOperation>;
    // Unshield a given asset from a given address
    prepareUnshield: (asset: AssetAmount, to: string) => Promise<PrivateOperation>;
    prepareUnshieldMulti: (assets: Array<AssetAmount>, to: string) => Promise<PrivateOperation>;

    // Broadcast a private operation
    broadcastPrivateOperation: (operation: PrivateOperation) => Promise<void>;
};
```

### Execution-backed adapters

Plugins do not need to be limited to fully self-contained protocol engines. Some
integrations may use the Kohaku plugin surface as a wallet-facing contract while
delegating execution to a runtime, relayer, service layer, or wallet-managed
execution path.

That is still a valid plugin shape as long as the adapter is explicit about what
it supports and preserves the contract expected by the host wallet.

Examples:

- a plugin that prepares a protocol-native transaction payload entirely locally
- a plugin that returns a prepared object with protocol-specific execution
  metadata or methods
- a plugin that exposes additional protocol-specific methods through `extras`
  without expanding the minimal shared plugin surface

The important constraint is behavioral honesty:

- supported methods should do what their signatures imply
- unsupported behavior should fail explicitly
- plugins should not silently ignore important inputs such as recipient
  overrides or asset selections they cannot honor

### Prepared Operations

Different protocols and runtimes may produce different kinds of prepared
operations.

Some plugins will construct raw transaction payloads immediately. Others may
return prepared objects that resolve additional state or trigger execution later
when the host explicitly calls an execution method.

Both patterns are acceptable as long as:

- the host can clearly distinguish public and private operations
- the plugin documents whether preparation is payload-building or
  execution-backed
- execution-time side effects are not hidden behind a method that claims to only
  validate, quote, or inspect state

### Compatibility checks

Adapter authors can use `assertPluginCompatibility` to verify the behavior that
host wallets rely on. The helper is intentionally test-runner agnostic so it can
be used from Vitest, Jest, Node's built-in test runner, or an adapter's own CI.

```ts
import { assertPluginCompatibility } from '@kohaku-eth/plugins/testing';

await assertPluginCompatibility(plugin, {
  expectedInstanceId: /^0zk/,
  balanceAssets: [
    { __type: 'erc20', contract: '0x0000000000000000000000000000000000000000' },
  ],
  unsupportedAssetBehavior: 'throw-or-empty',
  operationSamples: [
    {
      method: 'prepareShield',
      asset: {
        asset: { __type: 'erc20', contract: '0x0000000000000000000000000000000000000000' },
        amount: 1n,
      },
      to: '0zk123',
      expectedKind: 'publicOperation',
    },
  ],
});
```

The checks cover:

- `instanceId()` returns a non-empty identifier
- `balance()` returns valid asset amounts and respects requested asset filters
- unsupported assets either throw or return an empty result, depending on the
  adapter policy
- prepared operations return the expected public/private operation kind

### Host interfaces

When initializing a plugin, the host (the consuming app) provides a set of standardized interfaces. Plugins uses these interfaces to interact with the host environment, store data, and perform actions on behalf of the user.

[File: src/host.ts](./src/host.ts)
```ts
export type Host = {
    network: Network;
    storage: Storage;
    keystore: Keystore;
    provider: EthereumProvider;
}

export type Network = {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export type Storage = {
    set(key: string, value: string): void;
    get(key: string): string | null;
}

export type Keystore = {
    deriveAt(path: string): Hex;
}
```

### Errors

Plugins should throw errors using the standard `Error` class. Certain error conditions are standardized:

[File: src/errors.ts](./src/errors.ts)
```ts
export class UnsupportedAssetError extends PluginError {
    constructor(public readonly assetId: AssetId) {
        super(`Unsupported asset: ${assetId}`);
    }
}

export class UnsupportedChainError extends PluginError {
    constructor(public readonly chainId: ChainId) {
        super(`Unsupported chain: ${chainId}`);
    }
}

export class InvalidAddressError extends PluginError {
    constructor(public readonly address: string) {
        super(`Invalid address: ${address}`);
    }
}

export class InsufficientBalanceError extends PluginError {
    constructor(public readonly assetId: AssetId, public readonly required: bigint, public readonly available: bigint) {
        super(`Insufficient balance for asset ${assetId}: required ${required}, have ${available}`);
    }
}

export class MultiAssetsNotSupportedError extends PluginError {
    constructor() {
        super(`Multiple assets are not supported by this plugin.`);
    }
}
```

Plugins should also prefer explicit failure over silent degradation for
partially-supported behavior. For example:

- if a plugin only supports unshielding to its own managed account, it should
  reject arbitrary recipient overrides
- if a plugin only supports a subset of assets on a given chain, it should
  throw `UnsupportedAssetError` or `UnsupportedChainError`
- if multi-asset operations are serialized rather than atomic, that behavior
  should be documented clearly

### Key Material

Plugins will derive all new key material from the `Keystore` interface and therefore the host's mnemonic. This makes all such material portable. For example:

- The Railgun plugin may attempt to claim the lowest key in the `m/420'/1984'/0'/0'/x` + `m/44'/1984'/0'/0'/x` paths.
- The TC Classic plugin might claim all keys in the `m/44'/tc'/0/0/x` path until it reaches its gap limit.

Plugins can also import key material through their `options` . This imported material is not derived from `Keystore.deriveAt` and, therefore, it is not portable. When a wallet is backed up or transferred it will either need to copy the plugin's state (IE for cross-device syncs) or backup the key material from the plugin's exposed `options` (IE for manual end-user backups).

## Example Usage

```ts
import { createRailgunPlugin } from '@kohaku-eth/railgun';

// Setup host & plugin
const host: Host = {
    storage,
    network,
    provider,
};
const config: RGPluginParameters = {};
const railgun = await createRailgunPlugin(host, config);

// Get balance
const balances = await railgun.balance();

// Shield
const tokenToShield = {
    asset: 'erc20:0x0000000000000000000000000000000000000000',
    amount: 100n,
};
const publicTx = await railgun.prepareShield(tokenToShield);

await myWallet.sendTransaction(publicTx);

// Unshield
const recipient = '0x0000000000000000000000000000000000000000';
const myPrivateTx = await railgun.prepareUnshield(balances[0], recipient);

await railgun.broadcastPrivateOperation(myPrivateTx);
```
