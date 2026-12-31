import process from "node:process";
import {
  README_SECTIONS,
  checkReadmePolicy,
  runReadmePolicy,
  type ReadmePolicyOptions
} from "@perfectpan/lint-config/readme-policy";

const options: ReadmePolicyOptions = {
  requiredSections: README_SECTIONS.filter((section) => section.required).map((section) => section.en),
  allowExtraSections: [
    {
      en: "Roadmap",
      zhCN: "路线图",
      after: "Usage",
      reason: "Example waiver for consumer typechecking."
    }
  ]
};

const result = checkReadmePolicy(options);
if (result.problems.length > 0) {
  process.exitCode = runReadmePolicy(options, ["--no-translation"]);
}
