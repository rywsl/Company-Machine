import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const placeholderRepositories = [
  "https://github.com/example/repository.git",
  "https://example.invalid/card.git",
  "https://example.test/producer",
  ...["project", "video", "first", "second", "runtime", "repo", "one", "two", "boundary", "foreign", "fail", "downstream", "retry", "assigned"]
    .map((name) => `https://example.test/${name}.git`),
  "https://fixture:repo-password@example.test/two.git?access_token=repo-secret",
];

export function prepareAcceptanceGitFixture(directory: string, env = process.env): NodeJS.ProcessEnv {
  const checkout = join(directory, "source");
  const remote = join(directory, "source.git");
  const fixtureEnv: NodeJS.ProcessEnv = { ...env, GIT_CONFIG_COUNT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(directory, "fixture.gitconfig") };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
    delete fixtureEnv[name];
  }
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: directory, env: fixtureEnv, stdout: "pipe", stderr: "pipe",
      ...(process.platform==="win32" && {windowsHide:true}) });
    if (result.exitCode !== 0) throw new Error(`Acceptance Git fixture failed: ${new TextDecoder().decode(result.stderr).trim()}`);
  };
  git("init", "-q", "--initial-branch=main", "--template=", checkout);
  writeFileSync(join(checkout, "README.md"), "Offline project fixture for the MAO acceptance tests.\n", "utf8");
  git("-C", checkout, "add", "README.md");
  git("-C", checkout, "-c", "user.name=MAO acceptance fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  git("clone", "-q", "--bare", checkout, remote);

  const childEnv: NodeJS.ProcessEnv = { ...env, GIT_TERMINAL_PROMPT: "0" };
  let configCount = Number(env.GIT_CONFIG_COUNT ?? 0);
  if (!Number.isSafeInteger(configCount) || configCount < 0) throw new Error("Invalid GIT_CONFIG_COUNT");
  const addConfig = (key: string, value: string) => {
    childEnv[`GIT_CONFIG_KEY_${configCount}`] = key;
    childEnv[`GIT_CONFIG_VALUE_${configCount}`] = value;
    configCount++;
  };
  addConfig("protocol.file.allow", "always");
  const rewriteKey = `url.${pathToFileURL(remote).href}.insteadOf`;
  for (const url of placeholderRepositories) addConfig(rewriteKey, url);
  childEnv.GIT_CONFIG_COUNT = String(configCount);
  return childEnv;
}
