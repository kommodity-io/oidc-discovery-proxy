// Predicts the version that semantic-release releases when a pull request is merged.
//
// It runs the commit analyzer of semantic-release with the options of the release configuration,
// so that the prediction is the same as the release and not an approximation of its rules. The
// pull request is squash-merged, so its title and description become one commit message on top of
// main. The commits on main that have not been released yet are released together with it.
//
// Usage: node predict.mjs <directory in which the commit analyzer is installed>
// Environment: PR_TITLE and PR_BODY, the title and the description of the pull request.
// Run it in a checkout with the full history and the tags, in which origin/main is up to date.
// It prints key=value lines that can be appended to $GITHUB_OUTPUT.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const analyzerDirectory = process.argv[2];
const { PR_TITLE = "", PR_BODY = "" } = process.env;

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const { analyzeCommits } = await import(
  pathToFileURL(`${analyzerDirectory}/node_modules/@semantic-release/commit-analyzer/index.js`).href
);

// The options of the commit analyzer in the release configuration. Without any, the analyzer runs
// with its defaults, like in semantic-release.
function readAnalyzerOptions() {
  let config;
  try {
    config = JSON.parse(readFileSync(".releaserc.json", "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }

  const plugin = (config.plugins ?? []).find(
    (entry) => (Array.isArray(entry) ? entry[0] : entry) === "@semantic-release/commit-analyzer",
  );

  return (Array.isArray(plugin) && plugin[1]) || {};
}

const analyzerOptions = readAnalyzerOptions();
const logger = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

// The release type of commits: major, minor, patch or an empty string if they release nothing.
const analyze = async (commits) =>
  (await analyzeCommits(structuredClone(analyzerOptions), {
    cwd: analyzerDirectory,
    commits,
    logger,
  })) || "";

// The last release is the highest version among the release tags that are reachable from main.
const lastTag =
  git("tag", "--merged", "origin/main", "--list", "v[0-9]*.[0-9]*.[0-9]*", "--sort=-v:refname")
    .split("\n")
    .find((tag) => /^v\d+\.\d+\.\d+$/.test(tag)) ?? "";

// The commits on main since the last release.
const unreleased = git(
  "log",
  "-z",
  "--format=%H%x1f%B",
  ...(lastTag ? [`^${lastTag}`] : []),
  "origin/main",
)
  .split("\0")
  .filter(Boolean)
  .map((record) => {
    const [hash, ...message] = record.split("\x1f");
    return { hash, message: message.join("\x1f").trim() };
  });

const pullRequest = { hash: "pull-request", message: `${PR_TITLE}\n\n${PR_BODY}`.trim() };

const titleRelease = await analyze([pullRequest]);

// The newest commit comes first, like semantic-release passes them. The analyzer drops a revert
// together with the commit that it reverts, which only works if the revert comes first.
const release = await analyze([pullRequest, ...unreleased]);

const [major, minor, patch] = lastTag ? lastTag.slice(1).split(".").map(Number) : [0, 0, 0];
const next = {
  major: `${major + 1}.0.0`,
  minor: `${major}.${minor + 1}.0`,
  patch: `${major}.${minor}.${patch + 1}`,
};

// semantic-release starts with 1.0.0, whatever the release type is.
const version = release ? (lastTag ? next[release] : "1.0.0") : "";

const outputs = {
  last_tag: lastTag,
  title_release: titleRelease !== "",
  will_release: release !== "",
  expected_version: version,
  expected_app_version: version ? `v${version}` : "",
};

for (const [key, value] of Object.entries(outputs)) {
  console.log(`${key}=${value}`);
}
