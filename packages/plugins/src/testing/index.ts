import type {
    AssetAmount,
    AssetId,
    PluginInstance,
} from "../index";

type PluginWithOptionalMethods = PluginInstance & Record<string, unknown>;

type OperationKind = "publicOperation" | "privateOperation";

type SingleOperationSample = {
    method: "prepareShield" | "prepareTransfer" | "prepareUnshield";
    asset: AssetAmount;
    to: string;
    expectedKind: OperationKind;
};

type MultiOperationSample = {
    method: "prepareShieldMulti" | "prepareTransferMulti" | "prepareUnshieldMulti";
    assets: Array<AssetAmount>;
    to: string;
    expectedKind: OperationKind;
};

export type PluginCompatibilityOperationSample = SingleOperationSample | MultiOperationSample;

export type UnsupportedAssetBehavior = "throw" | "empty" | "throw-or-empty";

export type PluginCompatibilityOptions = {
    expectedInstanceId?: string | RegExp | ((instanceId: string) => boolean);
    balanceAssets?: Array<AssetId>;
    unsupportedAsset?: AssetId;
    unsupportedAssetBehavior?: UnsupportedAssetBehavior;
    operationSamples?: Array<PluginCompatibilityOperationSample>;
};

export type PluginCompatibilityReport = {
    instanceId: string;
    checks: Array<string>;
};

export class PluginCompatibilityError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PluginCompatibilityError";
    }
}

export async function assertPluginCompatibility(
    plugin: PluginWithOptionalMethods,
    options: PluginCompatibilityOptions = {},
): Promise<PluginCompatibilityReport> {
    const checks: Array<string> = [];

    const instanceId = await plugin.instanceId();
    assertString(instanceId, "instanceId()");
    assertExpectedInstanceId(instanceId, options.expectedInstanceId);
    checks.push("instanceId");

    const allBalances = await plugin.balance(undefined);
    assertAssetAmounts(allBalances, "balance(undefined)");
    checks.push("balance");

    if (options.balanceAssets !== undefined) {
        const filteredBalances = await plugin.balance(options.balanceAssets);
        assertAssetAmounts(filteredBalances, "balance(balanceAssets)");
        assertOnlyRequestedAssets(filteredBalances, options.balanceAssets);
        checks.push("balance:asset-filter");
    }

    if (options.unsupportedAsset !== undefined) {
        await assertUnsupportedAssetBehavior(
            plugin,
            options.unsupportedAsset,
            options.unsupportedAssetBehavior ?? "throw-or-empty",
        );
        checks.push("balance:unsupported-asset");
    }

    for (const sample of options.operationSamples ?? []) {
        await assertOperationSample(plugin, sample);
        checks.push(sample.method);
    }

    return { instanceId, checks };
}

function assertExpectedInstanceId(
    instanceId: string,
    expected: PluginCompatibilityOptions["expectedInstanceId"],
): void {
    if (expected === undefined) return;

    if (typeof expected === "string" && instanceId !== expected) {
        throw new PluginCompatibilityError(`Expected instanceId() to equal ${expected}, got ${instanceId}`);
    }

    if (expected instanceof RegExp && !expected.test(instanceId)) {
        throw new PluginCompatibilityError(`Expected instanceId() to match ${expected.toString()}, got ${instanceId}`);
    }

    if (typeof expected === "function" && !expected(instanceId)) {
        throw new PluginCompatibilityError(`Expected instanceId() predicate to accept ${instanceId}`);
    }
}

async function assertUnsupportedAssetBehavior(
    plugin: PluginInstance,
    unsupportedAsset: AssetId,
    behavior: UnsupportedAssetBehavior,
): Promise<void> {
    try {
        const result = await plugin.balance([unsupportedAsset]);
        assertAssetAmounts(result, "balance(unsupportedAsset)");

        if (behavior === "throw") {
            throw new PluginCompatibilityError("Expected balance(unsupportedAsset) to throw");
        }

        if (result.length > 0) {
            throw new PluginCompatibilityError("Expected balance(unsupportedAsset) to return an empty result");
        }
    } catch (error) {
        if (error instanceof PluginCompatibilityError) throw error;
        if (behavior === "empty") {
            throw new PluginCompatibilityError("Expected balance(unsupportedAsset) to return an empty result");
        }
    }
}

async function assertOperationSample(
    plugin: PluginWithOptionalMethods,
    sample: PluginCompatibilityOperationSample,
): Promise<void> {
    const method = plugin[sample.method];
    if (typeof method !== "function") {
        throw new PluginCompatibilityError(`Plugin does not implement ${sample.method}`);
    }

    const operation = isMultiOperationSample(sample)
        ? await method(sample.assets, sample.to)
        : await method(sample.asset, sample.to);

    assertOperation(operation, sample.expectedKind, sample.method);
}

function isMultiOperationSample(
    sample: PluginCompatibilityOperationSample,
): sample is MultiOperationSample {
    return "assets" in sample;
}

function assertAssetAmounts(value: unknown, source: string): asserts value is Array<AssetAmount> {
    if (!Array.isArray(value)) {
        throw new PluginCompatibilityError(`${source} must return an array`);
    }

    for (const [index, item] of value.entries()) {
        assertAssetAmount(item, `${source}[${index}]`);
    }
}

function assertAssetAmount(value: unknown, source: string): asserts value is AssetAmount {
    if (!isRecord(value)) {
        throw new PluginCompatibilityError(`${source} must be an object`);
    }

    if (!("asset" in value)) {
        throw new PluginCompatibilityError(`${source}.asset is required`);
    }

    if (typeof value["amount"] !== "bigint") {
        throw new PluginCompatibilityError(`${source}.amount must be a bigint`);
    }
}

function assertOnlyRequestedAssets(balances: Array<AssetAmount>, requestedAssets: Array<AssetId>): void {
    for (const balance of balances) {
        if (!requestedAssets.some((asset) => assetEquals(asset, balance.asset))) {
            throw new PluginCompatibilityError("balance(balanceAssets) returned an asset that was not requested");
        }
    }
}

function assertOperation(value: unknown, kind: OperationKind, source: string): void {
    if (!isRecord(value)) {
        throw new PluginCompatibilityError(`${source} must return an object`);
    }

    if (value["__type"] !== kind) {
        throw new PluginCompatibilityError(`${source} must return ${kind}`);
    }
}

function assertString(value: unknown, source: string): asserts value is string {
    if (typeof value !== "string" || value.length === 0) {
        throw new PluginCompatibilityError(`${source} must return a non-empty string`);
    }
}

function assetEquals(left: AssetId, right: unknown): boolean {
    if (!isRecord(right) || left.__type !== right["__type"]) return false;

    if (left.__type === "native") return true;

    if (left.__type === "erc20") {
        return typeof right["contract"] === "string"
            && left.contract.toLowerCase() === right["contract"].toLowerCase();
    }

    return typeof right["contract"] === "string"
        && typeof right["tokenId"] === "bigint"
        && left.contract.toLowerCase() === right["contract"].toLowerCase()
        && left.tokenId === right["tokenId"];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}
