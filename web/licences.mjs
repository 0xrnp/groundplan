// Collects the licences of what the program and its pages carry, as those licences ask.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const web = import.meta.dirname;
const found = new Map();

function add(name, dir, source) {
  const texts = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f)).sort();
  if (texts.length === 0) throw new Error(`${name} has no licence file in ${dir}`);
  found.set(name, [`${name}\n${source}`, ...texts.map((f) => readFileSync(join(dir, f), "utf8").trim())].join("\n\n"));
}

/** Finds a package the way Node does: in the nearest node_modules on the way up. */
function locate(name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const here = join(dir, "node_modules", name);
    if (existsSync(here)) return realpathSync(here);
    if (dir === dirname(dir)) throw new Error(`${name} is not installed`);
  }
}

function npm(name, from) {
  if (found.has(name)) return;
  const dir = locate(name, from);
  const { dependencies = {}, repository } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  add(name, dir, (repository?.url ?? repository ?? `https://www.npmjs.com/package/${name}`).replace(/^git\+/, ""));
  for (const d of Object.keys(dependencies)) npm(d, dir);
}

for (const name of Object.keys(JSON.parse(readFileSync(join(web, "package.json"), "utf8")).dependencies)) npm(name, web);

const go = (...args) => execFileSync("go", args, { cwd: dirname(web), encoding: "utf8" }).trim();
const modules = go("list", "-deps", "-f", "{{with .Module}}{{if not .Main}}{{.Path}} {{.Dir}}{{end}}{{end}}", "./cmd/groundplan");
for (const line of new Set(modules.split("\n").filter(Boolean))) {
  const [path, dir] = line.split(/ (.*)/);
  add(path, dir, `https://pkg.go.dev/${path}`);
}
const root = go("env", "GOROOT");
add("Go", existsSync(join(root, "LICENSE")) ? root : dirname(root), "https://go.dev");

writeFileSync(
  join(web, "public", "licences.txt"),
  `groundplan is built with the following. Each comes under its own licence.\n\n${[...found.values()].join(`\n\n${"-".repeat(80)}\n\n`)}\n`,
);
console.log(`licences of ${found.size} packages: ${[...found.keys()].join(", ")}`);
