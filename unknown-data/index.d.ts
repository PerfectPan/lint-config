export type UnknownDataExceptionKind = "brand-guard" | "deep-freeze" | "known-union" | "weak-collection";

export interface UnknownDataOptions {
  /** Repository root to scan. Defaults to `process.cwd()`. */
  root?: string;
  /** Paths (relative to `root` or absolute) to tsconfig files to analyze. Defaults to discovering `tsconfig.json` files under `root`. */
  tsconfigs?: string[];
  /** Relative POSIX paths, directory segment names, or globs excluded from reporting. */
  exclude?: string[];
  /** When true, test files (`*.test.*`, `*.spec.*`, and files under `test/`, `tests/`, `__tests__/`) are also checked. Defaults to false. */
  includeTests?: boolean;
}

export interface UnknownDataResult {
  files: string[];
  exempted: number;
  problems: string[];
}

export declare function checkUnknownData(options?: UnknownDataOptions): Promise<UnknownDataResult>;
