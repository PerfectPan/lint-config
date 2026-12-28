import process from "node:process";

import { checkUnknownData, type UnknownDataOptions } from "@perfectpan/lint-config/unknown-data";

const options: UnknownDataOptions = {
  tsconfigs: ["tsc/node.json"],
  exclude: ["tmp/**"],
  includeTests: false
};

const result = await checkUnknownData(options);
if (result.problems.length > 0) {
  process.exitCode = 1;
}
