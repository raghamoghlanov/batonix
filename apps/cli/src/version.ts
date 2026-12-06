import pkg from "../package.json" with { type: "json" };

/** The Batonix version: read from package.json by Node, inlined into the bundle by tsdown. */
export const BATONIX_VERSION: string = pkg.version;
